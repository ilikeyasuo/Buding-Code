import { MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  OpenBotChatRef,
  OpenBotMessageChange,
  OpenBotMessageState,
} from "@t3tools/contracts/openbot";
import { OpenBotChannelError } from "@t3tools/contracts/openbotChannels";
import {
  isMessageReaction,
  MESSAGE_PIN_TEXT_LIMIT,
  MESSAGE_PIN_THREAD_TITLE_LIMIT,
  MESSAGE_PINS_LIST_LIMIT,
  MESSAGE_PINS_LIMIT,
} from "@t3tools/openbot-vendor";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as PubSub from "effect/PubSub";
import * as Semaphore from "effect/Semaphore";
import type * as Stream from "effect/Stream";
import type { ChannelEvent } from "./channelHooks.ts";
import type { ChannelThreadError, ChannelThreads } from "./ChannelThreads.ts";
import type { OpenBotChannels } from "./OpenBotChannels.ts";

const CODE_BOT_ID = "code";

const refused = (message: string) => new OpenBotChannelError({ reason: "refused", message });
const unavailable = () =>
  new OpenBotChannelError({
    reason: "not-found",
    message: "This bot message is no longer available.",
  });
const failed = (error: ChannelThreadError) =>
  new OpenBotChannelError({ reason: "failed", message: error.reason });

export interface BotDmReadCursor {
  readonly botId: string;
  readonly threadId: string;
  readonly lastReadMessageId: string;
  readonly lastReadAt: string;
}

