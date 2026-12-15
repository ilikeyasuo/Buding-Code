import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { ServerEnvironment } from "../environment/ServerEnvironment.ts";
import { EnvironmentId, ProjectId, ThreadId, ProviderInstanceId, RunId } from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ThreadLaunch from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import { designBot } from "./OpenBotChannels.testkit.ts";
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
                            mode: "steer",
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
});
