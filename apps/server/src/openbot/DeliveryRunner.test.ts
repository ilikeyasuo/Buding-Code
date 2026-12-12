import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Fiber from "effect/Fiber";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Queue from "effect/Queue";
import * as TestClock from "effect/testing/TestClock";
import { type OrchestrationV2TurnItem, ProviderInstanceId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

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
          const { service } = yield* OpenBotChannels;
          const { until } = yield* listen();
          yield* Queue.offer(threads.updates, {
            type: "assistant_message",
            threadId: turn.threadId,
            runId: turn.turnId,
            messageId: `${turn.turnId}:reply`,
            text: "Settings page",
            streaming: true,
            startedAt: null,
            updatedAt: DateTime.makeUnsafe("2026-12-10T00:00:00Z"),
          } as OrchestrationV2TurnItem);
          yield* until(() =>
            service.store
              .messages("channel-1")
              .some(
                (entry) =>
                  entry.message.status === "streaming" && entry.message.text === "Settings page",
              ),
          );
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

  it.effect("a result note stays classified after completion, ordinary work notes do not", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-runner-" });
      yield* Effect.gen(function* () {
        const { service, turns } = yield* OpenBotChannels;
        const note = service.hooks.channelNote!;
        const observe = (ordinal: number, messageId: string) =>
          turns.observe("turn", {
            type: "assistant_message",
            messageId,
            phase: "commentary",
            text: "Progress",
            streaming: false,
            ordinal,
          } as OrchestrationV2TurnItem);
        observe(1, "first");
        expect(note("turn", "first:narration:0")).toBe("pending");
        turns.observe("turn", { type: "command_execution", ordinal: 2 } as OrchestrationV2TurnItem);
        expect(note("turn", "first:narration:0")).toBe("running");
        observe(3, "second");
        turns.observe("turn", {
          type: "dynamic_tool",
          toolName: "execute",
          input: { code: "await tools.channel_result({text:'done'})" },
          ordinal: 4,
        } as OrchestrationV2TurnItem);
        turns.finish("turn", "completed");
        expect(note("turn", "second:narration:0")).toBe("result");
        expect(note("turn", "first:narration:0")).toBeNull();
      }).pipe(Effect.provide(channelsAt(baseDir)));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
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

        expect(threads.released).toEqual([{ threadId: "t3-thread-1", turnId: "t3-run-1" }]);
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

  it.effect("deleting a channel waits for its starting turn and forgets only its work thread", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-runner-" });
      const threads = fakeThreads();
      yield* Effect.gen(function* () {
        const { channels } = yield* startRunner(threads);
        const release = threads.holdStarts();
        yield* openChannel();
        yield* Deferred.await(threads.entered);
        const starting = channels.mailbox.unfinished()[0]!;
        const settling = yield* channels.service.hooks.settleUnconfirmedStart!(
          starting.delivery.id,
        ).pipe(Effect.forkScoped({ startImmediately: true }));
        expect(settling.pollUnsafe()).toBeUndefined();
        const deleting = yield* channels.service
          .deleteChannel("channel-1")
          .pipe(Effect.forkScoped({ startImmediately: true }));
        yield* release;
        yield* Fiber.join(settling);
        yield* Fiber.join(deleting);
        expect(threads.removed).toEqual(["t3-thread-1"]);
        expect(channels.links.all()).toEqual([]);
        expect(channels.service.store.exists("channel-1")).toBe(false);
      }).pipe(Effect.provide(channelsAt(baseDir)));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("a new mention grants just that bot one attempt before the account resets", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-runner-" });
      const threads = fakeThreads();
      yield* Effect.gen(function* () {
        const { channels } = yield* startRunner(threads);
        yield* openChannel("channel-1", { quiet: true });
        channels.limits.limit("claudeAgent", 60_000);
        yield* send("retry", "@Dana retry now");
        const turn = yield* Queue.take(threads.startedTurns);
        expect(channels.limits.choose(channels.bots.profile(designBot.id)!)._tag).toBe("held");
        threads.limit(turn.turnId, "1970-01-01T00:01:00.000Z");
        const { until } = yield* listen();
        yield* until(() =>
          channels.service.store
            .assignments("channel-1")
            .some((assignment) => assignment.state === "interrupted"),
        );
        expect(threads.startCalls()).toBe(1);
      }).pipe(Effect.provide(channelsAt(baseDir)));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("a skip-policy routine cancels at the limit without queuing a later retry", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-runner-" });
      const threads = fakeThreads();
      yield* Effect.gen(function* () {
        const { channels } = yield* startRunner(threads);
        yield* openChannel("channel-1", { quiet: true });
        const routine = channels.routines.create({
          channelId: "channel-1",
          name: "Digest",
          instruction: "@Dana give a daily digest",
          active: true,
          timezone: "UTC",
          schedule: { kind: "daily", time: "09:00" },
          limitPolicy: "skip",
        });
        channels.limits.limit("claudeAgent", 60_000);
        const skipped = yield* channels.routines.test("channel-1", routine.id);
        expect(skipped.status).toBe("cancelled");
        expect(channels.service.store.tasks("channel-1")).toEqual([]);
        yield* TestClock.adjust("61 seconds");
        const { until } = yield* listen();
        const running = yield* channels.routines.test("channel-1", routine.id);
        const turn = yield* Queue.take(threads.startedTurns);
        threads.limit(turn.turnId, "1970-01-01T00:02:00.000Z");
        yield* until(() => channels.service.store.tasks("channel-1")[0]?.state === "cancelled");
        expect(
          channels.routines
            .listRuns("channel-1", routine.id)
            .find((entry) => entry.id === running.id)?.status,
        ).toBe("cancelled");
        yield* TestClock.adjust("61 seconds");
        expect(threads.startCalls()).toBe(1);
      }).pipe(Effect.provide(channelsAt(baseDir)));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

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
