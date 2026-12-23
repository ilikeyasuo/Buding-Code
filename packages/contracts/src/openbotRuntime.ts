import * as Schema from "effect/Schema";
import { TrimmedNonEmptyString } from "./baseSchemas.ts";

// ── Side Question ──────────────────────────────────────────────────────────────

export const OpenBotSideQuestionTurn = Schema.Struct({
  question: Schema.String,
  answer: Schema.String,
});
export type OpenBotSideQuestionTurn = typeof OpenBotSideQuestionTurn.Type;

export const OpenBotSideQuestionInput = Schema.Struct({
  agentId: TrimmedNonEmptyString,
  threadId: Schema.optionalKey(Schema.NullOr(Schema.String)),
  channelId: Schema.optionalKey(Schema.NullOr(Schema.String)),
  question: TrimmedNonEmptyString.check(Schema.isMaxLength(8_000)),
  earlier: Schema.optionalKey(Schema.Array(OpenBotSideQuestionTurn)),
});
export type OpenBotSideQuestionInput = typeof OpenBotSideQuestionInput.Type;

export const OpenBotSideQuestionResult = Schema.Struct({
  answer: Schema.String,
  agentId: Schema.String,
  model: Schema.NullOr(Schema.String),
});
export type OpenBotSideQuestionResult = typeof OpenBotSideQuestionResult.Type;

// ── Queue Controls ─────────────────────────────────────────────────────────────

export const OpenBotQueueItemStatus = Schema.Literals([
  "queued",
  "starting",
  "running",
  "completed",
  "failed",
  "cancelled",
  "interrupted",
]);
export type OpenBotQueueItemStatus = typeof OpenBotQueueItemStatus.Type;

export const OpenBotQueueAttachment = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  mimeType: Schema.String,
  size: Schema.Int,
  kind: Schema.Literals(["image", "file"]),
});
export type OpenBotQueueAttachment = typeof OpenBotQueueAttachment.Type;

export const OpenBotQueueItem = Schema.Struct({
  deliveryId: Schema.String,
  agentId: Schema.String,
  messageId: Schema.String,
  status: OpenBotQueueItemStatus,
  text: Schema.String,
  senderKind: Schema.Literals(["user", "agent", "routine"]),
  channelId: Schema.NullOr(Schema.String),
  taskId: Schema.NullOr(Schema.String),
  turnId: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
  editing: Schema.Boolean,
  attachmentCount: Schema.Int,
  attachments: Schema.optionalKey(Schema.Array(OpenBotQueueAttachment)),
});
export type OpenBotQueueItem = typeof OpenBotQueueItem.Type;

export const OpenBotQueueSnapshot = Schema.Struct({
  agentId: Schema.String,
  activeTurnId: Schema.optionalKey(Schema.NullOr(Schema.String)),
  deliveries: Schema.Array(OpenBotQueueItem),
});
export type OpenBotQueueSnapshot = typeof OpenBotQueueSnapshot.Type;

export const OpenBotQueueSteerRefusalReason = Schema.Literals([
  "queued-only",
  "routine-run",
  "turn-changed",
  "not-running",
  "unsupported",
]);
export type OpenBotQueueSteerRefusalReason = typeof OpenBotQueueSteerRefusalReason.Type;

