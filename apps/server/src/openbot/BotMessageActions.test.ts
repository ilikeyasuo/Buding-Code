import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Stream from "effect/Stream";

import { makeBotMessageActions } from "./BotMessageActions.ts";
import type { BotChatMessage } from "./ChannelThreads.ts";
import { OpenBotChannels } from "./OpenBotChannels.ts";
import { channelsAt, designBot, fakeThreads } from "./OpenBotChannels.testkit.ts";

describe("BotMessageActions", () => {
  it.effect(
    "rejects deleting a DM message while its turn is still running and allows deletion once completed",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const baseDir = yield* fs.makeTempDirectoryScoped({
            prefix: "t3-openbot-msg-actions-",
          });
          const threadId = ThreadId.make("dm-thread-1");
          const userMsgId = MessageId.make("msg-user-1");
          const assistantMsgId = MessageId.make("msg-assistant-1");

          let activeRunId: string | null = "run-active";
          let assistantCompleted = false;

          yield* Effect.gen(function* () {
            const channels = yield* OpenBotChannels;
            channels.bots.upsert(designBot);

            const messagesFor = (): ReadonlyArray<BotChatMessage> => [
              {
                id: userMsgId,
                author: "user",
                text: "Run the deploy script",
                createdAt: "2026-12-10T00:00:01.000Z",
                completed: true,
                runId: "run-active",
              },
              {
                id: assistantMsgId,
                author: "assistant",
                text: "Deploying now...",
                createdAt: "2026-12-10T00:00:02.000Z",
                completed: assistantCompleted,
                runId: "run-active",
              },
            ];

            const actions = makeBotMessageActions(
              channels,
              {
                ...fakeThreads().service,
                chatMessages: (_projectId, id, messageIds) =>
                  Effect.sync(() => {
                    if (id !== threadId) return null;
                    const all = messagesFor();
                    const picked =
                      messageIds.length === 0
                        ? all
                        : all.filter((entry) => messageIds.includes(entry.id));
                    return {
                      title: "Deploy DM",
                      messages: picked,
                      activeRunId,
                    };
                  }),
              },
              Effect.succeed({ name: "Me" }),
              { uuidV4: () => Effect.succeed("uuid-1") },
              (_relevant, read) => Stream.fromEffect(read),
            );

            // While activeRunId matches the user message's turn, deletion is refused.
            const blockedUser = yield* actions
              .changeMessage({
                botId: designBot.id,
                threadId,
                messageId: userMsgId,
                change: { _tag: "delete" },
              })
              .pipe(Effect.result);
            expect(Result.isFailure(blockedUser)).toBe(true);
            if (Result.isFailure(blockedUser)) {
              expect(blockedUser.failure.reason).toBe("refused");
              expect(blockedUser.failure.message).toContain("Wait for the current turn to finish");
            }

            // Even if activeRunId clears, an incomplete assistant message still refuses deletion.
            activeRunId = null;
            const blockedAssistant = yield* actions
              .changeMessage({
                botId: designBot.id,
                threadId,
                messageId: assistantMsgId,
                change: { _tag: "delete" },
              })
              .pipe(Effect.result);
            expect(Result.isFailure(blockedAssistant)).toBe(true);
            if (Result.isFailure(blockedAssistant)) {
              expect(blockedAssistant.failure.reason).toBe("refused");
            }

            // Once the turn completes, deletion succeeds and clears any prior pin on that message.
            assistantCompleted = true;
            yield* actions.changeMessage({
              botId: designBot.id,
              threadId,
              messageId: userMsgId,
              change: { _tag: "pin", pinned: true },
            });
            yield* actions.changeMessage({
              botId: designBot.id,
              threadId,
              messageId: userMsgId,
              change: { _tag: "delete" },
            });

            const state = yield* actions
              .messageState({ botId: designBot.id, threadId })
              .pipe(Stream.runHead, Effect.map(Option.getOrThrow));
            expect(state.deletedMessageIds).toEqual([userMsgId]);
            expect(state.pins).toEqual([]);
          }).pipe(Effect.scoped, Effect.provide(channelsAt(baseDir)));
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("persists DM read cursors in SQLite across restarts and filters by botId", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const baseDir = yield* fs.makeTempDirectoryScoped({
          prefix: "t3-openbot-dm-cursors-",
        });
        const threadA = ThreadId.make("dm-thread-a");
        const threadB = ThreadId.make("dm-thread-b");

        yield* Effect.gen(function* () {
          const channels = yield* OpenBotChannels;
          const actions = makeBotMessageActions(
            channels,
            fakeThreads().service,
            Effect.succeed({ name: "Me" }),
            { uuidV4: () => Effect.succeed("uuid-1") },
            (_relevant, read) => Stream.fromEffect(read),
          );

          expect(actions.readCursor(designBot.id, threadA)).toBeNull();

          const first = yield* actions.markReadCursor(designBot.id, threadA, "msg-10");
          expect(first.lastReadMessageId).toBe("msg-10");

          const updated = yield* actions.markReadCursor(designBot.id, threadA, "msg-25");
          expect(updated.lastReadMessageId).toBe("msg-25");

          yield* actions.markReadCursor("bot-other", threadB, "msg-99");

          expect(actions.readCursor(designBot.id, threadA)?.lastReadMessageId).toBe("msg-25");
          expect(
            actions.listReadCursors(designBot.id).map((entry) => entry.lastReadMessageId),
          ).toEqual(["msg-25"]);
          expect(actions.listReadCursors()).toHaveLength(2);
        }).pipe(Effect.scoped, Effect.provide(channelsAt(baseDir)));

        // Re-opening against the same SQLite database preserves persisted DM read cursors.
        yield* Effect.gen(function* () {
          const channels = yield* OpenBotChannels;
          const actions = makeBotMessageActions(
            channels,
            fakeThreads().service,
            Effect.succeed({ name: "Me" }),
            { uuidV4: () => Effect.succeed("uuid-2") },
            (_relevant, read) => Stream.fromEffect(read),
          );

          expect(actions.readCursor(designBot.id, threadA)?.lastReadMessageId).toBe("msg-25");
          expect(actions.readCursor("bot-other", threadB)?.lastReadMessageId).toBe("msg-99");
          expect(actions.listReadCursors()).toHaveLength(2);
        }).pipe(Effect.scoped, Effect.provide(channelsAt(baseDir)));
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  );
});
