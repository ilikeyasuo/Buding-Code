import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Base64Url from "effect/encoding/Base64Url";
import * as SqlClient from "effect/sql/SqlClient";

import { encodeFrpConnectorToken } from "@t3tools/shared/frpConnectorToken";
import * as ManagedEndpointProvider from "t3code-relay/src/environments/ManagedEndpointProvider.ts";

export interface FrpTunnelSettings {
  readonly tunnelDomain: string;
  readonly frpsAddr: string;
  readonly frpsPort: number;
}

export interface IngressRule {
  readonly hostname?: string | null;
  readonly path?: string | null;
  readonly service: string;
}

export interface FrpTunnelRow {
  readonly id: string;
  readonly name: string;
  readonly secret: string;
  readonly ingress: ReadonlyArray<IngressRule>;
  readonly createdAt: string;
  readonly deletedAt: string | null;
  readonly connectedAt: string | null;
  readonly connsInactiveAt: string | null;
}

interface DbRow {
  readonly id: string;
  readonly name: string;
  readonly secret: string;
  readonly ingress_json: unknown;
  readonly created_at: string;
  readonly deleted_at: string | null;
  readonly connected_at: string | null;
  readonly conns_inactive_at: string | null;
}

const toRow = (row: DbRow): FrpTunnelRow => ({
  id: row.id,
  name: row.name,
  secret: row.secret,
  ingress: Array.isArray(row.ingress_json) ? (row.ingress_json as Array<IngressRule>) : [],
  createdAt: row.created_at,
  deletedAt: row.deleted_at,
  connectedAt: row.connected_at,
  connsInactiveAt: row.conns_inactive_at,
});

/** Mirrors Cloudflare's tunnel status closely enough for the shared provider and reaper. */
const tunnelStatus = (row: FrpTunnelRow) =>
  row.connectedAt !== null && row.connsInactiveAt === null ? "healthy" : "inactive";

const notFound = { _tag: "TunnelNotFound" } as const;

/** The public hostname and loopback origin a tunnel serves, from its first hostname rule. */
export function tunnelRoute(
  row: FrpTunnelRow,
  tunnelDomain: string,
): { readonly subdomain: string; readonly localHost: string; readonly localPort: number } | null {
  const rule = row.ingress.find((entry) => typeof entry.hostname === "string" && entry.hostname);
  if (!rule?.hostname) return null;
  const suffix = `.${tunnelDomain}`;
  if (!rule.hostname.endsWith(suffix)) return null;
  const subdomain = rule.hostname.slice(0, -suffix.length);
  if (subdomain.length === 0 || subdomain.includes(".")) return null;
  let service: URL;
  try {
    service = new URL(rule.service);
  } catch {
    return null;
  }
  const port = Number(service.port);
  if (service.protocol !== "http:" || !Number.isInteger(port) || port <= 0) return null;
  return {
    subdomain,
    localHost: service.hostname.replace(/^\[(.*)\]$/u, "$1"),
    localPort: port,
  };
}

export class FrpTunnels extends Context.Service<
  FrpTunnels,
  {
    readonly find: (id: string) => Effect.Effect<FrpTunnelRow | null>;
    readonly markConnected: (id: string) => Effect.Effect<void>;
    readonly markDisconnected: (id: string) => Effect.Effect<void>;
    /** Whether a live tunnel serves this hostname; gates on-demand TLS certificates. */
    readonly servesHostname: (hostname: string) => Effect.Effect<boolean>;
    readonly tunnelClient: ManagedEndpointProvider.ManagedEndpointTunnelClient["Service"];
  }
>()("t3code-relay-node/frp/FrpTunnels") {}