export const OpenBotQueueAction = Schema.Union([
  Schema.TaggedStruct("list", {
    agentId: TrimmedNonEmptyString,
  }),
  Schema.TaggedStruct("beginEdit", {
    agentId: TrimmedNonEmptyString,
    deliveryId: TrimmedNonEmptyString,
    editId: TrimmedNonEmptyString,
  }),
  Schema.TaggedStruct("saveEdit", {
    agentId: TrimmedNonEmptyString,
    deliveryId: TrimmedNonEmptyString,
    editId: TrimmedNonEmptyString,
    text: Schema.String.check(Schema.isMaxLength(64_000)),
    keepAttachmentIds: Schema.optionalKey(Schema.Array(TrimmedNonEmptyString)),
    removeAttachmentIds: Schema.optionalKey(Schema.Array(TrimmedNonEmptyString)),
    attachmentDraftIds: Schema.optionalKey(Schema.Array(TrimmedNonEmptyString)),
  }),
  Schema.TaggedStruct("cancelEdit", {
    agentId: TrimmedNonEmptyString,
    deliveryId: TrimmedNonEmptyString,
    editId: Schema.optionalKey(TrimmedNonEmptyString),
  }),
  Schema.TaggedStruct("update", {
    agentId: TrimmedNonEmptyString,
    deliveryId: TrimmedNonEmptyString,
    text: Schema.String.check(Schema.isMaxLength(64_000)),
    keepAttachmentIds: Schema.optionalKey(Schema.Array(TrimmedNonEmptyString)),
    removeAttachmentIds: Schema.optionalKey(Schema.Array(TrimmedNonEmptyString)),
    attachmentDraftIds: Schema.optionalKey(Schema.Array(TrimmedNonEmptyString)),
  }),
  Schema.TaggedStruct("reorder", {
    agentId: TrimmedNonEmptyString,
    deliveryIds: Schema.Array(TrimmedNonEmptyString),
    taskId: Schema.optionalKey(Schema.NullOr(Schema.String)),
  }),
  Schema.TaggedStruct("cancel", {
    agentId: TrimmedNonEmptyString,
    deliveryId: TrimmedNonEmptyString,
  }),
  Schema.TaggedStruct("steer", {
    agentId: TrimmedNonEmptyString,
    deliveryId: TrimmedNonEmptyString,
    expectedTurnId: Schema.optionalKey(Schema.String),
  }),
  Schema.TaggedStruct("sendNow", {
    agentId: TrimmedNonEmptyString,
    deliveryId: TrimmedNonEmptyString,
    expectedTurnId: Schema.optionalKey(Schema.String),
  }),
  Schema.TaggedStruct("promoteToTask", {
    agentId: TrimmedNonEmptyString,
    deliveryId: TrimmedNonEmptyString,
    title: Schema.optionalKey(TrimmedNonEmptyString),
  }),
]);
export type OpenBotQueueAction = typeof OpenBotQueueAction.Type;

export const OpenBotQueueResult = Schema.Union([
  Schema.TaggedStruct("snapshot", {
    snapshot: OpenBotQueueSnapshot,
  }),
  Schema.TaggedStruct("promoted", {
    taskId: Schema.String,
    threadId: Schema.String,
    snapshot: OpenBotQueueSnapshot,
  }),
  Schema.TaggedStruct("steered", {
    outcome: Schema.Literals(["accepted", "rejected", "uncertain"]),
    quiet: Schema.optionalKey(Schema.Boolean),
    refusalReason: Schema.optionalKey(Schema.NullOr(OpenBotQueueSteerRefusalReason)),
    snapshot: OpenBotQueueSnapshot,
  }),
  Schema.TaggedStruct("sentNow", {
    interrupted: Schema.Boolean,
    snapshot: OpenBotQueueSnapshot,
  }),
]);
export type OpenBotQueueResult = typeof OpenBotQueueResult.Type;

// ── Approval Automation & Finish Check / Plan Continuation ─────────────────────

export const OpenBotApprovalAutomationSnapshot = Schema.Struct({
  defaultAutoApprove: Schema.Boolean,
  autoApproveOverrides: Schema.Record(Schema.String, Schema.Boolean),
  finishCheckEnabled: Schema.Boolean,
  planContinuationLimit: Schema.Int,
});
export type OpenBotApprovalAutomationSnapshot = typeof OpenBotApprovalAutomationSnapshot.Type;

