import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import type * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import {
  DEFAULT_ENTERPRISE_QUOTA_LIMITS,
  DEFAULT_PERSONAL_QUOTA_LIMITS,
  DEVICE_MANAGEMENT_LIMITS,
  DeviceFleetHeartbeatInput,
  DeviceManagementAction,
  type DeviceConnectionKind,
  type DeviceEdition,
  type DeviceManagementMember,
  type DeviceManagementSnapshot,
  type DeviceQuotaLimits,
  type DeviceQuotaSummary,
  type DeviceRemoteAccessPolicy,
  type ManagedDeviceRecord,
  type ManagedLoginClientSurface,
  type ManagedLoginSession,
  type RelayNodeSummary,
} from "../../../../packages/contracts/src/deviceManagement.ts";
import { OpenBotAuth, type OpenBotPrincipal } from "../openbot/OpenBotAuth.ts";
import {
  asJsonRecord,
  encodeJson,
  errorResponse,
  jsonResponse,
  readJsonBody,
  requestedOrgId,
  requestSearchParams,
} from "../openbot/OpenBotJson.ts";
import { OpenBotStore, type OpenBotOrgRole } from "../openbot/OpenBotStore.ts";

export const DEVICE_FLEET_MIGRATION_SQL = `CREATE TABLE IF NOT EXISTS "device_fleet_devices" (
	"device_id" varchar(256) PRIMARY KEY,
	"owner_user_id" varchar(191) NOT NULL,
	"owner_label" varchar(191) NOT NULL,
	"org_id" varchar(64),
	"name" varchar(128) NOT NULL,
	"platform" varchar(64) NOT NULL DEFAULT 'unknown',
	"role_tag" varchar(64) NOT NULL DEFAULT '',
	"assigned_member_ids_json" jsonb NOT NULL DEFAULT '[]'::jsonb,
	"access_policy" varchar(32) NOT NULL DEFAULT 'full_control',
	"online" boolean NOT NULL DEFAULT true,
	"desktop_ready" boolean NOT NULL DEFAULT false,
	"cli_ready" boolean NOT NULL DEFAULT false,
	"connection_kind" varchar(32) NOT NULL DEFAULT 'relay',
	"bots_count" integer NOT NULL DEFAULT 0,
	"remote_control_devices_count" integer NOT NULL DEFAULT 0,
	"im_bridges_count" integer NOT NULL DEFAULT 0,
	"last_seen_at" varchar(64) NOT NULL,
	"created_at" varchar(64) NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "device_fleet_devices_owner_idx" ON "device_fleet_devices" ("owner_user_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "device_fleet_devices_org_idx" ON "device_fleet_devices" ("org_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "device_fleet_sessions" (
	"session_id" varchar(256) PRIMARY KEY,
	"user_sub" varchar(191) NOT NULL,
	"org_id" varchar(64),
	"device_id" varchar(256),
	"device_name" varchar(191) NOT NULL,
	"client_surface" varchar(32) NOT NULL DEFAULT 'desktop',
	"ip_hint" varchar(128),
	"last_active_at" varchar(64) NOT NULL,
	"revoked_at" varchar(64)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "device_fleet_sessions_user_idx" ON "device_fleet_sessions" ("user_sub");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "device_fleet_sessions_org_idx" ON "device_fleet_sessions" ("org_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "device_fleet_preferences" (
	"scope_key" varchar(256) PRIMARY KEY,
	"edition" varchar(32) NOT NULL DEFAULT 'personal',
	"org_id" varchar(64),
	"selected_relay_node_id" varchar(128),
	"quota_limits_json" jsonb NOT NULL DEFAULT '{}'::jsonb,
	"updated_at" varchar(64) NOT NULL
);`;

export interface DeviceFleetDeviceRow {
  readonly deviceId: string;
  readonly ownerUserId: string;
  readonly ownerLabel: string;
  readonly orgId: string | null;
  readonly name: string;
  readonly platform: string;
  readonly roleTag: string;
  readonly assignedMemberIds: ReadonlyArray<string>;
  readonly accessPolicy: DeviceRemoteAccessPolicy;
  readonly online: boolean;
  readonly desktopReady: boolean;
  readonly cliReady: boolean;
  readonly connectionKind: DeviceConnectionKind;
  readonly botsCount: number;
  readonly remoteControlDevicesCount: number;
  readonly imBridgesCount: number;
  readonly lastSeenAt: string;
  readonly createdAt: string;
}

export interface DeviceFleetSessionRow {
  readonly sessionId: string;
  readonly userSub: string;
  readonly orgId: string | null;
  readonly deviceId: string | null;
  readonly deviceName: string;
  readonly clientSurface: ManagedLoginClientSurface;
  readonly ipHint: string | null;
  readonly lastActiveAt: string;
  readonly revokedAt: string | null;
}

export interface DeviceFleetPreferenceRow {
  readonly scopeKey: string;
  readonly edition: DeviceEdition;
  readonly orgId: string | null;
  readonly selectedRelayNodeId: string | null;
  readonly quotaLimits: Partial<DeviceQuotaLimits>;
  readonly updatedAt: string;
}

export interface DeviceFleetRelayConfig {
  readonly publicUrl: string;
  readonly nodeId?: string;
  readonly nodeName?: string;
  readonly region?: string;
  readonly latencyMs?: number | null;
  readonly availableRelayNodes?: ReadonlyArray<RelayNodeSummary>;
}

export class DeviceFleetStore extends Context.Service<
  DeviceFleetStore,
  {
    readonly listPersonalDevices: (
      ownerUserId: string,
    ) => Effect.Effect<ReadonlyArray<DeviceFleetDeviceRow>>;
    readonly listOrgDevices: (orgId: string) => Effect.Effect<ReadonlyArray<DeviceFleetDeviceRow>>;
    readonly findDevice: (deviceId: string) => Effect.Effect<DeviceFleetDeviceRow | null>;
    readonly upsertDevice: (row: DeviceFleetDeviceRow) => Effect.Effect<void>;
    readonly deleteDevice: (deviceId: string) => Effect.Effect<boolean>;

    readonly listActiveUserSessions: (
      userSub: string,
    ) => Effect.Effect<ReadonlyArray<DeviceFleetSessionRow>>;
    readonly listActiveOrgSessions: (
      orgId: string,
    ) => Effect.Effect<ReadonlyArray<DeviceFleetSessionRow>>;
    readonly findSession: (sessionId: string) => Effect.Effect<DeviceFleetSessionRow | null>;
    readonly upsertSession: (row: DeviceFleetSessionRow) => Effect.Effect<void>;
    readonly revokeSession: (sessionId: string, revokedAt: string) => Effect.Effect<boolean>;

    readonly findPreference: (scopeKey: string) => Effect.Effect<DeviceFleetPreferenceRow | null>;
    readonly upsertPreference: (row: DeviceFleetPreferenceRow) => Effect.Effect<void>;
  }
>()("t3code-relay-node/remote/DeviceFleetStore") {}

