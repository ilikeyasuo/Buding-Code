import type { EnvironmentId, OpenBotBot, OpenBotChannelSummary } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { create } from "zustand";

import type { OpenBotEnvironment } from "../../state/botProjects";
import { botItemKey } from "./botsSidebarStore";

export const OPENBOT_CHAT_HISTORY_LIMIT = 50;

export type OpenBotChatHistoryEntry =
  | {
      readonly kind: "bot";
      readonly environmentId: EnvironmentId;
      readonly botId: string;
      readonly threadId?: string;
    }
  | {
      readonly kind: "channel";
      readonly environmentId: EnvironmentId;
      readonly channelId: string;
    };

export interface OpenBotChatHistoryState {
  readonly entries: readonly OpenBotChatHistoryEntry[];
  readonly index: number;
}

export interface OpenBotHistoryThreadRef {
  readonly environmentId: EnvironmentId;
  readonly id: string;
  readonly projectId: string;
  readonly archivedAt: unknown;
}

export function sameOpenBotHistoryChat(
  left: OpenBotChatHistoryEntry | undefined,
  right: OpenBotChatHistoryEntry | undefined,
): boolean {
  if (!left || !right || left.kind !== right.kind || left.environmentId !== right.environmentId) {
    return false;
  }
  return left.kind === "bot" && right.kind === "bot"
    ? left.botId === right.botId
    : left.kind === "channel" && right.kind === "channel"
      ? left.channelId === right.channelId
      : false;
}

export function sameOpenBotHistoryEntry(
  left: OpenBotChatHistoryEntry | undefined,
  right: OpenBotChatHistoryEntry | undefined,
): boolean {
  if (!sameOpenBotHistoryChat(left, right)) return false;
  if (left?.kind === "bot" && right?.kind === "bot") {
    return left.threadId === right.threadId;
  }
  return true;
}

export function completesOpenBotHistoryEntry(
  held: OpenBotChatHistoryEntry | undefined,
  entry: OpenBotChatHistoryEntry | undefined,
): boolean {
  if (!sameOpenBotHistoryChat(held, entry)) return false;
  if (held?.kind === "bot" && entry?.kind === "bot") {
    return held.threadId === undefined || held.threadId === entry.threadId;
  }
  return true;
}

export function nearestOpenBotHistoryIndex(
  state: OpenBotChatHistoryState,
  offset: 1 | -1,
  exists: (entry: OpenBotChatHistoryEntry) => boolean,
): number {
  const open = state.entries[state.index];
  for (
    let index = state.index + offset;
    index >= 0 && index < state.entries.length;
    index += offset
  ) {
    const entry = state.entries[index];
    if (
      entry &&
      exists(entry) &&
      !sameOpenBotHistoryEntry(entry, open) &&
      !completesOpenBotHistoryEntry(entry, open)
    ) {
      return index;
    }
  }
  return -1;
}

export function recordOpenBotHistoryEntry(
  state: OpenBotChatHistoryState,
  entry: OpenBotChatHistoryEntry,
  target: number | null,
  exists: (candidate: OpenBotChatHistoryEntry) => boolean,
): OpenBotChatHistoryState {
  if (target !== null && completesOpenBotHistoryEntry(state.entries[target], entry)) {
    const nextEntries = state.entries.slice();
    nextEntries[target] = entry;
    return { entries: nextEntries, index: target };
  }
  const held = state.entries[state.index];
  if (sameOpenBotHistoryEntry(held, entry)) {
    return state;
  }
  if (
    completesOpenBotHistoryEntry(held, entry) ||
    (sameOpenBotHistoryChat(held, entry) && held !== undefined && !exists(held))
  ) {
    const nextEntries = state.entries.slice();
    nextEntries[state.index] = entry;
    return { entries: nextEntries, index: state.index };
  }
  const entries = [...state.entries.slice(0, state.index + 1), entry].slice(
    -OPENBOT_CHAT_HISTORY_LIMIT,
  );
  return { entries, index: entries.length - 1 };
}

export function openBotHistoryEntryKey(entry: OpenBotChatHistoryEntry | null): string | null {
  if (!entry) return null;
  return entry.kind === "bot"
    ? `bot:${entry.environmentId}:${entry.botId}:${entry.threadId ?? ""}`
    : `channel:${entry.environmentId}:${entry.channelId}`;
}

export function findOpenBotHistoryBot(
  environments: readonly OpenBotEnvironment[],
  environmentId: EnvironmentId,
  botId: string,
): OpenBotBot | null {
  const env = environments.find((candidate) => candidate.environmentId === environmentId);
  if (!env) return null;
  const bots = AsyncResult.getOrElse(env.bots, () => null)?.bots ?? [];
  return bots.find((bot) => bot.id === botId) ?? null;
}

export function findOpenBotHistoryChannel(
  environments: readonly OpenBotEnvironment[],
  environmentId: EnvironmentId,
  channelId: string,
): OpenBotChannelSummary | null {
  const env = environments.find((candidate) => candidate.environmentId === environmentId);
  if (!env) return null;
  const channels = AsyncResult.getOrElse(env.channels, () => null)?.channels ?? [];
  return channels.find((channel) => channel.id === channelId) ?? null;
}

