import { OpenBotChannelError } from "@t3tools/contracts/openbotChannels";
import type { OpenBotMessagingPlatform } from "@t3tools/contracts/openbotIntegrations";
import type { MessagingPostFailure, OpenBotDatabase } from "@t3tools/openbot-vendor";
import { WhatsAppPostNeedsConfirmation } from "@t3tools/openbot-vendor/whatsapp";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";

import {
  OPENBOT_ROUTINE_RESULT_DELIVERY_REASONS,
  OPENBOT_ROUTINE_RESULT_DELIVERY_STATUSES,
  type OpenBotRoutineResultAction,
  type OpenBotRoutineResultConnectionOption,
  type OpenBotRoutineResultDelivery,
  type OpenBotRoutineResultDeliveryReason,
  type OpenBotRoutineResultDeliveryStatus,
  type OpenBotRoutineResultDestination,
  type OpenBotRoutineResultDestinationInput,
  type OpenBotRoutineResultPlace,
  type OpenBotRoutineResultResult,
  type OpenBotRoutineResultsSnapshot,
} from "../../../../packages/contracts/src/openbotRoutineResults.ts";

const SWEEP_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
const ROUTINE_RESULT_EXPIRY_MS = 24 * 60 * 60 * 1000;
const FIRST_RETRY_MS = 60 * 1000;
const LONGEST_RETRY_MS = 15 * 60 * 1000;
const TEAMMATE_ANSWER_WAIT_MS = 24 * 60 * 60 * 1000;
const DELIVERY_LIST_LIMIT = 50;

const ROUTINE_NO_UPDATE_MARKER = "[[no-update]]";
const HERMES_SILENT_MARKER = "[silent]";

const MESSAGING_PLATFORMS: readonly OpenBotMessagingPlatform[] = [
  "telegram",
  "discord",
  "slack",
  "whatsapp",
  "whatsapp-agent",
];

export interface RoutineResultConnectionInfo {
  readonly id: string;
  readonly platform: OpenBotMessagingPlatform;
  readonly name: string;
  readonly enabled: boolean;
  readonly defaultChatId?: string | null;
}

export interface FinishedRoutineRun {
  readonly runId: string;
  readonly routineId: string;
  readonly agentId: string;
  readonly routineName: string;
  readonly answer: string | null;
  readonly deliveryId?: string | null;
  readonly turnId?: string | null;
  readonly quiet?: boolean;
  readonly status?: "completed" | "failed" | "cancelled" | "interrupted";
  readonly endedAt?: string;
}

export interface BotRoutineResultsOptions {
  readonly listConnections: () => ReadonlyArray<RoutineResultConnectionInfo>;
  readonly listPlaces?: (
    connectionId: string,
  ) => Effect.Effect<ReadonlyArray<OpenBotRoutineResultPlace>, OpenBotChannelError>;
  readonly post: (
    connectionId: string,
    placeId: string,
    markdown: string,
  ) => Effect.Effect<{ readonly posted: true } | { readonly failure: MessagingPostFailure }>;
  readonly runTurns?: (
    deliveryId: string,
  ) => { readonly turnIds: readonly string[]; readonly waiting: boolean } | null;
  readonly turnAnswer?: (agentId: string, turnId: string) => string | null;
  readonly changed?: (agentIds: readonly string[]) => void;
  readonly now?: () => number;
}

interface OutgoingDelivery {
  readonly runId: string;
  readonly agentId: string;
  readonly destination: OpenBotRoutineResultDestination;
  readonly text: string;
  readonly attempts: number;
  readonly expiresAt: string;
}

interface PendingRunRow {
  readonly runId: string;
  readonly routineId: string;
  readonly agentId: string;
  readonly routineName: string;
  readonly deliveryId: string | null;
  readonly endedAt: string;
  readonly destination: OpenBotRoutineResultDestination;
}

type SqlRow = Readonly<Record<string, unknown>>;

const isOpenBotChannelError = Schema.is(OpenBotChannelError);

const isSqlRow = (value: unknown): value is SqlRow =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const asSqlRow = (value: unknown): SqlRow | null => (isSqlRow(value) ? value : null);

const asSqlRows = (value: unknown): SqlRow[] =>
  Array.isArray(value) ? value.filter(isSqlRow) : [];

const isOneOf = <T extends string>(values: readonly T[], value: unknown): value is T =>
  typeof value === "string" && values.some((item) => item === value);

const nullableString = (value: unknown): string | null =>
  value === null || value === undefined ? null : String(value);