export class DeviceFleetHttp extends Context.Service<
  DeviceFleetHttp,
  {
    readonly snapshot: (
      principal: OpenBotPrincipal,
      request: HttpServerRequest.HttpServerRequest,
    ) => Effect.Effect<HttpServerResponse.HttpServerResponse>;
    readonly heartbeat: (
      principal: OpenBotPrincipal,
      request: HttpServerRequest.HttpServerRequest,
    ) => Effect.Effect<HttpServerResponse.HttpServerResponse>;
    readonly action: (
      principal: OpenBotPrincipal,
      request: HttpServerRequest.HttpServerRequest,
    ) => Effect.Effect<HttpServerResponse.HttpServerResponse>;
  }
>()("t3code-relay-node/remote/DeviceFleetStore/DeviceFleetHttp") {}

interface DeviceDbRow {
  readonly device_id: string;
  readonly owner_user_id: string;
  readonly owner_label: string;
  readonly org_id: string | null;
  readonly name: string;
  readonly platform: string;
  readonly role_tag: string;
  readonly assigned_member_ids_json: unknown;
  readonly access_policy: string;
  readonly online: boolean;
  readonly desktop_ready: boolean;
  readonly cli_ready: boolean;
  readonly connection_kind: string;
  readonly bots_count: number;
  readonly remote_control_devices_count: number;
  readonly im_bridges_count: number;
  readonly last_seen_at: string;
  readonly created_at: string;
}

interface SessionDbRow {
  readonly session_id: string;
  readonly user_sub: string;
  readonly org_id: string | null;
  readonly device_id: string | null;
  readonly device_name: string;
  readonly client_surface: string;
  readonly ip_hint: string | null;
  readonly last_active_at: string;
  readonly revoked_at: string | null;
}

interface PreferenceDbRow {
  readonly scope_key: string;
  readonly edition: string;
  readonly org_id: string | null;
  readonly selected_relay_node_id: string | null;
  readonly quota_limits_json: unknown;
  readonly updated_at: string;
}

const StringArrayJsonSchema = Schema.fromJsonString(Schema.Array(Schema.String));
const decodeStringArrayJsonSync = Schema.decodeSync(StringArrayJsonSchema);

function toEdition(value: string): DeviceEdition {
  return value === "enterprise" ? "enterprise" : "personal";
}

function toAccessPolicy(value: string): DeviceRemoteAccessPolicy {
  switch (value) {
    case "view_only":
    case "cli_only":
    case "denied":
      return value;
    default:
      return "full_control";
  }
}

function toConnectionKind(value: string): DeviceConnectionKind {
  switch (value) {
    case "local":
    case "tailscale":
    case "p2p":
      return value;
    default:
      return "relay";
  }
}

function toClientSurface(value: string): ManagedLoginClientSurface {
  switch (value) {
    case "web":
    case "mobile":
    case "cli":
      return value;
    default:
      return "desktop";
  }
}

function asStringArray(value: unknown): ReadonlyArray<string> {
  if (Array.isArray(value)) {
    return value.filter((item): item is string => typeof item === "string" && item.length > 0);
  }
  if (typeof value === "string") {
    try {
      return decodeStringArrayJsonSync(value).filter((item) => item.length > 0);
    } catch {
      return [];
    }
  }
  return [];
}

function parseQuotaLimitField(value: unknown): number | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value === "number" && Number.isInteger(value) && value >= 0) {
    return Math.min(DEVICE_MANAGEMENT_LIMITS.maxQuotaValue, value);
  }
  return undefined;
}

function parsePartialQuotaLimits(value: unknown): Partial<DeviceQuotaLimits> {
  const record = asJsonRecord(value);
  const computersLimit = parseQuotaLimitField(record.computersLimit);
  const loginDevicesLimit = parseQuotaLimitField(record.loginDevicesLimit);
  const botsLimit = parseQuotaLimitField(record.botsLimit);
  const remoteControlDevicesLimit = parseQuotaLimitField(record.remoteControlDevicesLimit);
  const imBridgesLimit = parseQuotaLimitField(record.imBridgesLimit);
  return {
    ...(computersLimit !== undefined ? { computersLimit } : {}),
    ...(loginDevicesLimit !== undefined ? { loginDevicesLimit } : {}),
    ...(botsLimit !== undefined ? { botsLimit } : {}),
    ...(remoteControlDevicesLimit !== undefined ? { remoteControlDevicesLimit } : {}),
    ...(imBridgesLimit !== undefined ? { imBridgesLimit } : {}),
  };
}

function mapDeviceDbRow(row: DeviceDbRow): DeviceFleetDeviceRow {
  return {
    deviceId: row.device_id,
    ownerUserId: row.owner_user_id,
    ownerLabel: row.owner_label,
    orgId: row.org_id,
    name: row.name,
    platform: row.platform,
    roleTag: row.role_tag,
    assignedMemberIds: asStringArray(row.assigned_member_ids_json),
    accessPolicy: toAccessPolicy(row.access_policy),
    online: Boolean(row.online),
    desktopReady: Boolean(row.desktop_ready),
    cliReady: Boolean(row.cli_ready),
    connectionKind: toConnectionKind(row.connection_kind),
    botsCount: Number(row.bots_count),
    remoteControlDevicesCount: Number(row.remote_control_devices_count),
    imBridgesCount: Number(row.im_bridges_count),
    lastSeenAt: row.last_seen_at,
    createdAt: row.created_at,
  };
}

function mapSessionDbRow(row: SessionDbRow): DeviceFleetSessionRow {
  return {
    sessionId: row.session_id,
    userSub: row.user_sub,
    orgId: row.org_id,
    deviceId: row.device_id,
    deviceName: row.device_name,
    clientSurface: toClientSurface(row.client_surface),
    ipHint: row.ip_hint,
    lastActiveAt: row.last_active_at,
    revokedAt: row.revoked_at,
  };
}

function mapPreferenceDbRow(row: PreferenceDbRow): DeviceFleetPreferenceRow {
  return {
    scopeKey: row.scope_key,
    edition: toEdition(row.edition),
    orgId: row.org_id,
    selectedRelayNodeId: row.selected_relay_node_id,
    quotaLimits: parsePartialQuotaLimits(row.quota_limits_json),
    updatedAt: row.updated_at,
  };
}

