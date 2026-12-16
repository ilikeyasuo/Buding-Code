import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Base64Url from "effect/encoding/Base64Url";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import * as RelayIdentityVerifier from "t3code-relay/src/auth/RelayIdentityVerifier.ts";

import {
  constantTimeEqual,
  errorResponse,
  jsonResponse,
  readJsonBody,
  requestedOrgId,
  sha256HexWith,
} from "./OpenBotJson.ts";
import { type OpenBotEdition, type OpenBotOrgRole, OpenBotStore } from "./OpenBotStore.ts";

const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const ACCESS_TOKEN_TTL_MS = 60 * 60 * 1000;
const OTP_TTL_MS = 10 * 60 * 1000;
const OTP_RESEND_DELAY_MS = 60 * 1000;
const OTP_MAX_ATTEMPTS = 5;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u;

const OidcExchangeBody = Schema.Struct({
  email: Schema.optional(Schema.String),
  orgId: Schema.optional(Schema.String),
});
const decodeOidcExchangeBody = Schema.decodeUnknownEffect(OidcExchangeBody);

const EmailStartBody = Schema.Struct({
  email: Schema.String,
});
const decodeEmailStartBody = Schema.decodeUnknownEffect(EmailStartBody);

const EmailVerifyBody = Schema.Struct({
  challengeId: Schema.NonEmptyString,
  code: Schema.NonEmptyString,
});
const decodeEmailVerifyBody = Schema.decodeUnknownEffect(EmailVerifyBody);

export interface OpenBotPrincipal {
  readonly userSub: string;
  readonly email: string | null;
  readonly orgId: string | null;
  readonly authMode: "oidc" | "session";
  readonly rawToken: string;
}

export interface OpenBotOtpMessage {
  readonly challengeId: string;
  readonly email: string;
  readonly code: string;
  readonly expiresAt: string;
}

/** Optional delivery hook; defaults to structured logging when SMTP is not configured. */
export class OpenBotOtpDelivery extends Context.Service<
  OpenBotOtpDelivery,
  {
    readonly deliver: (message: OpenBotOtpMessage) => Effect.Effect<void>;
  }
>()("t3code-relay-node/openbot/OpenBotAuth/OpenBotOtpDelivery") {}

export const layerLogOtpDelivery = Layer.succeed(OpenBotOtpDelivery, {
  deliver: Effect.fn("OpenBotOtpDelivery.deliver")((message) =>
    Effect.logInfo("OpenBot email OTP challenge issued (SMTP not configured)", {
      challengeId: message.challengeId,
      email: message.email,
      code: message.code,
      expiresAt: message.expiresAt,
    }),
  ),
});

export class OpenBotAuth extends Context.Service<
  OpenBotAuth,
  {
    readonly authenticate: (
      request: HttpServerRequest.HttpServerRequest,
    ) => Effect.Effect<OpenBotPrincipal | null>;
    readonly requireAuth: (
      request: HttpServerRequest.HttpServerRequest,
    ) => Effect.Effect<OpenBotPrincipal, HttpServerResponse.HttpServerResponse>;
    readonly resolveOrgScope: (
      principal: OpenBotPrincipal,
      orgId: string | null,
    ) => Effect.Effect<
      { readonly orgId: string | null; readonly role: OpenBotOrgRole | null },
      HttpServerResponse.HttpServerResponse
    >;
    readonly canReadResource: (input: {
      readonly principal: OpenBotPrincipal | null;
      readonly resourceOrgId: string | null;
      readonly scopedOrgId: string | null;
    }) => Effect.Effect<boolean>;
    readonly canManageResource: (input: {
      readonly principal: OpenBotPrincipal;
      readonly ownerSub: string;
      readonly resourceOrgId: string | null;
    }) => Effect.Effect<boolean>;
    readonly me: (
      principal: OpenBotPrincipal,
      requestedOrg: string | null,
    ) => Effect.Effect<HttpServerResponse.HttpServerResponse>;
    readonly exchangeOidc: (
      request: HttpServerRequest.HttpServerRequest,
    ) => Effect.Effect<HttpServerResponse.HttpServerResponse>;
    readonly issueAccessToken: (
      request: HttpServerRequest.HttpServerRequest,
    ) => Effect.Effect<HttpServerResponse.HttpServerResponse>;
    readonly logout: (
      request: HttpServerRequest.HttpServerRequest,
    ) => Effect.Effect<HttpServerResponse.HttpServerResponse>;
    readonly startEmailOtp: (
      request: HttpServerRequest.HttpServerRequest,
    ) => Effect.Effect<HttpServerResponse.HttpServerResponse>;
    readonly verifyEmailOtp: (
      request: HttpServerRequest.HttpServerRequest,
    ) => Effect.Effect<HttpServerResponse.HttpServerResponse>;
  }
