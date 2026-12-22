// oxlint-disable effecttsgo/node-builtin-import -- Constant-time digest comparison requires node:crypto timingSafeEqual.
import * as NodeCrypto from "node:crypto";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import {
  OpenBotChannelError,
  type OpenBotHealthReadSpec,
  type OpenBotHealthWriteSpec,
  type OpenBotMobileBridgeAction,
  type OpenBotMobileBridgeRequest,
  type OpenBotMobileBridgeResult,
  type OpenBotMobileBridgeSnapshot,
  type OpenBotMobileLocationPayload,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as ServerConfig from "../config.ts";

export const OPENBOT_MOBILE_BRIDGE_INSTALL_PATH = "/api/openbot/mobile-bridge/install";
export const OPENBOT_MOBILE_BRIDGE_REDEEM_PATH = "/api/openbot/mobile-bridge/install/redeem";
const INSTALL_TOKENS_FILE = "openbot-mobile-install-tokens.json";

const decodeUnknownJson = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown));
const encodeUnknownJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const shellQuoteSingle = (value: string): string => `'${value.replaceAll("'", "'\\''")}'`;
const sha256Hex = (value: string): Effect.Effect<string> =>
  Effect.promise(async () => {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
    return Hex.encode(new Uint8Array(digest));
  });
const constantTimeHexEqual = (a: string, b: string): boolean => {
  if (a.length !== b.length) return false;
  return NodeCrypto.timingSafeEqual(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));
};
const isoFromMs = (ms: number): string => DateTime.formatIso(DateTime.makeUnsafe(ms));

const DEFAULT_MOBILE_REQUEST_TIMEOUT_MS = 180_000;
const MAX_PENDING_MOBILE_REQUESTS = 50;
const MAX_HEALTH_RANGE_DAYS = 90;
const MAX_HEALTH_VALUES = 180;
const MAX_HEALTH_WRITE_SAMPLES = 50;
const DEFAULT_INSTALL_TTL_MINUTES = 15;

export type MobileBridgeOutcome =
  | {
      readonly status: "shared";
      readonly location?: OpenBotMobileLocationPayload;
      readonly healthData?: unknown;
      readonly noData?: readonly string[];
    }
  | {
      readonly status: "saved";
      readonly savedCount: number;
    }
  | {
      readonly status: "declined";
      readonly reason?: string;
    }
  | {
      readonly status: "expired";
    };

interface PendingMobileEntry {
  readonly request: OpenBotMobileBridgeRequest;
  readonly deferred: Deferred.Deferred<MobileBridgeOutcome>;
}

interface StoredInstallToken {
  readonly id: string;
  readonly digest: string;
  readonly label: string | null;
  readonly hostName: string | null;
  readonly createdAt: string;
  readonly expiresAtMs: number;
  used: boolean;
}

export interface BotMobileDeviceBridgeOptions {
  readonly stateDir?: string;
  readonly installBaseUrl?: string;
  readonly resolveInstallBaseUrl?: () => Effect.Effect<string> | string;
}

const isLoopbackUrl = (rawUrl: string): boolean => {
  const parsed = URL.parse(rawUrl);
  if (!parsed) return false;
  const host = parsed.hostname
    .trim()
    .toLowerCase()
    .replace(/^\[(.*)\]$/u, "$1");
  return host === "localhost" || host === "::1" || host === "127.0.0.1" || host.startsWith("127.");
};

const normalizeExplicitInstallBaseUrl = (
  raw: string,
): Effect.Effect<string, OpenBotChannelError> => {
  const trimmed = raw.trim().replace(/\/+$/u, "");
  const parsed = URL.parse(trimmed);
  if (!parsed || (parsed.protocol !== "http:" && parsed.protocol !== "https:")) {
    return Effect.fail(refused("installBaseUrl must be an http:// or https:// URL."));
  }
  return Effect.succeed(trimmed);
};

