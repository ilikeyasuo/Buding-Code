import type { DeliveryContext, MailboxStore, OpenBotDatabase } from "@t3tools/openbot-vendor";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";

type OpenBotSqlConnection = OpenBotDatabase["connection"];
type UnresolvedDelivery = DeliveryContext["delivery"];
export type DeliveryTerminalStatus = "completed" | "failed" | "interrupted";

export const BOOT_RETENTION_MS = 30 * 24 * 60 * 60_000;
export const MAX_ACTIVITIES_PER_THREAD = 500;
const ACTIVITY_SCAN_ROWS = 4_096;
export const MAX_SYNC_TOMBSTONES_PER_OWNER = 1_001;
const RETENTION_OWNERS_PER_BATCH = 25;
const RETENTION_ROWS_PER_DELETE = 2_000;
const RETENTION_BATCH_MILLISECONDS = 15;

const THREAD_EVENT_COMPACTION_INTERVAL = Duration.hours(6);
const THREAD_EVENT_COMPACTION_START_DELAY = Duration.minutes(1);
const RETENTION_PRUNE_PAUSE = Duration.millis(5);
const RETENTION_PRUNE_REST = 9;

const RESTART_INTERRUPTED_REASON =
  "OpenBot restarted before this delivery reached a confirmed terminal state.";
const ANSWER_CUT_OFF_REASON =
  "The agent stopped before it finished its answer, so the answer is not complete. Send the message again.";

export class BootRecoveryError extends Schema.TaggedError<BootRecoveryError>()(
  "BootRecoveryError",
  {
    stage: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `OpenBot boot recovery failed during ${this.stage}.`;
  }
}

export interface RetentionPruneResult {
  readonly threadActivitiesRemoved: number;
  readonly syncTombstonesRemoved: number;
}

export interface RetentionPruneCursor {
  readonly scope: "thread" | "channel";
  readonly afterOwnerId: string | null;
}

export interface RetentionPruneBatch extends RetentionPruneResult {
  readonly next: RetentionPruneCursor | null;
}

export const FIRST_RETENTION_PRUNE_CURSOR: RetentionPruneCursor = {
  scope: "thread",
  afterOwnerId: null,
};

export interface TurnInspectionResult {
  readonly status: "completed" | "failed" | "running" | "interrupted";
  readonly turnId?: string;
  readonly reason?: string | null;
  readonly hasPartialAssistantAnswer?: boolean;
  readonly hasCompletedAnswer?: boolean;
}

export interface BootRecoveryReport {
  readonly deliveriesReconciled: number;
  readonly deliveriesRequeued: number;
  readonly deliveriesCompleted: number;
  readonly deliveriesFailed: number;
  readonly deliveriesInterrupted: number;
  readonly agentTasksRepaired: number;
  readonly routineRunsRepaired: number;
  readonly channelRoutineRunsRepaired: number;
  readonly retentionPruned: RetentionPruneResult;
}

export interface BootRecoveryDeps {
  readonly database: OpenBotDatabase;
  readonly mailbox: MailboxStore;
  readonly listAgentIds?: () => readonly string[];
  readonly providerForAgent?: (agentId: string) => string | null;
  readonly deliveryThreadId?: (deliveryId: string) => string | null;
  readonly mainThreadIdForAgent?: (agentId: string) => string | null;
  readonly inspectTurn?: (
    context: DeliveryContext,
    batchIds: ReadonlySet<string> | null,
  ) => Effect.Effect<TurnInspectionResult | null, Error>;
  readonly isTurnStillRunning?: (agentId: string, threadId: string, turnId: string) => boolean;
  readonly recoverChannels?: () => Effect.Effect<void, Error>;
  readonly reconcileRoutines?: () => Effect.Effect<void, Error>;
  readonly recoverRoutineReport?: (deliveryId: string) => Effect.Effect<void, Error>;
  readonly recoverPersistedTurns?: () => Effect.Effect<void, Error>;
  readonly compactThreadEvents?: () => Effect.Effect<void, Error>;
  readonly retriesAfterRestart?: (deliveryId: string) => boolean;
  readonly continuesAfterProviderExit?: (
    agentId: string,
    turnId: string,
    deliveryIds: readonly string[],
  ) => boolean;
  readonly deliverySettled?: (deliveryId: string, terminal: DeliveryTerminalStatus) => void;
  readonly emitQueue?: (agentId: string) => void;
  readonly emitError?: (code: string, error: unknown, agentId?: string) => void;
  readonly turnFailed?: (agentId: string, turnId: string) => void;
  readonly providerDisplayName?: (provider: string) => string;
}

