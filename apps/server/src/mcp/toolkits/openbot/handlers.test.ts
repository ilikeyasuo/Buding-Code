import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Crypto from "effect/crypto/SecureRandom";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";

import { OpenBotChannels } from "../../../openbot/OpenBotChannels.ts";
import {
  channelsAt,
  designBot,
  fakeThreads,
  listen,
  openChannel,
  startRunner,
} from "../../../openbot/OpenBotChannels.testkit.ts";
import { callChannelTool } from "./handlers.ts";

/** A channel whose bot is mid-turn on its thread, and that thread's id. */
const runningTurn = (threads: ReturnType<typeof fakeThreads>) =>
  Effect.gen(function* () {
    yield* startRunner(threads);
    const watch = yield* listen();
    yield* openChannel();
    yield* watch.turnRunning;
    return { turn: yield* Deferred.await(threads.started), watch };
  });

const withChannels = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-tools-" });
    return yield* effect.pipe(Effect.scoped, Effect.provide(channelsAt(baseDir)));
  }).pipe(Effect.scoped, Effect.provide(Layer.merge(NodeServices.layer, Crypto.layerWebCrypto)));

describe("OpenBot channel tools", () => {
  it.effect("channel_result from a channel thread completes the task", () =>
    withChannels(
      Effect.gen(function* () {
        const channels = yield* OpenBotChannels;
        const threads = fakeThreads();
        const { turn, watch } = yield* runningTurn(threads);

        yield* callChannelTool(channels, turn.threadId, "channel_result", {
          text: "Settings page: two columns, grouped by provider.",
        });
        threads.finish(turn.turnId, "");
        const replies = yield* watch.replyLanded;

        expect(replies.map((entry) => entry.message.text)).toEqual([
          "Settings page: two columns, grouped by provider.",
        ]);
        expect(channels.service.store.tasks("channel-1").map((task) => task.state)).toEqual([
          "completed",
        ]);
      }),
    ),
  );

  it.effect("a non-channel thread cannot call channel tools", () =>
    withChannels(
      Effect.gen(function* () {
        const channels = yield* OpenBotChannels;
        const threads = fakeThreads();
        yield* runningTurn(threads);

        const refused = yield* callChannelTool(channels, "some-other-thread", "channel_result", {
          text: "Not mine to say.",
        }).pipe(Effect.asVoid, Effect.flip);

        expect(refused.message).toContain("channel thread");
        expect(
          channels.service.store
            .messages("channel-1")
            .filter((entry) => entry.author.id === designBot.id),
        ).toEqual([]);
      }),
    ),
  );

  it.effect("arguments cannot choose another channel", () =>
    withChannels(
      Effect.gen(function* () {
        const channels = yield* OpenBotChannels;
        const threads = fakeThreads();
        yield* openChannel("channel-2", { quiet: true });
        const { turn } = yield* runningTurn(threads);

        const refused = yield* callChannelTool(channels, turn.threadId, "channel_result", {
          text: "Posted elsewhere.",
          channelId: "channel-2",
        }).pipe(Effect.asVoid, Effect.flip);

        expect(refused.message).toContain("channelId");
        expect(channels.service.store.messages("channel-2")).toEqual([]);
      }),
    ),
  );
});
