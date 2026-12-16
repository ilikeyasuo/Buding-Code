import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Base64Url from "effect/encoding/Base64Url";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import type * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import { withoutRedirects } from "t3code-relay/src/environments/EnvironmentConnector.ts";
import * as ManagedEndpointAllocations from "t3code-relay/src/environments/ManagedEndpointAllocations.ts";

import * as FrpTunnels from "../frp/FrpTunnels.ts";
import { OpenBotAuth, type OpenBotPrincipal } from "./OpenBotAuth.ts";
import { errorResponse, jsonResponse, readJsonBody, requestedOrgId } from "./OpenBotJson.ts";
import { OpenBotStore, type OpenBotWebhookRouteRow } from "./OpenBotStore.ts";

const MAX_WEBHOOK_REQUEST_BYTES = 2 * 1024 * 1024;
const MAX_WEBHOOK_RESPONSE_BYTES = 256 * 1024;
const WEBHOOK_UPSTREAM_TIMEOUT_MS = 15_000;

const FORWARDED_EXACT_HEADERS = new Set([
  "content-type",
  "x-hub-signature",
  "x-hub-signature-256",
  "x-slack-signature",
  "x-slack-request-timestamp",
  "webhook-id",
  "webhook-timestamp",
  "webhook-signature",
  "x-telegram-bot-api-secret-token",
  "x-line-signature",
  "x-lark-signature",
  "x-lark-request-timestamp",
  "x-lark-request-nonce",
  "x-feishu-signature",
  "x-signature-ed25519",
  "x-signature-timestamp",
]);

const FORWARDED_HEADER_PREFIXES = ["svix-", "x-openbot-"] as const;

const RegisterRouteBody = Schema.Struct({
  environmentId: Schema.NonEmptyString,
  provider: Schema.NonEmptyString,
  targetPath: Schema.optional(Schema.String),
  targetUrl: Schema.optional(Schema.NullOr(Schema.String)),
  orgId: Schema.optional(Schema.NullOr(Schema.String)),
});
const decodeRegisterRouteBody = Schema.decodeUnknownEffect(RegisterRouteBody);

export interface OpenBotWebhookRelayConfig {
  readonly publicUrl: string;
  readonly tunnelDomain: string;
}

export class OpenBotEnvironmentEndpointResolver extends Context.Service<
  OpenBotEnvironmentEndpointResolver,
  {
    readonly resolveHttpBaseUrl: (input: {
      readonly userId: string;
      readonly environmentId: string;
    }) => Effect.Effect<string | null>;
  }
>()("t3code-relay-node/openbot/OpenBotWebhookRelay/OpenBotEnvironmentEndpointResolver") {}

export function resolveManagedWebhookBaseUrl(input: {
  readonly allocation: ManagedEndpointAllocations.ManagedEndpointAllocation | null;
  readonly tunnel: FrpTunnels.FrpTunnelRow | null;
  readonly config: OpenBotWebhookRelayConfig;
}): string | null {
  if (input.allocation === null) return null;
  const endpoint = ManagedEndpointAllocations.resolveReadyManagedEndpoint({
    allocation: input.allocation,
    baseDomain: input.config.tunnelDomain,
    relayOrigin: input.config.publicUrl,
  });
  if (endpoint === null) return null;
  if (input.tunnel !== null && input.tunnel.deletedAt !== null) return null;
  return endpoint.httpBaseUrl;
}

export const layerManagedEndpointResolver = (config: OpenBotWebhookRelayConfig) =>
  Layer.effect(
    OpenBotEnvironmentEndpointResolver,
    Effect.gen(function* () {
      const allocations = yield* ManagedEndpointAllocations.ManagedEndpointAllocations;
      const tunnels = yield* FrpTunnels.FrpTunnels;
      return OpenBotEnvironmentEndpointResolver.of({
        resolveHttpBaseUrl: Effect.fn("OpenBotEnvironmentEndpointResolver.resolveHttpBaseUrl")(
          function* ({ userId, environmentId }) {
            const allocation = yield* allocations
              .get({ userId, environmentId })
              .pipe(Effect.orElseSucceed(() => null));
            const tunnel =
              allocation?.tunnelId !== null && allocation?.tunnelId !== undefined
                ? yield* tunnels.find(allocation.tunnelId)
                : null;
            return resolveManagedWebhookBaseUrl({ allocation, tunnel, config });
          },
        ),
      });
    }),
  );