export const OpenBotApprovalAutomationAction = Schema.Union([
  Schema.TaggedStruct("setDefault", {
    defaultAutoApprove: Schema.Boolean,
  }),
  Schema.TaggedStruct("setAgent", {
    agentId: TrimmedNonEmptyString,
    autoApprove: Schema.NullOr(Schema.Boolean),
  }),
  Schema.TaggedStruct("setFinishCheck", {
    enabled: Schema.Boolean,
  }),
  Schema.TaggedStruct("setPlanContinuationLimit", {
    limit: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 20 })),
  }),
]);
export type OpenBotApprovalAutomationAction = typeof OpenBotApprovalAutomationAction.Type;

export const OpenBotApprovalAutomationResult = Schema.Union([
  Schema.TaggedStruct("snapshot", {
    snapshot: OpenBotApprovalAutomationSnapshot,
  }),
]);
export type OpenBotApprovalAutomationResult = typeof OpenBotApprovalAutomationResult.Type;

// ── Context Reset & Explicit Compaction ────────────────────────────────────────

export const OpenBotContextCompactionTrigger = Schema.Literals([
  "size_limit",
  "provider",
  "manual",
  "cache_expiry",
]);
export type OpenBotContextCompactionTrigger = typeof OpenBotContextCompactionTrigger.Type;

export const OpenBotContextCompactionStatus = Schema.Literals([
  "idle",
  "running",
  "completed",
  "failed",
]);
export type OpenBotContextCompactionStatus = typeof OpenBotContextCompactionStatus.Type;

export const OpenBotContextState = Schema.Struct({
  agentId: Schema.String,
  threadId: Schema.NullOr(Schema.String),
  usedTokens: Schema.NullOr(Schema.Int),
  windowTokens: Schema.NullOr(Schema.Int),
  autoCompactAt: Schema.Number,
  cacheExpiryAt: Schema.NullOr(Schema.String),
  lastCompactedAt: Schema.NullOr(Schema.String),
  lastCompactionTrigger: Schema.NullOr(OpenBotContextCompactionTrigger),
  compactionStatus: OpenBotContextCompactionStatus,
});
export type OpenBotContextState = typeof OpenBotContextState.Type;

export const OpenBotContextAction = Schema.Union([
  Schema.TaggedStruct("status", {
    agentId: TrimmedNonEmptyString,
    channelId: Schema.optionalKey(Schema.NullOr(Schema.String)),
    taskId: Schema.optionalKey(Schema.NullOr(Schema.String)),
  }),
  Schema.TaggedStruct("reset", {
    agentId: TrimmedNonEmptyString,
    channelId: Schema.optionalKey(Schema.NullOr(Schema.String)),
    taskId: Schema.optionalKey(Schema.NullOr(Schema.String)),
  }),
  Schema.TaggedStruct("compact", {
    agentId: TrimmedNonEmptyString,
    channelId: Schema.optionalKey(Schema.NullOr(Schema.String)),
    taskId: Schema.optionalKey(Schema.NullOr(Schema.String)),
    reason: Schema.optionalKey(Schema.Literals(["manual", "cacheExpiry"])),
  }),
  Schema.TaggedStruct("setCacheExpiry", {
    enabled: Schema.Boolean,
    delayMs: Schema.optionalKey(
      Schema.Int.check(Schema.isBetween({ minimum: 5_000, maximum: 3_600_000 })),
    ),
  }),
]);
export type OpenBotContextAction = typeof OpenBotContextAction.Type;

export const OpenBotContextResult = Schema.Struct({
  state: OpenBotContextState,
  cacheExpiryEnabled: Schema.Boolean,
  cacheExpiryDelayMs: Schema.Int,
});
export type OpenBotContextResult = typeof OpenBotContextResult.Type;

// ── RBAC Agent Access & Server Safe Mode ───────────────────────────────────────

export const OpenBotAgentAccessLevel = Schema.Literals(["none", "view", "chat", "manage"]);
export type OpenBotAgentAccessLevel = typeof OpenBotAgentAccessLevel.Type;

