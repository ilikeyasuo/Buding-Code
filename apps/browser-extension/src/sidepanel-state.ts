import type {
  RpcAgentTask,
  RpcBotSummary,
  RpcChannelMessage,
  RpcChannelPage,
  RpcChannelSummary,
  RpcSidebarPin,
} from "./rpc-client.ts";
import type { QueuedPost } from "./x-outbox.ts";

export type SidePanelRoute =
  | { readonly kind: "home" }
  | { readonly kind: "channel"; readonly channelId: string }
  | {
      readonly kind: "bot";
      readonly agentId: string;
      readonly taskId: string | null;
      readonly draftThread: boolean;
    }
  | { readonly kind: "settings" };

export interface ParsedHomeQuery {
  readonly raw: string;
  readonly mentionPrefix: string | null;
  readonly mentionMessage: string;
}

export function parseHomeQuery(input: string): ParsedHomeQuery {
  const trimmed = input.trim();
  const match = /^@(\S*)(?:\s+([\s\S]*))?$/u.exec(trimmed);
  if (!match) {
    return { raw: trimmed, mentionPrefix: null, mentionMessage: "" };
  }
  return {
    raw: trimmed,
    mentionPrefix: (match[1] ?? "").toLowerCase(),
    mentionMessage: (match[2] ?? "").trim(),
  };
}

export function filterBotsForQuery(bots: readonly RpcBotSummary[], query: string): RpcBotSummary[] {
  const visible = bots.filter((bot) => !bot.hiddenAt);
  const parsed = parseHomeQuery(query);
  if (parsed.mentionPrefix !== null) {
    const key = parsed.mentionPrefix;
    if (!key) return visible;
    return visible.filter((bot) => bot.name.toLowerCase().startsWith(key));
  }
  const key = parsed.raw.toLowerCase();
  if (!key) return visible;
  return visible.filter(
    (bot) => bot.name.toLowerCase().includes(key) || bot.title.toLowerCase().includes(key),
  );
}

export function filterChannelsForQuery(
  channels: readonly RpcChannelSummary[],
  query: string,
): RpcChannelSummary[] {
  const parsed = parseHomeQuery(query);
  if (parsed.mentionPrefix !== null) return [];
  const active = channels.filter((ch) => !ch.archived);
  const key = parsed.raw.toLowerCase();
  if (!key) return active;
  return active.filter(
    (ch) =>
      ch.name.toLowerCase().includes(key) ||
      ch.title.toLowerCase().includes(key) ||
      (ch.lastMessage?.text.toLowerCase().includes(key) ?? false),
  );
}

export type HomeListItem =
  | { readonly kind: "channel"; readonly channel: RpcChannelSummary }
  | { readonly kind: "agent"; readonly bot: RpcBotSummary };

export function resolvePinnedItems(
  pins: readonly RpcSidebarPin[],
  bots: readonly RpcBotSummary[],
  channels: readonly RpcChannelSummary[],
): HomeListItem[] {
  const botById = new Map(bots.map((bot) => [bot.id, bot]));
  const channelById = new Map(channels.filter((c) => !c.archived).map((c) => [c.id, c]));
  const items: HomeListItem[] = [];
  for (const pin of pins) {
    if (pin.kind === "agent") {
      const bot = botById.get(pin.id);
      if (bot && !bot.hiddenAt) items.push({ kind: "agent", bot });
    } else {
      const channel = channelById.get(pin.id);
      if (channel) items.push({ kind: "channel", channel });
    }
  }
  return items;
}

const NOT_CHAT_ITEM_TYPES = new Set(["commentary", "plan", "subagents", "routine_quiet_answer"]);

export function visibleChannelMessages(page: RpcChannelPage): RpcChannelMessage[] {
  return page.messages.filter(
    (entry) =>
      !entry.superseded &&
      !NOT_CHAT_ITEM_TYPES.has(entry.message.itemType ?? "") &&
      entry.message.text.trim().length > 0,
  );
}

export function activeChannelWorkerNames(
  page: RpcChannelPage,
  bots: readonly RpcBotSummary[],
): string[] {
  const botNames = new Map(bots.map((bot) => [bot.id, bot.name]));
  const workerIds = new Set<string>();
  for (const task of page.tasks) {
    if ((task.state === "running" || task.state === "queued") && task.ownerAgentId) {
      workerIds.add(task.ownerAgentId);
    }
  }
  for (const step of page.workingSteps ?? []) {
    if (step.status === "running") {
      workerIds.add(step.agentId);
    }
  }
  for (const entry of page.messages) {
    if (entry.message.status === "streaming" && entry.author.kind === "agent") {
      workerIds.add(entry.author.id);
    }
  }
  if (
    workerIds.size === 0 &&
    page.channel.leadAgentId &&
    page.tasks.some(
      (task) => !task.ownerAgentId && (task.state === "queued" || task.state === "waiting"),
    )
  ) {
    workerIds.add(page.channel.leadAgentId);
  }
  return [...workerIds].map((id) => botNames.get(id) ?? id);
}

export function openTasksForBot(tasks: readonly RpcAgentTask[], agentId: string): RpcAgentTask[] {
  return tasks
    .filter((task) => task.agentId === agentId && task.state !== "closed")
    .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
}

export function formatOutboxCountdown(posts: readonly QueuedPost[], now: number): string {
  if (posts.length === 0) return "";
  const due = Math.min(...posts.map((post) => post.nextAt));
  if (!Number.isFinite(due)) return "";
  const seconds = Math.max(0, Math.ceil((due - now) / 1_000));
  if (seconds === 0) return "Trying now…";
  const mins = Math.floor(seconds / 60);
  const secs = String(seconds % 60).padStart(2, "0");
  return `Next retry in ${mins}:${secs}`;
}

export function formatOutboxAge(createdAt: number, now: number): string {
  const minutes = Math.max(1, Math.round((now - createdAt) / 60_000));
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `${hours}h` : `${Math.round(hours / 24)}d`;
}
