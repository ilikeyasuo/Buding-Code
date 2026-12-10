// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { ChatAttachmentId } from "@t3tools/contracts";

import { createPendingAttachmentId } from "../attachmentStore.ts";
import * as ServerConfig from "../config.ts";
import * as DocumentText from "../provider/DocumentText.ts";

import { ChannelThreads } from "./ChannelThreads.ts";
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

const apiAt = (baseDir: string, threads = fakeThreads()) =>
  channelsApiLayer.pipe(
    Layer.provide(Layer.succeed(ChannelThreads, threads.service)),
    Layer.provideMerge(DocumentText.layer),
    Layer.provideMerge(channelsAt(baseDir)),
  );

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
          attachments: [],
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
              attachments: [],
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
      }).pipe(Effect.scoped, Effect.provide(apiAt(baseDir, threads)));

      expect(Option.getOrThrow(listed).channels[0]?.threads).toEqual([
        { agentId: designBot.id, threadId: "t3-thread-1" },
      ]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("a picture sent to a channel reaches the bot's turn", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-api-" });
      const threads = fakeThreads();

      const result = yield* Effect.gen(function* () {
        const { attachmentsDir } = yield* ServerConfig.ServerConfig;
        const pendingId = createPendingAttachmentId()!;
        NodeFS.mkdirSync(attachmentsDir, { recursive: true });
        NodeFS.writeFileSync(NodePath.join(attachmentsDir, `${pendingId}.png`), "png!");
        yield* startRunner(threads);
        const { turnRunning } = yield* listen();
        yield* openChannel("channel-1", { quiet: true });
        const api = yield* OpenBotChannelsApi;
        yield* api.send({
          channelId: "channel-1",
          text: "@Dana what is wrong here?",
          recipientAgentId: null,
          replyToMessageId: null,
          attachments: [
            {
              type: "image",
              id: ChatAttachmentId.make(pendingId),
              name: "bug.png",
              mimeType: "image/png",
              sizeBytes: 4,
            },
          ],
        });
        yield* turnRunning;
        const page = Option.getOrThrow(yield* Stream.runHead(api.page("channel-1")));
        return { page, attachmentsDir };
      }).pipe(Effect.scoped, Effect.provide(apiAt(baseDir, threads)));

      const sent = result.page.messages.find((entry) => entry.author.kind == "member");
      expect(sent?.message.attachments).toEqual([
        expect.objectContaining({ name: "bug.png", kind: "image", mimeType: "image/png", size: 4 }),
      ]);
      const [turn] = [...threads.turns.values()];
      expect(turn?.attachments).toEqual([
        {
          type: "image",
          id: sent?.message.attachments?.[0]?.id,
          name: "bug.png",
          mimeType: "image/png",
          sizeBytes: 4,
        },
      ]);
      expect(
        NodeFS.existsSync(NodePath.join(result.attachmentsDir, `${turn?.attachments[0]?.id}.png`)),
      ).toBe(true);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("a new conversation moves each bot to a fresh thread", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-api-" });
      const threads = fakeThreads();

      const result = yield* Effect.gen(function* () {
        yield* startRunner(threads);
        const first = yield* listen();
        yield* openChannel();
        const turn = yield* Deferred.await(threads.started);
        threads.finish(turn.turnId, "Draft one.");
        yield* first.replyLanded;
        const api = yield* OpenBotChannelsApi;
        yield* api.context({ channelId: "channel-1", action: "new-conversation" });
        const second = yield* listen();
        yield* api.send({
          channelId: "channel-1",
          text: "@Dana start over",
          recipientAgentId: null,
          replyToMessageId: null,
          attachments: [],
        });
        yield* second.turnRunning;
        return Option.getOrThrow(yield* Stream.runHead(api.page("channel-1")));
      }).pipe(Effect.scoped, Effect.provide(apiAt(baseDir, threads)));

      const [first, second] = [...threads.turns.values()];
      expect(second?.threadId).not.toBe(first?.threadId);
      expect(second?.threadKey).not.toBe(first?.threadKey);
      expect(result.messages.some((entry) => entry.message.itemType == "context-reset")).toBe(true);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("compacting asks each bot's thread to compact, and deleting history removes them", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-api-" });
      const threads = fakeThreads();

      const page = yield* Effect.gen(function* () {
        yield* startRunner(threads);
        const { replyLanded } = yield* listen();
        yield* openChannel();
        const turn = yield* Deferred.await(threads.started);
        threads.finish(turn.turnId, "Draft one.");
        yield* replyLanded;
        const api = yield* OpenBotChannelsApi;
        yield* api.context({ channelId: "channel-1", action: "compact" });
        yield* api.context({ channelId: "channel-1", action: "delete-history" });
        return Option.getOrThrow(yield* Stream.runHead(api.page("channel-1")));
      }).pipe(Effect.scoped, Effect.provide(apiAt(baseDir, threads)));

      expect(threads.compacted).toEqual(["t3-thread-1"]);
      expect(threads.removed).toEqual(["t3-thread-1"]);
      expect(page.messages).toEqual([]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("a new conversation waits while a bot's thread is busy", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-api-" });
      const threads = fakeThreads();

      const refused = yield* Effect.gen(function* () {
        yield* startRunner(threads);
        const { replyLanded } = yield* listen();
        yield* openChannel();
        const turn = yield* Deferred.await(threads.started);
        threads.finish(turn.turnId, "Draft one.");
        yield* replyLanded;
        threads.busyThreads.add(turn.threadId);
        return yield* (yield* OpenBotChannelsApi)
          .context({ channelId: "channel-1", action: "new-conversation" })
          .pipe(Effect.flip);
      }).pipe(Effect.scoped, Effect.provide(apiAt(baseDir, threads)));

      expect(refused).toMatchObject({ _tag: "OpenBotChannelError", reason: "failed" });
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("a channel picture is kept as an attachment every client can load", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-api-" });
      // The smallest valid PNG: a 1x1 transparent pixel.
      const png =
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

      const result = yield* Effect.gen(function* () {
        const { bots } = yield* OpenBotChannels;
        const { attachmentsDir } = yield* ServerConfig.ServerConfig;
        const api = yield* OpenBotChannelsApi;
        bots.upsert(designBot);
        const channel = yield* api.save({ draft });
        yield* api.setImage({
          channelId: channel.id,
          image: { mimeType: "image/png", base64: png },
        });
        const pictured = Option.getOrThrow(yield* Stream.runHead(api.page(channel.id))).channel;
        const files = NodeFS.readdirSync(attachmentsDir);
        yield* api.setImage({ channelId: channel.id, image: null });
        const cleared = Option.getOrThrow(yield* Stream.runHead(api.page(channel.id))).channel;
        return { pictured, files, left: NodeFS.readdirSync(attachmentsDir), cleared };
      }).pipe(Effect.scoped, Effect.provide(apiAt(baseDir)));

      const attachmentId = result.pictured.imageUrl?.replace(/^t3-attachment:/, "");
      expect(result.pictured.imageUrl).toMatch(/^t3-attachment:openbot-channel-/);
      expect(result.files).toEqual([`${attachmentId}.png`]);
      expect(result.cleared.imageUrl ?? null).toBeNull();
      expect(result.left).toEqual([]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("a person keeps a channel's memories: adds, edits, deletes and clears them", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-api-" });

      const seen = yield* Effect.gen(function* () {
        const { bots } = yield* OpenBotChannels;
        const api = yield* OpenBotChannelsApi;
        bots.upsert(designBot);
        const channel = yield* api.save({ draft });
        const read = Stream.runHead(api.memories(channel.id)).pipe(
          Effect.map((memories) => Option.getOrThrow(memories).memories),
        );
        const change = (change: Parameters<typeof api.memory>[0]["change"]) =>
          api.memory({ channelId: channel.id, change });
        yield* change({ _tag: "create", text: "Ship on Fridays." });
        yield* change({ _tag: "create", text: "Use the staging bucket." });
        const added = yield* read;
        yield* change({ _tag: "update", memoryId: added[0]!.id, text: "Ship on Thursdays." });
        yield* change({ _tag: "delete", memoryId: added[1]!.id });
        const edited = yield* read;
        yield* change({ _tag: "clear" });
        return { added, edited, cleared: yield* read };
      }).pipe(Effect.scoped, Effect.provide(apiAt(baseDir)));

      expect(seen.added.map((memory) => memory.text).toSorted()).toEqual([
        "Ship on Fridays.",
        "Use the staging bucket.",
      ]);
      expect(seen.edited.map((memory) => [memory.text, memory.origin])).toEqual([
        ["Ship on Thursdays.", "manual"],
      ]);
      expect(seen.cleared).toEqual([]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