export const OpenBotAgentAccessRole = Schema.Struct({
  id: TrimmedNonEmptyString,
  name: TrimmedNonEmptyString,
  memberIds: Schema.Array(Schema.String),
  agents: Schema.Record(Schema.String, OpenBotAgentAccessLevel),
});
export type OpenBotAgentAccessRole = typeof OpenBotAgentAccessRole.Type;

export const OpenBotServerSafeModeReason = Schema.Struct({
  reason: Schema.String,
  detail: Schema.optionalKey(Schema.String),
  enteredAt: Schema.String,
  appVersion: Schema.optionalKey(Schema.String),
});
export type OpenBotServerSafeModeReason = typeof OpenBotServerSafeModeReason.Type;

export const OpenBotServerSafeModeStatus = Schema.Struct({
  active: Schema.Boolean,
  reason: Schema.NullOr(OpenBotServerSafeModeReason),
  markerPath: Schema.NullOr(Schema.String),
});
export type OpenBotServerSafeModeStatus = typeof OpenBotServerSafeModeStatus.Type;

export const OpenBotAccessSnapshot = Schema.Struct({
  serverId: Schema.String,
  revision: Schema.Int,
  mine: Schema.Record(Schema.String, OpenBotAgentAccessLevel),
  everyone: Schema.optionalKey(Schema.Record(Schema.String, OpenBotAgentAccessLevel)),
  roles: Schema.optionalKey(Schema.Array(OpenBotAgentAccessRole)),
  safeMode: OpenBotServerSafeModeStatus,
});
export type OpenBotAccessSnapshot = typeof OpenBotAccessSnapshot.Type;

export const OpenBotAccessAction = Schema.Union([
  Schema.TaggedStruct("saveAccess", {
    serverId: Schema.optionalKey(TrimmedNonEmptyString),
    revision: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    everyone: Schema.Record(Schema.String, OpenBotAgentAccessLevel),
    roles: Schema.Array(OpenBotAgentAccessRole),
  }),
  Schema.TaggedStruct("enterSafeMode", {
    reason: TrimmedNonEmptyString,
    detail: Schema.optionalKey(Schema.String),
  }),
  Schema.TaggedStruct("exitSafeMode", {}),
]);
export type OpenBotAccessAction = typeof OpenBotAccessAction.Type;

export const OpenBotAccessResult = Schema.Union([
  Schema.TaggedStruct("snapshot", {
    snapshot: OpenBotAccessSnapshot,
  }),
]);
export type OpenBotAccessResult = typeof OpenBotAccessResult.Type;

// ── Notification Rules (Desktop Idle / Away Delay) ─────────────────────────────

export const OpenBotNotificationKind = Schema.Literals([
  "input",
  "approval",
  "sign-in",
  "browser",
  "reply",
  "failed",
  "workflow",
  "channel",
  "thread",
]);
export type OpenBotNotificationKind = typeof OpenBotNotificationKind.Type;

export const OpenBotNotificationDevices = Schema.Struct({
  computer: Schema.Boolean,
  phone: Schema.Boolean,
});
export type OpenBotNotificationDevices = typeof OpenBotNotificationDevices.Type;

export const OpenBotNotificationRuleLevel = Schema.Literals([
  "default",
  "all",
  "needs-me",
  "nothing",
  "custom",
]);
export type OpenBotNotificationRuleLevel = typeof OpenBotNotificationRuleLevel.Type;

export const OpenBotNotificationScope = Schema.Literals(["server", "agent", "channel"]);
export type OpenBotNotificationScope = typeof OpenBotNotificationScope.Type;

export const OpenBotNotificationMute = Schema.Struct({
  until: Schema.NullOr(Schema.Int),
});
export type OpenBotNotificationMute = typeof OpenBotNotificationMute.Type;

