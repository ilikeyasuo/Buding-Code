import * as Schema from "effect/Schema";

export const OpenBotClientComputerPlatform = Schema.Literals(["darwin", "win32", "linux"]);
export type OpenBotClientComputerPlatform = typeof OpenBotClientComputerPlatform.Type;

export const OpenBotClientComputerAccess = Schema.Literals(["ask", "full"]);
export type OpenBotClientComputerAccess = typeof OpenBotClientComputerAccess.Type;

export const OpenBotClientComputerFailureCode = Schema.Literals([
  "denied",
  "not-shared",
  "not-found",
  "timeout",
  "failed",
]);
export type OpenBotClientComputerFailureCode = typeof OpenBotClientComputerFailureCode.Type;

export const OpenBotClientComputerDeviceStatus = Schema.Literals(["connected", "reconnecting"]);
export type OpenBotClientComputerDeviceStatus = typeof OpenBotClientComputerDeviceStatus.Type;

export const OpenBotClientComputerDevice = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  platform: OpenBotClientComputerPlatform,
  home: Schema.String,
  shell: Schema.String,
  access: OpenBotClientComputerAccess,
  computerUse: Schema.Boolean,
  memberId: Schema.String,
  sessionId: Schema.String,
  status: OpenBotClientComputerDeviceStatus,
  connectedAt: Schema.String,
  lastSeenAt: Schema.String,
});
export type OpenBotClientComputerDevice = typeof OpenBotClientComputerDevice.Type;

export const OpenBotClientComputerSession = Schema.Struct({
  tapId: Schema.String,
  serverId: Schema.String,
  serverName: Schema.String,
  agentId: Schema.String,
  agentName: Schema.String,
  agentColor: Schema.NullOr(Schema.String),
  computerId: Schema.NullOr(Schema.String),
  active: Schema.Boolean,
  stopped: Schema.Boolean,
  startedAt: Schema.String,
});
export type OpenBotClientComputerSession = typeof OpenBotClientComputerSession.Type;

export const OpenBotClientComputerCommand = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("run"),
    command: Schema.String,
    cwd: Schema.NullOr(Schema.String),
    timeoutMs: Schema.Int,
  }),
  Schema.Struct({
    kind: Schema.Literal("read_file"),
    path: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literal("write_file"),
    path: Schema.String,
    text: Schema.String,
    append: Schema.Boolean,
  }),
  Schema.Struct({
    kind: Schema.Literal("list_directory"),
    path: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literal("open"),
    target: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literal("screenshot"),
  }),
  Schema.Struct({
    kind: Schema.Literal("rename"),
    name: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literal("computer_use"),
    tool: Schema.String,
    arguments: Schema.Record(Schema.String, Schema.Unknown),
  }),
  Schema.Struct({
    kind: Schema.Literal("computer_tools"),
    tool: Schema.NullOr(Schema.String),
  }),
]);
export type OpenBotClientComputerCommand = typeof OpenBotClientComputerCommand.Type;

export const OpenBotClientComputerCommandResult = Schema.Struct({
  text: Schema.String,
  image: Schema.NullOr(Schema.String),
});
export type OpenBotClientComputerCommandResult = typeof OpenBotClientComputerCommandResult.Type;

export const OpenBotClientComputerSnapshot = Schema.Struct({
  devices: Schema.Array(OpenBotClientComputerDevice),
  sessions: Schema.Array(OpenBotClientComputerSession),
  remoteComputerUseAvailable: Schema.Boolean,
  remoteComputerUseActive: Schema.Boolean,
});
export type OpenBotClientComputerSnapshot = typeof OpenBotClientComputerSnapshot.Type;

export const OpenBotClientComputerAction = Schema.Union([
  Schema.TaggedStruct("list", {
    memberId: Schema.optionalKey(Schema.String),
  }),
  Schema.TaggedStruct("disconnectDevice", {
    sessionId: Schema.optionalKey(Schema.String),
    computerId: Schema.optionalKey(Schema.String),
    memberId: Schema.optionalKey(Schema.String),
  }),
  Schema.TaggedStruct("stopSession", {
    tapId: Schema.optionalKey(Schema.String),
    serverId: Schema.optionalKey(Schema.String),
    agentId: Schema.optionalKey(Schema.String),
  }),
  Schema.TaggedStruct("requestAction", {
    memberId: Schema.optionalKey(Schema.String),
    computerId: Schema.String,
    agentId: Schema.String,
    agentName: Schema.String,
    command: OpenBotClientComputerCommand,
  }),
]);
export type OpenBotClientComputerAction = typeof OpenBotClientComputerAction.Type;

export const OpenBotClientComputerResult = Schema.Union([
  Schema.TaggedStruct("snapshot", {
    snapshot: OpenBotClientComputerSnapshot,
  }),
  Schema.TaggedStruct("actionResult", {
    result: OpenBotClientComputerCommandResult,
    snapshot: OpenBotClientComputerSnapshot,
  }),
  Schema.TaggedStruct("stopped", {
    stopped: Schema.Boolean,
    snapshot: OpenBotClientComputerSnapshot,
  }),
]);
export type OpenBotClientComputerResult = typeof OpenBotClientComputerResult.Type;
