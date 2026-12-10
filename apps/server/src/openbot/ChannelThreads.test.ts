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
});