const isoFromMs = (ms: number): string => DateTime.formatIso(DateTime.makeUnsafe(ms));

const parseIsoMs = (iso: string): number => DateTime.toEpochMillis(DateTime.makeUnsafe(iso));

const toDestination = (row: SqlRow): OpenBotRoutineResultDestination => ({
  connectionId: String(row.connection_id),
  platform: isOneOf(MESSAGING_PLATFORMS, row.platform) ? row.platform : "slack",
  connectionName: String(row.connection_name),
  placeId: String(row.place_id),
  placeName: String(row.place_name),
});

const toDelivery = (row: SqlRow): OpenBotRoutineResultDelivery => ({
  runId: String(row.run_id),
  routineId: String(row.routine_id),
  agentId: String(row.agent_id),
  status: isOneOf(OPENBOT_ROUTINE_RESULT_DELIVERY_STATUSES, row.status)
    ? (row.status as OpenBotRoutineResultDeliveryStatus)
    : "failed",
  reason: isOneOf(OPENBOT_ROUTINE_RESULT_DELIVERY_REASONS, row.reason)
    ? (row.reason as OpenBotRoutineResultDeliveryReason)
    : null,
  attempts: Number(row.attempts),
  destination: toDestination(row),
  updatedAt: String(row.updated_at),
  sentAt: nullableString(row.sent_at),
});

const expiryAt = (isoNow: string): string =>
  isoFromMs(parseIsoMs(isoNow) + ROUTINE_RESULT_EXPIRY_MS);

const retryDelayMs = (attempts: number): number =>
  Math.min(LONGEST_RETRY_MS, FIRST_RETRY_MS * 2 ** Math.max(0, attempts - 1));

export const isRoutineResultNoUpdate = (text: string): boolean => {
  const trimmed = text.trim();
  return (
    trimmed.length === 0 ||
    trimmed === ROUTINE_NO_UPDATE_MARKER ||
    trimmed.toLowerCase() === HERMES_SILENT_MARKER
  );
};

export const formatRoutineResultText = (routineName: string, answer: string): string =>
  `**${routineName}**\n\n${answer.trim()}`;

const notFound = (message: string) => new OpenBotChannelError({ reason: "not-found", message });

const refused = (message: string) => new OpenBotChannelError({ reason: "refused", message });

const failed = (error: unknown, fallback: string) =>
  isOpenBotChannelError(error)
    ? error
    : new OpenBotChannelError({
        reason: "failed",
        message: error instanceof Error && error.message.length > 0 ? error.message : fallback,
      });

