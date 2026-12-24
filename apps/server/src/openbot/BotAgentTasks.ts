import type {
  OpenBotAgentTask,
  OpenBotAgentTaskAction,
  OpenBotAgentTaskMessage,
  OpenBotAgentTaskOrigin,
  OpenBotAgentTaskOutcome,
  OpenBotAgentTaskReadState,
  OpenBotAgentTaskResult,
  OpenBotAgentTaskState,
  OpenBotAgentTasksSnapshot,
} from "@t3tools/contracts/openbotAgentTasks";
import { OpenBotChannelError } from "@t3tools/contracts/openbotChannels";
import { INPUT_LIMITS, type OpenBotDatabase } from "@t3tools/openbot-vendor";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

const parseJsonUnknown = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown));
const encodeJsonUnknown = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const refused = (message: string) => new OpenBotChannelError({ reason: "refused", message });
const notFound = (message: string) => new OpenBotChannelError({ reason: "not-found", message });

const AGENT_STARTED_UNFINISHED_TASKS = 8;
const AGENT_TASK_OPEN_LIMIT = INPUT_LIMITS.agentTasks;
const TASK_REPORT_ANSWER_LIMIT = 6_000;
const BRIEF_TURNS_KEPT = 200;

export type BotAgentTaskEventType =
  | "started"
  | "messaged"
  | "running"
  | "progress"
  | "completed"
  | "stopped"
  | "closed"
  | "reopened"
  | "branched"
  | "renamed"
  | "deleted";

export interface BotAgentTaskEvent {
  readonly type: BotAgentTaskEventType;
  readonly task: OpenBotAgentTask;
}

