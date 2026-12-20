import * as Schema from "effect/Schema";
import { ChatAttachment } from "./chatAttachment.ts";

const Id = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200));

export const OpenBotAgentTaskOrigin = Schema.Literals(["user", "agent", "branch"]);
export type OpenBotAgentTaskOrigin = typeof OpenBotAgentTaskOrigin.Type;

export const OpenBotAgentTaskState = Schema.Literals(["queued", "running", "idle", "closed"]);
export type OpenBotAgentTaskState = typeof OpenBotAgentTaskState.Type;

export const OpenBotAgentTaskOutcome = Schema.Literals(["completed", "failed", "interrupted"]);
export type OpenBotAgentTaskOutcome = typeof OpenBotAgentTaskOutcome.Type;

export const OpenBotAgentTaskMessage = Schema.Struct({
  id: Id,
  role: Schema.Literals(["user", "assistant", "system"]),
  text: Schema.String,
  createdAt: Schema.String,
  attachmentIds: Schema.optionalKey(Schema.Array(Id)),
});
export type OpenBotAgentTaskMessage = typeof OpenBotAgentTaskMessage.Type;

export const OpenBotAgentTask = Schema.Struct({
  id: Id,
  agentId: Id,
  threadId: Id,
  origin: OpenBotAgentTaskOrigin,
  title: Schema.String,
  state: OpenBotAgentTaskState,
  outcome: Schema.NullOr(OpenBotAgentTaskOutcome),
  activeTurnId: Schema.NullOr(Id),
  progress: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String),
  queuedCount: Schema.Int,
  parentThreadId: Schema.NullOr(Id),
  branchedFromMessageId: Schema.NullOr(Id),
  createdAt: Schema.String,
  updatedAt: Schema.String,
  closedAt: Schema.NullOr(Schema.String),
});
export type OpenBotAgentTask = typeof OpenBotAgentTask.Type;

export const OpenBotAgentTasksSnapshot = Schema.Struct({
  tasks: Schema.Array(OpenBotAgentTask),
  archivedCount: Schema.Int,
});
export type OpenBotAgentTasksSnapshot = typeof OpenBotAgentTasksSnapshot.Type;

export const OpenBotAgentTaskAction = Schema.Union([
  Schema.TaggedStruct("start", {
    agentId: Id,
    title: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(240)),
    brief: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(50_000)),
    origin: Schema.optionalKey(OpenBotAgentTaskOrigin),
    attachmentDraftIds: Schema.optionalKey(Schema.Array(Id)),
    attachments: Schema.optionalKey(Schema.Array(ChatAttachment)),
  }),
  Schema.TaggedStruct("message", {
    agentId: Id,
    taskId: Id,
    text: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(50_000)),
    attachmentDraftIds: Schema.optionalKey(Schema.Array(Id)),
    attachments: Schema.optionalKey(Schema.Array(ChatAttachment)),
  }),
  Schema.TaggedStruct("stop", {
    agentId: Id,
    taskId: Id,
  }),
  Schema.TaggedStruct("close", {
    agentId: Id,
    taskId: Id,
  }),
  Schema.TaggedStruct("reopen", {
    agentId: Id,
    taskId: Id,
  }),
  Schema.TaggedStruct("branch", {
    agentId: Id,
    sourceThreadId: Id,
    messageId: Id,
    title: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(240))),
    brief: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(50_000))),
  }),
  Schema.TaggedStruct("listArchived", {
    agentId: Schema.optionalKey(Id),
    cursor: Schema.optionalKey(Schema.NullOr(Schema.String)),
    limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 }))),
  }),
  Schema.TaggedStruct("threadMessages", {
    agentId: Id,
    taskId: Id,
  }),
]);
export type OpenBotAgentTaskAction = typeof OpenBotAgentTaskAction.Type;

export const OpenBotAgentTaskResult = Schema.Union([
  Schema.TaggedStruct("task", {
    task: OpenBotAgentTask,
  }),
  Schema.TaggedStruct("archivedPage", {
    tasks: Schema.Array(OpenBotAgentTask),
    nextCursor: Schema.NullOr(Schema.String),
    total: Schema.Int,
  }),
  Schema.TaggedStruct("messages", {
    taskId: Id,
    threadId: Id,
    messages: Schema.Array(OpenBotAgentTaskMessage),
  }),
  Schema.TaggedStruct("done", {}),
]);
export type OpenBotAgentTaskResult = typeof OpenBotAgentTaskResult.Type;
