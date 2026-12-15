// Only the guarded HTTP transport is needed. T3 owns sign-in and token refresh.
import type { FetchLike } from "@modelcontextprotocol/sdk/shared/transport.js";
import { sourceText } from "@openbot/i18n/source";
import { Effect, Result } from "effect";
import { runCauseEffect } from "./effect-boundary";
import { readLimitedBody } from "./limited-body";
import { type McpOperationError, mcpCall, mcpFailure, mcpSync, toMcpOperationError } from "./mcp-effects";
import { type AddressLookup, type AddressLookupError, hostAddresses, isPublicAddress, systemAddressLookup } from "./network-address";

export function isLoopback(hostname: string): boolean {
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]";
}

const MAX_OAUTH_REDIRECTS = 5;

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

export function secureOAuthFetch(options: SecureOAuthFetchOptions = {}): FetchLike {
  const resource = options.resource === undefined ? null : new URL(options.resource);
  const resolve = options.lookup ?? systemAddressLookup;
  const guard: OAuthAddressGuard | null = resource
    ? {
        resource,
        resourcePublic: Effect.runSync(
          Effect.cached(
            hostAddresses(resource, resolve).pipe(
              Effect.map((addresses) => addresses.length > 0 && addresses.every(isPublicAddress)),
            ),
          ),
        ),
        resolve,
      }
    : null;
  const mcpTraffic = options.mcpTraffic === true ? resource : null;
  return (input, init) => runCauseEffect(secureOAuthRequest(input, init, options.signal, guard, mcpTraffic));
}

export interface SecureOAuthFetchOptions {
  signal?: AbortSignal;
  resource?: string;
  mcpTraffic?: boolean;
  lookup?: AddressLookup;
}

interface OAuthAddressGuard {
  resource: URL;
  resourcePublic: Effect.Effect<boolean, AddressLookupError>;
  resolve: AddressLookup;
}

const OAUTH_BODY_LIMIT = 1024 * 1024;

const OAUTH_REQUEST_TIMEOUT_MS = 20_000;

const secureOAuthRequest = Effect.fn("McpOAuth.secureFetch")(function* (
  input: Parameters<FetchLike>[0],
  init: Parameters<FetchLike>[1],
  signal: AbortSignal | undefined,
  guard: OAuthAddressGuard | null,
  mcpServer: URL | null,
): Effect.fn.Return<Response, McpOperationError> {
  let url = yield* mcpSync(() => new URL(input instanceof URL ? input.toString() : input));
  const requested = url;
  const mcpTraffic = mcpServer !== null && withoutHash(url) === withoutHash(mcpServer);
  let request: RequestInit = { ...init, ...(signal ? { signal } : {}), redirect: "manual" };
  for (let hop = 0; ; hop++) {
    if (!isSecureEndpoint(url))
      return yield* mcpFailure(new Error(sourceText("error.backend.oauthNotHttps", { origin: url.origin })));
    if (guard) yield* checkEndpointAddress(url, guard);
    const origin = url.origin;
    const unlimited = mcpTraffic && origin === mcpServer?.origin;
    const send = Effect.tryPromise({
      try: (requestSignal) =>
        fetch(url, {
          ...request,
          signal: request.signal ? AbortSignal.any([request.signal, requestSignal]) : requestSignal,
        }),
      catch: mcpFailure,
    });
    const response = yield* unlimited
      ? send
      : send.pipe(
          Effect.flatMap((answer) =>
            REDIRECT_STATUSES.has(answer.status) && answer.headers.has("location")
              ? Effect.succeed(answer)
              : limited(answer, origin),
          ),
          Effect.timeoutOrElse({
            duration: OAUTH_REQUEST_TIMEOUT_MS,
            orElse: () => mcpFailure(new Error(sourceText("error.backend.oauthTimedOut", { origin }))),
          }),
        );
    const location = REDIRECT_STATUSES.has(response.status) ? response.headers.get("location") : null;
    if (location === null) return mcpTraffic ? response : yield* readableAnswer(response, requested, request.method);
    yield* mcpCall(() => response.body?.cancel()).pipe(Effect.catch(() => Effect.void));
    if (hop >= MAX_OAUTH_REDIRECTS)
      return yield* mcpFailure(new Error(sourceText("error.backend.oauthTooManyRedirects")));
    const next = yield* mcpSync(() => new URL(location, url));
    const ownWwwHost = !mcpTraffic && movesToOwnWwwHost(url, next, response.status);
    if (next.origin !== url.origin && carriesCredential(request) && !ownWwwHost)
      return yield* mcpFailure(new Error(sourceText("error.backend.oauthRedirectOrigin", { origin: next.origin })));
    url = next;
    request = redirected(request, response.status);
  }
});

