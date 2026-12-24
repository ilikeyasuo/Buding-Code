import * as Hex from "effect/encoding/Hex";
import type {
  OpenBotMarketplaceInput,
  OpenBotMarketplaceResult,
} from "@t3tools/contracts/openbotMarketplace";
import {
  AccountAccessTokens,
  CentralAuthOperationError,
  CentralAuthTransport,
  authCall,
  authDecode,
} from "@t3tools/openbot-vendor";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import { ServerSecretStore } from "../auth/ServerSecretStore.ts";

const challenge = Schema.decodeUnknownSync(
  Schema.Struct({
    challengeId: Schema.NonEmptyString,
    expiresAt: Schema.Number,
    resendAt: Schema.optional(Schema.Number),
  }),
);
const session = Schema.Struct({
  sessionToken: Schema.NonEmptyString,
  user: Schema.Struct({ email: Schema.NonEmptyString }),
});
const decodeSession = Schema.decodeUnknownSync(session);
const stored = Schema.fromJsonString(session);
const error = (message: string) => new CentralAuthOperationError({ cause: new Error(message) });
const storageError = () => error("Could not access the OpenBot sign-in on this host.");
const body = Schema.encodeSync(Schema.fromJsonString(Schema.Record(Schema.String, Schema.String)));
const originFor = (configured: string | undefined) => {
  const url = URL.parse(configured ?? "https://api.openbot.run");
  if (!url || url.username || url.password || url.pathname != "/" || url.search || url.hash) return;
  if (
    url.protocol == "https:" ||
    (url.protocol == "http:" && (url.hostname == "localhost" || url.hostname == "127.0.0.1"))
  )
    return url.origin;
};

const isPublicMarketplaceRead = (path: string, method: string | undefined): boolean => {
  if ((method ?? "GET").toUpperCase() !== "GET") return false;
  const rawPathname = URL.parse(path, "https://api.openbot.run")?.pathname ?? "";
  const pathname = rawPathname.replace(/\/+$/u, "");
  if (
    pathname === "/v1/marketplace/agents/mine" ||
    pathname === "/v1/skills/mine" ||
    pathname === "/v1/agent-templates/mine"
  ) {
    return false;
  }
  return (
    pathname === "/v1/marketplace/agents" ||
    pathname.startsWith("/v1/marketplace/agents/") ||
    pathname === "/v1/skills" ||
    pathname.startsWith("/v1/skills/") ||
    /^\/v1\/agent-templates\/(?!mine$)[^/]+(?:\/avatar)?$/u.test(pathname)
  );
};

type AccountInput = Extract<
  OpenBotMarketplaceInput,
  { _tag: "account" | "start" | "verify" | "logout" }
>;

