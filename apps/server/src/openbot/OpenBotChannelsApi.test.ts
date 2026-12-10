import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import { OpenBotChannels } from "./OpenBotChannels.ts";
import { OpenBotChannelsApi, layer as channelsApiLayer } from "./OpenBotChannelsApi.ts";
import {
  channelsAt,
  designBot,
  fakeThreads,
  listen,
  openChannel,
  startRunner,
} from "./OpenBotChannels.testkit.ts";

const apiAt = (baseDir: string) => channelsApiLayer.pipe(Layer.provideMerge(channelsAt(baseDir)));

const draft = {
  name: "Launch",
  title: "Ship 1.0",
  instructions: "",
  members: [{ agentId: designBot.id }],
  leadAgentId: designBot.id,
};

describe("OpenBotChannelsApi", () => {
  it.effect("a channel made from a client takes messages, and archives and restores", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-api-" });

      const result = yield* Effect.gen(function* () {
        const { bots } = yield* OpenBotChannels;
        const api = yield* OpenBotChannelsApi;
        bots.upsert(designBot);
        const channel = yield* api.save({ draft });
        yield* api.send({
          channelId: channel.id,
          text: "Draft the release note.",
          recipientAgentId: null,
          replyToMessageId: null,
          attachmentDraftIds: [],
        });
        const page = yield* Stream.runHead(api.page(channel.id));
        yield* api.archive(channel.id);
        const archived = yield* Stream.runHead(api.list);
        yield* api.restore(channel.id);
        const restored = yield* Stream.runHead(api.list);
        const renamed = yield* api.save({
          channelId: channel.id,
          draft: { ...draft, name: "Launch room" },
        });
        return { channel, page, archived, restored, renamed };
      }).pipe(Effect.scoped, Effect.provide(apiAt(baseDir)));

      expect(result.channel).toMatchObject({ name: "Launch", title: "Ship 1.0", archived: false });
      expect(result.channel.id).toMatch(/^channel-/);
      const messages = Option.getOrThrow(result.page).messages;
      expect(messages.find((entry) => entry.author.kind == "member")?.message.text).toBe(
        "Draft the release note.",
      );
      expect(Option.getOrThrow(result.archived).channels[0]?.archived).toBe(true);
      expect(Option.getOrThrow(result.restored).channels[0]?.archived).toBe(false);
      expect(result.renamed).toMatchObject({ id: result.channel.id, name: "Launch room" });
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("a deleted or unknown channel is not found", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-api-" });

      const result = yield* Effect.gen(function* () {
        const { bots } = yield* OpenBotChannels;
        const api = yield* OpenBotChannelsApi;
        bots.upsert(designBot);
        const channel = yield* api.save({ draft });
        yield* api.remove(channel.id);
        return {
          deleted: yield* Stream.runHead(api.page(channel.id)).pipe(Effect.flip),
          unknown: yield* api
            .send({
              channelId: "channel-none",
              text: "Hello?",
              recipientAgentId: null,
              replyToMessageId: null,
              attachmentDraftIds: [],
            })
            .pipe(Effect.flip),
          listed: yield* Stream.runHead(api.list),
        };
      }).pipe(Effect.scoped, Effect.provide(apiAt(baseDir)));

      expect(result.deleted).toMatchObject({ _tag: "OpenBotChannelError", reason: "not-found" });
      expect(result.unknown).toMatchObject({ _tag: "OpenBotChannelError", reason: "not-found" });
      expect(Option.getOrThrow(result.listed).channels).toEqual([]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("a channel lists the T3 thread each member works it in", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-api-" });
      const threads = fakeThreads();

      const listed = yield* Effect.gen(function* () {
        yield* startRunner(threads);
        const { turnRunning } = yield* listen();
        yield* openChannel();
        yield* turnRunning;
        return yield* Stream.runHead((yield* OpenBotChannelsApi).list);
      }).pipe(Effect.scoped, Effect.provide(apiAt(baseDir)));

      expect(Option.getOrThrow(listed).channels[0]?.threads).toEqual([
        { agentId: designBot.id, threadId: "t3-thread-1" },
      ]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
