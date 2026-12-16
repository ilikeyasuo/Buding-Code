import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Base64Url from "effect/encoding/Base64Url";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import type * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { withoutRedirects } from "t3code-relay/src/environments/EnvironmentConnector.ts";

import { OpenBotAuth, type OpenBotPrincipal } from "./OpenBotAuth.ts";
import { encodeJson, errorResponse, jsonResponse, readJsonBody } from "./OpenBotJson.ts";
import { OpenBotEnvironmentEndpointResolver } from "./OpenBotWebhookRelay.ts";

const PENDING_TTL_MS = 10 * 60_000;
const MAX_PENDING_SIGNATURES = 1024;
const FORWARD_TIMEOUT_MS = 10_000;
const NEAR_ADMIN_SIGNATURE_ROUTE = "/v1/admin/near-wallet/v1/signature";
const NONCE_PATTERN = /^[A-Za-z0-9_-]{8,128}$/u;

const CreateNearSignatureBody = Schema.Struct({
  nonce: Schema.optional(Schema.String),
  serverId: Schema.optional(Schema.NullOr(Schema.String)),
  action: Schema.optional(Schema.String),
  summary: Schema.optional(Schema.String),
  signingUrl: Schema.optional(Schema.NullOr(Schema.String)),
  payload: Schema.optional(Schema.NullOr(Schema.String)),
});
const decodeCreateNearSignatureBody = Schema.decodeUnknownEffect(CreateNearSignatureBody);

const CompleteNearSignatureBody = Schema.Struct({
  data: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(16_384)),
  approved: Schema.optional(Schema.Boolean),
  signature: Schema.optional(Schema.NullOr(Schema.String)),
});
const decodeCompleteNearSignatureBody = Schema.decodeUnknownEffect(CompleteNearSignatureBody);

interface RelayedNearSignatureRecord {
  readonly nonce: string;
  readonly ownerSub: string;
  readonly serverId: string | null;
  readonly action: string;
  readonly summary: string;
  readonly signingUrl: string | null;
  readonly payload: string | null;
  status: "pending" | "completed" | "rejected";
  data: string | null;
  signature: string | null;
  forwarded: boolean;
  readonly createdAt: string;
  readonly expiresAt: string;
  readonly expiresAtMs: number;
  completedAt: string | null;
}

function serializeSignature(record: RelayedNearSignatureRecord) {
  return {
    nonce: record.nonce,
    serverId: record.serverId,
    action: record.action,
    summary: record.summary,
    signingUrl: record.signingUrl,
    payload: record.payload,
    status: record.status,
    data: record.data,
    signature: record.signature,
    forwarded: record.forwarded,
    createdAt: record.createdAt,
    expiresAt: record.expiresAt,
    completedAt: record.completedAt,
  };
}

export class OpenBotNearRelay extends Context.Service<
  OpenBotNearRelay,
  {
    readonly createSignature: (
      principal: OpenBotPrincipal,
      request: HttpServerRequest.HttpServerRequest,
    ) => Effect.Effect<HttpServerResponse.HttpServerResponse>;
    readonly getSignature: (
      principal: OpenBotPrincipal,
      nonce: string,
    ) => Effect.Effect<HttpServerResponse.HttpServerResponse>;
    readonly completeSignature: (
      principal: OpenBotPrincipal,
      request: HttpServerRequest.HttpServerRequest,
      nonce: string,
    ) => Effect.Effect<HttpServerResponse.HttpServerResponse>;
  }
>()("t3code-relay-node/openbot/OpenBotNearRelay") {}

