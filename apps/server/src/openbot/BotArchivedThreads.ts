import type { OpenBotAgentTask } from "@t3tools/contracts/openbotAgentTasks";
import type {
  OpenBotArchivedThread,
  OpenBotArchivedThreadReason,
  OpenBotArchivedThreadsAction,
  OpenBotArchivedThreadsResult,
  OpenBotArchivedThreadsSnapshot,
  OpenBotIdleArchivePolicy,
} from "@t3tools/contracts/openbotArchivedThreads";
import { OpenBotChannelError } from "@t3tools/contracts/openbotChannels";
import type { OpenBotDatabase } from "@t3tools/openbot-vendor";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Semaphore from "effect/Semaphore";

const DEFAULT_IDLE_ARCHIVE_DAYS = 14;
const DEFAULT_MAX_OPEN_THREADS_PER_AGENT = 50;
const DEFAULT_IDLE_CHECK_INTERVAL_MINUTES = 60;
const DAY_MS = 24 * 60 * 60 * 1_000;

const refused = (message: string) => new OpenBotChannelError({ reason: "refused", message });
const notFound = (message: string) => new OpenBotChannelError({ reason: "not-found", message });

const SCHEMA = `
CREATE TABLE IF NOT EXISTS t3_openbot_idle_archive_policy (
  id INTEGER PRIMARY KEY CHECK(id = 1),
  enabled INTEGER NOT NULL DEFAULT 1,
  idle_after_days INTEGER NOT NULL DEFAULT 14,
  max_open_threads_per_agent INTEGER NOT NULL DEFAULT 50,
  check_interval_minutes INTEGER NOT NULL DEFAULT 60,
  last_sweep_at TEXT
);
CREATE TABLE IF NOT EXISTS t3_openbot_archived_thread_meta (
  task_id TEXT PRIMARY KEY,
  reason TEXT NOT NULL DEFAULT 'manual',
  archived_at TEXT NOT NULL
);
`;

export interface BotArchivedThreadsHooks {
  readonly changed: () => void;
  readonly isThreadBusy?: (threadId: string, taskId: string) => boolean;
  readonly now?: () => number;
  readonly disableBackgroundSweep?: boolean;
  readonly safeModeActive?: () => boolean;
}

const isoFromMs = (ms: number): string => DateTime.formatIso(DateTime.makeUnsafe(ms));

const toReason = (value: unknown): OpenBotArchivedThreadReason =>
  value === "idle" || value === "capacity" ? value : "manual";

const toOrigin = (value: unknown): OpenBotAgentTask["origin"] =>
  value === "agent" || value === "branch" ? value : "user";

const toOutcome = (value: unknown): OpenBotAgentTask["outcome"] =>
  value === "completed" || value === "failed" || value === "interrupted" ? value : null;

const rowToArchivedThread = (row: Record<string, unknown>): OpenBotArchivedThread => ({
  id: String(row.id),
  agentId: String(row.agent_id),
  threadId: String(row.thread_id),
  title: String(row.title),
  origin: toOrigin(row.origin),
  outcome: toOutcome(row.outcome),
  createdAt: String(row.created_at),
  updatedAt: String(row.updated_at),
  closedAt: String(row.closed_at ?? row.updated_at),
  archivedReason: toReason(row.archived_reason),
});

