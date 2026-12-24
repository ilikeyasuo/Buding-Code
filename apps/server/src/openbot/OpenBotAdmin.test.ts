import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";

import { channelLines, createChannel, sendToChannel, showChannel } from "./OpenBotAdmin.ts";
import { OpenBotBots } from "./OpenBotBots.ts";
import { OpenBotChannels } from "./OpenBotChannels.ts";
import {
  botsAt,
  fakeProjects,
  fakeThreads,
  listen,
  startRunner,
} from "./OpenBotChannels.testkit.ts";

describe("OpenBotAdmin", () => {
  it.effect("cli send then show prints the bot reply", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-admin-" });
      const threads = fakeThreads();

      const lines = yield* Effect.gen(function* () {
        const channels = yield* OpenBotChannels;
        yield* startRunner(threads);
        const bot = yield* (yield* OpenBotBots).create({
          name: "Dana",
          title: "Designer",
          modelSelection: {
            instanceId: ProviderInstanceId.make("claudeAgent"),
            model: "claude-haiku-5-5",
          },
        });
        const channel = yield* createChannel(channels, {
          name: "new-page",
          memberIds: [bot.id],
          leadId: bot.id,
        });
        const { replyLanded } = yield* listen(channel.id, bot.id);
        yield* sendToChannel(channels, channel.id, "@Dana draft the settings page");
        const turn = yield* Deferred.await(threads.started);
        threads.finish(turn.turnId, "Settings page draft: two columns.");
        yield* replyLanded;
        return channelLines(showChannel(channels, channel.id));
      }).pipe(Effect.scoped, Effect.provide(botsAt(baseDir, fakeProjects())));

      expect(lines.slice(1)).toEqual([
        "You: @Dana draft the settings page",
        "Dana: Settings page draft: two columns.",
      ]);
    }).pipe(
      Effect.scoped,
      Effect.provide(Layer.merge(NodeServices.layer, SecureRandom.layerWebCrypto)),
    ),
  );

  it.effect("refuses createChannel and sendToChannel while ServerSafeMode is active", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-admin-safe-" });

      yield* Effect.gen(function* () {
        const channels = yield* OpenBotChannels;
        const bot = yield* (yield* OpenBotBots).create({
          name: "Dana",
          title: "Designer",
          modelSelection: {
            instanceId: ProviderInstanceId.make("claudeAgent"),
            model: "claude-haiku-5-5",
          },
        });
        const channel = yield* createChannel(channels, {
          name: "ops",
          memberIds: [bot.id],
          leadId: bot.id,
        });

        yield* channels.safeMode.enter({ reason: "maintenance" });
        const createBlocked = yield* createChannel(channels, {
          name: "blocked",
          memberIds: [bot.id],
          leadId: bot.id,
        }).pipe(Effect.flip);
        expect(createBlocked._tag).toBe("ServerSafeModeRefused");

        const sendBlocked = yield* sendToChannel(channels, channel.id, "@Dana hello").pipe(
          Effect.flip,
        );
        expect(sendBlocked._tag).toBe("ServerSafeModeRefused");

        yield* channels.safeMode.exit();
      }).pipe(Effect.scoped, Effect.provide(botsAt(baseDir, fakeProjects())));
    }).pipe(
      Effect.scoped,
      Effect.provide(Layer.merge(NodeServices.layer, SecureRandom.layerWebCrypto)),
    ),
  );
});
