import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  openBotDirectThreads,
  openBotReadState,
} from "@t3tools/client-runtime/state/thread-status";
import { AuthAccessWriteScope } from "@t3tools/contracts/auth";
import type { OpenBotBot, OpenBotUnreadChange } from "@t3tools/contracts/openbot";
import type { OpenBotAgentTask } from "@t3tools/contracts/openbotAgentTasks";
import {
  OPENBOT_FOLDER_LEVELS,
  openBotChannelIsUnread,
  openBotChannelReadAll,
  type OpenBotChannelSummary,
  type OpenBotSidebarAction,
  type OpenBotSidebarPin,
} from "@t3tools/contracts/openbotChannels";
import { expandChatTagReferences } from "@t3tools/shared/chat-tag-references";
import { channelMessageCopyText } from "@t3tools/shared/openbotChannelCitations";
import {
  compareHiddenBots,
  duplicateOpenBotFolder,
  openBotChatMove,
  openBotChatRanks,
  openBotFolderMove,
  openBotFolderRows,
  openBotFolderTargets,
  openBotPinOrder,
  sortChannels,
  type OpenBotFolder,
} from "@t3tools/shared/openbotChannelPresentation";
import { openBotMarketLink, type OpenBotMarketLink } from "@t3tools/shared/openbotLinks";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg } from "gt-i18n";
import { useState } from "react";
import { useNavigation, useRoute, type StackNavigationProp } from "nitro-ui-navigation";
import { Text, TextInput, View } from "nitro-ui-renderer";

import { rtlRowDirection, useLayoutDirection, useMessages } from "../../i18n/messages.ts";
import { openAppLink } from "../../navigation/rootNavigation.ts";
import type { OpenBotRoutes, SettingsRoutes } from "../../routes.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment, useEnvironmentScope } from "../../state/server.ts";
import { environmentThreadShells, threadEnvironment } from "../../state/threads.ts";
import { Button } from "../../ui/Button.tsx";
import { ContextMenu, type MenuEntry } from "../../ui/ContextMenu.tsx";
import { GroupedRow, GroupedSection } from "../../ui/Grouped.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { MenuOverlay } from "../../ui/MenuButton.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { SegmentedControl } from "../../ui/SegmentedControl.tsx";
import { useTheme } from "../../ui/theme.ts";
import { confirmAlert, prompt } from "../../ui/uikit.ts";
import { Note, SettingsPage } from "../settings/controls.tsx";
import { settingsTargetsAtom, type SettingsTarget } from "../settings/EnvironmentPicker.tsx";
import { BotMarketplace } from "./BotMarketplace.tsx";
import { BotMobileBridgeCard } from "./BotMobileBridgeCard.tsx";
import { BotSafeModeBanner } from "./BotSafeModeBanner.tsx";
import { ChannelAvatar, MemberAvatar } from "./OpenBotAvatars.tsx";
import { OPENBOT_HUB_SECTION_GROUPS, type OpenBotHubSection } from "./OpenBotSectionScreen.tsx";
import { reportOpenBotFailure } from "./openbotHelpers.ts";
import { OpenBotLockGate } from "./OpenBotAppLock.tsx";

const PINNED_COLUMNS = 4;

type InboxSortOrder = "manual" | "recent" | "unread-group" | "unread-first";
type KindFilter = "all" | "channel" | "agent";
type Navigation = StackNavigationProp<OpenBotRoutes>;

type Action = {
  readonly title: string;
  readonly icon?: string;
  readonly destructive?: boolean;
  readonly run: () => void;
};

type UnifiedChatItem =
  | {
      readonly kind: "agent";
      readonly id: string;
      readonly bot: OpenBotBot;
      readonly unread: boolean;
      readonly unreadCount: number;
      readonly active: boolean;
      readonly updatedAt: string;
      readonly siblings?: readonly string[];
    }
  | {
      readonly kind: "channel";
      readonly id: string;
      readonly channel: OpenBotChannelSummary;
      readonly unread: boolean;
      readonly unreadCount: number;
      readonly active: boolean;
      readonly updatedAt: string;
      readonly siblings?: readonly string[];
    };

type AttentionItem =
  | {
      readonly key: string;
      readonly kind: "channel";
      readonly channel: OpenBotChannelSummary;
      readonly updatedAt: string;
      readonly subtitle: string;
      readonly urgent: boolean;
    }
  | {
      readonly key: string;
      readonly kind: "agent";
      readonly bot: OpenBotBot;
      readonly task: OpenBotAgentTask | null;
      readonly updatedAt: string;
      readonly subtitle: string;
      readonly urgent: boolean;
      readonly unread: boolean;
    };

function compareUnifiedItems(
  sortOrder: InboxSortOrder,
  rank: (id: string) => number,
  left: UnifiedChatItem,
  right: UnifiedChatItem,
): number {
  if (sortOrder === "manual") {
    const rankDiff = rank(left.id) - rank(right.id);
    if (rankDiff !== 0) return rankDiff;
    return right.updatedAt.localeCompare(left.updatedAt);
  }
  if (sortOrder === "unread-first" || sortOrder === "unread-group") {
    if (left.unread !== right.unread) return left.unread ? -1 : 1;
  }
  const timeDiff = right.updatedAt.localeCompare(left.updatedAt);
  if (timeDiff !== 0) return timeDiff;
  return rank(left.id) - rank(right.id);
}

function toMenuEntries(actions: readonly Action[]): readonly MenuEntry[] {
  return actions.map((action, index) => ({
    id: String(index),
    title: action.title,
    ...(action.icon ? { systemImage: action.icon } : undefined),
    destructive: Boolean(action.destructive),
  }));
}

export function OpenBotScreen() {
  return (
    <OpenBotLockGate scope="hub">
      <OpenBotScreenContent />
    </OpenBotLockGate>
  );
}

