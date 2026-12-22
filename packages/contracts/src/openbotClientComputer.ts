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

export const OpenBotClientComputerDisplay = Schema.Struct({
  id: Schema.String,
  width: Schema.Int,
  height: Schema.Int,
  scaleFactor: Schema.optionalKey(Schema.Number),
  primary: Schema.optionalKey(Schema.Boolean),
});
export type OpenBotClientComputerDisplay = typeof OpenBotClientComputerDisplay.Type;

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
  displays: Schema.optionalKey(Schema.Array(OpenBotClientComputerDisplay)),
  capabilities: Schema.optionalKey(Schema.Array(Schema.String)),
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

export const OpenBotClientComputerPendingCommand = Schema.Struct({
  requestId: Schema.String,
  clientId: Schema.String,
  memberId: Schema.String,
  agentId: Schema.String,
  agentName: Schema.String,
  agentColor: Schema.NullOr(Schema.String),
  command: OpenBotClientComputerCommand,
  createdAt: Schema.String,
});
export type OpenBotClientComputerPendingCommand = typeof OpenBotClientComputerPendingCommand.Type;

export const OpenBotClientComputerSnapshot = Schema.Struct({
  devices: Schema.Array(OpenBotClientComputerDevice),
  sessions: Schema.Array(OpenBotClientComputerSession),
  remoteComputerUseAvailable: Schema.Boolean,
  remoteComputerUseActive: Schema.Boolean,
});
export type OpenBotClientComputerSnapshot = typeof OpenBotClientComputerSnapshot.Type;

export const CLIENT_COMPUTER_PRESENCE_TTL_MS = 75_000;
export const CLIENT_COMPUTER_APPROVAL_MS = 120_000;
export const CLIENT_COMPUTER_ANSWER_MARGIN_MS = 15_000;

export const CLIENT_COMPUTER_LIMITS = {
  computerId: 128,
  name: 80,
  path: 4_096,
  shell: 200,
  agentName: 200,
  commandId: 128,
  command: 20_000,
  runMinMs: 1_000,
  runDefaultMs: 120_000,
  runMaxMs: 600_000,
  writeText: 500_000,
  target: 8_192,
  resultText: 200_000,
  image: 700_000,
  error: 2_000,
  toolName: 64,
  toolArguments: 200_000,
} as const;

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
  Schema.TaggedStruct("reapproveSession", {
    serverId: Schema.String,
    agentId: Schema.String,
  }),
  Schema.TaggedStruct("setApprovalScope", {
    envId: Schema.String,
    agentId: Schema.String,
    always: Schema.Boolean,
  }),
  Schema.TaggedStruct("cancelCommand", {
    requestId: Schema.String,
    clientId: Schema.optionalKey(Schema.String),
    memberId: Schema.optionalKey(Schema.String),
  }),
  Schema.TaggedStruct("requestAction", {
    memberId: Schema.optionalKey(Schema.String),
    computerId: Schema.String,
    agentId: Schema.String,
    agentName: Schema.String,
    command: OpenBotClientComputerCommand,
    envId: Schema.optionalKey(Schema.String),
    requesters: Schema.optionalKey(Schema.Array(Schema.String)),
  }),
  Schema.TaggedStruct("registerPresence", {
    clientId: Schema.String,
    deviceName: Schema.String,
    platform: OpenBotClientComputerPlatform,
    displays: Schema.optionalKey(Schema.Array(OpenBotClientComputerDisplay)),
    computerUseEnabled: Schema.optionalKey(Schema.Boolean),
    capabilities: Schema.optionalKey(Schema.Array(Schema.String)),
    memberId: Schema.optionalKey(Schema.String),
    home: Schema.optionalKey(Schema.String),
    shell: Schema.optionalKey(Schema.String),
    access: Schema.optionalKey(OpenBotClientComputerAccess),
  }),
  Schema.TaggedStruct("unregisterPresence", {
    clientId: Schema.String,
    memberId: Schema.optionalKey(Schema.String),
  }),
  Schema.TaggedStruct("submitCommandResult", {
    requestId: Schema.String,
    clientId: Schema.optionalKey(Schema.String),
    memberId: Schema.optionalKey(Schema.String),
    result: Schema.optionalKey(Schema.NullOr(OpenBotClientComputerCommandResult)),
    error: Schema.optionalKey(Schema.NullOr(Schema.String)),
    errorCode: Schema.optionalKey(OpenBotClientComputerFailureCode),
    timedOut: Schema.optionalKey(Schema.Boolean),
  }),
  Schema.TaggedStruct("pollPendingCommands", {
    clientId: Schema.String,
    memberId: Schema.optionalKey(Schema.String),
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
  Schema.TaggedStruct("pendingCommands", {
    commands: Schema.Array(OpenBotClientComputerPendingCommand),
    cancelledRequestIds: Schema.optionalKey(Schema.Array(Schema.String)),
    snapshot: OpenBotClientComputerSnapshot,
  }),
  Schema.TaggedStruct("commandResultAccepted", {
    accepted: Schema.Boolean,
    snapshot: OpenBotClientComputerSnapshot,
  }),
]);
export type OpenBotClientComputerResult = typeof OpenBotClientComputerResult.Type;

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function invalidClientComputerValue(): never {
  throw new Error("Invalid client computer value.");
}