class PayloadLimitExceeded extends Schema.TaggedError<PayloadLimitExceeded>()(
  "PayloadLimitExceeded",
  {},
) {}

export function selectForwardedWebhookHeaders(
  headers: Readonly<Record<string, string>>,
): Record<string, string> {
  const result: Record<string, string> = {};
  for (const name in headers) {
    const lower = name.toLowerCase();
    const value = headers[name];
    if (value === undefined) continue;
    if (
      FORWARDED_EXACT_HEADERS.has(lower) ||
      FORWARDED_HEADER_PREFIXES.some((prefix) => lower.startsWith(prefix))
    ) {
      result[lower] = value;
    }
  }
  return result;
}

function normalizeTargetPath(value: string | undefined): string {
  const trimmed = value?.trim() ?? "";
  if (!trimmed) return "/";
  return trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
}

function validateTargetUrl(value: string): string | null {
  const parsed = URL.parse(value.trim());
  if (!parsed) return null;
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
  if (parsed.username || parsed.password) return null;
  return parsed.href;
}

function buildDestinationUrl(input: {
  readonly baseUrl: string;
  readonly targetPath: string;
  readonly incomingSearch: string;
}): string {
  const url = new URL(input.baseUrl);
  if (url.pathname === "/" && input.targetPath !== "/") {
    url.pathname = input.targetPath;
  } else if (input.targetPath !== "/" && !url.pathname.endsWith(input.targetPath)) {
    const baseTrimmed = url.pathname.replace(/\/+$/u, "");
    url.pathname = `${baseTrimmed}${input.targetPath}`;
  }
  if (input.incomingSearch.length > 0) {
    const extra = input.incomingSearch.startsWith("?")
      ? input.incomingSearch.slice(1)
      : input.incomingSearch;
    url.search = url.search ? `${url.search}&${extra}` : `?${extra}`;
  }
  return url.href;
}

const readCappedStream = <E>(
  stream: Stream.Stream<Uint8Array, E>,
  limit: number,
): Effect.Effect<Uint8Array, E | PayloadLimitExceeded> =>
  Effect.suspend(() => {
    const chunks: Array<Uint8Array> = [];
    let total = 0;
    return stream.pipe(
      Stream.runForEach((chunk) => {
        total += chunk.byteLength;
        if (total > limit) return Effect.fail(new PayloadLimitExceeded());
        chunks.push(chunk);
        return Effect.void;
      }),
      Effect.map(() => {
        const result = new Uint8Array(total);
        let offset = 0;
        for (const chunk of chunks) {
          result.set(chunk, offset);
          offset += chunk.byteLength;
        }
        return result;
      }),
    );
  });

const readCappedResponse = (response: HttpClientResponse.HttpClientResponse) =>
  readCappedStream(response.stream, MAX_WEBHOOK_RESPONSE_BYTES).pipe(
    Effect.catchIf(
      (error) =>
        typeof error === "object" &&
        error !== null &&
        "_tag" in error &&
        error._tag === "HttpClientError" &&
        "reason" in error &&
        typeof error.reason === "object" &&
        error.reason !== null &&
        "_tag" in error.reason &&
        error.reason._tag === "EmptyBodyError",
      () => Effect.succeed(new Uint8Array(0)),
    ),
  );