export function isOpenBotHistoryEntryValid(
  entry: OpenBotChatHistoryEntry,
  options: {
    readonly environments: readonly OpenBotEnvironment[];
    readonly threads: readonly OpenBotHistoryThreadRef[];
    readonly hiddenBotKeys: readonly string[];
  },
): boolean {
  if (entry.kind === "channel") {
    const channel = findOpenBotHistoryChannel(
      options.environments,
      entry.environmentId,
      entry.channelId,
    );
    return channel !== null && !channel.archived;
  }
  const bot = findOpenBotHistoryBot(options.environments, entry.environmentId, entry.botId);
  if (!bot) return false;
  const key = botItemKey(entry.environmentId, bot.id);
  const hidden =
    bot.hiddenAt === undefined ? options.hiddenBotKeys.includes(key) : bot.hiddenAt != null;
  if (hidden) return false;
  if (entry.threadId !== undefined) {
    const thread = options.threads.find(
      (candidate) =>
        candidate.environmentId === entry.environmentId &&
        candidate.id === entry.threadId &&
        candidate.projectId === bot.projectId,
    );
    if (!thread || thread.archivedAt != null) return false;
  }
  return true;
}

export function resolveOpenBotHistoryEntryLabel(
  entry: OpenBotChatHistoryEntry | undefined,
  environments: readonly OpenBotEnvironment[],
): string | null {
  if (!entry) return null;
  if (entry.kind === "channel") {
    const channel = findOpenBotHistoryChannel(environments, entry.environmentId, entry.channelId);
    return channel ? `#${channel.name}` : null;
  }
  const bot = findOpenBotHistoryBot(environments, entry.environmentId, entry.botId);
  return bot ? bot.name : null;
}

export function resolveOpenBotChatEntryFromPathname(
  pathname: string,
  environments: readonly OpenBotEnvironment[],
  threads: readonly OpenBotHistoryThreadRef[],
): OpenBotChatHistoryEntry | null {
  const channelMatch = /^\/channels\/([^/]+)\/([^/]+)/u.exec(pathname);
  if (channelMatch) {
    const environmentId = decodeURIComponent(channelMatch[1]!) as EnvironmentId;
    const channelId = decodeURIComponent(channelMatch[2]!);
    return { kind: "channel", environmentId, channelId };
  }
  const threadMatch = /^\/([^/]+)\/([^/]+)/u.exec(pathname);
  if (!threadMatch) return null;
  const firstSegment = decodeURIComponent(threadMatch[1]!);
  if (firstSegment === "settings" || firstSegment === "channels" || firstSegment === "usage") {
    return null;
  }
  const environmentId = firstSegment as EnvironmentId;
  const threadId = decodeURIComponent(threadMatch[2]!);
  const activeThread = threads.find(
    (thread) => thread.environmentId === environmentId && thread.id === threadId,
  );
  if (!activeThread) return null;
  const env = environments.find((candidate) => candidate.environmentId === environmentId);
  if (!env) return null;
  const bots = AsyncResult.getOrElse(env.bots, () => null)?.bots ?? [];
  const bot = bots.find((candidate) => candidate.projectId === activeThread.projectId);
  if (!bot) return null;
  return { kind: "bot", environmentId, botId: bot.id, threadId: activeThread.id };
}

interface OpenBotChatHistoryStoreState extends OpenBotChatHistoryState {
  readonly pendingTarget: number | null;
  readonly activeEnvironmentId: EnvironmentId | null;
  readonly goBackHandler: (() => void) | null;
  readonly goForwardHandler: (() => void) | null;
  readonly record: (
    entry: OpenBotChatHistoryEntry,
    exists: (candidate: OpenBotChatHistoryEntry) => boolean,
  ) => void;
  readonly setPendingTarget: (target: number | null) => void;
  readonly setActiveEnvironmentId: (environmentId: EnvironmentId | null) => void;
  readonly registerNavigationHandlers: (handlers: {
    readonly goBack: () => void;
    readonly goForward: () => void;
  }) => () => void;
}

export const useOpenBotChatHistoryStore = create<OpenBotChatHistoryStoreState>((set, get) => ({
  entries: [],
  index: -1,
  pendingTarget: null,
  activeEnvironmentId: null,
  goBackHandler: null,
  goForwardHandler: null,
  record: (entry, exists) => {
    const { entries, index, pendingTarget } = get();
    const next = recordOpenBotHistoryEntry({ entries, index }, entry, pendingTarget, exists);
    set({
      entries: next.entries,
      index: next.index,
      pendingTarget: null,
      activeEnvironmentId: entry.environmentId,
    });
  },
  setPendingTarget: (pendingTarget) => set({ pendingTarget }),
  setActiveEnvironmentId: (activeEnvironmentId) => set({ activeEnvironmentId }),
  registerNavigationHandlers: ({ goBack, goForward }) => {
    set({ goBackHandler: goBack, goForwardHandler: goForward });
    return () => {
      const current = get();
      if (current.goBackHandler === goBack && current.goForwardHandler === goForward) {
        set({ goBackHandler: null, goForwardHandler: null });
      }
    };
  },
}));

export function resetOpenBotChatHistoryForTests(): void {
  useOpenBotChatHistoryStore.setState({
    entries: [],
    index: -1,
    pendingTarget: null,
    activeEnvironmentId: null,
    goBackHandler: null,
    goForwardHandler: null,
  });
}