export const OpenBotNotificationException = Schema.Struct({
  scope: OpenBotNotificationScope,
  id: TrimmedNonEmptyString,
  level: OpenBotNotificationRuleLevel,
  kinds: Schema.Array(OpenBotNotificationKind),
  devices: OpenBotNotificationDevices,
  mute: Schema.NullOr(OpenBotNotificationMute),
});
export type OpenBotNotificationException = typeof OpenBotNotificationException.Type;

export const OpenBotNotificationDefaults = Schema.Struct({
  kinds: Schema.Array(OpenBotNotificationKind),
  phoneOnlyWhenAway: Schema.Boolean,
  awayAfterSeconds: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 600 })),
  updatedAt: Schema.Int,
  onlyMyAgents: Schema.optionalKey(Schema.Boolean),
});
export type OpenBotNotificationDefaults = typeof OpenBotNotificationDefaults.Type;

export const OpenBotNotificationRulesSnapshot = Schema.Struct({
  saved: Schema.Boolean,
  defaults: OpenBotNotificationDefaults,
  exceptions: Schema.Array(OpenBotNotificationException),
  otherMembersAgentIds: Schema.optionalKey(Schema.Array(Schema.String)),
});
export type OpenBotNotificationRulesSnapshot = typeof OpenBotNotificationRulesSnapshot.Type;

export const OpenBotNotificationRulesAction = Schema.Union([
  Schema.TaggedStruct("get", {}),
  Schema.TaggedStruct("setDefaults", {
    defaults: OpenBotNotificationDefaults,
  }),
  Schema.TaggedStruct("setException", {
    exception: OpenBotNotificationException,
  }),
  Schema.TaggedStruct("removeException", {
    scope: OpenBotNotificationScope,
    id: TrimmedNonEmptyString,
  }),
  Schema.TaggedStruct("recordComputerInput", {
    idleSeconds: Schema.Number.check(Schema.isGreaterThanOrEqualTo(0)),
  }),
]);
export type OpenBotNotificationRulesAction = typeof OpenBotNotificationRulesAction.Type;

export const OpenBotNotificationRulesResult = Schema.Union([
  Schema.TaggedStruct("snapshot", {
    snapshot: OpenBotNotificationRulesSnapshot,
  }),
  Schema.TaggedStruct("recorded", {
    ok: Schema.Literal(true),
  }),
]);
export type OpenBotNotificationRulesResult = typeof OpenBotNotificationRulesResult.Type;

// ── Unified Attention Registry ─────────────────────────────────────────────────

export const OpenBotAttentionEntry = Schema.Struct({
  requestId: Schema.String,
  source: Schema.String,
  kind: Schema.String,
  agentId: Schema.String,
  threadId: Schema.NullOr(Schema.String),
  turnId: Schema.NullOr(Schema.String),
  title: Schema.String,
  summary: Schema.String,
  createdAt: Schema.String,
});
export type OpenBotAttentionEntry = typeof OpenBotAttentionEntry.Type;

export const OpenBotAttentionSnapshot = Schema.Struct({
  entries: Schema.Array(OpenBotAttentionEntry),
});
export type OpenBotAttentionSnapshot = typeof OpenBotAttentionSnapshot.Type;

export const OpenBotAttentionAction = Schema.Union([
  Schema.TaggedStruct("list", {
    agentId: Schema.optionalKey(TrimmedNonEmptyString),
    threadId: Schema.optionalKey(TrimmedNonEmptyString),
  }),
  Schema.TaggedStruct("resolve", {
    requestId: TrimmedNonEmptyString,
    answer: Schema.Unknown,
  }),
]);
export type OpenBotAttentionAction = typeof OpenBotAttentionAction.Type;

export const OpenBotAttentionResult = Schema.Union([
  Schema.TaggedStruct("snapshot", {
    snapshot: OpenBotAttentionSnapshot,
  }),
  Schema.TaggedStruct("resolved", {
    requestId: Schema.String,
    snapshot: OpenBotAttentionSnapshot,
  }),
]);
export type OpenBotAttentionResult = typeof OpenBotAttentionResult.Type;