function serializeRoute(row: OpenBotWebhookRouteRow, publicUrl: string) {
  const origin = publicUrl.replace(/\/+$/u, "");
  return {
    routeToken: row.routeToken,
    webhookUrl: `${origin}/hooks/openbot/${row.routeToken}`,
    ownerSub: row.ownerSub,
    orgId: row.orgId,
    environmentId: row.environmentId,
    provider: row.provider,
    targetUrl: row.targetUrl,
    targetPath: row.targetPath,
    active: row.active,
    deliveryCount: row.deliveryCount,
    lastDeliveredAt: row.lastDeliveredAt,
    lastStatus: row.lastStatus,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export class OpenBotWebhookRelay extends Context.Service<
  OpenBotWebhookRelay,
  {
    readonly listRoutes: (
      principal: OpenBotPrincipal,
      request: HttpServerRequest.HttpServerRequest,
      config: OpenBotWebhookRelayConfig,
    ) => Effect.Effect<HttpServerResponse.HttpServerResponse>;
    readonly registerRoute: (
      principal: OpenBotPrincipal,
      request: HttpServerRequest.HttpServerRequest,
      config: OpenBotWebhookRelayConfig,
    ) => Effect.Effect<HttpServerResponse.HttpServerResponse>;
    readonly deleteRoute: (
      principal: OpenBotPrincipal,
      routeToken: string,
    ) => Effect.Effect<HttpServerResponse.HttpServerResponse>;
    readonly ingress: (
      request: HttpServerRequest.HttpServerRequest,
      routeToken: string,
    ) => Effect.Effect<HttpServerResponse.HttpServerResponse>;
  }
>()("t3code-relay-node/openbot/OpenBotWebhookRelay") {}

export const make = Effect.gen(function* () {
  const store = yield* OpenBotStore;
  const auth = yield* OpenBotAuth;
  const random = yield* SecureRandom.SecureRandom;
  const httpClient = yield* HttpClient.HttpClient;
  const endpointResolver = yield* OpenBotEnvironmentEndpointResolver;
  const nowIso = DateTime.now.pipe(Effect.map(DateTime.formatIso));

  const listRoutes = Effect.fn("OpenBotWebhookRelay.listRoutes")(function* (
    principal: OpenBotPrincipal,
    request: HttpServerRequest.HttpServerRequest,
    config: OpenBotWebhookRelayConfig,
  ) {
    const orgId = requestedOrgId(request);
    if (orgId !== null) {
      const scope = yield* auth.resolveOrgScope(principal, orgId).pipe(Effect.result);
      if (scope._tag === "Failure") return scope.failure;
    }
    const all = yield* store.listWebhookRoutes();
    const visible = all.filter((route) =>
      orgId !== null ? route.orgId === orgId : route.ownerSub === principal.userSub,
    );
    return jsonResponse({
      routes: visible.map((route) => serializeRoute(route, config.publicUrl)),
    });
  });

  const registerRoute = Effect.fn("OpenBotWebhookRelay.registerRoute")(function* (
    principal: OpenBotPrincipal,
    request: HttpServerRequest.HttpServerRequest,
    config: OpenBotWebhookRelayConfig,
  ) {
    const rawBody = yield* readJsonBody(request, 64 * 1024).pipe(Effect.option);
    if (rawBody._tag === "None") {
      return errorResponse(400, "invalid_request", "Expected JSON body.");
    }
    const parsed = yield* decodeRegisterRouteBody(rawBody.value).pipe(Effect.option);
    if (parsed._tag === "None") {
      return errorResponse(400, "invalid_route", "environmentId and provider are required.");
    }

    const orgId = parsed.value.orgId?.trim() || requestedOrgId(request);
    if (orgId !== null) {
      const scope = yield* auth.resolveOrgScope(principal, orgId).pipe(Effect.result);
      if (scope._tag === "Failure") return scope.failure;
      if (scope.success.role === "viewer") {
        return errorResponse(403, "forbidden", "Viewers cannot register webhook routes.");
      }
    }

    let validatedTargetUrl: string | null = null;
    if (parsed.value.targetUrl !== undefined && parsed.value.targetUrl !== null) {
      const candidate = validateTargetUrl(parsed.value.targetUrl);
      if (candidate === null) {
        return errorResponse(400, "invalid_target_url", "targetUrl must be a valid http(s) URL.");
      }
      validatedTargetUrl = candidate;
    }

    const routeToken = Base64Url.encode(yield* random.randomBytes(24));
    const now = yield* nowIso;
    const row: OpenBotWebhookRouteRow = {
      routeToken,
      ownerSub: principal.userSub,
      orgId,
      environmentId: parsed.value.environmentId.trim(),
      provider: parsed.value.provider.trim().toLowerCase(),
      targetUrl: validatedTargetUrl,
      targetPath: normalizeTargetPath(parsed.value.targetPath),
      active: true,
      deliveryCount: 0,
      lastDeliveredAt: null,
      lastStatus: null,
      createdAt: now,
      updatedAt: now,
    };

    yield* store.insertWebhookRoute(row);
    return jsonResponse(serializeRoute(row, config.publicUrl), 201);
  });

  const deleteRoute = Effect.fn("OpenBotWebhookRelay.deleteRoute")(function* (
    principal: OpenBotPrincipal,
    routeToken: string,
  ) {
    const token = decodeURIComponent(routeToken);
    const existing = yield* store.findWebhookRoute(token);
    if (existing === null) {
      return errorResponse(404, "not_found", "Webhook route not found.");
    }
    const canManage = yield* auth.canManageResource({
      principal,
      ownerSub: existing.ownerSub,
      resourceOrgId: existing.orgId,
    });
    if (!canManage) {
      return errorResponse(403, "forbidden", "Cannot delete another user's webhook route.");
    }
    yield* store.deleteWebhookRoute(token);
    return jsonResponse({ deleted: true });
  });

  const resolveDestinationBaseUrl = Effect.fn("OpenBotWebhookRelay.resolveDestinationBaseUrl")(
    function* (route: OpenBotWebhookRouteRow) {
      if (route.targetUrl !== null) {
        return route.targetUrl;
      }
      return yield* endpointResolver.resolveHttpBaseUrl({
        userId: route.ownerSub,
        environmentId: route.environmentId,
      });
    },
  );

  const ingress = Effect.fn("OpenBotWebhookRelay.ingress")(function* (
    request: HttpServerRequest.HttpServerRequest,
    routeToken: string,
  ) {
    if (request.method !== "POST" && request.method !== "GET") {
      return errorResponse(405, "method_not_allowed", "Only GET and POST are supported.");
    }

    const token = decodeURIComponent(routeToken);
    const route = yield* store.findWebhookRoute(token);
    if (route === null || !route.active) {
      return errorResponse(404, "route_not_found", "Webhook route not found.");
    }

    const declaredLength = Number(request.headers["content-length"] ?? "0");
    if (Number.isFinite(declaredLength) && declaredLength > MAX_WEBHOOK_REQUEST_BYTES) {
      return errorResponse(413, "payload_too_large", "Webhook payload exceeds limit.");
    }

    const baseUrl = yield* resolveDestinationBaseUrl(route);
    if (baseUrl === null) {
      return errorResponse(
        503,
        "environment_unavailable",
        "No live endpoint is available for this webhook route.",
      );
    }

    const bodyResult =
      request.method === "GET"
        ? { _tag: "Success" as const, success: new Uint8Array(0) }
        : yield* readCappedStream(request.stream, MAX_WEBHOOK_REQUEST_BYTES).pipe(Effect.result);
    if (bodyResult._tag === "Failure") {
      return bodyResult.failure._tag === "PayloadLimitExceeded"
        ? errorResponse(413, "payload_too_large", "Webhook payload exceeds limit.")
        : errorResponse(400, "invalid_body", "Could not read webhook body.");
    }

    const queryIndex = request.originalUrl.indexOf("?");
    const incomingSearch = queryIndex === -1 ? "" : request.originalUrl.slice(queryIndex);
    const destinationUrl = buildDestinationUrl({
      baseUrl,
      targetPath: route.targetPath,
      incomingSearch,
    });
    const forwardedHeaders = selectForwardedWebhookHeaders(request.headers);

    let upstreamRequest = HttpClientRequest.make(request.method)(destinationUrl, {
      headers: forwardedHeaders,
    });
    if (request.method === "POST") {
      upstreamRequest = HttpClientRequest.bodyUint8Array(
        upstreamRequest,
        bodyResult.success,
        forwardedHeaders["content-type"],
      );
    }

    const upstreamResult = yield* httpClient.execute(upstreamRequest).pipe(
      Effect.flatMap((response) =>
        readCappedResponse(response).pipe(
          Effect.map((body) => ({
            status: response.status,
            contentType: response.headers["content-type"],
            body,
          })),
        ),
      ),
      withoutRedirects,
      Effect.timeoutOption(Duration.millis(WEBHOOK_UPSTREAM_TIMEOUT_MS)),
      Effect.result,
    );

    const deliveredAt = yield* nowIso;
    if (upstreamResult._tag === "Failure") {
      yield* store.recordWebhookDelivery({
        routeToken: route.routeToken,
        deliveredAt,
        status: 502,
      });
      return errorResponse(502, "upstream_failed", "Failed to deliver webhook to destination.");
    }
    if (Option.isNone(upstreamResult.success)) {
      yield* store.recordWebhookDelivery({
        routeToken: route.routeToken,
        deliveredAt,
        status: 504,
      });
      return errorResponse(504, "upstream_timeout", "Webhook destination timed out.");
    }

    const upstream = upstreamResult.success.value;
    yield* store.recordWebhookDelivery({
      routeToken: route.routeToken,
      deliveredAt,
      status: upstream.status,
    });

    const responseHeaders: Record<string, string> = {
      "x-content-type-options": "nosniff",
      "content-security-policy": "sandbox; default-src 'none'",
      ...(upstream.contentType ? { "content-type": upstream.contentType } : {}),
    };
    if (upstream.body.byteLength === 0) {
      return HttpServerResponse.empty({ status: upstream.status, headers: responseHeaders });
    }
    return HttpServerResponse.uint8Array(upstream.body, {
      status: upstream.status,
      headers: responseHeaders,
      ...(upstream.contentType ? { contentType: upstream.contentType } : {}),
    });
  });

  return OpenBotWebhookRelay.of({
    listRoutes,
    registerRoute,
    deleteRoute,
    ingress,
  });
});

export const layer = Layer.effect(OpenBotWebhookRelay, make);

export const layerRoutes = (config: OpenBotWebhookRelayConfig) =>
  HttpRouter.use((router) =>
    Effect.gen(function* () {
      const auth = yield* OpenBotAuth;
      const relay = yield* OpenBotWebhookRelay;
      yield* router.add(
        "GET",
        "/v1/openbot/webhooks/routes",
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest;
          return yield* auth.requireAuth(request).pipe(
            Effect.flatMap((principal) => relay.listRoutes(principal, request, config)),
            Effect.catch(Effect.succeed),
          );
        }),
      );
      yield* router.add(
        "POST",
        "/v1/openbot/webhooks/routes",
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest;
          return yield* auth.requireAuth(request).pipe(
            Effect.flatMap((principal) => relay.registerRoute(principal, request, config)),
            Effect.catch(Effect.succeed),
          );
        }),
      );
      yield* router.add(
        "DELETE",
        "/v1/openbot/webhooks/routes/:routeToken",
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest;
          const params = yield* HttpRouter.params;
          return yield* auth.requireAuth(request).pipe(
            Effect.flatMap((principal) => relay.deleteRoute(principal, params.routeToken ?? "")),
            Effect.catch(Effect.succeed),
          );
        }),
      );
      yield* router.add(
        "POST",
        "/hooks/openbot/:routeToken",
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest;
          const params = yield* HttpRouter.params;
          return yield* relay.ingress(request, params.routeToken ?? "");
        }),
      );
      yield* router.add(
        "GET",
        "/hooks/openbot/:routeToken",
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest;
          const params = yield* HttpRouter.params;
          return yield* relay.ingress(request, params.routeToken ?? "");
        }),
      );
    }),
  );
