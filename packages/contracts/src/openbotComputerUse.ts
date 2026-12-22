import * as Schema from "effect/Schema";

export const OpenBotMouseButton = Schema.Literals(["left", "right", "middle"]);
export type OpenBotMouseButton = typeof OpenBotMouseButton.Type;

export const OpenBotMacAutomationApp = Schema.Literals([
  "calendar",
  "reminders",
  "notes",
  "contacts",
  "mail",
]);
export type OpenBotMacAutomationApp = typeof OpenBotMacAutomationApp.Type;

export const OpenBotMacAutomationPermissionTarget = Schema.Literals([
  "calendar",
  "contacts",
  "mail",
  "notes",
  "reminders",
  "messages",
  "safari",
]);
export type OpenBotMacAutomationPermissionTarget = typeof OpenBotMacAutomationPermissionTarget.Type;

export const OpenBotMacAutomationPermissionStatus = Schema.Literals([
  "granted",
  "denied",
  "failed",
]);
export type OpenBotMacAutomationPermissionStatus = typeof OpenBotMacAutomationPermissionStatus.Type;

export const OpenBotMacAutomationPermissionResult = Schema.Struct({
  target: OpenBotMacAutomationPermissionTarget,
  status: OpenBotMacAutomationPermissionStatus,
});
export type OpenBotMacAutomationPermissionResult = typeof OpenBotMacAutomationPermissionResult.Type;

export const OpenBotMacAutomationOperation = Schema.Literals(["list", "search", "create"]);
export type OpenBotMacAutomationOperation = typeof OpenBotMacAutomationOperation.Type;

export const OpenBotMacAutomationRule = Schema.Struct({
  app: OpenBotMacAutomationApp,
  allowed: Schema.Boolean,
  updatedAt: Schema.String,
});
export type OpenBotMacAutomationRule = typeof OpenBotMacAutomationRule.Type;

export const OpenBotMacAutomationItem = Schema.Struct({
  id: Schema.optionalKey(Schema.String),
  title: Schema.String,
  subtitle: Schema.optionalKey(Schema.String),
  body: Schema.optionalKey(Schema.String),
  date: Schema.optionalKey(Schema.String),
});
export type OpenBotMacAutomationItem = typeof OpenBotMacAutomationItem.Type;

export const OpenBotComputerUseSnapshot = Schema.Struct({
  enabled: Schema.Boolean,
  platform: Schema.String,
  supported: Schema.Boolean,
  cuaDriverAvailable: Schema.Boolean,
  cuaDriverPath: Schema.NullOr(Schema.String),
  allowScreenCapture: Schema.Boolean,
  allowInputControl: Schema.Boolean,
  browserProfileAccess: Schema.Boolean,
  keepAwake: Schema.Boolean,
  emergencyStopped: Schema.Boolean,
  targetApp: Schema.NullOr(Schema.String),
  idleSeconds: Schema.Number,
  macAutomationRules: Schema.Array(OpenBotMacAutomationRule),
});
export type OpenBotComputerUseSnapshot = typeof OpenBotComputerUseSnapshot.Type;

export const OpenBotComputerUseAction = Schema.Union([
  Schema.TaggedStruct("setSettings", {
    enabled: Schema.Boolean,
    allowScreenCapture: Schema.optionalKey(Schema.Boolean),
    allowInputControl: Schema.optionalKey(Schema.Boolean),
    browserProfileAccess: Schema.optionalKey(Schema.Boolean),
  }),
  Schema.TaggedStruct("setBrowserProfileAccess", {
    enabled: Schema.Boolean,
  }),
  Schema.TaggedStruct("captureScreen", {}),
  Schema.TaggedStruct("listWindows", {}),
  Schema.TaggedStruct("readStructuredTree", {
    app: Schema.optionalKey(Schema.String),
    query: Schema.optionalKey(Schema.String),
    maxElements: Schema.optionalKey(Schema.Number),
  }),
  Schema.TaggedStruct("mouseClick", {
    x: Schema.Number,
    y: Schema.Number,
    button: Schema.optionalKey(OpenBotMouseButton),
    clicks: Schema.optionalKey(Schema.Number),
  }),
  Schema.TaggedStruct("mouseMove", {
    x: Schema.Number,
    y: Schema.Number,
  }),
  Schema.TaggedStruct("mouseDrag", {
    fromX: Schema.Number,
    fromY: Schema.Number,
    toX: Schema.Number,
    toY: Schema.Number,
  }),
  Schema.TaggedStruct("mouseScroll", {
    x: Schema.Number,
    y: Schema.Number,
    deltaX: Schema.Number,
    deltaY: Schema.Number,
  }),
  Schema.TaggedStruct("setTargetApp", {
    app: Schema.NullOr(Schema.String),
  }),
  Schema.TaggedStruct("setKeepAwake", {
    enabled: Schema.Boolean,
  }),
  Schema.TaggedStruct("emergencyStop", {
    stopped: Schema.Boolean,
  }),
  Schema.TaggedStruct("getIdleTime", {}),
  Schema.TaggedStruct("setMacAutomationRule", {
    app: OpenBotMacAutomationApp,
    allowed: Schema.Boolean,
  }),
  Schema.TaggedStruct("requestMacAutomationPermissions", {
    targets: Schema.optionalKey(Schema.Array(OpenBotMacAutomationPermissionTarget)),
  }),
  Schema.TaggedStruct("runMacAutomation", {
    app: OpenBotMacAutomationApp,
    operation: OpenBotMacAutomationOperation,
    query: Schema.optionalKey(Schema.String),
    title: Schema.optionalKey(Schema.String),
    body: Schema.optionalKey(Schema.String),
    dueDate: Schema.optionalKey(Schema.String),
  }),
]);
export type OpenBotComputerUseAction = typeof OpenBotComputerUseAction.Type;

export const OpenBotComputerUseResult = Schema.Union([
  Schema.TaggedStruct("snapshot", {
    snapshot: OpenBotComputerUseSnapshot,
  }),
  Schema.TaggedStruct("screenshot", {
    mimeType: Schema.String,
    dataBase64: Schema.String,
    path: Schema.String,
  }),
  Schema.TaggedStruct("windows", {
    apps: Schema.Array(Schema.String),
    frontmost: Schema.NullOr(Schema.String),
  }),
  Schema.TaggedStruct("structuredTree", {
    text: Schema.String,
    source: Schema.Literals(["cua-driver", "fallback"]),
  }),
  Schema.TaggedStruct("idle", {
    idleSeconds: Schema.Number,
  }),
  Schema.TaggedStruct("actionOk", {
    ok: Schema.Boolean,
  }),
  Schema.TaggedStruct("macAutomationPermissions", {
    results: Schema.Array(OpenBotMacAutomationPermissionResult),
  }),
  Schema.TaggedStruct("macAutomation", {
    app: OpenBotMacAutomationApp,
    operation: OpenBotMacAutomationOperation,
    items: Schema.Array(OpenBotMacAutomationItem),
    output: Schema.String,
  }),
]);
export type OpenBotComputerUseResult = typeof OpenBotComputerUseResult.Type;
