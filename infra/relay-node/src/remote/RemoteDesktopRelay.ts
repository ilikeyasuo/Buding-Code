import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Base64Url from "effect/encoding/Base64Url";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import type * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import {
  formatRemoteDesktopCode,
  normalizeRemoteDesktopCode,
  REMOTE_DESKTOP_LIMITS,
  RemoteDesktopAuthMode,
  RemoteDesktopCliStatus,
  RemoteDesktopSignalMessage,
  RemoteDesktopSignalSender,
  RemoteDesktopStatus,
  RemoteDesktopTransportPreference,
  type RemoteDesktopSignalEnvelope,
} from "../../../../packages/contracts/src/remoteDesktop.ts";
import {
  constantTimeEqual,
  errorResponse,
  jsonResponse,
  readJsonBody,
  requestSearchParams,
} from "../openbot/OpenBotJson.ts";

const DEFAULT_HOST_TTL_SECONDS = 120;
const MIN_HOST_TTL_SECONDS = 15;
const MAX_HOST_TTL_SECONDS = 600;
const DEFAULT_SESSION_TTL_MS = 10 * 60_000;
const DEFAULT_RATE_WINDOW_MS = 60_000;
const DEFAULT_MAX_LOOKUPS_PER_IP = 10;
const DEFAULT_MAX_LOOKUPS_PER_CODE = 10;
const DEFAULT_MAX_HOSTS = 4_096;
const DEFAULT_MAX_SESSIONS = 4_096;
const DEFAULT_MAX_SIGNALS_PER_SESSION = REMOTE_DESKTOP_LIMITS.maxSignalsPerSession;
const MAX_REGISTER_BODY_BYTES = 32 * 1024;
const MAX_LOOKUP_BODY_BYTES = 16 * 1024;
const MAX_SIGNAL_BODY_BYTES = 5 * 1024 * 1024;

const RegisterHostBody = Schema.Struct({
  remoteCode: Schema.NonEmptyString.check(Schema.isMaxLength(32)),
  p2pEndpoints: Schema.Array(Schema.NonEmptyString.check(Schema.isMaxLength(512))).check(
    Schema.isMaxLength(REMOTE_DESKTOP_LIMITS.maxEndpoints),
  ),
  authMode: RemoteDesktopAuthMode,
  hasPermanentPassword: Schema.Boolean,
  desktopStatus: Schema.optionalKey(RemoteDesktopStatus),
  cliStatus: Schema.optionalKey(RemoteDesktopCliStatus),
  deviceName: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(256))),
  platform: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(128))),
  ttlSeconds: Schema.optionalKey(Schema.Number),
  hostSecret: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(256))),
});
const decodeRegisterHostBody = Schema.decodeUnknownEffect(RegisterHostBody);

const LookupHostBody = Schema.Struct({
  remoteCode: Schema.NonEmptyString.check(Schema.isMaxLength(32)),
  transportPreference: Schema.optionalKey(RemoteDesktopTransportPreference),
  guestLabel: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(256))),
});
const decodeLookupHostBody = Schema.decodeUnknownEffect(LookupHostBody);

const PostSignalBody = Schema.Struct({
  signal: RemoteDesktopSignalMessage,
  sender: Schema.optionalKey(RemoteDesktopSignalSender),
  relayTicket: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(256))),
  hostSecret: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(256))),
});
const decodePostSignalBody = Schema.decodeUnknownEffect(PostSignalBody);

interface RegisteredHostRecord {
  readonly normalizedCode: string;
  readonly formattedCode: string;
  readonly hostSecret: string;
  p2pEndpoints: readonly string[];
  authMode: RemoteDesktopAuthMode;
  hasPermanentPassword: boolean;
  desktopStatus: RemoteDesktopStatus;
  cliStatus: RemoteDesktopCliStatus;
  deviceName: string;
  platform: string;
  updatedAtMs: number;
  expiresAtMs: number;
}

