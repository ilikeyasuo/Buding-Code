import * as Schema from "effect/Schema";
import { TrimmedNonEmptyString } from "./baseSchemas.ts";

export const OpenBotClientBrowserFailureCode = Schema.Literals([
  "denied",
  "not-shared",
  "not-found",
  "timeout",
  "failed",
]);
export type OpenBotClientBrowserFailureCode = typeof OpenBotClientBrowserFailureCode.Type;

export const OpenBotClientBrowserSessionStatus = Schema.Literals(["connected", "reconnecting"]);
export type OpenBotClientBrowserSessionStatus = typeof OpenBotClientBrowserSessionStatus.Type;

export const OpenBotClientBrowserTab = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  url: Schema.String,
  active: Schema.optionalKey(Schema.Boolean),
  windowId: Schema.optionalKey(Schema.Int),
});
export type OpenBotClientBrowserTab = typeof OpenBotClientBrowserTab.Type;

export const OpenBotClientBrowserSession = Schema.Struct({
  sessionId: Schema.String,
  chromeKey: Schema.String,
  memberId: Schema.String,
  tabs: Schema.Array(OpenBotClientBrowserTab),
  status: OpenBotClientBrowserSessionStatus,
  connectedAt: Schema.String,
  lastSeenAt: Schema.String,
});
export type OpenBotClientBrowserSession = typeof OpenBotClientBrowserSession.Type;

export const OpenBotClientBrowserTarget = Schema.Union([
  Schema.Struct({ ref: TrimmedNonEmptyString }),
  Schema.Struct({ css: TrimmedNonEmptyString }),
  Schema.Struct({ text: TrimmedNonEmptyString }),
  Schema.Struct({ x: Schema.Number, y: Schema.Number }),
]);
export type OpenBotClientBrowserTarget = typeof OpenBotClientBrowserTarget.Type;

export const OpenBotClientBrowserScriptStep = Schema.Struct({
  action: Schema.Literals([
    "navigate",
    "click",
    "type",
    "press",
    "press_key",
    "scroll",
    "wait_for",
    "snapshot",
    "evaluate",
  ]),
  url: Schema.optionalKey(Schema.String),
  direction: Schema.optionalKey(Schema.Literals(["back", "forward", "reload"])),
  target: Schema.optionalKey(OpenBotClientBrowserTarget),
  text: Schema.optionalKey(Schema.String),
  submit: Schema.optionalKey(Schema.Boolean),
  key: Schema.optionalKey(Schema.String),
  deltaX: Schema.optionalKey(Schema.Number),
  deltaY: Schema.optionalKey(Schema.Number),
  ms: Schema.optionalKey(Schema.Int),
  expression: Schema.optionalKey(Schema.String),
});
export type OpenBotClientBrowserScriptStep = typeof OpenBotClientBrowserScriptStep.Type;

export const OpenBotClientBrowserCommand = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("list_tabs"),
  }),
  Schema.Struct({
    kind: Schema.Literal("open"),
    url: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literal("open_tab"),
    url: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literal("snapshot"),
    tabId: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literal("screenshot"),
    tabId: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literal("navigate"),
    tabId: Schema.String,
    url: Schema.optionalKey(Schema.String),
    direction: Schema.optionalKey(Schema.Literals(["back", "forward", "reload"])),
  }),
  Schema.Struct({
    kind: Schema.Literal("click"),
    tabId: Schema.String,
    target: OpenBotClientBrowserTarget,
  }),
  Schema.Struct({
    kind: Schema.Literal("type"),
    tabId: Schema.String,
    target: OpenBotClientBrowserTarget,
    text: Schema.String,
    submit: Schema.optionalKey(Schema.Boolean),
  }),
  Schema.Struct({
    kind: Schema.Literal("press"),
    tabId: Schema.String,
    key: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literal("press_key"),
    tabId: Schema.String,
    key: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literal("scroll"),
    tabId: Schema.String,
    deltaX: Schema.Number,
    deltaY: Schema.Number,
  }),
  Schema.Struct({
    kind: Schema.Literal("wait_for"),
    tabId: Schema.String,
    text: Schema.optionalKey(Schema.String),
    ms: Schema.optionalKey(Schema.Int),
  }),
  Schema.Struct({
    kind: Schema.Literal("close_tab"),
    tabId: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literal("evaluate"),
    tabId: Schema.String,
    expression: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literal("run_script"),
    tabId: Schema.String,
    steps: Schema.Array(OpenBotClientBrowserScriptStep).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(200),
    ),
    stopOnError: Schema.optionalKey(Schema.Boolean),
    finalSnapshot: Schema.optionalKey(Schema.Boolean),
  }),
]);
export type OpenBotClientBrowserCommand = typeof OpenBotClientBrowserCommand.Type;

export const OpenBotClientBrowserResultData = Schema.Struct({
  tab: Schema.optionalKey(Schema.NullOr(OpenBotClientBrowserTab)),
  text: Schema.optionalKey(Schema.NullOr(Schema.String)),
  image: Schema.optionalKey(Schema.NullOr(Schema.String)),
});
export type OpenBotClientBrowserResultData = typeof OpenBotClientBrowserResultData.Type;