>()("t3code-relay-node/openbot/OpenBotAuth") {}

function extractBearerToken(request: HttpServerRequest.HttpServerRequest): string | null {
  const header = request.headers.authorization;
  if (!header) return null;
  const match = /^Bearer\s+(\S+)$/iu.exec(header.trim());
  return match?.[1] ?? null;
}

function highestEdition(editions: ReadonlyArray<OpenBotEdition>): OpenBotEdition {
  if (editions.includes("enterprise")) return "enterprise";
  if (editions.includes("team")) return "team";
  return "personal";
}

function formatIsoFromMillis(millis: number): string {
  return DateTime.formatIso(DateTime.makeUnsafe(millis));
}

function parseIsoMillis(iso: string): number {
  const parsed = DateTime.make(iso);
  return parsed._tag === "Some" ? DateTime.toEpochMillis(parsed.value) : 0;
}

export const make = Effect.gen(function* () {
  const store = yield* OpenBotStore;
  const verifier = yield* RelayIdentityVerifier.RelayIdentityVerifier;
  const random = yield* SecureRandom.SecureRandom;
  const digest = yield* Digest.Digest;
  const otpDelivery = yield* Effect.serviceOption(OpenBotOtpDelivery);
  const sha256Hex = (input: string | Uint8Array) => sha256HexWith(digest, input);

  const mintSession = Effect.fn("OpenBotAuth.mintSession")(function* (input: {
    readonly userSub: string;
    readonly email: string | null;
    readonly orgId: string | null;
    readonly ttlMs: number;
  }) {
    const nowMs = yield* Clock.currentTimeMillis;
    const expiresAtMs = nowMs + input.ttlMs;
    const rawToken = Base64Url.encode(yield* random.randomBytes(32));
    const tokenHash = yield* sha256Hex(rawToken);
    yield* store.createAuthSession({
      tokenHash,
      userSub: input.userSub,
      email: input.email,
      orgId: input.orgId,
      expiresAt: formatIsoFromMillis(expiresAtMs),
      createdAt: formatIsoFromMillis(nowMs),
    });
    return { token: rawToken, expiresAtMs };
  });

  const authenticate = Effect.fn("OpenBotAuth.authenticate")(function* (
    request: HttpServerRequest.HttpServerRequest,
  ): Effect.fn.Return<OpenBotPrincipal | null> {
    const token = extractBearerToken(request);
    if (token === null) return null;

    const oidc = yield* verifier.verifyClientBearer(token).pipe(Effect.option);
    if (oidc._tag === "Some") {
      return {
        userSub: oidc.value.sub,
        email: null,
        orgId: null,
        authMode: "oidc",
        rawToken: token,
      };
    }

    const tokenHash = yield* sha256Hex(token);
    const session = yield* store.findAuthSession(tokenHash);
    if (session === null) return null;

    const nowMs = yield* Clock.currentTimeMillis;
    if (parseIsoMillis(session.expiresAt) <= nowMs) {
      yield* store.deleteAuthSession(tokenHash);
      return null;
    }

    return {
      userSub: session.userSub,
      email: session.email,
      orgId: session.orgId,
      authMode: "session",
      rawToken: token,
    };
  });

  const requireAuth = Effect.fn("OpenBotAuth.requireAuth")(function* (
    request: HttpServerRequest.HttpServerRequest,
  ) {
    const principal = yield* authenticate(request);
    if (principal === null) {
      return yield* Effect.fail(errorResponse(401, "unauthorized", "Authentication required."));
    }
    return principal;
  });

  const resolveOrgScope = Effect.fn("OpenBotAuth.resolveOrgScope")(function* (
    principal: OpenBotPrincipal,
    orgId: string | null,
  ) {
    if (orgId === null) {
      return { orgId: null, role: null };
    }
    const member = yield* store.findOrgMember(orgId, principal.userSub);
    if (member === null) {
      return yield* Effect.fail(
        errorResponse(403, "forbidden", "Caller is not a member of the requested organization."),
      );
    }
    return { orgId, role: member.role };
  });

  const canReadResource = Effect.fn("OpenBotAuth.canReadResource")(function* (input: {
    readonly principal: OpenBotPrincipal | null;
    readonly resourceOrgId: string | null;
    readonly scopedOrgId: string | null;
  }) {
    if (input.resourceOrgId === null) return true;
    if (input.principal === null) return false;
    if (input.scopedOrgId !== null && input.scopedOrgId !== input.resourceOrgId) return false;
    const member = yield* store.findOrgMember(input.resourceOrgId, input.principal.userSub);
    return member !== null;
  });

  const canManageResource = Effect.fn("OpenBotAuth.canManageResource")(function* (input: {
    readonly principal: OpenBotPrincipal;
    readonly ownerSub: string;
    readonly resourceOrgId: string | null;
  }) {
    if (input.principal.userSub === input.ownerSub) return true;
    if (input.resourceOrgId === null) return false;
    const member = yield* store.findOrgMember(input.resourceOrgId, input.principal.userSub);
    return member !== null && (member.role === "owner" || member.role === "admin");
  });

  const me = Effect.fn("OpenBotAuth.me")(function* (
    principal: OpenBotPrincipal,
    requestedOrg: string | null,
  ) {
    const organizations = yield* store.listUserOrganizations(principal.userSub);
    const edition = highestEdition(organizations.map((org) => org.edition));
    const activeOrg =
      (requestedOrg ? organizations.find((org) => org.id === requestedOrg) : undefined) ??
      (principal.orgId ? organizations.find((org) => org.id === principal.orgId) : undefined) ??
      organizations[0] ??
      null;
    return jsonResponse({
      userSub: principal.userSub,
      email: principal.email,
      edition,
      organizations: organizations.map((org) => ({
        id: org.id,
        slug: org.slug,
        name: org.name,
        edition: org.edition,
        role: org.role,
        seatLimit: org.seatLimit,
        memberCount: org.memberCount,
        quotas: org.quotas,
        settings: org.settings,
      })),
      activeOrgId: activeOrg?.id ?? null,
    });
  });

  const exchangeOidc = Effect.fn("OpenBotAuth.exchangeOidc")(function* (
    request: HttpServerRequest.HttpServerRequest,
  ) {
    const token = extractBearerToken(request);
    if (token === null) {
      return errorResponse(401, "unauthorized", "OIDC bearer token required.");
    }
    const verified = yield* verifier.verifyClientBearer(token).pipe(Effect.option);
    if (verified._tag === "None") {
      return errorResponse(401, "invalid_oidc_token", "OIDC bearer token verification failed.");
    }

    const rawBody = yield* readJsonBody(request, 64 * 1024).pipe(Effect.orElseSucceed(() => ({})));
    const parsedBody = yield* decodeOidcExchangeBody(rawBody).pipe(
      Effect.orElseSucceed(() => ({}) as typeof OidcExchangeBody.Type),
    );
    const email = parsedBody.email?.trim() ? parsedBody.email.trim().toLowerCase() : null;
    let activeOrgId: string | null = null;
    if (parsedBody.orgId) {
      const membership = yield* store.findOrgMember(parsedBody.orgId, verified.value.sub);
      if (membership === null) {
        return errorResponse(403, "forbidden", "Caller is not a member of the requested org.");
      }
      activeOrgId = parsedBody.orgId;
    }

    const { token: sessionToken, expiresAtMs } = yield* mintSession({
      userSub: verified.value.sub,
      email,
      orgId: activeOrgId,
      ttlMs: SESSION_TTL_MS,
    });

    return jsonResponse(
      {
        sessionToken,
        expiresAt: expiresAtMs,
        user: {
          sub: verified.value.sub,
          email: email ?? `${verified.value.sub}@oidc.local`,
        },
      },
      200,
      { "cache-control": "no-store" },
    );
  });

  const issueAccessToken = Effect.fn("OpenBotAuth.issueAccessToken")(function* (
    request: HttpServerRequest.HttpServerRequest,
  ) {
    const principal = yield* authenticate(request);
    if (principal === null) {
      return errorResponse(401, "unauthorized", "Valid session or OIDC token required.");
    }
    const { token: accessToken, expiresAtMs } = yield* mintSession({
      userSub: principal.userSub,
      email: principal.email,
      orgId: principal.orgId,
      ttlMs: ACCESS_TOKEN_TTL_MS,
    });
    return jsonResponse(
      {
        accessToken,
        expiresAt: expiresAtMs,
      },
      200,
      { "cache-control": "no-store" },
    );
  });

  const logout = Effect.fn("OpenBotAuth.logout")(function* (
    request: HttpServerRequest.HttpServerRequest,
  ) {
    const token = extractBearerToken(request);
    if (token !== null) {
      const tokenHash = yield* sha256Hex(token);
      yield* store.deleteAuthSession(tokenHash);
    }
    return jsonResponse({ ok: true }, 200, { "cache-control": "no-store" });
  });

  const startEmailOtp = Effect.fn("OpenBotAuth.startEmailOtp")(function* (
    request: HttpServerRequest.HttpServerRequest,
  ) {
    const rawBody = yield* readJsonBody(request, 16 * 1024).pipe(Effect.option);
    if (rawBody._tag === "None") {
      return errorResponse(400, "invalid_request", "Expected JSON body with email.");
    }
    const parsed = yield* decodeEmailStartBody(rawBody.value).pipe(Effect.option);
    if (parsed._tag === "None") {
      return errorResponse(400, "invalid_email", "A valid email address is required.");
    }
    const email = parsed.value.email.trim().toLowerCase();
    if (!EMAIL_PATTERN.test(email) || email.length > 254) {
      return errorResponse(400, "invalid_email", "A valid email address is required.");
    }

    const nowMs = yield* Clock.currentTimeMillis;
    const expiresAtMs = nowMs + OTP_TTL_MS;
    const resendAtMs = nowMs + OTP_RESEND_DELAY_MS;
    const challengeId = yield* random.uuidV4();
    const randomBytes = yield* random.randomBytes(4);
    const numeric =
      (((randomBytes[0] ?? 0) << 24) |
        ((randomBytes[1] ?? 0) << 16) |
        ((randomBytes[2] ?? 0) << 8) |
        (randomBytes[3] ?? 0)) >>>
      0;
    const code = String(numeric % 1_000_000).padStart(6, "0");
    const codeHash = yield* sha256Hex(`${challengeId}:${code}`);
    const expiresAtIso = formatIsoFromMillis(expiresAtMs);

    yield* store.createAuthChallenge({
      id: challengeId,
      email,
      codeHash,
      expiresAt: expiresAtIso,
      attempts: 0,
      createdAt: formatIsoFromMillis(nowMs),
    });

    const message: OpenBotOtpMessage = {
      challengeId,
      email,
      code,
      expiresAt: expiresAtIso,
    };
    if (otpDelivery._tag === "Some") {
      yield* otpDelivery.value.deliver(message);
    } else {
      yield* Effect.logInfo("OpenBot email OTP challenge issued (SMTP not configured)", {
        challengeId,
        email,
        code,
        expiresAt: expiresAtIso,
      });
    }

    return jsonResponse(
      {
        challengeId,
        expiresAt: expiresAtMs,
        resendAt: resendAtMs,
      },
      200,
      { "cache-control": "no-store" },
    );
  });

  const verifyEmailOtp = Effect.fn("OpenBotAuth.verifyEmailOtp")(function* (
    request: HttpServerRequest.HttpServerRequest,
  ) {
    const rawBody = yield* readJsonBody(request, 16 * 1024).pipe(Effect.option);
    if (rawBody._tag === "None") {
      return errorResponse(400, "invalid_request", "Expected JSON body with challengeId and code.");
    }
    const parsed = yield* decodeEmailVerifyBody(rawBody.value).pipe(Effect.option);
    if (parsed._tag === "None") {
      return errorResponse(400, "invalid_request", "challengeId and code are required.");
    }

    const challenge = yield* store.findAuthChallenge(parsed.value.challengeId);
    const nowMs = yield* Clock.currentTimeMillis;
    if (challenge === null || parseIsoMillis(challenge.expiresAt) <= nowMs) {
      if (challenge !== null) {
        yield* store.deleteAuthChallenge(challenge.id);
      }
      return errorResponse(401, "invalid_code", "Verification code is invalid or expired.");
    }
    if (challenge.attempts >= OTP_MAX_ATTEMPTS) {
      yield* store.deleteAuthChallenge(challenge.id);
      return errorResponse(429, "too_many_attempts", "Too many verification attempts.");
    }

    const candidateHash = yield* sha256Hex(`${challenge.id}:${parsed.value.code.trim()}`);
    if (!constantTimeEqual(candidateHash, challenge.codeHash)) {
      yield* store.incrementAuthChallengeAttempts(challenge.id);
      return errorResponse(401, "invalid_code", "Verification code is invalid or expired.");
    }

    yield* store.deleteAuthChallenge(challenge.id);
    const userSub = `email:${challenge.email}`;
    const { token: sessionToken, expiresAtMs } = yield* mintSession({
      userSub,
      email: challenge.email,
      orgId: null,
      ttlMs: SESSION_TTL_MS,
    });

    return jsonResponse(
      {
        sessionToken,
        expiresAt: expiresAtMs,
        user: {
          sub: userSub,
          email: challenge.email,
        },
      },
      200,
      { "cache-control": "no-store" },
    );
  });

  return OpenBotAuth.of({
    authenticate,
    requireAuth,
    resolveOrgScope,
    canReadResource,
    canManageResource,
    me,
    exchangeOidc,
    issueAccessToken,
    logout,
    startEmailOtp,
    verifyEmailOtp,
  });
});

export const layer = Layer.effect(OpenBotAuth, make);

export const layerRoutes = HttpRouter.use((router) =>
  Effect.gen(function* () {
    const auth = yield* OpenBotAuth;
    yield* router.add(
      "GET",
      "/v1/openbot/me",
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        return yield* auth.requireAuth(request).pipe(
          Effect.flatMap((principal) => auth.me(principal, requestedOrgId(request))),
          Effect.catch(Effect.succeed),
        );
      }),
    );
    yield* router.add(
      "POST",
      "/v1/auth/oidc/exchange",
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        return yield* auth.exchangeOidc(request);
      }),
    );
    yield* router.add(
      "POST",
      "/v1/auth/access-token",
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        return yield* auth.issueAccessToken(request);
      }),
    );
    yield* router.add(
      "POST",
      "/v1/auth/logout",
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        return yield* auth.logout(request);
      }),
    );
    yield* router.add(
      "POST",
      "/v1/auth/email/start",
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        return yield* auth.startEmailOtp(request);
      }),
    );
    yield* router.add(
      "POST",
      "/v1/auth/email/verify",
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        return yield* auth.verifyEmailOtp(request);
      }),
    );
  }),
);
