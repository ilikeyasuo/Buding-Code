import type {
  OpenBotChannelMessage,
  OpenBotChannelSummary,
  OpenBotConversationMessage,
} from "@t3tools/contracts";

const ROUTING_PREFIX = "channel-routing-event:";
/** Bookkeeping rows OpenBot keeps in the transcript but never shows as messages. */
const HIDDEN_ITEM_TYPES = new Set(["plan", "subagents"]);

/** A stable hue per member, so a bot keeps its color in every channel. */
export function memberHue(id: string): number {
  let hash = 0;
  for (let index = 0; index < id.length; index += 1) {
    hash = (hash * 31 + id.charCodeAt(index)) | 0;
  }
  return Math.abs(hash) % 360;
}

export function memberInitial(name: string): string {
  return Array.from(name.trim())[0]?.toUpperCase() ?? "?";
}

export interface ChannelRouting {
  readonly action: "assigned" | "continued";
  readonly agentId: string;
}

/** OpenBot marks who a request went to with a system row named `channel-routing-event:<action>:<agent>`. */
function channelRouting(message: OpenBotConversationMessage): ChannelRouting | null {
  if (message.author !== "system" || !message.itemType?.startsWith(ROUTING_PREFIX)) return null;
  const [action, agentId, ...extra] = message.itemType.slice(ROUTING_PREFIX.length).split(":");
  if (extra.length > 0 || !agentId || (action !== "assigned" && action !== "continued")) {
    return null;
  }
  return { action, agentId };
}

export type ChannelRow =
  | { readonly kind: "day"; readonly key: string; readonly at: string }
  | { readonly kind: "routing"; readonly key: string; readonly routing: ChannelRouting }
  | { readonly kind: "notice"; readonly key: string; readonly entry: OpenBotChannelMessage }
  | { readonly kind: "reset"; readonly key: string; readonly entry: OpenBotChannelMessage }
  | { readonly kind: "commentary"; readonly key: string; readonly entry: OpenBotChannelMessage }
  | {
      readonly kind: "message";
      readonly key: string;
      readonly entry: OpenBotChannelMessage;
      /** Same author as the row above, so the name and avatar are not repeated. */
      readonly continued: boolean;
    };

const dayOf = (iso: string) => {
  const date = new Date(iso);
  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
};

/** The transcript as rows: day separators, routing markers, notices and grouped messages. */
export function channelRows(messages: ReadonlyArray<OpenBotChannelMessage>): ChannelRow[] {
  const rows: ChannelRow[] = [];
  let day: string | null = null;
  let previousAuthor: string | null = null;
  for (const entry of messages) {
    const message = entry.message;
    if (entry.superseded || HIDDEN_ITEM_TYPES.has(message.itemType ?? "")) continue;
    const entryDay = dayOf(message.createdAt);
    if (entryDay !== day) {
      day = entryDay;
      previousAuthor = null;
      rows.push({ kind: "day", key: `day:${entry.id}`, at: message.createdAt });
    }
    const routing = channelRouting(message);
    if (routing !== null) {
      rows.push({ kind: "routing", key: entry.id, routing });
      continue;
    }
    if (message.itemType === "context-reset") {
      previousAuthor = null;
      rows.push({ kind: "reset", key: entry.id, entry });
      continue;
    }
    if (message.itemType === "commentary") {
      rows.push({ kind: "commentary", key: entry.id, entry });
      continue;
    }
    if (message.author === "system" || entry.author.kind === "coordinator") {
      previousAuthor = null;
      rows.push({ kind: "notice", key: entry.id, entry });
      continue;
    }
    const author = `${entry.author.kind}:${entry.author.id}`;
    rows.push({ kind: "message", key: entry.id, entry, continued: author === previousAuthor });
    previousAuthor = author;
  }
  return rows;
}

/** Live channels first, most recent activity on top; deleted ones in their own list. */
export function sortChannels(channels: ReadonlyArray<OpenBotChannelSummary>) {
  const at = (channel: OpenBotChannelSummary) => channel.lastMessage?.at ?? channel.createdAt;
  const sorted = channels.toSorted((left, right) => at(right).localeCompare(at(left)));
  return {
    live: sorted.filter((channel) => !channel.archived),
    archived: sorted.filter((channel) => channel.archived),
  };
}