function OpenBotScreenContent() {
  const m = useMessages();
  const theme = useTheme();
  const direction = useLayoutDirection();
  const rowDirection = rtlRowDirection(direction);
  const targets = useAtomValue(settingsTargetsAtom);
  const params = useRoute().params as SettingsRoutes["OpenBot"];
  const preview = openBotMarketLink(params?.openbot);

  const [query, setQuery] = useState("");
  const [sortOrder, setSortOrder] = useState<InboxSortOrder>("manual");

  const handleMarkAllRead = async () => {
    const shells = appAtomRegistry.get(environmentThreadShells.quietThreadShellsAtom);
    const directThreads = openBotDirectThreads(shells);
    for (const target of targets) {
      const { environmentId } = target;
      const canMarkChannel = appAtomRegistry.get(
        serverEnvironment.markOpenBotChannelRead.permissionAtom(environmentId),
      );
      const canMarkBot = appAtomRegistry.get(
        serverEnvironment.changeOpenBotUnread.permissionAtom(environmentId),
      );
      if (canMarkChannel) {
        const channelsResult = appAtomRegistry.get(
          serverEnvironment.openbotChannelsLive({ environmentId, input: {} }),
        );
        const channels = AsyncResult.getOrElse(channelsResult, () => null)?.channels ?? [];
        for (const channel of channels) {
          if (!channel.archived && openBotChannelIsUnread(channel)) {
            await runAtomCommand(appAtomRegistry, serverEnvironment.markOpenBotChannelRead, {
              environmentId,
              input: openBotChannelReadAll(channel),
            });
          }
        }
      }
      if (canMarkBot) {
        const botsResult = appAtomRegistry.get(
          serverEnvironment.openbotBotsLive({ environmentId, input: {} }),
        );
        const markersResult = appAtomRegistry.get(
          serverEnvironment.openbotUnread({ environmentId, input: {} }),
        );
        const bots = AsyncResult.getOrElse(botsResult, () => null)?.bots ?? [];
        const markers = AsyncResult.getOrElse(markersResult, () => []);
        for (const bot of bots) {
          if (bot.hiddenAt != null) continue;
          const dms = directThreads(environmentId, bot);
          const read = openBotReadState(dms, bot.id, markers);
          for (const marker of read.marked) {
            await runAtomCommand(appAtomRegistry, serverEnvironment.changeOpenBotUnread, {
              environmentId,
              input: {
                _tag: "read",
                botId: bot.id,
                threadId: marker.threadId,
                token: marker.token,
                lastReadMessageId: marker.messageId,
              },
            });
          }
          for (const dm of read.unseen) {
            await runAtomCommand(appAtomRegistry, threadEnvironment.visit, {
              environmentId,
              input: { threadId: dm.id, visitedAt: dm.updatedAt },
            });
          }
        }
      }
    }
  };

  return (
    <SettingsPage>
      {targets.length === 0 ? (
        <Note>{m(msg("Connect an environment to manage its bots and channels."))}</Note>
      ) : (
        <View layout={{ gap: 16 }}>
          <View layout={{ gap: 8 }}>
            <View
              layout={{
                flexDirection: rowDirection,
                alignItems: "center",
                gap: 8,
                paddingLeft: 12,
                paddingRight: 12,
                paddingTop: 6,
                paddingBottom: 6,
              }}
              style={{ background: theme.groupedCard, cornerRadius: 12 }}
            >
              <Icon name="magnifyingglass" size={16} color={theme.secondary} />
              <View layout={{ flex: 1 }}>
                <TextInput
                  defaultValue={query}
                  onTextChanged={(event) => setQuery(event.text)}
                  placeholder={m(msg("Search bots & channels"))}
                  layout={{ minHeight: 30 }}
                />
              </View>
              <Button
                compact
                tone="secondary"
                label={m(msg("Mark all read"))}
                onPress={() => void handleMarkAllRead()}
              />
            </View>
            <SegmentedControl<InboxSortOrder>
              selected={sortOrder}
              onSelect={setSortOrder}
              options={[
                { value: "manual", label: m(msg("Manual")) },
                { value: "recent", label: m(msg("Recent")) },
                { value: "unread-group", label: m(msg("Unread group")) },
                { value: "unread-first", label: m(msg("Unread first")) },
              ]}
            />
          </View>
          {targets.map((target) => (
            <EnvironmentOpenBotSection
              key={target.environmentId}
              target={target}
              preview={preview}
              showHeader={targets.length > 1}
              query={query.trim()}
              sortOrder={sortOrder}
            />
          ))}
        </View>
      )}
    </SettingsPage>
  );
}