export const layerPg = Layer.effect(
  DeviceFleetStore,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const statements = DEVICE_FLEET_MIGRATION_SQL.split("--> statement-breakpoint")
      .map((statement) => statement.trim())
      .filter((statement) => statement.length > 0);
    for (const statement of statements) {
      yield* sql.unsafe(statement).pipe(Effect.orDie);
    }

    return DeviceFleetStore.of({
      listPersonalDevices: Effect.fn("DeviceFleetStore.pg.listPersonalDevices")((ownerUserId) =>
        sql<DeviceDbRow>`SELECT * FROM device_fleet_devices
          WHERE owner_user_id = ${ownerUserId} AND org_id IS NULL
          ORDER BY created_at ASC, device_id ASC`.pipe(
          Effect.map((rows) => rows.map(mapDeviceDbRow)),
          Effect.orDie,
        ),
      ),
      listOrgDevices: Effect.fn("DeviceFleetStore.pg.listOrgDevices")((orgId) =>
        sql<DeviceDbRow>`SELECT * FROM device_fleet_devices
          WHERE org_id = ${orgId}
          ORDER BY created_at ASC, device_id ASC`.pipe(
          Effect.map((rows) => rows.map(mapDeviceDbRow)),
          Effect.orDie,
        ),
      ),
      findDevice: Effect.fn("DeviceFleetStore.pg.findDevice")((deviceId) =>
        sql<DeviceDbRow>`SELECT * FROM device_fleet_devices WHERE device_id = ${deviceId} LIMIT 1`.pipe(
          Effect.map((rows) => (rows[0] === undefined ? null : mapDeviceDbRow(rows[0]))),
          Effect.orDie,
        ),
      ),
      upsertDevice: Effect.fn("DeviceFleetStore.pg.upsertDevice")((row) =>
        sql`INSERT INTO device_fleet_devices (
            device_id, owner_user_id, owner_label, org_id, name, platform, role_tag,
            assigned_member_ids_json, access_policy, online, desktop_ready, cli_ready,
            connection_kind, bots_count, remote_control_devices_count, im_bridges_count,
            last_seen_at, created_at
          ) VALUES (
            ${row.deviceId}, ${row.ownerUserId}, ${row.ownerLabel}, ${row.orgId}, ${row.name},
            ${row.platform}, ${row.roleTag}, ${encodeJson(row.assignedMemberIds)}::jsonb,
            ${row.accessPolicy}, ${row.online}, ${row.desktopReady}, ${row.cliReady},
            ${row.connectionKind}, ${row.botsCount}, ${row.remoteControlDevicesCount},
            ${row.imBridgesCount}, ${row.lastSeenAt}, ${row.createdAt}
          )
          ON CONFLICT (device_id) DO UPDATE SET
            owner_user_id = EXCLUDED.owner_user_id,
            owner_label = EXCLUDED.owner_label,
            org_id = EXCLUDED.org_id,
            name = EXCLUDED.name,
            platform = EXCLUDED.platform,
            role_tag = EXCLUDED.role_tag,
            assigned_member_ids_json = EXCLUDED.assigned_member_ids_json,
            access_policy = EXCLUDED.access_policy,
            online = EXCLUDED.online,
            desktop_ready = EXCLUDED.desktop_ready,
            cli_ready = EXCLUDED.cli_ready,
            connection_kind = EXCLUDED.connection_kind,
            bots_count = EXCLUDED.bots_count,
            remote_control_devices_count = EXCLUDED.remote_control_devices_count,
            im_bridges_count = EXCLUDED.im_bridges_count,
            last_seen_at = EXCLUDED.last_seen_at`.pipe(Effect.asVoid, Effect.orDie),
      ),
      deleteDevice: Effect.fn("DeviceFleetStore.pg.deleteDevice")((deviceId) =>
        sql<{
          readonly device_id: string;
        }>`DELETE FROM device_fleet_devices WHERE device_id = ${deviceId} RETURNING device_id`.pipe(
          Effect.map((rows) => rows.length > 0),
          Effect.orDie,
        ),
      ),
      listActiveUserSessions: Effect.fn("DeviceFleetStore.pg.listActiveUserSessions")((userSub) =>
        sql<SessionDbRow>`SELECT * FROM device_fleet_sessions
          WHERE user_sub = ${userSub} AND revoked_at IS NULL
          ORDER BY last_active_at DESC, session_id ASC`.pipe(
          Effect.map((rows) => rows.map(mapSessionDbRow)),
          Effect.orDie,
        ),
      ),
      listActiveOrgSessions: Effect.fn("DeviceFleetStore.pg.listActiveOrgSessions")((orgId) =>
        sql<SessionDbRow>`SELECT * FROM device_fleet_sessions
          WHERE org_id = ${orgId} AND revoked_at IS NULL
          ORDER BY last_active_at DESC, session_id ASC`.pipe(
          Effect.map((rows) => rows.map(mapSessionDbRow)),
          Effect.orDie,
        ),
      ),
      findSession: Effect.fn("DeviceFleetStore.pg.findSession")((sessionId) =>
        sql<SessionDbRow>`SELECT * FROM device_fleet_sessions WHERE session_id = ${sessionId} LIMIT 1`.pipe(
          Effect.map((rows) => (rows[0] === undefined ? null : mapSessionDbRow(rows[0]))),
          Effect.orDie,
        ),
      ),
      upsertSession: Effect.fn("DeviceFleetStore.pg.upsertSession")((row) =>
        sql`INSERT INTO device_fleet_sessions (
            session_id, user_sub, org_id, device_id, device_name, client_surface, ip_hint,
            last_active_at, revoked_at
          ) VALUES (
            ${row.sessionId}, ${row.userSub}, ${row.orgId}, ${row.deviceId}, ${row.deviceName},
            ${row.clientSurface}, ${row.ipHint}, ${row.lastActiveAt}, ${row.revokedAt}
          )
          ON CONFLICT (session_id) DO UPDATE SET
            org_id = EXCLUDED.org_id,
            device_id = EXCLUDED.device_id,
            device_name = EXCLUDED.device_name,
            client_surface = EXCLUDED.client_surface,
            ip_hint = EXCLUDED.ip_hint,
            last_active_at = EXCLUDED.last_active_at`.pipe(Effect.asVoid, Effect.orDie),
      ),
      revokeSession: Effect.fn("DeviceFleetStore.pg.revokeSession")((sessionId, revokedAt) =>
        sql<{ readonly session_id: string }>`UPDATE device_fleet_sessions
          SET revoked_at = ${revokedAt}
          WHERE session_id = ${sessionId} AND revoked_at IS NULL
          RETURNING session_id`.pipe(
          Effect.map((rows) => rows.length > 0),
          Effect.orDie,
        ),
      ),
      findPreference: Effect.fn("DeviceFleetStore.pg.findPreference")((scopeKey) =>
        sql<PreferenceDbRow>`SELECT * FROM device_fleet_preferences WHERE scope_key = ${scopeKey} LIMIT 1`.pipe(
          Effect.map((rows) => (rows[0] === undefined ? null : mapPreferenceDbRow(rows[0]))),
          Effect.orDie,
        ),
      ),
      upsertPreference: Effect.fn("DeviceFleetStore.pg.upsertPreference")((row) =>
        sql`INSERT INTO device_fleet_preferences (
            scope_key, edition, org_id, selected_relay_node_id, quota_limits_json, updated_at
          ) VALUES (
            ${row.scopeKey}, ${row.edition}, ${row.orgId}, ${row.selectedRelayNodeId},
            ${encodeJson(row.quotaLimits)}::jsonb, ${row.updatedAt}
          )
          ON CONFLICT (scope_key) DO UPDATE SET
            edition = EXCLUDED.edition,
            org_id = EXCLUDED.org_id,
            selected_relay_node_id = EXCLUDED.selected_relay_node_id,
            quota_limits_json = EXCLUDED.quota_limits_json,
            updated_at = EXCLUDED.updated_at`.pipe(Effect.asVoid, Effect.orDie),
      ),
    });
  }),
);

