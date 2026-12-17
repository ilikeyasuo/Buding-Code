// oxlint-disable effecttsgo/node-builtin-import -- NodeHttpServer takes a node:http server factory.
import * as NodeHttp from "node:http";

import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Etag from "effect/http/Etag";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpMiddleware from "effect/http/HttpMiddleware";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as SqlClient from "effect/sql/SqlClient";

import { RelayApi } from "@t3tools/contracts/relay";
import * as AgentActivityRows from "t3code-relay/src/agentActivity/AgentActivityRows.ts";
import * as DeliveryAttempts from "t3code-relay/src/agentActivity/DeliveryAttempts.ts";
import * as DpopProofs from "t3code-relay/src/auth/DpopProofs.ts";
import * as HostRequests from "t3code-relay/src/environments/HostRequests.ts";
import * as ManagedEndpointReaper from "t3code-relay/src/environments/ManagedEndpointReaper.ts";
import { isRelayHookPath } from "t3code-relay/src/hooks/HookForwarder.ts";
import * as RelayHttpApi from "t3code-relay/src/http/Api.ts";

import { loadSettings, type RelayNodeSettings } from "./config.ts";
import * as RelayNodeDb from "./db.ts";
import { handlePluginOperation } from "./frp/FrpPlugin.ts";
import * as FrpTunnels from "./frp/FrpTunnels.ts";
import { loadOrCreateCloudMintKeyPair } from "./keys.ts";
import * as OpenBotAuth from "./openbot/OpenBotAuth.ts";
import * as OpenBotRoutes from "./openbot/OpenBotRoutes.ts";
import * as OpenBotStore from "./openbot/OpenBotStore.ts";
import * as RelayLayers from "./relayLayers.ts";
import * as DeviceFleetStore from "./remote/DeviceFleetStore.ts";
import * as RemoteDesktopRelay from "./remote/RemoteDesktopRelay.ts";

/** Same sweep the hosted relay runs from its five-minute cron. */
const pruneExpiredState = Effect.gen(function* () {
  yield* (yield* DpopProofs.DpopProofReplay).pruneExpired;
  yield* (yield* AgentActivityRows.AgentActivityRows).prune;
  yield* (yield* DeliveryAttempts.DeliveryAttempts).pruneExpired;
  yield* (yield* HostRequests.HostRequests).pruneExpired;
  yield* (yield* ManagedEndpointReaper.ManagedEndpointReaper).sweep;
  yield* (yield* RemoteDesktopRelay.RemoteDesktopRelay).pruneExpired;
}).pipe(
  Effect.catchCause((cause) =>
    Cause.hasInterrupts(cause)
      ? Effect.interrupt
      : Effect.logWarning("Failed to prune expired relay state", { cause }),
  ),
  Effect.withSpan("relay_node.prune_expired_state"),
);

const layerFrpPluginServer = (settings: RelayNodeSettings) =>
  HttpRouter.serve(
    HttpRouter.add(
      "POST",
      "/frp/handler",
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const url = new URL(request.originalUrl, "http://frps.invalid");
        const body = yield* request.json.pipe(Effect.orElseSucceed(() => ({})));
        const content =
          typeof body === "object" && body !== null && "content" in body ? body.content : null;
        const decision = yield* handlePluginOperation({
          op: url.searchParams.get("op") ?? "",
          content,
          tunnelDomain: settings.tunnelDomain,
        });
        return HttpServerResponse.jsonUnsafe(decision);
      }),
    ).pipe(
      Layer.merge(
        // Caddy's on-demand TLS asks before it requests a certificate for a tunnel hostname.
        HttpRouter.add(
          "GET",
          "/tls/ask",
          Effect.gen(function* () {
            const request = yield* HttpServerRequest.HttpServerRequest;
            const domain = new URL(request.originalUrl, "http://caddy.invalid").searchParams.get(
              "domain",
            );
            const allowed =
              domain !== null &&
              domain.endsWith(`.${settings.tunnelDomain}`) &&
              (yield* (yield* FrpTunnels.FrpTunnels).servesHostname(domain));
            return HttpServerResponse.empty({ status: allowed ? 200 : 404 });
          }),
        ),
      ),
    ),
    { disableListenLog: true, disableLogger: true },
  ).pipe(
    Layer.provide(
      NodeHttpServer.layer(NodeHttp.createServer, {
        host: settings.frpPluginHost,
        port: settings.frpPluginPort,
      }),
    ),
  );