export const makeBotRoutineResults = Effect.fn("OpenBot.routineResults")(function* (
  database: OpenBotDatabase,
  options: BotRoutineResultsOptions,
) {
  const db = database.connection;
  db.exec(`CREATE TABLE IF NOT EXISTS t3_routine_result_answers (
    run_id TEXT PRIMARY KEY,
    agent_id TEXT NOT NULL,
    turn_id TEXT,
    routine_id TEXT NOT NULL,
    routine_name TEXT NOT NULL,
    answer TEXT,
    quiet INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'completed',
    ended_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS t3_routine_result_answers_turn
    ON t3_routine_result_answers(agent_id, turn_id);
  CREATE TABLE IF NOT EXISTS t3_routine_result_turn_answers (
    agent_id TEXT NOT NULL,
    turn_id TEXT NOT NULL,
    run_id TEXT NOT NULL,
    answer TEXT,
    quiet INTEGER NOT NULL DEFAULT 0,
    ended_at TEXT NOT NULL,
    PRIMARY KEY (agent_id, turn_id)
  );`);
  const lock = yield* Semaphore.make(1);
  const sweepScope = Scope.makeUnsafe();
  const nowMs = () => (options.now ?? (() => DateTime.toEpochMillis(DateTime.nowUnsafe())))();
  let sweeping = false;
  let sweepAgain = false;
  let retryTimer: Fiber.Fiber<void> | null = null;
  let waitEndsAt: string | null = null;
  let closed = false;

  const routineOwner = (routineId: string): string | null => {
    const row = asSqlRow(
      db
        .prepare("SELECT agent_id FROM projection_agent_routines WHERE routine_id = ?")
        .get(routineId),
    );
    return row ? String(row.agent_id) : null;
  };

  const requireRoutineOwner = (
    agentId: string,
    routineId: string,
  ): Effect.Effect<void, OpenBotChannelError> =>
    Effect.suspend(() =>
      routineOwner(routineId) === agentId
        ? Effect.void
        : Effect.fail(notFound("That routine no longer exists.")),
    );

  const readDestination = (routineId: string): OpenBotRoutineResultDestination | null => {
    const row = asSqlRow(
      db.prepare("SELECT * FROM routine_result_destinations WHERE routine_id = ?").get(routineId),
    );
    return row ? toDestination(row) : null;
  };

  const readDeliveryByRunId = (runId: string): OpenBotRoutineResultDelivery | null => {
    const row = asSqlRow(
      db
        .prepare("SELECT * FROM routine_result_deliveries WHERE run_id = ? AND status <> 'quiet'")
        .get(runId),
    );
    return row ? toDelivery(row) : null;
  };

  const deliveryOwner = (runId: string): string | null => {
    const row = asSqlRow(
      db.prepare("SELECT agent_id FROM routine_result_deliveries WHERE run_id = ?").get(runId),
    );
    return row ? String(row.agent_id) : null;
  };

  const ensureConnectionProjection = (
    connection: RoutineResultConnectionInfo,
    isoNow: string,
  ): void => {
    // Migration 0037 links routine_result_destinations.connection_id to projection_messaging_connections.
    db.prepare(
      `INSERT INTO projection_messaging_connections
         (connection_id, platform, workspace_id, workspace_name, enabled, created_at, updated_at)
       VALUES (?, ?, ?, ?, 1, ?, ?)
       ON CONFLICT(connection_id) DO UPDATE SET
         platform = excluded.platform,
         workspace_name = excluded.workspace_name,
         enabled = 1,
         updated_at = excluded.updated_at`,
    ).run(connection.id, connection.platform, connection.id, connection.name, isoNow, isoNow);
  };

  const saveDestinationRow = (
    routineId: string,
    destination: OpenBotRoutineResultDestination | null,
    isoNow: string,
  ): OpenBotRoutineResultDestination | null => {
    if (!destination) {
      db.exec("BEGIN");
      try {
        db.prepare("DELETE FROM routine_result_destinations WHERE routine_id = ?").run(routineId);
        db.prepare(
          `UPDATE routine_result_deliveries
             SET status = 'failed', reason = 'stopped', next_attempt_at = NULL, updated_at = ?
           WHERE routine_id = ? AND status = 'pending'`,
        ).run(isoNow, routineId);
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
      return null;
    }
    db.prepare(
      `INSERT INTO routine_result_destinations
         (routine_id, connection_id, platform, connection_name, place_id, place_name, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(routine_id) DO UPDATE SET
         platform = excluded.platform,
         connection_name = excluded.connection_name,
         place_name = excluded.place_name,
         updated_at = CASE
           WHEN connection_id = excluded.connection_id AND place_id = excluded.place_id THEN updated_at
           ELSE excluded.updated_at
         END,
         connection_id = excluded.connection_id,
         place_id = excluded.place_id`,
    ).run(
      routineId,
      destination.connectionId,
      destination.platform,
      destination.connectionName,
      destination.placeId,
      destination.placeName,
      isoNow,
    );
    return readDestination(routineId);
  };

  const insertDeliveryRow = (
    run: {
      readonly runId: string;
      readonly routineId: string;
      readonly agentId: string;
      readonly destination: OpenBotRoutineResultDestination;
    },
    text: string | null,
    isoNow: string,
  ): void => {
    db.prepare(
      `INSERT OR IGNORE INTO routine_result_deliveries
         (run_id, routine_id, agent_id, connection_id, platform, connection_name, place_id, place_name, text,
          status, next_attempt_at, expires_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      run.runId,
      run.routineId,
      run.agentId,
      run.destination.connectionId,
      run.destination.platform,
      run.destination.connectionName,
      run.destination.placeId,
      run.destination.placeName,
      text,
      text === null ? "quiet" : "pending",
      text === null ? null : isoNow,
      text === null ? null : expiryAt(isoNow),
      isoNow,
      isoNow,
    );
  };

  const runsWithoutDelivery = (sinceIso: string): PendingRunRow[] => {
    const hasDestination = db.prepare("SELECT 1 FROM routine_result_destinations LIMIT 1").get();
    if (!hasDestination) return [];
    const hasMailboxTable = Boolean(
      db
        .prepare(
          "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 't3_mailbox_deliveries'",
        )
        .get(),
    );
    const completedDeliveryClause = hasMailboxTable
      ? `(EXISTS (
          SELECT 1 FROM t3_mailbox_deliveries AS queued
           WHERE queued.delivery_id = run.delivery_id
             AND json_extract(queued.delivery_json, '$.context.delivery.status') = 'completed'
        ) OR EXISTS (
          SELECT 1 FROM projection_deliveries AS legacy
           WHERE legacy.delivery_id = run.delivery_id AND legacy.status = 'completed'
        ))`
      : `EXISTS (
          SELECT 1 FROM projection_deliveries AS legacy
           WHERE legacy.delivery_id = run.delivery_id AND legacy.status = 'completed'
        )`;
    return asSqlRows(
      db
        .prepare(
          `SELECT run.run_id, run.routine_id, run.agent_id, run.routine_name, run.delivery_id,
                  run.updated_at AS run_updated_at, destination.*
             FROM projection_routine_runs AS run
             JOIN routine_result_destinations AS destination ON destination.routine_id = run.routine_id
            WHERE run.status IN ('succeeded', 'failed')
              AND (run.status = 'succeeded'
                OR (run.status = 'failed' AND ${completedDeliveryClause}))
              AND run.updated_at >= ?
              AND run.updated_at >= destination.updated_at
              AND NOT EXISTS (
                SELECT 1 FROM routine_result_deliveries AS delivery WHERE delivery.run_id = run.run_id
              )
            ORDER BY run.updated_at, run.run_id`,
        )
        .all(sinceIso),
    ).map((row) => ({
      runId: String(row.run_id),
      routineId: String(row.routine_id),
      agentId: String(row.agent_id),
      routineName: String(row.routine_name),
      deliveryId: nullableString(row.delivery_id),
      endedAt: String(row.run_updated_at),
      destination: toDestination(row),
    }));
  };

  const dueDeliveries = (isoNow: string): OutgoingDelivery[] =>
    asSqlRows(
      db
        .prepare(
          `SELECT * FROM routine_result_deliveries
            WHERE status = 'pending' AND next_attempt_at <= ? AND text IS NOT NULL
            ORDER BY next_attempt_at, run_id`,
        )
        .all(isoNow),
    ).map((row) => ({
      runId: String(row.run_id),
      agentId: String(row.agent_id),
      destination: toDestination(row),
      text: String(row.text),
      attempts: Number(row.attempts),
      expiresAt: String(row.expires_at),
    }));

  const nextAttemptAt = (): string | null => {
    const row = asSqlRow(
      db
        .prepare(
          "SELECT MIN(next_attempt_at) AS next FROM routine_result_deliveries WHERE status = 'pending'",
        )
        .get(),
    );
    return row ? nullableString(row.next) : null;
  };

  const claimDelivery = (runId: string, isoNow: string): boolean => {
    const result = db
      .prepare(
        `UPDATE routine_result_deliveries
            SET status = 'sending', attempts = attempts + 1, updated_at = ?
          WHERE run_id = ? AND status = 'pending'`,
      )
      .run(isoNow, runId);
    return Number(result.changes) > 0;
  };

  const markSent = (runId: string, isoNow: string): void => {
    db.prepare(
      `UPDATE routine_result_deliveries
          SET status = 'sent', reason = NULL, next_attempt_at = NULL, sent_at = ?, updated_at = ?
        WHERE run_id = ? AND status = 'sending'`,
    ).run(isoNow, isoNow, runId);
  };

  const retryDeliveryAt = (runId: string, nextIso: string, isoNow: string): void => {
    db.prepare(
      `UPDATE routine_result_deliveries
          SET status = 'pending', next_attempt_at = ?, updated_at = ?
        WHERE run_id = ? AND status = 'sending'`,
    ).run(nextIso, isoNow, runId);
  };

  const endDelivery = (
    runId: string,
    status: "failed" | "uncertain",
    reason: OpenBotRoutineResultDeliveryReason,
    isoNow: string,
  ): void => {
    db.prepare(
      `UPDATE routine_result_deliveries
          SET status = ?, reason = ?, next_attempt_at = NULL, updated_at = ?
        WHERE run_id = ? AND status IN ('pending', 'sending')`,
    ).run(status, reason, isoNow, runId);
  };

  const interruptSending = (isoNow: string): string[] => {
    const agents = asSqlRows(
      db
        .prepare("SELECT DISTINCT agent_id FROM routine_result_deliveries WHERE status = 'sending'")
        .all(),
    ).map((row) => String(row.agent_id));
    db.prepare(
      `UPDATE routine_result_deliveries
          SET status = 'uncertain', reason = 'restart', next_attempt_at = NULL, updated_at = ?
        WHERE status = 'sending'`,
    ).run(isoNow);
    return agents;
  };

  const isQuietRun = (run: FinishedRoutineRun): boolean =>
    run.quiet === true ||
    run.status === "failed" ||
    run.status === "cancelled" ||
    run.status === "interrupted" ||
    run.answer === null ||
    isRoutineResultNoUpdate(run.answer);

  const persistAnswerSummary = (run: FinishedRoutineRun, isoNow: string): void => {
    const quiet = isQuietRun(run);
    if (run.turnId) {
      db.prepare(
        `INSERT OR REPLACE INTO t3_routine_result_turn_answers
           (agent_id, turn_id, run_id, answer, quiet, ended_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      ).run(run.agentId, run.turnId, run.runId, quiet ? null : run.answer, quiet ? 1 : 0, isoNow);
    }
    const owner = routineOwner(run.routineId);
    if (owner !== null && owner !== run.agentId) {
      return;
    }
    db.prepare(
      `INSERT OR REPLACE INTO t3_routine_result_answers
         (run_id, agent_id, turn_id, routine_id, routine_name, answer, quiet, status, ended_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      run.runId,
      run.agentId,
      run.turnId ?? null,
      run.routineId,
      run.routineName,
      quiet ? null : run.answer,
      quiet ? 1 : 0,
      run.status ?? "completed",
      isoNow,
    );
  };

  const readTurnAnswer = (
    agentId: string,
    turnId: string,
  ):
    | { readonly found: true; readonly answer: string | null; readonly quiet: boolean }
    | { readonly found: false } => {
    const byTurn = asSqlRow(
      db
        .prepare(
          "SELECT answer, quiet FROM t3_routine_result_turn_answers WHERE agent_id = ? AND turn_id = ? LIMIT 1",
        )
        .get(agentId, turnId),
    );
    if (byTurn) {
      return {
        found: true,
        answer: nullableString(byTurn.answer),
        quiet: Number(byTurn.quiet) === 1,
      };
    }
    const live = options.turnAnswer?.(agentId, turnId) ?? null;
    if (live) {
      return { found: true, answer: live, quiet: false };
    }
    return { found: false };
  };

  const recordPendingAnswers = (sinceIso: string, isoNow: string): Set<string> => {
    const touched = new Set<string>();
    const waitedSince = isoFromMs(parseIsoMs(isoNow) - TEAMMATE_ANSWER_WAIT_MS);
    waitEndsAt = null;
    for (const run of runsWithoutDelivery(sinceIso)) {
      const turns = run.deliveryId && options.runTurns ? options.runTurns(run.deliveryId) : null;
      if (turns?.waiting && run.endedAt > waitedSince) {
        const endsAt = isoFromMs(parseIsoMs(run.endedAt) + TEAMMATE_ANSWER_WAIT_MS);
        if (!waitEndsAt || endsAt < waitEndsAt) waitEndsAt = endsAt;
        continue;
      }
      let matched = false;
      let output: string | null = null;
      for (const turnId of turns?.turnIds ?? []) {
        const found = readTurnAnswer(run.agentId, turnId);
        if (!found.found) continue;
        matched = true;
        output = found.quiet ? null : found.answer;
        if (found.quiet || output) break;
      }
      if (!matched) {
        const byRun = asSqlRow(
          db
            .prepare(
              "SELECT answer, quiet FROM t3_routine_result_answers WHERE run_id = ? AND agent_id = ?",
            )
            .get(run.runId, run.agentId),
        );
        if (byRun) {
          matched = true;
          output = Number(byRun.quiet) === 1 ? null : nullableString(byRun.answer);
        }
      }
      if (!matched && !options.turnAnswer) {
        continue;
      }
      const answer = output && !isRoutineResultNoUpdate(output) ? output : null;
      insertDeliveryRow(
        run,
        answer ? formatRoutineResultText(run.routineName, answer) : null,
        isoNow,
      );
      if (answer) touched.add(run.agentId);
    }
    return touched;
  };

  const sendOutgoing = Effect.fn("OpenBot.routineResultsSend")(function* (item: OutgoingDelivery) {
    const startedMs = nowMs();
    const startedIso = isoFromMs(startedMs);
    if (item.expiresAt <= startedIso) {
      endDelivery(item.runId, "failed", "expired", startedIso);
      return;
    }
    if (!claimDelivery(item.runId, startedIso)) return;

    const result = yield* options
      .post(item.destination.connectionId, item.destination.placeId, item.text)
      .pipe(
        Effect.provideService(WhatsAppPostNeedsConfirmation, true),
        Effect.onError((cause) =>
          Effect.sync(() =>
            endDelivery(
              item.runId,
              "uncertain",
              Cause.hasInterruptsOnly(cause) ? "restart" : "send-failed",
              isoFromMs(nowMs()),
            ),
          ),
        ),
      );

    const finishedMs = nowMs();
    const finishedIso = isoFromMs(finishedMs);
    if ("posted" in result) {
      markSent(item.runId, finishedIso);
      return;
    }
    switch (result.failure) {
      case "not-running": {
        const attempts = item.attempts + 1;
        const nextIso = isoFromMs(finishedMs + retryDelayMs(attempts));
        if (nextIso >= item.expiresAt) {
          endDelivery(item.runId, "failed", "expired", finishedIso);
        } else {
          retryDeliveryAt(item.runId, nextIso, finishedIso);
        }
        return;
      }
      case "gone":
        endDelivery(item.runId, "failed", "connection-gone", finishedIso);
        return;
      case "refused":
        endDelivery(item.runId, "failed", "refused", finishedIso);
        return;
      case "unknown":
        endDelivery(item.runId, "uncertain", "send-failed", finishedIso);
        return;
    }
  });

  const scheduleNext = Effect.fn("OpenBot.routineResultsSchedule")(function* (shortestMs: number) {
    const previous = retryTimer;
    retryTimer = null;
    if (previous) {
      yield* Fiber.interrupt(previous);
    }
    if (closed) return;
    const attemptAt = nextAttemptAt();
    const next =
      attemptAt && waitEndsAt
        ? attemptAt < waitEndsAt
          ? attemptAt
          : waitEndsAt
        : (attemptAt ?? waitEndsAt);
    if (!next) return;
    const delayMs = Math.max(shortestMs, parseIsoMs(next) - nowMs());
    retryTimer = yield* Effect.forkDetach(
      Effect.sleep(Duration.millis(delayMs)).pipe(
        Effect.andThen(
          Effect.sync(() => {
            retryTimer = null;
          }),
        ),
        Effect.andThen(() => sweep()),
      ),
    );
  });

  const sweepOnce = Effect.fn("OpenBot.routineResultsSweepOnce")(function* () {
    const currentMs = nowMs();
    const currentIso = isoFromMs(currentMs);
    const touched = recordPendingAnswers(isoFromMs(currentMs - SWEEP_WINDOW_MS), currentIso);
    for (const item of dueDeliveries(currentIso)) {
      yield* sendOutgoing(item);
      touched.add(item.agentId);
    }
    if (touched.size > 0) {
      options.changed?.([...touched]);
    }
  });

  const sweep: () => Effect.Effect<void> = Effect.fn("OpenBot.routineResultsSweep")(function* () {
    if (closed) return;
    if (sweeping) {
      sweepAgain = true;
      return;
    }
    sweeping = true;
    let sweepFailed = false;
    try {
      do {
        sweepAgain = false;
        yield* lock.withPermit(sweepOnce()).pipe(
          Effect.catchCause((cause) =>
            Effect.sync(() => {
              sweepFailed = true;
              return cause;
            }).pipe(
              Effect.flatMap((caught) =>
                Effect.logWarning("Routine result sweep failed.", { cause: String(caught) }),
              ),
            ),
          ),
        );
      } while (sweepAgain && !closed);
    } finally {
      sweeping = false;
    }
    yield* scheduleNext(sweepFailed ? FIRST_RETRY_MS : 0).pipe(Effect.ignoreCause);
  });

  const listOptions = Effect.fn("OpenBot.routineResultsOptions")(function* () {
    const enabled = options.listConnections().filter((connection) => connection.enabled);
    const results: OpenBotRoutineResultConnectionOption[] = [];
    for (const connection of enabled) {
      let places: OpenBotRoutineResultPlace[] = [];
      let placesFailed = false;
      if (options.listPlaces) {
        const fetched = yield* options.listPlaces(connection.id).pipe(
          Effect.map((items) => ({ ok: true as const, items })),
          Effect.orElseSucceed(() => ({ ok: false as const, items: [] as const })),
        );
        if (fetched.ok) {
          places = [...fetched.items];
        } else {
          placesFailed = true;
        }
      }
      if (places.length === 0 && !placesFailed && connection.defaultChatId) {
        places = [{ id: connection.defaultChatId, name: connection.defaultChatId }];
      }
      results.push({
        connectionId: connection.id,
        platform: connection.platform,
        connectionName: connection.name,
        places,
        placesFailed,
      });
    }
    return results;
  });

  const destination = Effect.fn("OpenBot.routineResultsDestination")(function* (input: {
    readonly agentId: string;
    readonly routineId: string;
  }) {
    yield* requireRoutineOwner(input.agentId, input.routineId);
    return yield* Effect.try({
      try: () => readDestination(input.routineId),
      catch: (error) => failed(error, "Could not read routine result destination."),
    });
  });

  const setDestination = Effect.fn("OpenBot.routineResultsSetDestination")(function* (input: {
    readonly agentId: string;
    readonly routineId: string;
    readonly destination: OpenBotRoutineResultDestinationInput | null;
  }) {
    yield* requireRoutineOwner(input.agentId, input.routineId);
    const saved = yield* Effect.try({
      try: () => {
        const isoNow = isoFromMs(nowMs());
        if (!input.destination) {
          return saveDestinationRow(input.routineId, null, isoNow);
        }
        const chosen = input.destination;
        const connection = options
          .listConnections()
          .find((candidate) => candidate.id === chosen.connectionId && candidate.enabled);
        if (!connection) {
          throw refused("That messaging connection is not active.");
        }
        ensureConnectionProjection(connection, isoNow);
        return saveDestinationRow(
          input.routineId,
          {
            connectionId: connection.id,
            platform: connection.platform,
            connectionName: connection.name,
            placeId: chosen.placeId,
            placeName: chosen.placeName,
          },
          isoNow,
        );
      },
      catch: (error) => failed(error, "Could not update routine result destination."),
    });
    options.changed?.([input.agentId]);
    return saved;
  });

  const deliveries = Effect.fn("OpenBot.routineResultsDeliveries")(function* (input: {
    readonly agentId: string;
    readonly routineId: string;
  }) {
    yield* requireRoutineOwner(input.agentId, input.routineId);
    return yield* Effect.try({
      try: () =>
        asSqlRows(
          db
            .prepare(
              `SELECT * FROM routine_result_deliveries
                WHERE routine_id = ? AND status <> 'quiet'
                ORDER BY created_at DESC, run_id
                LIMIT ?`,
            )
            .all(input.routineId, DELIVERY_LIST_LIMIT),
        ).map(toDelivery),
      catch: (error) => failed(error, "Could not list routine result deliveries."),
    });
  });

  const triggerSweep = Effect.fn("OpenBot.routineResultsTriggerSweep")(function* () {
    if (closed) return;
    yield* Effect.forkIn(sweep(), sweepScope, { startImmediately: true });
  });

  const resend = Effect.fn("OpenBot.routineResultsResend")(function* (input: {
    readonly agentId: string;
    readonly runId: string;
  }) {
    const accepted = yield* Effect.try({
      try: () => {
        if (deliveryOwner(input.runId) !== input.agentId) {
          throw notFound("Routine result delivery not found.");
        }
        const isoNow = isoFromMs(nowMs());
        const result = db
          .prepare(
            `UPDATE routine_result_deliveries
                SET status = 'pending', reason = NULL, attempts = 0,
                    next_attempt_at = ?, expires_at = ?, updated_at = ?
              WHERE run_id = ? AND status IN ('sent', 'failed', 'uncertain') AND text IS NOT NULL`,
          )
          .run(isoNow, expiryAt(isoNow), isoNow, input.runId);
        return Number(result.changes) > 0;
      },
      catch: (error) => failed(error, "Could not resend routine result delivery."),
    });
    if (accepted) {
      options.changed?.([input.agentId]);
      yield* triggerSweep();
    }
    return accepted;
  });

  const recordAnswer = Effect.fn("OpenBot.routineResultsRecordAnswer")(function* (
    run: FinishedRoutineRun,
  ): Effect.fn.Return<void, OpenBotChannelError> {
    const isoNow = run.endedAt ?? isoFromMs(nowMs());
    yield* Effect.try({
      try: () => persistAnswerSummary(run, isoNow),
      catch: (error) => failed(error, "Could not persist routine result answer."),
    });
  });

  const hasPendingFlowOrTeammates = (run: FinishedRoutineRun): boolean => {
    try {
      const link = asSqlRow(
        db
          .prepare("SELECT 1 AS found FROM routine_flow_links WHERE routine_id = ? LIMIT 1")
          .get(run.routineId),
      );
      if (link) return true;
    } catch {
      // Table may not exist in minimal unit-test databases.
    }
    if (run.deliveryId && options.runTurns) {
      const turns = options.runTurns(run.deliveryId);
      if (turns?.waiting) return true;
    }
    return false;
  };

  const onRoutineFinished = Effect.fn("OpenBot.routineResultsOnFinished")(function* (
    run: FinishedRoutineRun,
  ): Effect.fn.Return<OpenBotRoutineResultDelivery | null, OpenBotChannelError> {
    const isoNow = run.endedAt ?? isoFromMs(nowMs());
    yield* Effect.try({
      try: () => persistAnswerSummary(run, isoNow),
      catch: (error) => failed(error, "Could not persist routine result answer."),
    });
    if (hasPendingFlowOrTeammates(run)) return null;

    const dest = yield* Effect.try({
      try: () => readDestination(run.routineId),
      catch: (error) => failed(error, "Could not check routine result destination."),
    });
    if (!dest) return null;

    const text =
      !isQuietRun(run) && run.answer !== null
        ? formatRoutineResultText(run.routineName, run.answer)
        : null;

    yield* Effect.try({
      try: () => {
        insertDeliveryRow(
          {
            runId: run.runId,
            routineId: run.routineId,
            agentId: run.agentId,
            destination: dest,
          },
          text,
          isoNow,
        );
      },
      catch: (error) => failed(error, "Could not record routine result delivery."),
    });

    if (text === null) return null;
    yield* triggerSweep();
    return yield* Effect.try({
      try: () => readDeliveryByRunId(run.runId),
      catch: (error) => failed(error, "Could not read routine result delivery."),
    });
  });

  const recover = Effect.fn("OpenBot.routineResultsRecover")(function* () {
    const touched = yield* lock.withPermit(
      Effect.sync(() => interruptSending(isoFromMs(nowMs()))).pipe(
        Effect.catchCause(() => Effect.succeed([] as string[])),
      ),
    );
    if (touched.length > 0) {
      options.changed?.(touched);
    }
    yield* sweep();
  });

  const action = Effect.fn("OpenBot.routineResultsAction")(function* (
    input: OpenBotRoutineResultAction,
  ): Effect.fn.Return<OpenBotRoutineResultResult, OpenBotChannelError> {
    switch (input._tag) {
      case "options": {
        const connections = yield* listOptions();
        return { _tag: "options", connections };
      }
      case "destination": {
        const dest = yield* destination(input);
        return { _tag: "destination", destination: dest };
      }
      case "setDestination": {
        const dest = yield* setDestination(input);
        return { _tag: "destination", destination: dest };
      }
      case "deliveries": {
        const items = yield* deliveries(input);
        return { _tag: "deliveries", deliveries: items };
      }
      case "resend": {
        const accepted = yield* resend(input);
        return { _tag: "resent", runId: input.runId, accepted };
      }
    }
  });

  const close = Effect.fn("OpenBot.routineResultsClose")(function* () {
    closed = true;
    const active = retryTimer;
    retryTimer = null;
    if (active) {
      yield* Fiber.interrupt(active);
    }
    yield* Scope.close(sweepScope, Exit.void);
  });

  const snapshot = Effect.fn("OpenBot.routineResultsSnapshot")(function* () {
    return yield* Effect.try({
      try: (): OpenBotRoutineResultsSnapshot => {
        const destRows = asSqlRows(db.prepare("SELECT * FROM routine_result_destinations").all());
        const destinations: Record<string, OpenBotRoutineResultDestination> = {};
        for (const row of destRows) {
          const routineId = String(row.routine_id);
          destinations[routineId] = toDestination(row);
        }
        const deliveryRows = asSqlRows(
          db
            .prepare(
              `SELECT * FROM routine_result_deliveries
                WHERE status <> 'quiet'
                ORDER BY created_at DESC, run_id
                LIMIT ?`,
            )
            .all(DELIVERY_LIST_LIMIT),
        );
        return {
          destinations,
          deliveries: deliveryRows.map(toDelivery),
        };
      },
      catch: (error) => failed(error, "Could not read routine results snapshot."),
    });
  });

  return {
    snapshot,
    options: listOptions,
    destination,
    setDestination,
    deliveries,
    resend,
    recordAnswer,
    onRoutineFinished,
    recover,
    sweep,
    triggerSweep,
    action,
    close,
  };
});
