import type {
  RpcAgentTask,
  RpcBotSummary,
  RpcChannelMessage,
  RpcChannelPage,
  RpcChannelSummary,
  RpcSidebarPin,
} from "./rpc-client.ts";
import type { SavedServer } from "./storage.ts";
import type { QueuedPost } from "./x-outbox.ts";

export type SidePanelRoute =
  | { readonly kind: "home" }
  | { readonly kind: "signin"; readonly serverId?: string | null; readonly adding?: boolean }
  | { readonly kind: "no-servers" }
  | { readonly kind: "connecting" }
  | { readonly kind: "channel"; readonly channelId: string }
  | {
      readonly kind: "bot";
      readonly agentId: string;
      readonly taskId: string | null;
      readonly draftThread: boolean;
    }
  | { readonly kind: "settings" }
  | { readonly kind: "new-bot" }
  | { readonly kind: "new-channel" }
  | { readonly kind: "bot-settings"; readonly agentId: string };

export function resolveActiveServer(
  servers: readonly SavedServer[],
  activeServerId: string | null,
  fallbackServerUrl: string,
): SavedServer | null {
  if (activeServerId) {
    const byId = servers.find((entry) => entry.id === activeServerId);
    if (byId) return byId;
  }
  if (fallbackServerUrl) {
    const byUrl = servers.find((entry) => entry.serverUrl === fallbackServerUrl);
    if (byUrl) return byUrl;
  }
  return servers[0] ?? null;
}

export const OPENBOT_AVATAR_HUES = [0, 30, 55, 100, 150, 185, 215, 245, 280, 320] as const;
export type OpenBotAvatarHue = (typeof OPENBOT_AVATAR_HUES)[number];
export type BotRuntimeMode = "approval-required" | "auto-accept-edits" | "auto" | "full-access";
export type BotAccessMode = "full" | "workspace";
export type BotBusyMessageMode = "queue" | "steer";
export type BotTaskLimit = 1 | 2 | 3 | 4;

export interface CreateBotFormInput {
  readonly name: string;
  readonly title: string;
  readonly duties: string;
  readonly avatarHue: OpenBotAvatarHue | null;
  readonly runtimeMode: BotRuntimeMode;
}

export interface CreateBotRpcPayload {
  readonly name: string;
  readonly title?: string;
  readonly duties?: string;
  readonly avatarHue: OpenBotAvatarHue | null;
  readonly runtimeMode: BotRuntimeMode;
}

export interface UpdateBotFormInput {
  readonly botId: string;
  readonly name: string;
  readonly title: string;
  readonly avatarHue: OpenBotAvatarHue | null;
  readonly runtimeMode: BotRuntimeMode;
  readonly access: BotAccessMode;
  readonly busyMessageMode: BotBusyMessageMode | null;
  readonly taskLimit: BotTaskLimit | null;
  readonly fastMode: boolean;
}

export interface UpdateBotRpcPayload {
  readonly botId: string;
  readonly name: string;
  readonly title: string;
  readonly avatarHue: OpenBotAvatarHue | null;
  readonly runtimeMode: BotRuntimeMode;
  readonly access: BotAccessMode;
  readonly busyMessageMode: BotBusyMessageMode | null;
  readonly taskLimit: BotTaskLimit | null;
  readonly fastMode: boolean;
}

export interface CreateChannelFormInput {
  readonly name: string;
  readonly title: string;
  readonly instructions: string;
  readonly memberIds: readonly string[];
  readonly leadAgentId: string | null;
}

export interface CreateChannelRpcPayload {
  readonly draft: {
    readonly name: string;
    readonly title: string;
    readonly instructions: string;
    readonly members: readonly { readonly agentId: string }[];
    readonly leadAgentId: string | null;
  };
}

export function isOpenBotAvatarHue(value: number): value is OpenBotAvatarHue {
  return (OPENBOT_AVATAR_HUES as readonly number[]).includes(value);
}

export function buildCreateBotPayload(
  input: CreateBotFormInput,
):
  | { readonly ok: true; readonly payload: CreateBotRpcPayload }
  | { readonly ok: false; readonly error: string } {
  const name = input.name.trim();
  if (!name) return { ok: false, error: "Agent name is required." };
  if (name.length > 80) return { ok: false, error: "Agent name must be 80 characters or fewer." };
  const title = input.title.trim();
  if (title.length > 120) return { ok: false, error: "Title must be 120 characters or fewer." };
  const duties = input.duties.trim();
  if (duties.length > 32_000) {
    return { ok: false, error: "Instructions must be 32,000 characters or fewer." };
  }
  return {
    ok: true,
    payload: {
      name,
      ...(title ? { title } : {}),
      ...(duties ? { duties } : {}),
      avatarHue: input.avatarHue,
      runtimeMode: input.runtimeMode,
    },
  };
}

export function buildUpdateBotPayload(
  input: UpdateBotFormInput,
):
  | { readonly ok: true; readonly payload: UpdateBotRpcPayload }
  | { readonly ok: false; readonly error: string } {
  const botId = input.botId.trim();
  if (!botId) return { ok: false, error: "Agent ID is required." };
  const name = input.name.trim();
  if (!name) return { ok: false, error: "Agent name is required." };
  if (name.length > 80) return { ok: false, error: "Agent name must be 80 characters or fewer." };
  const title = input.title.trim();
  if (title.length > 120) return { ok: false, error: "Title must be 120 characters or fewer." };
  return {
    ok: true,
    payload: {
      botId,
      name,
      title,
      avatarHue: input.avatarHue,
      runtimeMode: input.runtimeMode,
      access: input.access,
      busyMessageMode: input.busyMessageMode,
      taskLimit: input.taskLimit,
      fastMode: input.fastMode,
    },
  };
}

export function buildCreateChannelPayload(
  input: CreateChannelFormInput,
):
  | { readonly ok: true; readonly payload: CreateChannelRpcPayload }
  | { readonly ok: false; readonly error: string } {
  const name = input.name.trim();
  if (!name) return { ok: false, error: "Channel name is required." };
  if (name.length > 80) return { ok: false, error: "Channel name must be 80 characters or fewer." };
  const title = input.title.trim();
  if (title.length > 120) return { ok: false, error: "Title must be 120 characters or fewer." };
  const instructions = input.instructions.trim();
  if (instructions.length > 32_000) {
    return { ok: false, error: "Instructions must be 32,000 characters or fewer." };
  }
  const uniqueMembers = [...new Set(input.memberIds.map((id) => id.trim()).filter(Boolean))];
  if (uniqueMembers.length === 0) {
    return { ok: false, error: "Select at least one agent for the channel." };
  }
  const leadAgentId =
    input.leadAgentId && uniqueMembers.includes(input.leadAgentId)
      ? input.leadAgentId
      : (uniqueMembers[0] ?? null);
  return {
    ok: true,
    payload: {
      draft: {
        name,
        title,
        instructions,
        members: uniqueMembers.map((agentId) => ({ agentId })),
        leadAgentId,
      },
    },
  };
}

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
