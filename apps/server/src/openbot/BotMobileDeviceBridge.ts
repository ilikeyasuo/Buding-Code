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
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as Option from "effect/Option";

const shellQuoteSingle = (value: string): string => `'${value.replaceAll("'", "'\\''")}'`;
const sha256Hex = (value: string): Effect.Effect<string> =>
  Effect.promise(async () => {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
    return Hex.encode(new Uint8Array(digest));
  });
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
  readonly digest: string;
  readonly label: string | null;
  readonly createdAt: string;
  readonly expiresAtMs: number;
  used: boolean;
}

const refused = (message: string) => new OpenBotChannelError({ reason: "refused", message });
const notFound = (message: string) => new OpenBotChannelError({ reason: "not-found", message });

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
) {
  const random = yield* SecureRandom.SecureRandom;
  const pending = new Map<string, PendingMobileEntry>();
  const installTokens = new Map<string, StoredInstallToken>();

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
    }) {
      const nowMs = yield* Clock.currentTimeMillis;
      for (const [id, token] of installTokens) {
        if (token.expiresAtMs <= nowMs || token.used) installTokens.delete(id);
      }
      const ttlMinutes = Math.max(
        5,
        Math.min(30, Math.floor(input.expiresInMinutes ?? DEFAULT_INSTALL_TTL_MINUTES)),
      );
      const rawToken = `${yield* random.uuidV4()}${yield* random.uuidV4()}`.replaceAll("-", "");
      const digest = yield* sha256Hex(rawToken);
      const expiresAtMs = nowMs + ttlMinutes * 60_000;
      const expiresAt = isoFromMs(expiresAtMs);
      const id = yield* random.uuidV4();
      installTokens.set(id, {
        digest,
        label: input.label?.trim() || null,
        createdAt: isoFromMs(nowMs),
        expiresAtMs,
        used: false,
      });
      const baseUrl = (input.installBaseUrl?.trim() || "https://get.openbot.app").replace(
        /\/+$/u,
        "",
      );
      const hostFlag = input.hostName?.trim()
        ? ` --name ${shellQuoteSingle(input.hostName.trim())}`
        : "";
      const installScriptUrl = shellQuoteSingle(`${baseUrl}/install.sh`);
      const command = `curl -fsSL ${installScriptUrl} | sh -s -- --token ${rawToken}${hostFlag}`;
      return {
        id,
        command,
        expiresAt,
        ttlMinutes,
        oneTime: true as const,
        safetyNotice:
          "One-time install command valid for " +
          `${ttlMinutes} minutes. Run as root over SSH on a Linux server or VPS; never save, share, or log this token.`,
      };
    },
  );

  const consumeInstallToken = Effect.fn("BotMobileDeviceBridge.consumeInstallToken")(function* (
    rawToken: string,
  ) {
    const nowMs = yield* Clock.currentTimeMillis;
    const digest = yield* sha256Hex(rawToken.trim());
    for (const [id, entry] of installTokens) {
      if (entry.digest === digest) {
        if (entry.used || entry.expiresAtMs <= nowMs) {
          installTokens.delete(id);
          return { valid: false as const };
        }
        entry.used = true;
        return { valid: true as const, label: entry.label };
      }
    }
    return { valid: false as const };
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
    close,
  };
});

export type BotMobileDeviceBridge = Effect.Success<ReturnType<typeof makeBotMobileDeviceBridge>>;
