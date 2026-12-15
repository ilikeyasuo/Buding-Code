import {
  WEBHOOK_DELIVERY_BODY_BYTES_LIMIT as maxBytes,
  WebhookProtocol as protocol,
  type WebhookIngressDelivery,
} from "@t3tools/openbot-vendor";
import * as ByteSize from "effect/ByteSize";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { HttpIncomingMessage, HttpRouter, HttpServerResponse } from "effect/http";
import { OpenBotChannels } from "./OpenBotChannels.ts";

const sets = [
  {
    timestamp: protocol.WEBHOOK_TIMESTAMP_HEADER,
    deliveryId: protocol.WEBHOOK_DELIVERY_ID_HEADER,
    signature: protocol.WEBHOOK_SIGNATURE_HEADER,
    pattern: protocol.WEBHOOK_SIGNATURE_PATTERN,
  },
  ...protocol.STANDARD_WEBHOOK_HEADER_SETS.map(
    (names) =>
      ({
        ...names,
        pattern: protocol.STANDARD_WEBHOOK_SIGNATURE_PATTERN,
        format: protocol.STANDARD_WEBHOOKS_FORMAT,
      }) as const,
  ),
];

function signedHeaders(
  headers: Readonly<Record<string, string>>,
): Omit<WebhookIngressDelivery, "body" | "routeId"> | null {
  for (const set of sets) {
    const timestamp = headers[set.timestamp];
    const deliveryId = headers[set.deliveryId];
    const signature = headers[set.signature];
    if (timestamp == null && deliveryId == null && signature == null) continue;
    if (
      !timestamp ||
      !deliveryId ||
      !signature ||
      !protocol.WEBHOOK_TIMESTAMP_PATTERN.test(timestamp) ||
      !protocol.WEBHOOK_DELIVERY_ID_PATTERN.test(deliveryId) ||
      !set.pattern.test(signature)
    )
      return null;
    return { timestamp, deliveryId, signature, ...("format" in set ? { format: set.format } : {}) };
  }
  return null;
}

const answer = (status: number) =>
  HttpServerResponse.empty({ status, headers: { "cache-control": "no-store" } });

export const layerBotWebhookRoute = HttpRouter.use((router) =>
  Effect.gen(function* () {
    const { webhooks } = yield* OpenBotChannels;
    const windows = new Map<string, { since: number; count: number }>();
    yield* router.add(
      "POST",
      `${protocol.WEBHOOK_EVENTS_PATH}/:routeId`,
      (request) =>
        Effect.gen(function* () {
          const { routeId } = yield* HttpRouter.params;
          if (!routeId || !protocol.WEBHOOK_ROUTE_ID_PATTERN.test(routeId)) return answer(404);
          const length = Number(request.headers["content-length"] ?? "0");
          if (!Number.isFinite(length) || length > maxBytes) return answer(413);
          if (
            request.headers["content-type"]?.split(";", 1)[0]?.trim().toLowerCase() !=
            "application/json"
          )
            return answer(415);
          const signed = signedHeaders(request.headers);
          if (!signed) return answer(401);
          if (!webhooks.enabled) return answer(403);
          if (!webhooks.routines.routes.find(routeId)) return answer(404);

          const key = `${routeId}:${Option.getOrNull(request.remoteAddress)}`;
          const now = yield* Clock.currentTimeMillis;
          const current = windows.get(key);
          if (current && now - current.since < 60_000) {
            if (++current.count > 600) return answer(429);
          } else {
            windows.delete(key);
            if (windows.size >= 100_000) {
              const oldest = windows.keys().next();
              if (!oldest.done) windows.delete(oldest.value);
            }
            windows.set(key, { since: now, count: 1 });
          }
          const body = yield* request.arrayBuffer.pipe(
            Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.bytes(maxBytes)),
            Effect.option,
          );
          if (Option.isNone(body) || body.value.byteLength > maxBytes) return answer(413);
          const events = yield* webhooks.open;
          const { status } = yield* events.receive({
            routeId,
            ...signed,
            body: new Uint8Array(body.value),
          });
          return answer(
            signed.format == protocol.STANDARD_WEBHOOKS_FORMAT && status == 202 ? 200 : status,
          );
        }).pipe(Effect.catchCause(() => Effect.succeed(answer(503)))),
      { redactedParams: ["routeId"] },
    );
  }),
);