const refused = (message: string) => new OpenBotChannelError({ reason: "refused", message });
const notFound = (message: string) => new OpenBotChannelError({ reason: "not-found", message });

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const parseStoredInstallTokens = (raw: string, nowMs: number): Map<string, StoredInstallToken> => {
  const out = new Map<string, StoredInstallToken>();
  let parsed: unknown;
  try {
    parsed = decodeUnknownJson(raw);
  } catch {
    return out;
  }
  if (!isRecord(parsed) || parsed.version !== 1 || !Array.isArray(parsed.tokens)) {
    return out;
  }
  for (const item of parsed.tokens) {
    if (
      !isRecord(item) ||
      typeof item.id !== "string" ||
      typeof item.digest !== "string" ||
      typeof item.createdAt !== "string" ||
      typeof item.expiresAtMs !== "number" ||
      !Number.isFinite(item.expiresAtMs)
    ) {
      continue;
    }
    const used = item.used === true;
    if (used || item.expiresAtMs <= nowMs) continue;
    out.set(item.id, {
      id: item.id,
      digest: item.digest,
      label: typeof item.label === "string" ? item.label : null,
      hostName: typeof item.hostName === "string" ? item.hostName : null,
      createdAt: item.createdAt,
      expiresAtMs: item.expiresAtMs,
      used,
    });
  }
  return out;
};

const formatOriginFromServerConfig = (config: {
  readonly host: string | undefined;
  readonly port: number;
}): string => {
  const rawHost = config.host?.trim();
  const host =
    !rawHost || rawHost === "0.0.0.0" || rawHost === "::"
      ? "127.0.0.1"
      : rawHost.includes(":") && !rawHost.startsWith("[")
        ? `[${rawHost}]`
        : rawHost;
  return `http://${host}:${config.port}`;
};

const renderMobileBridgeInstallScript = (origin: string): string => {
  const normalizedOrigin = origin.replace(/\/+$/u, "");
  const redeemUrl = `${normalizedOrigin}${OPENBOT_MOBILE_BRIDGE_REDEEM_PATH}`;
  return [
    "#!/usr/bin/env sh",
    "set -eu",
    'TOKEN=""',
    'HOST_NAME=""',
    'while [ "$#" -gt 0 ]; do',
    '  case "$1" in',
    '    --token) TOKEN="${2:-}"; shift 2 ;;',
    '    --name) HOST_NAME="${2:-}"; shift 2 ;;',
    "    *) shift ;;",
    "  esac",
    "done",
    'if [ -z "$TOKEN" ]; then',
    '  echo "Missing required --token argument." >&2',
    "  exit 1",
    "fi",
    `REDEEM_URL=${shellQuoteSingle(redeemUrl)}`,
    'PAYLOAD="{\\"token\\":\\"$TOKEN\\"}"',
    'if [ -n "$HOST_NAME" ]; then',
    '  SAFE_NAME=$(printf "%s" "$HOST_NAME" | sed \'s/\\\\/\\\\\\\\/g; s/"/\\\\"/g\')',
    '  PAYLOAD="{\\"token\\":\\"$TOKEN\\",\\"hostName\\":\\"$SAFE_NAME\\"}"',
    "fi",
    'RESPONSE=$(curl -fsS -X POST -H "Content-Type: application/json" -d "$PAYLOAD" "$REDEEM_URL")',
    'case "$RESPONSE" in',
    '  *\'"valid":true\'*) echo "OpenBot server install token redeemed successfully." ;;',
    '  *) echo "Install token was rejected: $RESPONSE" >&2; exit 1 ;;',
    "esac",
    "",
  ].join("\n");
};