export const makeBotMarketplaceAccount = Effect.fn("BotMarketplaceAccount.make")(function* () {
  const fetch = yield* FetchHttpClient.Fetch;
  const random = yield* SecureRandom.SecureRandom;
  const secrets = yield* ServerSecretStore;
  const env = yield* HostProcess.Environment;
  const origin = originFor(env.OPENBOT_AUTH_API_URL ?? env.T3CODE_RELAY_URL);
  const gate = yield* Semaphore.make(1);
  const tokens = new AccountAccessTokens();
  const transport = yield* CentralAuthTransport.pipe(
    Effect.provide(
      CentralAuthTransport.layer((url, init) =>
        fetch(url, { ...init, redirect: "error", credentials: "omit", cache: "no-store" }),
      ),
    ),
  );
  // A self-hosted account must never authenticate to a different origin after a restart.
  const digest = yield* Effect.promise(() =>
    crypto.subtle.digest("SHA-256", new TextEncoder().encode(origin)),
  );
  const name = "openbot-account-" + Hex.encode(new Uint8Array(digest));
  const read = secrets.get(name).pipe(
    Effect.flatMap((value) =>
      Option.isSome(value)
        ? Schema.decodeEffect(stored)(new TextDecoder().decode(value.value))
        : Effect.succeed(null),
    ),
    Effect.mapError(storageError),
  );
  const resolveApiUrl = (path: string) => new URL(path, origin).href;
  const endRevokedSession = Effect.fn("BotMarketplaceAccount.endRevokedSession")(function* (
    sessionToken: string,
    confirmed: boolean,
  ) {
    if (!confirmed) {
      const checkUrl = URL.parse("/v1/me", origin);
      if (!origin || !checkUrl) return;
      const check = yield* transport
        .fetch(checkUrl, {
          method: "GET",
          headers: { Authorization: "Bearer " + sessionToken },
          signal: AbortSignal.timeout(15_000),
        })
        .pipe(Effect.option);
      if (Option.isNone(check) || check.value.status !== 401) return;
    }
    const latest = yield* read.pipe(Effect.orElseSucceed(() => null));
    if (latest?.sessionToken !== sessionToken) return;
    tokens.forget(sessionToken);
    yield* secrets.remove(name).pipe(Effect.ignore);
    yield* Effect.logWarning(
      "The account service ended the OpenBot session. This host is signed out.",
    );
  });

  const request = Effect.fn("BotMarketplaceAccount.request")(function* (
    path: string,
    init: RequestInit,
    authorize: boolean,
    timeout = 30000,
  ) {
    const url = URL.parse(path, origin);
    if (!origin || !url || url.origin != origin || url.username || url.password)
      return yield* error("Invalid OpenBot account service URL.");
    const send = (token?: string) => {
      const headers = new Headers(init.headers);
      if (token) headers.set("Authorization", "Bearer " + token);
      return transport.fetch(url, { ...init, headers, signal: AbortSignal.timeout(timeout) });
    };
    const account = authorize ? yield* read : null;
    if (authorize && account === null && !isPublicMarketplaceRead(path, init.method))
      return yield* error("Sign in to OpenBot to use the marketplace.");
    const response = account
      ? yield* tokens.send(
          {
            apiUrl: origin,
            sessionToken: account.sessionToken,
            path,
            method: init.method,
            fetch: (url, init) =>
              fetch(url, { ...init, redirect: "error", credentials: "omit", cache: "no-store" }),
          },
          send,
        )
      : yield* send();
    if (!response.ok) {
      if (response.status == 401 && !authorize)
        return yield* error("The OpenBot verification code is invalid or expired.");
      if (response.status == 401) {
        if (account && path !== "/v1/auth/logout") {
          yield* endRevokedSession(account.sessionToken, path === "/v1/me");
        }
        return yield* error("Sign in to OpenBot again.");
      }
      if (response.status == 429)
        return yield* error("Too many OpenBot requests. Try again later.");
      return yield* error(`OpenBot request failed (HTTP ${response.status}).`);
    }
    return response;
  });
  const json = <T>(
    path: string,
    init: RequestInit,
    decode: (data: unknown) => T,
    authorize: boolean,
    timeout?: number,
  ) =>
    request(path, init, authorize, timeout).pipe(
      Effect.flatMap((response) => authCall(() => response.json())),
      Effect.flatMap((data) =>
        authDecode(() => decode(data)).pipe(
          Effect.mapError(() => error("Invalid response from the OpenBot account service.")),
        ),
      ),
    );
  const api = {
    resolveApiUrl,
    requestAuthorized: <T>(
      path: string,
      init: RequestInit,
      decode: (data: unknown) => T,
      timeout?: number,
    ) => json(path, init, decode, true, timeout),
    downloadAuthorized: (path: string, timeout?: number) =>
      request(path, { method: "GET" }, true, timeout).pipe(
        Effect.flatMap((response) => authCall(() => response.arrayBuffer())),
        Effect.map((bytes) => new Uint8Array(bytes)),
      ),
  };

  let pending:
    | { challengeId: string; expiresAt: number; email: string; resendAt: number }
    | undefined;
  let emailCodeRetry: { readonly email: string; readonly idempotencyKey: string } | undefined;
  const account = Effect.fn("BotMarketplaceAccount.change")(function* (
    input: AccountInput,
  ): Effect.fn.Return<OpenBotMarketplaceResult, CentralAuthOperationError> {
    const current = yield* read;
    const now = yield* Clock.currentTimeMillis;
    if (pending && pending.expiresAt <= now) pending = undefined;
    switch (input._tag) {
      case "account":
        if (pending) return { _tag: "challenge", ...pending };
        return { _tag: "account", email: current?.user.email ?? null };
      case "start": {
        if (current) return yield* error("Sign out of OpenBot before changing accounts.");
        const normalizedEmail = input.email.trim().toLowerCase();
        if (pending && pending.email == normalizedEmail && pending.resendAt > now)
          return { _tag: "challenge", ...pending };
        const retryEntry =
          emailCodeRetry?.email === normalizedEmail
            ? emailCodeRetry
            : { email: normalizedEmail, idempotencyKey: yield* random.uuidV4() };
        emailCodeRetry = retryEntry;
        const result = yield* json(
          "/v1/auth/email/start",
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "Idempotency-Key": retryEntry.idempotencyKey,
            },
            body: body({ email: normalizedEmail }),
          },
          challenge,
          false,
        ).pipe(
          Effect.tapError((err) =>
            Effect.sync(() => {
              const message = err.cause instanceof Error ? err.cause.message : "";
              const definitive =
                message.includes("(HTTP 400)") ||
                message.includes("(HTTP 403)") ||
                message.includes("(HTTP 422)") ||
                message.includes("Too many OpenBot requests") ||
                message.includes("verification code is invalid");
              if (definitive && emailCodeRetry === retryEntry) {
                emailCodeRetry = undefined;
              }
            }),
          ),
        );
        if (emailCodeRetry === retryEntry) emailCodeRetry = undefined;
        pending = {
          email: normalizedEmail,
          challengeId: result.challengeId,
          expiresAt: result.expiresAt,
          resendAt: result.resendAt ?? Math.min(result.expiresAt, now + 60000),
        };
        return { _tag: "challenge", ...pending };
      }
      case "verify": {
        if (!pending || pending.challengeId != input.challengeId)
          return yield* error("Request a new OpenBot verification code.");
        const result = yield* json(
          "/v1/auth/email/verify",
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: body({ challengeId: input.challengeId, code: input.code }),
          },
          decodeSession,
          false,
        );
        const encoded = yield* Schema.encodeEffect(stored)(result).pipe(
          Effect.mapError(storageError),
        );
        yield* secrets
          .set(name, new TextEncoder().encode(encoded))
          .pipe(Effect.mapError(storageError));
        pending = undefined;
        return { _tag: "account", email: result.user.email };
      }
      case "logout":
        pending = undefined;
        if (current) {
          yield* request("/v1/auth/logout", { method: "POST" }, true).pipe(
            Effect.catch(() =>
              Effect.logWarning("OpenBot logout could not be confirmed by the account service."),
            ),
            Effect.ensuring(Effect.sync(() => tokens.forget(current.sessionToken))),
          );
          yield* secrets.remove(name).pipe(Effect.mapError(storageError));
        }
        return { _tag: "account", email: null };
    }
  }, gate.withPermits(1));
  return { api, account, receiptId: random.uuidV4() };
});