function tableExists(db: OpenBotSqlConnection, name: string): boolean {
  const row = db
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ? LIMIT 1")
    .get(name);
  return row !== undefined;
}

function withSqliteTransaction<A>(db: OpenBotSqlConnection, work: () => A): A {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = work();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

function ownersAfter(db: OpenBotSqlConnection, cursor: RetentionPruneCursor): string[] {
  const table = cursor.scope === "thread" ? "projection_threads" : "projection_channels";
  if (!tableExists(db, table)) return [];
  const column = cursor.scope === "thread" ? "thread_id" : "channel_id";
  const rows = (
    cursor.afterOwnerId === null
      ? db
          .prepare(`SELECT ${column} AS id FROM ${table} ORDER BY ${column} LIMIT ?`)
          .all(RETENTION_OWNERS_PER_BATCH)
      : db
          .prepare(
            `SELECT ${column} AS id FROM ${table} WHERE ${column} > ? ORDER BY ${column} LIMIT ?`,
          )
          .all(cursor.afterOwnerId, RETENTION_OWNERS_PER_BATCH)
  ) as Array<{ id?: unknown }>;
  return rows.flatMap((row) => (typeof row.id === "string" ? [row.id] : []));
}

function ownerBefore(
  owners: readonly string[],
  ownerId: string,
  afterOwnerId: string | null,
): string | null {
  const index = owners.indexOf(ownerId);
  return index > 0 ? (owners[index - 1] ?? afterOwnerId) : afterOwnerId;
}

function pruneThreadActivities(
  db: OpenBotSqlConnection,
  threadId: string,
  cutoffIso: string,
): number {
  if (!tableExists(db, "projection_thread_activities")) return 0;
  const boundary = db
    .prepare(
      `SELECT last_event_sequence AS seq FROM projection_thread_activities
       WHERE thread_id = ?
       ORDER BY last_event_sequence DESC
       LIMIT 1 OFFSET ?`,
    )
    .get(threadId, MAX_ACTIVITIES_PER_THREAD - 1) as { seq?: unknown } | undefined;
  if (!boundary || typeof boundary.seq !== "number") return 0;
  const result = db
    .prepare(
      `DELETE FROM projection_thread_activities
       WHERE rowid IN (
         SELECT rowid FROM (
           SELECT rowid, created_at FROM projection_thread_activities
           WHERE thread_id = ? AND last_event_sequence < ?
           ORDER BY last_event_sequence
           LIMIT ?
         )
         WHERE created_at < ?
         LIMIT ?
       )`,
    )
    .run(threadId, boundary.seq, ACTIVITY_SCAN_ROWS, cutoffIso, RETENTION_ROWS_PER_DELETE);
  return Number(result.changes);
}

function pruneSyncTombstones(
  db: OpenBotSqlConnection,
  scope: "thread" | "channel",
  ownerId: string,
): number {
  if (!tableExists(db, "sync_message_changes")) return 0;
  const boundary = db
    .prepare(
      `SELECT sequence AS seq FROM sync_message_changes
       WHERE scope = ? AND owner_id = ?
       ORDER BY sequence DESC
       LIMIT 1 OFFSET ?`,
    )
    .get(scope, ownerId, MAX_SYNC_TOMBSTONES_PER_OWNER) as { seq?: unknown } | undefined;
  if (!boundary || typeof boundary.seq !== "number") return 0;
  const result = db
    .prepare(
      `DELETE FROM sync_message_changes
       WHERE sequence IN (
         SELECT sequence FROM sync_message_changes
         WHERE scope = ? AND owner_id = ? AND sequence < ? AND deleted = 1
         LIMIT ?
       )`,
    )
    .run(scope, ownerId, boundary.seq, RETENTION_ROWS_PER_DELETE);
  return Number(result.changes);
}

/**
 * Prunes one bounded batch of expired thread activities (> 30d beyond latest 500 per thread)
 * and sync tombstones (> 1,001 per owner), matching OpenBot's `retention-pruner.ts`.
 */
export function pruneRetentionBatch(
  db: OpenBotSqlConnection,
  cursor: RetentionPruneCursor,
  nowMs: number,
  elapsedMs?: () => number,
): RetentionPruneBatch {
  const owners = ownersAfter(db, cursor);
  let threadActivitiesRemoved = 0;
  let syncTombstonesRemoved = 0;
  const cutoffIso = DateTime.formatIso(DateTime.makeUnsafe(nowMs - BOOT_RETENTION_MS));
  const measureElapsed = elapsedMs ?? (() => 0);

  for (const ownerId of owners) {
    const removed = withSqliteTransaction(db, () => {
      const activities =
        cursor.scope === "thread" ? pruneThreadActivities(db, ownerId, cutoffIso) : 0;
      const tombstones = pruneSyncTombstones(db, cursor.scope, ownerId);
      return { activities, tombstones };
    });
    threadActivitiesRemoved += removed.activities;
    syncTombstonesRemoved += removed.tombstones;
    if (
      removed.activities >= RETENTION_ROWS_PER_DELETE ||
      removed.tombstones >= RETENTION_ROWS_PER_DELETE
    ) {
      return {
        threadActivitiesRemoved,
        syncTombstonesRemoved,
        next: {
          scope: cursor.scope,
          afterOwnerId: ownerBefore(owners, ownerId, cursor.afterOwnerId),
        },
      };
    }
    if (measureElapsed() >= RETENTION_BATCH_MILLISECONDS) {
      return {
        threadActivitiesRemoved,
        syncTombstonesRemoved,
        next: { scope: cursor.scope, afterOwnerId: ownerId },
      };
    }
  }

  const last = owners.at(-1);
  if (owners.length === RETENTION_OWNERS_PER_BATCH && last !== undefined) {
    return {
      threadActivitiesRemoved,
      syncTombstonesRemoved,
      next: { scope: cursor.scope, afterOwnerId: last },
    };
  }
  if (cursor.scope === "thread") {
    return {
      threadActivitiesRemoved,
      syncTombstonesRemoved,
      next: { scope: "channel", afterOwnerId: null },
    };
  }
  return { threadActivitiesRemoved, syncTombstonesRemoved, next: null };
}

function mapDeliveryStatusToRoutineStatus(status: string | undefined): string {
  if (status === "completed") return "completed";
  if (status === "failed") return "failed";
  if (status === "cancelled") return "cancelled";
  return "interrupted";
}

function repairDanglingAgentTasks(
  db: OpenBotSqlConnection,
  mailbox: MailboxStore,
  nowIso: string,
  isTurnStillRunning?: (agentId: string, threadId: string, turnId: string) => boolean,
): number {
  if (!tableExists(db, "t3_openbot_agent_tasks")) return 0;
  const rows = db
    .prepare(
      `SELECT id, agent_id, thread_id, active_turn_id
       FROM t3_openbot_agent_tasks
       WHERE state = 'running'`,
    )
    .all() as Array<{
    id?: unknown;
    agent_id?: unknown;
    thread_id?: unknown;
    active_turn_id?: unknown;
  }>;
  if (rows.length === 0) return 0;

  const unfinished = mailbox.unfinished();
  const activeTaskIds = new Set(unfinished.flatMap((ctx) => (ctx.taskId ? [ctx.taskId] : [])));
  const update = db.prepare(
    `UPDATE t3_openbot_agent_tasks
     SET state = 'idle',
         outcome = COALESCE(outcome, 'interrupted'),
         active_turn_id = NULL,
         error = COALESCE(error, ?),
         updated_at = ?
     WHERE id = ? AND state = 'running'`,
  );

  let repaired = 0;
  for (const row of rows) {
    if (
      typeof row.id !== "string" ||
      typeof row.agent_id !== "string" ||
      typeof row.thread_id !== "string"
    ) {
      continue;
    }
    const turnId = typeof row.active_turn_id === "string" ? row.active_turn_id : null;
    if (activeTaskIds.has(row.id) || activeTaskIds.has(row.thread_id)) continue;
    if (turnId && isTurnStillRunning?.(row.agent_id, row.thread_id, turnId)) continue;
    const changes = Number(update.run(RESTART_INTERRUPTED_REASON, nowIso, row.id).changes);
    repaired += changes;
  }
  return repaired;
}

function repairDanglingRoutineRuns(
  db: OpenBotSqlConnection,
  mailbox: MailboxStore,
  table: "projection_routine_runs" | "projection_channel_routine_runs",
  handleColumn: "delivery_id" | "request_message_id",
  nowIso: string,
): number {
  if (!tableExists(db, table)) return 0;
  const columns = new Set(
    (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name?: unknown }>)
      .map((col) => (typeof col.name === "string" ? col.name : ""))
      .filter(Boolean),
  );
  if (!columns.has("run_id") || !columns.has("status") || !columns.has(handleColumn)) {
    return 0;
  }
  const hasFinishedAt = columns.has("finished_at");
  const hasError = columns.has("error");
  const rows = db
    .prepare(
      `SELECT run_id, status, ${handleColumn} AS handle_id
       FROM ${table}
       WHERE status IN ('running', 'needs-attention')`,
    )
    .all() as Array<{ run_id?: unknown; status?: unknown; handle_id?: unknown }>;
  if (rows.length === 0) return 0;

  let repaired = 0;
  for (const row of rows) {
    if (typeof row.run_id !== "string") continue;
    const handleId = typeof row.handle_id === "string" ? row.handle_id : null;
    let deliveryStatus: string | undefined;
    if (handleId && handleColumn === "delivery_id") {
      deliveryStatus = mailbox.getDelivery(handleId)?.delivery.status;
      if (
        deliveryStatus === "queued" ||
        deliveryStatus === "starting" ||
        deliveryStatus === "running"
      ) {
        continue;
      }
    } else if (handleId && handleColumn === "request_message_id") {
      const activeForRequest = mailbox
        .unfinished()
        .some((ctx) => ctx.delivery.messageId === handleId);
      const queuedForRequest = mailbox.queued().some((ctx) => ctx.delivery.messageId === handleId);
      if (activeForRequest || queuedForRequest) continue;
    }

    const nextStatus = mapDeliveryStatusToRoutineStatus(deliveryStatus);
    const setClauses = ["status = ?"];
    const params: Array<string | null> = [nextStatus];
    if (hasFinishedAt) {
      setClauses.push("finished_at = COALESCE(finished_at, ?)");
      params.push(nowIso);
    }
    if (hasError && nextStatus !== "completed") {
      setClauses.push("error = COALESCE(error, ?)");
      params.push(RESTART_INTERRUPTED_REASON);
    }
    params.push(row.run_id);
    const changes = Number(
      db
        .prepare(
          `UPDATE ${table} SET ${setClauses.join(", ")} WHERE run_id = ? AND status IN ('running', 'needs-attention')`,
        )
        .run(...params).changes,
    );
    repaired += changes;
  }
  return repaired;
}

