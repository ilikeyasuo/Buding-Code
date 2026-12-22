import * as Schema from "effect/Schema";
import { TrimmedNonEmptyString } from "./baseSchemas.ts";

export const CLIENT_BROWSER_PRESENCE_TTL_MS = 75_000;
export const CLIENT_BROWSER_RECONNECT_WAIT_MS = 10_000;
export const CLIENT_BROWSER_COMMAND_TIMEOUT_MS = 120_000;

export const CLIENT_BROWSER_LIMITS = {
  tabs: 50,
  tabId: 64,
  url: 8_192,
  title: 500,
  agentName: 200,
  commandId: 128,
  ref: 128,
  css: 2_000,
  targetText: 500,
  typeText: 50_000,
  key: 128,
  scroll: 100_000,
  waitMs: 30_000,
  coordinate: 100_000,
  resultText: 64_000,
  image: 800_000,
  error: 2_000,
  scriptSteps: 200,
} as const;

const ClientBrowserTabId = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{1,64}$/u));
const ClientBrowserUrl = Schema.String.check(Schema.isMaxLength(CLIENT_BROWSER_LIMITS.url));
const ClientBrowserNonEmptyUrl = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(CLIENT_BROWSER_LIMITS.url),
);
const ClientBrowserCoordinate = Schema.Finite.check(
  Schema.isBetween({ minimum: 0, maximum: CLIENT_BROWSER_LIMITS.coordinate }),
);
const ClientBrowserScrollDelta = Schema.Finite.check(
  Schema.isBetween({
    minimum: -CLIENT_BROWSER_LIMITS.scroll,
    maximum: CLIENT_BROWSER_LIMITS.scroll,
  }),
);
const ClientBrowserWaitMs = Schema.Int.check(
  Schema.isBetween({ minimum: 0, maximum: CLIENT_BROWSER_LIMITS.waitMs }),
);
const ClientBrowserKey = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(CLIENT_BROWSER_LIMITS.key),
);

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
  id: ClientBrowserTabId,
  title: Schema.String.check(Schema.isMaxLength(CLIENT_BROWSER_LIMITS.title)),
  url: ClientBrowserUrl,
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
  Schema.Struct({
    ref: TrimmedNonEmptyString.check(Schema.isMaxLength(CLIENT_BROWSER_LIMITS.ref)),
  }),
  Schema.Struct({
    css: TrimmedNonEmptyString.check(Schema.isMaxLength(CLIENT_BROWSER_LIMITS.css)),
  }),
  Schema.Struct({
    text: TrimmedNonEmptyString.check(Schema.isMaxLength(CLIENT_BROWSER_LIMITS.targetText)),
  }),
  Schema.Struct({ x: ClientBrowserCoordinate, y: ClientBrowserCoordinate }),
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
  ]),
  url: Schema.optionalKey(ClientBrowserNonEmptyUrl),
  direction: Schema.optionalKey(Schema.Literals(["back", "forward", "reload"])),
  target: Schema.optionalKey(OpenBotClientBrowserTarget),
  text: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(CLIENT_BROWSER_LIMITS.typeText))),
  submit: Schema.optionalKey(Schema.Boolean),
  key: Schema.optionalKey(ClientBrowserKey),
  deltaX: Schema.optionalKey(ClientBrowserScrollDelta),
  deltaY: Schema.optionalKey(ClientBrowserScrollDelta),
  ms: Schema.optionalKey(ClientBrowserWaitMs),
});
export type OpenBotClientBrowserScriptStep = typeof OpenBotClientBrowserScriptStep.Type;

