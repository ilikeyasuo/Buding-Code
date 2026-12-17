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

export const OpenBotMcpAccessState = Schema.Struct({
  enabled: Schema.Boolean,
  running: Schema.Boolean,
  endpointUrl: Schema.NullOr(Schema.String),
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
]);
export type OpenBotMcpAccessAction = typeof OpenBotMcpAccessAction.Type;

export const OpenBotMcpAccessResult = Schema.Union([
  Schema.TaggedStruct("state", {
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
