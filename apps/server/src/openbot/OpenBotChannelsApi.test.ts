// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { MessageId, ThreadId, ChatAttachmentId } from "@t3tools/contracts";

import { createPendingAttachmentId } from "../attachmentStore.ts";
import * as ServerConfig from "../config.ts";
import * as DocumentText from "../provider/DocumentText.ts";

import { ChannelThreads } from "./ChannelThreads.ts";
import { OpenBotChannels } from "./OpenBotChannels.ts";
import {
  ChannelViewer,
  OpenBotChannelsApi,
  layer as channelsApiLayer,
} from "./OpenBotChannelsApi.ts";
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
  it.effect(
    "pins resolve the original bot chat and only a new assistant reaction sends a reply",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-pins-" });
        const threads = fakeThreads();
        const ref = { botId: designBot.id, threadId: ThreadId.make("direct") };
        const messageId = MessageId.make("original");
        const question = MessageId.make("question");
        const source = {
          ...threads,
          service: {
            ...threads.service,
            chatTargets: (_project: string, _thread: ThreadId, _run: string, quote?: string) =>
              Effect.succeed(quote == "Design" ? [messageId] : [question]),
            chatMessages: (project: string, id: ThreadId) =>
              Effect.succeed(
                project == designBot.projectId && id == ref.threadId
                  ? {
                      title: "Review",
                      messages: [
                        {
                          id: question,
                          author: "user" as const,
                          text: "What next?",
                          createdAt: "2026-12-11T00:00:00.000Z",
                          completed: false,
                        },
                        {
                          id: messageId,
                          author: "assistant" as const,
                          text: "Design",
                          createdAt: "2026-12-12T00:00:00.000Z",
                          completed: true,
                        },
                      ],
                    }
                  : null,
              ),
          },
        };
        yield* Effect.gen(function* () {
          const api = yield* OpenBotChannelsApi;
          const channels = yield* OpenBotChannels;
          channels.bots.upsert(designBot);
          const snapshot = api
            .messageState(ref)
            .pipe(Stream.runHead, Effect.map(Option.getOrThrow));
          const unread = api.unread.pipe(Stream.runHead, Effect.map(Option.getOrThrow));
          yield* api.changeUnread({ ...ref, _tag: "unread" });
          const first = (yield* unread)[0]!;
          expect(first).toMatchObject({ ...ref, messageId });
          const member = { id: "paired", name: "Other", admin: false };
          expect(yield* unread.pipe(Effect.provideService(ChannelViewer, member))).toEqual([]);
          yield* api.changeUnread({ ...ref, _tag: "unread", messageId: question });
          yield* api.changeUnread({ ...ref, _tag: "read", token: first.token });
          const updated = (yield* unread)[0]!;
          expect(updated.messageId).toBe(question);
          yield* api.changeUnread({ ...ref, _tag: "read", token: updated.token });
          expect(yield* unread).toEqual([]);
          yield* api
            .changeUnread({ ...ref, _tag: "unread", messageId: MessageId.make("missing") })
            .pipe(Effect.flip);
          yield* api
            .changeUnread({ ...ref, _tag: "unread", threadId: ThreadId.make("other") })
            .pipe(Effect.flip);
          const pin = api.changeMessage({
            ...ref,
            messageId,
            change: { _tag: "pin", pinned: true },
          });
          yield* pin;
          yield* pin;
          expect((yield* snapshot).pins).toMatchObject([
            { messageId, text: "Design", threadTitle: "Review" },
          ]);
          expect(
            (yield* api.agentMark(ref, "run", { quote: "Design", pinned: false }).pipe(Effect.flip))
              .reason,
          ).toBe("refused");
          yield* api.agentMark(ref, "run", { emoji: "🎉" });
          yield* api.changeMessage({
            ...ref,
            messageId: question,
            change: { _tag: "reaction", emoji: "👏" },
          });
          expect(yield* snapshot).toMatchObject({
            reactions: { question: "👏" },
            botReactions: { question: "🎉" },
          });
          yield* api.changeMessage({
            ...ref,
            messageId: question,
            change: { _tag: "reaction", emoji: null },
          });
          expect((yield* snapshot).botReactions).toEqual({ question: "🎉" });
          const react = (emoji: string | null) =>
            api.changeMessage({ ...ref, messageId, change: { _tag: "reaction", emoji } });
          expect((yield* react("two emojis 👍👍").pipe(Effect.flip)).reason).toBe("refused");
          yield* react("👍");
          yield* react("👍");
          expect((yield* snapshot).reactions[messageId]).toBe("👍");
          yield* react(null);
          expect(threads.startCalls()).toBe(1);
          expect((yield* snapshot).reactions).toEqual({});
          expect(
            (yield* api
              .changeMessage({
                ...ref,
                threadId: ThreadId.make("other"),
                messageId,
                change: { _tag: "pin", pinned: true },
              })
              .pipe(Effect.flip)).reason,
          ).toBe("not-found");
          yield* api.changeMessage({ ...ref, messageId, change: { _tag: "pin", pinned: false } });
          expect((yield* snapshot).pins).toEqual([]);
          expect(yield* api.agentMark(ref, "run", { quote: "Design" })).toMatchObject({
            status: "pinned",
            pinsInThisChat: [{ text: "Design", pinnedBy: "you" }],
          });
          yield* api.agentMark(ref, "run", { quote: "Design", pinned: false });
          expect((yield* snapshot).pins).toEqual([]);
        }).pipe(Effect.scoped, Effect.provide(apiAt(baseDir, source)));
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("keeps mixed chat order and promotes children when deleting a synced folder", () =>
    Effect.gen(function* () {
      const baseDir = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped({
        prefix: "t3-layout-",
      });
      const saved = yield* Effect.gen(function* () {
        const api = yield* OpenBotChannelsApi;
        (yield* OpenBotChannels).bots.upsert(designBot);
        const channel = yield* api.save({ draft });
        const root = (yield* api.changeLayout({ type: "create", name: "Work" })).sections[0]!.id;
        const child = (yield* api.changeLayout({
          type: "create",
          name: "Design",
          parentId: root,
          agentId: designBot.id,
        })).sections[1]!.id;
        const leaf = (yield* api.changeLayout({ type: "create", name: "Drafts", parentId: child }))
          .sections[2]!.id;
        yield* api
          .changeLayout({ type: "create", name: "Too deep", parentId: leaf })
          .pipe(Effect.flip);
        yield* api
          .changeLayout({ type: "nest", sectionId: root, parentId: child, beforeSectionId: null })
          .pipe(Effect.flip);
        yield* api.changeLayout({ type: "create", name: "work" }).pipe(Effect.flip);
        yield* api
          .changeLayout({ type: "assign", agentId: "missing", sectionId: child })
          .pipe(Effect.flip);
        const layout = yield* api.changeLayout({
          type: "move-agent",
          agentId: channel.id,
          sectionId: child,
          beforeAgentId: designBot.id,
        });
        expect(layout.agentOrder).toEqual([channel.id, designBot.id]);
        return { layout, root, child, leaf, channel };
      }).pipe(Effect.scoped, Effect.provide(apiAt(baseDir)));
      yield* Effect.gen(function* () {
        const api = yield* OpenBotChannelsApi;
        const { layout, root, child, leaf, channel } = saved;
        expect(yield* api.layout.pipe(Stream.runHead, Effect.map(Option.getOrThrow))).toEqual(
          layout,
        );
        const next = yield* api.changeLayout({ type: "delete", sectionId: child });
        expect(next.sections).toContainEqual({ id: leaf, name: "Drafts", parentId: root });
        expect(next.agentAssignments).toEqual({ [designBot.id]: root, [channel.id]: root });
      }).pipe(Effect.scoped, Effect.provide(apiAt(baseDir)));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
  it.effect(
    "seeds sidebar pins once, scopes members and preserves the owner order across restarts",
    () =>
      Effect.gen(function* () {
        const baseDir = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped({
          prefix: "t3-sidebar-pins-",
        });
        const item = { kind: "agent", id: designBot.id } as const;
        const target = yield* Effect.gen(function* () {
          const api = yield* OpenBotChannelsApi;
          (yield* OpenBotChannels).bots.upsert(designBot);
          const { id } = yield* api.save({ draft });
          const target = { kind: "channel", id } as const;
          const initial = yield* api.changePin({
            change: { _tag: "seed", items: [item, item], folderItems: [target] },
          });
          expect(initial.items).toEqual([item]);
          const { bots } = yield* OpenBotChannels;
          bots.remove(item.id, "2026-12-13T00:00:00.000Z");
          const paired = { id: "admin-device", name: "Owner", admin: true };
          yield* api
            .changePin({ change: { _tag: "set", item: target, pinned: true, folder: false } })
            .pipe(Effect.provideService(ChannelViewer, paired));
          bots.restore(item.id);
          const other = { id: "member", name: "M", admin: false };
          const get = api.pins.pipe(Stream.runHead, Effect.map(Option.getOrThrow));
          expect((yield* get.pipe(Effect.provideService(ChannelViewer, other))).items).toEqual([]);
          expect((yield* get).items).toEqual([item, target]);
          yield* api.changePin({ change: { _tag: "move", item, target } });
          const later = yield* api.changePin({
            change: { _tag: "seed", items: [item], folderItems: [] },
          });
          expect(later.items).toEqual([target, item]);
          expect(later.folderItems).toEqual([target]);
          return target;
        }).pipe(Effect.scoped, Effect.provide(apiAt(baseDir)));
        yield* Effect.gen(function* () {
          const api = yield* OpenBotChannelsApi;
          const restored = yield* api.pins.pipe(Stream.runHead, Effect.map(Option.getOrThrow));
          expect(restored.items).toEqual([target, item]);
          const unpin = yield* api.changePin({
            change: { _tag: "set", item: target, folder: false, pinned: false },
          });
          expect(unpin.items).toEqual([item]);
          expect(unpin.folderItems).toEqual([target]);
        }).pipe(Effect.scoped, Effect.provide(apiAt(baseDir)));
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
  it.effect("two members have distinct authors, ownership and read cursors", () =>
    Effect.gen(function* () {
      const baseDir = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped({
        prefix: "t3-openbot-members-",
      });
      yield* Effect.gen(function* () {
        const api = yield* OpenBotChannelsApi;
        const { bots } = yield* OpenBotChannels;
        bots.upsert(designBot);
        const { id: channelId } = yield* api.save({ draft });
        const member = { id: "member-b", name: "B", admin: false };
        yield* api
          .send({
            channelId,
            text: "Hello",
            recipientAgentId: null,
            replyToMessageId: null,
            attachments: [],
          })
          .pipe(Effect.provideService(ChannelViewer, member));
        const page = Stream.runHead(api.page(channelId)).pipe(Effect.map(Option.getOrThrow));
        const own = yield* page.pipe(Effect.provideService(ChannelViewer, member));
        const message = own.messages.find((item) => item.author.kind == "member")!;
        expect(message).toMatchObject({ own: true, author: { id: member.id, name: member.name } });
        expect((yield* page).messages.find((item) => item.id == message.id)?.own).toBe(false);
        const other = { id: "member-c", name: "C", admin: false };
        const denied = yield* api
          .deleteMessage(channelId, message.id)
          .pipe(Effect.provideService(ChannelViewer, other), Effect.flip);
        expect(denied.reason).toBe("refused");
        expect(
          (yield* api
            .archive(channelId)
            .pipe(Effect.provideService(ChannelViewer, member), Effect.flip)).reason,
        ).toBe("refused");
        yield* api
          .read(channelId, own.throughSequence)
          .pipe(Effect.provideService(ChannelViewer, member));
        const unread = Stream.runHead(api.list).pipe(
          Effect.map((value) => Option.getOrThrow(value).channels[0]!.unreadCount),
        );
        expect(yield* unread.pipe(Effect.provideService(ChannelViewer, member))).toBe(0);
        expect(yield* unread.pipe(Effect.provideService(ChannelViewer, other))).toBeGreaterThan(0);
      }).pipe(Effect.scoped, Effect.provide(apiAt(baseDir)));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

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
        const next = [...threads.turns.values()][1]!;
        threads.finish(next.turnId, "Draft two.");
        yield* second.replyLanded;
        const page = Option.getOrThrow(yield* Stream.runHead(api.page("channel-1")));
        yield* api.context({ channelId: "channel-1", action: "delete-history" });
        expect(threads.removed).toEqual([turn.threadId, next.threadId]);
        return page;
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

  it.effect(
    "a channel mounts up to eight host folders, guards protected ones, and reports missing ones",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-api-" });
        const workRoot = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-folders-" });
        const realWorkRoot = yield* fs.realPath(workRoot);
        const dirs = Array.from({ length: 9 }, (_, index) => `${realWorkRoot}/repo-${index + 1}`);
        const nested = `${dirs[0]}/sub`;
        yield* Effect.forEach(
          [...dirs, nested],
          (dir) => fs.makeDirectory(dir, { recursive: true }),
          {
            discard: true,
          },
        );

        const seen = yield* Effect.gen(function* () {
          const { bots } = yield* OpenBotChannels;
          const api = yield* OpenBotChannelsApi;
          bots.upsert(designBot);
          const channel = yield* api.save({ draft });
          const add = (folderPath: string) =>
            api.folder({ channelId: channel.id, change: { _tag: "add", path: folderPath } });
          const remove = (folderPath: string) =>
            api.folder({ channelId: channel.id, change: { _tag: "remove", path: folderPath } });

          const missing = yield* add(`${realWorkRoot}/does-not-exist`);
          const protectedDir = yield* add(baseDir);
          const addedNested = yield* add(nested);
          const coveredSame = yield* add(nested);
          const replacedByParent = yield* add(dirs[0]!);
          const coveredChild = yield* add(nested);
          for (const dir of dirs.slice(1, 8)) yield* add(dir);
          const overLimit = yield* add(dirs[8]!);
          yield* fs.remove(dirs[7]!, { recursive: true });
          const listedWithMissing = yield* api.folders(channel.id);
          const removed = yield* remove(dirs[7]!);
          return {
            missing,
            protectedDir,
            addedNested,
            coveredSame,
            replacedByParent,
            coveredChild,
            overLimit,
            listedWithMissing,
            removed,
          };
        }).pipe(Effect.scoped, Effect.provide(apiAt(baseDir)));

        expect(seen.missing).toMatchObject({ _tag: "refused", refusal: "missing" });
        expect(seen.protectedDir).toMatchObject({ _tag: "refused", refusal: "protected" });
        expect(seen.addedNested).toMatchObject({ _tag: "added", path: nested, replaced: [] });
        expect(seen.coveredSame).toMatchObject({ _tag: "covered", folder: nested });
        expect(seen.replacedByParent).toMatchObject({
          _tag: "added",
          path: dirs[0],
          replaced: [nested],
        });
        expect(seen.coveredChild).toMatchObject({ _tag: "covered", folder: dirs[0] });
        expect(seen.overLimit).toMatchObject({ _tag: "refused", refusal: "limit" });
        expect(seen.listedWithMissing.folders.find((entry) => entry.path == dirs[7])).toEqual({
          path: dirs[7],
          found: false,
        });
        expect(seen.removed).toMatchObject({ _tag: "removed", path: dirs[7] });
        expect(seen.removed.list.folders).toHaveLength(7);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "channel routines can be created, updated, run now, processed when due, and deleted",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-api-" });
        const threads = fakeThreads();

        const seen = yield* Effect.gen(function* () {
          yield* startRunner(threads);
          const { bots, routines } = yield* OpenBotChannels;
          const api = yield* OpenBotChannelsApi;
          bots.upsert(designBot);
          const channel = yield* api.save({ draft });
          const readRoutines = Stream.runHead(api.routines(channel.id)).pipe(
            Effect.map((list) => Option.getOrThrow(list).routines),
          );

          yield* api.routine({
            channelId: channel.id,
            change: {
              _tag: "create",
              name: "Daily standup",
              instruction: "Summarize yesterday's progress.",
              active: true,
              timezone: "UTC",
              schedule: { kind: "daily", time: "09:00" },
            },
          });
          const created = yield* readRoutines;
          const routine = created[0]!;

          yield* api.routine({
            channelId: channel.id,
            change: {
              _tag: "update",
              routineId: routine.id,
              name: "Morning standup",
              schedule: { kind: "weekdays", time: "09:30" },
            },
          });
          const updated = yield* readRoutines;

          yield* api.routine({
            channelId: channel.id,
            change: { _tag: "test", routineId: routine.id },
          });
          const afterTestRuns = (yield* api.routineRuns({
            channelId: channel.id,
            routineId: routine.id,
          })).runs;
          const page = Option.getOrThrow(yield* Stream.runHead(api.page(channel.id)));

          const dueInstant = DateTime.toDateUtc(
            DateTime.makeUnsafe(Date.parse(updated[0]!.trigger.nextRunAt) + 1_000),
          );
          yield* routines.processDue(dueInstant);
          const afterDueRuns = (yield* api.routineRuns({
            channelId: channel.id,
            routineId: routine.id,
          })).runs;

          yield* api.routine({
            channelId: channel.id,
            change: { _tag: "delete", routineId: routine.id },
          });
          const afterDelete = yield* readRoutines;

          return { created, updated, afterTestRuns, page, afterDueRuns, afterDelete };
        }).pipe(Effect.scoped, Effect.provide(apiAt(baseDir, threads)));

        expect(seen.created).toHaveLength(1);
        expect(seen.updated[0]).toMatchObject({
          name: "Morning standup",
          trigger: { schedule: { kind: "weekdays", time: "09:30" } },
        });
        expect(seen.afterTestRuns).toHaveLength(1);
        expect(seen.afterTestRuns[0]).toMatchObject({
          kind: "manual",
          source: "test",
          routineName: "Morning standup",
        });
        expect(
          seen.page.messages.some((msg) => msg.message.text == "Summarize yesterday's progress."),
        ).toBe(true);
        expect(seen.afterDueRuns.length).toBeGreaterThanOrEqual(1);
        expect(seen.afterDelete).toEqual([]);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