export interface BootRecovery {
  readonly orphanDeliveriesOf: (
    provider: string,
    runsOnOwnProcess: (agentId: string) => boolean,
    lowMemoryStop?: string | null,
  ) => void;
  readonly orphanDeliveriesOfAgent: (agentId: string, lowMemoryStop?: string | null) => void;
  readonly isOrphanedDelivery: (deliveryId: string) => boolean;
  readonly hasOrphanedOwnChatDelivery: (agentId: string) => boolean;
  readonly markAllUnresolvedOrphaned: () => number;
  readonly reconcileUnresolvedDeliveries: (ownChatAgentId?: string) => Effect.Effect<
    {
      readonly reconciled: number;
      readonly requeued: number;
      readonly completed: number;
      readonly failed: number;
      readonly interrupted: number;
    },
    BootRecoveryError
  >;
  readonly pruneRetention: (options?: {
    readonly pause?: boolean;
  }) => Effect.Effect<RetentionPruneResult>;
  readonly runBootRecovery: () => Effect.Effect<BootRecoveryReport, BootRecoveryError>;
  readonly setTurnInspector: (
    inspectTurn: BootRecoveryDeps["inspectTurn"],
    isTurnStillRunning?: BootRecoveryDeps["isTurnStillRunning"],
  ) => void;
  readonly startPeriodicMaintenance: () => Effect.Effect<void>;
  readonly stopPeriodicMaintenance: () => Effect.Effect<void>;
}

