import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { ProjectId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ThreadLaunch from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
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
                    messages: [reply("run-continued", "Done after restart.")].filter(
                      (message) => filter?.messageRunIds?.includes(message.runId as never) ?? true,
                    ),
                  } as never),
              }),
              Layer.mock(ThreadLaunch.ThreadLaunchService)({}),
              NodeCrypto.layerDigest,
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
            ),
          ),
        ),
      ),
    ),
  );

  const threadsWith = (management: Partial<ThreadManagement.ThreadManagementService["Service"]>) =>
    layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.mock(ThreadManagement.ThreadManagementService)(management),
          Layer.mock(ThreadLaunch.ThreadLaunchService)({}),
          NodeCrypto.layerDigest,
        ),
      ),
    );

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
          getThreadRecords: () => Effect.succeed({ messages: [] } as never),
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