export const layerMemory = Layer.sync(DeviceFleetStore, () => {
  const devices = new Map<string, DeviceFleetDeviceRow>();
  const sessions = new Map<string, DeviceFleetSessionRow>();
  const preferences = new Map<string, DeviceFleetPreferenceRow>();

  return DeviceFleetStore.of({
    listPersonalDevices: Effect.fn("DeviceFleetStore.memory.listPersonalDevices")((ownerUserId) =>
      Effect.sync(() =>
        [...devices.values()]
          .filter((row) => row.ownerUserId === ownerUserId && row.orgId === null)
          .toSorted(
            (a, b) =>
              a.createdAt.localeCompare(b.createdAt) || a.deviceId.localeCompare(b.deviceId),
          ),
      ),
    ),
    listOrgDevices: Effect.fn("DeviceFleetStore.memory.listOrgDevices")((orgId) =>
      Effect.sync(() =>
        [...devices.values()]
          .filter((row) => row.orgId === orgId)
          .toSorted(
            (a, b) =>
              a.createdAt.localeCompare(b.createdAt) || a.deviceId.localeCompare(b.deviceId),
          ),
      ),
    ),
    findDevice: Effect.fn("DeviceFleetStore.memory.findDevice")((deviceId) =>
      Effect.sync(() => devices.get(deviceId) ?? null),
    ),
    upsertDevice: Effect.fn("DeviceFleetStore.memory.upsertDevice")((row) =>
      Effect.sync(() => {
        devices.set(row.deviceId, { ...row, assignedMemberIds: [...row.assignedMemberIds] });
      }),
    ),
    deleteDevice: Effect.fn("DeviceFleetStore.memory.deleteDevice")((deviceId) =>
      Effect.sync(() => devices.delete(deviceId)),
    ),
    listActiveUserSessions: Effect.fn("DeviceFleetStore.memory.listActiveUserSessions")((userSub) =>
      Effect.sync(() =>
        [...sessions.values()]
          .filter((row) => row.userSub === userSub && row.revokedAt === null)
          .toSorted(
            (a, b) =>
              b.lastActiveAt.localeCompare(a.lastActiveAt) ||
              a.sessionId.localeCompare(b.sessionId),
          ),
      ),
    ),
    listActiveOrgSessions: Effect.fn("DeviceFleetStore.memory.listActiveOrgSessions")((orgId) =>
      Effect.sync(() =>
        [...sessions.values()]
          .filter((row) => row.orgId === orgId && row.revokedAt === null)
          .toSorted(
            (a, b) =>
              b.lastActiveAt.localeCompare(a.lastActiveAt) ||
              a.sessionId.localeCompare(b.sessionId),
          ),
      ),
    ),
    findSession: Effect.fn("DeviceFleetStore.memory.findSession")((sessionId) =>
      Effect.sync(() => sessions.get(sessionId) ?? null),
    ),
    upsertSession: Effect.fn("DeviceFleetStore.memory.upsertSession")((row) =>
      Effect.sync(() => {
        const existing = sessions.get(row.sessionId);
        sessions.set(row.sessionId, {
          ...row,
          revokedAt: existing?.revokedAt ?? row.revokedAt,
        });
      }),
    ),
    revokeSession: Effect.fn("DeviceFleetStore.memory.revokeSession")((sessionId, revokedAt) =>
      Effect.sync(() => {
        const existing = sessions.get(sessionId);
        if (!existing || existing.revokedAt !== null) return false;
        sessions.set(sessionId, { ...existing, revokedAt });
        return true;
      }),
    ),
    findPreference: Effect.fn("DeviceFleetStore.memory.findPreference")((scopeKey) =>
      Effect.sync(() => preferences.get(scopeKey) ?? null),
    ),
    upsertPreference: Effect.fn("DeviceFleetStore.memory.upsertPreference")((row) =>
      Effect.sync(() => {
        preferences.set(row.scopeKey, { ...row, quotaLimits: { ...row.quotaLimits } });
      }),
    ),
  });
});

const decodeHeartbeatBody = Schema.decodeUnknownEffect(DeviceFleetHeartbeatInput);
const decodeActionBody = Schema.decodeUnknownEffect(DeviceManagementAction);

function isOrgAdminRole(role: OpenBotOrgRole | null): boolean {
  return role === "owner" || role === "admin";
}

function userPreferenceKey(userSub: string): string {
  return `user:${userSub}`;
}

function orgPreferenceKey(orgId: string): string {
  return `org:${orgId}`;
}

function defaultRelayNodes(config: DeviceFleetRelayConfig): ReadonlyArray<RelayNodeSummary> {
  if (config.availableRelayNodes && config.availableRelayNodes.length > 0) {
    return config.availableRelayNodes;
  }
  let hostLabel = config.publicUrl;
  try {
    hostLabel = new URL(config.publicUrl).hostname;
  } catch {
    hostLabel = config.publicUrl;
  }
  return [
    {
      id: config.nodeId ?? "relay-primary",
      name: config.nodeName ?? hostLabel,
      region: config.region ?? "Self-hosted",
      url: config.publicUrl,
      assigned: true,
      healthy: true,
      latencyMs: config.latencyMs ?? null,
    },
  ];
}

function resolveRelayNodes(
  config: DeviceFleetRelayConfig,
  selectedRelayNodeId: string | null,
): {
  readonly relayNode: RelayNodeSummary | null;
  readonly availableRelayNodes: ReadonlyArray<RelayNodeSummary>;
} {
  const baseNodes = defaultRelayNodes(config);
  const selectedId =
    selectedRelayNodeId !== null && baseNodes.some((node) => node.id === selectedRelayNodeId)
      ? selectedRelayNodeId
      : (baseNodes.find((node) => node.assigned)?.id ?? baseNodes[0]?.id ?? null);
  const availableRelayNodes = baseNodes.map((node) => ({
    ...node,
    assigned: selectedId !== null && node.id === selectedId,
  }));
  const relayNode = availableRelayNodes.find((node) => node.assigned) ?? null;
  return { relayNode, availableRelayNodes };
}

function computeQuotaSummary(input: {
  readonly devices: ReadonlyArray<DeviceFleetDeviceRow>;
  readonly sessions: ReadonlyArray<DeviceFleetSessionRow>;
  readonly limits: DeviceQuotaLimits;
}): DeviceQuotaSummary {
  const botsUsed = input.devices.reduce((sum, device) => sum + Math.max(0, device.botsCount), 0);
  const reportedRemoteUsed = input.devices.reduce(
    (sum, device) => sum + Math.max(0, device.remoteControlDevicesCount),
    0,
  );
  const desktopReadyCount = input.devices.filter((device) => device.desktopReady).length;
  const imBridgesUsed = input.devices.reduce(
    (sum, device) => sum + Math.max(0, device.imBridgesCount),
    0,
  );
  return {
    computers: {
      used: input.devices.length,
      limit: input.limits.computersLimit,
    },
    loginDevices: {
      used: input.sessions.length,
      limit: input.limits.loginDevicesLimit,
    },
    bots: {
      used: botsUsed,
      limit: input.limits.botsLimit,
    },
    remoteControlDevices: {
      used: Math.max(reportedRemoteUsed, desktopReadyCount),
      limit: input.limits.remoteControlDevicesLimit,
    },
    imBridges: {
      used: imBridgesUsed,
      limit: input.limits.imBridgesLimit,
    },
  };
}

