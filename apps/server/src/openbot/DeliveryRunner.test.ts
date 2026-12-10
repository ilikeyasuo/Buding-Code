import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";

import * as ServerConfig from "../config.ts";
import { TextGeneration } from "../textGeneration/TextGeneration.ts";
import { ChannelThreads, type TurnEnd } from "./ChannelThreads.ts";
import { makeDeliveryRunner } from "./DeliveryRunner.ts";
import { OpenBotChannels, layer as openBotChannelsLayer } from "./OpenBotChannels.ts";

const actor = { id: "local", name: "Me" };

const designBot = {
  id: "bot-design",
  name: "Dana",
  title: "Designer",
  avatar: null,
  providerInstanceId: "claudeAgent",
  model: "claude-haiku-5-5",
  options: null,
  projectId: "project-dana",
  runtimeMode: "full-access",
} as const;

/** T3's side of a channel turn: threads and runs that outlive any one runner. */
const fakeThreads = () => {
  const turns = new Map<string, { threadId: string; turnId: string; prompt: string }>();
  const ends = new Map<string, Deferred.Deferred<TurnEnd>>();
  const replies = new Map<string, TurnEnd["messages"]>();
  const started = Deferred.makeUnsafe<{ threadId: string; turnId: string }>();
  const entered = Deferred.makeUnsafe<void>();
  const gate = Deferred.makeUnsafe<void>();
  Deferred.doneUnsafe(gate, Effect.void);
  let gated = gate;
  let startCalls = 0;
  const service = ChannelThreads.of({
    start: ({ key, thread, prompt }) =>
      Effect.gen(function* () {
        startCalls += 1;
        Deferred.doneUnsafe(entered, Effect.void);
        yield* Deferred.await(gated);
        return yield* Effect.sync(() => {
          const known = turns.get(key);
          if (known) return known;
          const turn = {
            threadId: thread ?? `t3-thread-${turns.size + 1}`,
            turnId: `t3-run-${turns.size + 1}`,
            prompt,
          };
          turns.set(key, turn);
          ends.set(turn.turnId, Deferred.makeUnsafe<TurnEnd>());
          Deferred.doneUnsafe(started, Effect.succeed(turn));
          return turn;
        });
      }),
    wait: ({ turnId }) => Deferred.await(ends.get(turnId)!),
    read: (threadId) =>
      Effect.sync(() =>
        [...turns.values()]
          .filter((turn) => turn.threadId === threadId)
          .flatMap((turn) => replies.get(turn.turnId) ?? []),
      ),
    interrupt: () => Effect.void,
  });
  const finish = (turnId: string, text: string) => {
    const messages = [
      {
        id: `${turnId}:reply`,
        turnId,
        text,
        createdAt: "2026-12-10T00:00:00.000Z",
        streaming: false,
      },
    ];
    replies.set(turnId, messages);
    Deferred.doneUnsafe(ends.get(turnId)!, Effect.succeed({ status: "completed", messages }));
  };
  /** Holds every start until the returned effect runs. */
  const holdStarts = () => {
    gated = Deferred.makeUnsafe<void>();
    const held = gated;
    return Effect.sync(() => Deferred.doneUnsafe(held, Effect.void));
  };
  return { service, turns, started, entered, finish, holdStarts, startCalls: () => startCalls };
};

const channelsAt = (baseDir: string) =>
  openBotChannelsLayer.pipe(
    Layer.provide(Layer.mock(TextGeneration)({})),
    Layer.provide(ServerConfig.layerTest(process.cwd(), baseDir)),
    Layer.provide(NodeServices.layer),
  );

const startRunner = (threads: ReturnType<typeof fakeThreads>) =>
  Effect.gen(function* () {
    const channels = yield* OpenBotChannels;
    const runner = yield* makeDeliveryRunner(channels, threads.service);
    yield* runner.recover();
    return { channels, runner };
  });

const openChannel = Effect.gen(function* () {
  const { service, bots } = yield* OpenBotChannels;
  bots.upsert(designBot);
  yield* service.command(
    {
      type: "save",
      operationId: "save-1",
      channelId: "channel-1",
      draft: {
        name: "new-page",
        title: "New page",
        instructions: "",
        members: [{ agentId: designBot.id }],
        leadAgentId: designBot.id,
      },
    },
    actor,
  );
  yield* service.command(
    {
      type: "send",
      operationId: "send-1",
      channelId: "channel-1",
      text: "@Dana draft the settings page",
      recipientAgentId: null,
      replyToMessageId: null,
      attachmentDraftIds: [],
    },
    actor,
  );
});

/** Listens for channel events from now on; `until` then waits for a condition on them. */
const listen = Effect.gen(function* () {
  const { service, events } = yield* OpenBotChannels;
  const changes = yield* PubSub.subscribe(events);
  const until = (condition: () => boolean) =>
    Effect.gen(function* () {
      while (!condition()) yield* PubSub.take(changes);
    });
  const botReplies = () =>
    service.store.messages("channel-1").filter((entry) => entry.author.id === designBot.id);
  const replyLanded = until(
    () =>
      botReplies().length > 0 &&
      service.store.tasks("channel-1").every((task) => task.state === "completed"),
  ).pipe(Effect.map(botReplies));
  const turnRunning = until(() =>
    service.store.assignments("channel-1").some((assignment) => assignment.state === "running"),
  );
  return { replyLanded, turnRunning };
});

describe("DeliveryRunner", () => {
  it.effect("a mention runs one turn and the reply lands in the channel", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-runner-" });
        const threads = fakeThreads();

        const replies = yield* Effect.gen(function* () {
          yield* startRunner(threads);
          const { replyLanded } = yield* listen;
          yield* openChannel;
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
          const { replyLanded } = yield* listen;
          const release = threads.holdStarts();
          yield* openChannel;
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

  it.effect("restart mid-turn does not repeat work", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-runner-" });
        const threads = fakeThreads();

        const turn = yield* Effect.gen(function* () {
          yield* startRunner(threads);
          const { turnRunning } = yield* listen;
          yield* openChannel;
          yield* turnRunning;
          return yield* Deferred.await(threads.started);
        }).pipe(Effect.scoped, Effect.provide(channelsAt(baseDir)));

        const replies = yield* Effect.gen(function* () {
          const { replyLanded } = yield* listen;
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
});