function boundedText(value: unknown, maximum: number, minimum = 0): string {
  return typeof value === "string" && value.length >= minimum && value.length <= maximum
    ? value
    : invalidClientComputerValue();
}

export function clientComputerName(value: unknown): string {
  if (typeof value !== "string") return invalidClientComputerValue();
  const name = value
    .replace(/\p{Cf}/gu, "")
    .replace(/[\s\p{Cc}]+/gu, " ")
    .trim();
  return name.length >= 1 && name.length <= CLIENT_COMPUTER_LIMITS.name
    ? name
    : invalidClientComputerValue();
}

function visibleText(value: unknown, maximum: number): string {
  const result = boundedText(value, maximum, 1);
  return /[\0\p{Cf}]/u.test(result) ? invalidClientComputerValue() : result;
}

function writtenText(value: unknown): string {
  const result = boundedText(value, CLIENT_COMPUTER_LIMITS.writeText);
  return result.includes("\0") ? invalidClientComputerValue() : result;
}

function wholeInRange(value: unknown, minimum: number, maximum: number): number {
  return typeof value === "number" &&
    Number.isInteger(value) &&
    value >= minimum &&
    value <= maximum
    ? value
    : invalidClientComputerValue();
}

function openTarget(value: unknown): string {
  const target = visibleText(value, CLIENT_COMPUTER_LIMITS.target);
  if (!URL.canParse(target)) return target;
  const protocol = new URL(target).protocol;
  if (protocol === "http:" || protocol === "https:" || protocol === "mailto:") return target;
  return /^[A-Za-z]:[\\/]/u.test(target) ? target : invalidClientComputerValue();
}

const TOOL_NAME_REGEX = new RegExp(
  `^[a-z][a-z0-9_]{0,${CLIENT_COMPUTER_LIMITS.toolName - 1}}$`,
  "u",
);

function validToolName(value: unknown): string {
  return typeof value === "string" && TOOL_NAME_REGEX.test(value)
    ? value
    : invalidClientComputerValue();
}

function validToolArguments(value: unknown): Record<string, unknown> {
  if (!isPlainObject(value)) return invalidClientComputerValue();
  return JSON.stringify(value).length <= CLIENT_COMPUTER_LIMITS.toolArguments
    ? value
    : invalidClientComputerValue();
}

export function clientComputerAgentColor(value: unknown): string | null {
  return typeof value === "string" && /^#[0-9a-f]{6}$/iu.test(value) ? value.toLowerCase() : null;
}

export function clientComputerWaitMs(command: OpenBotClientComputerCommand): number {
  return (
    CLIENT_COMPUTER_APPROVAL_MS +
    CLIENT_COMPUTER_ANSWER_MARGIN_MS +
    (command.kind === "run" ? command.timeoutMs : command.kind === "computer_use" ? 90_000 : 60_000)
  );
}

export function clientComputerNeedsComputerUse(command: OpenBotClientComputerCommand): boolean {
  return command.kind === "computer_use" || command.kind === "computer_tools";
}

export function decodeClientComputerCommand(value: unknown): OpenBotClientComputerCommand {
  if (!isPlainObject(value)) return invalidClientComputerValue();
  switch (value.kind) {
    case "run":
      return {
        kind: "run",
        command: visibleText(value.command, CLIENT_COMPUTER_LIMITS.command),
        cwd: value.cwd === null ? null : visibleText(value.cwd, CLIENT_COMPUTER_LIMITS.path),
        timeoutMs: wholeInRange(
          value.timeoutMs,
          CLIENT_COMPUTER_LIMITS.runMinMs,
          CLIENT_COMPUTER_LIMITS.runMaxMs,
        ),
      };
    case "read_file":
    case "list_directory":
      return { kind: value.kind, path: visibleText(value.path, CLIENT_COMPUTER_LIMITS.path) };
    case "write_file":
      if (typeof value.append !== "boolean") return invalidClientComputerValue();
      return {
        kind: "write_file",
        path: visibleText(value.path, CLIENT_COMPUTER_LIMITS.path),
        text: writtenText(value.text),
        append: value.append,
      };
    case "open":
      return { kind: "open", target: openTarget(value.target) };
    case "screenshot":
      return { kind: "screenshot" };
    case "rename":
      return { kind: "rename", name: clientComputerName(value.name) };
    case "computer_use":
      return {
        kind: "computer_use",
        tool: validToolName(value.tool),
        arguments: validToolArguments(value.arguments),
      };
    case "computer_tools":
      return {
        kind: "computer_tools",
        tool: value.tool === null ? null : validToolName(value.tool),
      };
    default:
      return invalidClientComputerValue();
  }
}