const relayNodeCorsMiddleware = HttpMiddleware.cors({
  allowedMethods: ["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
  allowedHeaders: [
    "authorization",
    "b3",
    "traceparent",
    "content-type",
    "dpop",
    "x-openbot-org-id",
    "x-relay-ticket",
    "x-host-secret",
    "idempotency-key",
  ],
  exposedHeaders: ["traceparent", "www-authenticate", "retry-after"],
  maxAge: 86_400,
});

const layerRelayNodeCors = HttpRouter.middleware(
  Effect.fnUntraced(function* <E, R>(
    httpEffect: Effect.Effect<
      HttpServerResponse.HttpServerResponse,
      E,
      HttpServerRequest.HttpServerRequest | R
    >,
  ) {
    const request = yield* HttpServerRequest.HttpServerRequest;
    if (
      isRelayHookPath(request.url) ||
      request.url.startsWith("/hooks/openbot/") ||
      request.url.startsWith("/sites/")
    ) {
      return yield* httpEffect;
    }
    return yield* relayNodeCorsMiddleware(httpEffect);
  }),
  { global: true },
);

const migrateDeviceFleet = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const statements = DeviceFleetStore.DEVICE_FLEET_MIGRATION_SQL.split("--> statement-breakpoint")
    .map((statement) => statement.trim())
    .filter((statement) => statement.length > 0);
  for (const statement of statements) {
    yield* sql.unsafe(statement);
  }
});

const layerDeviceFleetRoutes = (settings: RelayNodeSettings) =>
  DeviceFleetStore.layerRoutesWithServices({
    publicUrl: settings.publicUrl,
    nodeName: settings.nodeName,
    region: settings.nodeRegion,
  }).pipe(
    Layer.provide(
      Layer.mergeAll(
        DeviceFleetStore.layerPg,
        OpenBotAuth.layer.pipe(Layer.provideMerge(OpenBotStore.layerPg)),
      ),
    ),
  );

const layerRelayHttpServer = (settings: RelayNodeSettings) =>
  HttpRouter.serve(
    Layer.mergeAll(
      HttpApiBuilder.layer(RelayApi).pipe(Layer.provide(RelayLayers.layerRelayApiGroups)),
      OpenBotRoutes.layer(settings),
      RemoteDesktopRelay.layerRoutes,
      layerDeviceFleetRoutes(settings),
      RelayHttpApi.layerNotFoundRoute,
    ).pipe(Layer.provide([Etag.layerWeak, layerRelayNodeCors])),
    {
      routerConfig: RelayHttpApi.RELAY_HTTP_ROUTER_CONFIG,
      // Caddy terminates TLS (RELAY_PUBLIC_URL is always https), and DPoP proofs sign that URL.
      middleware: (app) =>
        Effect.updateService(app, HttpServerRequest.HttpServerRequest, (request) =>
          request.modify({ protocol: "https" }),
        ),
    },
  ).pipe(Layer.provide(NodeHttpServer.layer(NodeHttp.createServer, { port: settings.port })));

const program = Effect.gen(function* () {
  const settings = yield* loadSettings;
  const keys = yield* loadOrCreateCloudMintKeyPair(settings.dataDir);
  const layerDb = RelayNodeDb.layer(settings.databaseUrl);
  yield* RelayNodeDb.migrate.pipe(Effect.provide(layerDb));
  yield* migrateDeviceFleet.pipe(Effect.provide(layerDb));

  const layerRuntime = RemoteDesktopRelay.layer.pipe(
    Layer.provideMerge(RelayLayers.layerRuntime(settings, keys)),
    Layer.provideMerge(layerDb),
    Layer.provideMerge(FetchHttpClient.layer),
  );
  const layerApp = Layer.mergeAll(
    layerRelayHttpServer(settings),
    layerFrpPluginServer(settings),
    Layer.effectDiscard(
      Effect.forkScoped(
        pruneExpiredState.pipe(Effect.repeat(Schedule.spaced("5 minutes")), Effect.asVoid),
      ),
    ),
  ).pipe(Layer.provide(layerRuntime));

  yield* Effect.logInfo("Self-hosted relay listening", {
    publicUrl: settings.publicUrl,
    port: settings.port,
    frpPlugin: `${settings.frpPluginHost}:${settings.frpPluginPort}`,
    tunnelDomain: settings.tunnelDomain,
  });
  return yield* Layer.launch(layerApp);
});

program.pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain);