interface RelaySignalSessionRecord {
  readonly sessionId: string;
  readonly normalizedCode: string;
  readonly relayTicket: string;
  readonly hostSecret: string;
  readonly createdAtMs: number;
  expiresAtMs: number;
  nextSeq: number;
  readonly signals: RemoteDesktopSignalEnvelope[];
}

export interface RemoteDesktopRelayOptions {
  readonly sessionTtlMs?: number;
  readonly rateWindowMs?: number;
  readonly maxLookupsPerIp?: number;
  readonly maxLookupsPerCode?: number;
  readonly maxHosts?: number;
  readonly maxSessions?: number;
  readonly maxSignalsPerSession?: number;
  readonly now?: () => number;
}

export class RemoteDesktopRelay extends Context.Service<
  RemoteDesktopRelay,
  {
    readonly registerHost: (
      request: HttpServerRequest.HttpServerRequest,
    ) => Effect.Effect<HttpServerResponse.HttpServerResponse>;
    readonly lookupHost: (
      request: HttpServerRequest.HttpServerRequest,
    ) => Effect.Effect<HttpServerResponse.HttpServerResponse>;
    readonly postSignal: (
      request: HttpServerRequest.HttpServerRequest,
      sessionId: string,
    ) => Effect.Effect<HttpServerResponse.HttpServerResponse>;
    readonly pollSignals: (
      request: HttpServerRequest.HttpServerRequest,
      sessionId: string,
    ) => Effect.Effect<HttpServerResponse.HttpServerResponse>;
    readonly pruneExpired: Effect.Effect<{
      readonly hosts: number;
      readonly sessions: number;
      readonly rateBuckets: number;
    }>;
  }
>()("t3code-relay-node/remote/RemoteDesktopRelay") {}

const isoFromMs = (ms: number): string => DateTime.formatIso(DateTime.makeUnsafe(ms));

const clampTtlSeconds = (raw: number | undefined): number => {
  if (raw === undefined || !Number.isFinite(raw)) return DEFAULT_HOST_TTL_SECONDS;
  return Math.max(MIN_HOST_TTL_SECONDS, Math.min(MAX_HOST_TTL_SECONDS, Math.round(raw)));
};

function extractClientIp(request: HttpServerRequest.HttpServerRequest): string {
  const forwarded = request.headers["x-forwarded-for"];
  if (typeof forwarded === "string" && forwarded.trim().length > 0) {
    const first = forwarded.split(",")[0]?.trim();
    if (first && first.length > 0) return first.slice(0, 128);
  }
  const realIp = request.headers["x-real-ip"];
  if (typeof realIp === "string" && realIp.trim().length > 0) {
    return realIp.trim().slice(0, 128);
  }
  return "unknown";
}

function extractAuthCredentials(
  request: HttpServerRequest.HttpServerRequest,
  bodyCredentials?: { readonly relayTicket?: string; readonly hostSecret?: string },
): { readonly relayTicket: string | null; readonly hostSecret: string | null } {
  const bearerHeader = request.headers.authorization;
  const bearerToken =
    typeof bearerHeader === "string" && bearerHeader.toLowerCase().startsWith("bearer ")
      ? bearerHeader.slice(7).trim()
      : null;

  const ticketHeader = request.headers["x-relay-ticket"]?.trim() || null;
  const secretHeader = request.headers["x-host-secret"]?.trim() || null;
  const queryTicket = requestSearchParams(request).get("ticket")?.trim() || null;
  const queryHostSecret = requestSearchParams(request).get("hostSecret")?.trim() || null;

  const relayTicket =
    ticketHeader ?? bodyCredentials?.relayTicket?.trim() ?? queryTicket ?? bearerToken ?? null;
  const hostSecret =
    secretHeader ?? bodyCredentials?.hostSecret?.trim() ?? queryHostSecret ?? bearerToken ?? null;

  return { relayTicket, hostSecret };
}