export const makeBotArchivedThreads = Effect.fn("OpenBot.archivedThreads")(function* (
  database: OpenBotDatabase,
  hooks: BotArchivedThreadsHooks,
) {
  const db = database.connection;
  db.exec(SCHEMA);
  const lock = Semaphore.makeUnsafe(1);
  const scope = yield* Effect.scope;
  const isSafeModeActive = hooks.safeModeActive ?? (() => false);

  const nowMs = (): Effect.Effect<number> =>
    hooks.now ? Effect.sync(hooks.now) : Clock.currentTimeMillis;

  const readPolicyRow = (): {
    readonly policy: OpenBotIdleArchivePolicy;
    readonly lastSweepAt: string | null;
  } => {
    const row = db
      .prepare(
        "SELECT enabled, idle_after_days, max_open_threads_per_agent, check_interval_minutes, last_sweep_at FROM t3_openbot_idle_archive_policy WHERE id = 1",
      )
      .get() as Record<string, unknown> | undefined;
    if (!row) {
      return {
        policy: {
          enabled: true,
          idleAfterDays: DEFAULT_IDLE_ARCHIVE_DAYS,
          maxOpenThreadsPerAgent: DEFAULT_MAX_OPEN_THREADS_PER_AGENT,
          checkIntervalMinutes: DEFAULT_IDLE_CHECK_INTERVAL_MINUTES,
        },
        lastSweepAt: null,
      };
    }
    return {
      policy: {
        enabled: Number(row.enabled ?? 1) !== 0,
        idleAfterDays: Math.max(1, Math.min(365, Math.trunc(Number(row.idle_after_days ?? 14)))),
        maxOpenThreadsPerAgent: Math.max(
          5,
          Math.min(500, Math.trunc(Number(row.max_open_threads_per_agent ?? 50))),
        ),
        checkIntervalMinutes: Math.max(
          5,
          Math.min(1_440, Math.trunc(Number(row.check_interval_minutes ?? 60))),
        ),
      },
      lastSweepAt: typeof row.last_sweep_at === "string" ? row.last_sweep_at : null,
    };
  };

  const writePolicy = (policy: OpenBotIdleArchivePolicy, lastSweepAt: string | null): void => {
    db.prepare(
      `INSERT INTO t3_openbot_idle_archive_policy (
         id, enabled, idle_after_days, max_open_threads_per_agent, check_interval_minutes, last_sweep_at
       ) VALUES (1, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         enabled = excluded.enabled,
         idle_after_days = excluded.idle_after_days,
         max_open_threads_per_agent = excluded.max_open_threads_per_agent,
         check_interval_minutes = excluded.check_interval_minutes,
         last_sweep_at = excluded.last_sweep_at`,
    ).run(
      policy.enabled ? 1 : 0,
      policy.idleAfterDays,
      policy.maxOpenThreadsPerAgent,
      policy.checkIntervalMinutes,
      lastSweepAt,
    );
  };

  const tableExists = (): boolean =>
    db
      .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='t3_openbot_agent_tasks'")
      .get() !== undefined;

  const listArchivedRows = (opts?: {
    readonly agentId?: string | undefined;
    readonly before?: { readonly updatedAt: string; readonly threadId: string } | null | undefined;
    readonly limit?: number | undefined;
  }): { readonly tasks: OpenBotArchivedThread[]; readonly hasMore: boolean } => {
    if (!tableExists()) return { tasks: [], hasMore: false };
    const limit = Math.max(1, Math.min(100, opts?.limit ?? 50));
    const where: string[] = ["t.state = 'closed'"];
    const params: Array<string | number> = [];
    if (opts?.agentId) {
      where.push("t.agent_id = ?");
      params.push(opts.agentId);
    }
    if (opts?.before) {
      where.push(
        "(COALESCE(t.closed_at, t.updated_at) < ? OR (COALESCE(t.closed_at, t.updated_at) = ? AND t.thread_id < ?))",
      );
      params.push(opts.before.updatedAt, opts.before.updatedAt, opts.before.threadId);
    }
    const rows = db
      .prepare(
        `SELECT t.*, m.reason AS archived_reason
         FROM t3_openbot_agent_tasks t
         LEFT JOIN t3_openbot_archived_thread_meta m ON m.task_id = t.id
         WHERE ${where.join(" AND ")}
         ORDER BY COALESCE(t.closed_at, t.updated_at) DESC, t.thread_id DESC
         LIMIT ?`,
      )
      .all(...params, limit + 1) as Array<Record<string, unknown>>;
    const hasMore = rows.length > limit;
    return {
      tasks: rows.slice(0, limit).map(rowToArchivedThread),
      hasMore,
    };
  };

  const countArchived = (): number => {
    if (!tableExists()) return 0;
    const row = db
      .prepare("SELECT COUNT(*) AS count FROM t3_openbot_agent_tasks WHERE state = 'closed'")
      .get() as { count?: number } | undefined;
    return Number(row?.count ?? 0);
  };

  const findTaskRow = (taskId?: string, threadId?: string): Record<string, unknown> | undefined => {
    if (!tableExists()) return undefined;
    if (taskId) {
      return db
        .prepare(
          `SELECT t.*, m.reason AS archived_reason
           FROM t3_openbot_agent_tasks t
           LEFT JOIN t3_openbot_archived_thread_meta m ON m.task_id = t.id
           WHERE t.id = ?`,
        )
        .get(taskId) as Record<string, unknown> | undefined;
    }
    if (threadId) {
      return db
        .prepare(
          `SELECT t.*, m.reason AS archived_reason
           FROM t3_openbot_agent_tasks t
           LEFT JOIN t3_openbot_archived_thread_meta m ON m.task_id = t.id
           WHERE t.thread_id = ?`,
        )
        .get(threadId) as Record<string, unknown> | undefined;
    }
    return undefined;
  };

  const isRowArchivable = (row: Record<string, unknown>): boolean => {
    if (row.state !== "idle") return false;
    if (row.active_turn_id != null) return false;
    if (Number(row.queued_count ?? 0) > 0) return false;
    if (hooks.isThreadBusy?.(String(row.thread_id), String(row.id))) return false;
    return true;
  };

  const markArchived = (
    taskId: string,
    reason: OpenBotArchivedThreadReason,
    atIso: string,
  ): void => {
    db.prepare(
      `UPDATE t3_openbot_agent_tasks
       SET state = 'closed', active_turn_id = NULL, progress = NULL, queued_count = 0, closed_at = ?, updated_at = ?
       WHERE id = ?`,
    ).run(atIso, atIso, taskId);
    db.prepare(
      `INSERT INTO t3_openbot_archived_thread_meta (task_id, reason, archived_at)
       VALUES (?, ?, ?)
       ON CONFLICT(task_id) DO UPDATE SET reason = excluded.reason, archived_at = excluded.archived_at`,
    ).run(taskId, reason, atIso);
  };

  const snapshot = (): OpenBotArchivedThreadsSnapshot => {
    const { policy, lastSweepAt } = readPolicyRow();
    const { tasks } = listArchivedRows({ limit: 50 });
    return {
      policy,
      threads: tasks,
      totalCount: countArchived(),
      lastSweepAt,
    };
  };

  const runIdleSweepLocked = (nowEpochMs: number): string[] => {
    const { policy } = readPolicyRow();
    const nowIso = isoFromMs(nowEpochMs);
    if (!policy.enabled || !tableExists()) {
      writePolicy(policy, nowIso);
      return [];
    }
    const cutoffIso = isoFromMs(nowEpochMs - policy.idleAfterDays * DAY_MS);
    const candidates = db
      .prepare(
        `SELECT * FROM t3_openbot_agent_tasks
         WHERE state = 'idle' AND updated_at <= ?
         ORDER BY updated_at ASC, id ASC`,
      )
      .all(cutoffIso) as Array<Record<string, unknown>>;
    const archivedIds: string[] = [];
    for (const row of candidates) {
      if (!isRowArchivable(row)) continue;
      const id = String(row.id);
      markArchived(id, "idle", nowIso);
      archivedIds.push(id);
    }
    writePolicy(policy, nowIso);
    return archivedIds;
  };

  const enforceAgentCapacity = Effect.fn("OpenBot.archivedThreadsEnforceCapacity")(function* (
    agentId: string,
    excludeThreadId?: string,
  ): Effect.fn.Return<readonly string[], OpenBotChannelError> {
    if (isSafeModeActive()) return [];
    return yield* lock.withPermit(
      Effect.gen(function* () {
        if (isSafeModeActive()) return [];
        const { policy } = readPolicyRow();
        if (!policy.enabled || !tableExists()) return [];
        const openRows = db
          .prepare(
            `SELECT * FROM t3_openbot_agent_tasks
             WHERE agent_id = ? AND state <> 'closed'
             ORDER BY updated_at ASC, id ASC`,
          )
          .all(agentId) as Array<Record<string, unknown>>;
        const excess = openRows.length - policy.maxOpenThreadsPerAgent + 1;
        if (excess <= 0) return [];
        const nowIso = isoFromMs(yield* nowMs());
        const archivedIds: string[] = [];
        for (const row of openRows) {
          if (archivedIds.length >= excess) break;
          if (excludeThreadId && String(row.thread_id) === excludeThreadId) continue;
          if (!isRowArchivable(row)) continue;
          const id = String(row.id);
          markArchived(id, "capacity", nowIso);
          archivedIds.push(id);
        }
        if (archivedIds.length > 0) hooks.changed();
        return archivedIds;
      }),
    );
  });

  const runSweep = Effect.fn("OpenBot.archivedThreadsSweep")(function* (overrideNowIso?: string) {
    if (isSafeModeActive()) return [];
    return yield* lock.withPermit(
      Effect.gen(function* () {
        if (isSafeModeActive()) return [];
        const parsed = overrideNowIso ? Date.parse(overrideNowIso) : Number.NaN;
        const epochMs = Number.isFinite(parsed) ? parsed : yield* nowMs();
        const archivedIds = runIdleSweepLocked(epochMs);
        if (archivedIds.length > 0) hooks.changed();
        return archivedIds;
      }),
    );
  });

  let policyChangedSignal = Deferred.makeUnsafe<void>();
  const wakeSweepLoop = () => {
    const current = policyChangedSignal;
    policyChangedSignal = Deferred.makeUnsafe<void>();
    Deferred.doneUnsafe(current, Effect.void);
  };

  if (!hooks.disableBackgroundSweep) {
    const sweepFiber = yield* Effect.forkIn(
      Effect.forever(
        Effect.gen(function* () {
          const { policy } = readPolicyRow();
          const interval = Duration.minutes(Math.max(5, policy.checkIntervalMinutes));
          const signal = policyChangedSignal;
          const slept = yield* Deferred.await(signal).pipe(
            Effect.as(false as const),
            Effect.timeoutOrElse({
              duration: interval,
              orElse: () => Effect.succeed(true as const),
            }),
          );
          if (slept && !isSafeModeActive()) {
            yield* runSweep().pipe(Effect.ignore);
          }
        }),
      ),
      scope,
    );
    yield* Effect.addFinalizer(() => Fiber.interrupt(sweepFiber).pipe(Effect.ignore));
  }

  const action = Effect.fn("OpenBot.archivedThreadsAction")(function* (
    input: OpenBotArchivedThreadsAction,
  ): Effect.fn.Return<OpenBotArchivedThreadsResult, OpenBotChannelError> {
    return yield* lock.withPermit(
      Effect.gen(function* () {
        const now = yield* nowMs();
        const nowIso = isoFromMs(now);

        switch (input._tag) {
          case "list": {
            const page = listArchivedRows({
              agentId: input.agentId,
              before: input.before,
              limit: input.limit,
            });
            return { _tag: "listed" as const, tasks: page.tasks, hasMore: page.hasMore };
          }
          case "archive": {
            if (!input.taskId && !input.threadId) {
              return yield* refused("Provide taskId or threadId to archive.");
            }
            const row = findTaskRow(input.taskId, input.threadId);
            if (!row) return yield* notFound("Thread not found.");
            if (row.state === "running" || row.state === "queued") {
              return yield* refused("Stop the active turn before archiving this thread.");
            }
            const id = String(row.id);
            markArchived(id, input.reason ?? "manual", nowIso);
            const updated = findTaskRow(id);
            hooks.changed();
            return {
              _tag: "thread" as const,
              thread: updated ? rowToArchivedThread(updated) : null,
              snapshot: snapshot(),
            };
          }
          case "restore": {
            if (!input.taskId && !input.threadId) {
              return yield* refused("Provide taskId or threadId to restore.");
            }
            const row = findTaskRow(input.taskId, input.threadId);
            if (!row) return yield* notFound("Archived thread not found.");
            if (row.state !== "closed") {
              return {
                _tag: "thread" as const,
                thread: null,
                snapshot: snapshot(),
              };
            }
            const id = String(row.id);
            const agentId = String(row.agent_id);
            const { policy } = readPolicyRow();
            if (policy.enabled) {
              const openRows = db
                .prepare(
                  `SELECT * FROM t3_openbot_agent_tasks
                   WHERE agent_id = ? AND state <> 'closed'
                   ORDER BY updated_at ASC, id ASC`,
                )
                .all(agentId) as Array<Record<string, unknown>>;
              if (openRows.length >= policy.maxOpenThreadsPerAgent) {
                const victim = openRows.find(isRowArchivable);
                if (!victim) {
                  return yield* refused(
                    `Agent already has ${policy.maxOpenThreadsPerAgent} active threads and none are idle to auto-archive.`,
                  );
                }
                markArchived(String(victim.id), "capacity", nowIso);
              }
            }
            db.prepare(
              `UPDATE t3_openbot_agent_tasks
               SET state = 'idle', closed_at = NULL, updated_at = ?
               WHERE id = ?`,
            ).run(nowIso, id);
            db.prepare("DELETE FROM t3_openbot_archived_thread_meta WHERE task_id = ?").run(id);
            hooks.changed();
            return {
              _tag: "thread" as const,
              thread: null,
              snapshot: snapshot(),
            };
          }
          case "delete": {
            if (!input.taskId && !input.threadId) {
              return yield* refused("Provide taskId or threadId to delete.");
            }
            const row = findTaskRow(input.taskId, input.threadId);
            if (!row) return yield* notFound("Archived thread not found.");
            const id = String(row.id);
            if (row.state !== "closed") {
              return yield* refused("Archive the thread before permanently deleting it.");
            }
            db.prepare("DELETE FROM t3_openbot_archived_thread_meta WHERE task_id = ?").run(id);
            db.prepare("DELETE FROM t3_openbot_agent_tasks WHERE id = ?").run(id);
            hooks.changed();
            return { _tag: "snapshot" as const, snapshot: snapshot() };
          }
          case "updatePolicy": {
            const current = readPolicyRow();
            const nextPolicy: OpenBotIdleArchivePolicy = {
              enabled: input.enabled ?? current.policy.enabled,
              idleAfterDays: input.idleAfterDays ?? current.policy.idleAfterDays,
              maxOpenThreadsPerAgent:
                input.maxOpenThreadsPerAgent ?? current.policy.maxOpenThreadsPerAgent,
              checkIntervalMinutes:
                input.checkIntervalMinutes ?? current.policy.checkIntervalMinutes,
            };
            writePolicy(nextPolicy, current.lastSweepAt);
            if (nextPolicy.checkIntervalMinutes !== current.policy.checkIntervalMinutes) {
              wakeSweepLoop();
            }
            hooks.changed();
            return { _tag: "snapshot" as const, snapshot: snapshot() };
          }
          case "runSweep": {
            const parsed = input.nowIso ? Date.parse(input.nowIso) : Number.NaN;
            const epochMs = Number.isFinite(parsed) ? parsed : now;
            const archivedIds = runIdleSweepLocked(epochMs);
            hooks.changed();
            return {
              _tag: "swept" as const,
              archivedIds,
              snapshot: snapshot(),
            };
          }
        }
      }),
    );
  });

  return {
    snapshot,
    action,
    runSweep,
    enforceAgentCapacity,
  };
});

export type BotArchivedThreads = Effect.Success<ReturnType<typeof makeBotArchivedThreads>>;
