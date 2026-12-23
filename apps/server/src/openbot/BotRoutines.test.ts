import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { MailboxStore, OpenBotDatabase } from "@t3tools/openbot-vendor";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import {
  BotRoutines,
  ROUTINE_HOLD_FILE,
  clearRoutineHold,
  holdRoutinesOverRestart,
  takeRoutineHold,
  writeRoutineHold,
} from "./BotRoutines.ts";

describe("BotRoutines & MailboxStore.routineRunTurns", () => {
  it.effect(
    "persists routine hold markers asynchronously via fs/promises and merges restart windows",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-bot-routines-hold-" });
          const holdFile = path.join(dir, ROUTINE_HOLD_FILE);

          const t0 = DateTime.toDateUtc(DateTime.makeUnsafe("2026-12-22T10:00:00.000Z"));
          const t1 = DateTime.toDateUtc(DateTime.makeUnsafe("2026-12-22T10:02:00.000Z"));
          const t2 = DateTime.toDateUtc(DateTime.makeUnsafe("2026-12-22T10:04:00.000Z"));

          yield* Effect.promise(() => writeRoutineHold(holdFile, { since: t0, until: t1 }));
          yield* Effect.promise(() => holdRoutinesOverRestart(holdFile, t2));

          const taken = yield* Effect.promise(() => takeRoutineHold(holdFile));
          expect(taken).toEqual({ since: t0, until: t2, restart: true });

          // Consumed marker should be removed.
          expect(yield* Effect.promise(() => takeRoutineHold(holdFile))).toBeUndefined();

          // clearRoutineHold is safe even when already absent.
          yield* Effect.promise(() => clearRoutineHold(holdFile));
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "deleteRoutine stops active deliveries and cancels active runs before removing the routine",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-bot-routines-del-" });
          const database = yield* Effect.acquireRelease(
            Effect.sync(() => new OpenBotDatabase(stateDir)),
            (opened) => Effect.sync(() => opened.close()),
          );
          yield* database.initialize();
          const mailbox = new MailboxStore(database);
          const stopped: Array<{ botId: string; deliveryId: string }> = [];

          const routines = new BotRoutines(database, {
            mailbox,
            waitChats: () => Effect.succeed({ threadId: undefined, available: new Set() }),
            known: () => true,
            limited: () => false,
            schedule: () => {},
            canCheck: () => false,
            check: () => Effect.succeed(false),
            startCheck: () => Effect.void,
            messagesChanged: () => {},
            changed: () => {},
            stopDelivery: (botId, deliveryId) =>
              Effect.sync(() => {
                stopped.push({ botId, deliveryId });
              }),
          });

          const created = routines.create({
            agentId: "bot-a",
            name: "Daily report",
            instruction: "Send summary",
            active: true,
            timezone: "UTC",
            schedule: { kind: "daily", time: "09:00" },
          });
          const run = yield* routines.test("bot-a", created.id);
          expect(run?.deliveryId).toBeTruthy();

          const deleted = yield* routines.deleteRoutine("bot-a", created.id);
          expect(deleted).toBe(true);
          expect(stopped).toEqual([{ botId: "bot-a", deliveryId: run!.deliveryId! }]);
          expect(routines.getRecord("bot-a", created.id)).toBeNull();
          routines.dispose();
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "correlates routineRunTurns across sourceTurnId and one-way teammate updates (updatesFrom)",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-mailbox-turns-" });
          const database = yield* Effect.acquireRelease(
            Effect.sync(() => new OpenBotDatabase(stateDir)),
            (opened) => Effect.sync(() => opened.close()),
          );
          yield* database.initialize();
          const mailbox = new MailboxStore(database);

          const rootReceipt = yield* mailbox.enqueue({
            sender: {
              kind: "routine",
              routineId: "routine-1",
              runId: "run-1",
              routineName: "Standup",
              scheduledFor: "2026-12-22T09:00:00.000Z",
            },
            recipientAgentIds: ["bot-lead"],
            text: "Collect status",
            taskId: "thread-main",
          });
          const rootDeliveryId = rootReceipt.deliveries[0]!.id;
          mailbox.setStatus(rootDeliveryId, "completed", { turnId: "turn-root" });

          // Unrelated request from an earlier/different turn on the same thread must be ignored.
          const unrelatedReq = yield* mailbox.enqueue({
            sender: { kind: "agent", agentId: "bot-lead" },
            recipientAgentIds: ["bot-other"],
            text: "Unrelated question",
            senderTaskId: "thread-main",
            sourceTurnId: "turn-other",
            expectsReply: true,
          });
          mailbox.setStatus(unrelatedReq.deliveries[0]!.id, "running", {
            turnId: "turn-other-sub",
          });

          // Request sent during turn-root to bot-helper.
          const req = yield* mailbox.enqueue({
            sender: { kind: "agent", agentId: "bot-lead" },
            recipientAgentIds: ["bot-helper"],
            text: "Check metrics",
            senderTaskId: "thread-main",
            idempotencyKey: "msg:turn-root:1",
            expectsReply: true,
          });
          const sentDeliveryId = req.deliveries[0]!.id;
          mailbox.setStatus(sentDeliveryId, "completed", {
            turnId: "turn-helper",
            taskId: "thread-helper",
          });

          // Before helper sends any update/reply, routineRunTurns reports waiting = true.
          expect(mailbox.routineRunTurns(rootDeliveryId)).toEqual({
            turnIds: ["turn-root"],
            waiting: true,
          });

          // Helper responds with a one-way update (expectsReply: false, no replyToMessageId) from turn-helper.
          const update = yield* mailbox.enqueue({
            sender: { kind: "agent", agentId: "bot-helper" },
            recipientAgentIds: ["bot-lead"],
            text: "Metrics are green",
            expectsReply: false,
            sourceTurnId: "turn-helper",
          });
          const updateDeliveryId = update.deliveries[0]!.id;
          mailbox.setStatus(updateDeliveryId, "completed", { turnId: "turn-followup" });

          expect(mailbox.routineRunTurns(rootDeliveryId)).toEqual({
            turnIds: ["turn-followup", "turn-root"],
            waiting: false,
          });
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );
});