export const make = Effect.fn("FrpTunnels.make")(function* (settings: FrpTunnelSettings) {
  const sql = yield* SqlClient.SqlClient;
  const random = yield* SecureRandom.SecureRandom;
  const nowIso = DateTime.now.pipe(Effect.map(DateTime.formatIso));

  const randomToken = (bytes: number) =>
    random.randomBytes(bytes).pipe(Effect.map(Base64Url.encode));

  const clientError = (
    operation: ManagedEndpointProvider.ManagedEndpointTunnelClientError["operation"],
    cause: unknown,
    ids: { readonly tunnelId?: string; readonly tunnelName?: string } = {},
  ) => new ManagedEndpointProvider.ManagedEndpointTunnelClientError({ operation, ...ids, cause });

  const find = (id: string) =>
    sql<DbRow>`SELECT * FROM relay_node_frp_tunnels WHERE id = ${id}`.pipe(
      Effect.map((rows) => (rows[0] === undefined ? null : toRow(rows[0]))),
    );

  const requireLive = (
    operation: ManagedEndpointProvider.ManagedEndpointTunnelClientError["operation"],
    tunnelId: string,
  ) =>
    find(tunnelId).pipe(
      Effect.mapError((cause) => clientError(operation, cause, { tunnelId })),
      Effect.filterOrFail(
        (row): row is FrpTunnelRow => row !== null && row.deletedAt === null,
        () => clientError(operation, notFound, { tunnelId }),
      ),
    );

  const asTunnel = (row: FrpTunnelRow): ManagedEndpointProvider.ManagedEndpointTunnel => ({
    id: row.id,
    name: row.name,
    status: tunnelStatus(row),
    createdAt: row.createdAt,
    connsInactiveAt: row.connsInactiveAt,
    deletedAt: row.deletedAt,
  });

  const tunnelClient: ManagedEndpointProvider.ManagedEndpointTunnelClient["Service"] = {
    get: (tunnelId) =>
      find(tunnelId).pipe(
        Effect.mapError((cause) => clientError("get", cause, { tunnelId })),
        Effect.flatMap((row) =>
          row === null
            ? Effect.fail(clientError("get", notFound, { tunnelId }))
            : Effect.succeed(asTunnel(row)),
        ),
      ),
    list: (request) =>
      sql<DbRow>`SELECT * FROM relay_node_frp_tunnels WHERE deleted_at IS NULL ORDER BY created_at, id`.pipe(
        Effect.map((rows) => {
          const filtered = rows.map(toRow).filter((row) => {
            if (request.name !== undefined && row.name !== request.name) return false;
            if (request.includePrefix !== undefined && !row.name.startsWith(request.includePrefix))
              return false;
            if (request.status !== undefined && tunnelStatus(row) !== request.status) return false;
            if (request.existedAt !== undefined && row.createdAt > request.existedAt) return false;
            if (
              request.wasInactiveAt !== undefined &&
              (row.connsInactiveAt === null || row.connsInactiveAt > request.wasInactiveAt)
            )
              return false;
            return true;
          });
          const perPage = request.perPage ?? 100;
          const page = request.page ?? 1;
          return {
            result: filtered.slice((page - 1) * perPage, page * perPage).map(asTunnel),
            resultInfo: { page, perPage, totalCount: filtered.length },
          };
        }),
        Effect.mapError((cause) =>
          clientError(
            "list",
            cause,
            request.name === undefined ? {} : { tunnelName: request.name },
          ),
        ),
      ),
    create: Effect.fn("FrpTunnels.create")(
      function* (request) {
        const id = yield* random.uuidV4();
        const secret = yield* randomToken(32);
        const createdAt = yield* nowIso;
        const rows = yield* sql<DbRow>`INSERT INTO relay_node_frp_tunnels
            (id, name, secret, created_at)
            VALUES (${id}, ${request.name}, ${secret}, ${createdAt})
            RETURNING *`;
        const row = rows[0];
        if (row === undefined) return yield* Effect.die(new Error("Tunnel insert returned no row"));
        return asTunnel(toRow(row));
      },
      (effect, request) =>
        effect.pipe(
          Effect.mapError((cause) => clientError("create", cause, { tunnelName: request.name })),
        ),
    ),
    putConfiguration: (tunnelId, config) =>
      requireLive("put-configuration", tunnelId).pipe(
        Effect.andThen(
          sql`UPDATE relay_node_frp_tunnels SET ingress_json = ${JSON.stringify(config.ingress)}::jsonb WHERE id = ${tunnelId}`.pipe(
            Effect.mapError((cause) => clientError("put-configuration", cause, { tunnelId })),
          ),
        ),
      ),
    getConfiguration: (tunnelId) =>
      requireLive("get-configuration", tunnelId).pipe(
        Effect.map((row) => ({ ingress: row.ingress })),
      ),
    getToken: (tunnelId) =>
      requireLive("get-token", tunnelId).pipe(
        Effect.flatMap((row) => {
          const route = tunnelRoute(row, settings.tunnelDomain);
          return route === null
            ? Effect.fail(clientError("get-token", "tunnel has no hostname route", { tunnelId }))
            : Effect.succeed(
                encodeFrpConnectorToken({
                  serverAddr: settings.frpsAddr,
                  serverPort: settings.frpsPort,
                  subdomain: route.subdomain,
                  hostname: `${route.subdomain}.${settings.tunnelDomain}`,
                  tunnelId: row.id,
                  secret: row.secret,
                  localHost: route.localHost,
                  localPort: route.localPort,
                }),
              );
        }),
      ),
    delete: Effect.fn("FrpTunnels.delete")(
      function* (tunnelId) {
        const deletedAt = yield* nowIso;
        const rows = yield* sql<{
          readonly id: string;
        }>`UPDATE relay_node_frp_tunnels SET deleted_at = ${deletedAt} WHERE id = ${tunnelId} AND deleted_at IS NULL RETURNING id`;
        if (rows.length === 0) return yield* Effect.fail(notFound);
      },
      (effect, tunnelId) =>
        effect.pipe(Effect.mapError((cause) => clientError("delete", cause, { tunnelId }))),
    ),
    disconnect: Effect.fn("FrpTunnels.disconnect")(
      function* (tunnelId) {
        const secret = yield* randomToken(32);
        const inactiveAt = yield* nowIso;
        yield* sql`UPDATE relay_node_frp_tunnels SET secret = ${secret}, conns_inactive_at = ${inactiveAt} WHERE id = ${tunnelId}`;
      },
      (effect, tunnelId) =>
        effect.pipe(Effect.mapError((cause) => clientError("disconnect", cause, { tunnelId }))),
    ),
  };

  return FrpTunnels.of({
    find: Effect.fn("FrpTunnels.find")((id: string) => find(id).pipe(Effect.orDie)),
    markConnected: Effect.fn("FrpTunnels.markConnected")((id: string) =>
      nowIso.pipe(
        Effect.flatMap(
          (connectedAt) =>
            sql`UPDATE relay_node_frp_tunnels SET connected_at = ${connectedAt}, conns_inactive_at = NULL WHERE id = ${id}`,
        ),
        Effect.asVoid,
        Effect.orDie,
      ),
    ),
    markDisconnected: Effect.fn("FrpTunnels.markDisconnected")((id: string) =>
      nowIso.pipe(
        Effect.flatMap(
          (inactiveAt) =>
            sql`UPDATE relay_node_frp_tunnels SET conns_inactive_at = ${inactiveAt} WHERE id = ${id}`,
        ),
        Effect.asVoid,
        Effect.orDie,
      ),
    ),
    servesHostname: Effect.fn("FrpTunnels.servesHostname")((hostname: string) =>
      sql<{
        readonly id: string;
      }>`SELECT id FROM relay_node_frp_tunnels WHERE deleted_at IS NULL AND ingress_json @> ${JSON.stringify([{ hostname }])}::jsonb LIMIT 1`.pipe(
        Effect.map((rows) => rows.length > 0),
        Effect.orDie,
      ),
    ),
    tunnelClient,
  });
});

export const layer = (settings: FrpTunnelSettings) => Layer.effect(FrpTunnels, make(settings));

/** Wildcard DNS already routes every tunnel hostname to frps, so records are bookkeeping only. */
export const dnsClient: ManagedEndpointProvider.ManagedEndpointDnsClient["Service"] = {
  listRecords: (hostname) => Effect.succeed([{ id: `wildcard:${hostname}` }]),
  createRecord: (request) => Effect.succeed({ id: `wildcard:${request.name}` }),
  updateRecord: () => Effect.void,
  deleteRecord: () => Effect.void,
};

/** The shared tunnel provider, running against frp-backed tunnel and DNS clients. */
export const layerManagedEndpointProvider = ManagedEndpointProvider.layer.pipe(
  Layer.provideMerge(ManagedEndpointProvider.layerDnsClient(dnsClient)),
  Layer.provideMerge(
    Layer.effect(
      ManagedEndpointProvider.ManagedEndpointTunnelClient,
      Effect.gen(function* () {
        return (yield* FrpTunnels).tunnelClient;
      }),
    ),
  ),
);