function authorizeSessionCaller(
  session: RelaySignalSessionRecord,
  credentials: { readonly relayTicket: string | null; readonly hostSecret: string | null },
): "host" | "viewer" | null {
  if (
    credentials.hostSecret !== null &&
    credentials.hostSecret.length > 0 &&
    constantTimeEqual(credentials.hostSecret, session.hostSecret)
  ) {
    return "host";
  }
  if (
    credentials.relayTicket !== null &&
    credentials.relayTicket.length > 0 &&
    constantTimeEqual(credentials.relayTicket, session.relayTicket)
  ) {
    return "viewer";
  }
  return null;
}

export const makeRemoteDesktopRelay = Effect.fn("RemoteDesktopRelay.make")(function* (
  options?: RemoteDesktopRelayOptions,
) {
  const random = yield* SecureRandom.SecureRandom;
  const sessionTtlMs = Math.max(1_000, options?.sessionTtlMs ?? DEFAULT_SESSION_TTL_MS);
  const rateWindowMs = Math.max(1_000, options?.rateWindowMs ?? DEFAULT_RATE_WINDOW_MS);
  const maxLookupsPerIp = Math.max(1, options?.maxLookupsPerIp ?? DEFAULT_MAX_LOOKUPS_PER_IP);
  const maxLookupsPerCode = Math.max(1, options?.maxLookupsPerCode ?? DEFAULT_MAX_LOOKUPS_PER_CODE);
  const maxHosts = Math.max(1, options?.maxHosts ?? DEFAULT_MAX_HOSTS);
  const maxSessions = Math.max(1, options?.maxSessions ?? DEFAULT_MAX_SESSIONS);
  const maxSignalsPerSession = Math.max(
    1,
    options?.maxSignalsPerSession ?? DEFAULT_MAX_SIGNALS_PER_SESSION,
  );
  const currentTimeMillis: Effect.Effect<number> = options?.now
    ? Effect.sync(options.now)
    : Clock.currentTimeMillis;

  const hosts = new Map<string, RegisteredHostRecord>();
  const sessions = new Map<string, RelaySignalSessionRecord>();
  const ipRateBuckets = new Map<string, number[]>();
  const codeRateBuckets = new Map<string, number[]>();

  const pruneBuckets = (buckets: Map<string, number[]>, nowMs: number): number => {
    let removed = 0;
    const cutoff = nowMs - rateWindowMs;
    for (const [key, timestamps] of buckets) {
      const active = timestamps.filter((ts) => ts > cutoff);
      if (active.length === 0) {
        buckets.delete(key);
        removed += 1;
      } else if (active.length !== timestamps.length) {
        buckets.set(key, active);
      }
    }
    return removed;
  };

  const prune = (nowMs: number) => {
    let removedHosts = 0;
    for (const [code, host] of hosts) {
      if (host.expiresAtMs <= nowMs) {
        hosts.delete(code);
        removedHosts += 1;
      }
    }

    let removedSessions = 0;
    for (const [sessionId, session] of sessions) {
      if (session.expiresAtMs <= nowMs) {
        sessions.delete(sessionId);
        removedSessions += 1;
      }
    }

    const removedBuckets =
      pruneBuckets(ipRateBuckets, nowMs) + pruneBuckets(codeRateBuckets, nowMs);

    return {
      hosts: removedHosts,
      sessions: removedSessions,
      rateBuckets: removedBuckets,
    };
  };

  const checkRateLimit = (
    buckets: Map<string, number[]>,
    key: string,
    limit: number,
    nowMs: number,
  ): { readonly allowed: boolean; readonly retryAfterSeconds: number } => {
    const cutoff = nowMs - rateWindowMs;
    const current = (buckets.get(key) ?? []).filter((ts) => ts > cutoff);
    if (current.length >= limit) {
      const oldest = current[0] ?? nowMs;
      const retryAfterMs = Math.max(1_000, oldest + rateWindowMs - nowMs);
      buckets.set(key, current);
      return {
        allowed: false,
        retryAfterSeconds: Math.ceil(retryAfterMs / 1_000),
      };
    }
    current.push(nowMs);
    buckets.set(key, current);
    return { allowed: true, retryAfterSeconds: 0 };
  };

  const registerHost = Effect.fn("RemoteDesktopRelay.registerHost")(function* (
    request: HttpServerRequest.HttpServerRequest,
  ) {
    const rawBody = yield* readJsonBody(request, MAX_REGISTER_BODY_BYTES).pipe(Effect.option);
    if (rawBody._tag === "None") {
      return errorResponse(400, "invalid_request", "Expected valid JSON registration body.");
    }

    const parsed = yield* decodeRegisterHostBody(rawBody.value).pipe(Effect.option);
    if (parsed._tag === "None") {
      return errorResponse(400, "invalid_request", "Invalid remote desktop registration payload.");
    }

    const normalizedCode = normalizeRemoteDesktopCode(parsed.value.remoteCode);
    const formattedCode = formatRemoteDesktopCode(parsed.value.remoteCode);
    if (normalizedCode === null || formattedCode === null) {
      return errorResponse(400, "invalid_code", "Remote code must contain exactly 9 digits.");
    }

    const nowMs = yield* currentTimeMillis;
    prune(nowMs);

    const existing = hosts.get(normalizedCode);
    const providedSecret = parsed.value.hostSecret?.trim();
    if (existing) {
      if (!providedSecret || !constantTimeEqual(providedSecret, existing.hostSecret)) {
        return errorResponse(
          409,
          "code_conflict",
          "Remote code is already registered by another host.",
        );
      }
    } else if (hosts.size >= maxHosts) {
      return errorResponse(429, "capacity_reached", "Too many active remote desktop hosts.");
    }

    const ttlSeconds = clampTtlSeconds(parsed.value.ttlSeconds);
    const expiresAtMs = nowMs + ttlSeconds * 1_000;
    const hostSecret =
      existing?.hostSecret ??
      (providedSecret && providedSecret.length >= 16
        ? providedSecret
        : Base64Url.encode(yield* random.randomBytes(24)));

    const dedupedEndpoints = [...new Set(parsed.value.p2pEndpoints.map((ep) => ep.trim()))].filter(
      (ep) => ep.length > 0,
    );

    const record: RegisteredHostRecord = {
      normalizedCode,
      formattedCode,
      hostSecret,
      p2pEndpoints: dedupedEndpoints,
      authMode: parsed.value.authMode,
      hasPermanentPassword: parsed.value.hasPermanentPassword,
      desktopStatus: parsed.value.desktopStatus ?? "ready",
      cliStatus: parsed.value.cliStatus ?? "ready",
      deviceName: parsed.value.deviceName?.trim() || "Remote Host",
      platform: parsed.value.platform?.trim() || "unknown",
      updatedAtMs: nowMs,
      expiresAtMs,
    };
    hosts.set(normalizedCode, record);

    return jsonResponse(
      {
        registered: true,
        remoteCode: record.formattedCode,
        hostSecret: record.hostSecret,
        ttlSeconds,
        expiresAt: isoFromMs(expiresAtMs),
      },
      200,
      { "cache-control": "no-store" },
    );
  });

  const lookupHost = Effect.fn("RemoteDesktopRelay.lookupHost")(function* (
    request: HttpServerRequest.HttpServerRequest,
  ) {
    const rawBody = yield* readJsonBody(request, MAX_LOOKUP_BODY_BYTES).pipe(Effect.option);
    if (rawBody._tag === "None") {
      return errorResponse(400, "invalid_request", "Expected valid JSON lookup body.");
    }

    const parsed = yield* decodeLookupHostBody(rawBody.value).pipe(Effect.option);
    if (parsed._tag === "None") {
      return errorResponse(400, "invalid_request", "Invalid remote desktop lookup payload.");
    }

    const normalizedCode = normalizeRemoteDesktopCode(parsed.value.remoteCode);
    if (normalizedCode === null) {
      return errorResponse(400, "invalid_code", "Remote code must contain exactly 9 digits.");
    }

    const nowMs = yield* currentTimeMillis;
    prune(nowMs);

    const clientIp = extractClientIp(request);
    const ipLimit = checkRateLimit(ipRateBuckets, clientIp, maxLookupsPerIp, nowMs);
    if (!ipLimit.allowed) {
      return jsonResponse(
        {
          error: "rate_limited",
          message: "Too many remote code lookups from this address.",
          retryAfterSeconds: ipLimit.retryAfterSeconds,
        },
        429,
        {
          "cache-control": "no-store",
          "retry-after": String(ipLimit.retryAfterSeconds),
        },
      );
    }

    const codeLimit = checkRateLimit(codeRateBuckets, normalizedCode, maxLookupsPerCode, nowMs);
    if (!codeLimit.allowed) {
      return jsonResponse(
        {
          error: "rate_limited",
          message: "Too many lookup attempts for this remote code.",
          retryAfterSeconds: codeLimit.retryAfterSeconds,
        },
        429,
        {
          "cache-control": "no-store",
          "retry-after": String(codeLimit.retryAfterSeconds),
        },
      );
    }

    const host = hosts.get(normalizedCode);
    if (!host) {
      return errorResponse(404, "not_found", "Remote desktop host not found or offline.");
    }

    if (sessions.size >= maxSessions) {
      return errorResponse(429, "capacity_reached", "Too many active relay sessions.");
    }

    const sessionId = `rd-relay-${Base64Url.encode(yield* random.randomBytes(12))}`;
    const relayTicket = Base64Url.encode(yield* random.randomBytes(24));
    const expiresAtMs = nowMs + sessionTtlMs;

    sessions.set(sessionId, {
      sessionId,
      normalizedCode,
      relayTicket,
      hostSecret: host.hostSecret,
      createdAtMs: nowMs,
      expiresAtMs,
      nextSeq: 1,
      signals: [],
    });

    const preference = parsed.value.transportPreference ?? "prefer_p2p";
    const transport =
      preference === "force_relay" || host.p2pEndpoints.length === 0 ? "relay" : "p2p";

    return jsonResponse(
      {
        remoteCode: host.formattedCode,
        p2pEndpoints: preference === "force_relay" ? [] : host.p2pEndpoints,
        authMode: host.authMode,
        hasPermanentPassword: host.hasPermanentPassword,
        desktopStatus: host.desktopStatus,
        cliStatus: host.cliStatus,
        deviceName: host.deviceName,
        platform: host.platform,
        sessionId,
        relayTicket,
        transport,
        expiresAt: isoFromMs(expiresAtMs),
      },
      200,
      { "cache-control": "no-store" },
    );
  });

  const postSignal = Effect.fn("RemoteDesktopRelay.postSignal")(function* (
    request: HttpServerRequest.HttpServerRequest,
    rawSessionId: string,
  ) {
    const sessionId = decodeURIComponent(rawSessionId).trim();
    const nowMs = yield* currentTimeMillis;
    prune(nowMs);

    const session = sessions.get(sessionId);
    if (!session) {
      return errorResponse(404, "session_not_found", "Relay session not found or expired.");
    }

    const rawBody = yield* readJsonBody(request, MAX_SIGNAL_BODY_BYTES).pipe(Effect.option);
    if (rawBody._tag === "None") {
      return errorResponse(400, "invalid_request", "Expected valid JSON signal body.");
    }

    const parsed = yield* decodePostSignalBody(rawBody.value).pipe(Effect.option);
    if (parsed._tag === "None") {
      return errorResponse(400, "invalid_signal", "Invalid remote desktop signal payload.");
    }

    const credentials = extractAuthCredentials(request, {
      ...(parsed.value.relayTicket !== undefined ? { relayTicket: parsed.value.relayTicket } : {}),
      ...(parsed.value.hostSecret !== undefined ? { hostSecret: parsed.value.hostSecret } : {}),
    });
    const callerRole = authorizeSessionCaller(session, credentials);
    if (callerRole === null) {
      return errorResponse(403, "forbidden", "Valid relay ticket or host secret is required.");
    }

    const seq = session.nextSeq;
    session.nextSeq += 1;
    session.expiresAtMs = nowMs + sessionTtlMs;

    const envelope: RemoteDesktopSignalEnvelope = {
      seq,
      sender: callerRole,
      at: isoFromMs(nowMs),
      signal: parsed.value.signal,
    };
    session.signals.push(envelope);
    while (session.signals.length > maxSignalsPerSession) {
      session.signals.shift();
    }

    return jsonResponse(
      {
        accepted: true,
        sessionId: session.sessionId,
        seq,
        sender: callerRole,
        expiresAt: isoFromMs(session.expiresAtMs),
      },
      202,
      { "cache-control": "no-store" },
    );
  });

  const pollSignals = Effect.fn("RemoteDesktopRelay.pollSignals")(function* (
    request: HttpServerRequest.HttpServerRequest,
    rawSessionId: string,
  ) {
    const sessionId = decodeURIComponent(rawSessionId).trim();
    const nowMs = yield* currentTimeMillis;
    prune(nowMs);

    const session = sessions.get(sessionId);
    if (!session) {
      return errorResponse(404, "session_not_found", "Relay session not found or expired.");
    }

    const credentials = extractAuthCredentials(request);
    const callerRole = authorizeSessionCaller(session, credentials);
    if (callerRole === null) {
      return errorResponse(403, "forbidden", "Valid relay ticket or host secret is required.");
    }

    const params = requestSearchParams(request);
    const rawSinceSeq = Number(params.get("sinceSeq") ?? "0");
    const sinceSeq = Number.isFinite(rawSinceSeq) && rawSinceSeq > 0 ? Math.floor(rawSinceSeq) : 0;
    const excludeSelf = params.get("excludeSelf") === "1" || params.get("excludeSelf") === "true";

    session.expiresAtMs = nowMs + sessionTtlMs;
    const signals = session.signals.filter(
      (entry) => entry.seq > sinceSeq && (!excludeSelf || entry.sender !== callerRole),
    );

    return jsonResponse(
      {
        sessionId: session.sessionId,
        signals,
        nextSeq: session.nextSeq,
        expiresAt: isoFromMs(session.expiresAtMs),
      },
      200,
      { "cache-control": "no-store" },
    );
  });

  const pruneExpired = Effect.gen(function* () {
    const nowMs = yield* currentTimeMillis;
    return prune(nowMs);
  });

  return RemoteDesktopRelay.of({
    registerHost,
    lookupHost,
    postSignal,
    pollSignals,
    pruneExpired,
  });
});

