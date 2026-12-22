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
});
export type OpenBotQueueItem = typeof OpenBotQueueItem.Type;

export const OpenBotQueueSnapshot = Schema.Struct({
  agentId: Schema.String,
  deliveries: Schema.Array(OpenBotQueueItem),
});
export type OpenBotQueueSnapshot = typeof OpenBotQueueSnapshot.Type;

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
  }),
  Schema.TaggedStruct("cancelEdit", {
    agentId: TrimmedNonEmptyString,
    deliveryId: TrimmedNonEmptyString,
    editId: TrimmedNonEmptyString,
  }),
  Schema.TaggedStruct("update", {
    agentId: TrimmedNonEmptyString,
    deliveryId: TrimmedNonEmptyString,
    text: Schema.String.check(Schema.isMaxLength(64_000)),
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