export const makeBootRecovery = Effect.fn("BootRecovery.make")(function* (
  deps: BootRecoveryDeps,
): Effect.fn.Return<BootRecovery, never, Scope.Scope> {
  const scope = yield* Effect.scope;
  const orphanedDeliveryIds = new Set<string>();
  const lostToProviderExit = new Map<string, string | null>();
  let maintenanceFiber: Fiber.Fiber<void, never> | null = null;
  let dynamicInspectTurn: BootRecoveryDeps["inspectTurn"] = deps.inspectTurn;
  let dynamicIsTurnStillRunning: BootRecoveryDeps["isTurnStillRunning"] = deps.isTurnStillRunning;

  const orphanForProviderExit = (deliveryId: string, lowMemoryStop: string | null): void => {
    if (orphanedDeliveryIds.has(deliveryId)) return;
    orphanedDeliveryIds.add(deliveryId);
    lostToProviderExit.set(deliveryId, lowMemoryStop);
  };

  const inOwnChatOf = (context: DeliveryContext, agentId: string): boolean =>
    context.delivery.recipientAgentId === agentId &&
    context.channelId === undefined &&
    context.taskId === undefined;

  const isPersonInOwnChat = (context: DeliveryContext, threadId: string | null): boolean => {
    const agentId = context.delivery.recipientAgentId;
    const mainThread = deps.mainThreadIdForAgent?.(agentId) ?? threadId;
    return (
      threadId === mainThread &&
      inOwnChatOf(context, agentId) &&
      context.delivery.sender.kind === "user"
    );
  };

  const orphanDeliveriesOf = (
    provider: string,
    runsOnOwnProcess: (agentId: string) => boolean,
    lowMemoryStop: string | null = null,
  ): void => {
    for (const { delivery } of deps.mailbox.unfinished()) {
      const agentProvider = deps.providerForAgent?.(delivery.recipientAgentId);
      if (agentProvider === provider && !runsOnOwnProcess(delivery.recipientAgentId)) {
        orphanForProviderExit(delivery.id, lowMemoryStop);
      }
    }
  };

  const orphanDeliveriesOfAgent = (agentId: string, lowMemoryStop: string | null = null): void => {
    for (const { delivery } of deps.mailbox.unfinished()) {
      if (delivery.recipientAgentId === agentId) {
        orphanForProviderExit(delivery.id, lowMemoryStop);
      }
    }
  };

  const isOrphanedDelivery = (deliveryId: string): boolean => orphanedDeliveryIds.has(deliveryId);

  const hasOrphanedOwnChatDelivery = (agentId: string): boolean => {
    for (const id of orphanedDeliveryIds) {
      const context = deps.mailbox.getDelivery(id);
      if (
        context &&
        (context.delivery.status === "starting" || context.delivery.status === "running") &&
        inOwnChatOf(context, agentId)
      ) {
        return true;
      }
    }
    return false;
  };

  const markAllUnresolvedOrphaned = (): number => {
    let added = 0;
    for (const { delivery } of deps.mailbox.unfinished()) {
      if (!orphanedDeliveryIds.has(delivery.id)) {
        orphanedDeliveryIds.add(delivery.id);
        added += 1;
      }
    }
    return added;
  };

  const reconcileSingleOrphan = Effect.fn("BootRecovery.reconcileOrphanedDelivery")(function* (
    context: DeliveryContext,
    batchIds: ReadonlySet<string> | null,
  ) {
    const delivery: UnresolvedDelivery = context.delivery;
    const agentId = delivery.recipientAgentId;
    const threadId =
      deps.deliveryThreadId?.(delivery.id) ?? deps.mainThreadIdForAgent?.(agentId) ?? null;

    const inspected = dynamicInspectTurn
      ? yield* dynamicInspectTurn(context, batchIds).pipe(Effect.orElseSucceed(() => null))
      : null;

    if (inspected?.status === "running") {
      if (inspected.turnId && !delivery.turnId) {
        deps.mailbox.setStatus(delivery.id, "running", { turnId: inspected.turnId });
      }
      return { outcome: "running" as const };
    }

    const recovered: {
      readonly terminal: DeliveryTerminalStatus;
      readonly reason: string | null;
    } =
      inspected?.status === "completed"
        ? { terminal: "completed", reason: null }
        : inspected?.status === "failed"
          ? {
              terminal: "failed",
              reason: inspected.reason ?? "The recovered provider turn failed.",
            }
          : { terminal: "interrupted", reason: RESTART_INTERRUPTED_REASON };

    const activeTurnId = inspected?.turnId ?? delivery.turnId;
    if (inspected?.turnId && !delivery.turnId) {
      deps.mailbox.setStatus(delivery.id, "running", { turnId: inspected.turnId });
    }

    const lowMemoryStop = lostToProviderExit.get(delivery.id) ?? null;
    const stoppedByProviderExit = lostToProviderExit.has(delivery.id);
    const cut =
      recovered.terminal === "interrupted" && inspected?.hasPartialAssistantAnswer === true;

    const provider = deps.providerForAgent?.(agentId) ?? "provider";
    const providerLabel = deps.providerDisplayName?.(provider) ?? provider;
    const stoppedBeforeAnswer =
      !cut &&
      recovered.terminal === "interrupted" &&
      stoppedByProviderExit &&
      activeTurnId !== null &&
      isPersonInOwnChat(context, threadId) &&
      inspected?.hasCompletedAnswer !== true
        ? (lowMemoryStop ?? `${providerLabel} stopped before it answered. Send the message again.`)
        : null;

    const ended = cut || stoppedBeforeAnswer !== null;
    const ownChatEnded = ended && inOwnChatOf(context, agentId);

    const relatedIds = new Set<string>([delivery.id]);
    if (ended && activeTurnId) {
      for (const peer of deps.mailbox.findDeliveriesByTurn(agentId, activeTurnId)) {
        relatedIds.add(peer.delivery.id);
      }
      for (const id of batchIds ?? []) {
        const status = deps.mailbox.getDelivery(id)?.delivery.status;
        if (status === "starting" || status === "running") relatedIds.add(id);
      }
    }
    const deliveryIds = [...relatedIds];

    const continuation =
      cut &&
      ownChatEnded &&
      activeTurnId !== null &&
      deps.continuesAfterProviderExit?.(agentId, activeTurnId, deliveryIds) === true;

    const terminal: DeliveryTerminalStatus =
      cut && !continuation
        ? "failed"
        : stoppedBeforeAnswer !== null
          ? "failed"
          : recovered.terminal;
    const reason =
      cut && !continuation
        ? (lowMemoryStop ?? ANSWER_CUT_OFF_REASON)
        : stoppedBeforeAnswer !== null
          ? stoppedBeforeAnswer
          : recovered.reason;

    const requeuedIds = new Set<string>();
    for (const id of deliveryIds) {
      const peerCtx = deps.mailbox.getDelivery(id);
      const shouldRequeueForPlan = continuation;
      const shouldRequeueAfterRestart =
        !continuation &&
        terminal === "interrupted" &&
        peerCtx !== null &&
        (deps.retriesAfterRestart?.(id) === true ||
          (!stoppedByProviderExit &&
            isPersonInOwnChat(peerCtx, threadId) &&
            inspected?.hasCompletedAnswer !== true));

      if (shouldRequeueForPlan || shouldRequeueAfterRestart) {
        deps.mailbox.setStatus(id, "queued", { turnId: null, error: null });
        requeuedIds.add(id);
      } else {
        deps.mailbox.setStatus(id, terminal, { error: reason });
      }
      if (id !== delivery.id) orphanedDeliveryIds.delete(id);
      lostToProviderExit.delete(id);
    }

    if (ownChatEnded && !continuation) {
      deps.emitError?.("agent_error", reason, agentId);
      if (activeTurnId) deps.turnFailed?.(agentId, activeTurnId);
    }

    if (terminal === "completed" && delivery.sender.kind === "routine") {
      if (deps.recoverRoutineReport) {
        yield* deps.recoverRoutineReport(delivery.id).pipe(Effect.ignore);
      }
    }

    deps.emitQueue?.(agentId);
    if (!continuation) {
      for (const id of deliveryIds) {
        if (!requeuedIds.has(id)) {
          deps.deliverySettled?.(id, terminal);
        }
      }
    }

    return {
      outcome: requeuedIds.has(delivery.id) ? ("requeued" as const) : terminal,
    };
  });

  const reconcileUnresolvedDeliveries = Effect.fn("BootRecovery.reconcileUnresolvedDeliveries")(
    function* (ownChatAgentId?: string) {
      const unresolved = yield* Effect.try({
        try: () => deps.mailbox.unfinished(),
        catch: (cause) => new BootRecoveryError({ stage: "read-unfinished-deliveries", cause }),
      });
      const unresolvedIds = new Set(unresolved.map(({ delivery }) => delivery.id));
      for (const id of orphanedDeliveryIds) {
        if (!unresolvedIds.has(id)) orphanedDeliveryIds.delete(id);
      }
      for (const id of lostToProviderExit.keys()) {
        if (!unresolvedIds.has(id)) lostToProviderExit.delete(id);
      }

      const laneOf = (ctx: DeliveryContext) =>
        `${ctx.delivery.recipientAgentId}\u0000${ctx.channelId ?? ""}\u0000${ctx.taskId ?? ""}`;
      const unconfirmedStarts = new Map<string, Set<string>>();
      for (const ctx of unresolved) {
        if (ctx.delivery.status !== "starting" || ctx.delivery.turnId) continue;
        const ids = unconfirmedStarts.get(laneOf(ctx)) ?? new Set<string>();
        ids.add(ctx.delivery.id);
        unconfirmedStarts.set(laneOf(ctx), ids);
      }

      let reconciled = 0;
      let requeued = 0;
      let completed = 0;
      let failed = 0;
      let interrupted = 0;

      for (const ctx of unresolved) {
        if (ownChatAgentId !== undefined && !inOwnChatOf(ctx, ownChatAgentId)) continue;
        if (!orphanedDeliveryIds.delete(ctx.delivery.id)) continue;
        const batchIds = ctx.delivery.turnId ? null : (unconfirmedStarts.get(laneOf(ctx)) ?? null);
        const result = yield* reconcileSingleOrphan(ctx, batchIds).pipe(
          Effect.catchCause((cause) => {
            if (Cause.hasInterruptsOnly(cause)) {
              return Effect.failCause(cause);
            }
            orphanedDeliveryIds.add(ctx.delivery.id);
            deps.emitError?.("delivery_reconcile_failed", cause, ctx.delivery.recipientAgentId);
            return Effect.succeed({ outcome: "error" as const });
          }),
        );
        if (result.outcome === "requeued") {
          reconciled += 1;
          requeued += 1;
        } else if (result.outcome === "completed") {
          reconciled += 1;
          completed += 1;
        } else if (result.outcome === "failed") {
          reconciled += 1;
          failed += 1;
        } else if (result.outcome === "interrupted") {
          reconciled += 1;
          interrupted += 1;
        }
      }

      return { reconciled, requeued, completed, failed, interrupted };
    },
  );

  const pruneRetention = Effect.fn("BootRecovery.pruneRetention")(function* (options?: {
    readonly pause?: boolean;
  }) {
    const pause = options?.pause ?? false;
    let threadActivitiesRemoved = 0;
    let syncTombstonesRemoved = 0;
    let cursor: RetentionPruneCursor | null = FIRST_RETENTION_PRUNE_CURSOR;

    while (cursor) {
      const from: RetentionPruneCursor = cursor;
      const startedNanos = yield* Clock.currentTimeNanos;
      const nowMs = yield* Clock.currentTimeMillis;
      const batch = yield* Effect.try({
        try: () => pruneRetentionBatch(deps.database.connection, from, nowMs),
        catch: (cause) => new BootRecoveryError({ stage: "prune-retention", cause }),
      }).pipe(
        Effect.catch((error) =>
          Effect.logWarning("Could not prune old OpenBot database retention records.", error).pipe(
            Effect.as(null),
          ),
        ),
      );
      if (!batch) break;
      threadActivitiesRemoved += batch.threadActivitiesRemoved;
      syncTombstonesRemoved += batch.syncTombstonesRemoved;
      cursor = batch.next;
      if (cursor && pause) {
        const workedNanos = (yield* Clock.currentTimeNanos) - startedNanos;
        const worked = Duration.nanos(workedNanos > 0n ? workedNanos : 0n);
        yield* Effect.sleep(
          Duration.max(RETENTION_PRUNE_PAUSE, Duration.times(worked, RETENTION_PRUNE_REST)),
        );
      }
    }

    return { threadActivitiesRemoved, syncTombstonesRemoved } satisfies RetentionPruneResult;
  });

  const runBootRecovery = Effect.fn("BootRecovery.runBootRecovery")(function* () {
    if (deps.recoverPersistedTurns) {
      yield* deps.recoverPersistedTurns().pipe(
        Effect.catch((error) =>
          Effect.sync(() => {
            deps.emitError?.("boot_persisted_turns_failed", error);
          }),
        ),
      );
    }

    markAllUnresolvedOrphaned();
    const deliverySummary = yield* reconcileUnresolvedDeliveries();

    if (deps.recoverChannels) {
      yield* deps.recoverChannels().pipe(
        Effect.catch((error) =>
          Effect.sync(() => {
            deps.emitError?.("boot_channel_recovery_failed", error);
          }),
        ),
      );
    }

    if (deps.reconcileRoutines) {
      yield* deps.reconcileRoutines().pipe(
        Effect.catch((error) =>
          Effect.sync(() => {
            deps.emitError?.("boot_routine_reconcile_failed", error);
          }),
        ),
      );
    }

    const nowMs = yield* Clock.currentTimeMillis;
    const nowIso = DateTime.formatIso(DateTime.makeUnsafe(nowMs));
    const db = deps.database.connection;

    const agentTasksRepaired = yield* Effect.try({
      try: () => repairDanglingAgentTasks(db, deps.mailbox, nowIso, dynamicIsTurnStillRunning),
      catch: (cause) => new BootRecoveryError({ stage: "repair-agent-tasks", cause }),
    });

    const routineRunsRepaired = yield* Effect.try({
      try: () =>
        repairDanglingRoutineRuns(
          db,
          deps.mailbox,
          "projection_routine_runs",
          "delivery_id",
          nowIso,
        ),
      catch: (cause) => new BootRecoveryError({ stage: "repair-routine-runs", cause }),
    });

    const channelRoutineRunsRepaired = yield* Effect.try({
      try: () =>
        repairDanglingRoutineRuns(
          db,
          deps.mailbox,
          "projection_channel_routine_runs",
          "request_message_id",
          nowIso,
        ),
      catch: (cause) => new BootRecoveryError({ stage: "repair-channel-routine-runs", cause }),
    });

    const retentionPruned = yield* pruneRetention();

    return {
      deliveriesReconciled: deliverySummary.reconciled,
      deliveriesRequeued: deliverySummary.requeued,
      deliveriesCompleted: deliverySummary.completed,
      deliveriesFailed: deliverySummary.failed,
      deliveriesInterrupted: deliverySummary.interrupted,
      agentTasksRepaired,
      routineRunsRepaired,
      channelRoutineRunsRepaired,
      retentionPruned,
    } satisfies BootRecoveryReport;
  });

  const stopPeriodicMaintenance = Effect.fn("BootRecovery.stopPeriodicMaintenance")(function* () {
    const fiber = maintenanceFiber;
    maintenanceFiber = null;
    if (fiber) {
      yield* Fiber.interrupt(fiber).pipe(Effect.ignore);
    }
  });

  const startPeriodicMaintenance = Effect.fn("BootRecovery.startPeriodicMaintenance")(function* () {
    if (maintenanceFiber) return;
    const cycle = Effect.gen(function* () {
      yield* pruneRetention({ pause: true });
      if (deps.compactThreadEvents) {
        yield* deps
          .compactThreadEvents()
          .pipe(
            Effect.catch((error) =>
              Effect.logWarning("Could not compact OpenBot thread events.", error),
            ),
          );
      }
    });
    maintenanceFiber = yield* Effect.forkIn(
      Effect.sleep(THREAD_EVENT_COMPACTION_START_DELAY).pipe(
        Effect.andThen(
          cycle.pipe(
            Effect.andThen(Effect.sleep(THREAD_EVENT_COMPACTION_INTERVAL)),
            Effect.forever,
          ),
        ),
      ),
      scope,
    );
  });

  yield* Effect.addFinalizer(() => stopPeriodicMaintenance());

  return {
    orphanDeliveriesOf,
    orphanDeliveriesOfAgent,
    isOrphanedDelivery,
    hasOrphanedOwnChatDelivery,
    markAllUnresolvedOrphaned,
    reconcileUnresolvedDeliveries,
    pruneRetention,
    runBootRecovery,
    setTurnInspector: (inspectTurn, isTurnStillRunning) => {
      dynamicInspectTurn = inspectTurn;
      if (isTurnStillRunning !== undefined) {
        dynamicIsTurnStillRunning = isTurnStillRunning;
      }
    },
    startPeriodicMaintenance,
    stopPeriodicMaintenance,
  };
});