const checkEndpointAddress = Effect.fn("McpOAuth.checkEndpointAddress")(function* (url: URL, guard: OAuthAddressGuard) {
  if (!(yield* toMcpOperationError(guard.resourcePublic))) return;
  const addresses = yield* toMcpOperationError(hostAddresses(url, guard.resolve));
  if (addresses.length > 0 && addresses.every(isPublicAddress)) return;
  return yield* mcpFailure(new Error(sourceText("error.backend.mcpOAuthPrivateEndpoint", { origin: url.origin })));
});

function limited(response: Response, origin: string): Effect.Effect<Response, McpOperationError> {
  return readLimitedBody(response, OAUTH_BODY_LIMIT, (reason) =>
    mcpFailure(
      reason === "too-large"
        ? new Error(sourceText("error.backend.oauthResponseTooLarge", { origin }))
        : new Error(sourceText("error.backend.oauthResponseUnreadable", { origin })),
    ),
  ).pipe(
    Effect.map((body) => {
      const headers = new Headers(response.headers);
      headers.delete("content-encoding");
      headers.delete("content-length");
      return new Response(NULL_BODY_STATUSES.has(response.status) ? null : new Uint8Array(body), {
        status: response.status,
        statusText: response.statusText,
        headers,
      });
    }),
  );
}

const readableAnswer = Effect.fnUntraced(function* (response: Response, requested: URL, method: string | undefined) {
  if (!response.ok) return response;
  const metadata = (method ?? "GET").toUpperCase() === "GET" && requested.pathname.includes("/.well-known/");
  const page = (response.headers.get("content-type") ?? "").includes("text/html");
  if (!metadata && !page) return response;
  const body = yield* mcpCall(() => response.clone().text());
  if (isJsonObject(body)) return response;
  if (metadata) return new Response(null, { status: 404, statusText: "Not Found" });
  if (body.trim() === "") return response;
  return yield* mcpFailure(new Error(sourceText("error.backend.mcpSignInAnswerUnreadable")));
});

function isJsonObject(body: string): boolean {
  const parsed = Result.try((): unknown => JSON.parse(body));
  return (
    Result.isSuccess(parsed) &&
    typeof parsed.success === "object" &&
    parsed.success !== null &&
    !Array.isArray(parsed.success)
  );
}

const NULL_BODY_STATUSES = new Set([204, 205, 304]);

function withoutHash(url: URL): string {
  return url.href.replace(/#.*$/, "");
}

function carriesCredential(request: RequestInit): boolean {
  if (request.body !== undefined && request.body !== null) return true;
  return new Headers(request.headers).has("authorization");
}

function movesToOwnWwwHost(from: URL, to: URL, status: number): boolean {
  if (status !== 307 && status !== 308) return false;
  if (from.protocol !== "https:" || to.protocol !== "https:" || from.port !== to.port) return false;
  if (from.pathname !== to.pathname || from.search !== to.search) return false;
  const ownWww = (bare: string, www: string) => www === `www.${bare}` && !bare.startsWith("www.");
  return ownWww(from.hostname, to.hostname) || ownWww(to.hostname, from.hostname);
}

function isSecureEndpoint(url: URL): boolean {
  if (url.protocol === "https:") return true;
  return url.protocol === "http:" && isLoopback(url.hostname);
}

function redirected(request: RequestInit, status: number): RequestInit {
  if (status === 307 || status === 308) return request;
  const { body: _body, ...rest } = request;
  return { ...rest, method: "GET" };
}
