import type { EnvironmentId } from "@t3tools/contracts";
import { create } from "zustand";
import { persist } from "zustand/middleware";

export interface ChannelPinnedMessage {
  readonly messageId: string;
  readonly authorName: string;
  readonly text: string;
  readonly pinnedAt: string;
}

export interface ChannelMarksEntry {
  readonly reactions: Readonly<Record<string, string>>;
  readonly pins: Readonly<Record<string, ChannelPinnedMessage>>;
}

interface ChannelMessageMarksState {
  readonly byChannelKey: Readonly<Record<string, ChannelMarksEntry>>;
  readonly toggleReaction: (
    environmentId: EnvironmentId,
    channelId: string,
    messageId: string,
    emoji: string | null,
  ) => void;
  readonly setPinned: (
    environmentId: EnvironmentId,
    channelId: string,
    pin: ChannelPinnedMessage | null,
    messageId: string,
  ) => void;
}

const EMPTY_CHANNEL_MARKS: ChannelMarksEntry = {
  reactions: {},
  pins: {},
};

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

export const useChannelMessageMarksStore = create<ChannelMessageMarksState>()(
  persist(
    (set) => ({
      byChannelKey: {},
      toggleReaction: (environmentId, channelId, messageId, emoji) =>
        set((state) => {
          const key = channelMarksKey(environmentId, channelId);
          const current = state.byChannelKey[key] ?? EMPTY_CHANNEL_MARKS;
          const nextReactions = { ...current.reactions };
          if (emoji === null || nextReactions[messageId] === emoji) {
            delete nextReactions[messageId];
          } else {
            nextReactions[messageId] = emoji;
          }
          return {
            byChannelKey: {
              ...state.byChannelKey,
              [key]: {
                ...current,
                reactions: nextReactions,
              },
            },
          };
        }),
      setPinned: (environmentId, channelId, pin, messageId) =>
        set((state) => {
          const key = channelMarksKey(environmentId, channelId);
          const current = state.byChannelKey[key] ?? EMPTY_CHANNEL_MARKS;
          const nextPins = { ...current.pins };
          if (pin === null) {
            delete nextPins[messageId];
          } else {
            nextPins[messageId] = pin;
          }
          return {
            byChannelKey: {
              ...state.byChannelKey,
              [key]: {
                ...current,
                pins: nextPins,
              },
            },
          };
        }),
    }),
    {
      name: "t3code:openbot-channel-message-marks:v1",
    },
  ),
);
