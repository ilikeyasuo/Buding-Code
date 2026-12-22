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
  replyToMessageId: Schema.optionalKey(Schema.NullOr(Id)),
});
export type OpenBotAgentTaskMessage = typeof OpenBotAgentTaskMessage.Type;

export const OpenBotAgentTaskReadState = Schema.Struct({
  taskId: Id,
  throughMessageId: Schema.NullOr(Id),
  unreadCount: Schema.Int,
});
export type OpenBotAgentTaskReadState = typeof OpenBotAgentTaskReadState.Type;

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
  naming: Schema.optionalKey(Schema.Boolean),
  createdAt: Schema.String,
  updatedAt: Schema.String,
  closedAt: Schema.NullOr(Schema.String),
});
export type OpenBotAgentTask = typeof OpenBotAgentTask.Type;

export const OpenBotAgentTasksSnapshot = Schema.Struct({
  tasks: Schema.Array(OpenBotAgentTask),
  archivedCount: Schema.Int,
  readOnly: Schema.optionalKey(Schema.Boolean),
});
export type OpenBotAgentTasksSnapshot = typeof OpenBotAgentTasksSnapshot.Type;

export const OpenBotAgentTaskAction = Schema.Union([
  Schema.TaggedStruct("start", {
    agentId: Id,
    title: Schema.optionalKey(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(240))),
    brief: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(50_000)),
    origin: Schema.optionalKey(OpenBotAgentTaskOrigin),
    attachmentDraftIds: Schema.optionalKey(Schema.Array(Id)),
    attachments: Schema.optionalKey(Schema.Array(ChatAttachment)),
    clientMessageId: Schema.optionalKey(Id),
    idempotencyKey: Schema.optionalKey(Id),
  }),
  Schema.TaggedStruct("message", {
    agentId: Id,
    taskId: Id,
    text: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(50_000)),
    attachmentDraftIds: Schema.optionalKey(Schema.Array(Id)),
    attachments: Schema.optionalKey(Schema.Array(ChatAttachment)),
    replyToMessageId: Schema.optionalKey(Schema.NullOr(Id)),
    clientMessageId: Schema.optionalKey(Id),
    idempotencyKey: Schema.optionalKey(Id),
  }),
  Schema.TaggedStruct("rename", {
    agentId: Id,
    taskId: Id,
    title: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(240)),
  }),
  Schema.TaggedStruct("delete", {
    agentId: Id,
    taskId: Id,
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
    requestId: Schema.optionalKey(Id),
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
  Schema.TaggedStruct("readOlder", {
    agentId: Id,
    taskId: Id,
    beforeMessageId: Id,
    limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 200 }))),
  }),
  Schema.TaggedStruct("listReads", {
    agentId: Id,
  }),
  Schema.TaggedStruct("markRead", {
    agentId: Id,
    taskId: Id,
    throughMessageId: Id,
  }),
  Schema.TaggedStruct("unread", {}),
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
    hasMore: Schema.optionalKey(Schema.Boolean),
  }),
  Schema.TaggedStruct("reads", {
    reads: Schema.Array(OpenBotAgentTaskReadState),
  }),
  Schema.TaggedStruct("readState", {
    read: OpenBotAgentTaskReadState,
  }),
  Schema.TaggedStruct("unread", {
    agents: Schema.Array(
      Schema.Struct({
        agentId: Id,
        reads: Schema.Array(OpenBotAgentTaskReadState),
      }),
    ),
  }),
  Schema.TaggedStruct("done", {}),
]);
export type OpenBotAgentTaskResult = typeof OpenBotAgentTaskResult.Type;