export const make = makeRemoteDesktopRelay();

export const layer = Layer.effect(RemoteDesktopRelay, make);

export const layerWithOptions = (options: RemoteDesktopRelayOptions) =>
  Layer.effect(RemoteDesktopRelay, makeRemoteDesktopRelay(options));

export const layerRoutes = HttpRouter.use((router) =>
  Effect.gen(function* () {
    const relay = yield* RemoteDesktopRelay;

    yield* router.add(
      "POST",
      "/v1/remote-desktop/register",
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        return yield* relay.registerHost(request);
      }),
    );

    yield* router.add(
      "POST",
      "/v1/remote-desktop/lookup",
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        return yield* relay.lookupHost(request);
      }),
    );

    yield* router.add(
      "POST",
      "/v1/remote-desktop/signal/:sessionId",
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const params = yield* HttpRouter.params;
        return yield* relay.postSignal(request, params.sessionId ?? "");
      }),
    );

    yield* router.add(
      "GET",
      "/v1/remote-desktop/signal/:sessionId",
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const params = yield* HttpRouter.params;
        return yield* relay.pollSignals(request, params.sessionId ?? "");
      }),
    );
  }),
);

export const layerRoutesWithService = (options?: RemoteDesktopRelayOptions) =>
  layerRoutes.pipe(Layer.provide(options ? layerWithOptions(options) : layer));