export function validateHealthReadSpec(spec: OpenBotHealthReadSpec): string | null {
  if (spec.types.length === 0) return "Provide at least one Apple Health metric type.";
  const start = Date.parse(spec.startDate);
  const end = Date.parse(spec.endDate);
  if (!Number.isFinite(start) || !Number.isFinite(end)) {
    return "startDate and endDate must be valid ISO-8601 dates.";
  }
  if (end < start) return "endDate must be on or after startDate.";
  const rangeDays = Math.max(1, Math.ceil((end - start) / 86_400_000));
  if (rangeDays > MAX_HEALTH_RANGE_DAYS) {
    return `Date range cannot exceed ${MAX_HEALTH_RANGE_DAYS} days.`;
  }
  const nonWorkoutTypes = spec.types.filter((t) => t !== "workouts").length;
  const periods =
    spec.groupBy === "total"
      ? 1
      : spec.groupBy === "week"
        ? Math.max(1, Math.ceil(rangeDays / 7))
        : rangeDays;
  if (nonWorkoutTypes * periods > MAX_HEALTH_VALUES) {
    return `Requested values (${nonWorkoutTypes * periods}) exceed limit of ${MAX_HEALTH_VALUES}. Narrow the date range, group by week/total, or request fewer types.`;
  }
  return null;
}

export function validateHealthWriteSpec(spec: OpenBotHealthWriteSpec): string | null {
  if (spec.samples.length === 0) return "Provide at least one health sample to write.";
  if (spec.samples.length > MAX_HEALTH_WRITE_SAMPLES) {
    return `Cannot write more than ${MAX_HEALTH_WRITE_SAMPLES} health samples in one call.`;
  }
  for (const sample of spec.samples) {
    if (!Number.isFinite(sample.value) || sample.value < 0) {
      return `Invalid numeric value for ${sample.type}.`;
    }
    if (!Number.isFinite(Date.parse(sample.startDate))) {
      return `Invalid startDate for ${sample.type}.`;
    }
    if (sample.endDate !== undefined && !Number.isFinite(Date.parse(sample.endDate))) {
      return `Invalid endDate for ${sample.type}.`;
    }
  }
  return null;
}

