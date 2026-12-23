import type {
  EnvironmentId,
  OpenBotChannelMessageMarks,
  OpenBotChannelPage,
  OpenBotChannelPinnedMessage,
} from "@t3tools/contracts";
import { create } from "zustand";

export interface ChannelPinnedMessage {
  readonly messageId: string;
  readonly authorName: string;
  readonly text: string;
  readonly pinnedAt: string;
  readonly pinnedBy?: string | undefined;
}

export type ChannelMessageReactionsMap = Readonly<
  Record<string, Readonly<Record<string, readonly string[]>>>
>;

export interface ChannelMarksEntry {
  readonly reactions: Readonly<Record<string, string>>;
  readonly reactionsByMessage: ChannelMessageReactionsMap;
  readonly pins: Readonly<Record<string, ChannelPinnedMessage>>;
  readonly hydrated: boolean;
}

interface ChannelMessageMarksState {
  readonly byChannelKey: Readonly<Record<string, ChannelMarksEntry>>;
  readonly hydrateFromServer: (
    environmentId: EnvironmentId,
    channelId: string,
    marks: Pick<OpenBotChannelMessageMarks, "pins" | "reactions" | "reactionsByMessage">,
  ) => void;
  readonly syncFromPage: (
    environmentId: EnvironmentId,
    channelId: string,
    page: Pick<OpenBotChannelPage, "pins" | "reactions" | "reactionsByMessage">,
  ) => void;
  readonly toggleReaction: (
    environmentId: EnvironmentId,
    channelId: string,
    messageId: string,
    emoji: string | null,
  ) => ChannelMarksEntry;
  readonly setPinned: (
    environmentId: EnvironmentId,
    channelId: string,
    pin: ChannelPinnedMessage | null,
    messageId: string,
  ) => ChannelMarksEntry;
  readonly restoreEntry: (
    environmentId: EnvironmentId,
    channelId: string,
    entry: ChannelMarksEntry,
  ) => void;
}

const EMPTY_CHANNEL_MARKS: ChannelMarksEntry = {
  reactions: {},
  reactionsByMessage: {},
  pins: {},
  hydrated: false,
};

const VIEWER_OPTIMISTIC_KEY = "__viewer__";

export function channelMarksKey(environmentId: EnvironmentId, channelId: string): string {
  return `${environmentId}:${channelId}`;
}

export function selectChannelMarks(
  byChannelKey: Readonly<Record<string, ChannelMarksEntry>>,
  environmentId: EnvironmentId,
  channelId: string,
): ChannelMarksEntry {
  return byChannelKey[channelMarksKey(environmentId, channelId)] ?? EMPTY_CHANNEL_MARKS;
}

function pinsArrayToRecord(
  pins: readonly OpenBotChannelPinnedMessage[] | undefined,
): Readonly<Record<string, ChannelPinnedMessage>> {
  const next: Record<string, ChannelPinnedMessage> = {};
  if (!pins) return next;
  for (const pin of pins) {
    next[pin.messageId] = {
      messageId: pin.messageId,
      authorName: pin.authorName,
      text: pin.text,
      pinnedAt: pin.pinnedAt,
      pinnedBy: pin.pinnedBy,
    };
  }
  return next;
}

function cloneReactionsByMessage(
  source: ChannelMessageReactionsMap | undefined,
): Record<string, Record<string, string[]>> {
  const next: Record<string, Record<string, string[]>> = {};
  if (!source) return next;
  for (const [messageId, emojiMap] of Object.entries(source)) {
    const copiedEmojiMap: Record<string, string[]> = {};
    for (const [emoji, members] of Object.entries(emojiMap)) {
      if (members.length > 0) {
        copiedEmojiMap[emoji] = [...members];
      }
    }
    if (Object.keys(copiedEmojiMap).length > 0) {
      next[messageId] = copiedEmojiMap;
    }
  }
  return next;
}