function EnvironmentOpenBotSection({
  target,
  showHeader,
  preview,
  query,
  sortOrder,
}: {
  readonly target: SettingsTarget;
  readonly showHeader: boolean;
  readonly preview: OpenBotMarketLink | null;
  readonly query: string;
  readonly sortOrder: InboxSortOrder;
}) {
  const m = useMessages();
  const theme = useTheme();
  const navigation = useNavigation<Navigation>();
  const environmentId = target.environmentId;
  const canAdmin = useEnvironmentScope(environmentId, AuthAccessWriteScope);

  const channelsResult = useAtomValue(
    serverEnvironment.openbotChannelsLive({ environmentId, input: {} }),
  );
  const botsResult = useAtomValue(serverEnvironment.openbotBotsLive({ environmentId, input: {} }));
  const tasksResult = useAtomValue(
    serverEnvironment.openbotAgentTasks({ environmentId, input: {} }),
  );
  const canOperateBots = useAtomValue(
    serverEnvironment.createOpenBotBot.permissionAtom(environmentId),
  );
  const canOperateChannels = useAtomValue(
    serverEnvironment.saveOpenBotChannel.permissionAtom(environmentId),
  );
  const canPin = useAtomValue(
    serverEnvironment.changeOpenBotSidebarPin.permissionAtom(environmentId),
  );
  const canEdit = useAtomValue(
    serverEnvironment.changeOpenBotSidebar.permissionAtom(environmentId),
  );
  const canMute = useAtomValue(serverEnvironment.setOpenBotBotMuted.permissionAtom(environmentId));
  const canHide = useAtomValue(serverEnvironment.setOpenBotBotHidden.permissionAtom(environmentId));
  const canMarkChannel = useAtomValue(
    serverEnvironment.markOpenBotChannelRead.permissionAtom(environmentId),
  );
  const canMark = useAtomValue(serverEnvironment.changeOpenBotUnread.permissionAtom(environmentId));

  const pins = AsyncResult.getOrElse(
    useAtomValue(serverEnvironment.openbotSidebarPins({ environmentId, input: {} })),
    () => null,
  );
  const layout = AsyncResult.getOrElse(
    useAtomValue(serverEnvironment.openbotSidebarLayout({ environmentId, input: {} })),
    () => null,
  );
  const markers = AsyncResult.getOrElse(
    useAtomValue(serverEnvironment.openbotUnread({ environmentId, input: {} })),
    () => [],
  );
  const mobileBridgeRequests =
    AsyncResult.getOrElse(
      useAtomValue(serverEnvironment.openbotMobileBridge({ environmentId, input: {} })),
      () => null,
    )?.pendingRequests ?? [];
  const followUpsSnapshot = AsyncResult.getOrElse(
    useAtomValue(serverEnvironment.openbotFollowUps({ environmentId, input: {} })),
    () => null,
  );
  const openFollowUps = (followUpsSnapshot?.items ?? []).filter(
    (item) => item.state === "open" && item.snoozedUntil === null,
  );
  const activeAssistanceOffers = (followUpsSnapshot?.assistance.offers ?? []).filter(
    (offer) => offer.laterUntil === null,
  );
  const proactiveAttentionCount = openFollowUps.length + activeAssistanceOffers.length;
  const directThreads = openBotDirectThreads(
    useAtomValue(environmentThreadShells.quietThreadShellsAtom),
  );

  const [collapsed, setCollapsed] = useState<readonly string[]>([]);
  const [kindFilter, setKindFilter] = useState<KindFilter>("all");
  const [attentionOpen, setAttentionOpen] = useState(true);
  const [showArchived, setShowArchived] = useState(false);
  const [showHidden, setShowHidden] = useState(false);
  const [showRemoved, setShowRemoved] = useState(false);

  const openSection = (section: OpenBotHubSection, focusTaskId?: string) => {
    navigation.push("OpenBotSection", {
      environmentId,
      section,
      ...(focusTaskId ? { focusTaskId } : undefined),
    });
  };

  const menu = (title: string, actions: readonly Action[]) =>
    actions.length ? (
      <View layout={{ width: 44, height: 44, alignItems: "center", justifyContent: "center" }}>
        <Text fontSize={19} color={theme.secondary}>
          •••
        </Text>
        <MenuOverlay
          accessibilityTitle={title}
          items={actions.map(({ title: actionTitle, destructive }, i) => ({
            id: String(i),
            title: actionTitle,
            on: false,
            group: "actions",
            destructive: !!destructive,
          }))}
          onSelect={(id) => actions[Number(id)]?.run()}
        />
      </View>
    ) : null;

  const mutate = async (input: OpenBotSidebarAction) => {
    const result = await runAtomCommand(appAtomRegistry, serverEnvironment.changeOpenBotSidebar, {
      environmentId,
      input,
    });
    if (result._tag === "Success") return result.value;
    reportOpenBotFailure(m(msg("Folders")), result, m);
    return null;
  };

  const channelList = AsyncResult.getOrElse(channelsResult, () => null);
  const botList = AsyncResult.getOrElse(botsResult, () => null);
  const tasksSnapshot = AsyncResult.getOrElse(tasksResult, () => null);
  const agentTasks = tasksSnapshot?.tasks ?? [];

  const { live: activeChannels, archived: archivedChannels } = sortChannels(
    channelList?.channels ?? [],
  );
  const bots = botList?.bots ?? [];
  const hiddenBots = bots.filter((bot) => bot.hiddenAt != null).sort(compareHiddenBots);
  const visibleBots = bots.filter((bot) => bot.hiddenAt == null);
  const removedBots = botList?.removed ?? [];

  const botsById = new Map(visibleBots.map((bot) => [bot.id, bot]));
  const channelsById = new Map(activeChannels.map((channel) => [channel.id, channel]));

  const reads = new Map(
    visibleBots.map((bot) => {
      const dms = directThreads(environmentId, bot);
      return [bot.id, { ...openBotReadState(dms, bot.id, markers), latest: dms[0] }];
    }),
  );

  const pendingTasksByBot = new Map<string, OpenBotAgentTask[]>();
  for (const task of agentTasks) {
    const needsAttention =
      task.state === "running" ||
      task.state === "queued" ||
      (task.state !== "closed" && task.outcome === "failed");
    if (!needsAttention) continue;
    const existing = pendingTasksByBot.get(task.agentId);
    if (existing) existing.push(task);
    else pendingTasksByBot.set(task.agentId, [task]);
  }

  const normalizedQuery = query.toLocaleLowerCase();
  const isSearching = normalizedQuery.length > 0;

  const matchesBot = (bot: OpenBotBot) => {
    if (kindFilter === "channel") return false;
    if (!isSearching) return true;
    const latestTitle = reads.get(bot.id)?.latest?.title ?? "";
    return (
      bot.name.toLocaleLowerCase().includes(normalizedQuery) ||
      bot.title.toLocaleLowerCase().includes(normalizedQuery) ||
      latestTitle.toLocaleLowerCase().includes(normalizedQuery)
    );
  };

  const matchesChannel = (channel: OpenBotChannelSummary) => {
    if (kindFilter === "agent") return false;
    if (!isSearching) return true;
    const previewText = channel.lastMessage?.text
      ? channelMessageCopyText(channel.lastMessage.text)
      : "";
    return (
      channel.name.toLocaleLowerCase().includes(normalizedQuery) ||
      channel.title.toLocaleLowerCase().includes(normalizedQuery) ||
      previewText.toLocaleLowerCase().includes(normalizedQuery)
    );
  };

  const handleRestoreChannel = async (channel: OpenBotChannelSummary) => {
    const outcome = await runAtomCommand(appAtomRegistry, serverEnvironment.restoreOpenBotChannel, {
      environmentId,
      input: { channelId: channel.id },
    });
    reportOpenBotFailure(m(msg("Could not restore channel")), outcome, m);
  };

  const handleDeleteChannel = async (channel: OpenBotChannelSummary) => {
    const confirmed = await confirmAlert({
      title: `#${channel.name}`,
      message: m(msg("This permanently removes the channel and its history.")),
      confirmTitle: m(msg("Delete")),
      destructive: true,
    });
    if (!confirmed) return;
    const outcome = await runAtomCommand(appAtomRegistry, serverEnvironment.deleteOpenBotChannel, {
      environmentId,
      input: { channelId: channel.id },
    });
    reportOpenBotFailure(m(msg("Could not delete channel")), outcome, m);
  };

  const handleRestoreBot = async (botId: string) => {
    const outcome = await runAtomCommand(appAtomRegistry, serverEnvironment.restoreOpenBotBot, {
      environmentId,
      input: { botId },
    });
    reportOpenBotFailure(m(msg("Could not restore bot")), outcome, m);
  };

  const mark = async (input: OpenBotUnreadChange) => {
    const result = await runAtomCommand(appAtomRegistry, serverEnvironment.changeOpenBotUnread, {
      environmentId,
      input,
    });
    reportOpenBotFailure(m(msg("Could not update the message.")), result, m);
  };

  const openBot = (bot: OpenBotBot) => {
    const latestDm = reads.get(bot.id)?.latest;
    if (latestDm) {
      openAppLink({ kind: "thread", environmentId, threadId: latestDm.id });
      return;
    }
    navigation.push("OpenBotBot", { environmentId, botId: bot.id });
  };

  const groups = openBotFolderRows(layout, pins, visibleBots, activeChannels);
  const globalPins = openBotPinOrder(pins?.items ?? []);
  const folderPins = openBotPinOrder(pins?.folderItems ?? []);
  const rank = openBotChatRanks(layout);

  const botToUnified = (bot: OpenBotBot, siblings?: readonly string[]): UnifiedChatItem => {
    const read = reads.get(bot.id);
    const botTasks = pendingTasksByBot.get(bot.id) ?? [];
    const latestDmAt = read?.latest?.updatedAt ?? "";
    const latestTaskAt = botTasks[0]?.updatedAt ?? "";
    const updatedAt = latestTaskAt.localeCompare(latestDmAt) > 0 ? latestTaskAt : latestDmAt;
    const unreadCount = (read?.marked.length ?? 0) + (read?.unseen.length ?? 0);
    const active =
      read?.latest?.latestRun?.status === "running" ||
      botTasks.some((task) => task.state === "running" || task.state === "queued");
    return {
      kind: "agent",
      id: bot.id,
      bot,
      unread: read?.unread === true,
      unreadCount,
      active,
      updatedAt,
      siblings,
    };
  };

  const channelToUnified = (
    channel: OpenBotChannelSummary,
    siblings?: readonly string[],
  ): UnifiedChatItem => ({
    kind: "channel",
    id: channel.id,
    channel,
    unread: openBotChannelIsUnread(channel),
    unreadCount: channel.unreadCount,
    active: channel.activeTasks > 0,
    updatedAt: channel.lastMessage?.at ?? channel.createdAt,
    siblings,
  });

  // 1. Unified globally pinned items in exact pins.items order
  const pinnedEntries: UnifiedChatItem[] = [];
  for (const item of pins?.items ?? []) {
    if (item.kind === "agent") {
      const bot = botsById.get(item.id);
      if (bot && matchesBot(bot)) pinnedEntries.push(botToUnified(bot));
    } else {
      const channel = channelsById.get(item.id);
      if (channel && matchesChannel(channel)) pinnedEntries.push(channelToUnified(channel));
    }
  }
  const pinnedRows: Array<UnifiedChatItem[]> = [];
  for (let index = 0; index < pinnedEntries.length; index += PINNED_COLUMNS) {
    pinnedRows.push(pinnedEntries.slice(index, index + PINNED_COLUMNS));
  }

  // 2. Collapsible "Needs you" attention queue
  const attentionItems: AttentionItem[] = [];
  for (const channel of activeChannels) {
    if (!matchesChannel(channel)) continue;
    const isUnread = openBotChannelIsUnread(channel);
    if (channel.activeTasks <= 0 && !isUnread) continue;
    const subtitle =
      channel.activeTasks > 0
        ? m(msg`Working · ${{ count: channel.activeTasks }} active`)
        : channel.lastMessage?.text
          ? channelMessageCopyText(channel.lastMessage.text)
          : m(msg("Unread messages"));
    attentionItems.push({
      key: `channel:${channel.id}`,
      kind: "channel",
      channel,
      updatedAt: channel.lastMessage?.at ?? channel.createdAt,
      subtitle,
      urgent: channel.activeTasks > 0,
    });
  }
  for (const bot of visibleBots) {
    if (!matchesBot(bot)) continue;
    const read = reads.get(bot.id);
    const botTasks = pendingTasksByBot.get(bot.id) ?? [];
    const failedTask = botTasks.find((task) => task.outcome === "failed") ?? null;
    const activeTask = failedTask ?? botTasks[0] ?? null;
    if (!read?.unread && !activeTask) continue;
    const subtitle = failedTask
      ? m(msg`Task failed · ${{ title: failedTask.title }}`)
      : activeTask
        ? m(msg`Working · ${{ title: activeTask.title }}`)
        : read?.latest?.title
          ? expandChatTagReferences(read.latest.title)
          : m(msg("Unread direct message"));
    const latestDmAt = read?.latest?.updatedAt ?? "";
    const taskAt = activeTask?.updatedAt ?? "";
    attentionItems.push({
      key: `agent:${bot.id}`,
      kind: "agent",
      bot,
      task: activeTask,
      updatedAt: taskAt.localeCompare(latestDmAt) > 0 ? taskAt : latestDmAt,
      subtitle,
      urgent: failedTask !== null || activeTask !== null,
      unread: read?.unread === true,
    });
  }
  attentionItems.sort((left, right) => {
    if (left.urgent !== right.urgent) return left.urgent ? -1 : 1;
    return right.updatedAt.localeCompare(left.updatedAt);
  });

  // 3. Unassigned unified inbox items
  const unassignedManualItems: UnifiedChatItem[] = [
    ...groups.bots
      .filter((bot) => !globalPins.has("agent", bot.id) && matchesBot(bot))
      .map((bot) => botToUnified(bot)),
    ...groups.channels
      .filter((channel) => !globalPins.has("channel", channel.id) && matchesChannel(channel))
      .map((channel) => channelToUnified(channel)),
  ].sort((left, right) => compareUnifiedItems("manual", rank, left, right));

  const mainBotIds = groups.bots
    .filter((bot) => !globalPins.has("agent", bot.id))
    .map((bot) => bot.id);
  const mainChannelIds = groups.channels
    .filter((channel) => !globalPins.has("channel", channel.id))
    .map((channel) => channel.id);

  const unassignedItems: UnifiedChatItem[] = unassignedManualItems
    .map((item) => ({
      ...item,
      siblings: item.kind === "agent" ? mainBotIds : mainChannelIds,
    }))
    .sort((left, right) => compareUnifiedItems(sortOrder, rank, left, right));

  const unreadGroupItems =
    sortOrder === "unread-group" ? unassignedItems.filter((item) => item.unread) : [];
  const mainListItems =
    sortOrder === "unread-group" ? unassignedItems.filter((item) => !item.unread) : unassignedItems;

  // 4. Folder sections (filtered & sorted)
  const visibleFolderGroups = groups.groups
    .map(({ folder, rows }) => {
      const folderMatches =
        isSearching &&
        (folder.name.toLocaleLowerCase().includes(normalizedQuery) ||
          folder.path.toLocaleLowerCase().includes(normalizedQuery));
      const matchedRows = rows.filter((row) => {
        if (folderMatches) return true;
        return row.kind === "agent" ? matchesBot(row.bot) : matchesChannel(row.channel);
      });
      const unifiedRows = matchedRows.map((row) =>
        row.kind === "agent"
          ? botToUnified(row.bot, row.siblings)
          : channelToUnified(row.channel, row.siblings),
      );
      const pinnedInFolder = unifiedRows.filter((item) => folderPins.has(item.kind, item.id));
      const restInFolder = unifiedRows
        .filter((item) => !folderPins.has(item.kind, item.id))
        .sort((left, right) => compareUnifiedItems(sortOrder, rank, left, right));
      const sortedRows = [...pinnedInFolder, ...restInFolder];
      const unreadBadgeCount = unifiedRows.reduce((sum, item) => {
        if (!item.unread) return sum;
        return sum + Math.max(1, item.unreadCount);
      }, 0);
      return {
        folder,
        rows: sortedRows,
        unreadBadgeCount,
        folderMatches,
      };
    })
    .filter(({ folder, rows, folderMatches }) => {
      if (isSearching) return folderMatches || rows.length > 0;
      return !folder.ancestors.some((ancestorId) => collapsed.includes(ancestorId));
    });

  const buildChatActions = (
    kind: OpenBotSidebarPin["kind"],
    id: string,
    siblings?: readonly string[],
  ): Action[] => {
    const sectionId = layout?.agentAssignments[id];
    const actions: Action[] = [];
    if (kind === "agent") {
      actions.push({
        title: m(msg("Bot settings")),
        icon: "gearshape",
        run: () => navigation.push("OpenBotBot", { environmentId, botId: id }),
      });
    } else {
      actions.push({
        title: m(msg("Channel settings")),
        icon: "gearshape",
        run: () => navigation.push("OpenBotChannelSettings", { environmentId, channelId: id }),
      });
    }
    const read = kind === "agent" ? reads.get(id) : undefined;
    if (canMark && read?.latest) {
      const threadId = read.latest.id;
      if (read.unread)
        actions.push({
          title: m(msg("Mark read")),
          icon: "checkmark.circle",
          run: () => {
            void (async () => {
              for (const marker of read.marked)
                await mark({
                  _tag: "read",
                  botId: id,
                  threadId: marker.threadId,
                  token: marker.token,
                  lastReadMessageId: marker.messageId,
                });
              for (const dm of read.unseen)
                await runAtomCommand(appAtomRegistry, threadEnvironment.visit, {
                  environmentId,
                  input: { threadId: dm.id, visitedAt: dm.updatedAt },
                });
            })();
          },
        });
      else
        actions.push({
          title: m(msg("Mark unread")),
          icon: "circle.fill",
          run: () => void mark({ _tag: "unread", botId: id, threadId }),
        });
    }
    const channel = kind === "channel" ? channelsById.get(id) : undefined;
    if (canMarkChannel && channel) {
      const unread = openBotChannelIsUnread(channel);
      actions.push({
        title: unread ? m(msg("Mark read")) : m(msg("Mark unread")),
        icon: unread ? "checkmark.circle" : "circle.fill",
        run: () => {
          const input = unread
            ? openBotChannelReadAll(channel)
            : { channelId: id, markUnread: true as const };
          void runAtomCommand(appAtomRegistry, serverEnvironment.markOpenBotChannelRead, {
            environmentId,
            input,
          }).then((result) => {
            reportOpenBotFailure(m(msg("Could not update the message.")), result, m);
          });
        },
      });
    }
    const addPin = (folder: boolean) => {
      const pinned = (folder ? folderPins : globalPins).has(kind, id);
      actions.push({
        title: folder
          ? pinned
            ? m(msg("Unpin from folder"))
            : m(msg("Pin in folder"))
          : pinned
            ? m(msg("Unpin"))
            : m(msg("Pin")),
        icon: pinned ? "pin.slash" : "pin",
        run: () => {
          void runAtomCommand(appAtomRegistry, serverEnvironment.changeOpenBotSidebarPin, {
            environmentId,
            input: { change: { _tag: "set", folder, item: { kind, id }, pinned: !pinned } },
          }).then((result) => {
            reportOpenBotFailure(m(msg("Pin")), result, m);
          });
        },
      });
    };
    if (pins && canPin) {
      addPin(false);
      if (sectionId && !globalPins.has(kind, id)) addPin(true);
    }
    if (kind === "agent") {
      const bot = botsById.get(id);
      if (bot && canMute) {
        const isMuted = bot.notificationLevel === "nothing";
        actions.push({
          title: isMuted ? m(msg("Unmute bot")) : m(msg("Mute bot")),
          icon: isMuted ? "bell.badge" : "bell.slash",
          run: () => {
            void runAtomCommand(appAtomRegistry, serverEnvironment.setOpenBotBotMuted, {
              environmentId,
              input: { botId: bot.id, muted: !isMuted },
            }).then((result) => {
              reportOpenBotFailure(m(msg("Could not update bot")), result, m);
            });
          },
        });
      }
      if (bot && canHide) {
        actions.push({
          title: m(msg("Hide bot")),
          icon: "eye.slash",
          run: () => {
            void runAtomCommand(appAtomRegistry, serverEnvironment.setOpenBotBotHidden, {
              environmentId,
              input: { botId: bot.id, hidden: true },
            }).then((result) => {
              reportOpenBotFailure(m(msg("Could not hide bot")), result, m);
            });
          },
        });
      }
    }
    if (layout && canEdit) {
      if (siblings && !globalPins.has(kind, id) && sortOrder === "manual")
        for (const dir of ["up", "down"] as const) {
          const input = openBotChatMove(siblings, id, sectionId ?? null, dir);
          if (input)
            actions.push({
              title: dir === "up" ? m(msg("Move up")) : m(msg("Move down")),
              icon: dir === "up" ? "arrow.up" : "arrow.down",
              run: () => void mutate(input),
            });
        }
      if (sectionId)
        actions.push({
          title: m(msg("Remove from folder")),
          icon: "folder",
          run: () => void mutate({ type: "assign", agentId: id, sectionId: null }),
        });
      for (const folderTarget of groups.folders) {
        if (folderTarget.id !== sectionId)
          actions.push({
            title: m(msg("Move to")) + " · " + folderTarget.path,
            icon: "folder",
            run: () => void mutate({ type: "assign", agentId: id, sectionId: folderTarget.id }),
          });
      }
    }
    return actions;
  };

  const editName = async (folder?: OpenBotFolder, parentId?: string) => {
    const options = {
      title: folder ? m(msg("Rename folder")) : m(msg("New folder")),
      initialValue: folder?.name ?? "",
      confirmText: m(msg("Save")),
    };
    const save = (value: string) => {
      const name = value.trim();
      if (!name) return;
      void mutate(
        folder
          ? { type: "rename", sectionId: folder.id, name }
          : { type: "create", name, ...(parentId ? { parentId } : {}) },
      );
    };
    const value = await prompt(options);
    if (value != null) save(value);
  };

  const removeFolder = async (folder: OpenBotFolder) => {
    if (
      await confirmAlert({
        title: m(msg("Delete folder")),
        message: folder.path,
        confirmTitle: m(msg("Delete")),
        destructive: true,
      })
    ) {
      void mutate({ type: "delete", sectionId: folder.id });
    }
  };

  const buildFolderActions = (folder: OpenBotFolder): Action[] => {
    if (!layout || !canEdit) return [];
    const actions: Action[] = [
      { title: m(msg("Rename folder")), icon: "pencil", run: () => void editName(folder) },
    ];
    if (folder.ancestors.length + 1 < OPENBOT_FOLDER_LEVELS)
      actions.push({
        title: m(msg("New folder")),
        icon: "folder.badge.plus",
        run: () => void editName(undefined, folder.id),
      });
    for (const direction of ["up", "down"] as const) {
      const input = openBotFolderMove(groups.folders, folder, direction);
      if (input)
        actions.push({
          title: direction === "up" ? m(msg("Move up")) : m(msg("Move down")),
          icon: direction === "up" ? "arrow.up" : "arrow.down",
          run: () => void mutate(input),
        });
    }
    const nest = (parentId: string | null) =>
      void mutate({ type: "nest", sectionId: folder.id, parentId, beforeSectionId: null });
    if (folder.parentId)
      actions.push({
        title: m(msg("Remove from folder")),
        icon: "folder",
        run: () => nest(null),
      });
    for (const folderTarget of openBotFolderTargets(groups.folders, folder)) {
      actions.push({
        title: m(msg("Move to")) + " · " + folderTarget.path,
        icon: "folder",
        run: () => nest(folderTarget.id),
      });
    }
    if (canOperateBots)
      actions.push({
        title: m(msg("Duplicate folder")),
        icon: "square.on.square",
        run: () =>
          void duplicateOpenBotFolder(
            folder,
            layout,
            bots,
            mutate,
            async (source, name, sectionId) => {
              const result = await runAtomCommand(
                appAtomRegistry,
                serverEnvironment.createOpenBotBot,
                { environmentId, input: { name, sectionId, copyFromBotId: source.id } },
              );
              if (result._tag === "Success") return result.value;
              reportOpenBotFailure(m(msg("Could not create bot")), result, m);
              return null;
            },
          ),
      });
    actions.push({
      title: m(msg("Delete folder")),
      icon: "trash",
      destructive: true,
      run: () => void removeFolder(folder),
    });
    return actions;
  };

  const renderUnifiedRow = (item: UnifiedChatItem) => {
    if (item.kind === "channel") {
      const { channel, siblings } = item;
      const actions = buildChatActions("channel", channel.id, siblings);
      return (
        <ContextMenu
          key={`channel:${channel.id}`}
          title={`#${channel.name}`}
          items={toMenuEntries(actions)}
          onSelect={(index) => actions[Number(index)]?.run()}
        >
          <View layout={{ flexDirection: "row", alignItems: "center", paddingRight: 14 }}>
            <Pressable
              layout={{ flex: 1 }}
              onPress={() =>
                navigation.push("OpenBotChannel", { environmentId, channelId: channel.id })
              }
            >
              <View
                layout={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 12,
                  paddingLeft: 18,
                  paddingRight: 18,
                  paddingTop: 12,
                  paddingBottom: 12,
                }}
              >
                <ChannelAvatar environmentId={environmentId} channel={channel} bots={bots} />
                <View layout={{ flex: 1, gap: 2 }}>
                  <View layout={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                    <Text
                      fontSize={16}
                      fontWeight="medium"
                      color={theme.foreground}
                      numberOfLines={1}
                      layout={{ flexShrink: 1 }}
                    >
                      {`#${channel.name}`}
                    </Text>
                    <View
                      layout={{
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 3,
                        paddingLeft: 6,
                        paddingRight: 6,
                        paddingTop: 1,
                        paddingBottom: 1,
                      }}
                      style={{ background: theme.subtle, cornerRadius: 8 }}
                    >
                      <Icon name="person.2" size={10} color={theme.secondary} />
                      <Text fontSize={11} fontWeight="medium" color={theme.secondary}>
                        {String(channel.members.length)}
                      </Text>
                    </View>
                    {channel.activeTasks > 0 ? (
                      <Text fontSize={12} fontWeight="medium" color={theme.primary}>
                        {m(msg("Working"))}
                      </Text>
                    ) : null}
                  </View>
                  <Text fontSize={13} color={theme.secondary} numberOfLines={1}>
                    {channel.lastMessage?.text
                      ? expandChatTagReferences(channel.lastMessage.text)
                      : channel.title || m(msg("No messages yet"))}
                  </Text>
                </View>
                {channel.unreadCount > 0 ? (
                  <View
                    layout={{
                      minWidth: 24,
                      paddingLeft: 8,
                      paddingRight: 8,
                      paddingTop: 2,
                      paddingBottom: 2,
                      alignItems: "center",
                      justifyContent: "center",
                    }}
                    style={{ background: theme.primary, cornerRadius: 12 }}
                  >
                    <Text fontSize={12} fontWeight="semibold" color={theme.primaryForeground}>
                      {channel.unreadCount > 99 ? "99+" : String(channel.unreadCount)}
                    </Text>
                  </View>
                ) : channel.manualUnreadToken !== undefined ? (
                  <View
                    layout={{ width: 8, height: 8 }}
                    style={{ background: theme.primary, cornerRadius: 4 }}
                  />
                ) : null}
              </View>
            </Pressable>
            {menu(channel.name, actions)}
          </View>
        </ContextMenu>
      );
    }

    const { bot, siblings, unread, active } = item;
    const read = reads.get(bot.id);
    const isMuted = bot.notificationLevel === "nothing";
    const actions = buildChatActions("agent", bot.id, siblings);
    return (
      <ContextMenu
        key={`agent:${bot.id}`}
        title={bot.name}
        items={toMenuEntries(actions)}
        onSelect={(index) => actions[Number(index)]?.run()}
      >
        <View layout={{ flexDirection: "row", alignItems: "center", paddingRight: 14 }}>
          <Pressable layout={{ flex: 1 }} onPress={() => openBot(bot)}>
            <View
              layout={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 12,
                paddingLeft: 18,
                paddingRight: 18,
                paddingTop: 12,
                paddingBottom: 12,
              }}
            >
              <MemberAvatar
                environmentId={environmentId}
                bots={bots}
                id={bot.id}
                name={bot.name}
                size={36}
              />
              <View layout={{ flex: 1, gap: 2 }}>
                <View layout={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                  <Text
                    fontSize={16}
                    fontWeight="medium"
                    color={theme.foreground}
                    numberOfLines={1}
                    layout={{ flexShrink: 1 }}
                  >
                    {bot.title.length > 0 ? `${bot.name} · ${bot.title}` : bot.name}
                  </Text>
                  {active ? (
                    <Text fontSize={12} fontWeight="medium" color={theme.primary}>
                      {m(msg("Working"))}
                    </Text>
                  ) : null}
                  {isMuted ? <Icon name="bell.slash" size={12} color={theme.secondary} /> : null}
                </View>
                <Text fontSize={13} color={theme.secondary} numberOfLines={1}>
                  {read?.latest?.title
                    ? expandChatTagReferences(read.latest.title)
                    : `${bot.modelSelection?.model ?? m(msg("Default model"))} · ${bot.runtimeMode}`}
                </Text>
              </View>
              {unread ? (
                <View
                  layout={{ width: 8, height: 8 }}
                  style={{ background: theme.primary, cornerRadius: 4 }}
                />
              ) : null}
            </View>
          </Pressable>
          {menu(bot.name, actions)}
        </View>
      </ContextMenu>
    );
  };

  return (
    <View layout={{ gap: 20 }}>
      {showHeader ? (
        <Text fontSize={14} fontWeight="semibold" color={theme.secondary}>
          {target.label}
        </Text>
      ) : null}

      <BotSafeModeBanner
        environmentId={environmentId}
        onOpenAdminPolicies={() => openSection("policies")}
      />

      {preview ? (
        <BotMarketplace
          key={preview.link}
          environmentId={environmentId}
          botId={null}
          modelSelection={null}
          incoming={{ preview, bots, autoOpen: !showHeader }}
        />
      ) : null}

      <SegmentedControl<KindFilter>
        selected={kindFilter}
        onSelect={setKindFilter}
        options={[
          { value: "all", label: m(msg("All")) },
          { value: "channel", label: m(msg("Channels")) },
          { value: "agent", label: m(msg("Bots")) },
        ]}
      />

      {attentionItems.length > 0 ||
      mobileBridgeRequests.length > 0 ||
      proactiveAttentionCount > 0 ? (
        <GroupedSection title={m(msg("Needs you"))}>
          <Pressable onPress={() => setAttentionOpen((open) => !open)}>
            <View
              layout={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                paddingLeft: 18,
                paddingRight: 18,
                paddingTop: 10,
                paddingBottom: 10,
              }}
            >
              <Text fontSize={13} fontWeight="semibold" color={theme.primary}>
                {m(
                  msg`${{ count: attentionItems.length + mobileBridgeRequests.length + proactiveAttentionCount }} waiting for attention`,
                )}
              </Text>
              <Text fontSize={13} fontWeight="medium" color={theme.secondary}>
                {attentionOpen ? m(msg("Hide")) : m(msg("Show"))}
              </Text>
            </View>
          </Pressable>
          {attentionOpen ? <BotMobileBridgeCard environmentId={environmentId} /> : null}
          {attentionOpen && proactiveAttentionCount > 0 ? (
            <>
              {activeAssistanceOffers.slice(0, 3).map((offer) => (
                <Pressable key={`offer:${offer.id}`} onPress={() => openSection("followUps")}>
                  <View
                    layout={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 12,
                      paddingLeft: 18,
                      paddingRight: 18,
                      paddingTop: 10,
                      paddingBottom: 10,
                    }}
                  >
                    <Icon name="sparkles" size={18} color={theme.primary} />
                    <View layout={{ flex: 1, gap: 2 }}>
                      <Text
                        fontSize={14}
                        fontWeight="medium"
                        color={theme.foreground}
                        numberOfLines={1}
                      >
                        {m(msg("Proactive offer"))}
                      </Text>
                      <Text fontSize={12} color={theme.primary} numberOfLines={2}>
                        {offer.message}
                      </Text>
                    </View>
                    <Icon name="chevron.right" size={14} color={theme.tertiary} />
                  </View>
                </Pressable>
              ))}
              {openFollowUps.slice(0, 5).map((item) => (
                <Pressable key={`followup:${item.id}`} onPress={() => openSection("followUps")}>
                  <View
                    layout={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 12,
                      paddingLeft: 18,
                      paddingRight: 18,
                      paddingTop: 10,
                      paddingBottom: 10,
                    }}
                  >
                    <Icon name="bell.badge" size={18} color={theme.primary} />
                    <View layout={{ flex: 1, gap: 2 }}>
                      <Text
                        fontSize={14}
                        fontWeight="medium"
                        color={theme.foreground}
                        numberOfLines={1}
                      >
                        {item.title}
                      </Text>
                      <Text fontSize={12} color={theme.secondary} numberOfLines={1}>
                        {item.reason || item.topic}
                      </Text>
                    </View>
                    <Icon name="chevron.right" size={14} color={theme.tertiary} />
                  </View>
                </Pressable>
              ))}
            </>
          ) : null}
          {attentionOpen
            ? attentionItems.map((entry) => (
                <Pressable
                  key={entry.key}
                  onPress={() => {
                    if (entry.kind === "channel") {
                      navigation.push("OpenBotChannel", {
                        environmentId,
                        channelId: entry.channel.id,
                      });
                    } else if (entry.task) {
                      openSection("tasks", entry.task.id);
                    } else {
                      openBot(entry.bot);
                    }
                  }}
                >
                  <View
                    layout={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 12,
                      paddingLeft: 18,
                      paddingRight: 18,
                      paddingTop: 10,
                      paddingBottom: 10,
                    }}
                  >
                    {entry.kind === "channel" ? (
                      <ChannelAvatar
                        environmentId={environmentId}
                        channel={entry.channel}
                        bots={bots}
                        size={32}
                      />
                    ) : (
                      <MemberAvatar
                        environmentId={environmentId}
                        bots={bots}
                        id={entry.bot.id}
                        name={entry.bot.name}
                        size={32}
                      />
                    )}
                    <View layout={{ flex: 1, gap: 2 }}>
                      <Text
                        fontSize={15}
                        fontWeight="medium"
                        color={theme.foreground}
                        numberOfLines={1}
                      >
                        {entry.kind === "channel" ? `#${entry.channel.name}` : entry.bot.name}
                      </Text>
                      <Text
                        fontSize={12}
                        color={entry.urgent ? theme.primary : theme.secondary}
                        numberOfLines={1}
                      >
                        {entry.subtitle}
                      </Text>
                    </View>
                    <Icon name="chevron.right" size={14} color={theme.tertiary} />
                  </View>
                </Pressable>
              ))
            : null}
        </GroupedSection>
      ) : null}

      {pinnedRows.length > 0 ? (
        <GroupedSection title={m(msg("Pinned"))}>
          <View
            layout={{
              gap: 8,
              paddingLeft: 10,
              paddingRight: 10,
              paddingTop: 12,
              paddingBottom: 12,
            }}
          >
            {pinnedRows.map((row) => {
              const rowKey = row.map((entry) => `${entry.kind}:${entry.id}`).join("|");
              const padSlots = ["pad-1", "pad-2", "pad-3"].slice(0, PINNED_COLUMNS - row.length);
              return (
                <View key={rowKey} layout={{ flexDirection: "row", gap: 4 }}>
                  {row.map((entry) => {
                    const actions = buildChatActions(entry.kind, entry.id);
                    if (entry.kind === "channel") {
                      const { channel } = entry;
                      const showCount = channel.unreadCount > 0;
                      const showDot = !showCount && channel.manualUnreadToken !== undefined;
                      return (
                        <View key={`channel:${channel.id}`} layout={{ flex: 1 }}>
                          <ContextMenu
                            title={`#${channel.name}`}
                            items={toMenuEntries(actions)}
                            onSelect={(index) => actions[Number(index)]?.run()}
                          >
                            <Pressable
                              layout={{
                                alignItems: "center",
                                gap: 6,
                                paddingTop: 4,
                                paddingBottom: 4,
                              }}
                              onPress={() =>
                                navigation.push("OpenBotChannel", {
                                  environmentId,
                                  channelId: channel.id,
                                })
                              }
                            >
                              <View
                                layout={{
                                  width: 52,
                                  height: 52,
                                  alignItems: "center",
                                  justifyContent: "center",
                                }}
                              >
                                <ChannelAvatar
                                  environmentId={environmentId}
                                  channel={channel}
                                  bots={bots}
                                  size={48}
                                />
                                {showCount ? (
                                  <View
                                    layout={{
                                      position: "absolute",
                                      top: 0,
                                      right: 0,
                                      minWidth: 18,
                                      height: 18,
                                      paddingLeft: 5,
                                      paddingRight: 5,
                                      alignItems: "center",
                                      justifyContent: "center",
                                    }}
                                    style={{ background: theme.primary, cornerRadius: 9 }}
                                  >
                                    <Text
                                      fontSize={11}
                                      fontWeight="semibold"
                                      color={theme.primaryForeground}
                                    >
                                      {channel.unreadCount > 99
                                        ? "99+"
                                        : String(channel.unreadCount)}
                                    </Text>
                                  </View>
                                ) : showDot ? (
                                  <View
                                    layout={{
                                      position: "absolute",
                                      top: 2,
                                      right: 2,
                                      width: 10,
                                      height: 10,
                                    }}
                                    style={{ background: theme.primary, cornerRadius: 5 }}
                                  />
                                ) : null}
                              </View>
                              <Text
                                fontSize={12}
                                fontWeight="medium"
                                color={theme.foreground}
                                textAlign="center"
                                numberOfLines={1}
                              >
                                {`#${channel.name}`}
                              </Text>
                            </Pressable>
                          </ContextMenu>
                        </View>
                      );
                    }
                    const { bot, unread } = entry;
                    return (
                      <View key={`agent:${bot.id}`} layout={{ flex: 1 }}>
                        <ContextMenu
                          title={bot.name}
                          items={toMenuEntries(actions)}
                          onSelect={(index) => actions[Number(index)]?.run()}
                        >
                          <Pressable
                            layout={{
                              alignItems: "center",
                              gap: 6,
                              paddingTop: 4,
                              paddingBottom: 4,
                            }}
                            onPress={() => openBot(bot)}
                          >
                            <View
                              layout={{
                                width: 52,
                                height: 52,
                                alignItems: "center",
                                justifyContent: "center",
                              }}
                            >
                              <MemberAvatar
                                environmentId={environmentId}
                                bots={bots}
                                id={bot.id}
                                name={bot.name}
                                size={48}
                              />
                              {unread ? (
                                <View
                                  layout={{
                                    position: "absolute",
                                    top: 2,
                                    right: 2,
                                    width: 10,
                                    height: 10,
                                  }}
                                  style={{ background: theme.primary, cornerRadius: 5 }}
                                />
                              ) : null}
                            </View>
                            <Text
                              fontSize={12}
                              fontWeight="medium"
                              color={theme.foreground}
                              textAlign="center"
                              numberOfLines={1}
                            >
                              {bot.name}
                            </Text>
                          </Pressable>
                        </ContextMenu>
                      </View>
                    );
                  })}
                  {padSlots.map((padKey) => (
                    <View key={`${rowKey}:${padKey}`} layout={{ flex: 1 }} />
                  ))}
                </View>
              );
            })}
          </View>
        </GroupedSection>
      ) : null}

      {unreadGroupItems.length > 0 ? (
        <GroupedSection title={m(msg("Unread"))}>
          {unreadGroupItems.map(renderUnifiedRow)}
        </GroupedSection>
      ) : null}

      {visibleFolderGroups.length > 0 ? (
        <GroupedSection title={m(msg("Folders"))}>
          {visibleFolderGroups.map(({ folder, rows, unreadBadgeCount }) => {
            const closed = !isSearching && collapsed.includes(folder.id);
            const toggle = () =>
              setCollapsed((keys) =>
                keys.includes(folder.id)
                  ? keys.filter((id) => id !== folder.id)
                  : [...keys, folder.id],
              );
            const label = `${closed ? "▸ " : "▾ "}${folder.name} (${rows.length})`;
            const folderActions = buildFolderActions(folder);
            return (
              <View key={folder.id} layout={{ paddingLeft: folder.ancestors.length * 12 }}>
                <View
                  layout={{
                    flexDirection: "row",
                    alignItems: "center",
                    paddingLeft: 18,
                    paddingRight: 10,
                  }}
                >
                  <View layout={{ flex: 1 }}>
                    <Pressable onPress={toggle}>
                      <View
                        layout={{
                          flexDirection: "row",
                          alignItems: "center",
                          gap: 8,
                          paddingTop: 12,
                          paddingBottom: 12,
                        }}
                      >
                        <Text
                          fontSize={15}
                          fontWeight="semibold"
                          color={theme.foreground}
                          numberOfLines={1}
                          layout={{ flexShrink: 1 }}
                        >
                          {label}
                        </Text>
                        {unreadBadgeCount > 0 ? (
                          <View
                            layout={{
                              minWidth: 20,
                              paddingLeft: 6,
                              paddingRight: 6,
                              paddingTop: 1,
                              paddingBottom: 1,
                              alignItems: "center",
                            }}
                            style={{ background: theme.primary, cornerRadius: 10 }}
                          >
                            <Text
                              fontSize={11}
                              fontWeight="semibold"
                              color={theme.primaryForeground}
                            >
                              {unreadBadgeCount > 99 ? "99+" : String(unreadBadgeCount)}
                            </Text>
                          </View>
                        ) : null}
                      </View>
                    </Pressable>
                  </View>
                  {menu(folder.name, folderActions)}
                </View>
                {closed ? null : rows.map(renderUnifiedRow)}
              </View>
            );
          })}
          {layout && canEdit ? (
            <View layout={{ paddingLeft: 18, paddingRight: 18, paddingTop: 10, paddingBottom: 12 }}>
              <Button
                compact
                tone="secondary"
                icon="plus"
                label={m(msg("New folder"))}
                onPress={() => void editName()}
              />
            </View>
          ) : null}
        </GroupedSection>
      ) : null}

      <GroupedSection title={m(msg("Inbox"))}>
        {mainListItems.length === 0 ? (
          <View layout={{ paddingLeft: 18, paddingRight: 18, paddingTop: 12, paddingBottom: 12 }}>
            <Text fontSize={15} color={theme.secondary}>
              {channelList === null && botList === null
                ? m(msg("Loading…"))
                : isSearching
                  ? m(msg("No matching bots or channels."))
                  : m(msg("No bots or channels yet."))}
            </Text>
          </View>
        ) : (
          mainListItems.map(renderUnifiedRow)
        )}
        {canOperateChannels || canOperateBots || (layout && canEdit) ? (
          <View
            layout={{
              flexDirection: "row",
              flexWrap: "wrap",
              gap: 8,
              paddingLeft: 18,
              paddingRight: 18,
              paddingTop: 10,
              paddingBottom: 12,
            }}
          >
            {canOperateChannels ? (
              <Button
                compact
                tone="secondary"
                icon="plus"
                label={m(msg("New channel"))}
                onPress={() =>
                  navigation.push("OpenBotChannelSettings", { environmentId, channelId: null })
                }
              />
            ) : null}
            {canOperateBots ? (
              <Button
                compact
                tone="secondary"
                icon="plus"
                label={m(msg("New bot"))}
                onPress={() => navigation.push("OpenBotBot", { environmentId, botId: null })}
              />
            ) : null}
            {layout && canEdit && visibleFolderGroups.length === 0 ? (
              <Button
                compact
                tone="secondary"
                icon="plus"
                label={m(msg("New folder"))}
                onPress={() => void editName()}
              />
            ) : null}
          </View>
        ) : null}
      </GroupedSection>

      {archivedChannels.length > 0 ? (
        <GroupedSection title={m(msg("Archived channels"))}>
          <Pressable onPress={() => setShowArchived((open) => !open)}>
            <View
              layout={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                paddingLeft: 18,
                paddingRight: 18,
                paddingTop: 12,
                paddingBottom: 12,
              }}
            >
              <Text fontSize={15} color={theme.secondary}>
                {`${archivedChannels.length} ${m(msg("archived"))}`}
              </Text>
              <Text fontSize={13} fontWeight="medium" color={theme.primaryText}>
                {showArchived ? m(msg("Hide")) : m(msg("Show"))}
              </Text>
            </View>
          </Pressable>
          {showArchived
            ? archivedChannels.map((channel) => (
                <View
                  key={channel.id}
                  layout={{
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                    paddingLeft: 18,
                    paddingRight: 18,
                    paddingTop: 10,
                    paddingBottom: 10,
                  }}
                >
                  <Pressable
                    onPress={() =>
                      navigation.push("OpenBotChannel", { environmentId, channelId: channel.id })
                    }
                    layout={{ flex: 1 }}
                  >
                    <Text fontSize={15} color={theme.secondary}>
                      {`#${channel.name}`}
                    </Text>
                  </Pressable>
                  {canOperateChannels && canAdmin ? (
                    <View layout={{ flexDirection: "row", gap: 8 }}>
                      <Button
                        compact
                        tone="secondary"
                        label={m(msg("Restore"))}
                        onPress={() => void handleRestoreChannel(channel)}
                      />
                      <Button
                        compact
                        tone="danger"
                        label={m(msg("Delete"))}
                        onPress={() => void handleDeleteChannel(channel)}
                      />
                    </View>
                  ) : null}
                </View>
              ))
            : null}
        </GroupedSection>
      ) : null}

      {hiddenBots.length > 0 || removedBots.length > 0 ? (
        <GroupedSection title={m(msg("Hidden & removed bots"))}>
          {hiddenBots.length > 0 ? (
            <Pressable onPress={() => setShowHidden((expanded) => !expanded)}>
              <View
                layout={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  paddingLeft: 18,
                  paddingRight: 18,
                  paddingTop: 12,
                  paddingBottom: 12,
                }}
              >
                <Text fontSize={15} color={theme.secondary}>
                  {`${m(msg("Hidden bots"))} (${hiddenBots.length})`}
                </Text>
                <Text fontSize={13} color={theme.primaryText}>
                  {showHidden ? m(msg("Hide")) : m(msg("Show"))}
                </Text>
              </View>
            </Pressable>
          ) : null}
          {showHidden
            ? hiddenBots.map((bot) => (
                <View
                  key={bot.id}
                  layout={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 12,
                    paddingLeft: 18,
                    paddingRight: 18,
                    paddingTop: 10,
                    paddingBottom: 10,
                  }}
                >
                  <Pressable
                    layout={{ flex: 1, flexDirection: "row", alignItems: "center", gap: 12 }}
                    onPress={() => navigation.push("OpenBotBot", { environmentId, botId: bot.id })}
                  >
                    <MemberAvatar
                      environmentId={environmentId}
                      bots={bots}
                      id={bot.id}
                      name={bot.name}
                      size={36}
                    />
                    <Text fontSize={15} color={theme.secondary} numberOfLines={1}>
                      {bot.name}
                    </Text>
                  </Pressable>
                  {canHide ? (
                    <Button
                      compact
                      tone="secondary"
                      label={m(msg("Unhide"))}
                      onPress={() =>
                        void runAtomCommand(
                          appAtomRegistry,
                          serverEnvironment.setOpenBotBotHidden,
                          {
                            environmentId,
                            input: { botId: bot.id, hidden: false },
                          },
                        )
                      }
                    />
                  ) : null}
                </View>
              ))
            : null}
          {removedBots.length > 0 ? (
            <Pressable onPress={() => setShowRemoved((expanded) => !expanded)}>
              <View
                layout={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  paddingLeft: 18,
                  paddingRight: 18,
                  paddingTop: 12,
                  paddingBottom: 12,
                }}
              >
                <Text fontSize={15} color={theme.secondary}>
                  {`${m(msg("Removed bots"))} (${removedBots.length})`}
                </Text>
                <Text fontSize={13} color={theme.primaryText}>
                  {showRemoved ? m(msg("Hide")) : m(msg("Show"))}
                </Text>
              </View>
            </Pressable>
          ) : null}
          {showRemoved
            ? removedBots.map((bot) => (
                <View
                  key={bot.id}
                  layout={{
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                    paddingLeft: 18,
                    paddingRight: 18,
                    paddingTop: 10,
                    paddingBottom: 10,
                  }}
                >
                  <View layout={{ flex: 1 }}>
                    <Text fontSize={15} color={theme.secondary}>
                      {bot.name}
                    </Text>
                    <Text fontSize={12} color={theme.tertiary}>
                      {m(msg("Removed"))}
                    </Text>
                  </View>
                  {canOperateBots ? (
                    <Button
                      compact
                      tone="secondary"
                      label={m(msg("Restore"))}
                      onPress={() => void handleRestoreBot(bot.id)}
                    />
                  ) : null}
                </View>
              ))
            : null}
        </GroupedSection>
      ) : null}

      {OPENBOT_HUB_SECTION_GROUPS.map((group) => (
        <GroupedSection key={group.id} title={m(group.title)}>
          {group.items.map((item) => (
            <GroupedRow
              key={item.id}
              icon={item.icon}
              title={m(item.label)}
              chevron
              onPress={() => openSection(item.id)}
            />
          ))}
        </GroupedSection>
      ))}
    </View>
  );
}