export function makeBotMessageActions(
  channels: OpenBotChannels["Service"],
  threads: ChannelThreads["Service"],
  viewer: Effect.Effect<{ readonly name: string }>,
  random: { readonly uuidV4: () => Effect.Effect<string> },
  changes: <A>(
    relevant: (event: ChannelEvent) => boolean,
    read: Effect.Effect<A, OpenBotChannelError>,
  ) => Stream.Stream<A, OpenBotChannelError>,
) {
  const db = channels.database.connection;
  // Keep references only. Deleted conversations and edited content must not survive in the pin list.
  db.exec(`CREATE TABLE IF NOT EXISTS t3_bot_message_marks (
    bot_id TEXT NOT NULL, thread_id TEXT NOT NULL, message_id TEXT NOT NULL,
    pinned_at TEXT, pinned_by TEXT, agent_pin INTEGER NOT NULL DEFAULT 0, emoji TEXT, agent_emoji TEXT,
    deleted_at TEXT,
    PRIMARY KEY(bot_id, thread_id, message_id)
  );
  CREATE INDEX IF NOT EXISTS t3_bot_pins ON t3_bot_message_marks(bot_id, pinned_at DESC) WHERE pinned_at IS NOT NULL;`);
  const hasDeletedAt = db
    .prepare("SELECT 1 FROM pragma_table_info('t3_bot_message_marks') WHERE name='deleted_at'")
    .get();
  if (!hasDeletedAt) {
    db.exec("ALTER TABLE t3_bot_message_marks ADD COLUMN deleted_at TEXT;");
  }
  db.exec(
    `CREATE INDEX IF NOT EXISTS t3_bot_deleted_messages ON t3_bot_message_marks(bot_id, thread_id) WHERE deleted_at IS NOT NULL;
     CREATE TABLE IF NOT EXISTS t3_openbot_dm_read_cursors (
       bot_id TEXT NOT NULL,
       thread_id TEXT NOT NULL,
       last_read_message_id TEXT NOT NULL,
       last_read_at TEXT NOT NULL,
       PRIMARY KEY(bot_id, thread_id)
     );`,
  );
  const stmtUpsertCursor = db.prepare(
    `INSERT INTO t3_openbot_dm_read_cursors (bot_id, thread_id, last_read_message_id, last_read_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(bot_id, thread_id) DO UPDATE SET
       last_read_message_id = excluded.last_read_message_id,
       last_read_at = excluded.last_read_at`,
  );
  const stmtGetCursor = db.prepare(
    "SELECT bot_id, thread_id, last_read_message_id, last_read_at FROM t3_openbot_dm_read_cursors WHERE bot_id = ? AND thread_id = ?",
  );
  const stmtListCursors = db.prepare(
    "SELECT bot_id, thread_id, last_read_message_id, last_read_at FROM t3_openbot_dm_read_cursors ORDER BY last_read_at DESC, bot_id ASC, thread_id ASC",
  );
  const stmtListCursorsByBot = db.prepare(
    "SELECT bot_id, thread_id, last_read_message_id, last_read_at FROM t3_openbot_dm_read_cursors WHERE bot_id = ? ORDER BY last_read_at DESC, thread_id ASC",
  );

  const rowToCursor = (row: Record<string, unknown>): BotDmReadCursor => ({
    botId: String(row.bot_id),
    threadId: String(row.thread_id),
    lastReadMessageId: String(row.last_read_message_id),
    lastReadAt: String(row.last_read_at),
  });

  const markReadCursor = Effect.fn("BotMessageActions.markReadCursor")(function* (
    botId: string,
    threadId: string,
    lastReadMessageId: string,
  ): Effect.fn.Return<BotDmReadCursor> {
    const lastReadAt = DateTime.formatIso(yield* DateTime.now);
    stmtUpsertCursor.run(botId, threadId, lastReadMessageId, lastReadAt);
    yield* PubSub.publish(channels.events, { type: "botMessages", botId });
    return { botId, threadId, lastReadMessageId, lastReadAt };
  });

  const readCursor = (botId: string, threadId: string): BotDmReadCursor | null => {
    const row = stmtGetCursor.get(botId, threadId) as Record<string, unknown> | undefined;
    return row ? rowToCursor(row) : null;
  };

  const listReadCursors = (botId?: string): ReadonlyArray<BotDmReadCursor> => {
    const rows = (botId ? stmtListCursorsByBot.all(botId) : stmtListCursors.all()) as Array<
      Record<string, unknown>
    >;
    return rows.map(rowToCursor);
  };
  const lock = Semaphore.makeUnsafe(1);
  const read = Effect.fn("BotMessageActions.read")(function* ({ botId, threadId }: OpenBotChatRef) {
    const isCode = botId === CODE_BOT_ID;
    const bot = isCode ? undefined : channels.bots.get(botId);
    if (!isCode && !bot) return yield* unavailable();
    const pins = db
      .prepare(
        "SELECT thread_id,message_id,pinned_at,pinned_by FROM t3_bot_message_marks WHERE bot_id=? AND pinned_at IS NOT NULL AND deleted_at IS NULL ORDER BY pinned_at DESC,rowid DESC LIMIT ?",
      )
      .all(botId, MESSAGE_PINS_LIST_LIMIT);
    const groups = new Map<ThreadId, MessageId[]>([[threadId, []]]);
    for (const pin of pins) {
      const id = ThreadId.make(String(pin.thread_id));
      const group = groups.get(id) ?? [];
      group.push(MessageId.make(String(pin.message_id)));
      groups.set(id, group);
    }
    const byId = new Map(pins.map((pin) => [pin.thread_id + "\u0000" + pin.message_id, pin]));
    const resolved = new Map<string, OpenBotMessageState["pins"][number]>();
    for (const [id, ids] of groups) {
      const projectId = bot
        ? bot.projectId
        : yield* threads.botChatProject(id).pipe(Effect.mapError(failed));
      if (!projectId) {
        if (id == threadId) return yield* unavailable();
        continue;
      }
      const chat = yield* threads.chatMessages(projectId, id, ids).pipe(Effect.mapError(failed));
      if (!chat && id == threadId) return yield* unavailable();
      if (!chat) continue;
      for (const item of chat.messages) {
        const pin = byId.get(id + "\u0000" + item.id);
        if (!pin) continue;
        resolved.set(id + "\u0000" + item.id, {
          messageId: item.id,
          threadId: id,
          threadTitle: chat.title.slice(0, MESSAGE_PIN_THREAD_TITLE_LIMIT),
          author: item.author,
          createdAt: item.createdAt,
          pinnedAt: String(pin.pinned_at),
          pinnedBy: String(pin.pinned_by),
          text: item.text.slice(0, MESSAGE_PIN_TEXT_LIMIT),
        });
      }
    }
    const emojis = db
      .prepare(
        "SELECT message_id,emoji,agent_emoji FROM t3_bot_message_marks WHERE bot_id=? AND thread_id=? AND deleted_at IS NULL AND (emoji IS NOT NULL OR agent_emoji IS NOT NULL)",
      )
      .all(botId, threadId);
    const deletedMessageIds = db
      .prepare(
        "SELECT message_id FROM t3_bot_message_marks WHERE bot_id=? AND thread_id=? AND deleted_at IS NOT NULL ORDER BY deleted_at ASC,rowid ASC",
      )
      .all(botId, threadId)
      .map((item) => MessageId.make(String(item.message_id)));
    const waits = channels.agentRoutines.waits.list(botId).waits.map((wait) => {
      const status = wait.wakeDeliveryId
        ? channels.mailbox.getDelivery(wait.wakeDeliveryId)?.delivery.status
        : null;
      return {
        id: wait.id,
        note: wait.note,
        request: wait.requestText.slice(0, MESSAGE_PIN_TEXT_LIMIT),
        openedAt: wait.createdAt,
        state:
          status == "queued" || status == "starting" || status == "running"
            ? ("resuming" as const)
            : wait.wokenAt
              ? ("woken" as const)
              : ("waiting" as const),
      };
    });
    const routineCards = channels.agentRoutines.cards(botId, threadId);
    return {
      ...(routineCards.length ? { routineCards } : {}),
      ...(waits.length ? { waits } : {}),
      skillSuggestion: channels.skills.suggestion(botId, threadId),
      pins: pins.flatMap((pin) => resolved.get(pin.thread_id + "\u0000" + pin.message_id) ?? []),
      reactions: Object.fromEntries(
        emojis
          .filter((item) => item.emoji != null)
          .map((item) => [String(item.message_id), String(item.emoji)]),
      ),
      botReactions: Object.fromEntries(
        emojis
          .filter((item) => item.agent_emoji != null)
          .map((item) => [String(item.message_id), String(item.agent_emoji)]),
      ),
      ...(deletedMessageIds.length ? { deletedMessageIds } : {}),
    } satisfies OpenBotMessageState;
  });
  const change = Effect.fn("BotMessageActions.change")(function* (
    { botId, threadId, messageId, change }: OpenBotMessageChange,
    agent: boolean,
  ) {
    const isCode = botId === CODE_BOT_ID;
    const bot = isCode ? undefined : channels.bots.profile(botId);
    if (!isCode && !bot) return yield* unavailable();
    const projectId = bot
      ? bot.projectId
      : yield* threads.botChatProject(threadId).pipe(Effect.mapError(failed));
    if (!projectId) return yield* unavailable();
    const chat = yield* threads
      .chatMessages(projectId, threadId, [messageId])
      .pipe(Effect.mapError(failed));
    const message = chat?.messages.find((item) => item.id == messageId);
    if (!message) return yield* unavailable();
    const key = [botId, threadId, messageId] as const;
    const previous = db
      .prepare(
        "SELECT pinned_at,agent_pin,emoji,agent_emoji,deleted_at FROM t3_bot_message_marks WHERE bot_id=? AND thread_id=? AND message_id=?",
      )
      .get(...key);
    if (change._tag == "delete") {
      if (agent) return yield* refused("Only a person can delete a message.");
      if (previous?.deleted_at != null) return;
      const activeRunId = chat?.activeRunId ?? null;
      if (
        (activeRunId !== null && (message.runId == null || message.runId === activeRunId)) ||
        (message.author === "assistant" && !message.completed)
      ) {
        return yield* refused("Wait for the current turn to finish before deleting this message.");
      }
      const now = DateTime.formatIso(yield* DateTime.now);
      db.prepare(
        `INSERT INTO t3_bot_message_marks (bot_id,thread_id,message_id,pinned_at,pinned_by,agent_pin,emoji,agent_emoji,deleted_at)
        VALUES(?,?,?,NULL,NULL,0,NULL,NULL,?)
        ON CONFLICT(bot_id,thread_id,message_id) DO UPDATE SET
          pinned_at=NULL,
          pinned_by=NULL,
          agent_pin=0,
          emoji=NULL,
          agent_emoji=NULL,
          deleted_at=excluded.deleted_at`,
      ).run(...key, now);
      const hasUnreadTable = db
        .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='t3_bot_unread'")
        .get();
      if (hasUnreadTable) {
        const affectedMembers = db
          .prepare(
            "SELECT DISTINCT member_id FROM t3_bot_unread WHERE bot_id=? AND thread_id=? AND message_id=?",
          )
          .all(...key);
        if (affectedMembers.length > 0) {
          db.prepare(
            "DELETE FROM t3_bot_unread WHERE bot_id=? AND thread_id=? AND message_id=?",
          ).run(...key);
          for (const row of affectedMembers) {
            yield* PubSub.publish(channels.events, {
              type: "botUnread",
              key: String(row.member_id),
            });
          }
        }
      }
      yield* PubSub.publish(channels.events, { type: "botMessages", botId });
      return;
    }
    if (previous?.deleted_at != null) return yield* unavailable();
    if (change._tag == "pin") {
      if ((previous?.pinned_at != null) == change.pinned) return;
      if (agent && !change.pinned && !previous?.agent_pin)
        return yield* refused("Only a person can remove a person's pin.");
      if (change.pinned) {
        const row = db
          .prepare(
            "SELECT count(*) AS total FROM t3_bot_message_marks WHERE bot_id=? AND thread_id=? AND pinned_at IS NOT NULL AND deleted_at IS NULL",
          )
          .get(botId, threadId);
        if (Number(row?.total) >= MESSAGE_PINS_LIMIT)
          return yield* refused("This chat has reached its pin limit.");
      }
      const now = DateTime.formatIso(yield* DateTime.now);
      const person = agent ? { name: bot?.name ?? "Code" } : yield* viewer;
      db.prepare(`INSERT INTO t3_bot_message_marks (bot_id,thread_id,message_id,pinned_at,pinned_by,agent_pin) VALUES(?,?,?,?,?,?)
      ON CONFLICT(bot_id,thread_id,message_id) DO UPDATE SET pinned_at=excluded.pinned_at,pinned_by=excluded.pinned_by,agent_pin=excluded.agent_pin`).run(
        ...key,
        change.pinned ? now : null,
        change.pinned ? person.name : null,
        Number(change.pinned && agent),
      );
    } else {
      const emoji = change.emoji;
      if (emoji != null && !isMessageReaction(emoji)) return yield* refused("Choose one emoji.");
      if (agent && message.author != "user")
        return yield* refused("React to the current user message only.");
      const column = agent ? "agent_emoji" : "emoji";
      if ((previous?.[column] ?? null) == emoji) return;
      if (emoji && message.author == "assistant" && message.completed && bot) {
        const id = yield* random.uuidV4();
        yield* threads
          .start({
            bot,
            key: "reaction:" + id,
            thread: threadId,
            threadKey: threadId,
            modelSelection: null,
            title: bot.name,
            prompt: emoji,
            attachments: [],
            reactionTo: message,
          })
          .pipe(Effect.mapError(failed));
      }
      db.prepare(`INSERT INTO t3_bot_message_marks (bot_id,thread_id,message_id,${column}) VALUES(?,?,?,?)
      ON CONFLICT(bot_id,thread_id,message_id) DO UPDATE SET ${column}=excluded.${column}`).run(
        ...key,
        emoji,
      );
    }
    db.prepare(
      "DELETE FROM t3_bot_message_marks WHERE bot_id=? AND thread_id=? AND message_id=? AND emoji IS NULL AND agent_emoji IS NULL AND pinned_at IS NULL AND deleted_at IS NULL",
    ).run(...key);
    yield* PubSub.publish(channels.events, { type: "botMessages", botId });
  }, lock.withPermits(1));
  const agentMark = Effect.fn("BotMessageActions.agentMark")(function* (
    ref: OpenBotChatRef,
    runId: string,
    action: { emoji: string } | { quote?: string | undefined; pinned?: boolean | undefined },
  ) {
    const isCode = ref.botId === CODE_BOT_ID;
    const bot = isCode ? undefined : channels.bots.get(ref.botId);
    if (!isCode && !bot) return yield* unavailable();
    const projectId = bot
      ? bot.projectId
      : yield* threads.botChatProject(ref.threadId).pipe(Effect.mapError(failed));
    if (!projectId) return yield* unavailable();
    const quote = "quote" in action ? action.quote?.trim() : undefined;
    const targets = yield* threads
      .chatTargets(projectId, ref.threadId, runId, quote)
      .pipe(Effect.mapError(failed));
    const pinned = !("pinned" in action) || action.pinned != false;
    const pins = () =>
      db
        .prepare(
          "SELECT message_id,agent_pin FROM t3_bot_message_marks WHERE bot_id=? AND thread_id=? AND pinned_at IS NOT NULL AND deleted_at IS NULL ORDER BY pinned_at DESC,rowid DESC",
        )
        .all(ref.botId, ref.threadId);
    const deletedIds = new Set(
      db
        .prepare(
          "SELECT message_id FROM t3_bot_message_marks WHERE bot_id=? AND thread_id=? AND deleted_at IS NOT NULL",
        )
        .all(ref.botId, ref.threadId)
        .map((row) => String(row.message_id)),
    );
    const ids = quote && !pinned ? new Set(pins().map((row) => row.message_id)) : null;
    const messageId = targets.find((id) => !deletedIds.has(id) && (!ids || ids.has(id)));
    if (!messageId)
      return yield* refused(
        quote ? "No matching message in this chat." : "This turn has no user message.",
      );
    if ("emoji" in action) {
      yield* change({ ...ref, messageId, change: { _tag: "reaction", emoji: action.emoji } }, true);
      return { status: "reacted", messageId, emoji: action.emoji };
    }
    yield* change({ ...ref, messageId, change: { _tag: "pin", pinned } }, true);
    const rows = pins();
    const chat = yield* threads
      .chatMessages(
        projectId,
        ref.threadId,
        rows.map((row) => MessageId.make(String(row.message_id))),
      )
      .pipe(Effect.mapError(failed));
    const messages = new Map(chat?.messages.map((item) => [item.id, item.text]));
    return {
      status: pinned ? "pinned" : "unpinned",
      messageId,
      pinsInThisChat: rows.flatMap((row) => {
        const text = messages.get(MessageId.make(String(row.message_id)));
        return text == null
          ? []
          : [{ text: text.slice(0, 160), pinnedBy: row.agent_pin ? "you" : "person" }];
      }),
    };
  });
  return {
    changeMessage: (input: OpenBotMessageChange) => change(input, false),
    agentMark,
    markReadCursor,
    readCursor,
    listReadCursors,
    messageState: (ref: OpenBotChatRef) =>
      changes((event) => event.type == "botMessages" && event.botId == ref.botId, read(ref)),
  };
}
