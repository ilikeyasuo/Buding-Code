import type {
  OpenBotChannelMessage,
  OpenBotChannelPinnedMessage,
} from "@t3tools/contracts/openbotChannels";

export const CHANNEL_QUICK_REACTIONS = ["👍", "❤️", "🎉", "👀", "🔥"] as const;

export interface ChannelReactionChip {
  readonly emoji: string;
  readonly count: number;
  readonly reactedByViewer: boolean;
}

export function resolveChannelPinnedIdSet(input: {
  readonly serverPins: ReadonlyArray<OpenBotChannelPinnedMessage> | undefined;
  readonly localPinIds: ReadonlyArray<string>;
  readonly pinOverrides: Readonly<Record<string, boolean>>;
}): ReadonlySet<string> {
  const base =
    input.serverPins !== undefined
      ? input.serverPins.map((pin) => pin.messageId)
      : input.localPinIds;
  const set = new Set<string>(base);
  for (const [messageId, pinned] of Object.entries(input.pinOverrides)) {
    if (pinned) set.add(messageId);
    else set.delete(messageId);
  }
  return set;
}

export function resolveChannelPinnedMessages(input: {
  readonly channelId: string;
  readonly serverPins: ReadonlyArray<OpenBotChannelPinnedMessage> | undefined;
  readonly messages: ReadonlyArray<OpenBotChannelMessage>;
  readonly pinnedIds: ReadonlySet<string>;
}): ReadonlyArray<OpenBotChannelMessage> {
  const byId = new Map(input.messages.map((entry) => [entry.id, entry]));
  const result: OpenBotChannelMessage[] = [];
  const included = new Set<string>();

  if (input.serverPins) {
    for (const pin of input.serverPins) {
      if (!input.pinnedIds.has(pin.messageId) || included.has(pin.messageId)) continue;
      included.add(pin.messageId);
      const loaded = byId.get(pin.messageId);
      if (loaded) {
        result.push(loaded);
      } else {
        result.push({
          id: pin.messageId,
          channelId: input.channelId,
          sequence: 0,
          author: { kind: "member", id: pin.pinnedBy, name: pin.authorName },
          taskId: null,
          superseded: false,
          message: {
            id: pin.messageId,
            author: "assistant",
            text: pin.text,
            createdAt: pin.pinnedAt,
            status: "completed",
          },
        });
      }
    }
  }

  for (const entry of input.messages) {
    if (!input.pinnedIds.has(entry.id) || included.has(entry.id)) continue;
    included.add(entry.id);
    result.push(entry);
  }

  return result;
}

export function resolveViewerReactions(input: {
  readonly serverReactions: Readonly<Record<string, string>> | undefined;
  readonly reactionOverrides: Readonly<Record<string, string | null>>;
}): Readonly<Record<string, string>> {
  const merged: Record<string, string> = { ...input.serverReactions };
  for (const [messageId, emoji] of Object.entries(input.reactionOverrides)) {
    if (emoji === null) {
      delete merged[messageId];
    } else {
      merged[messageId] = emoji;
    }
  }
  return merged;
}

export function resolveMessageReactionChips(input: {
  readonly messageId: string;
  readonly serverReactionsByMessage:
    | Readonly<Record<string, Readonly<Record<string, ReadonlyArray<string>>>>>
    | undefined;
  readonly serverViewerReactions: Readonly<Record<string, string>> | undefined;
  readonly viewerReactions: Readonly<Record<string, string>> | undefined;
}): ReadonlyArray<ChannelReactionChip> {
  const counts = new Map<string, number>();
  const serverMap = input.serverReactionsByMessage?.[input.messageId];
  if (serverMap) {
    for (const [emoji, members] of Object.entries(serverMap)) {
      if (members.length > 0) {
        counts.set(emoji, members.length);
      }
    }
  }

  const serverViewerEmoji = input.serverViewerReactions?.[input.messageId] ?? null;
  const effectiveViewerEmoji = input.viewerReactions?.[input.messageId] ?? null;

  if (serverViewerEmoji && serverViewerEmoji !== effectiveViewerEmoji) {
    const prev = counts.get(serverViewerEmoji) ?? 0;
    if (prev <= 1) counts.delete(serverViewerEmoji);
    else counts.set(serverViewerEmoji, prev - 1);
  }
  if (effectiveViewerEmoji && effectiveViewerEmoji !== serverViewerEmoji) {
    counts.set(effectiveViewerEmoji, (counts.get(effectiveViewerEmoji) ?? 0) + 1);
  } else if (effectiveViewerEmoji && !counts.has(effectiveViewerEmoji)) {
    counts.set(effectiveViewerEmoji, 1);
  }

  return [...counts.entries()].map(([emoji, count]) => ({
    emoji,
    count,
    reactedByViewer: effectiveViewerEmoji === emoji,
  }));
}
