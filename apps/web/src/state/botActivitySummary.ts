import { useAtomValue } from "@effect/atom-react";
import {
  resolveThreadWorkingStartedAt,
  type EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import { hasUnseenRunFailure } from "@t3tools/client-runtime/state/thread-settled";
import {
  hasUnseenCompletion,
  openBotDirectThreads,
  openBotReadState,
  resolveThreadListRowStatus,
} from "@t3tools/client-runtime/state/thread-status";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { isOpenBotWorkThreadId, type OpenBotBot } from "@t3tools/contracts/openbot";
import {
  openBotChannelIsUnread,
  type OpenBotChannelSummary,
} from "@t3tools/contracts/openbotChannels";
import { isListedThreadLineage } from "@t3tools/contracts/orchestrationV2";
import { expandChatTagReferences } from "@t3tools/shared/chat-tag-references";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import {
  botItemKey,
  channelItemKey,
  useBotsSidebarStore,
} from "../components/sidebar/botsSidebarStore";
import { openBotEnvironmentsAtom } from "./botProjects";
import { environmentThreadShells } from "./threads";

export type BotAttentionKind = "approval" | "input" | "failed";
export type SidebarBotAttentionStatus = BotAttentionKind | "unread";

export interface BotActivityStatus {
  readonly needsAttention: BotAttentionKind | null;
  readonly attentionThreadId: ThreadId | null;
  readonly working: boolean;
  readonly unread: boolean;
  readonly muted: boolean;
  readonly hidden: boolean;
}

export interface ChannelActivityStatus {
  readonly needsAttention: BotAttentionKind | null;
  readonly attentionBotName: string | null;
  readonly working: boolean;
  readonly unreadCount: number;
  readonly hasUnread: boolean;
}

export interface SidebarBotAttentionItem {
  readonly key: string;
  readonly kind: "bot" | "channel";
  readonly environmentId: EnvironmentId;
  readonly targetId: string;
  readonly label: string;
  readonly botName: string | null;
  readonly status: SidebarBotAttentionStatus;
  readonly preview?: string;
  readonly threadId?: ThreadId;
  readonly updatedAt: string;
}

export interface BotActivitySummary {
  readonly botsByKey: ReadonlyMap<string, BotActivityStatus>;
  readonly channelsByKey: ReadonlyMap<string, ChannelActivityStatus>;
  readonly botsAttentionCount: number;
  readonly botsUnreadCount: number;
  readonly botsWorkingCount: number;
  readonly attentionItems: ReadonlyArray<SidebarBotAttentionItem>;
  readonly codeAttentionCount: number;
  readonly codeUnreadCount: number;
}

const ATTENTION_PRIORITY: Record<BotAttentionKind, number> = {
  approval: 0,
  input: 1,
  failed: 2,
};

const ITEM_STATUS_PRIORITY: Record<SidebarBotAttentionStatus, number> = {
  approval: 0,
  input: 1,
  failed: 2,
  unread: 3,
};

export function resolveThreadAttentionKind(
  thread: EnvironmentThreadShell,
): BotAttentionKind | null {
  const status = resolveThreadListRowStatus(thread);
  if (status === "approval") return "approval";
  if (status === "input" || status === "action" || status === "request") return "input";
  if (status === "failed" || status === "limited") return "failed";
  if (status === "ready" && hasUnseenRunFailure(thread)) return "failed";
  return null;
}

function higherPriorityAttention(
  current: BotAttentionKind | null,
  candidate: BotAttentionKind | null,
): boolean {
  if (candidate === null) return false;
  if (current === null) return true;
  return ATTENTION_PRIORITY[candidate] < ATTENTION_PRIORITY[current];
}

interface BotBaseRecord {
  readonly key: string;
  readonly environmentId: EnvironmentId;
  readonly bot: OpenBotBot;
  readonly needsAttention: BotAttentionKind | null;
  readonly attentionThreadId: ThreadId | null;
  readonly unreadThreadId: ThreadId | null;
  readonly fallbackThreadId: ThreadId | null;
  readonly preview: string | undefined;
  readonly working: boolean;
  readonly serverUnread: boolean;
  readonly updatedAt: string;
}

interface ChannelBaseRecord {
  readonly key: string;
  readonly environmentId: EnvironmentId;
  readonly channel: OpenBotChannelSummary;
  readonly needsAttention: BotAttentionKind | null;
  readonly attentionBotName: string | null;
  readonly working: boolean;
  readonly unreadCount: number;
  readonly serverUnread: boolean;
  readonly preview: string | undefined;
  readonly updatedAt: string;
}

interface BotActivityBase {
  readonly bots: ReadonlyArray<BotBaseRecord>;
  readonly channels: ReadonlyArray<ChannelBaseRecord>;
  readonly codeAttentionCount: number;
  readonly codeUnreadCount: number;
}

const botActivityBaseAtom = Atom.make((get): BotActivityBase => {
  const environments = get(openBotEnvironmentsAtom);
  const threads = get(environmentThreadShells.quietThreadShellsAtom);
  const direct = openBotDirectThreads(threads);
  const threadsById = new Map(
    threads.map((thread) => [`${thread.environmentId}:${thread.id}`, thread]),
  );
  const botProjectKeys = new Set<string>();
  const bots: BotBaseRecord[] = [];
  const channels: ChannelBaseRecord[] = [];

  for (const environment of environments) {
    const { environmentId, unreadMarkers } = environment;
    const listedBots = AsyncResult.getOrElse(environment.bots, () => null)?.bots ?? [];
    const listedChannels = AsyncResult.getOrElse(environment.channels, () => null)?.channels ?? [];
    const botsById = new Map(listedBots.map((bot) => [bot.id, bot]));

    for (const bot of listedBots) {
      botProjectKeys.add(`${environmentId}:${bot.projectId}`);
      const dms = direct(environmentId, bot);
      const readState = openBotReadState(dms, bot.id, unreadMarkers);
      let needsAttention: BotAttentionKind | null = null;
      let attentionThread: EnvironmentThreadShell | null = null;
      let working = false;

      for (const dm of dms) {
        if (!working && resolveThreadWorkingStartedAt(dm) !== null) working = true;
        const kind = resolveThreadAttentionKind(dm);
        if (higherPriorityAttention(needsAttention, kind)) {
          needsAttention = kind;
          attentionThread = dm;
        }
      }

      const unreadThread =
        (readState.marked[0]
          ? dms.find((dm) => dm.id === readState.marked[0]?.threadId)
          : undefined) ??
        readState.unseen[0] ??
        null;
      const featuredThread = attentionThread ?? unreadThread ?? dms[0] ?? null;

      bots.push({
        key: botItemKey(environmentId, bot.id),
        environmentId,
        bot,
        needsAttention,
        attentionThreadId: attentionThread?.id ?? null,
        unreadThreadId: unreadThread?.id ?? null,
        fallbackThreadId: dms[0]?.id ?? null,
        preview: featuredThread?.title,
        working,
        serverUnread: readState.unread,
        updatedAt: featuredThread?.updatedAt ?? "",
      });
    }

    for (const channel of listedChannels) {
      let needsAttention: BotAttentionKind | null = null;
      let attentionBotName: string | null = null;
      let attentionUpdatedAt = "";

      if (!channel.archived) {
        for (const { agentId, threadId } of channel.threads ?? []) {
          const thread = threadsById.get(`${environmentId}:${threadId}`);
          if (!thread) continue;
          const kind = resolveThreadAttentionKind(thread);
          if (higherPriorityAttention(needsAttention, kind)) {
            needsAttention = kind;
            attentionBotName = botsById.get(agentId)?.name ?? null;
            attentionUpdatedAt = thread.updatedAt;
          }
        }
      }

      const lastText = channel.lastMessage
        ? expandChatTagReferences(channel.lastMessage.text).trim()
        : "";
      channels.push({
        key: channelItemKey(environmentId, channel.id),
        environmentId,
        channel,
        needsAttention,
        attentionBotName,
        working: !channel.archived && channel.activeTasks > 0,
        unreadCount: channel.archived ? 0 : channel.unreadCount,
        serverUnread: !channel.archived && openBotChannelIsUnread(channel),
        preview: lastText.length > 0 ? lastText : undefined,
        updatedAt:
          attentionUpdatedAt.length > 0
            ? attentionUpdatedAt
            : (channel.lastMessage?.at ?? channel.createdAt),
      });
    }
  }

  let codeAttentionCount = 0;
  let codeUnreadCount = 0;
  for (const thread of threads) {
    if (
      thread.archivedAt != null ||
      !isListedThreadLineage(thread.lineage) ||
      isOpenBotWorkThreadId(thread.id) ||
      botProjectKeys.has(`${thread.environmentId}:${thread.projectId}`)
    ) {
      continue;
    }
    const attention = resolveThreadAttentionKind(thread);
    if (attention !== null) {
      codeAttentionCount += 1;
      continue;
    }
    if (resolveThreadListRowStatus(thread) === "ready" && hasUnseenCompletion(thread)) {
      codeUnreadCount += 1;
    }
  }

  return { bots, channels, codeAttentionCount, codeUnreadCount };
}).pipe(Atom.withLabel("web-openbot-activity-summary"));

export function useBotActivitySummary(): BotActivitySummary {
  const base = useAtomValue(botActivityBaseAtom);
  const unreadKeys = useBotsSidebarStore((state) => state.unreadKeys);
  const mutedBotKeys = useBotsSidebarStore((state) => state.mutedBotKeys);
  const hiddenBotKeys = useBotsSidebarStore((state) => state.hiddenBotKeys);

  const unreadSet = new Set(unreadKeys);
  const mutedSet = new Set(mutedBotKeys);
  const hiddenSet = new Set(hiddenBotKeys);

  const botsByKey = new Map<string, BotActivityStatus>();
  const channelsByKey = new Map<string, ChannelActivityStatus>();
  const attentionItems: SidebarBotAttentionItem[] = [];

  let botsAttentionCount = 0;
  let botsUnreadCount = 0;
  let botsWorkingCount = 0;

  for (const record of base.bots) {
    const muted = record.bot.notificationLevel === "nothing" || mutedSet.has(record.key);
    const hidden =
      record.bot.hiddenAt === undefined ? hiddenSet.has(record.key) : record.bot.hiddenAt != null;
    const unread = record.serverUnread || unreadSet.has(record.key);

    botsByKey.set(record.key, {
      needsAttention: record.needsAttention,
      attentionThreadId: record.attentionThreadId,
      working: record.working,
      unread,
      muted,
      hidden,
    });

    if (!hidden && record.working) botsWorkingCount += 1;
    if (muted) continue;

    const needsMeOnly =
      record.bot.notificationLevel === "needs-me" ||
      (record.bot.notificationLevel == null && hidden);
    const activeAttention =
      record.needsAttention !== null &&
      (!needsMeOnly || record.needsAttention === "approval" || record.needsAttention === "input")
        ? record.needsAttention
        : null;

    if (activeAttention !== null) botsAttentionCount += 1;
    if (!needsMeOnly && unread) botsUnreadCount += 1;

    const itemStatus: SidebarBotAttentionStatus | null =
      activeAttention ?? (!needsMeOnly && unread ? "unread" : null);
    if (itemStatus !== null) {
      const threadId =
        record.attentionThreadId ?? record.unreadThreadId ?? record.fallbackThreadId ?? undefined;
      attentionItems.push({
        key: record.key,
        kind: "bot",
        environmentId: record.environmentId,
        targetId: record.bot.id,
        label: record.bot.name,
        botName: record.bot.name,
        status: itemStatus,
        ...(record.preview !== undefined ? { preview: record.preview } : {}),
        ...(threadId !== undefined ? { threadId } : {}),
        updatedAt: record.updatedAt,
      });
    }
  }

  for (const record of base.channels) {
    const hasUnread =
      !record.channel.archived && (record.serverUnread || unreadSet.has(record.key));
    channelsByKey.set(record.key, {
      needsAttention: record.needsAttention,
      attentionBotName: record.attentionBotName,
      working: record.working,
      unreadCount: record.unreadCount,
      hasUnread,
    });

    if (record.channel.archived) continue;
    if (record.working) botsWorkingCount += 1;
    if (record.needsAttention !== null) botsAttentionCount += 1;
    if (hasUnread) botsUnreadCount += 1;

    const itemStatus: SidebarBotAttentionStatus | null =
      record.needsAttention ?? (hasUnread ? "unread" : null);
    if (itemStatus !== null) {
      attentionItems.push({
        key: record.key,
        kind: "channel",
        environmentId: record.environmentId,
        targetId: record.channel.id,
        label: `#${record.channel.name}`,
        botName: record.attentionBotName ?? record.channel.lastMessage?.authorName ?? null,
        status: itemStatus,
        ...(record.preview !== undefined ? { preview: record.preview } : {}),
        updatedAt: record.updatedAt,
      });
    }
  }

  attentionItems.sort(
    (left, right) =>
      ITEM_STATUS_PRIORITY[left.status] - ITEM_STATUS_PRIORITY[right.status] ||
      right.updatedAt.localeCompare(left.updatedAt),
  );

  return {
    botsByKey,
    channelsByKey,
    botsAttentionCount,
    botsUnreadCount,
    botsWorkingCount,
    attentionItems,
    codeAttentionCount: base.codeAttentionCount,
    codeUnreadCount: base.codeUnreadCount,
  };
}

export function useChannelActivityStatus(itemKey: string): ChannelActivityStatus | null {
  const base = useAtomValue(
    botActivityBaseAtom,
    (summary) => summary.channels.find((entry) => entry.key === itemKey) ?? null,
  );
  const legacyUnread = useBotsSidebarStore((state) => state.unreadKeys.includes(itemKey));
  if (base === null) return null;
  return {
    needsAttention: base.needsAttention,
    attentionBotName: base.attentionBotName,
    working: base.working,
    unreadCount: base.unreadCount,
    hasUnread: !base.channel.archived && (base.serverUnread || legacyUnread),
  };
}