export const makeBotMobileDeviceBridge = Effect.fn("OpenBot.mobileDeviceBridge")(function* (
  changed: () => void,
  options: BotMobileDeviceBridgeOptions = {},
) {
  const random = yield* SecureRandom.SecureRandom;
  const [configOpt, fsOpt, pathOpt] = yield* Effect.all([
    Effect.serviceOption(ServerConfig.ServerConfig),
    Effect.serviceOption(FileSystem.FileSystem),
    Effect.serviceOption(Path.Path),
  ]);
  const resolvedStateDir =
    options.stateDir ?? (Option.isSome(configOpt) ? configOpt.value.stateDir : undefined);
  const tokensFilePath =
    resolvedStateDir && Option.isSome(fsOpt) && Option.isSome(pathOpt)
      ? pathOpt.value.join(resolvedStateDir, INSTALL_TOKENS_FILE)
      : null;

  const pending = new Map<string, PendingMobileEntry>();
  const tokenLock = Semaphore.makeUnsafe(1);
  const initialNowMs = yield* Clock.currentTimeMillis;
  let installTokens = new Map<string, StoredInstallToken>();

  if (tokensFilePath && Option.isSome(fsOpt)) {
    const raw = yield* fsOpt.value
      .readFileString(tokensFilePath)
      .pipe(Effect.orElseSucceed(() => ""));
    if (raw) {
      installTokens = parseStoredInstallTokens(raw, initialNowMs);
    }
  }

  const persistInstallTokens = Effect.fn("BotMobileDeviceBridge.persistInstallTokens")(function* (
    nowMs: number,
  ) {
    for (const [id, token] of installTokens) {
      if (token.expiresAtMs <= nowMs || token.used) installTokens.delete(id);
    }
    if (!tokensFilePath || Option.isNone(fsOpt) || Option.isNone(pathOpt) || !resolvedStateDir) {
      return;
    }
    yield* fsOpt.value.makeDirectory(resolvedStateDir, { recursive: true }).pipe(Effect.ignore);
    const payload = encodeUnknownJson({
      version: 1,
      tokens: [...installTokens.values()],
    });
    yield* writeFileStringAtomically({
      filePath: tokensFilePath,
      contents: `${payload}\n`,
    }).pipe(
      Effect.provideService(FileSystem.FileSystem, fsOpt.value),
      Effect.provideService(Path.Path, pathOpt.value),
      Effect.ignore,
    );
  });

  const resolveInstallBaseUrlSync = (override?: string): string => {
    const configured =
      override?.trim() ||
      options.installBaseUrl?.trim() ||
      process.env.OPENBOT_INSTALL_BASE_URL?.trim() ||
      process.env.T3_PUBLIC_URL?.trim();
    if (configured) return configured.replace(/\/+$/u, "");
    if (Option.isSome(configOpt)) {
      return formatOriginFromServerConfig(configOpt.value);
    }
    return `http://127.0.0.1:${ServerConfig.DEFAULT_PORT}`;
  };

  const resolveInstallBaseUrlEffect = Effect.fn("BotMobileDeviceBridge.resolveInstallBaseUrl")(
    function* (override?: string): Effect.fn.Return<string, OpenBotChannelError> {
      if (override !== undefined && override.trim().length > 0) {
        return yield* normalizeExplicitInstallBaseUrl(override);
      }
      const envInstallBase = yield* Config.option(Config.String("OPENBOT_INSTALL_BASE_URL")).pipe(
        Effect.orElseSucceed(() => Option.none<string>()),
      );
      const envT3PublicUrl = yield* Config.option(Config.String("T3_PUBLIC_URL")).pipe(
        Effect.orElseSucceed(() => Option.none<string>()),
      );
      const staticConfigured =
        options.installBaseUrl?.trim() ||
        Option.getOrElse(envInstallBase, () => "").trim() ||
        Option.getOrElse(envT3PublicUrl, () => "").trim();
      if (staticConfigured) return staticConfigured.replace(/\/+$/u, "");
      if (options.resolveInstallBaseUrl) {
        const candidate = options.resolveInstallBaseUrl();
        const resolved = Effect.isEffect(candidate) ? yield* candidate : candidate;
        const trimmed = resolved.trim().replace(/\/+$/u, "");
        if (trimmed.length > 0) return trimmed;
      }
      if (Option.isSome(configOpt)) {
        return formatOriginFromServerConfig(configOpt.value);
      }
      return `http://127.0.0.1:${ServerConfig.DEFAULT_PORT}`;
    },
  );

  const snapshot = (): OpenBotMobileBridgeSnapshot => ({
    pendingRequests: [...pending.values()].map((entry) => entry.request),
  });

  const enqueueRequest = Effect.fn("BotMobileDeviceBridge.enqueueRequest")(function* (input: {
    readonly kind: OpenBotMobileBridgeRequest["kind"];
    readonly agentId: string;
    readonly agentName: string;
    readonly threadId?: string | null;
    readonly reason: string;
    readonly healthRead?: OpenBotHealthReadSpec;
    readonly healthWrite?: OpenBotHealthWriteSpec;
    readonly timeoutMs?: number;
  }): Effect.fn.Return<MobileBridgeOutcome, OpenBotChannelError> {
    if (pending.size >= MAX_PENDING_MOBILE_REQUESTS) {
      return yield* refused("Too many pending mobile device requests.");
    }
    const now = yield* DateTime.now;
    const timeoutMs = Math.max(
      1_000,
      Math.min(600_000, input.timeoutMs ?? DEFAULT_MOBILE_REQUEST_TIMEOUT_MS),
    );
    const requestId = yield* random.uuidV4();
    const request: OpenBotMobileBridgeRequest = {
      requestId,
      kind: input.kind,
      agentId: input.agentId,
      agentName: input.agentName,
      ...(input.threadId !== undefined ? { threadId: input.threadId } : {}),
      reason: input.reason.trim().slice(0, 400),
      ...(input.healthRead !== undefined ? { healthRead: input.healthRead } : {}),
      ...(input.healthWrite !== undefined ? { healthWrite: input.healthWrite } : {}),
      createdAt: DateTime.formatIso(now),
      expiresAt: DateTime.formatIso(DateTime.addDuration(now, Duration.millis(timeoutMs))),
      status: "pending",
    };
    const deferred = yield* Deferred.make<MobileBridgeOutcome>();
    pending.set(requestId, { request, deferred });
    changed();

    const outcome = yield* Deferred.await(deferred).pipe(
      Effect.timeoutOption(Duration.millis(timeoutMs)),
      Effect.ensuring(
        Effect.sync(() => {
          if (pending.delete(requestId)) changed();
        }),
      ),
    );
    if (Option.isNone(outcome)) return { status: "expired" };
    return outcome.value;
  });

  const action = Effect.fn("BotMobileDeviceBridge.action")(function* (
    input: OpenBotMobileBridgeAction,
  ): Effect.fn.Return<OpenBotMobileBridgeResult, OpenBotChannelError> {
    if (input._tag === "createInstallCommand") {
      const issued = yield* createServerInstallCommand({
        ...(input.label !== undefined ? { label: input.label } : {}),
        ...(input.hostName !== undefined ? { hostName: input.hostName } : {}),
        ...(input.expiresInMinutes !== undefined
          ? { expiresInMinutes: input.expiresInMinutes }
          : {}),
        ...(input.installBaseUrl !== undefined ? { installBaseUrl: input.installBaseUrl } : {}),
      });
      return { _tag: "installCommand" as const, ...issued };
    }
    const entry = pending.get(input.requestId);
    if (!entry) {
      return yield* notFound(`No pending mobile device request ${input.requestId}.`);
    }
    pending.delete(input.requestId);
    if (input._tag === "decline" || input.status === "declined") {
      yield* Deferred.succeed(entry.deferred, {
        status: "declined",
        ...(input._tag === "decline" && input.reason ? { reason: input.reason } : {}),
      });
    } else if (input.status === "saved") {
      yield* Deferred.succeed(entry.deferred, {
        status: "saved",
        savedCount: input.savedCount ?? 0,
      });
    } else {
      yield* Deferred.succeed(entry.deferred, {
        status: "shared",
        ...(input.location !== undefined ? { location: input.location } : {}),
        ...(input.healthData !== undefined ? { healthData: input.healthData } : {}),
        ...(input.noData !== undefined ? { noData: input.noData } : {}),
      });
    }
    changed();
    return { _tag: "snapshot" as const, snapshot: snapshot() };
  });

  const createServerInstallCommand = Effect.fn("BotMobileDeviceBridge.createServerInstallCommand")(
    function* (input: {
      readonly label?: string;
      readonly hostName?: string;
      readonly expiresInMinutes?: number;
      readonly installBaseUrl?: string;
      readonly requireRemote?: boolean;
    }): Effect.fn.Return<
      {
        readonly id: string;
        readonly command: string;
        readonly installBaseUrl: string;
        readonly loopbackOnly: boolean;
        readonly warning?: string;
        readonly expiresAt: string;
        readonly ttlMinutes: number;
        readonly oneTime: true;
        readonly safetyNotice: string;
      },
      OpenBotChannelError
    > {
      return yield* tokenLock.withPermit(
        Effect.gen(function* () {
          const baseUrl = yield* resolveInstallBaseUrlEffect(input.installBaseUrl);
          const loopbackOnly = isLoopbackUrl(baseUrl);
          if (input.requireRemote === true && loopbackOnly) {
            return yield* refused(
              `Cannot generate a remote server install command because only a loopback origin (${baseUrl}) is available. Configure a public, Tailscale, or relay origin, or pass installBaseUrl.`,
            );
          }
          const nowMs = yield* Clock.currentTimeMillis;
          const ttlMinutes = Math.max(
            5,
            Math.min(30, Math.floor(input.expiresInMinutes ?? DEFAULT_INSTALL_TTL_MINUTES)),
          );
          const rawToken = `${yield* random.uuidV4()}${yield* random.uuidV4()}`.replaceAll("-", "");
          const digest = yield* sha256Hex(rawToken);
          const expiresAtMs = nowMs + ttlMinutes * 60_000;
          const expiresAt = isoFromMs(expiresAtMs);
          const id = yield* random.uuidV4();
          const hostName = input.hostName?.trim() || null;
          installTokens.set(id, {
            id,
            digest,
            label: input.label?.trim() || null,
            hostName,
            createdAt: isoFromMs(nowMs),
            expiresAtMs,
            used: false,
          });
          yield* persistInstallTokens(nowMs);
          const hostFlag = hostName ? ` --name ${shellQuoteSingle(hostName)}` : "";
          const installScriptUrl = shellQuoteSingle(
            `${baseUrl}${OPENBOT_MOBILE_BRIDGE_INSTALL_PATH}`,
          );
          const command = `curl -fsSL ${installScriptUrl} | sh -s -- --token ${rawToken}${hostFlag}`;
          const warning = loopbackOnly
            ? `Resolved install URL points to loopback (${baseUrl}); a remote Linux server or VPS cannot reach this host. Configure a public/Tailscale origin or pass installBaseUrl.`
            : undefined;
          return {
            id,
            command,
            installBaseUrl: baseUrl,
            loopbackOnly,
            ...(warning !== undefined ? { warning } : {}),
            expiresAt,
            ttlMinutes,
            oneTime: true as const,
            safetyNotice:
              "One-time install command valid for " +
              `${ttlMinutes} minutes. Run as root over SSH on a Linux server or VPS; never save, share, or log this token.`,
          };
        }),
      );
    },
  );

  const consumeInstallToken = Effect.fn("BotMobileDeviceBridge.consumeInstallToken")(function* (
    rawToken: string,
  ) {
    return yield* tokenLock.withPermit(
      Effect.gen(function* () {
        const trimmed = rawToken.trim();
        if (!trimmed) return { valid: false as const };
        const nowMs = yield* Clock.currentTimeMillis;
        const digest = yield* sha256Hex(trimmed);
        for (const [id, entry] of installTokens) {
          if (constantTimeHexEqual(entry.digest, digest)) {
            if (entry.used || entry.expiresAtMs <= nowMs) {
              installTokens.delete(id);
              yield* persistInstallTokens(nowMs);
              return { valid: false as const };
            }
            entry.used = true;
            const result = {
              valid: true as const,
              id: entry.id,
              label: entry.label,
              hostName: entry.hostName,
              createdAt: entry.createdAt,
            };
            installTokens.delete(id);
            yield* persistInstallTokens(nowMs);
            return result;
          }
        }
        return { valid: false as const };
      }),
    );
  });

  const close = Effect.fn("BotMobileDeviceBridge.close")(function* () {
    const entries = [...pending.values()];
    pending.clear();
    for (const entry of entries) {
      yield* Deferred.succeed(entry.deferred, { status: "expired" });
    }
  });

  return {
    snapshot,
    enqueueRequest,
    action,
    createServerInstallCommand,
    consumeInstallToken,
    installBaseUrl: () => resolveInstallBaseUrlSync(),
    resolveInstallBaseUrl: (override?: string) => resolveInstallBaseUrlEffect(override),
    renderInstallScript: (origin?: string) =>
      renderMobileBridgeInstallScript(origin?.trim() || resolveInstallBaseUrlSync()),
    close,
  };
});

export type BotMobileDeviceBridge = Effect.Success<ReturnType<typeof makeBotMobileDeviceBridge>>;
