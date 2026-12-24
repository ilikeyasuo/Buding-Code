import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { ServerEnvironment } from "../environment/ServerEnvironment.ts";
import {
  EnvironmentId,
  MessageId,
  ProjectId,
  ThreadId,
  RunId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as ThreadLaunch from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import { createBotBrowsingStore, makeBotMemoryReviews } from "./BotMemoryReviews.ts";
import { OpenBotChannels } from "./OpenBotChannels.ts";
import { channelsAt, designBot, fakeThreads } from "./OpenBotChannels.testkit.ts";
import { ChannelThreads, layer } from "./ChannelThreads.ts";

const reply = (runId: string, text: string) => ({
  id: `${runId}:reply`,
  runId,
  text,
  createdAt: DateTime.makeUnsafe("2026-12-10T00:00:00Z"),
  streaming: false,
});

describe("ChannelThreads", () => {
  it.effect("a turn T3 continued after a restart answers with the continuation's reply", () =>
    Effect.gen(function* () {
      const threads = yield* ChannelThreads;
      const ended = yield* threads.wait({ threadId: "thread-1", turnId: "run-cut" });
      expect(ended).toEqual({
        status: "completed",
        messages: [expect.objectContaining({ turnId: "run-cut", text: "Done after restart." })],
        usageLimit: null,
      });
      expect(yield* threads.read("thread-1", "run-cut")).toEqual(ended.messages);
      expect(yield* threads.read("thread-1", "quiet")).toEqual([]);
    }).pipe(
      Effect.provide(
        layer.pipe(
          Layer.provide(
            Layer.mergeAll(
              Layer.mock(ThreadManagement.ThreadManagementService)({
                getThreadShell: (threadId) =>
                  Effect.succeed({
                    id: threadId,
                    projectId: ProjectId.make("project-1"),
                    deletedAt: null,
                  } as never),
                waitForThread: () =>
                  Effect.succeed({
                    threadId: ThreadId.make("thread-1"),
                    run: { id: "run-continued", status: "completed" },
                    timedOut: false,
                  } as never),
                getThreadRecords: (_threadId, _fields, filter) =>
                  Effect.succeed({
                    runs: filter?.runIds?.includes(RunId.make("quiet"))
                      ? [{ id: "run-continued", openbotNoUpdate: true }]
                      : filter?.includeRestartContinuations
                        ? [{ id: "run-cut" }, { id: "run-continued" }]
                        : [],
                    turnItems: [],
                    messages: [reply("run-continued", "Done after restart.")].filter(
                      (message) => filter?.messageRunIds?.includes(message.runId as never) ?? true,
                    ),
                  } as never),
              }),
              Layer.mock(ThreadLaunch.ThreadLaunchService)({}),
              NodeCrypto.layerDigest,
              Layer.mock(ServerEnvironment)({
                getEnvironmentId: Effect.succeed(EnvironmentId.make("env-local")),
              }),
            ),
          ),
        ),
      ),
    ),
  );

  it.effect("a correction steers the running turn, and says so when nothing runs", () =>
    Effect.gen(function* () {
      const threads = yield* ChannelThreads;
      const steered = yield* threads.steer({
        key: "steer-1",
        threadId: "thread-1",
        text: "Use the blue logo.",
      });
      const missed = yield* threads.steer({
        key: "steer-2",
        threadId: "thread-idle",
        text: "Use the blue logo.",
      });
      expect([steered, missed]).toEqual(["accepted", "rejected"]);
    }).pipe(
      Effect.provide(
        layer.pipe(
          Layer.provide(
            Layer.mergeAll(
              Layer.mock(ThreadManagement.ThreadManagementService)({
                getThreadShell: (threadId) =>
                  Effect.succeed({
                    id: threadId,
                    projectId: ProjectId.make("project-1"),
                    deletedAt: null,
                  } as never),
                sendToThread: (input) =>
                  input.mode !== "steer"
                    ? Effect.die("a correction must steer, never queue a new turn")
                    : input.threadId === ThreadId.make("thread-idle")
                      ? Effect.fail(
                          new ThreadManagement.ThreadManagementNoSteerableRunError({
                            threadId: input.threadId,
                          }),
                        )
                      : Effect.succeed({ delivery: "steered" } as never),
              }),
              Layer.mock(ThreadLaunch.ThreadLaunchService)({}),
              NodeCrypto.layerDigest,
              Layer.mock(ServerEnvironment)({
                getEnvironmentId: Effect.succeed(EnvironmentId.make("env-local")),
              }),
            ),
          ),
        ),
      ),
    ),
  );

  const threadsWith = (
    management: Partial<ThreadManagement.ThreadManagementService["Service"]>,
    launch: Partial<ThreadLaunch.ThreadLaunchService["Service"]> = {},
  ) =>
    layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.mock(ThreadManagement.ThreadManagementService)(management),
          Layer.mock(ThreadLaunch.ThreadLaunchService)(launch),
          NodeCrypto.layerDigest,
          Layer.mock(ServerEnvironment)({
            getEnvironmentId: Effect.succeed(EnvironmentId.make("env-local")),
          }),
        ),
      ),
    );

  it.effect(
    "runs routines in the last direct chat or the same separate routine thread, never a channel",
    () => {
      const projectId = ProjectId.make(designBot.projectId);
      const model = { instanceId: ProviderInstanceId.make("local"), model: "m" };
      const ids = ["openbot:channel", "inbox-openbot:incoming", "dm"];
      return Effect.gen(function* () {
        const threads = yield* ChannelThreads;
        const start = (key: string, runIn: "chat" | "thread") =>
          threads.start({
            key,
            thread: undefined,
            threadKey: key,
            bot: { ...designBot, runtimeMode: "full-access", modelSelection: model },
            modelSelection: model,
            title: "Morning",
            prompt: "Summary",
            attachments: [],
            routine: { deliveryId: "delivery", id: "daily", runIn },
          });
        expect((yield* start("first", "chat")).threadId).toBe("dm");
        const own = yield* start("second", "thread");
        expect(own.threadId).toMatch(/^routine-/u);
        expect((yield* start("third", "thread")).threadId).toBe(own.threadId);
        expect((yield* start("fourth", "chat")).threadId).toBe("dm");
        ids.splice(ids.indexOf("dm"), 1);
        expect((yield* start("fifth", "chat")).threadId).toMatch(/^chat-/u);
      }).pipe(
        Effect.provide(
          threadsWith(
            {
              listProjectThreads: () =>
                Effect.succeed(ids.map((id) => ({ id, projectId, lineage: {} })) as never),
              getThreadShell: (id) => Effect.succeed({ id, projectId, deletedAt: null } as never),
              sendToThread: (input) => {
                expect(input.context?.openbotRoutineDeliveryId).toBe("delivery");
                expect(input.text).toBe("Summary");
                return Effect.succeed({ run: { id: input.messageId } } as never);
              },
            },
            {
              launch: (input) => {
                expect(input.initialMessage?.context?.openbotRoutineDeliveryId).toBe("delivery");
                expect(input.initialMessage?.text).toBe("Summary");
                ids.unshift(input.threadId!);
                return Effect.succeed({
                  threadId: input.threadId,
                  projection: {
                    runs: [{ id: "launched", userMessageId: input.initialMessage?.messageId }],
                  },
                } as never);
              },
            },
          ),
        ),
      );
    },
  );

  it.effect("switches only a current limited bot chat and never resumes channel work twice", () => {
    const commands: unknown[] = [];
    const own = { instanceId: ProviderInstanceId.make("first"), model: "m" };
    const spare = { instanceId: ProviderInstanceId.make("second"), model: "m" };
    const threadId = ThreadId.make("dm");
    return Effect.gen(function* () {
      const threads = yield* ChannelThreads;
      const limits = {
        continueChat: (project: string) => (project == "bot-project" ? spare : undefined),
      };
      yield* threads.resumeLimitedChat({ threadId, id: "older" }, limits);
      yield* threads.resumeLimitedChat(
        { threadId: ThreadId.make("openbot:channel"), id: "latest" },
        limits,
      );
      yield* threads.resumeLimitedChat(
        { threadId: ThreadId.make("regular"), id: "latest" },
        limits,
      );
      expect(commands).toHaveLength(0);
      yield* threads.resumeLimitedChat({ threadId, id: "latest" }, limits);
      expect(commands).toEqual([
        expect.objectContaining({
          type: "message.dispatch",
          threadId,
          manualContinuationOfRunId: "latest",
          modelSelection: spare,
          text: "",
        }),
      ]);
    }).pipe(
      Effect.provide(
        threadsWith({
          getThreadShell: (id) =>
            Effect.succeed({
              id,
              projectId: id == "regular" ? "other" : "bot-project",
              status: "failed",
              lastErrorClass: "usage_limit",
              latestRunId: "latest",
              modelSelection: own,
              deletedAt: null,
              archivedAt: null,
            } as never),
          dispatch: (command) => {
            commands.push(command);
            return Effect.succeed({} as never);
          },
        }),
      ),
    );
  });

  it.effect("a new channel request releases only live questions on the delivery's run", () => {
    const commands: unknown[] = [];
    return Effect.gen(function* () {
      const threads = yield* ChannelThreads;
      yield* threads.releaseQuestions({ threadId: "thread-1", turnId: "run-1" });
      expect(commands).toEqual([
        expect.objectContaining({
          type: "runtime-request.respond",
          threadId: "thread-1",
          requestId: "waiting",
          decision: "cancel",
        }),
      ]);
    }).pipe(
      Effect.provide(
        threadsWith({
          getThreadRecords: (_threadId, _fields, filter) => {
            const question = {
              id: "waiting",
              providerTurnId: "turn-1",
              kind: "user_input",
              responseCapability: { type: "live" },
              status: "pending",
            };
            return Effect.succeed({
              runs: [{ id: "run-1", activeAttemptId: "attempt-1" }].filter((run) =>
                filter?.runIds?.includes(run.id as never),
              ),
              runtimeRequests: [
                question,
                { ...question, id: "approval", kind: "command" },
                { ...question, id: "form", kind: "mcp-elicitation" },
                { ...question, id: "detached", responseCapability: { type: "message" } },
                { ...question, id: "other-run", providerTurnId: "turn-2" },
              ],
              providerTurns: [
                { id: "turn-1", status: "running", runAttemptId: "attempt-1" },
                { id: "turn-2", status: "running", runAttemptId: "attempt-2" },
              ].filter((turn) =>
                filter?.providerTurnAttemptIds?.includes(turn.runAttemptId as never),
              ),
            } as never);
          },
          dispatch: (command) => {
            commands.push(command);
            return Effect.succeed({} as never);
          },
        }),
      ),
    );
  });

  it.effect("a turn stopped at its usage limit says so, with when the limit ends", () =>
    Effect.gen(function* () {
      const ended = yield* (yield* ChannelThreads).wait({ threadId: "thread-1", turnId: "run-1" });
      expect(ended.status).toBe("failed");
      expect(ended.usageLimit).toEqual({ resetAt: "2026-12-11T05:00:00.000Z" });
    }).pipe(
      Effect.provide(
        threadsWith({
          getThreadShell: (threadId) =>
            Effect.succeed({
              id: threadId,
              projectId: ProjectId.make("project-1"),
              deletedAt: null,
              lastErrorClass: "usage_limit",
              usageLimitResetAt: "2026-12-11T05:00:00.000Z",
            } as never),
          waitForThread: () =>
            Effect.succeed({
              threadId: ThreadId.make("thread-1"),
              run: { id: "run-1", status: "failed" },
              timedOut: false,
            } as never),
          getThreadRecords: () => Effect.succeed({ messages: [], turnItems: [] } as never),
        }),
      ),
    ),
  );

  it.effect("a thread's session changes when it compacts or moves to another conversation", () => {
    let reads = 0;
    return Effect.gen(function* () {
      const threads = yield* ChannelThreads;
      const keys = [];
      for (let i = 0; i < 3; i++) keys.push((yield* threads.session("thread-1")).key);
      expect(new Set(keys).size).toBe(3);
      expect(yield* threads.session("thread-1")).toMatchObject({
        instanceId: "claudeAgent",
        contextTokens: 200_000,
      });
    }).pipe(
      Effect.provide(
        threadsWith({
          getThreadShell: (threadId) =>
            Effect.succeed({
              id: threadId,
              projectId: ProjectId.make("project-1"),
              deletedAt: null,
              modelSelection: { instanceId: "claudeAgent", model: "claude-haiku-5-5" },
              activeProviderThreadId: reads < 2 ? "provider-1" : "provider-2",
            } as never),
          getThreadRecords: () =>
            Effect.sync(() => {
              reads += 1;
              return {
                turnItems: reads >= 2 ? [{ type: "compaction" }] : [],
                providerTurns: [{ tokenUsage: { usedTokens: 10, maxTokens: 200_000 } }],
              } as never;
            }),
        }),
      ),
    );
  });

  it.effect(
    "wait requests untilDelegatedWorkSettled and collects replies across background wake runs",
    () => {
      let receivedUntilDelegated: boolean | undefined;
      return Effect.gen(function* () {
        const threads = yield* ChannelThreads;
        const ended = yield* threads.wait({ threadId: "thread-1", turnId: "run-1" });
        expect(receivedUntilDelegated).toBe(true);
        expect(ended).toEqual({
          status: "completed",
          messages: [
            expect.objectContaining({ turnId: "run-1", text: "Packaging DMG in background…" }),
            expect.objectContaining({ turnId: "run-1", text: "DMG ready at release/app.dmg." }),
          ],
          usageLimit: null,
        });
      }).pipe(
        Effect.provide(
          threadsWith({
            getThreadShell: (threadId) =>
              Effect.succeed({
                id: threadId,
                projectId: ProjectId.make("project-1"),
                deletedAt: null,
              } as never),
            waitForThread: (input) => {
              receivedUntilDelegated = input.untilDelegatedWorkSettled;
              return Effect.succeed({
                threadId: ThreadId.make("thread-1"),
                run: { id: "run-1", status: "completed" },
                resultRun: { id: "run-wake-2", status: "completed" },
                settledRunIds: [RunId.make("run-1"), RunId.make("run-wake-2")],
                timedOut: false,
              } as never);
            },
            getThreadRecords: (_threadId, _fields, filter) =>
              Effect.succeed({
                turnItems: [],
                messages: [
                  reply("run-1", "Packaging DMG in background…"),
                  reply("run-wake-2", "DMG ready at release/app.dmg."),
                ].filter(
                  (message) => filter?.messageRunIds?.includes(message.runId as never) ?? true,
                ),
              } as never),
          }),
        ),
      );
    },
  );

  it.effect(
    "interrupt dispatches thread.stop while wait is blocked on already-settled initial run and reports wait as interrupted",
    () => {
      const dispatched: Array<string> = [];
      let stopDispatched = false;
      const releaseWait = Deferred.makeUnsafe<void>();
      return Effect.gen(function* () {
        const threads = yield* ChannelThreads;
        const waiting = yield* threads
          .wait({ threadId: "thread-1", turnId: "run-1" })
          .pipe(Effect.forkScoped({ startImmediately: true }));
        yield* threads.interrupt({ threadId: "thread-1", turnId: "run-1" });
        expect(dispatched).toEqual(["thread.stop"]);

        Deferred.doneUnsafe(releaseWait, Effect.void);
        const ended = yield* Fiber.join(waiting);
        expect(ended.status).toBe("interrupted");
      }).pipe(
        Effect.scoped,
        Effect.provide(
          threadsWith({
            getThreadShell: (threadId) =>
              Effect.succeed({
                id: threadId,
                projectId: ProjectId.make("project-1"),
                deletedAt: null,
                latestRunId: "run-1",
                latestRunStopRequested: stopDispatched,
              } as never),
            interruptThread: () =>
              Effect.succeed({
                type: "already_terminal",
                run: { id: "run-1", status: "completed" },
              } as never),
            dispatch: (command) =>
              Effect.sync(() => {
                dispatched.push(command.type);
                if (command.type === "thread.stop") stopDispatched = true;
                return {} as never;
              }),
            waitForThread: () =>
              Deferred.await(releaseWait).pipe(
                Effect.as({
                  threadId: ThreadId.make("thread-1"),
                  run: { id: "run-1", status: "completed" },
                  resultRun: { id: "run-1", status: "completed" },
                  settledRunIds: [RunId.make("run-1")],
                  timedOut: false,
                } as never),
              ),
            getThreadRecords: () => Effect.succeed({ turnItems: [], messages: [] } as never),
          }),
        ),
      );
    },
  );

  it.effect("busy treats awaited background tasks as busy but ignores unawaited daemons", () =>
    Effect.gen(function* () {
      const threads = yield* ChannelThreads;
      expect(yield* threads.busy("thread-awaited")).toBe(true);
      expect(yield* threads.busy("thread-daemon")).toBe(false);
    }).pipe(
      Effect.provide(
        threadsWith({
          getThreadShell: (threadId) =>
            Effect.succeed({
              id: threadId,
              projectId: ProjectId.make("project-1"),
              deletedAt: null,
              activeRunId: null,
              pendingBackgroundTasks:
                threadId === ThreadId.make("thread-awaited")
                  ? [{ taskId: "bg-1", kind: "command", awaited: true }]
                  : [{ taskId: "dev", kind: "command" }],
            } as never),
        }),
      ),
    ),
  );

  it.effect(
    "interrupt uses unique commandIds during blocked wait and ignores late interrupts after wait completes",
    () => {
      const interruptCommandIds: string[] = [];
      const stopCommandIds: string[] = [];
      let latestRunId = "run-1";
      let latestRunBackgroundWake = false;
      let releaseWait = Deferred.makeUnsafe<void>();
      return Effect.gen(function* () {
        const threads = yield* ChannelThreads;

        // Repeat interrupts while wait is blocked emit distinct interrupt & stop commandIds.
        const firstWait = yield* threads
          .wait({ threadId: "thread-1", turnId: "run-1" })
          .pipe(Effect.forkScoped({ startImmediately: true }));
        yield* threads.interrupt({ threadId: "thread-1", turnId: "run-1" });
        yield* threads.interrupt({ threadId: "thread-1", turnId: "run-1" });
        expect(interruptCommandIds).toHaveLength(2);
        expect(new Set(interruptCommandIds).size).toBe(2);
        expect(stopCommandIds).toHaveLength(2);
        expect(new Set(stopCommandIds).size).toBe(2);
        Deferred.doneUnsafe(releaseWait, Effect.void);
        expect((yield* Fiber.join(firstWait)).status).toBe("interrupted");

        // A late interrupt after wait exited must NOT dispatch thread.stop even if latestRunId is still run-1.
        yield* threads.interrupt({ threadId: "thread-1", turnId: "run-1" });
        expect(stopCommandIds).toHaveLength(2);

        // When the thread has moved on to a newer Turn 2, interrupting Turn 1 must NOT dispatch thread.stop.
        latestRunId = "run-2";
        latestRunBackgroundWake = false;
        yield* threads.interrupt({ threadId: "thread-1", turnId: "run-1" });
        expect(stopCommandIds).toHaveLength(2);

        // When Turn 1 is actively waited on and a background wake run is active, thread.stop IS dispatched.
        releaseWait = Deferred.makeUnsafe<void>();
        latestRunId = "run-wake-1";
        latestRunBackgroundWake = true;
        const waiting = yield* threads
          .wait({ threadId: "thread-1", turnId: "run-1" })
          .pipe(Effect.forkScoped({ startImmediately: true }));
        yield* threads.interrupt({ threadId: "thread-1", turnId: "run-1" });
        expect(stopCommandIds).toHaveLength(3);
        expect(new Set(stopCommandIds).size).toBe(3);
        Deferred.doneUnsafe(releaseWait, Effect.void);
        expect((yield* Fiber.join(waiting)).status).toBe("interrupted");
      }).pipe(
        Effect.scoped,
        Effect.provide(
          threadsWith({
            getThreadShell: (threadId) =>
              Effect.succeed({
                id: threadId,
                projectId: ProjectId.make("project-1"),
                deletedAt: null,
                latestRunId,
                latestRunBackgroundWake,
              } as never),
            interruptThread: (input) =>
              Effect.sync(() => {
                interruptCommandIds.push(input.commandId);
                return {
                  type: "already_terminal",
                  run: { id: "run-1", status: "completed" },
                } as never;
              }),
            dispatch: (command) =>
              Effect.sync(() => {
                if (command.type === "thread.stop") stopCommandIds.push(command.commandId);
                return {} as never;
              }),
            waitForThread: () =>
              Deferred.await(releaseWait).pipe(
                Effect.as({
                  threadId: ThreadId.make("thread-1"),
                  run: { id: "run-1", status: "completed" },
                  resultRun: { id: latestRunId, status: "completed" },
                  settledRunIds: [RunId.make("run-1"), RunId.make(latestRunId)],
                  timedOut: false,
                } as never),
              ),
            getThreadRecords: () =>
              Effect.succeed({ runs: [], turnItems: [], messages: [] } as never),
          }),
        ),
      );
    },
  );

  it.effect("finishedRuns filters idle-compact runs and isThreadOpen checks live shell state", () =>
    Effect.gen(function* () {
      const threads = yield* ChannelThreads;
      const seen = yield* Stream.runCollect(threads.finishedRuns);
      expect(seen.map((run) => run.id)).toEqual(["run-wake"]);
      expect(yield* threads.isThreadOpen("thread-open")).toBe(true);
      expect(yield* threads.isThreadOpen("thread-archived")).toBe(false);
      expect(yield* threads.isThreadOpen("thread-deleted")).toBe(false);
      expect(yield* threads.isThreadOpen("thread-missing")).toBe(false);
    }).pipe(
      Effect.provide(
        threadsWith({
          streamDomainEvents: Stream.fromIterable([
            {
              type: "run.updated",
              payload: {
                id: "run-openbot",
                status: "completed",
                threadId: ThreadId.make("openbot:1"),
                userMessageId: "openbot:abc",
              },
            },
            {
              type: "run.updated",
              payload: {
                id: "run-compact",
                status: "completed",
                threadId: ThreadId.make("openbot:1"),
                userMessageId: "idle-compact:openbot:1:run-openbot",
              },
            },
            {
              type: "run.updated",
              payload: {
                id: "run-wake",
                status: "completed",
                threadId: ThreadId.make("openbot:1"),
                userMessageId: "message:wake:1",
              },
            },
          ] as never),
          getThreadShell: (threadId) =>
            Effect.succeed(
              threadId === ThreadId.make("thread-missing")
                ? null
                : ({
                    id: threadId,
                    projectId: ProjectId.make("project-1"),
                    deletedAt:
                      threadId === ThreadId.make("thread-deleted")
                        ? DateTime.makeUnsafe("2026-12-10T00:00:00Z")
                        : null,
                    archivedAt:
                      threadId === ThreadId.make("thread-archived")
                        ? DateTime.makeUnsafe("2026-12-10T00:00:00Z")
                        : null,
                  } as never),
            ),
        }),
      ),
    ),
  );

  it.effect("reviewChat excludes soft-deleted message IDs and deleted placeholders", () =>
    Effect.gen(function* () {
      const threads = yield* ChannelThreads;
      const messages = yield* threads.reviewChat(
        ThreadId.make("thread-review"),
        ProjectId.make("project-1"),
        new Set(["msg-deleted"]),
      );
      expect(messages?.map((message) => message.text)).toEqual([
        "Keep this user note",
        "Keep this assistant reply",
      ]);
    }).pipe(
      Effect.provide(
        threadsWith({
          getThreadShell: () =>
            Effect.succeed({
              id: ThreadId.make("thread-review"),
              projectId: ProjectId.make("project-1"),
              deletedAt: null,
              archivedAt: null,
              activeRunId: null,
            } as never),
          getTimelinePage: () =>
            Effect.succeed({
              items: [
                {
                  sourceThreadId: ThreadId.make("thread-review"),
                  item: { type: "user_message", messageId: MessageId.make("msg-1") },
                },
                {
                  sourceThreadId: ThreadId.make("thread-review"),
                  item: { type: "user_message", messageId: MessageId.make("msg-deleted") },
                },
                {
                  sourceThreadId: ThreadId.make("thread-review"),
                  item: { type: "user_message", messageId: MessageId.make("msg-placeholder") },
                },
                {
                  sourceThreadId: ThreadId.make("thread-review"),
                  item: {
                    type: "assistant_message",
                    messageId: MessageId.make("msg-2"),
                    phase: "final",
                    status: "completed",
                  },
                },
              ],
            } as never),
          getThreadRecords: () =>
            Effect.succeed({
              runs: [],
              turnItems: [],
              messages: [
                {
                  id: MessageId.make("msg-1"),
                  role: "user",
                  createdBy: "user",
                  text: "Keep this user note",
                  runId: null,
                  createdAt: DateTime.makeUnsafe("2026-12-10T00:00:01Z"),
                  streaming: false,
                },
                {
                  id: MessageId.make("msg-deleted"),
                  role: "user",
                  createdBy: "user",
                  text: "Secret deleted DM message",
                  runId: null,
                  createdAt: DateTime.makeUnsafe("2026-12-10T00:00:02Z"),
                  streaming: false,
                },
                {
                  id: MessageId.make("msg-placeholder"),
                  role: "user",
                  createdBy: "user",
                  text: "[deleted]",
                  runId: null,
                  createdAt: DateTime.makeUnsafe("2026-12-10T00:00:03Z"),
                  streaming: false,
                },
                {
                  id: MessageId.make("msg-2"),
                  role: "assistant",
                  text: "Keep this assistant reply",
                  runId: RunId.make("run-1"),
                  createdAt: DateTime.makeUnsafe("2026-12-10T00:00:04Z"),
                  streaming: false,
                },
              ],
            } as never),
        }),
      ),
    ),
  );

  it.effect(
    "BotMemoryReviews passes recorded browsing steps into memoryReviewPrompt, excludes soft-deleted DM messages, and consumes reviewed steps",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const baseDir = yield* fs.makeTempDirectoryScoped({
            prefix: "t3-openbot-memory-browsing-",
          });
          const capturedPrompts: Array<string> = [];
          const receivedDeletedIds: Array<ReadonlySet<string> | undefined> = [];
          const promptCaptured = Deferred.makeUnsafe<void>();

          yield* Effect.gen(function* () {
            const channels = yield* OpenBotChannels;
            channels.bots.upsert(designBot);
            const dm = ThreadId.make("dm-browsing-1");

            // Seed a soft-deleted DM message mark in SQLite.
            channels.database.connection.exec(`CREATE TABLE IF NOT EXISTS t3_bot_message_marks (
              bot_id TEXT NOT NULL, thread_id TEXT NOT NULL, message_id TEXT NOT NULL,
              pinned_at TEXT, pinned_by TEXT, agent_pin INTEGER NOT NULL DEFAULT 0, emoji TEXT, agent_emoji TEXT,
              deleted_at TEXT,
              PRIMARY KEY(bot_id, thread_id, message_id)
            )`);
            channels.database.connection
              .prepare(
                "INSERT INTO t3_bot_message_marks (bot_id, thread_id, message_id, deleted_at) VALUES (?, ?, ?, ?)",
              )
              .run(designBot.id, dm, "msg-soft-deleted", "2026-12-10T00:00:00.000Z");

            const reviews = yield* makeBotMemoryReviews(channels, {
              ...fakeThreads().service,
              botChatProject: () => Effect.succeed(ProjectId.make(designBot.projectId)),
              reviewChat: (_threadId, _projectId, deletedIds) =>
                Effect.sync(() => {
                  receivedDeletedIds.push(deletedIds);
                  return [
                    {
                      id: "msg-1",
                      author: "user" as const,
                      text: "Check billing docs",
                      turnId: "run-1",
                      createdAt: "2026-12-10T00:00:00.000Z",
                      status: "completed" as const,
                    },
                  ];
                }),
            });

            // Consecutive duplicate browsing steps are collapsed; distinct steps are kept.
            reviews.recordBrowsingStep(designBot.id, {
              at: 1000,
              kind: "page",
              host: "docs.example.test",
              path: "/billing",
              title: "Billing Docs",
            });
            reviews.recordBrowsingStep(designBot.id, {
              at: 1100,
              kind: "page",
              host: "docs.example.test",
              path: "/billing",
              title: "Billing Docs",
            });
            reviews.recordBrowsingStep(designBot.id, {
              at: 1200,
              kind: "click",
              host: "docs.example.test",
              path: "/billing/invoices",
              name: "Download CSV",
              role: "button",
            });
            expect(reviews.recentBrowsingSteps(designBot.id)).toHaveLength(2);

            for (let turn = 1; turn <= 10; turn++) {
              yield* reviews.turnEnded({
                threadId: dm,
                id: `run-${turn}`,
                status: "completed",
              });
            }
            yield* Deferred.await(promptCaptured);
            yield* Effect.yieldNow;

            expect(receivedDeletedIds).toHaveLength(1);
            expect(receivedDeletedIds[0]?.has("msg-soft-deleted")).toBe(true);
            expect(capturedPrompts[0]).toContain("docs.example.test");
            expect(capturedPrompts[0]).toContain("/billing/invoices");
            expect(reviews.recentBrowsingSteps(designBot.id)).toEqual([]);

            // Browsing steps persist in SQLite across restarts, scrub secrets, and honor browsingMemoryEnabled=false.
            reviews.recordBrowsingStep(designBot.id, {
              at: 2000,
              kind: "page",
              host: "console.example.test",
              path: "/tokens/sk-proj-1234567890abcdefghijklmnop",
              title: "Bearer sk-proj-1234567890abcdefghijklmnop settings",
            });
            const persisted = yield* makeBotMemoryReviews(channels, {
              ...fakeThreads().service,
              botChatProject: () => Effect.succeed(ProjectId.make(designBot.projectId)),
            });
            const stepsAfterReload = persisted.recentBrowsingSteps(designBot.id);
            expect(stepsAfterReload).toHaveLength(1);
            expect(stepsAfterReload[0]?.path).not.toContain("sk-proj-1234567890abcdefghijklmnop");
            expect(stepsAfterReload[0]?.title).not.toContain("sk-proj-1234567890abcdefghijklmnop");

            yield* channels.adminPolicies.updatePolicies({ browsingMemoryEnabled: false });
            expect(persisted.recentBrowsingSteps(designBot.id)).toEqual([]);
          }).pipe(
            Effect.scoped,
            Effect.provide(
              channelsAt(baseDir, { openbotMemoryReviewInterval: 10 }, [], {
                generateTranscriptionPostProcessing: ({ prompt }) =>
                  Effect.sync(() => {
                    capturedPrompts.push(prompt);
                    Deferred.doneUnsafe(promptCaptured, Effect.void);
                    return { transcription: JSON.stringify({ operations: [] }) };
                  }),
              }),
            ),
          );
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "skips local memory reviews and browsing consumption when memory mode is off/external, keeps consecutive clicks distinct, and applies 30-day retention on read",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const baseDir = yield* fs.makeTempDirectoryScoped({
            prefix: "t3-bot-memory-mode-review-",
          });
          const reviewCalls: string[] = [];

          yield* Effect.gen(function* () {
            const channels = yield* OpenBotChannels;
            channels.bots.upsert(designBot);

            // 1. Browsing store: consecutive clicks are NOT coalesced; 30-day expired real-epoch steps are filtered in recent().
            const nowMs = Date.UTC(2026, 11, 22, 12, 0, 0);
            const browsing = createBotBrowsingStore(
              channels.database.connection,
              () => true,
              () => nowMs,
            );
            browsing.record(designBot.id, {
              at: nowMs - 31 * 24 * 60 * 60 * 1000,
              kind: "page",
              host: "old.example.test",
              path: "/expired",
              title: "Expired",
            });
            browsing.record(designBot.id, {
              at: nowMs - 10_000,
              kind: "click",
              host: "app.example.test",
              path: "/deploy",
              name: "Confirm",
              role: "button",
            });
            browsing.record(designBot.id, {
              at: nowMs - 5_000,
              kind: "click",
              host: "app.example.test",
              path: "/deploy",
              name: "Confirm",
              role: "button",
            });
            const steps = browsing.recent(designBot.id);
            expect(steps).toHaveLength(2);
            expect(steps.every((step) => step.kind === "click")).toBe(true);

            // 2. When memory mode is "hindsight" (and skills are off), BotMemoryReviews skips LLM generation, local writes, and browsing consumption.
            channels.setAgentMemorySetting(designBot.id, {
              mode: "hindsight",
              mcpServerId: "hindsight-mcp",
            });
            const dm = ThreadId.make("dm-external-mem");
            const reviews = yield* makeBotMemoryReviews(channels, {
              ...fakeThreads().service,
              botChatProject: () => Effect.succeed(ProjectId.make(designBot.projectId)),
              reviewChat: () =>
                Effect.succeed([
                  {
                    id: "msg-1",
                    author: "user" as const,
                    text: "Remember I prefer TypeScript strict mode.",
                    turnId: "run-1",
                    createdAt: "2026-12-10T00:00:00.000Z",
                    status: "completed" as const,
                  },
                ]),
            });
            reviews.recordBrowsingStep(designBot.id, {
              at: nowMs - 2_000,
              kind: "page",
              host: "docs.example.test",
              path: "/ts",
              title: "TS Docs",
            });
            for (let turn = 1; turn <= 10; turn++) {
              yield* reviews.turnEnded({
                threadId: dm,
                id: `run-${turn}`,
                status: "completed",
              });
            }
            yield* Effect.yieldNow;
            expect(reviewCalls).toHaveLength(0);
            expect(channels.botMemories.list(designBot.id)).toHaveLength(0);
            // Browsing steps were NOT consumed because OpenBot local memory is inactive.
            expect(reviews.recentBrowsingSteps(designBot.id).length).toBeGreaterThan(0);
          }).pipe(
            Effect.scoped,
            Effect.provide(
              channelsAt(
                baseDir,
                { openbotMemoryReviewInterval: 10, openbotSkillLearning: "off" },
                [],
                {
                  generateTranscriptionPostProcessing: ({ prompt }) => {
                    reviewCalls.push(prompt);
                    return Effect.succeed({
                      transcription: JSON.stringify({
                        operations: [
                          { type: "add", inclusion: "essential", text: "Should not be written" },
                        ],
                      }),
                    });
                  },
                },
              ),
            ),
          );
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );
});