export const OpenBotClientBrowserCommand = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("list_tabs"),
  }),
  Schema.Struct({
    kind: Schema.Literal("open"),
    url: ClientBrowserNonEmptyUrl,
  }),
  Schema.Struct({
    kind: Schema.Literal("open_tab"),
    url: ClientBrowserNonEmptyUrl,
  }),
  Schema.Struct({
    kind: Schema.Literal("snapshot"),
    tabId: ClientBrowserTabId,
  }),
  Schema.Struct({
    kind: Schema.Literal("screenshot"),
    tabId: ClientBrowserTabId,
  }),
  Schema.Struct({
    kind: Schema.Literal("navigate"),
    tabId: ClientBrowserTabId,
    url: Schema.optionalKey(ClientBrowserNonEmptyUrl),
    direction: Schema.optionalKey(Schema.Literals(["back", "forward", "reload"])),
  }),
  Schema.Struct({
    kind: Schema.Literal("click"),
    tabId: ClientBrowserTabId,
    target: OpenBotClientBrowserTarget,
  }),
  Schema.Struct({
    kind: Schema.Literal("type"),
    tabId: ClientBrowserTabId,
    target: OpenBotClientBrowserTarget,
    text: Schema.String.check(Schema.isMaxLength(CLIENT_BROWSER_LIMITS.typeText)),
    submit: Schema.optionalKey(Schema.Boolean),
  }),
  Schema.Struct({
    kind: Schema.Literal("press"),
    tabId: ClientBrowserTabId,
    key: ClientBrowserKey,
  }),
  Schema.Struct({
    kind: Schema.Literal("press_key"),
    tabId: ClientBrowserTabId,
    key: ClientBrowserKey,
  }),
  Schema.Struct({
    kind: Schema.Literal("scroll"),
    tabId: ClientBrowserTabId,
    deltaX: ClientBrowserScrollDelta,
    deltaY: ClientBrowserScrollDelta,
  }),
  Schema.Struct({
    kind: Schema.Literal("wait_for"),
    tabId: ClientBrowserTabId,
    text: Schema.optionalKey(
      Schema.String.check(
        Schema.isMinLength(1),
        Schema.isMaxLength(CLIENT_BROWSER_LIMITS.targetText),
      ),
    ),
    ms: Schema.optionalKey(ClientBrowserWaitMs),
  }),
  Schema.Struct({
    kind: Schema.Literal("close_tab"),
    tabId: ClientBrowserTabId,
  }),
  Schema.Struct({
    kind: Schema.Literal("run_script"),
    tabId: ClientBrowserTabId,
    steps: Schema.Array(OpenBotClientBrowserScriptStep).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(CLIENT_BROWSER_LIMITS.scriptSteps),
    ),
    stopOnError: Schema.optionalKey(Schema.Boolean),
    finalSnapshot: Schema.optionalKey(Schema.Boolean),
  }),
]);
export type OpenBotClientBrowserCommand = typeof OpenBotClientBrowserCommand.Type;

export const OpenBotClientBrowserResultData = Schema.Struct({
  tab: Schema.optionalKey(Schema.NullOr(OpenBotClientBrowserTab)),
  text: Schema.optionalKey(
    Schema.NullOr(Schema.String.check(Schema.isMaxLength(CLIENT_BROWSER_LIMITS.resultText))),
  ),
  image: Schema.optionalKey(
    Schema.NullOr(
      Schema.String.check(
        Schema.isMinLength(1),
        Schema.isMaxLength(CLIENT_BROWSER_LIMITS.image),
        Schema.isPattern(/^[A-Za-z0-9+/]+={0,2}$/u),
      ),
    ),
  ),
});
export type OpenBotClientBrowserResultData = typeof OpenBotClientBrowserResultData.Type;

export const OpenBotClientBrowserPendingCommand = Schema.Struct({
  requestId: Schema.String.check(
    Schema.isMinLength(1),
    Schema.isMaxLength(CLIENT_BROWSER_LIMITS.commandId),
  ),
  sessionId: Schema.String,
  chromeKey: Schema.String,
  memberId: Schema.String,
  agentId: Schema.String,
  agentName: Schema.String.check(Schema.isMaxLength(CLIENT_BROWSER_LIMITS.agentName)),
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
    tabs: Schema.Array(OpenBotClientBrowserTab).check(
      Schema.isMaxLength(CLIENT_BROWSER_LIMITS.tabs),
    ),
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
    requestId: TrimmedNonEmptyString.check(Schema.isMaxLength(CLIENT_BROWSER_LIMITS.commandId)),
    sessionId: TrimmedNonEmptyString,
    memberId: Schema.optionalKey(Schema.String),
    ok: Schema.Boolean,
    result: Schema.optionalKey(OpenBotClientBrowserResultData),
    error: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(CLIENT_BROWSER_LIMITS.error))),
    code: Schema.optionalKey(OpenBotClientBrowserFailureCode),
  }),
  Schema.TaggedStruct("requestCommand", {
    memberId: Schema.optionalKey(Schema.String),
    chromeKey: Schema.optionalKey(Schema.String),
    sessionId: Schema.optionalKey(Schema.String),
    agentId: TrimmedNonEmptyString,
    agentName: TrimmedNonEmptyString.check(Schema.isMaxLength(CLIENT_BROWSER_LIMITS.agentName)),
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