export const OpenBotClientBrowserPendingCommand = Schema.Struct({
  requestId: Schema.String,
  sessionId: Schema.String,
  chromeKey: Schema.String,
  memberId: Schema.String,
  agentId: Schema.String,
  agentName: Schema.String,
  command: OpenBotClientBrowserCommand,
  createdAt: Schema.String,
});
export type OpenBotClientBrowserPendingCommand = typeof OpenBotClientBrowserPendingCommand.Type;

export const OpenBotClientBrowserTokenRecord = Schema.Struct({
  tokenId: Schema.String,
  label: Schema.String,
  memberId: Schema.String,
  createdAt: Schema.String,
  lastUsedAt: Schema.NullOr(Schema.String),
});
export type OpenBotClientBrowserTokenRecord = typeof OpenBotClientBrowserTokenRecord.Type;

export const OpenBotClientBrowserIssuedToken = Schema.Struct({
  tokenId: Schema.String,
  token: Schema.String,
  label: Schema.String,
  memberId: Schema.String,
  createdAt: Schema.String,
  lastUsedAt: Schema.NullOr(Schema.String),
});
export type OpenBotClientBrowserIssuedToken = typeof OpenBotClientBrowserIssuedToken.Type;

export const OpenBotClientBrowserSnapshot = Schema.Struct({
  sessions: Schema.Array(OpenBotClientBrowserSession),
  pendingCount: Schema.Int,
});
export type OpenBotClientBrowserSnapshot = typeof OpenBotClientBrowserSnapshot.Type;

export const OpenBotClientBrowserAction = Schema.Union([
  Schema.TaggedStruct("list", {
    memberId: Schema.optionalKey(Schema.String),
  }),
  Schema.TaggedStruct("setPresence", {
    sessionId: TrimmedNonEmptyString,
    sharing: Schema.Boolean,
    tabs: Schema.Array(OpenBotClientBrowserTab),
    memberId: Schema.optionalKey(Schema.String),
  }),
  Schema.TaggedStruct("connectionLost", {
    sessionId: TrimmedNonEmptyString,
  }),
  Schema.TaggedStruct("connectionBack", {
    sessionId: TrimmedNonEmptyString,
    memberId: Schema.optionalKey(Schema.String),
  }),
  Schema.TaggedStruct("disconnectSession", {
    sessionId: TrimmedNonEmptyString,
  }),
  Schema.TaggedStruct("pollPendingCommands", {
    sessionId: TrimmedNonEmptyString,
    memberId: Schema.optionalKey(Schema.String),
  }),
  Schema.TaggedStruct("submitCommandResult", {
    requestId: TrimmedNonEmptyString,
    sessionId: TrimmedNonEmptyString,
    memberId: Schema.optionalKey(Schema.String),
    ok: Schema.Boolean,
    result: Schema.optionalKey(OpenBotClientBrowserResultData),
    error: Schema.optionalKey(Schema.String),
    code: Schema.optionalKey(OpenBotClientBrowserFailureCode),
  }),
  Schema.TaggedStruct("requestCommand", {
    memberId: Schema.optionalKey(Schema.String),
    chromeKey: Schema.optionalKey(Schema.String),
    sessionId: Schema.optionalKey(Schema.String),
    agentId: TrimmedNonEmptyString,
    agentName: TrimmedNonEmptyString,
    command: OpenBotClientBrowserCommand,
  }),
  Schema.TaggedStruct("issueToken", {
    label: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(200))),
    memberId: Schema.optionalKey(Schema.String),
  }),
  Schema.TaggedStruct("listTokens", {
    memberId: Schema.optionalKey(Schema.String),
  }),
  Schema.TaggedStruct("revokeToken", {
    tokenId: TrimmedNonEmptyString,
    memberId: Schema.optionalKey(Schema.String),
  }),
]);
export type OpenBotClientBrowserAction = typeof OpenBotClientBrowserAction.Type;

export const OpenBotClientBrowserResult = Schema.Union([
  Schema.TaggedStruct("snapshot", {
    snapshot: OpenBotClientBrowserSnapshot,
  }),
  Schema.TaggedStruct("pendingCommands", {
    commands: Schema.Array(OpenBotClientBrowserPendingCommand),
    snapshot: OpenBotClientBrowserSnapshot,
  }),
  Schema.TaggedStruct("commandResultAccepted", {
    accepted: Schema.Boolean,
    snapshot: OpenBotClientBrowserSnapshot,
  }),
  Schema.TaggedStruct("commandResult", {
    result: OpenBotClientBrowserResultData,
    snapshot: OpenBotClientBrowserSnapshot,
  }),
  Schema.TaggedStruct("issuedToken", {
    token: OpenBotClientBrowserIssuedToken,
    tokens: Schema.Array(OpenBotClientBrowserTokenRecord),
    snapshot: OpenBotClientBrowserSnapshot,
  }),
  Schema.TaggedStruct("tokens", {
    tokens: Schema.Array(OpenBotClientBrowserTokenRecord),
    snapshot: OpenBotClientBrowserSnapshot,
  }),
  Schema.TaggedStruct("tokenRevoked", {
    revoked: Schema.Boolean,
    tokens: Schema.Array(OpenBotClientBrowserTokenRecord),
    snapshot: OpenBotClientBrowserSnapshot,
  }),
]);
export type OpenBotClientBrowserResult = typeof OpenBotClientBrowserResult.Type;