function toManagedDeviceRecord(
  row: DeviceFleetDeviceRow,
  currentDeviceId: string | null,
): ManagedDeviceRecord {
  return {
    deviceId: row.deviceId,
    name: row.name,
    platform: row.platform,
    roleTag: row.roleTag,
    ownerUserId: row.ownerUserId,
    ownerLabel: row.ownerLabel,
    orgId: row.orgId,
    assignedMemberIds: [...row.assignedMemberIds],
    accessPolicy: row.accessPolicy,
    online: row.online,
    desktopReady: row.desktopReady,
    cliReady: row.cliReady,
    connectionKind: row.connectionKind,
    lastSeenAt: row.lastSeenAt,
    createdAt: row.createdAt,
    isCurrentDevice: currentDeviceId !== null && row.deviceId === currentDeviceId,
  };
}

function toManagedLoginSession(
  row: DeviceFleetSessionRow,
  currentSessionId: string | null,
): ManagedLoginSession {
  return {
    sessionId: row.sessionId,
    deviceName: row.deviceName,
    clientSurface: row.clientSurface,
    ipHint: row.ipHint,
    lastActiveAt: row.lastActiveAt,
    current: currentSessionId !== null && row.sessionId === currentSessionId,
  };
}

function validateQuotaPatchValue(
  value: number | null | undefined,
  field: string,
): HttpServerResponse.HttpServerResponse | null {
  if (value === undefined || value === null) return null;
  if (!Number.isInteger(value) || value < 0 || value > DEVICE_MANAGEMENT_LIMITS.maxQuotaValue) {
    return errorResponse(
      400,
      "invalid_quota",
      `${field} must be an integer between 0 and ${DEVICE_MANAGEMENT_LIMITS.maxQuotaValue}, or null.`,
    );
  }
  return null;
}