export interface BotAgentTaskHeldRequest {
  readonly requestId: string;
  readonly requesterAgentId: string;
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
    readonly replyToMessageId?: string | null;
    readonly idempotencyKey?: string;
    readonly senderKind?: "user" | "agent";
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
  readonly isSourceThreadBusy?: (threadId: string, agentId: string) => Effect.Effect<boolean>;
  readonly copyBranchAttachment?: (input: {
    readonly agentId: string;
    readonly targetThreadId: string;
    readonly attachmentId: string;
  }) => Effect.Effect<string | null>;
  readonly generateTitle?: (input: {
    readonly agentId: string;
    readonly taskId: string;
    readonly brief: string;
  }) => Effect.Effect<string | null>;
  readonly reportTaskToMainChat?: (input: {
    readonly task: OpenBotAgentTask;
    readonly turnId: string;
    readonly status: OpenBotAgentTaskOutcome;
    readonly answer: string;
    readonly direct: boolean;
    readonly heldRequestIds: ReadonlyArray<string>;
  }) => Effect.Effect<void>;
  readonly showTaskPages?: (input: {
    readonly task: OpenBotAgentTask;
    readonly turnId: string;
  }) => Effect.Effect<void>;
  readonly releaseHeldRequests?: (input: {
    readonly task: OpenBotAgentTask;
    readonly requestIds: ReadonlyArray<string>;
  }) => Effect.Effect<void>;
  readonly fork?: (work: Effect.Effect<void>) => void;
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

CREATE TABLE IF NOT EXISTS t3_openbot_agent_task_reads (
  member_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  task_id TEXT NOT NULL REFERENCES t3_openbot_agent_tasks(id) ON DELETE CASCADE,
  through_message_id TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY(member_id, task_id)
);
CREATE INDEX IF NOT EXISTS t3_openbot_agent_task_reads_member_agent_idx
  ON t3_openbot_agent_task_reads(member_id, agent_id);

CREATE TABLE IF NOT EXISTS t3_openbot_agent_task_held_requests (
  task_id TEXT NOT NULL REFERENCES t3_openbot_agent_tasks(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL,
  request_id TEXT NOT NULL,
  requester_agent_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY(task_id, request_id)
);

CREATE TABLE IF NOT EXISTS t3_openbot_agent_task_idempotency (
  key TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  created_at TEXT NOT NULL
);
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

const deriveAutoTitle = (text: string): string => {
  const firstLine =
    text
      .split(/\r?\n/u)
      .map((line) => line.replace(/\s+/gu, " ").trim())
      .find((line) => line.length > 0) ?? "";
  return firstLine.slice(0, INPUT_LIMITS.agentTaskTitle).trim();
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
  ...(Number(row.naming ?? 0) === 1 ? { naming: true } : {}),
  createdAt: String(row.created_at),
  updatedAt: String(row.updated_at),
  closedAt: row.closed_at == null ? null : String(row.closed_at),
});

const rowToMessage = (row: Record<string, unknown>): OpenBotAgentTaskMessage => {
  const attachmentIds = parseAttachmentIds(row.attachment_ids_json);
  const replyToMessageId = row.reply_to_message_id == null ? null : String(row.reply_to_message_id);
  return {
    id: String(row.id),
    role: toRole(row.role),
    text: String(row.text),
    createdAt: String(row.created_at),
    ...(attachmentIds.length > 0 ? { attachmentIds } : {}),
    ...(replyToMessageId !== null ? { replyToMessageId } : {}),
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

  const ensureColumn = (table: string, column: string, definition: string) => {
    const existing = db
      .prepare(`SELECT 1 FROM pragma_table_info('${table}') WHERE name = ?`)
      .get(column);
    if (!existing) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    }
  };
  ensureColumn("t3_openbot_agent_tasks", "title_source", "TEXT NOT NULL DEFAULT 'user'");
  ensureColumn("t3_openbot_agent_tasks", "naming", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn("t3_openbot_agent_tasks", "branch_request_id", "TEXT");
  ensureColumn("t3_openbot_agent_task_messages", "reply_to_message_id", "TEXT");
  db.exec(
    `CREATE INDEX IF NOT EXISTS t3_openbot_agent_tasks_branch_req_idx
       ON t3_openbot_agent_tasks(agent_id, branch_request_id)
       WHERE branch_request_id IS NOT NULL`,
  );

  const lock = Semaphore.makeUnsafe(1);
  const listeners = new Set<(event: BotAgentTaskEvent) => void>();
  const latestDeliveryByTask = new Map<
    string,
    { readonly deliveryId: string; readonly messageId?: string }
  >();
  const briefTurns = new Map<string, string>();
  const reportedTurns = new Set<string>();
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
  const stmtGetByBranchRequest = db.prepare(
    "SELECT * FROM t3_openbot_agent_tasks WHERE agent_id = ? AND branch_request_id = ?",
  );
  const stmtListActive = db.prepare(
    "SELECT * FROM t3_openbot_agent_tasks WHERE state <> 'closed' ORDER BY updated_at DESC, id DESC",
  );
  const stmtListOpenForAgent = db.prepare(
    "SELECT * FROM t3_openbot_agent_tasks WHERE agent_id = ? AND state <> 'closed' ORDER BY updated_at ASC, id ASC",
  );
  const stmtArchivedCount = db.prepare(
    "SELECT COUNT(*) AS count FROM t3_openbot_agent_tasks WHERE state = 'closed'",
  );
  const stmtInsertTask = db.prepare(
    `INSERT INTO t3_openbot_agent_tasks (
       id, agent_id, thread_id, origin, title, title_source, naming, branch_request_id,
       state, outcome, active_turn_id, progress, error,
       queued_count, parent_thread_id, branched_from_message_id, created_at, updated_at, closed_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const stmtMaxSeq = db.prepare(
    "SELECT COALESCE(MAX(seq), 0) AS max_seq FROM t3_openbot_agent_task_messages WHERE task_id = ?",
  );
  const stmtInsertMessage = db.prepare(
    `INSERT INTO t3_openbot_agent_task_messages (
       id, task_id, thread_id, role, text, attachment_ids_json, reply_to_message_id, created_at, seq
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const stmtMessagesByTask = db.prepare(
    "SELECT * FROM t3_openbot_agent_task_messages WHERE task_id = ? ORDER BY seq ASC, rowid ASC",
  );
  const stmtMessagesByThread = db.prepare(
    "SELECT * FROM t3_openbot_agent_task_messages WHERE thread_id = ? ORDER BY seq ASC, rowid ASC",
  );
  const stmtHeldRequests = db.prepare(
    "SELECT request_id, requester_agent_id FROM t3_openbot_agent_task_held_requests WHERE task_id = ? ORDER BY rowid ASC",
  );
  const stmtInsertHeldRequest = db.prepare(
    `INSERT OR IGNORE INTO t3_openbot_agent_task_held_requests (
       task_id, agent_id, request_id, requester_agent_id, created_at
     ) VALUES (?, ?, ?, ?, ?)`,
  );
  const stmtClearHeldRequests = db.prepare(
    "DELETE FROM t3_openbot_agent_task_held_requests WHERE task_id = ?",
  );
  const stmtGetIdempotency = db.prepare(
    "SELECT task_id FROM t3_openbot_agent_task_idempotency WHERE key = ?",
  );
  const stmtPutIdempotency = db.prepare(
    "INSERT OR REPLACE INTO t3_openbot_agent_task_idempotency (key, task_id, created_at) VALUES (?, ?, ?)",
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

  const heldRequestIdsForTask = (taskId: string): string[] =>
    (stmtHeldRequests.all(taskId) as Array<{ request_id?: unknown }>)
      .map((row) => String(row.request_id ?? ""))
      .filter((id) => id.length > 0);

  const recordHeldRequests = (
    taskId: string,
    agentId: string,
    requests: ReadonlyArray<BotAgentTaskHeldRequest>,
    createdAt: string,
  ): void => {
    for (const req of requests) {
      if (!req.requestId.trim()) continue;
      stmtInsertHeldRequest.run(taskId, agentId, req.requestId, req.requesterAgentId, createdAt);
    }
  };

  const releaseHeldRequestsForTask = Effect.fn("OpenBot.agentTasksReleaseHeld")(function* (
    task: OpenBotAgentTask,
  ) {
    const requestIds = heldRequestIdsForTask(task.id);
    if (requestIds.length === 0) return;
    stmtClearHeldRequests.run(task.id);
    if (hooks.releaseHeldRequests) {
      yield* hooks.releaseHeldRequests({ task, requestIds }).pipe(Effect.ignore);
    }
  });

  const recordBriefTurn = (taskId: string, turnId: string): void => {
    briefTurns.delete(taskId);
    briefTurns.set(taskId, turnId);
    if (briefTurns.size > BRIEF_TURNS_KEPT) {
      const oldest = briefTurns.keys().next().value;
      if (oldest !== undefined) briefTurns.delete(oldest);
    }
  };

  const briefedWithOtherTasks = (taskId: string): boolean => {
    const turnId = briefTurns.get(taskId);
    if (turnId === undefined) return false;
    for (const [otherId, otherTurnId] of briefTurns) {
      if (otherId !== taskId && otherTurnId === turnId) return true;
    }
    return false;
  };

  const snapshot = (): OpenBotAgentTasksSnapshot => {
    const tasks = (stmtListActive.all() as Array<Record<string, unknown>>).map(rowToTask);
    const countRow = stmtArchivedCount.get() as { count?: unknown } | undefined;
    return {
      tasks,
      archivedCount: Math.max(0, Math.trunc(Number(countRow?.count ?? 0))),
    };
  };

  const snapshotForAgents = (
    visibleAgentIds: ReadonlySet<string> | null,
    readOnly?: boolean,
  ): OpenBotAgentTasksSnapshot => {
    if (visibleAgentIds === null) {
      const base = snapshot();
      return readOnly ? { ...base, readOnly: true } : base;
    }
    const allActive = (stmtListActive.all() as Array<Record<string, unknown>>)
      .map(rowToTask)
      .filter((task) => visibleAgentIds.has(task.agentId));
    if (visibleAgentIds.size === 0) {
      return { tasks: [], archivedCount: 0, ...(readOnly ? { readOnly: true } : {}) };
    }
    const ids = [...visibleAgentIds];
    const placeholders = ids.map(() => "?").join(", ");
    const countRow = db
      .prepare(
        `SELECT COUNT(*) AS count FROM t3_openbot_agent_tasks WHERE state = 'closed' AND agent_id IN (${placeholders})`,
      )
      .get(...ids) as { count?: unknown } | undefined;
    return {
      tasks: allActive,
      archivedCount: Math.max(0, Math.trunc(Number(countRow?.count ?? 0))),
      ...(readOnly ? { readOnly: true } : {}),
    };
  };

  const appendMessageSync = (input: {
    readonly id: string;
    readonly taskId: string;
    readonly threadId: string;
    readonly role: OpenBotAgentTaskMessage["role"];
    readonly text: string;
    readonly attachmentIds?: ReadonlyArray<string>;
    readonly replyToMessageId?: string | null;
    readonly createdAt: string;
  }): OpenBotAgentTaskMessage => {
    const seqRow = stmtMaxSeq.get(input.taskId) as { max_seq?: unknown } | undefined;
    const nextSeq = Math.trunc(Number(seqRow?.max_seq ?? 0)) + 1;
    const attachmentIds = input.attachmentIds ? [...input.attachmentIds] : [];
    const replyToMessageId = input.replyToMessageId ?? null;
    stmtInsertMessage.run(
      input.id,
      input.taskId,
      input.threadId,
      input.role,
      input.text,
      encodeJsonUnknown(attachmentIds),
      replyToMessageId,
      input.createdAt,
      nextSeq,
    );
    return {
      id: input.id,
      role: input.role,
      text: input.text,
      createdAt: input.createdAt,
      ...(attachmentIds.length > 0 ? { attachmentIds } : {}),
      ...(replyToMessageId !== null ? { replyToMessageId } : {}),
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

  const unfinishedTasksForAgent = (agentId: string): number => {
    const row = db
      .prepare(
        "SELECT COUNT(*) AS count FROM t3_openbot_agent_tasks WHERE agent_id = ? AND state IN ('running', 'queued')",
      )
      .get(agentId) as { count?: unknown } | undefined;
    return Math.max(0, Math.trunc(Number(row?.count ?? 0)));
  };

  const ensureOpenRoom = Effect.fn("OpenBot.agentTasksEnsureRoom")(function* (
    agentId: string,
    keptThreadId: string | null = null,
  ) {
    const open = (stmtListOpenForAgent.all(agentId) as Array<Record<string, unknown>>).map(
      rowToTask,
    );
    const toFree = open.length + 1 - AGENT_TASK_OPEN_LIMIT;
    if (toFree <= 0) return;
    const idleCandidates = open.filter(
      (task) =>
        task.state === "idle" &&
        task.threadId !== keptThreadId &&
        heldRequestIdsForTask(task.id).length === 0,
    );
    if (idleCandidates.length < toFree) {
      return yield* refused(
        `Open task limit reached (max ${AGENT_TASK_OPEN_LIMIT}). Close or archive an existing task first.`,
      );
    }
    const now = yield* nowIso();
    for (const candidate of idleCandidates.slice(0, toFree)) {
      db.prepare(
        `UPDATE t3_openbot_agent_tasks
            SET state = 'closed', active_turn_id = NULL, progress = NULL,
                queued_count = 0, updated_at = ?, closed_at = ?
          WHERE id = ?`,
      ).run(now, now, candidate.id);
      const archived = get(candidate.id);
      if (archived) {
        yield* releaseHeldRequestsForTask(archived);
        emit("closed", archived);
      }
    }
  });

  const computeReadState = (memberId: string, taskId: string): OpenBotAgentTaskReadState => {
    const cursorRow = db
      .prepare(
        "SELECT through_message_id FROM t3_openbot_agent_task_reads WHERE member_id = ? AND task_id = ?",
      )
      .get(memberId, taskId) as { through_message_id?: unknown } | undefined;
    const throughMessageId =
      cursorRow?.through_message_id == null ? null : String(cursorRow.through_message_id);
    let cursorSeq = 0;
    if (throughMessageId !== null) {
      const seqRow = db
        .prepare("SELECT seq FROM t3_openbot_agent_task_messages WHERE task_id = ? AND id = ?")
        .get(taskId, throughMessageId) as { seq?: unknown } | undefined;
      if (seqRow?.seq != null) {
        cursorSeq = Math.trunc(Number(seqRow.seq));
      }
    }
    const unreadRow = db
      .prepare(
        `SELECT COUNT(*) AS count FROM t3_openbot_agent_task_messages
          WHERE task_id = ? AND seq > ? AND role = 'assistant'`,
      )
      .get(taskId, cursorSeq) as { count?: unknown } | undefined;
    return {
      taskId,
      throughMessageId,
      unreadCount: Math.max(0, Math.trunc(Number(unreadRow?.count ?? 0))),
    };
  };

  const listReadsForAgent = (memberId: string, agentId: string): OpenBotAgentTaskReadState[] => {
    const open = (stmtListOpenForAgent.all(agentId) as Array<Record<string, unknown>>).map(
      rowToTask,
    );
    return open.map((task) => computeReadState(memberId, task.id));
  };

  const triggerTurn = Effect.fn("OpenBot.agentTasksTriggerTurn")(function* (input: {
    readonly agentId: string;
    readonly taskId: string;
    readonly threadId: string;
    readonly text: string;
    readonly attachmentDraftIds: ReadonlyArray<string>;
    readonly replyToMessageId?: string | null;
    readonly idempotencyKey?: string;
    readonly senderKind?: "user" | "agent";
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

  const scheduleAutoNaming = (task: OpenBotAgentTask, brief: string): void => {
    if (!hooks.generateTitle || !hooks.fork) return;
    const generate = hooks.generateTitle;
    hooks.fork(
      generate({ agentId: task.agentId, taskId: task.id, brief }).pipe(
        Effect.tap((generated) =>
          Effect.sync(() => {
            const row = stmtGetById.get(task.id) as Record<string, unknown> | undefined;
            if (!row) return;
            const trimmed = generated ? deriveAutoTitle(generated) : "";
            const keepUserTitle = String(row.title_source ?? "user") === "user";
            const nextTitle = !keepUserTitle && trimmed.length > 0 ? trimmed : String(row.title);
            db.prepare(
              `UPDATE t3_openbot_agent_tasks
                  SET title = ?, naming = 0, updated_at = ?
                WHERE id = ?`,
            ).run(nextTitle, nowIsoSync(), task.id);
            const updated = get(task.id);
            if (updated) emit("renamed", updated);
          }),
        ),
        Effect.catchCause(() =>
          Effect.sync(() => {
            db.prepare("UPDATE t3_openbot_agent_tasks SET naming = 0 WHERE id = ?").run(task.id);
            const updated = get(task.id);
            if (updated) emit("renamed", updated);
          }),
        ),
      ),
    );
  };

  const runStart = Effect.fn("OpenBot.agentTasksRunStart")(function* (input: {
    readonly agentId: string;
    readonly title?: string | undefined;
    readonly brief: string;
    readonly origin: OpenBotAgentTaskOrigin;
    readonly attachmentDraftIds: ReadonlyArray<string>;
    readonly idempotencyKey?: string | undefined;
    readonly heldRequests?: ReadonlyArray<BotAgentTaskHeldRequest> | undefined;
    readonly briefTurnId?: string | undefined;
  }): Effect.fn.Return<OpenBotAgentTask, OpenBotChannelError> {
    yield* ensureAgentExists(input.agentId);
    if (input.idempotencyKey) {
      const existingKeyRow = stmtGetIdempotency.get(input.idempotencyKey) as
        | { task_id?: unknown }
        | undefined;
      if (existingKeyRow?.task_id) {
        const existingTask = get(String(existingKeyRow.task_id));
        if (existingTask) return existingTask;
      }
    }
    const brief = input.brief.trim();
    if (!brief) return yield* refused("Task brief cannot be empty.");
    const explicitTitle = input.title?.trim() ?? "";
    const autoNamed = explicitTitle.length === 0;
    const title = explicitTitle || deriveAutoTitle(brief);
    if (!title) return yield* refused("Task title cannot be empty.");

    if (
      input.origin === "agent" &&
      unfinishedTasksForAgent(input.agentId) >= AGENT_STARTED_UNFINISHED_TASKS
    ) {
      return yield* refused(
        `Too many unfinished tasks (max ${AGENT_STARTED_UNFINISHED_TASKS}). Wait for existing tasks to finish or close them first.`,
      );
    }

    yield* ensureOpenRoom(input.agentId);

    const taskId = yield* random.uuidV4();
    const msgId = yield* random.uuidV4();
    const threadId = `openbot:task:${taskId}`;
    const now = yield* nowIso();
    const titleSource = autoNamed ? "auto" : input.origin === "agent" ? "agent" : "user";
    const willAutoName = autoNamed && Boolean(hooks.generateTitle && hooks.fork);

    stmtInsertTask.run(
      taskId,
      input.agentId,
      threadId,
      input.origin,
      title,
      titleSource,
      willAutoName ? 1 : 0,
      null,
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
      attachmentIds: input.attachmentDraftIds,
      createdAt: now,
    });
    if (input.heldRequests && input.heldRequests.length > 0) {
      recordHeldRequests(taskId, input.agentId, input.heldRequests, now);
    }

    const enqueued = yield* triggerTurn({
      agentId: input.agentId,
      taskId,
      threadId,
      text: brief,
      attachmentDraftIds: input.attachmentDraftIds,
      ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
      senderKind: input.origin === "agent" ? "agent" : "user",
    }).pipe(
      Effect.tapError(() =>
        Effect.sync(() => {
          db.prepare("DELETE FROM t3_openbot_agent_tasks WHERE id = ?").run(taskId);
          latestDeliveryByTask.delete(taskId);
          briefTurns.delete(taskId);
        }),
      ),
    );

    if (input.idempotencyKey) {
      stmtPutIdempotency.run(input.idempotencyKey, taskId, now);
    }
    if (input.briefTurnId) {
      recordBriefTurn(taskId, input.briefTurnId);
    }
    if (enqueued?.turnId) {
      db.prepare(
        `UPDATE t3_openbot_agent_tasks
            SET state = 'running', active_turn_id = ?, updated_at = ?
          WHERE id = ?`,
      ).run(enqueued.turnId, yield* nowIso(), taskId);
    }

    const task = get(taskId)!;
    emit("started", task);
    if (willAutoName) {
      scheduleAutoNaming(task, brief);
    }
    return task;
  });

  const runMessage = Effect.fn("OpenBot.agentTasksRunMessage")(function* (input: {
    readonly agentId: string;
    readonly taskId: string;
    readonly text: string;
    readonly attachmentDraftIds: ReadonlyArray<string>;
    readonly replyToMessageId?: string | null | undefined;
    readonly idempotencyKey?: string | undefined;
    readonly senderKind?: "user" | "agent" | undefined;
    readonly briefTurnId?: string | undefined;
    readonly reopenIfClosed?: boolean | undefined;
  }): Effect.fn.Return<OpenBotAgentTask, OpenBotChannelError> {
    const existing = yield* requireTaskForAgent(input.agentId, input.taskId);
    if (input.idempotencyKey) {
      const existingKeyRow = stmtGetIdempotency.get(input.idempotencyKey) as
        | { task_id?: unknown }
        | undefined;
      if (existingKeyRow?.task_id === existing.id) {
        return existing;
      }
    }
    const text = input.text.trim();
    if (!text) return yield* refused("Message text cannot be empty.");

    const wasClosed = existing.state === "closed";
    if (wasClosed && !input.reopenIfClosed) {
      return yield* refused("This task is closed. Reopen it before sending a message.");
    }
    if (wasClosed) {
      yield* ensureOpenRoom(input.agentId, existing.threadId);
    }

    const msgId = yield* random.uuidV4();
    const now = yield* nowIso();
    appendMessageSync({
      id: msgId,
      taskId: existing.id,
      threadId: existing.threadId,
      role: "user",
      text,
      attachmentIds: input.attachmentDraftIds,
      replyToMessageId: input.replyToMessageId ?? null,
      createdAt: now,
    });

    const nextState: OpenBotAgentTaskState =
      !wasClosed && existing.state === "running" ? "running" : "queued";
    const nextQueuedCount = (wasClosed ? 0 : existing.queuedCount) + 1;
    db.prepare(
      `UPDATE t3_openbot_agent_tasks
          SET state = ?, outcome = NULL, error = NULL, queued_count = ?, closed_at = NULL, updated_at = ?
        WHERE id = ?`,
    ).run(nextState, nextQueuedCount, now, existing.id);

    const enqueued = yield* triggerTurn({
      agentId: existing.agentId,
      taskId: existing.id,
      threadId: existing.threadId,
      text,
      attachmentDraftIds: input.attachmentDraftIds,
      replyToMessageId: input.replyToMessageId ?? null,
      ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
      senderKind: input.senderKind ?? "user",
    }).pipe(
      Effect.tapError(() =>
        Effect.sync(() => {
          db.prepare("DELETE FROM t3_openbot_agent_task_messages WHERE id = ?").run(msgId);
          db.prepare(
            `UPDATE t3_openbot_agent_tasks
                SET state = ?, outcome = ?, error = ?, queued_count = ?, closed_at = ?, updated_at = ?
              WHERE id = ?`,
          ).run(
            existing.state,
            existing.outcome,
            existing.error,
            existing.queuedCount,
            existing.closedAt,
            existing.updatedAt,
            existing.id,
          );
        }),
      ),
    );

    if (input.idempotencyKey) {
      stmtPutIdempotency.run(input.idempotencyKey, existing.id, now);
    }
    if (input.briefTurnId) {
      recordBriefTurn(existing.id, input.briefTurnId);
    }
    if (enqueued?.turnId && !existing.activeTurnId) {
      db.prepare(
        `UPDATE t3_openbot_agent_tasks
            SET state = 'running', active_turn_id = ?, updated_at = ?
          WHERE id = ?`,
      ).run(enqueued.turnId, yield* nowIso(), existing.id);
    }

    const updated = get(existing.id)!;
    emit("messaged", updated);
    return updated;
  });

  const action = Effect.fn("OpenBot.agentTasksAction")(function* (
    input: OpenBotAgentTaskAction,
    viewerId = "local",
    visibleAgentIds: ReadonlySet<string> | null = null,
  ): Effect.fn.Return<OpenBotAgentTaskResult, OpenBotChannelError> {
    return yield* lock.withPermit(
      Effect.gen(function* () {
        switch (input._tag) {
          case "start": {
            const idempotencyKey =
              input.idempotencyKey ??
              (input.clientMessageId
                ? `client-start:${input.agentId}:${input.clientMessageId}`
                : undefined);
            const task = yield* runStart({
              agentId: input.agentId,
              title: input.title,
              brief: input.brief,
              origin: input.origin ?? "user",
              attachmentDraftIds: input.attachmentDraftIds ?? [],
              idempotencyKey,
            });
            return { _tag: "task" as const, task };
          }

          case "message": {
            const idempotencyKey =
              input.idempotencyKey ??
              (input.clientMessageId
                ? `client-msg:${input.agentId}:${input.taskId}:${input.clientMessageId}`
                : undefined);
            const task = yield* runMessage({
              agentId: input.agentId,
              taskId: input.taskId,
              text: input.text,
              attachmentDraftIds: input.attachmentDraftIds ?? [],
              replyToMessageId: input.replyToMessageId ?? null,
              idempotencyKey,
            });
            return { _tag: "task" as const, task };
          }

          case "rename": {
            const existing = yield* requireTaskForAgent(input.agentId, input.taskId);
            const title = input.title.trim();
            if (!title) return yield* refused("Task title cannot be empty.");
            if (title.length > INPUT_LIMITS.agentTaskTitle) {
              return yield* refused(
                `Task title exceeds ${INPUT_LIMITS.agentTaskTitle} characters.`,
              );
            }
            const now = yield* nowIso();
            db.prepare(
              `UPDATE t3_openbot_agent_tasks
                  SET title = ?, title_source = 'user', naming = 0, updated_at = ?
                WHERE id = ?`,
            ).run(title, now, existing.id);
            const updated = get(existing.id)!;
            emit("renamed", updated);
            return { _tag: "task" as const, task: updated };
          }

          case "delete": {
            const existing = yield* requireTaskForAgent(input.agentId, input.taskId);
            if (hooks.stopTurn && (existing.state === "running" || existing.state === "queued")) {
              yield* hooks
                .stopTurn({
                  agentId: existing.agentId,
                  taskId: existing.id,
                  turnId: existing.activeTurnId,
                })
                .pipe(Effect.ignore);
            }
            yield* releaseHeldRequestsForTask(existing);
            db.prepare("DELETE FROM t3_openbot_agent_tasks WHERE id = ?").run(existing.id);
            db.prepare("DELETE FROM t3_openbot_agent_task_idempotency WHERE task_id = ?").run(
              existing.id,
            );
            latestDeliveryByTask.delete(existing.id);
            briefTurns.delete(existing.id);
            emit("deleted", existing);
            return { _tag: "done" as const };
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
            yield* releaseHeldRequestsForTask(updated);
            emit("closed", updated);
            return { _tag: "task" as const, task: updated };
          }

          case "reopen": {
            const existing = yield* requireTaskForAgent(input.agentId, input.taskId);
            if (existing.state !== "closed") {
              return { _tag: "task" as const, task: existing };
            }
            yield* ensureOpenRoom(input.agentId, existing.threadId);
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
            if (input.requestId) {
              const existingBranch = stmtGetByBranchRequest.get(input.agentId, input.requestId) as
                | Record<string, unknown>
                | undefined;
              if (existingBranch) {
                return { _tag: "task" as const, task: rowToTask(existingBranch) };
              }
            }
            const sourceTask = getByThreadId(input.sourceThreadId);
            if (
              sourceTask &&
              (sourceTask.state === "running" || sourceTask.activeTurnId !== null)
            ) {
              return yield* refused("Wait for the current turn to finish before branching.");
            }
            if (hooks.isSourceThreadBusy) {
              const busy = yield* hooks.isSourceThreadBusy(input.sourceThreadId, input.agentId);
              if (busy) {
                return yield* refused("Wait for the current turn to finish before branching.");
              }
            }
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
            yield* ensureOpenRoom(input.agentId, input.sourceThreadId);

            const prefix = sourceMessages.slice(0, cutIndex + 1);
            const brief = input.brief?.trim() ?? "";
            const fallbackTitle = sourceTask ? `${sourceTask.title} (branch)` : "Branched task";
            const title = (input.title?.trim() || fallbackTitle).slice(0, 240);

            const taskId = yield* random.uuidV4();
            const threadId = `openbot:task:${taskId}`;
            const now = yield* nowIso();
            const initialState: OpenBotAgentTaskState = brief.length > 0 ? "queued" : "idle";
            const initialQueuedCount = brief.length > 0 ? 1 : 0;

            const copiedAttachmentIds = new Map<string, string>();
            if (hooks.copyBranchAttachment) {
              for (const item of prefix) {
                for (const attachmentId of item.attachmentIds ?? []) {
                  if (copiedAttachmentIds.has(attachmentId)) continue;
                  const copyId = yield* hooks
                    .copyBranchAttachment({
                      agentId: input.agentId,
                      targetThreadId: threadId,
                      attachmentId,
                    })
                    .pipe(Effect.orElseSucceed(() => null));
                  copiedAttachmentIds.set(attachmentId, copyId ?? attachmentId);
                }
              }
            }

            stmtInsertTask.run(
              taskId,
              input.agentId,
              threadId,
              "branch",
              title,
              input.title?.trim() ? "user" : "auto",
              0,
              input.requestId ?? null,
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
              const mappedAttachments = item.attachmentIds?.map(
                (attId) => copiedAttachmentIds.get(attId) ?? attId,
              );
              appendMessageSync({
                id: copyId,
                taskId,
                threadId,
                role: item.role,
                text: item.text,
                ...(mappedAttachments && mappedAttachments.length > 0
                  ? { attachmentIds: mappedAttachments }
                  : {}),
                replyToMessageId: item.replyToMessageId ?? null,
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
              }).pipe(
                Effect.tapError(() =>
                  Effect.sync(() => {
                    db.prepare("DELETE FROM t3_openbot_agent_tasks WHERE id = ?").run(taskId);
                    latestDeliveryByTask.delete(taskId);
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
            } else if (visibleAgentIds !== null) {
              if (visibleAgentIds.size === 0) {
                return {
                  _tag: "archivedPage" as const,
                  tasks: [],
                  nextCursor: null,
                  total: 0,
                };
              }
              const ids = [...visibleAgentIds];
              const placeholders = ids.map(() => "?").join(", ");
              where.push(`agent_id IN (${placeholders})`);
              countWhere.push(`agent_id IN (${placeholders})`);
              params.push(...ids);
              countParams.push(...ids);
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

          case "readOlder": {
            const existing = yield* requireTaskForAgent(input.agentId, input.taskId);
            const limit = Math.max(1, Math.min(200, input.limit ?? 50));
            const anchor = db
              .prepare(
                "SELECT seq FROM t3_openbot_agent_task_messages WHERE task_id = ? AND id = ?",
              )
              .get(existing.id, input.beforeMessageId) as { seq?: unknown } | undefined;
            if (!anchor || anchor.seq == null) {
              return yield* notFound("Anchor message not found in agent task.");
            }
            const beforeSeq = Math.trunc(Number(anchor.seq));
            const rows = db
              .prepare(
                `SELECT * FROM t3_openbot_agent_task_messages
                  WHERE task_id = ? AND seq < ?
                  ORDER BY seq DESC
                  LIMIT ?`,
              )
              .all(existing.id, beforeSeq, limit + 1) as Array<Record<string, unknown>>;
            const hasMore = rows.length > limit;
            const pageRows = (hasMore ? rows.slice(0, limit) : rows).reverse();
            return {
              _tag: "messages" as const,
              taskId: existing.id,
              threadId: existing.threadId,
              messages: pageRows.map(rowToMessage),
              hasMore,
            };
          }

          case "listReads": {
            yield* ensureAgentExists(input.agentId);
            return {
              _tag: "reads" as const,
              reads: listReadsForAgent(viewerId, input.agentId),
            };
          }

          case "markRead": {
            const existing = yield* requireTaskForAgent(input.agentId, input.taskId);
            const msgExists = db
              .prepare("SELECT 1 FROM t3_openbot_agent_task_messages WHERE task_id = ? AND id = ?")
              .get(existing.id, input.throughMessageId);
            if (!msgExists) {
              return yield* notFound("Message not found in agent task.");
            }
            const now = yield* nowIso();
            db.prepare(
              `INSERT OR REPLACE INTO t3_openbot_agent_task_reads (
                 member_id, agent_id, task_id, through_message_id, updated_at
               ) VALUES (?, ?, ?, ?, ?)`,
            ).run(viewerId, existing.agentId, existing.id, input.throughMessageId, now);
            return {
              _tag: "readState" as const,
              read: computeReadState(viewerId, existing.id),
            };
          }

          case "unread": {
            const openAgents = (
              db
                .prepare(
                  "SELECT DISTINCT agent_id FROM t3_openbot_agent_tasks WHERE state <> 'closed'",
                )
                .all() as Array<{ agent_id?: unknown }>
            )
              .map((row) => String(row.agent_id ?? ""))
              .filter(
                (agentId) =>
                  agentId.length > 0 && (visibleAgentIds === null || visibleAgentIds.has(agentId)),
              );
            const agents = openAgents.flatMap((agentId) => {
              const reads = listReadsForAgent(viewerId, agentId).filter(
                (entry) => entry.unreadCount > 0,
              );
              return reads.length > 0 ? [{ agentId, reads }] : [];
            });
            return { _tag: "unread" as const, agents };
          }
        }
      }),
    );
  });

  const startedByAgent = (agentId: string, taskId: string): OpenBotAgentTask | null => {
    const task = get(taskId);
    return task && task.agentId === agentId && task.origin === "agent" ? task : null;
  };

  const startFromAgentTool = Effect.fn("OpenBot.agentTasksStartFromTool")(function* (input: {
    readonly agentId: string;
    readonly title: string;
    readonly brief: string;
    readonly inExecutionThread: boolean;
    readonly idempotencyKey?: string | undefined;
    readonly heldRequests?: ReadonlyArray<BotAgentTaskHeldRequest> | undefined;
    readonly briefTurnId?: string | undefined;
  }): Effect.fn.Return<OpenBotAgentTask, OpenBotChannelError> {
    if (input.inExecutionThread) {
      return yield* refused("Tasks can only be started from the agent's main chat.");
    }
    return yield* lock.withPermit(
      runStart({
        agentId: input.agentId,
        title: input.title,
        brief: input.brief,
        origin: "agent",
        attachmentDraftIds: [],
        idempotencyKey: input.idempotencyKey,
        heldRequests: input.heldRequests,
        briefTurnId: input.briefTurnId,
      }),
    );
  });

  const messageFromAgentTool = Effect.fn("OpenBot.agentTasksMessageFromTool")(function* (input: {
    readonly agentId: string;
    readonly taskId: string;
    readonly text: string;
    readonly inExecutionThread: boolean;
    readonly idempotencyKey?: string | undefined;
    readonly briefTurnId?: string | undefined;
  }): Effect.fn.Return<OpenBotAgentTask, OpenBotChannelError> {
    if (input.inExecutionThread) {
      return yield* refused("Tasks can only be controlled from the agent's main chat.");
    }
    return yield* lock.withPermit(
      Effect.gen(function* () {
        const task = startedByAgent(input.agentId, input.taskId);
        if (!task) return yield* notFound("Agent task not found.");
        const running = task.state === "running" || task.state === "queued";
        if (!running && unfinishedTasksForAgent(input.agentId) >= AGENT_STARTED_UNFINISHED_TASKS) {
          return yield* refused(
            `Too many unfinished tasks (max ${AGENT_STARTED_UNFINISHED_TASKS}). Wait for existing tasks to finish or close them first.`,
          );
        }
        return yield* runMessage({
          agentId: input.agentId,
          taskId: input.taskId,
          text: input.text,
          attachmentDraftIds: [],
          idempotencyKey: input.idempotencyKey,
          senderKind: "agent",
          briefTurnId: input.briefTurnId,
          reopenIfClosed: true,
        });
      }),
    );
  });

  const closeFromAgentTool = Effect.fn("OpenBot.agentTasksCloseFromTool")(function* (input: {
    readonly agentId: string;
    readonly taskId: string;
    readonly inExecutionThread: boolean;
  }): Effect.fn.Return<OpenBotAgentTask, OpenBotChannelError> {
    if (input.inExecutionThread) {
      return yield* refused("Tasks can only be controlled from the agent's main chat.");
    }
    return yield* lock.withPermit(
      Effect.gen(function* () {
        const task = startedByAgent(input.agentId, input.taskId);
        if (!task) return yield* notFound("Agent task not found.");
        if (task.state === "closed") return task;
        if (task.state === "running" || task.state === "queued") {
          return yield* refused(
            "This task is still running. Wait for it to finish before closing.",
          );
        }
        const now = yield* nowIso();
        db.prepare(
          `UPDATE t3_openbot_agent_tasks
              SET state = 'closed', active_turn_id = NULL, progress = NULL,
                  queued_count = 0, updated_at = ?, closed_at = ?
            WHERE id = ?`,
        ).run(now, now, task.id);
        const updated = get(task.id)!;
        yield* releaseHeldRequestsForTask(updated);
        emit("closed", updated);
        return updated;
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

  const reportCompletedTurn = (
    taskId: string,
    input: {
      readonly turnId: string;
      readonly status: OpenBotAgentTaskOutcome;
      readonly answer?: string | null;
    },
  ): void => {
    const task = get(taskId);
    if (!task || task.origin !== "agent" || task.state === "closed") return;
    const turnId = input.turnId.trim();
    if (!turnId) return;
    const reportKey = `${task.id}:${turnId}`;
    if (reportedTurns.has(reportKey)) return;
    reportedTurns.add(reportKey);
    if (reportedTurns.size > BRIEF_TURNS_KEPT) {
      const oldest = reportedTurns.values().next().value;
      if (oldest !== undefined) reportedTurns.delete(oldest);
    }
    const heldRequestIds = heldRequestIdsForTask(task.id);
    const answer = input.answer?.trim() ?? "";
    const shouldReleaseHeld =
      input.status !== "completed" && heldRequestIds.length > 0 && hooks.releaseHeldRequests;
    if (heldRequestIds.length > 0 && (hooks.reportTaskToMainChat || shouldReleaseHeld)) {
      stmtClearHeldRequests.run(task.id);
    }
    if (hooks.reportTaskToMainChat) {
      const direct =
        input.status === "completed" &&
        answer.length > 0 &&
        answer.length <= TASK_REPORT_ANSWER_LIMIT &&
        heldRequestIds.length === 0 &&
        !briefedWithOtherTasks(task.id);
      const reportEffect = Effect.gen(function* () {
        if (input.status === "completed" && hooks.showTaskPages) {
          yield* hooks.showTaskPages({ task, turnId }).pipe(Effect.ignore);
        }
        yield* hooks.reportTaskToMainChat!({
          task,
          turnId,
          status: input.status,
          answer,
          direct,
          heldRequestIds,
        }).pipe(Effect.ignore);
        if (shouldReleaseHeld) {
          yield* hooks.releaseHeldRequests!({ task, requestIds: heldRequestIds }).pipe(
            Effect.ignore,
          );
        }
      });
      if (hooks.fork) hooks.fork(reportEffect);
    } else if (shouldReleaseHeld) {
      const releaseEffect = hooks.releaseHeldRequests!({ task, requestIds: heldRequestIds }).pipe(
        Effect.ignore,
      );
      if (hooks.fork) hooks.fork(releaseEffect);
    }
  };

  const markCompleted = (
    taskId: string,
    outcome: OpenBotAgentTaskOutcome,
    error?: string | null,
    report?: { readonly turnId?: string | null; readonly answer?: string | null },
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
    if (updated) {
      emit("completed", updated);
      if (report?.turnId) {
        reportCompletedTurn(updated.id, {
          turnId: report.turnId,
          status: outcome,
          answer: report.answer ?? null,
        });
      } else if (outcome !== "completed") {
        const heldRequestIds = heldRequestIdsForTask(updated.id);
        if (heldRequestIds.length > 0 && hooks.releaseHeldRequests) {
          stmtClearHeldRequests.run(updated.id);
          const releaseEffect = hooks
            .releaseHeldRequests({ task: updated, requestIds: heldRequestIds })
            .pipe(Effect.ignore);
          if (hooks.fork) hooks.fork(releaseEffect);
        }
      }
    }
    return updated;
  };

  const deleteForAgent = (agentId: string): void => {
    const taskRows = db
      .prepare("SELECT id FROM t3_openbot_agent_tasks WHERE agent_id = ?")
      .all(agentId) as Array<{ id?: unknown }>;
    if (taskRows.length === 0) return;
    for (const row of taskRows) {
      const id = String(row.id ?? "");
      if (!id) continue;
      latestDeliveryByTask.delete(id);
      briefTurns.delete(id);
      db.prepare("DELETE FROM t3_openbot_agent_task_idempotency WHERE task_id = ?").run(id);
    }
    db.prepare("DELETE FROM t3_openbot_agent_tasks WHERE agent_id = ?").run(agentId);
    hooks.changed();
  };

  const onEvent = (listener: (event: BotAgentTaskEvent) => void): (() => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };

  return {
    snapshot,
    snapshotForAgents,
    get,
    getByThreadId,
    messages,
    heldRequestIds: heldRequestIdsForTask,
    latestDelivery: (taskId: string) => latestDeliveryByTask.get(taskId) ?? null,
    action,
    startFromAgentTool,
    messageFromAgentTool,
    closeFromAgentTool,
    recordAssistantMessage,
    updateProgress,
    markRunning,
    markCompleted,
    reportCompletedTurn,
    deleteForAgent,
    onEvent,
  };
});

export type BotAgentTasks = Effect.Success<ReturnType<typeof makeBotAgentTasks>>;
