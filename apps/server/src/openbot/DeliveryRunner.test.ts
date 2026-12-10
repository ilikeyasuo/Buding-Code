import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Queue from "effect/Queue";
import * as TestClock from "effect/testing/TestClock";
import { ProviderInstanceId } from "@t3tools/contracts";

import { OpenBotChannels } from "./OpenBotChannels.ts";
import {
  actor,
  channelsAt,
  designBot,
  fakeThreads,
  listen,
  openChannel,
  startRunner,
} from "./OpenBotChannels.testkit.ts";

describe("DeliveryRunner", () => {
  it.effect("a mention runs one turn and the reply lands in the channel", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-runner-" });
        const threads = fakeThreads();

        const replies = yield* Effect.gen(function* () {
          yield* startRunner(threads);
          const { replyLanded } = yield* listen();
          yield* openChannel();
          const turn = yield* Deferred.await(threads.started);
          threads.finish(turn.turnId, "Settings page draft: two columns.");
          return yield* replyLanded;
        }).pipe(Effect.scoped, Effect.provide(channelsAt(baseDir)));

        expect(replies.map((entry) => [entry.author.name, entry.message.text])).toEqual([
          ["Dana", "Settings page draft: two columns."],
        ]);
        expect([...threads.turns.values()].map((turn) => turn.prompt)).toEqual([
          expect.stringContaining("draft the settings page"),
        ]);
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("the same delivery never starts two turns", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-runner-" });
        const threads = fakeThreads();

        yield* Effect.gen(function* () {
          const { runner } = yield* startRunner(threads);
          const { replyLanded } = yield* listen();
          const release = threads.holdStarts();
          yield* openChannel();
          yield* Deferred.await(threads.entered);
          yield* Effect.all([runner.scan, runner.scan, runner.recover()], {
            concurrency: "unbounded",
          });
          yield* release;
          const turn = yield* Deferred.await(threads.started);
          threads.finish(turn.turnId, "Settings page draft.");
          yield* replyLanded;
        }).pipe(Effect.scoped, Effect.provide(channelsAt(baseDir)));

        expect(threads.startCalls()).toBe(1);
        expect(threads.turns.size).toBe(1);
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("a turn T3 loses fails its channel task instead of running forever", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-runner-" });
        const threads = fakeThreads();

        const tasks = yield* Effect.gen(function* () {
          const { channels } = yield* startRunner(threads);
          const { taskFailed } = yield* listen();
          yield* openChannel();
          const turn = yield* Deferred.await(threads.started);
          threads.lose(turn.turnId, "The thread was deleted.");
          yield* taskFailed;
          return channels.mailbox.unfinished();
        }).pipe(Effect.scoped, Effect.provide(channelsAt(baseDir)));

        expect(tasks).toEqual([]);
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("restart mid-turn does not repeat work", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-runner-" });
        const threads = fakeThreads();

        const turn = yield* Effect.gen(function* () {
          yield* startRunner(threads);
          const { turnRunning } = yield* listen();
          yield* openChannel();
          yield* turnRunning;
          return yield* Deferred.await(threads.started);
        }).pipe(Effect.scoped, Effect.provide(channelsAt(baseDir)));

        const replies = yield* Effect.gen(function* () {
          const { replyLanded } = yield* listen();
          yield* startRunner(threads);
          threads.finish(turn.turnId, "Settings page draft after the restart.");
          return yield* replyLanded;
        }).pipe(Effect.scoped, Effect.provide(channelsAt(baseDir)));

        expect(threads.startCalls()).toBe(1);
        expect(replies.map((entry) => entry.message.text)).toEqual([
          "Settings page draft after the restart.",
        ]);
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("a correction while the bot works goes into its running turn", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-runner-" });
        const threads = fakeThreads();

        const steer = yield* Effect.gen(function* () {
          yield* startRunner(threads);
          const { turnRunning } = yield* listen();
          yield* openChannel();
          yield* turnRunning;
          const { service } = yield* OpenBotChannels;
          yield* service.command(
            {
              type: "send",
              operationId: "send-correction",
              channelId: "channel-1",
              text: "@Dana make it three columns instead",
              recipientAgentId: null,
              replyToMessageId: null,
              attachmentDraftIds: [],
            },
            actor,
          );
          return yield* Deferred.await(threads.steered);
        }).pipe(Effect.scoped, Effect.provide(channelsAt(baseDir)));

        expect(steer.threadId).toBe("t3-thread-1");
        expect(steer.text).toContain("three columns");
        expect(threads.startCalls()).toBe(1);
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  );

  const send = (operationId: string, text: string) =>
    Effect.gen(function* () {
      const { service } = yield* OpenBotChannels;
      yield* service.command(
        {
          type: "send",
          operationId,
          channelId: "channel-1",
          text,
          recipientAgentId: null,
          replyToMessageId: null,
          attachmentDraftIds: [],
        },
        actor,
      );
    });
  const codex = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.5" };

  it.effect("a bot at its usage limit runs the task again on its first backup model", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-runner-" });
        const threads = fakeThreads();

        const replies = yield* Effect.gen(function* () {
          const { channels } = yield* startRunner(threads);
          const { replyLanded } = yield* listen();
          yield* openChannel();
          channels.bots.upsert({
            ...designBot,
            backupModels: { automatic: true, order: [codex] },
          });
          const first = yield* Queue.take(threads.startedTurns);
          threads.limit(first.turnId, "2026-12-11T05:00:00.000Z");
          const second = yield* Queue.take(threads.startedTurns);
          threads.finish(second.turnId, "Settings page draft, on the backup.");
          return yield* replyLanded;
        }).pipe(Effect.scoped, Effect.provide(channelsAt(baseDir)));

        expect(replies.map((entry) => entry.message.text)).toEqual([
          "Usage limit reached. Switched to gpt-5.5.",
          "Settings page draft, on the backup.",
        ]);
        expect([...threads.turns.values()].map((turn) => turn.modelSelection?.model)).toEqual([
          "claude-haiku-5-5",
          "gpt-5.5",
        ]);
        expect(threads.kept).toEqual([{ turnId: "t3-run-1", resetAt: "2026-12-11T05:00:00.000Z" }]);
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("without a backup, a limited task waits for the limit to end and runs again", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-runner-" });
        const threads = fakeThreads();

        const result = yield* Effect.gen(function* () {
          const { channels } = yield* startRunner(threads);
          const { replyLanded, until } = yield* listen();
          yield* openChannel();
          const first = yield* Queue.take(threads.startedTurns);
          threads.limit(first.turnId, "1970-01-01T00:01:00.000Z");
          yield* until(
            () =>
              channels.service.store
                .assignments("channel-1")
                .some((assignment) => assignment.state === "interrupted") &&
              channels.service.store.tasks("channel-1").every((task) => task.state === "queued"),
          );
          const startsWhileLimited = threads.startCalls();
          yield* TestClock.adjust("61 seconds");
          const second = yield* Queue.take(threads.startedTurns);
          threads.finish(second.turnId, "Settings page draft after the limit.");
          return { startsWhileLimited, replies: yield* replyLanded };
        }).pipe(Effect.scoped, Effect.provide(channelsAt(baseDir)));

        expect(result.startsWhileLimited).toBe(1);
        expect(result.replies.map((entry) => entry.message.text)).toEqual([
          "Settings page draft after the limit.",
        ]);
        expect([...threads.turns.values()].map((turn) => turn.modelSelection?.model)).toEqual([
          "claude-haiku-5-5",
          "claude-haiku-5-5",
        ]);
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "the same conversation gets only new messages, and all of them after a compaction",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-runner-" });
          const threads = fakeThreads();

          const prompts = yield* Effect.gen(function* () {
            const { channels } = yield* startRunner(threads);
            const { until } = yield* listen();
            const settled = (count: number) =>
              until(
                () =>
                  channels.service.store
                    .tasks("channel-1")
                    .filter((task) => task.state === "completed").length >= count,
              );
            yield* openChannel();
            const first = yield* Queue.take(threads.startedTurns);
            threads.finish(first.turnId, "Settings page draft.");
            yield* settled(1);
            yield* send("send-footer", "@Dana now add a footer");
            const second = yield* Queue.take(threads.startedTurns);
            threads.finish(second.turnId, "Footer added.");
            yield* settled(2);
            threads.sessions.set(first.threadId, {
              key: `${first.threadId}|provider-thread|1`,
              instanceId: "claudeAgent",
              contextTokens: null,
            });
            yield* send("send-header", "@Dana and a header");
            const third = yield* Queue.take(threads.startedTurns);
            return [second.prompt, third.prompt];
          }).pipe(Effect.scoped, Effect.provide(channelsAt(baseDir)));

          expect(prompts[0]).toContain("add a footer");
          expect(prompts[0]).not.toContain("draft the settings page");
          expect(prompts[1]).toContain("and a header");
          expect(prompts[1]).toContain("draft the settings page");
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );
});