export const makeHttp = Effect.fn("DeviceFleetHttp.make")(function* (
  config: DeviceFleetRelayConfig,
) {
  const fleetStore = yield* DeviceFleetStore;
  const openBotStore = yield* OpenBotStore;
  const nowIso = DateTime.now.pipe(Effect.map(DateTime.formatIso));

  const resolveScope = Effect.fn("DeviceFleetHttp.resolveScope")(function* (
    principal: OpenBotPrincipal,
    options: {
      readonly requestedOrg?: string | null;
      readonly requestedEdition?: DeviceEdition | null;
    },
  ) {
    const userPref = yield* fleetStore.findPreference(userPreferenceKey(principal.userSub));
    const userOrgs = yield* openBotStore.listUserOrganizations(principal.userSub);

    if (options.requestedEdition === "personal") {
      return {
        edition: "personal" as const,
        org: null,
        role: null,
        userPref,
      };
    }

    const candidateOrgId =
      options.requestedOrg ??
      (options.requestedEdition === "enterprise"
        ? (userPref?.orgId ?? principal.orgId ?? userOrgs[0]?.id ?? null)
        : userPref?.edition === "enterprise"
          ? (userPref.orgId ?? principal.orgId ?? userOrgs[0]?.id ?? null)
          : null);

    if (options.requestedOrg) {
      const org = yield* openBotStore.findOrganization(options.requestedOrg);
      if (org === null) {
        return yield* Effect.fail(errorResponse(404, "org_not_found", "Organization not found."));
      }
      const member = yield* openBotStore.findOrgMember(org.id, principal.userSub);
      if (member === null) {
        return yield* Effect.fail(
          errorResponse(403, "forbidden", "Caller is not a member of the requested organization."),
        );
      }
      return {
        edition: "enterprise" as const,
        org,
        role: member.role,
        userPref,
      };
    }

    if (candidateOrgId !== null) {
      const matched = userOrgs.find((entry) => entry.id === candidateOrgId) ?? null;
      if (matched !== null) {
        return {
          edition: "enterprise" as const,
          org: matched,
          role: matched.role,
          userPref,
        };
      }
    }

    if (options.requestedEdition === "enterprise") {
      return yield* Effect.fail(
        errorResponse(
          400,
          "organization_required",
          "Join or create an organization before enabling Enterprise edition.",
        ),
      );
    }

    return {
      edition: "personal" as const,
      org: null,
      role: null,
      userPref,
    };
  });

  const buildSnapshot = Effect.fn("DeviceFleetHttp.buildSnapshot")(function* (
    principal: OpenBotPrincipal,
    options: {
      readonly requestedOrg?: string | null;
      readonly requestedEdition?: DeviceEdition | null;
      readonly currentDeviceId?: string | null;
      readonly currentSessionId?: string | null;
    },
  ): Effect.fn.Return<DeviceManagementSnapshot, HttpServerResponse.HttpServerResponse> {
    const scope = yield* resolveScope(principal, options);
    const currentDeviceId = options.currentDeviceId ?? null;
    const currentSessionId = options.currentSessionId ?? null;

    if (scope.edition === "enterprise" && scope.org !== null) {
      const orgPref = yield* fleetStore.findPreference(orgPreferenceKey(scope.org.id));
      const allOrgDevices = yield* fleetStore.listOrgDevices(scope.org.id);
      const visibleDevices = isOrgAdminRole(scope.role)
        ? allOrgDevices
        : allOrgDevices.filter(
            (device) =>
              device.ownerUserId === principal.userSub ||
              device.assignedMemberIds.includes(principal.userSub) ||
              (device.assignedMemberIds.length === 0 && device.accessPolicy !== "denied"),
          );
      const orgSessions = yield* fleetStore.listActiveOrgSessions(scope.org.id);
      const visibleSessions = isOrgAdminRole(scope.role)
        ? orgSessions
        : orgSessions.filter((session) => session.userSub === principal.userSub);
      const orgMembers = yield* openBotStore.listOrgMembers(scope.org.id);
      const members: ReadonlyArray<DeviceManagementMember> = orgMembers.map((member) => ({
        userId: member.userSub,
        label: member.email ?? member.userSub,
        role: member.role,
      }));
      const limits: DeviceQuotaLimits = {
        ...DEFAULT_ENTERPRISE_QUOTA_LIMITS,
        ...parsePartialQuotaLimits(scope.org.quotas),
        ...orgPref?.quotaLimits,
      };
      const { relayNode, availableRelayNodes } = resolveRelayNodes(
        config,
        orgPref?.selectedRelayNodeId ?? scope.userPref?.selectedRelayNodeId ?? null,
      );
      return {
        edition: "enterprise",
        editionStatus: "active",
        validLabel: "Enterprise · Managed",
        relayNode,
        availableRelayNodes,
        quotas: computeQuotaSummary({
          devices: allOrgDevices,
          sessions: orgSessions,
          limits,
        }),
        devices: visibleDevices.map((row) => toManagedDeviceRecord(row, currentDeviceId)),
        loginSessions: visibleSessions.map((row) => toManagedLoginSession(row, currentSessionId)),
        orgId: scope.org.id,
        orgName: scope.org.name,
        members,
        source: "relay",
      };
    }

    const personalDevices = yield* fleetStore.listPersonalDevices(principal.userSub);
    const personalSessions = yield* fleetStore.listActiveUserSessions(principal.userSub);
    const limits: DeviceQuotaLimits = {
      ...DEFAULT_PERSONAL_QUOTA_LIMITS,
    };
    const { relayNode, availableRelayNodes } = resolveRelayNodes(
      config,
      scope.userPref?.selectedRelayNodeId ?? null,
    );
    return {
      edition: "personal",
      editionStatus: "active",
      validLabel: "Active · Personal",
      relayNode,
      availableRelayNodes,
      quotas: computeQuotaSummary({
        devices: personalDevices,
        sessions: personalSessions,
        limits,
      }),
      devices: personalDevices.map((row) => toManagedDeviceRecord(row, currentDeviceId)),
      loginSessions: personalSessions.map((row) => toManagedLoginSession(row, currentSessionId)),
      orgId: null,
      orgName: null,
      members: [],
      source: "relay",
    };
  });

  const snapshot = Effect.fn("DeviceFleetHttp.snapshot")(function* (
    principal: OpenBotPrincipal,
    request: HttpServerRequest.HttpServerRequest,
  ) {
    const search = requestSearchParams(request);
    const rawEdition = search.get("edition");
    const requestedEdition: DeviceEdition | null =
      rawEdition === "personal" || rawEdition === "enterprise" ? rawEdition : null;
    const result = yield* buildSnapshot(principal, {
      requestedOrg: requestedOrgId(request),
      requestedEdition,
      currentDeviceId: search.get("currentDeviceId"),
      currentSessionId: search.get("currentSessionId"),
    }).pipe(Effect.result);
    if (result._tag === "Failure") return result.failure;
    return jsonResponse(result.success);
  });

  const heartbeat = Effect.fn("DeviceFleetHttp.heartbeat")(function* (
    principal: OpenBotPrincipal,
    request: HttpServerRequest.HttpServerRequest,
  ) {
    const rawBody = yield* readJsonBody(request, 64 * 1024).pipe(Effect.option);
    if (rawBody._tag === "None") {
      return errorResponse(400, "invalid_request", "Expected JSON body.");
    }
    const parsed = yield* decodeHeartbeatBody(rawBody.value).pipe(Effect.option);
    if (parsed._tag === "None") {
      return errorResponse(400, "invalid_request", "Invalid device heartbeat payload.");
    }
    const input = parsed.value;
    const existing = yield* fleetStore.findDevice(input.deviceId);
    const targetOrgId = input.orgId !== undefined ? input.orgId : (existing?.orgId ?? null);

    if (targetOrgId !== null) {
      const member = yield* openBotStore.findOrgMember(targetOrgId, principal.userSub);
      if (member === null) {
        return errorResponse(
          403,
          "forbidden",
          "Caller is not a member of the target organization.",
        );
      }
    }

    if (existing !== null) {
      if (existing.orgId === null && existing.ownerUserId !== principal.userSub) {
        return errorResponse(403, "forbidden", "Cannot update another user's personal device.");
      }
      if (existing.orgId !== null && existing.ownerUserId !== principal.userSub) {
        const member = yield* openBotStore.findOrgMember(existing.orgId, principal.userSub);
        if (!isOrgAdminRole(member?.role ?? null)) {
          return errorResponse(
            403,
            "forbidden",
            "Insufficient permissions to heartbeat this device.",
          );
        }
      }
    } else {
      if (targetOrgId === null) {
        const existingPersonal = yield* fleetStore.listPersonalDevices(principal.userSub);
        const limit = DEFAULT_PERSONAL_QUOTA_LIMITS.computersLimit;
        if (limit !== null && existingPersonal.length >= limit) {
          return errorResponse(
            409,
            "quota_exceeded",
            `Personal computer limit (${limit}) has been reached.`,
          );
        }
      } else {
        const org = yield* openBotStore.findOrganization(targetOrgId);
        const orgPref = yield* fleetStore.findPreference(orgPreferenceKey(targetOrgId));
        const mergedLimits: DeviceQuotaLimits = {
          ...DEFAULT_ENTERPRISE_QUOTA_LIMITS,
          ...parsePartialQuotaLimits(org?.quotas ?? {}),
          ...orgPref?.quotaLimits,
        };
        const existingOrgDevices = yield* fleetStore.listOrgDevices(targetOrgId);
        if (
          mergedLimits.computersLimit !== null &&
          existingOrgDevices.length >= mergedLimits.computersLimit
        ) {
          return errorResponse(
            409,
            "quota_exceeded",
            `Organization computer limit (${mergedLimits.computersLimit}) has been reached.`,
          );
        }
      }
    }

    const now = yield* nowIso;
    const nextRow: DeviceFleetDeviceRow = {
      deviceId: input.deviceId,
      ownerUserId: existing?.ownerUserId ?? principal.userSub,
      ownerLabel: existing?.ownerLabel ?? principal.email ?? principal.userSub,
      orgId: targetOrgId,
      name: input.name?.trim() || existing?.name || input.deviceId,
      platform: input.platform ?? existing?.platform ?? "unknown",
      roleTag: input.roleTag ?? existing?.roleTag ?? "",
      assignedMemberIds: existing?.assignedMemberIds ?? [],
      accessPolicy: existing?.accessPolicy ?? "full_control",
      online: input.online ?? true,
      desktopReady: input.desktopReady ?? existing?.desktopReady ?? false,
      cliReady: input.cliReady ?? existing?.cliReady ?? false,
      connectionKind: input.connectionKind ?? existing?.connectionKind ?? "relay",
      botsCount:
        input.botsCount !== undefined ? Math.max(0, input.botsCount) : (existing?.botsCount ?? 0),
      remoteControlDevicesCount:
        input.remoteControlDevicesCount !== undefined
          ? Math.max(0, input.remoteControlDevicesCount)
          : (existing?.remoteControlDevicesCount ?? 0),
      imBridgesCount:
        input.imBridgesCount !== undefined
          ? Math.max(0, input.imBridgesCount)
          : (existing?.imBridgesCount ?? 0),
      lastSeenAt: now,
      createdAt: existing?.createdAt ?? now,
    };
    yield* fleetStore.upsertDevice(nextRow);

    let sessionRevoked = false;
    if (input.sessionId) {
      const existingSession = yield* fleetStore.findSession(input.sessionId);
      if (existingSession !== null && existingSession.revokedAt !== null) {
        sessionRevoked = true;
      } else {
        yield* fleetStore.upsertSession({
          sessionId: input.sessionId,
          userSub: principal.userSub,
          orgId: targetOrgId,
          deviceId: input.deviceId,
          deviceName: nextRow.name,
          clientSurface: input.clientSurface ?? existingSession?.clientSurface ?? "desktop",
          ipHint: input.ipHint !== undefined ? input.ipHint : (existingSession?.ipHint ?? null),
          lastActiveAt: now,
          revokedAt: null,
        });
      }
    }

    const snap = yield* buildSnapshot(principal, {
      requestedOrg: targetOrgId,
      requestedEdition: targetOrgId !== null ? "enterprise" : "personal",
      currentDeviceId: input.deviceId,
      currentSessionId: input.sessionId ?? null,
    }).pipe(Effect.result);
    if (snap._tag === "Failure") return snap.failure;

    return jsonResponse({
      device: toManagedDeviceRecord(nextRow, input.deviceId),
      sessionRevoked,
      snapshot: snap.success,
    });
  });

  const action = Effect.fn("DeviceFleetHttp.action")(function* (
    principal: OpenBotPrincipal,
    request: HttpServerRequest.HttpServerRequest,
  ) {
    const rawBody = yield* readJsonBody(request, 64 * 1024).pipe(Effect.option);
    if (rawBody._tag === "None") {
      return errorResponse(400, "invalid_request", "Expected JSON body.");
    }
    const parsed = yield* decodeActionBody(rawBody.value).pipe(Effect.option);
    if (parsed._tag === "None") {
      return errorResponse(400, "invalid_request", "Invalid device management action.");
    }

    const act = parsed.value;
    const now = yield* nowIso;
    const search = requestSearchParams(request);
    const currentDeviceId = search.get("currentDeviceId");
    const currentSessionId = search.get("currentSessionId");
    const reqOrg = requestedOrgId(request);

    switch (act._tag) {
      case "refresh": {
        const snap = yield* buildSnapshot(principal, {
          requestedOrg: reqOrg,
          currentDeviceId,
          currentSessionId,
        }).pipe(Effect.result);
        return snap._tag === "Failure" ? snap.failure : jsonResponse(snap.success);
      }

      case "setEdition": {
        const existingPref = yield* fleetStore.findPreference(userPreferenceKey(principal.userSub));
        if (act.edition === "personal") {
          yield* fleetStore.upsertPreference({
            scopeKey: userPreferenceKey(principal.userSub),
            edition: "personal",
            orgId: null,
            selectedRelayNodeId: existingPref?.selectedRelayNodeId ?? null,
            quotaLimits: existingPref?.quotaLimits ?? {},
            updatedAt: now,
          });
          const snap = yield* buildSnapshot(principal, {
            requestedEdition: "personal",
            currentDeviceId,
            currentSessionId,
          }).pipe(Effect.result);
          return snap._tag === "Failure" ? snap.failure : jsonResponse(snap.success);
        }

        const userOrgs = yield* openBotStore.listUserOrganizations(principal.userSub);
        const targetOrgId = act.orgId ?? reqOrg ?? existingPref?.orgId ?? userOrgs[0]?.id ?? null;
        if (targetOrgId === null) {
          return errorResponse(
            400,
            "organization_required",
            "Join or create an organization before switching to Enterprise edition.",
          );
        }
        const member = yield* openBotStore.findOrgMember(targetOrgId, principal.userSub);
        if (member === null) {
          return errorResponse(
            403,
            "forbidden",
            "Caller is not a member of the requested organization.",
          );
        }
        yield* fleetStore.upsertPreference({
          scopeKey: userPreferenceKey(principal.userSub),
          edition: "enterprise",
          orgId: targetOrgId,
          selectedRelayNodeId: existingPref?.selectedRelayNodeId ?? null,
          quotaLimits: existingPref?.quotaLimits ?? {},
          updatedAt: now,
        });
        const snap = yield* buildSnapshot(principal, {
          requestedOrg: targetOrgId,
          requestedEdition: "enterprise",
          currentDeviceId,
          currentSessionId,
        }).pipe(Effect.result);
        return snap._tag === "Failure" ? snap.failure : jsonResponse(snap.success);
      }

      case "selectRelayNode": {
        const nodes = defaultRelayNodes(config);
        if (!nodes.some((node) => node.id === act.relayNodeId)) {
          return errorResponse(404, "relay_node_not_found", "Relay node not found.");
        }
        const scopeResult = yield* resolveScope(principal, { requestedOrg: reqOrg }).pipe(
          Effect.result,
        );
        if (scopeResult._tag === "Failure") return scopeResult.failure;
        const scope = scopeResult.success;

        if (scope.edition === "enterprise" && scope.org !== null) {
          if (!isOrgAdminRole(scope.role)) {
            return errorResponse(
              403,
              "forbidden",
              "Only organization owners or admins can change the organization relay node.",
            );
          }
          const existingOrgPref = yield* fleetStore.findPreference(orgPreferenceKey(scope.org.id));
          yield* fleetStore.upsertPreference({
            scopeKey: orgPreferenceKey(scope.org.id),
            edition: "enterprise",
            orgId: scope.org.id,
            selectedRelayNodeId: act.relayNodeId,
            quotaLimits: existingOrgPref?.quotaLimits ?? {},
            updatedAt: now,
          });
        } else {
          yield* fleetStore.upsertPreference({
            scopeKey: userPreferenceKey(principal.userSub),
            edition: "personal",
            orgId: null,
            selectedRelayNodeId: act.relayNodeId,
            quotaLimits: scope.userPref?.quotaLimits ?? {},
            updatedAt: now,
          });
        }

        const snap = yield* buildSnapshot(principal, {
          requestedOrg: scope.org?.id ?? null,
          requestedEdition: scope.edition,
          currentDeviceId,
          currentSessionId,
        }).pipe(Effect.result);
        return snap._tag === "Failure" ? snap.failure : jsonResponse(snap.success);
      }

      case "renameDevice": {
        const device = yield* fleetStore.findDevice(act.deviceId);
        if (device === null) {
          return errorResponse(404, "device_not_found", "Device not found.");
        }
        if (device.orgId === null) {
          if (device.ownerUserId !== principal.userSub) {
            return errorResponse(403, "forbidden", "Cannot rename another user's device.");
          }
        } else {
          const member = yield* openBotStore.findOrgMember(device.orgId, principal.userSub);
          if (!isOrgAdminRole(member?.role ?? null) && device.ownerUserId !== principal.userSub) {
            return errorResponse(
              403,
              "forbidden",
              "Only organization admins or the device owner can rename this device.",
            );
          }
        }
        const nextName = act.name.trim();
        if (nextName.length === 0) {
          return errorResponse(400, "invalid_name", "Device name cannot be empty.");
        }
        yield* fleetStore.upsertDevice({
          ...device,
          name: nextName,
          roleTag: act.roleTag !== undefined ? act.roleTag.trim() : device.roleTag,
        });
        const snap = yield* buildSnapshot(principal, {
          requestedOrg: device.orgId ?? reqOrg,
          requestedEdition: device.orgId !== null ? "enterprise" : "personal",
          currentDeviceId,
          currentSessionId,
        }).pipe(Effect.result);
        return snap._tag === "Failure" ? snap.failure : jsonResponse(snap.success);
      }

      case "removeDevice": {
        const device = yield* fleetStore.findDevice(act.deviceId);
        if (device === null) {
          return errorResponse(404, "device_not_found", "Device not found.");
        }
        if (device.orgId === null) {
          if (device.ownerUserId !== principal.userSub) {
            return errorResponse(403, "forbidden", "Cannot remove another user's device.");
          }
        } else {
          const member = yield* openBotStore.findOrgMember(device.orgId, principal.userSub);
          if (!isOrgAdminRole(member?.role ?? null)) {
            return errorResponse(
              403,
              "forbidden",
              "Only organization owners or admins can remove enterprise devices.",
            );
          }
        }
        yield* fleetStore.deleteDevice(device.deviceId);
        const snap = yield* buildSnapshot(principal, {
          requestedOrg: device.orgId ?? reqOrg,
          requestedEdition: device.orgId !== null ? "enterprise" : "personal",
          currentDeviceId,
          currentSessionId,
        }).pipe(Effect.result);
        return snap._tag === "Failure" ? snap.failure : jsonResponse(snap.success);
      }

      case "assignDeviceMembers": {
        const device = yield* fleetStore.findDevice(act.deviceId);
        if (device === null) {
          return errorResponse(404, "device_not_found", "Device not found.");
        }
        if (device.orgId === null) {
          return errorResponse(
            400,
            "enterprise_required",
            "Member assignment and access policies require an enterprise organization device.",
          );
        }
        const caller = yield* openBotStore.findOrgMember(device.orgId, principal.userSub);
        if (!isOrgAdminRole(caller?.role ?? null)) {
          return errorResponse(
            403,
            "forbidden",
            "Only organization owners or admins can assign device members and access policies.",
          );
        }
        if (act.memberIds.length > DEVICE_MANAGEMENT_LIMITS.maxAssignedMembers) {
          return errorResponse(400, "too_many_members", "Assigned member list exceeds limit.");
        }
        const orgMembers = yield* openBotStore.listOrgMembers(device.orgId);
        const orgMemberSet = new Set(orgMembers.map((member) => member.userSub));
        const dedupedMembers = [...new Set(act.memberIds.map((id) => id.trim()))].filter(
          (id) => id.length > 0,
        );
        const unknownMember = dedupedMembers.find((id) => !orgMemberSet.has(id));
        if (unknownMember !== undefined) {
          return errorResponse(
            400,
            "invalid_member",
            `User ${unknownMember} is not a member of this organization.`,
          );
        }
        yield* fleetStore.upsertDevice({
          ...device,
          assignedMemberIds: dedupedMembers,
          accessPolicy: act.accessPolicy,
        });
        const snap = yield* buildSnapshot(principal, {
          requestedOrg: device.orgId,
          requestedEdition: "enterprise",
          currentDeviceId,
          currentSessionId,
        }).pipe(Effect.result);
        return snap._tag === "Failure" ? snap.failure : jsonResponse(snap.success);
      }

      case "setEnterpriseQuotas": {
        const scopeResult = yield* resolveScope(principal, {
          requestedOrg: reqOrg,
          requestedEdition: "enterprise",
        }).pipe(Effect.result);
        if (scopeResult._tag === "Failure") return scopeResult.failure;
        const scope = scopeResult.success;
        if (scope.org === null) {
          return errorResponse(
            400,
            "enterprise_required",
            "Active enterprise organization is required to update quotas.",
          );
        }
        if (!isOrgAdminRole(scope.role)) {
          return errorResponse(
            403,
            "forbidden",
            "Only organization owners or admins can update enterprise quotas.",
          );
        }

        const checks = [
          validateQuotaPatchValue(act.computersLimit, "computersLimit"),
          validateQuotaPatchValue(act.loginDevicesLimit, "loginDevicesLimit"),
          validateQuotaPatchValue(act.botsLimit, "botsLimit"),
          validateQuotaPatchValue(act.remoteControlDevicesLimit, "remoteControlDevicesLimit"),
          validateQuotaPatchValue(act.imBridgesLimit, "imBridgesLimit"),
        ];
        const invalid = checks.find((err) => err !== null);
        if (invalid) return invalid;

        const existingOrgPref = yield* fleetStore.findPreference(orgPreferenceKey(scope.org.id));
        const nextLimits: Partial<DeviceQuotaLimits> = {
          ...parsePartialQuotaLimits(scope.org.quotas),
          ...existingOrgPref?.quotaLimits,
          ...(act.computersLimit !== undefined ? { computersLimit: act.computersLimit } : {}),
          ...(act.loginDevicesLimit !== undefined
            ? { loginDevicesLimit: act.loginDevicesLimit }
            : {}),
          ...(act.botsLimit !== undefined ? { botsLimit: act.botsLimit } : {}),
          ...(act.remoteControlDevicesLimit !== undefined
            ? { remoteControlDevicesLimit: act.remoteControlDevicesLimit }
            : {}),
          ...(act.imBridgesLimit !== undefined ? { imBridgesLimit: act.imBridgesLimit } : {}),
        };

        yield* fleetStore.upsertPreference({
          scopeKey: orgPreferenceKey(scope.org.id),
          edition: "enterprise",
          orgId: scope.org.id,
          selectedRelayNodeId: existingOrgPref?.selectedRelayNodeId ?? null,
          quotaLimits: nextLimits,
          updatedAt: now,
        });
        yield* openBotStore.updateOrganization(scope.org.id, {
          name: scope.org.name,
          edition: scope.org.edition,
          seatLimit: scope.org.seatLimit,
          quotas: { ...scope.org.quotas, ...nextLimits },
          settings: scope.org.settings,
          updatedAt: now,
        });

        const snap = yield* buildSnapshot(principal, {
          requestedOrg: scope.org.id,
          requestedEdition: "enterprise",
          currentDeviceId,
          currentSessionId,
        }).pipe(Effect.result);
        return snap._tag === "Failure" ? snap.failure : jsonResponse(snap.success);
      }

      case "revokeLoginSession": {
        const session = yield* fleetStore.findSession(act.sessionId);
        if (session === null || session.revokedAt !== null) {
          return errorResponse(404, "session_not_found", "Login session not found.");
        }
        if (session.userSub !== principal.userSub) {
          if (session.orgId === null) {
            return errorResponse(403, "forbidden", "Cannot revoke another user's session.");
          }
          const caller = yield* openBotStore.findOrgMember(session.orgId, principal.userSub);
          if (!isOrgAdminRole(caller?.role ?? null)) {
            return errorResponse(
              403,
              "forbidden",
              "Only organization owners or admins can revoke another member's session.",
            );
          }
        }
        yield* fleetStore.revokeSession(session.sessionId, now);
        const snap = yield* buildSnapshot(principal, {
          requestedOrg: session.orgId ?? reqOrg,
          requestedEdition: session.orgId !== null ? "enterprise" : null,
          currentDeviceId,
          currentSessionId,
        }).pipe(Effect.result);
        return snap._tag === "Failure" ? snap.failure : jsonResponse(snap.success);
      }
    }
  });

  return DeviceFleetHttp.of({
    snapshot,
    heartbeat,
    action,
  });
});

