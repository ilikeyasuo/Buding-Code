import * as Schema from "effect/Schema";

export const OPENBOT_MCP_ACCESS_GRANT_AGENT_LIMIT = 100;

export const OPENBOT_MCP_ACCESS_ACTIONS = [
  "tasks",
  "control",
  "files",
  "publish",
  "delegate",
  "routines",
  "workflows",
  "chats",
  "memory",
  "channels",
  "agents",
  "library",
  "tables",
  "dashboard",
  "crm",
  "admin",
] as const;

export const OpenBotMcpAccessPermissionAction = Schema.Literals(OPENBOT_MCP_ACCESS_ACTIONS);
export type OpenBotMcpAccessPermissionAction = typeof OpenBotMcpAccessPermissionAction.Type;

export const OpenBotMcpAccessKey = Schema.Struct({
  name: Schema.String,
  agentIds: Schema.Array(Schema.String),
  actions: Schema.Array(OpenBotMcpAccessPermissionAction),
  resourceIds: Schema.Array(Schema.String),
  runsPerHour: Schema.Int,
  maxConcurrent: Schema.optionalKey(Schema.Int),
  budgetUsd: Schema.optionalKey(Schema.Number),
  expiresAt: Schema.NullOr(Schema.String),
  used: Schema.Int,
  active: Schema.optionalKey(Schema.Int),
  costUsd: Schema.optionalKey(Schema.Number),
  remote: Schema.optionalKey(Schema.Boolean),
  oauth: Schema.optionalKey(Schema.Boolean),
  url: Schema.optionalKey(Schema.String),
  config: Schema.optionalKey(Schema.String),
  keyPreview: Schema.String,
});
export type OpenBotMcpAccessKey = typeof OpenBotMcpAccessKey.Type;

export const OpenBotMcpAccessAgent = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
});
export type OpenBotMcpAccessAgent = typeof OpenBotMcpAccessAgent.Type;

export const OpenBotMcpAccessResource = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  action: Schema.String,
});
export type OpenBotMcpAccessResource = typeof OpenBotMcpAccessResource.Type;

export const OpenBotMcpAccessActivity = Schema.Struct({
  at: Schema.String,
  name: Schema.String,
  action: Schema.String,
  outcome: Schema.String,
});
export type OpenBotMcpAccessActivity = typeof OpenBotMcpAccessActivity.Type;

export const OpenBotMcpServerLink = Schema.Struct({
  hostId: Schema.String,
  name: Schema.String,
  enabled: Schema.Boolean,
  connectedAt: Schema.optionalKey(Schema.NullOr(Schema.String)),
});
export type OpenBotMcpServerLink = typeof OpenBotMcpServerLink.Type;

export const OpenBotMcpAccessUsageStats = Schema.Struct({
  totalGrants: Schema.Int,
  activeRuns: Schema.Int,
  runsLastHour: Schema.Int,
  totalCostUsd: Schema.Number,
  linkedServers: Schema.Int,
});
export type OpenBotMcpAccessUsageStats = typeof OpenBotMcpAccessUsageStats.Type;

export const OpenBotMcpAccessConnection = Schema.Struct({
  url: Schema.String,
  apiKey: Schema.String,
});
export type OpenBotMcpAccessConnection = typeof OpenBotMcpAccessConnection.Type;

export const OPENBOT_MCP_SERVER_ACCESS_LEVELS = ["none", "use", "manage"] as const;
export const OpenBotMcpServerAccessLevel = Schema.Literals(OPENBOT_MCP_SERVER_ACCESS_LEVELS);
export type OpenBotMcpServerAccessLevel = typeof OpenBotMcpServerAccessLevel.Type;

export const OPENBOT_MCP_SERVER_ACCESS_SERVER_LIMIT = 1_000;
export const OPENBOT_MCP_SERVER_ACCESS_AGENT_LIMIT = 1_000;
export const OPENBOT_MCP_SERVER_ACCESS_ROLE_LIMIT = 100;

const McpServerAccessIdentifier = Schema.NonEmptyString.check(Schema.isMaxLength(256));

export const OpenBotMcpServerAccess = Schema.Struct({
  agents: Schema.NullOr(
    Schema.Array(McpServerAccessIdentifier).check(
      Schema.isMaxLength(OPENBOT_MCP_SERVER_ACCESS_AGENT_LIMIT),
    ),
  ),
  everyone: OpenBotMcpServerAccessLevel,
  roles: Schema.Record(McpServerAccessIdentifier, OpenBotMcpServerAccessLevel).check(
    Schema.makeFilter((roles) =>
      Object.keys(roles).length <= OPENBOT_MCP_SERVER_ACCESS_ROLE_LIMIT
        ? true
        : `At most ${OPENBOT_MCP_SERVER_ACCESS_ROLE_LIMIT} role overrides are allowed.`,
    ),
  ),
});
export type OpenBotMcpServerAccess = typeof OpenBotMcpServerAccess.Type;

export const DEFAULT_OPENBOT_MCP_SERVER_ACCESS: OpenBotMcpServerAccess = {
  agents: null,
  everyone: "use",
  roles: {},
};

