import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { OpenBotDatabase } from "@t3tools/openbot-vendor";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";

import { makeBotAgentTasks, type BotAgentTaskEvent } from "./BotAgentTasks.ts";

const testLayer = Layer.mergeAll(NodeServices.layer, SecureRandom.layerWebCrypto);

describe("BotAgentTasks", () => {
  it.effect(
    "manages start/message/stop/close/reopen lifecycle, runtime events, and persists across restarts",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-agent-tasks-life-" });
          const database = yield* Effect.acquireRelease(
            Effect.sync(() => new OpenBotDatabase(stateDir)),
            (opened) => Effect.sync(() => opened.close()),
          );
          yield* database.initialize();

          let clockMs = Date.parse("2026-12-19T10:00:00.000Z");
          const enqueued: Array<{ taskId: string; threadId: string; text: string }> = [];
          const stopped: Array<{ taskId: string; turnId: string | null }> = [];
          const observedEvents: BotAgentTaskEvent[] = [];
          let changeCount = 0;

          const tasks = yield* makeBotAgentTasks(database, {
            changed: () => {
              changeCount += 1;
            },
            agentExists: (agentId) => agentId === "bot-alpha",
            enqueueTurn: (input) =>
              Effect.sync(() => {
                enqueued.push({
                  taskId: input.taskId,
                  threadId: input.threadId,
                  text: input.text,
                });
                return { deliveryId: `del-${enqueued.length}`, turnId: `turn-${enqueued.length}` };
              }),
            stopTurn: (input) =>
              Effect.sync(() => {
                stopped.push({ taskId: input.taskId, turnId: input.turnId });
              }),
            now: () => {
              clockMs += 1_000;
              return clockMs;
            },
          });

          const unsubscribe = tasks.onEvent((event) => {
            observedEvents.push(event);
          });

          // Unknown agent is rejected.
          const badAgent = yield* tasks
            .action({
              _tag: "start",
              agentId: "bot-unknown",
              title: "Nope",
              brief: "Should fail",
            })
            .pipe(Effect.flip);
          expect(badAgent.reason).toBe("not-found");

          // Start a new independent task thread.
          const started = yield* tasks.action({
            _tag: "start",
            agentId: "bot-alpha",
            title: "Audit release checklist",
            brief: "Check all release artifacts.",
            attachmentDraftIds: ["att-1"],
          });
          expect(started._tag).toBe("task");
          if (started._tag !== "task") return;
          const taskId = started.task.id;
          expect(started.task.threadId).toBe(`openbot:task:${taskId}`);
          expect(started.task.state).toBe("running");
          expect(started.task.activeTurnId).toBe("turn-1");
          expect(started.task.queuedCount).toBe(1);
          expect(enqueued).toEqual([
            {
              taskId,
              threadId: `openbot:task:${taskId}`,
              text: "Check all release artifacts.",
            },
          ]);

          // Mark running with progress, append assistant reply, and complete.
          const running = tasks.markRunning(taskId, "turn-1", "Inspecting DMG signature");
          expect(running?.progress).toBe("Inspecting DMG signature");

          const assistantMsg = tasks.recordAssistantMessage(
            taskId,
            "All signatures verified.",
            "turn-1",
          );
          expect(assistantMsg?.role).toBe("assistant");

          const completed = tasks.markCompleted(taskId, "completed");
          expect(completed?.state).toBe("idle");
          expect(completed?.outcome).toBe("completed");
          expect(completed?.activeTurnId).toBeNull();
          expect(completed?.queuedCount).toBe(0);

          // Follow-up message re-queues & runs, then stop interrupts it.
          const messaged = yield* tasks.action({
            _tag: "message",
            agentId: "bot-alpha",
            taskId,
            text: "Also check checksums.",
          });
          expect(messaged._tag).toBe("task");
          if (messaged._tag === "task") {
            expect(messaged.task.state).toBe("running");
            expect(messaged.task.activeTurnId).toBe("turn-2");
          }

          const stoppedRes = yield* tasks.action({
            _tag: "stop",
            agentId: "bot-alpha",
            taskId,
          });
          expect(stoppedRes._tag).toBe("task");
          if (stoppedRes._tag === "task") {
            expect(stoppedRes.task.state).toBe("idle");
            expect(stoppedRes.task.outcome).toBe("interrupted");
            expect(stoppedRes.task.activeTurnId).toBeNull();
          }
          expect(stopped).toEqual([{ taskId, turnId: "turn-2" }]);

          // Close (idempotent) archives task and blocks messaging until reopened.
          const closed = yield* tasks.action({
            _tag: "close",
            agentId: "bot-alpha",
            taskId,
          });
          expect(closed._tag).toBe("task");
          if (closed._tag === "task") {
            expect(closed.task.state).toBe("closed");
            expect(closed.task.closedAt).not.toBeNull();
          }
          const closedAgain = yield* tasks.action({
            _tag: "close",
            agentId: "bot-alpha",
            taskId,
          });
          expect(closedAgain._tag).toBe("task");
          expect(tasks.snapshot().tasks).toHaveLength(0);
          expect(tasks.snapshot().archivedCount).toBe(1);

          const msgWhileClosed = yield* tasks
            .action({
              _tag: "message",
              agentId: "bot-alpha",
              taskId,
              text: "Should be rejected",
            })
            .pipe(Effect.flip);
          expect(msgWhileClosed.reason).toBe("refused");

          // Reopen restores task to active list.
          const reopened = yield* tasks.action({
            _tag: "reopen",
            agentId: "bot-alpha",
            taskId,
          });
          expect(reopened._tag).toBe("task");
          if (reopened._tag === "task") {
            expect(reopened.task.state).toBe("idle");
            expect(reopened.task.closedAt).toBeNull();
          }
          expect(tasks.snapshot().tasks).toHaveLength(1);
          expect(tasks.snapshot().archivedCount).toBe(0);

          unsubscribe();
          const eventsBeforeUnsub = observedEvents.length;
          tasks.recordAssistantMessage(taskId, "After unsubscribe note.");
          expect(observedEvents.length).toBe(eventsBeforeUnsub);
          expect(changeCount).toBeGreaterThan(0);

          // Simulate restart with fresh service on same SQLite database.
          const restarted = yield* makeBotAgentTasks(database, { changed: () => {} });
          expect(restarted.snapshot().tasks).toHaveLength(1);
          expect(restarted.get(taskId)?.title).toBe("Audit release checklist");
          const msgsRes = yield* restarted.action({
            _tag: "threadMessages",
            agentId: "bot-alpha",
            taskId,
          });
          expect(msgsRes._tag).toBe("messages");
          if (msgsRes._tag === "messages") {
            expect(msgsRes.messages.map((m) => m.text)).toEqual([
              "Check all release artifacts.",
              "All signatures verified.",
              "Also check checksums.",
              "After unsubscribe note.",
            ]);
            expect(msgsRes.messages[0]?.attachmentIds).toEqual(["att-1"]);
          }
        }),
      ).pipe(Effect.provide(testLayer)),
  );

  it.effect(
    "branches from task threads and external threads and paginates archived tasks with stable cursors",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-agent-tasks-branch-" });
          const database = yield* Effect.acquireRelease(
            Effect.sync(() => new OpenBotDatabase(stateDir)),
            (opened) => Effect.sync(() => opened.close()),
          );
          yield* database.initialize();

          let clockMs = Date.parse("2026-12-19T12:00:00.000Z");
          const enqueuedBriefs: string[] = [];

          const tasks = yield* makeBotAgentTasks(database, {
            changed: () => {},
            enqueueTurn: (input) =>
              Effect.sync(() => {
                enqueuedBriefs.push(input.text);
                return { deliveryId: `d-${enqueuedBriefs.length}` };
              }),
            readSourceThreadMessages: (threadId) =>
              Effect.succeed(
                threadId === "dm:bot-alpha"
                  ? [
                      {
                        id: "dm-m1",
                        role: "user",
                        text: "Original DM prompt",
                        createdAt: "2026-12-19T11:00:00.000Z",
                      },
                      {
                        id: "dm-m2",
                        role: "assistant",
                        text: "Original DM answer",
                        createdAt: "2026-12-19T11:01:00.000Z",
                      },
                      {
                        id: "dm-m3",
                        role: "user",
                        text: "Later DM message not included",
                        createdAt: "2026-12-19T11:02:00.000Z",
                      },
                    ]
                  : [],
              ),
            now: () => {
              clockMs += 1_000;
              return clockMs;
            },
          });

          // 1. Branch from a non-task DM thread using readSourceThreadMessages fallback.
          const dmBranch = yield* tasks.action({
            _tag: "branch",
            agentId: "bot-alpha",
            sourceThreadId: "dm:bot-alpha",
            messageId: "dm-m2",
            title: "Explore alt approach",
            brief: "Try SQLite WAL tuning instead.",
          });
          expect(dmBranch._tag).toBe("task");
          if (dmBranch._tag !== "task") return;
          expect(dmBranch.task.origin).toBe("branch");
          expect(dmBranch.task.parentThreadId).toBe("dm:bot-alpha");
          expect(dmBranch.task.branchedFromMessageId).toBe("dm-m2");
          expect(dmBranch.task.state).toBe("queued");
          expect(enqueuedBriefs).toEqual(["Try SQLite WAL tuning instead."]);

          const dmBranchMsgs = tasks.messages(dmBranch.task.id);
          expect(dmBranchMsgs.map((m) => `${m.role}:${m.text}`)).toEqual([
            "user:Original DM prompt",
            "assistant:Original DM answer",
            "user:Try SQLite WAL tuning instead.",
          ]);

          // 2. Branch from an existing task thread without brief (starts idle).
          const cutMsgId = dmBranchMsgs[1]!.id;
          const subBranch = yield* tasks.action({
            _tag: "branch",
            agentId: "bot-alpha",
            sourceThreadId: dmBranch.task.threadId,
            messageId: cutMsgId,
          });
          expect(subBranch._tag).toBe("task");
          if (subBranch._tag === "task") {
            expect(subBranch.task.state).toBe("idle");
            expect(subBranch.task.queuedCount).toBe(0);
            expect(tasks.messages(subBranch.task.id)).toHaveLength(2);
          }

          // Unknown messageId fails with not-found.
          const missingMsg = yield* tasks
            .action({
              _tag: "branch",
              agentId: "bot-alpha",
              sourceThreadId: "dm:bot-alpha",
              messageId: "does-not-exist",
            })
            .pipe(Effect.flip);
          expect(missingMsg.reason).toBe("not-found");

          // 3. Archive 3 tasks for bot-alpha and 1 for bot-beta, then paginate stably.
          const tA = yield* tasks.action({
            _tag: "start",
            agentId: "bot-alpha",
            title: "Alpha 1",
            brief: "b1",
          });
          const tB = yield* tasks.action({
            _tag: "start",
            agentId: "bot-alpha",
            title: "Alpha 2",
            brief: "b2",
          });
          const tC = yield* tasks.action({
            _tag: "start",
            agentId: "bot-alpha",
            title: "Alpha 3",
            brief: "b3",
          });
          const tBeta = yield* tasks.action({
            _tag: "start",
            agentId: "bot-beta",
            title: "Beta 1",
            brief: "bb",
          });
          for (const [agentId, res] of [
            ["bot-alpha", tA],
            ["bot-alpha", tB],
            ["bot-alpha", tC],
            ["bot-beta", tBeta],
          ] as const) {
            if (res._tag === "task") {
              yield* tasks.action({ _tag: "close", agentId, taskId: res.task.id });
            }
          }

          const page1 = yield* tasks.action({
            _tag: "listArchived",
            agentId: "bot-alpha",
            limit: 2,
          });
          expect(page1._tag).toBe("archivedPage");
          if (page1._tag !== "archivedPage") return;
          expect(page1.total).toBe(3);
          expect(page1.tasks.map((t) => t.title)).toEqual(["Alpha 3", "Alpha 2"]);
          expect(page1.nextCursor).not.toBeNull();

          const page2 = yield* tasks.action({
            _tag: "listArchived",
            agentId: "bot-alpha",
            cursor: page1.nextCursor,
            limit: 2,
          });
          expect(page2._tag).toBe("archivedPage");
          if (page2._tag === "archivedPage") {
            expect(page2.total).toBe(3);
            expect(page2.tasks.map((t) => t.title)).toEqual(["Alpha 1"]);
            expect(page2.nextCursor).toBeNull();
          }

          const allArchived = yield* tasks.action({ _tag: "listArchived", limit: 10 });
          expect(allArchived._tag).toBe("archivedPage");
          if (allArchived._tag === "archivedPage") {
            expect(allArchived.total).toBe(4);
            expect(allArchived.tasks).toHaveLength(4);
          }
        }),
      ).pipe(Effect.provide(testLayer)),
  );
});