export const layerHttp = (config: DeviceFleetRelayConfig) =>
  Layer.effect(DeviceFleetHttp, makeHttp(config));

export const layerRoutes = HttpRouter.use((router) =>
  Effect.gen(function* () {
    const auth = yield* OpenBotAuth;
    const fleet = yield* DeviceFleetHttp;

    yield* router.add(
      "GET",
      "/v1/device-fleet/snapshot",
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        return yield* auth.requireAuth(request).pipe(
          Effect.flatMap((principal) => fleet.snapshot(principal, request)),
          Effect.catch(Effect.succeed),
        );
      }),
    );
    yield* router.add(
      "POST",
      "/v1/device-fleet/heartbeat",
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        return yield* auth.requireAuth(request).pipe(
          Effect.flatMap((principal) => fleet.heartbeat(principal, request)),
          Effect.catch(Effect.succeed),
        );
      }),
    );
    yield* router.add(
      "POST",
      "/v1/device-fleet/action",
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        return yield* auth.requireAuth(request).pipe(
          Effect.flatMap((principal) => fleet.action(principal, request)),
          Effect.catch(Effect.succeed),
        );
      }),
    );
  }),
);

export const layerRoutesWithServices = (config: DeviceFleetRelayConfig) =>
  layerRoutes.pipe(Layer.provide(layerHttp(config)));
