import {
  OpenBotChannelError,
  type OpenBotAgentTask,
  type OpenBotAgentTaskAction,
  type OpenBotAgentTaskMessage,
  type OpenBotAgentTaskOrigin,
  type OpenBotAgentTaskOutcome,
  type OpenBotAgentTaskResult,
  type OpenBotAgentTaskState,
  type OpenBotAgentTasksSnapshot,
} from "@t3tools/contracts";
import type { OpenBotDatabase } from "@t3tools/openbot-vendor";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

const parseJsonUnknown = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown));
const encodeJsonUnknown = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const refused = (message: string) => new OpenBotChannelError({ reason: "refused", message });
const notFound = (message: string) => new OpenBotChannelError({ reason: "not-found", message });

export type BotAgentTaskEventType =
  | "started"
  | "messaged"
  | "running"
  | "progress"
  | "completed"
  | "stopped"
  | "closed"
  | "reopened"
  | "branched";

export interface BotAgentTaskEvent {
  readonly type: BotAgentTaskEventType;
  readonly task: OpenBotAgentTask;
}

export interface BotAgentTasksHooks {
  readonly changed: () => void;
  readonly onTaskEvent?: (event: BotAgentTaskEvent) => void;
  readonly enqueueTurn?: (input: {
    readonly agentId: string;
    readonly taskId: string;
    readonly threadId: string;
    readonly text: string;
    readonly attachmentDraftIds: ReadonlyArray<string>;
  }) => Effect.Effect<
    { readonly deliveryId?: string; readonly messageId?: string; readonly turnId?: string },
    OpenBotChannelError
  >;
  readonly stopTurn?: (input: {
    readonly agentId: string;
    readonly taskId: string;
    readonly turnId: string | null;
  }) => Effect.Effect<void>;
  readonly agentExists?: (agentId: string) => boolean;
  readonly readSourceThreadMessages?: (
    threadId: string,
    agentId: string,
  ) => Effect.Effect<ReadonlyArray<OpenBotAgentTaskMessage>>;
  readonly now?: () => number;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS t3_openbot_agent_tasks (
  id TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL,
  thread_id TEXT NOT NULL UNIQUE,
  origin TEXT NOT NULL,
  title TEXT NOT NULL,
  state TEXT NOT NULL,
  outcome TEXT,
  active_turn_id TEXT,
  progress TEXT,
  error TEXT,
  queued_count INTEGER NOT NULL DEFAULT 0,
  parent_thread_id TEXT,
  branched_from_message_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  closed_at TEXT
);
CREATE INDEX IF NOT EXISTS t3_openbot_agent_tasks_active_idx
  ON t3_openbot_agent_tasks(state, updated_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS t3_openbot_agent_tasks_agent_idx
  ON t3_openbot_agent_tasks(agent_id, state, updated_at DESC);
CREATE INDEX IF NOT EXISTS t3_openbot_agent_tasks_archived_idx
  ON t3_openbot_agent_tasks(closed_at DESC, id DESC)
  WHERE state = 'closed';

CREATE TABLE IF NOT EXISTS t3_openbot_agent_task_messages (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES t3_openbot_agent_tasks(id) ON DELETE CASCADE,
  thread_id TEXT NOT NULL,
  role TEXT NOT NULL,
  text TEXT NOT NULL,
  attachment_ids_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  seq INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS t3_openbot_agent_task_messages_task_idx
  ON t3_openbot_agent_task_messages(task_id, seq ASC);
CREATE INDEX IF NOT EXISTS t3_openbot_agent_task_messages_thread_idx
  ON t3_openbot_agent_task_messages(thread_id, seq ASC);
`;

const toOrigin = (value: unknown): OpenBotAgentTaskOrigin =>
  value === "agent" || value === "branch" ? value : "user";

const toState = (value: unknown): OpenBotAgentTaskState =>
  value === "queued" || value === "running" || value === "idle" || value === "closed"
    ? value
    : "idle";

const toOutcome = (value: unknown): OpenBotAgentTaskOutcome | null =>
  value === "completed" || value === "failed" || value === "interrupted" ? value : null;

const toRole = (value: unknown): OpenBotAgentTaskMessage["role"] =>
  value === "assistant" || value === "system" ? value : "user";

const parseAttachmentIds = (raw: unknown): string[] => {
  if (typeof raw !== "string" || raw.length === 0) return [];
  try {
    const parsed = parseJsonUnknown(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is string => typeof item === "string" && item.length > 0);
  } catch {
    return [];
  }
};

const rowToTask = (row: Record<string, unknown>): OpenBotAgentTask => ({
  id: String(row.id),
  agentId: String(row.agent_id),
  threadId: String(row.thread_id),
  origin: toOrigin(row.origin),
  title: String(row.title),
  state: toState(row.state),
  outcome: toOutcome(row.outcome),
  activeTurnId: row.active_turn_id == null ? null : String(row.active_turn_id),
  progress: row.progress == null ? null : String(row.progress),
  error: row.error == null ? null : String(row.error),
  queuedCount: Math.max(0, Math.trunc(Number(row.queued_count ?? 0))),
  parentThreadId: row.parent_thread_id == null ? null : String(row.parent_thread_id),
  branchedFromMessageId:
    row.branched_from_message_id == null ? null : String(row.branched_from_message_id),
  createdAt: String(row.created_at),
  updatedAt: String(row.updated_at),
  closedAt: row.closed_at == null ? null : String(row.closed_at),
});

const rowToMessage = (row: Record<string, unknown>): OpenBotAgentTaskMessage => {
  const attachmentIds = parseAttachmentIds(row.attachment_ids_json);
  return {
    id: String(row.id),
    role: toRole(row.role),
    text: String(row.text),
    createdAt: String(row.created_at),
    ...(attachmentIds.length > 0 ? { attachmentIds } : {}),
  };
};

const parseArchiveCursor = (
  cursor: string | null | undefined,
): { readonly closedAt: string; readonly id: string } | null => {
  if (!cursor) return null;
  const sep = cursor.indexOf("|");
  if (sep <= 0 || sep >= cursor.length - 1) return null;
  const closedAt = cursor.slice(0, sep);
  const id = cursor.slice(sep + 1);
  if (!closedAt || !id) return null;
  return { closedAt, id };
};

const formatArchiveCursor = (task: OpenBotAgentTask): string =>
  `${task.closedAt ?? task.updatedAt}|${task.id}`;

export const makeBotAgentTasks = Effect.fn("OpenBot.agentTasks")(function* (
  database: OpenBotDatabase,
  hooks: BotAgentTasksHooks,
) {
  const random = yield* SecureRandom.SecureRandom;
  const db = database.connection;
  db.exec(SCHEMA);

  const lock = Semaphore.makeUnsafe(1);
  const listeners = new Set<(event: BotAgentTaskEvent) => void>();
  const latestDeliveryByTask = new Map<
    string,
    { readonly deliveryId: string; readonly messageId?: string }
  >();
  let assistantMsgSeq = 0;

  const nowIso = (): Effect.Effect<string> =>
    hooks.now
      ? Effect.sync(() => DateTime.formatIso(DateTime.makeUnsafe(hooks.now!())))
      : DateTime.now.pipe(Effect.map(DateTime.formatIso));

  const nowIsoSync = (): string =>
    DateTime.formatIso(
      DateTime.makeUnsafe(hooks.now ? hooks.now() : DateTime.toEpochMillis(DateTime.nowUnsafe())),
    );

  const emit = (type: BotAgentTaskEventType, task: OpenBotAgentTask): void => {
    const event: BotAgentTaskEvent = { type, task };
    hooks.onTaskEvent?.(event);
    for (const listener of listeners) {
      try {
        listener(event);
      } catch {
        // Listener errors must never disrupt task state updates.
      }
    }
    hooks.changed();
  };

  const stmtGetById = db.prepare("SELECT * FROM t3_openbot_agent_tasks WHERE id = ?");
  const stmtGetByThread = db.prepare("SELECT * FROM t3_openbot_agent_tasks WHERE thread_id = ?");
  const stmtListActive = db.prepare(
    "SELECT * FROM t3_openbot_agent_tasks WHERE state <> 'closed' ORDER BY updated_at DESC, id DESC",
  );
  const stmtArchivedCount = db.prepare(
    "SELECT COUNT(*) AS count FROM t3_openbot_agent_tasks WHERE state = 'closed'",
  );
  const stmtInsertTask = db.prepare(
    `INSERT INTO t3_openbot_agent_tasks (
       id, agent_id, thread_id, origin, title, state, outcome, active_turn_id, progress, error,
       queued_count, parent_thread_id, branched_from_message_id, created_at, updated_at, closed_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const stmtMaxSeq = db.prepare(
    "SELECT COALESCE(MAX(seq), 0) AS max_seq FROM t3_openbot_agent_task_messages WHERE task_id = ?",
  );
  const stmtInsertMessage = db.prepare(
    `INSERT INTO t3_openbot_agent_task_messages (
       id, task_id, thread_id, role, text, attachment_ids_json, created_at, seq
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const stmtMessagesByTask = db.prepare(
    "SELECT * FROM t3_openbot_agent_task_messages WHERE task_id = ? ORDER BY seq ASC, rowid ASC",
  );
  const stmtMessagesByThread = db.prepare(
    "SELECT * FROM t3_openbot_agent_task_messages WHERE thread_id = ? ORDER BY seq ASC, rowid ASC",
  );

  const get = (taskId: string): OpenBotAgentTask | null => {
    const row = stmtGetById.get(taskId) as Record<string, unknown> | undefined;
    return row ? rowToTask(row) : null;
  };

  const getByThreadId = (threadId: string): OpenBotAgentTask | null => {
    const row = stmtGetByThread.get(threadId) as Record<string, unknown> | undefined;
    return row ? rowToTask(row) : null;
  };

  const messages = (taskId: string): ReadonlyArray<OpenBotAgentTaskMessage> =>
    (stmtMessagesByTask.all(taskId) as Array<Record<string, unknown>>).map(rowToMessage);

  const messagesByThread = (threadId: string): ReadonlyArray<OpenBotAgentTaskMessage> =>
    (stmtMessagesByThread.all(threadId) as Array<Record<string, unknown>>).map(rowToMessage);

  const snapshot = (): OpenBotAgentTasksSnapshot => {
    const tasks = (stmtListActive.all() as Array<Record<string, unknown>>).map(rowToTask);
    const countRow = stmtArchivedCount.get() as { count?: unknown } | undefined;
    return {
      tasks,
      archivedCount: Math.max(0, Math.trunc(Number(countRow?.count ?? 0))),
    };
  };

  const appendMessageSync = (input: {
    readonly id: string;
    readonly taskId: string;
    readonly threadId: string;
    readonly role: OpenBotAgentTaskMessage["role"];
    readonly text: string;
    readonly attachmentIds?: ReadonlyArray<string>;
    readonly createdAt: string;
  }): OpenBotAgentTaskMessage => {
    const seqRow = stmtMaxSeq.get(input.taskId) as { max_seq?: unknown } | undefined;
    const nextSeq = Math.trunc(Number(seqRow?.max_seq ?? 0)) + 1;
    const attachmentIds = input.attachmentIds ? [...input.attachmentIds] : [];
    stmtInsertMessage.run(
      input.id,
      input.taskId,
      input.threadId,
      input.role,
      input.text,
      encodeJsonUnknown(attachmentIds),
      input.createdAt,
      nextSeq,
    );
    return {
      id: input.id,
      role: input.role,
      text: input.text,
      createdAt: input.createdAt,
      ...(attachmentIds.length > 0 ? { attachmentIds } : {}),
    };
  };

  const requireTaskForAgent = (
    agentId: string,
    taskId: string,
  ): Effect.Effect<OpenBotAgentTask, OpenBotChannelError> =>
    Effect.sync(() => get(taskId)).pipe(
      Effect.filterOrFail(
        (task): task is OpenBotAgentTask => task !== null && task.agentId === agentId,
        () => notFound("Agent task not found."),
      ),
    );

  const ensureAgentExists = (agentId: string): Effect.Effect<void, OpenBotChannelError> => {
    if (hooks.agentExists && !hooks.agentExists(agentId)) {
      return Effect.fail(notFound("Unknown bot for agent task."));
    }
    return Effect.void;
  };

  const triggerTurn = Effect.fn("OpenBot.agentTasksTriggerTurn")(function* (input: {
    readonly agentId: string;
    readonly taskId: string;
    readonly threadId: string;
    readonly text: string;
    readonly attachmentDraftIds: ReadonlyArray<string>;
  }) {
    if (!hooks.enqueueTurn) return undefined;
    const result = yield* hooks.enqueueTurn(input);
    if (result.deliveryId) {
      latestDeliveryByTask.set(input.taskId, {
        deliveryId: result.deliveryId,
        ...(result.messageId ? { messageId: result.messageId } : {}),
      });
    }
    return result;
  });

  const action = Effect.fn("OpenBot.agentTasksAction")(function* (
    input: OpenBotAgentTaskAction,
  ): Effect.fn.Return<OpenBotAgentTaskResult, OpenBotChannelError> {
    return yield* lock.withPermit(
      Effect.gen(function* () {
        switch (input._tag) {
          case "start": {
            yield* ensureAgentExists(input.agentId);
            const title = input.title.trim();
            const brief = input.brief.trim();
            if (!title) return yield* refused("Task title cannot be empty.");
            if (!brief) return yield* refused("Task brief cannot be empty.");

            const taskId = yield* random.uuidV4();
            const msgId = yield* random.uuidV4();
            const threadId = `openbot:task:${taskId}`;
            const now = yield* nowIso();
            const origin: OpenBotAgentTaskOrigin = input.origin ?? "user";
            const attachmentDraftIds = input.attachmentDraftIds ?? [];

            stmtInsertTask.run(
              taskId,
              input.agentId,
              threadId,
              origin,
              title,
              "queued",
              null,
              null,
              null,
              null,
              1,
              null,
              null,
              now,
              now,
              null,
            );
            appendMessageSync({
              id: msgId,
              taskId,
              threadId,
              role: "user",
              text: brief,
              attachmentIds: attachmentDraftIds,
              createdAt: now,
            });

            const enqueued = yield* triggerTurn({
              agentId: input.agentId,
              taskId,
              threadId,
              text: brief,
              attachmentDraftIds,
            }).pipe(
              Effect.tapError((error) =>
                Effect.sync(() => {
                  const errNow = nowIsoSync();
                  db.prepare(
                    `UPDATE t3_openbot_agent_tasks
                        SET state = 'idle', outcome = 'failed', error = ?, queued_count = 0, updated_at = ?
                      WHERE id = ?`,
                  ).run(error.message, errNow, taskId);
                  const failedTask = get(taskId);
                  if (failedTask) emit("completed", failedTask);
                }),
              ),
            );

            if (enqueued?.turnId) {
              db.prepare(
                `UPDATE t3_openbot_agent_tasks
                    SET state = 'running', active_turn_id = ?, updated_at = ?
                  WHERE id = ?`,
              ).run(enqueued.turnId, yield* nowIso(), taskId);
            }

            const task = get(taskId)!;
            emit("started", task);
            return { _tag: "task" as const, task };
          }

          case "message": {
            const existing = yield* requireTaskForAgent(input.agentId, input.taskId);
            if (existing.state === "closed") {
              return yield* refused("This task is closed. Reopen it before sending a message.");
            }
            const text = input.text.trim();
            if (!text) return yield* refused("Message text cannot be empty.");

            const msgId = yield* random.uuidV4();
            const now = yield* nowIso();
            const attachmentDraftIds = input.attachmentDraftIds ?? [];
            appendMessageSync({
              id: msgId,
              taskId: existing.id,
              threadId: existing.threadId,
              role: "user",
              text,
              attachmentIds: attachmentDraftIds,
              createdAt: now,
            });

            const nextState: OpenBotAgentTaskState =
              existing.state === "running" ? "running" : "queued";
            const nextQueuedCount = existing.queuedCount + 1;
            db.prepare(
              `UPDATE t3_openbot_agent_tasks
                  SET state = ?, outcome = NULL, error = NULL, queued_count = ?, updated_at = ?
                WHERE id = ?`,
            ).run(nextState, nextQueuedCount, now, existing.id);

            const enqueued = yield* triggerTurn({
              agentId: existing.agentId,
              taskId: existing.id,
              threadId: existing.threadId,
              text,
              attachmentDraftIds,
            });
            if (enqueued?.turnId && !existing.activeTurnId) {
              db.prepare(
                `UPDATE t3_openbot_agent_tasks
                    SET state = 'running', active_turn_id = ?, updated_at = ?
                  WHERE id = ?`,
              ).run(enqueued.turnId, yield* nowIso(), existing.id);
            }

            const updated = get(existing.id)!;
            emit("messaged", updated);
            return { _tag: "task" as const, task: updated };
          }

          case "stop": {
            const existing = yield* requireTaskForAgent(input.agentId, input.taskId);
            if (existing.state === "closed") {
              return { _tag: "task" as const, task: existing };
            }
            if (hooks.stopTurn && (existing.state === "running" || existing.state === "queued")) {
              yield* hooks
                .stopTurn({
                  agentId: existing.agentId,
                  taskId: existing.id,
                  turnId: existing.activeTurnId,
                })
                .pipe(Effect.ignore);
            }
            const now = yield* nowIso();
            db.prepare(
              `UPDATE t3_openbot_agent_tasks
                  SET state = 'idle', outcome = 'interrupted', active_turn_id = NULL,
                      progress = NULL, queued_count = 0, updated_at = ?
                WHERE id = ?`,
            ).run(now, existing.id);
            const updated = get(existing.id)!;
            emit("stopped", updated);
            return { _tag: "task" as const, task: updated };
          }

          case "close": {
            const existing = yield* requireTaskForAgent(input.agentId, input.taskId);
            if (existing.state === "closed") {
              return { _tag: "task" as const, task: existing };
            }
            if (hooks.stopTurn && (existing.state === "running" || existing.state === "queued")) {
              yield* hooks
                .stopTurn({
                  agentId: existing.agentId,
                  taskId: existing.id,
                  turnId: existing.activeTurnId,
                })
                .pipe(Effect.ignore);
            }
            const now = yield* nowIso();
            db.prepare(
              `UPDATE t3_openbot_agent_tasks
                  SET state = 'closed', active_turn_id = NULL, progress = NULL,
                      queued_count = 0, updated_at = ?, closed_at = ?
                WHERE id = ?`,
            ).run(now, now, existing.id);
            const updated = get(existing.id)!;
            emit("closed", updated);
            return { _tag: "task" as const, task: updated };
          }

          case "reopen": {
            const existing = yield* requireTaskForAgent(input.agentId, input.taskId);
            if (existing.state !== "closed") {
              return { _tag: "task" as const, task: existing };
            }
            const now = yield* nowIso();
            db.prepare(
              `UPDATE t3_openbot_agent_tasks
                  SET state = 'idle', error = NULL, closed_at = NULL, updated_at = ?
                WHERE id = ?`,
            ).run(now, existing.id);
            const updated = get(existing.id)!;
            emit("reopened", updated);
            return { _tag: "task" as const, task: updated };
          }

          case "branch": {
            yield* ensureAgentExists(input.agentId);
            let sourceMessages: ReadonlyArray<OpenBotAgentTaskMessage> = messagesByThread(
              input.sourceThreadId,
            );
            if (sourceMessages.length === 0 && hooks.readSourceThreadMessages) {
              sourceMessages = yield* hooks.readSourceThreadMessages(
                input.sourceThreadId,
                input.agentId,
              );
            }
            const cutIndex = sourceMessages.findIndex((msg) => msg.id === input.messageId);
            if (cutIndex < 0) {
              return yield* notFound("Source message not found for branch.");
            }
            const prefix = sourceMessages.slice(0, cutIndex + 1);
            const brief = input.brief?.trim() ?? "";
            const sourceTask = getByThreadId(input.sourceThreadId);
            const fallbackTitle = sourceTask ? `${sourceTask.title} (branch)` : "Branched task";
            const title = (input.title?.trim() || fallbackTitle).slice(0, 240);

            const taskId = yield* random.uuidV4();
            const threadId = `openbot:task:${taskId}`;
            const now = yield* nowIso();
            const initialState: OpenBotAgentTaskState = brief.length > 0 ? "queued" : "idle";
            const initialQueuedCount = brief.length > 0 ? 1 : 0;

            stmtInsertTask.run(
              taskId,
              input.agentId,
              threadId,
              "branch",
              title,
              initialState,
              null,
              null,
              null,
              null,
              initialQueuedCount,
              input.sourceThreadId,
              input.messageId,
              now,
              now,
              null,
            );

            for (const item of prefix) {
              const copyId = yield* random.uuidV4();
              appendMessageSync({
                id: copyId,
                taskId,
                threadId,
                role: item.role,
                text: item.text,
                ...(item.attachmentIds ? { attachmentIds: item.attachmentIds } : {}),
                createdAt: item.createdAt,
              });
            }

            if (brief.length > 0) {
              const briefMsgId = yield* random.uuidV4();
              appendMessageSync({
                id: briefMsgId,
                taskId,
                threadId,
                role: "user",
                text: brief,
                createdAt: now,
              });
              const enqueued = yield* triggerTurn({
                agentId: input.agentId,
                taskId,
                threadId,
                text: brief,
                attachmentDraftIds: [],
              });
              if (enqueued?.turnId) {
                db.prepare(
                  `UPDATE t3_openbot_agent_tasks
                      SET state = 'running', active_turn_id = ?, updated_at = ?
                    WHERE id = ?`,
                ).run(enqueued.turnId, yield* nowIso(), taskId);
              }
            }

            const task = get(taskId)!;
            emit("branched", task);
            return { _tag: "task" as const, task };
          }

          case "listArchived": {
            const limit = Math.max(1, Math.min(100, input.limit ?? 25));
            const cursor = parseArchiveCursor(input.cursor);
            const where: string[] = ["state = 'closed'"];
            const countWhere: string[] = ["state = 'closed'"];
            const params: Array<string | number> = [];
            const countParams: Array<string | number> = [];

            if (input.agentId) {
              where.push("agent_id = ?");
              countWhere.push("agent_id = ?");
              params.push(input.agentId);
              countParams.push(input.agentId);
            }
            if (cursor) {
              where.push("(closed_at < ? OR (closed_at = ? AND id < ?))");
              params.push(cursor.closedAt, cursor.closedAt, cursor.id);
            }

            const totalRow = db
              .prepare(
                `SELECT COUNT(*) AS total FROM t3_openbot_agent_tasks WHERE ${countWhere.join(" AND ")}`,
              )
              .get(...countParams) as { total?: unknown } | undefined;
            const total = Math.max(0, Math.trunc(Number(totalRow?.total ?? 0)));

            const rows = db
              .prepare(
                `SELECT * FROM t3_openbot_agent_tasks
                  WHERE ${where.join(" AND ")}
                  ORDER BY closed_at DESC, id DESC
                  LIMIT ?`,
              )
              .all(...params, limit + 1) as Array<Record<string, unknown>>;

            const hasMore = rows.length > limit;
            const slice = hasMore ? rows.slice(0, limit) : rows;
            const tasks = slice.map(rowToTask);
            const last = tasks.at(-1);
            const nextCursor = hasMore && last ? formatArchiveCursor(last) : null;
            return {
              _tag: "archivedPage" as const,
              tasks,
              nextCursor,
              total,
            };
          }

          case "threadMessages": {
            const existing = yield* requireTaskForAgent(input.agentId, input.taskId);
            return {
              _tag: "messages" as const,
              taskId: existing.id,
              threadId: existing.threadId,
              messages: [...messages(existing.id)],
            };
          }
        }
      }),
    );
  });

  const recordAssistantMessage = (
    taskId: string,
    text: string,
    turnId?: string | null,
  ): OpenBotAgentTaskMessage | null => {
    const existing = get(taskId);
    if (!existing) return null;
    const now = nowIsoSync();
    let msg: OpenBotAgentTaskMessage;
    if (turnId) {
      const id = `assistant:${turnId}`;
      const existingRow = db
        .prepare("SELECT * FROM t3_openbot_agent_task_messages WHERE id = ? AND task_id = ?")
        .get(id, existing.id) as Record<string, unknown> | undefined;
      if (existingRow) {
        db.prepare("UPDATE t3_openbot_agent_task_messages SET text = ? WHERE id = ?").run(text, id);
        msg = {
          ...rowToMessage(existingRow),
          text,
        };
      } else {
        msg = appendMessageSync({
          id,
          taskId: existing.id,
          threadId: existing.threadId,
          role: "assistant",
          text,
          createdAt: now,
        });
      }
    } else {
      const id = `msg-${taskId}-${DateTime.toEpochMillis(DateTime.nowUnsafe())}-${++assistantMsgSeq}`;
      msg = appendMessageSync({
        id,
        taskId: existing.id,
        threadId: existing.threadId,
        role: "assistant",
        text,
        createdAt: now,
      });
    }
    db.prepare(
      `UPDATE t3_openbot_agent_tasks
          SET active_turn_id = COALESCE(?, active_turn_id), updated_at = ?
        WHERE id = ?`,
    ).run(turnId ?? null, now, existing.id);
    const updated = get(existing.id);
    if (updated) emit("progress", updated);
    return msg;
  };

  const updateProgress = (taskId: string, progress: string | null): OpenBotAgentTask | null => {
    const existing = get(taskId);
    if (!existing || existing.state === "closed") return existing;
    const now = nowIsoSync();
    db.prepare(
      `UPDATE t3_openbot_agent_tasks
          SET progress = ?, updated_at = ?
        WHERE id = ?`,
    ).run(progress, now, existing.id);
    const updated = get(existing.id);
    if (updated) emit("progress", updated);
    return updated;
  };

  const markRunning = (
    taskId: string,
    turnId: string,
    progress?: string | null,
  ): OpenBotAgentTask | null => {
    const existing = get(taskId);
    if (!existing || existing.state === "closed") return existing;
    const now = nowIsoSync();
    const nextProgress = progress !== undefined ? progress : existing.progress;
    db.prepare(
      `UPDATE t3_openbot_agent_tasks
          SET state = 'running', active_turn_id = ?, progress = ?, error = NULL, updated_at = ?
        WHERE id = ?`,
    ).run(turnId, nextProgress, now, existing.id);
    const updated = get(existing.id);
    if (updated) emit("running", updated);
    return updated;
  };

  const markCompleted = (
    taskId: string,
    outcome: OpenBotAgentTaskOutcome,
    error?: string | null,
  ): OpenBotAgentTask | null => {
    const existing = get(taskId);
    if (!existing) return null;
    const now = nowIsoSync();
    const nextQueued = Math.max(0, existing.queuedCount - 1);
    const nextState: OpenBotAgentTaskState =
      existing.state === "closed" ? "closed" : nextQueued > 0 ? "queued" : "idle";
    const nextError =
      outcome === "failed" ? (error && error.trim().length > 0 ? error : "Task failed.") : null;
    db.prepare(
      `UPDATE t3_openbot_agent_tasks
          SET state = ?, outcome = ?, active_turn_id = NULL, progress = NULL,
              error = ?, queued_count = ?, updated_at = ?
        WHERE id = ?`,
    ).run(nextState, outcome, nextError, nextQueued, now, existing.id);
    const updated = get(existing.id);
    if (updated) emit("completed", updated);
    return updated;
  };

  const onEvent = (listener: (event: BotAgentTaskEvent) => void): (() => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };

  return {
    snapshot,
    get,
    getByThreadId,
    messages,
    latestDelivery: (taskId: string) => latestDeliveryByTask.get(taskId) ?? null,
    action,
    recordAssistantMessage,
    updateProgress,
    markRunning,
    markCompleted,
    onEvent,
  };
});

export type BotAgentTasks = Effect.Success<ReturnType<typeof makeBotAgentTasks>>;
