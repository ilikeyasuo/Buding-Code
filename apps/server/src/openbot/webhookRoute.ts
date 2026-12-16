import { AuthAccessWriteScope } from "@t3tools/contracts";
import {
  WEBHOOK_DELIVERY_BODY_BYTES_LIMIT as maxBytes,
  WebhookProtocol as protocol,
  type WebhookIngressDelivery,
} from "@t3tools/openbot-vendor";
import * as ByteSize from "effect/ByteSize";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const parseJsonUnknown = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown));
import { HttpIncomingMessage, HttpRouter, HttpServerResponse } from "effect/http";
import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import { OPENBOT_GITHUB_WEBHOOK_PATH } from "./BotGitHub.ts";
import { OpenBotBots } from "./OpenBotBots.ts";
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
    const { webhooks, github, messaging, workflows, extensions } = yield* OpenBotChannels;
    const maybeBots = yield* Effect.serviceOption(OpenBotBots);
    const maybeAuth = yield* Effect.serviceOption(EnvironmentAuth.EnvironmentAuth);
    const windows = new Map<string, { since: number; count: number }>();

    const serveSiteFile = (slug: string, filePath: string) =>
      extensions.readSiteFile(slug, filePath).pipe(
        Effect.map((file) =>
          file
            ? HttpServerResponse.uint8Array(file.bytes, {
                status: 200,
                contentType: file.contentType,
                headers: {
                  "cache-control": "public, max-age=60",
                  "x-content-type-options": "nosniff",
                  "content-security-policy":
                    "default-src 'self' data: blob: https:; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https:; sandbox allow-scripts allow-forms allow-popups",
                },
              })
            : answer(404),
        ),
        Effect.catchCause(() => Effect.succeed(answer(500))),
      );

    yield* router.add("GET", "/api/openbot/sites/:slug", () =>
      Effect.gen(function* () {
        const { slug } = yield* HttpRouter.params;
        if (!slug) return answer(404);
        return yield* serveSiteFile(slug, "index.html");
      }),
    );

    yield* router.add("GET", "/api/openbot/sites/:slug/*", (request) =>
      Effect.gen(function* () {
        const { slug } = yield* HttpRouter.params;
        if (!slug) return answer(404);
        const url = new URL(request.url, "http://localhost");
        const prefix = `/api/openbot/sites/${encodeURIComponent(slug)}/`;
        const rawPrefix = `/api/openbot/sites/${slug}/`;
        const relative = url.pathname.startsWith(prefix)
          ? url.pathname.slice(prefix.length)
          : url.pathname.startsWith(rawPrefix)
            ? url.pathname.slice(rawPrefix.length)
            : "index.html";
        return yield* serveSiteFile(slug, relative || "index.html");
      }),
    );

    yield* router.add("POST", "/api/openbot/transfer/import", (request) =>
      Effect.gen(function* () {
        if (Option.isNone(maybeBots) || Option.isNone(maybeAuth)) return answer(503);
        const session = yield* maybeAuth.value.authenticateHttpRequest(request).pipe(Effect.option);
        if (Option.isNone(session)) return answer(401);
        if (!session.value.scopes.includes(AuthAccessWriteScope)) return answer(403);
        const transferMaxBytes = 200 * 1024 * 1024;
        const body = yield* request.arrayBuffer.pipe(
          Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.bytes(transferMaxBytes)),
          Effect.option,
        );
        if (Option.isNone(body) || body.value.byteLength === 0) return answer(400);
        const url = new URL(request.url, "http://localhost");
        const flag = (name: string, fallback: boolean) => {
          const raw = url.searchParams.get(name);
          if (raw === "true" || raw === "1") return true;
          if (raw === "false" || raw === "0") return false;
          return fallback;
        };
        const applied = yield* maybeBots.value.transfer.importZipBuffer(
          new Uint8Array(body.value),
          {
            includeWorkflows: flag("includeWorkflows", true),
            includeSettings: flag("includeSettings", true),
            includeChannelMessages: flag("includeChannelMessages", true),
            includeHistory: flag("includeHistory", false),
            includeServerPreferences: flag("includeServerPreferences", false),
            timezone: url.searchParams.get("timezone") ?? "UTC",
          },
        );
        return HttpServerResponse.jsonUnsafe(applied, {
          status: 200,
          headers: { "cache-control": "no-store" },
        });
      }).pipe(Effect.catchCause(() => Effect.succeed(answer(500)))),
    );

    yield* router.add("POST", OPENBOT_GITHUB_WEBHOOK_PATH, (request) =>
      Effect.gen(function* () {
        const length = Number(request.headers["content-length"] ?? "0");
        if (!Number.isFinite(length) || length > maxBytes) return answer(413);
        const body = yield* request.arrayBuffer.pipe(
          Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.bytes(maxBytes)),
          Effect.option,
        );
        if (Option.isNone(body) || body.value.byteLength > maxBytes) return answer(413);
        const bytes = new Uint8Array(body.value);
        if (!github.verifyWebhook(bytes, request.headers["x-hub-signature-256"])) {
          return answer(401);
        }
        const event = request.headers["x-github-event"] ?? "";
        const deliveryId = request.headers["x-github-delivery"] ?? "";
        if (!event || !deliveryId) return answer(400);
        const parsed = yield* Effect.try({
          try: () => parseJsonUnknown(Buffer.from(bytes).toString("utf8")),
          catch: () => null,
        }).pipe(Effect.orElseSucceed(() => null));
        if (parsed === null) return answer(400);
        yield* workflows.runtime
          .receiveGitHub({ event, deliveryId, body: parsed })
          .pipe(Effect.ignore);
        return answer(202);
      }).pipe(Effect.catchCause(() => Effect.succeed(answer(503)))),
    );

    yield* router.add(
      "POST",
      "/api/openbot/messaging/slack/:connectionId",
      (request) =>
        Effect.gen(function* () {
          const { connectionId } = yield* HttpRouter.params;
          if (!connectionId) return answer(404);
          const body = yield* request.arrayBuffer.pipe(
            Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.bytes(maxBytes)),
            Effect.option,
          );
          if (Option.isNone(body) || body.value.byteLength > maxBytes) return answer(413);
          const result = yield* messaging.receiveSlackWebhook(
            connectionId,
            new Uint8Array(body.value),
            request.headers,
          );
          return result.body
            ? HttpServerResponse.jsonUnsafe(result.body, { status: result.status })
            : answer(result.status);
        }).pipe(Effect.catchCause(() => Effect.succeed(answer(503)))),
      { redactedParams: ["connectionId"] },
    );

    yield* router.add(
      "POST",
      "/api/openbot/messaging/telegram/:connectionId",
      (request) =>
        Effect.gen(function* () {
          const { connectionId } = yield* HttpRouter.params;
          if (!connectionId) return answer(404);
          const body = yield* request.arrayBuffer.pipe(
            Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.bytes(maxBytes)),
            Effect.option,
          );
          if (Option.isNone(body) || body.value.byteLength > maxBytes) return answer(413);
          const result = yield* messaging.receiveTelegramWebhook(
            connectionId,
            new Uint8Array(body.value),
            request.headers["x-telegram-bot-api-secret-token"],
          );
          return answer(result.status);
        }).pipe(Effect.catchCause(() => Effect.succeed(answer(503)))),
      { redactedParams: ["connectionId"] },
    );

    yield* router.add(
      "GET",
      "/api/openbot/messaging/whatsapp/:connectionId",
      (request) =>
        Effect.gen(function* () {
          const { connectionId } = yield* HttpRouter.params;
          if (!connectionId) return answer(404);
          const url = new URL(request.url, "http://localhost");
          const challenge = messaging.verifyWhatsAppChallenge(
            connectionId,
            url.searchParams.get("hub.mode"),
            url.searchParams.get("hub.verify_token"),
            url.searchParams.get("hub.challenge"),
          );
          return challenge ? HttpServerResponse.text(challenge, { status: 200 }) : answer(403);
        }).pipe(Effect.catchCause(() => Effect.succeed(answer(503)))),
      { redactedParams: ["connectionId"] },
    );

    yield* router.add(
      "POST",
      "/api/openbot/messaging/whatsapp/:connectionId",
      (request) =>
        Effect.gen(function* () {
          const { connectionId } = yield* HttpRouter.params;
          if (!connectionId) return answer(404);
          const body = yield* request.arrayBuffer.pipe(
            Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.bytes(maxBytes)),
            Effect.option,
          );
          if (Option.isNone(body) || body.value.byteLength > maxBytes) return answer(413);
          const result = yield* messaging.receiveWhatsAppWebhook(
            connectionId,
            new Uint8Array(body.value),
            request.headers["x-hub-signature-256"],
          );
          return answer(result.status);
        }).pipe(Effect.catchCause(() => Effect.succeed(answer(503)))),
      { redactedParams: ["connectionId"] },
    );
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
