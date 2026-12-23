import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { MailboxStore, OpenBotDatabase } from "@t3tools/openbot-vendor";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

import {
  BOOT_RETENTION_MS,
  FIRST_RETENTION_PRUNE_CURSOR,
  makeBootRecovery,
  MAX_ACTIVITIES_PER_THREAD,
  MAX_SYNC_TOMBSTONES_PER_OWNER,
  pruneRetentionBatch,
} from "./BootRecovery.ts";

describe("BootRecovery", () => {
  it.effect(
    "reconciles interrupted mailbox deliveries, dangling agent tasks, and stale routine runs on boot",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-boot-recovery-" });
        const database = new OpenBotDatabase(root);
        yield* database.initialize();
        yield* Effect.addFinalizer(() => Effect.sync(() => database.close()));
        const mailbox = new MailboxStore(database);

        const userReceipt = yield* mailbox.enqueue({
          sender: { kind: "user" },
          recipientAgentIds: ["bot-1"],
          text: "Check the deploy",
        });
        const userDeliveryId = userReceipt.deliveries[0]!.id;
        mailbox.setStatus(userDeliveryId, "running", { turnId: "turn-user" });

        const routineReceipt = yield* mailbox.enqueue({
          sender: {
            kind: "routine",
            routineId: "rt-1",
            runId: "run-1",
            routineName: "Daily check",
            scheduledFor: "2026-06-01T00:00:00.000Z",
          },
          recipientAgentIds: ["bot-1"],
          text: "Run check",
        });
        const routineDeliveryId = routineReceipt.deliveries[0]!.id;
        mailbox.setStatus(routineDeliveryId, "running", { turnId: "turn-routine" });

        const channelReceipt = yield* mailbox.enqueue({
          channelId: "chan-1",
          sender: { kind: "user" },
          recipientAgentIds: ["bot-1"],
          text: "Channel work",
        });
        const channelDeliveryId = channelReceipt.deliveries[0]!.id;
        mailbox.setStatus(channelDeliveryId, "starting");

        database.connection.exec(`
          CREATE TABLE IF NOT EXISTS t3_openbot_agent_tasks (
            id TEXT PRIMARY KEY,
            agent_id TEXT NOT NULL,
            thread_id TEXT NOT NULL,
            title TEXT NOT NULL,
            state TEXT NOT NULL,
            outcome TEXT,
            active_turn_id TEXT,
            error TEXT,
            updated_at TEXT NOT NULL
          );
        `);
        database.connection
          .prepare(
            `INSERT INTO t3_openbot_agent_tasks (id, agent_id, thread_id, title, state, outcome, active_turn_id, error, updated_at)
             VALUES ('task-stale', 'bot-1', 'thread-task', 'Stale task', 'running', NULL, 'turn-dead', NULL, '2026-01-01T00:00:00.000Z')`,
          )
          .run();

        const routineReports: string[] = [];
        const settled: Array<{ id: string; terminal: string }> = [];
        let channelRecoverCalled = false;

        const recovery = yield* makeBootRecovery({
          database,
          mailbox,
          mainThreadIdForAgent: () => "thread-main",
          inspectTurn: (context) => {
            if (context.delivery.id === routineDeliveryId) {
              return Effect.succeed({ status: "completed" as const, turnId: "turn-routine" });
            }
            return Effect.succeed({ status: "interrupted" as const });
          },
          recoverRoutineReport: (deliveryId) =>
            Effect.sync(() => {
              routineReports.push(deliveryId);
            }),
          recoverChannels: () =>
            Effect.sync(() => {
              channelRecoverCalled = true;
            }),
          deliverySettled: (id, terminal) => {
            settled.push({ id, terminal });
          },
        });

        const report = yield* recovery.runBootRecovery();

        expect(channelRecoverCalled).toBe(true);
        expect(report.deliveriesReconciled).toBe(3);
        expect(report.deliveriesRequeued).toBe(1);
        expect(report.deliveriesCompleted).toBe(1);
        expect(report.deliveriesInterrupted).toBe(1);
        expect(report.agentTasksRepaired).toBe(1);

        // User own-chat delivery was requeued cleanly without losing the message.
        expect(mailbox.getDelivery(userDeliveryId)?.delivery.status).toBe("queued");
        // Routine delivery discovered completed triggered routine report recovery.
        expect(mailbox.getDelivery(routineDeliveryId)?.delivery.status).toBe("completed");
        expect(routineReports).toEqual([routineDeliveryId]);
        // Channel delivery was marked interrupted and settled.
        expect(mailbox.getDelivery(channelDeliveryId)?.delivery.status).toBe("interrupted");
        expect(settled).toContainEqual({ id: channelDeliveryId, terminal: "interrupted" });

        const repairedTask = database.connection
          .prepare("SELECT state, outcome, active_turn_id FROM t3_openbot_agent_tasks WHERE id = ?")
          .get("task-stale") as { state: string; outcome: string; active_turn_id: string | null };
        expect(repairedTask).toEqual({
          state: "idle",
          outcome: "interrupted",
          active_turn_id: null,
        });
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "prunes expired thread activities beyond the latest 500 and sync tombstones beyond 1,001",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-boot-prune-" });
        const database = new OpenBotDatabase(root);
        yield* database.initialize();
        yield* Effect.addFinalizer(() => Effect.sync(() => database.close()));
        const db = database.connection;

        const nowMs = Date.UTC(2026, 6, 1, 0, 0, 0);
        const oldIso = DateTime.formatIso(DateTime.makeUnsafe(nowMs - BOOT_RETENTION_MS - 60_000));
        const recentIso = DateTime.formatIso(DateTime.makeUnsafe(nowMs - 60_000));

        db.prepare(
          `INSERT INTO projection_threads (thread_id, agent_id, title, active_turn_id, created_at, updated_at, last_event_sequence)
           VALUES ('thread-1', 'bot-1', 'Main', NULL, ?, ?, 1)`,
        ).run(oldIso, recentIso);

        const insertActivity = db.prepare(
          `INSERT INTO projection_thread_activities
           (activity_id, thread_id, turn_id, activity_type, payload_json, created_at, last_event_sequence)
           VALUES (?, 'thread-1', 'turn-1', 'tool', '{}', ?, ?)`,
        );
        // 5 old rows before the latest 500 recent rows => only those 5 should be pruned.
        for (let i = 1; i <= 5; i += 1) {
          insertActivity.run(`old-${i}`, oldIso, i);
        }
        for (let i = 6; i <= MAX_ACTIVITIES_PER_THREAD + 5; i += 1) {
          insertActivity.run(`new-${i}`, recentIso, i);
        }

        const insertTombstone = db.prepare(
          `INSERT INTO sync_message_changes (scope, owner_id, message_id, deleted)
           VALUES ('thread', 'thread-1', ?, ?)`,
        );
        for (let i = 1; i <= MAX_SYNC_TOMBSTONES_PER_OWNER + 4; i += 1) {
          insertTombstone.run(`msg-${i}`, i <= 3 ? 1 : 0);
        }

        let cursor: typeof FIRST_RETENTION_PRUNE_CURSOR | null = FIRST_RETENTION_PRUNE_CURSOR;
        let activitiesRemoved = 0;
        let tombstonesRemoved = 0;
        while (cursor) {
          const batch = pruneRetentionBatch(db, cursor, nowMs);
          activitiesRemoved += batch.threadActivitiesRemoved;
          tombstonesRemoved += batch.syncTombstonesRemoved;
          cursor = batch.next;
        }

        expect(activitiesRemoved).toBe(5);
        expect(tombstonesRemoved).toBe(3);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