export const OpenBotMcpServerAccessSnapshot = Schema.Struct({
  revision: Schema.Int,
  mine: Schema.Record(McpServerAccessIdentifier, OpenBotMcpServerAccessLevel).check(
    Schema.makeFilter((mine) =>
      Object.keys(mine).length <= OPENBOT_MCP_SERVER_ACCESS_SERVER_LIMIT
        ? true
        : `At most ${OPENBOT_MCP_SERVER_ACCESS_SERVER_LIMIT} MCP server entries are allowed.`,
    ),
  ),
  servers: Schema.optionalKey(
    Schema.Record(McpServerAccessIdentifier, OpenBotMcpServerAccess).check(
      Schema.makeFilter((servers) =>
        Object.keys(servers).length <= OPENBOT_MCP_SERVER_ACCESS_SERVER_LIMIT
          ? true
          : `At most ${OPENBOT_MCP_SERVER_ACCESS_SERVER_LIMIT} MCP server rules are allowed.`,
      ),
    ),
  ),
});
export type OpenBotMcpServerAccessSnapshot = typeof OpenBotMcpServerAccessSnapshot.Type;

export function openbotMcpServerAccessRank(level: OpenBotMcpServerAccessLevel): number {
  return OPENBOT_MCP_SERVER_ACCESS_LEVELS.indexOf(level);
}

export const OpenBotMcpAccessState = Schema.Struct({
  enabled: Schema.Boolean,
  running: Schema.Boolean,
  endpointUrl: Schema.NullOr(Schema.String),
  publicEndpointUrl: Schema.optionalKey(Schema.NullOr(Schema.String)),
  port: Schema.NullOr(Schema.Int),
  publicOrigin: Schema.NullOr(Schema.String),
  hostId: Schema.NullOr(Schema.String),
  grants: Schema.Array(OpenBotMcpAccessKey),
  agents: Schema.Array(OpenBotMcpAccessAgent),
  resources: Schema.Array(OpenBotMcpAccessResource),
  actions: Schema.Array(OpenBotMcpAccessPermissionAction),
  activity: Schema.Array(OpenBotMcpAccessActivity),
  links: Schema.Array(OpenBotMcpServerLink),
  usage: OpenBotMcpAccessUsageStats,
  serverAccess: Schema.optionalKey(OpenBotMcpServerAccessSnapshot),
});
export type OpenBotMcpAccessState = typeof OpenBotMcpAccessState.Type;

export const OpenBotMcpAccessAction = Schema.Union([
  Schema.TaggedStruct("list", {}),
  Schema.TaggedStruct("setEnabled", {
    enabled: Schema.Boolean,
    publicOrigin: Schema.optionalKey(Schema.NullOr(Schema.String)),
  }),
  Schema.TaggedStruct("createKey", {
    name: Schema.String,
    agentIds: Schema.Array(Schema.String),
    actions: Schema.Array(OpenBotMcpAccessPermissionAction),
    resourceIds: Schema.optionalKey(Schema.Array(Schema.String)),
    runsPerHour: Schema.optionalKey(Schema.Int),
    maxConcurrent: Schema.optionalKey(Schema.Int),
    budgetUsd: Schema.optionalKey(Schema.Number),
    redirectUri: Schema.optionalKey(Schema.String),
    remoteKey: Schema.optionalKey(Schema.Boolean),
  }),
  Schema.TaggedStruct("updateKey", {
    name: Schema.String,
    agentIds: Schema.optionalKey(Schema.Array(Schema.String)),
    actions: Schema.optionalKey(Schema.Array(OpenBotMcpAccessPermissionAction)),
    resourceIds: Schema.optionalKey(Schema.Array(Schema.String)),
    runsPerHour: Schema.optionalKey(Schema.Int),
    maxConcurrent: Schema.optionalKey(Schema.NullOr(Schema.Int)),
    budgetUsd: Schema.optionalKey(Schema.NullOr(Schema.Number)),
  }),
  Schema.TaggedStruct("revokeKey", {
    name: Schema.String,
  }),
  Schema.TaggedStruct("createInvite", {
    name: Schema.String,
  }),
  Schema.TaggedStruct("redeemInvite", {
    invite: Schema.String,
    name: Schema.optionalKey(Schema.String),
  }),
  Schema.TaggedStruct("toggleServerLink", {
    peerHostId: Schema.String,
    peerName: Schema.optionalKey(Schema.String),
    enabled: Schema.Boolean,
  }),
  Schema.TaggedStruct("removeServerLink", {
    peerHostId: Schema.String,
  }),
  Schema.TaggedStruct("getServerAccess", {}),
  Schema.TaggedStruct("setServerAccess", {
    mcpServerId: Schema.NonEmptyString.check(Schema.isMaxLength(256)),
    revision: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    access: OpenBotMcpServerAccess,
  }),
  Schema.TaggedStruct("removeServerAccess", {
    mcpServerId: Schema.NonEmptyString.check(Schema.isMaxLength(256)),
  }),
]);
export type OpenBotMcpAccessAction = typeof OpenBotMcpAccessAction.Type;

export const OpenBotMcpAccessResult = Schema.Union([
  Schema.TaggedStruct("state", {
    state: OpenBotMcpAccessState,
  }),
  Schema.TaggedStruct("serverAccess", {
    serverAccess: OpenBotMcpServerAccessSnapshot,
    state: OpenBotMcpAccessState,
  }),
  Schema.TaggedStruct("keyCreated", {
    state: OpenBotMcpAccessState,
    connection: Schema.NullOr(OpenBotMcpAccessConnection),
    config: Schema.NullOr(Schema.String),
  }),
  Schema.TaggedStruct("inviteCreated", {
    state: OpenBotMcpAccessState,
    invite: Schema.String,
  }),
  Schema.TaggedStruct("inviteRedeemed", {
    state: OpenBotMcpAccessState,
    serverName: Schema.String,
    serverUrl: Schema.String,
  }),
]);
export type OpenBotMcpAccessResult = typeof OpenBotMcpAccessResult.Type;