export const make = Effect.gen(function* () {
  const random = yield* SecureRandom.SecureRandom;
  const httpClientOpt = yield* Effect.serviceOption(HttpClient.HttpClient);
  const endpointResolverOpt = yield* Effect.serviceOption(OpenBotEnvironmentEndpointResolver);
  const records = new Map<string, RelayedNearSignatureRecord>();

  const prune = (nowMs: number): void => {
    for (const [nonce, record] of records) {
      if (record.expiresAtMs <= nowMs) {
        records.delete(nonce);
      }
    }
  };

  const createSignature = Effect.fn("OpenBotNearRelay.createSignature")(function* (
    principal: OpenBotPrincipal,
    request: HttpServerRequest.HttpServerRequest,
  ) {
    const rawBody = yield* readJsonBody(request, 64 * 1024).pipe(Effect.option);
    if (rawBody._tag === "None") {
      return errorResponse(400, "invalid_request", "Expected JSON body.");
    }
    const parsed = yield* decodeCreateNearSignatureBody(rawBody.value).pipe(Effect.option);
    if (parsed._tag === "None") {
      return errorResponse(400, "invalid_request", "Invalid NEAR signature relay payload.");
    }

    const nowMs = yield* Clock.currentTimeMillis;
    prune(nowMs);
    if (records.size >= MAX_PENDING_SIGNATURES) {
      return errorResponse(429, "capacity_reached", "Too many pending NEAR signature requests.");
    }

    const explicitNonce = parsed.value.nonce?.trim();
    const nonce =
      explicitNonce && explicitNonce.length > 0
        ? explicitNonce
        : Base64Url.encode(yield* random.randomBytes(24));
    if (!NONCE_PATTERN.test(nonce)) {
      return errorResponse(400, "invalid_nonce", "Invalid NEAR signature nonce.");
    }

    const existing = records.get(nonce);
    if (existing && existing.ownerSub !== principal.userSub) {
      return errorResponse(409, "nonce_conflict", "NEAR signature nonce is already in use.");
    }

    const expiresAtMs = nowMs + PENDING_TTL_MS;
    const record: RelayedNearSignatureRecord = {
      nonce,
      ownerSub: principal.userSub,
      serverId: parsed.value.serverId?.trim() || null,
      action: parsed.value.action?.trim() || "sign",
      summary: parsed.value.summary?.trim() || "",
      signingUrl: parsed.value.signingUrl?.trim() || null,
      payload: parsed.value.payload ?? null,
      status: "pending",
      data: null,
      signature: null,
      forwarded: false,
      createdAt: DateTime.formatIso(DateTime.makeUnsafe(nowMs)),
      expiresAt: DateTime.formatIso(DateTime.makeUnsafe(expiresAtMs)),
      expiresAtMs,
      completedAt: null,
    };
    records.set(nonce, record);
    return jsonResponse(serializeSignature(record), 201, { "cache-control": "no-store" });
  });

  const getSignature = Effect.fn("OpenBotNearRelay.getSignature")(function* (
    principal: OpenBotPrincipal,
    rawNonce: string,
  ) {
    const nonce = decodeURIComponent(rawNonce);
    const nowMs = yield* Clock.currentTimeMillis;
    prune(nowMs);
    const record = records.get(nonce);
    if (!record) {
      return errorResponse(404, "not_found", "NEAR signature request not found or expired.");
    }
    if (record.ownerSub !== principal.userSub) {
      return errorResponse(
        403,
        "forbidden",
        "Cannot access another user's NEAR signature request.",
      );
    }
    return jsonResponse(serializeSignature(record), 200, { "cache-control": "no-store" });
  });

  const completeSignature = Effect.fn("OpenBotNearRelay.completeSignature")(function* (
    principal: OpenBotPrincipal,
    request: HttpServerRequest.HttpServerRequest,
    rawNonce: string,
  ) {
    const nonce = decodeURIComponent(rawNonce);
    const nowMs = yield* Clock.currentTimeMillis;
    prune(nowMs);
    const record = records.get(nonce);
    if (!record) {
      return errorResponse(404, "not_found", "NEAR signature request not found or expired.");
    }
    if (record.ownerSub !== principal.userSub) {
      return errorResponse(
        403,
        "forbidden",
        "Cannot complete another user's NEAR signature request.",
      );
    }
    if (record.status !== "pending") {
      return errorResponse(
        409,
        "already_completed",
        `NEAR signature request is already ${record.status}.`,
      );
    }

    const rawBody = yield* readJsonBody(request, 64 * 1024).pipe(Effect.option);
    if (rawBody._tag === "None") {
      return errorResponse(400, "invalid_request", "Expected JSON body with signature data.");
    }
    const parsed = yield* decodeCompleteNearSignatureBody(rawBody.value).pipe(Effect.option);
    if (parsed._tag === "None") {
      return errorResponse(400, "invalid_signature", "Valid signature data is required.");
    }

    const approved = parsed.value.approved !== false;
    let forwarded = false;
    if (
      approved &&
      record.serverId !== null &&
      Option.isSome(httpClientOpt) &&
      Option.isSome(endpointResolverOpt)
    ) {
      const baseUrl = yield* endpointResolverOpt.value
        .resolveHttpBaseUrl({ userId: principal.userSub, environmentId: record.serverId })
        .pipe(Effect.orElseSucceed(() => null));
      if (baseUrl !== null) {
        const destination = `${baseUrl.replace(/\/+$/u, "")}${NEAR_ADMIN_SIGNATURE_ROUTE}`;
        const forwardReq = HttpClientRequest.bodyUint8Array(
          HttpClientRequest.make("POST")(destination, {
            headers: { "content-type": "application/json" },
          }),
          new TextEncoder().encode(encodeJson({ nonce: record.nonce, data: parsed.value.data })),
          "application/json",
        );
        const forwardResult = yield* httpClientOpt.value
          .execute(forwardReq)
          .pipe(
            withoutRedirects,
            Effect.timeoutOption(Duration.millis(FORWARD_TIMEOUT_MS)),
            Effect.result,
          );
        if (
          forwardResult._tag === "Success" &&
          Option.isSome(forwardResult.success) &&
          forwardResult.success.value.status >= 200 &&
          forwardResult.success.value.status < 300
        ) {
          forwarded = true;
        }
      }
    }

    record.status = approved ? "completed" : "rejected";
    record.data = parsed.value.data;
    record.signature = parsed.value.signature ?? null;
    record.forwarded = forwarded;
    record.completedAt = DateTime.formatIso(DateTime.makeUnsafe(nowMs));

    return jsonResponse(
      {
        accepted: true,
        ...serializeSignature(record),
      },
      200,
      { "cache-control": "no-store" },
    );
  });

  return OpenBotNearRelay.of({
    createSignature,
    getSignature,
    completeSignature,
  });
});

export const layer = Layer.effect(OpenBotNearRelay, make);

export const layerRoutes = HttpRouter.use((router) =>
  Effect.gen(function* () {
    const auth = yield* OpenBotAuth;
    const nearRelay = yield* OpenBotNearRelay;

    yield* router.add(
      "POST",
      "/v1/near/signatures",
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        return yield* auth.requireAuth(request).pipe(
          Effect.flatMap((principal) => nearRelay.createSignature(principal, request)),
          Effect.catch(Effect.succeed),
        );
      }),
    );

    yield* router.add(
      "GET",
      "/v1/near/signatures/:nonce",
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const params = yield* HttpRouter.params;
        return yield* auth.requireAuth(request).pipe(
          Effect.flatMap((principal) => nearRelay.getSignature(principal, params.nonce ?? "")),
          Effect.catch(Effect.succeed),
        );
      }),
    );

    yield* router.add(
      "POST",
      "/v1/near/signatures/:nonce/complete",
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const params = yield* HttpRouter.params;
        return yield* auth.requireAuth(request).pipe(
          Effect.flatMap((principal) =>
            nearRelay.completeSignature(principal, request, params.nonce ?? ""),
          ),
          Effect.catch(Effect.succeed),
        );
      }),
    );
  }),
);
