import * as Schema from "effect/Schema";

export const OpenBotComputerUseSnapshot = Schema.Struct({
  enabled: Schema.Boolean,
  platform: Schema.String,
  supported: Schema.Boolean,
  allowScreenCapture: Schema.Boolean,
  allowInputControl: Schema.Boolean,
});
export type OpenBotComputerUseSnapshot = typeof OpenBotComputerUseSnapshot.Type;

export const OpenBotComputerUseAction = Schema.Union([
  Schema.TaggedStruct("setSettings", {
    enabled: Schema.Boolean,
    allowScreenCapture: Schema.optionalKey(Schema.Boolean),
    allowInputControl: Schema.optionalKey(Schema.Boolean),
  }),
  Schema.TaggedStruct("captureScreen", {}),
  Schema.TaggedStruct("listWindows", {}),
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
]);
export type OpenBotComputerUseResult = typeof OpenBotComputerUseResult.Type;