export const useChannelMessageMarksStore = create<ChannelMessageMarksState>()((set, get) => ({
  byChannelKey: {},
  hydrateFromServer: (environmentId, channelId, marks) =>
    set((state) => {
      const key = channelMarksKey(environmentId, channelId);
      return {
        byChannelKey: {
          ...state.byChannelKey,
          [key]: {
            pins: pinsArrayToRecord(marks.pins),
            reactions: { ...marks.reactions },
            reactionsByMessage: cloneReactionsByMessage(marks.reactionsByMessage),
            hydrated: true,
          },
        },
      };
    }),
  syncFromPage: (environmentId, channelId, page) => {
    if (
      page.pins === undefined &&
      page.reactions === undefined &&
      page.reactionsByMessage === undefined
    ) {
      return;
    }
    set((state) => {
      const key = channelMarksKey(environmentId, channelId);
      const current = state.byChannelKey[key] ?? EMPTY_CHANNEL_MARKS;
      return {
        byChannelKey: {
          ...state.byChannelKey,
          [key]: {
            pins: page.pins !== undefined ? pinsArrayToRecord(page.pins) : current.pins,
            reactions: page.reactions !== undefined ? { ...page.reactions } : current.reactions,
            reactionsByMessage:
              page.reactionsByMessage !== undefined
                ? cloneReactionsByMessage(page.reactionsByMessage)
                : current.reactionsByMessage,
            hydrated: true,
          },
        },
      };
    });
  },
  toggleReaction: (environmentId, channelId, messageId, emoji) => {
    const key = channelMarksKey(environmentId, channelId);
    const previous = get().byChannelKey[key] ?? EMPTY_CHANNEL_MARKS;
    const prevEmoji = previous.reactions[messageId] ?? null;
    const nextEmoji = emoji === null || prevEmoji === emoji ? null : emoji;
    const nextReactions = { ...previous.reactions };
    if (nextEmoji === null) {
      delete nextReactions[messageId];
    } else {
      nextReactions[messageId] = nextEmoji;
    }
    const nextByMessage = cloneReactionsByMessage(previous.reactionsByMessage);
    const msgMap = { ...nextByMessage[messageId] };
    if (prevEmoji && msgMap[prevEmoji]) {
      const filtered = msgMap[prevEmoji].filter((member) => member !== VIEWER_OPTIMISTIC_KEY);
      if (filtered.length === msgMap[prevEmoji].length && filtered.length > 0) {
        filtered.pop();
      }
      if (filtered.length === 0) {
        delete msgMap[prevEmoji];
      } else {
        msgMap[prevEmoji] = filtered;
      }
    }
    if (nextEmoji !== null) {
      const existing = msgMap[nextEmoji] ?? [];
      msgMap[nextEmoji] = existing.includes(VIEWER_OPTIMISTIC_KEY)
        ? existing
        : [...existing, VIEWER_OPTIMISTIC_KEY];
    }
    if (Object.keys(msgMap).length === 0) {
      delete nextByMessage[messageId];
    } else {
      nextByMessage[messageId] = msgMap;
    }
    set((state) => ({
      byChannelKey: {
        ...state.byChannelKey,
        [key]: {
          ...previous,
          reactions: nextReactions,
          reactionsByMessage: nextByMessage,
        },
      },
    }));
    return previous;
  },
  setPinned: (environmentId, channelId, pin, messageId) => {
    const key = channelMarksKey(environmentId, channelId);
    const previous = get().byChannelKey[key] ?? EMPTY_CHANNEL_MARKS;
    const nextPins = { ...previous.pins };
    if (pin === null) {
      delete nextPins[messageId];
    } else {
      nextPins[messageId] = pin;
    }
    set((state) => ({
      byChannelKey: {
        ...state.byChannelKey,
        [key]: {
          ...previous,
          pins: nextPins,
        },
      },
    }));
    return previous;
  },
  restoreEntry: (environmentId, channelId, entry) =>
    set((state) => ({
      byChannelKey: {
        ...state.byChannelKey,
        [channelMarksKey(environmentId, channelId)]: entry,
      },
    })),
}));
