import * as Schema from "effect/Schema";
import { TrimmedNonEmptyString } from "./baseSchemas.ts";
import { OpenBotAgentTask } from "./openbotAgentTasks.ts";

const Id = Schema.NonEmptyString.check(Schema.isMaxLength(256));

export const OPENBOT_ARCHIVED_THREAD_REASONS = ["manual", "idle", "capacity"] as const;
export const OpenBotArchivedThreadReason = Schema.Literals(OPENBOT_ARCHIVED_THREAD_REASONS);
export type OpenBotArchivedThreadReason = typeof OpenBotArchivedThreadReason.Type;

export const OpenBotIdleArchivePolicy = Schema.Struct({
  enabled: Schema.Boolean,
  idleAfterDays: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 365 })),
  maxOpenThreadsPerAgent: Schema.Int.check(Schema.isBetween({ minimum: 5, maximum: 500 })),
  checkIntervalMinutes: Schema.Int.check(Schema.isBetween({ minimum: 5, maximum: 1_440 })),
});
export type OpenBotIdleArchivePolicy = typeof OpenBotIdleArchivePolicy.Type;

export const OpenBotArchivedThread = Schema.Struct({
  id: Id,
  agentId: Id,
  threadId: Id,
  title: Schema.String,
  origin: OpenBotAgentTask.fields.origin,
  outcome: OpenBotAgentTask.fields.outcome,
  createdAt: Schema.String,
  updatedAt: Schema.String,
  closedAt: Schema.String,
  archivedReason: OpenBotArchivedThreadReason,
});
export type OpenBotArchivedThread = typeof OpenBotArchivedThread.Type;

export const OpenBotArchivedThreadsSnapshot = Schema.Struct({
  policy: OpenBotIdleArchivePolicy,
  threads: Schema.Array(OpenBotArchivedThread),
  totalCount: Schema.Int,
  lastSweepAt: Schema.NullOr(Schema.String),
});
export type OpenBotArchivedThreadsSnapshot = typeof OpenBotArchivedThreadsSnapshot.Type;

export const OpenBotArchivedThreadsCursor = Schema.Struct({
  updatedAt: Schema.String.check(Schema.isMaxLength(160)),
  threadId: Id,
});
export type OpenBotArchivedThreadsCursor = typeof OpenBotArchivedThreadsCursor.Type;

export const OpenBotArchivedThreadsAction = Schema.Union([
  Schema.TaggedStruct("list", {
    agentId: Schema.optionalKey(Id),
    before: Schema.optionalKey(Schema.NullOr(OpenBotArchivedThreadsCursor)),
    limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 }))),
  }),
  Schema.TaggedStruct("archive", {
    taskId: Schema.optionalKey(TrimmedNonEmptyString),
    threadId: Schema.optionalKey(TrimmedNonEmptyString),
    reason: Schema.optionalKey(OpenBotArchivedThreadReason),
  }),
  Schema.TaggedStruct("restore", {
    taskId: Schema.optionalKey(TrimmedNonEmptyString),
    threadId: Schema.optionalKey(TrimmedNonEmptyString),
  }),
  Schema.TaggedStruct("delete", {
    taskId: Schema.optionalKey(TrimmedNonEmptyString),
    threadId: Schema.optionalKey(TrimmedNonEmptyString),
  }),
  Schema.TaggedStruct("updatePolicy", {
    enabled: Schema.optionalKey(Schema.Boolean),
    idleAfterDays: Schema.optionalKey(
      Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 365 })),
    ),
    maxOpenThreadsPerAgent: Schema.optionalKey(
      Schema.Int.check(Schema.isBetween({ minimum: 5, maximum: 500 })),
    ),
    checkIntervalMinutes: Schema.optionalKey(
      Schema.Int.check(Schema.isBetween({ minimum: 5, maximum: 1_440 })),
    ),
  }),
  Schema.TaggedStruct("runSweep", {
    nowIso: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(64))),
  }),
]);
export type OpenBotArchivedThreadsAction = typeof OpenBotArchivedThreadsAction.Type;

export const OpenBotArchivedThreadsResult = Schema.Union([
  Schema.TaggedStruct("snapshot", {
    snapshot: OpenBotArchivedThreadsSnapshot,
  }),
  Schema.TaggedStruct("listed", {
    tasks: Schema.Array(OpenBotArchivedThread),
    hasMore: Schema.Boolean,
  }),
  Schema.TaggedStruct("swept", {
    archivedIds: Schema.Array(Id),
    snapshot: OpenBotArchivedThreadsSnapshot,
  }),
  Schema.TaggedStruct("thread", {
    thread: Schema.NullOr(OpenBotArchivedThread),
    snapshot: OpenBotArchivedThreadsSnapshot,
  }),
]);
export type OpenBotArchivedThreadsResult = typeof OpenBotArchivedThreadsResult.Type;
