import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { StackActions, useNavigation, type StaticScreenProps } from "@react-navigation/native";
import {
  openBotDirectThreads,
  openBotReadState,
} from "@t3tools/client-runtime/state/thread-status";
import { AuthAccessWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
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
import { resolveEnvironmentMachineKind } from "@t3tools/contracts/server";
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
import { T, useGT, useMessages } from "gt-react-native";
import { use, useState } from "react";
import { Platform, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useResolveClassNames } from "uniwind";

import { ENVIRONMENT_MACHINE_SYMBOLS } from "../../components/EnvironmentMachineSymbol";
import { RelativeTime } from "../../components/RelativeTime";
import type { AppBarAction, AppBarMenu } from "../../components/ui/AppBar.types";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { EmptyState } from "../../components/ui/EmptyState";
import { ListRow } from "../../components/ui/ListRow";
import { ListSection } from "../../components/ui/ListSection";
import { Menu } from "../../components/ui/Menu";
import { RowPressable } from "../../components/ui/RowPressable";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { Sheet } from "../../components/ui/Sheet";
import { SheetScrollView } from "../../components/ui/SheetScrollView";
import { cn } from "../../lib/cn";
import { uuidv4 } from "../../lib/uuid";
import { NativeWorkspaceTabActivityContext } from "../../native/v5-workspace-context";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { environmentThreadShells, threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useFabScroll } from "../home/FabScrollContext";
import { SettingsScreen } from "../settings/components/SettingsScreen";
import { SettingsSection } from "../settings/components/SettingsSection";
import {
  useSettingsEnvironmentFilter,
  type SettingsTarget,
} from "../settings/settings-environment-filter";
import { BotMarketplace } from "./BotMarketplace";
import { BotMobileBridgeCard } from "./BotMobileBridgeCard";
import { BotSafeModeBanner } from "./BotSafeModeBanner";
import { ChannelAvatar, MemberAvatar } from "./OpenBotAvatars";
import {
  OPENBOT_SERVER_SETTINGS_ITEMS,
  OPENBOT_WORKSPACE_ITEMS,
  type OpenBotHubSection,
} from "./OpenBotSectionRouteScreen";
import { reportOpenBotFailure } from "./openbotHelpers";
import { OpenBotLockGate } from "./OpenBotAppLock";

type InboxSortOrder = "manual" | "recent" | "unread-group" | "unread-first";

type OpenBotHubProps =
  | StaticScreenProps<{ openbot: string } | undefined>
  | { readonly workspace: true; readonly route?: undefined };

type ContextAction = {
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

function toMenuActions(actions: readonly ContextAction[]) {
  return actions.map(({ title, icon, destructive }, index) => ({
    id: String(index),
    title,
    ...(icon && Platform.OS === "ios" ? { image: icon } : undefined),
    attributes: { destructive: Boolean(destructive) },
  }));
}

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

export function OpenBotHubRouteScreen(props: OpenBotHubProps) {
  const gt = useGT();
  const workspaceRoot = "workspace" in props && props.workspace === true;
  const headerOnly = use(NativeWorkspaceTabActivityContext)?.headerOnly === true;
  const title = workspaceRoot ? gt`Bots` : gt`Bots & channels`;

  if (headerOnly) {
    return (
      <SettingsScreen workspaceRoot={workspaceRoot} title={title}>
        <View />
      </SettingsScreen>
    );
  }

  const preview = openBotMarketLink(props.route?.params?.openbot);
  return (
    <OpenBotLockGate scope="hub">
      <OpenBotHubContent workspaceRoot={workspaceRoot} title={title} preview={preview} />
    </OpenBotLockGate>
  );
}

function OpenBotHubContent({
  workspaceRoot,
  title,
  preview,
}: {
  readonly workspaceRoot: boolean;
  readonly title: string;
  readonly preview: OpenBotMarketLink | null;
}) {
  const gt = useGT();
  const m = useMessages();
  const insets = useSafeAreaInsets();
  const navigation = useNavigation();
  const onFabScroll = useFabScroll();
  const registry = use(RegistryContext);
  const { availableTargets, selectedTargets, selectedIds, selectAll, toggleEnvironment } =
    useSettingsEnvironmentFilter();

  const [query, setQuery] = useState("");
  const [sortOrder, setSortOrder] = useState<InboxSortOrder>("manual");
  const [toolsTargetId, setToolsTargetId] = useState<EnvironmentId | null>(null);

  const changeOpenBotSidebar = useAtomCommand(serverEnvironment.changeOpenBotSidebar, {
    reportFailure: false,
  });
  const changeUnread = useAtomCommand(serverEnvironment.changeOpenBotUnread);
  const visit = useAtomCommand(threadEnvironment.visit);
  const markChannelRead = useAtomCommand(serverEnvironment.markOpenBotChannelRead);

  const push = (name: string, params: Record<string, unknown>) => {
    navigation.dispatch(StackActions.push(name, params));
  };

  const primaryTarget = selectedTargets[0] ?? null;

  const handleCreateFolder = (environmentId: EnvironmentId) => {
    Dialog.prompt({
      title: gt`New folder`,
      initialValue: "",
      confirmText: gt`Save`,
      onConfirm: (value) => {
        const name = value.trim();
        if (!name) return;
        void changeOpenBotSidebar({
          environmentId,
          input: { type: "create", name },
        }).then((outcome) => {
          reportOpenBotFailure(gt`Folders`, outcome);
        });
      },
    });
  };

  const handleMarkAllRead = async () => {
    const shells = registry.get(environmentThreadShells.quietThreadShellsAtom);
    const directThreads = openBotDirectThreads(shells);
    for (const target of selectedTargets) {
      const { environmentId } = target;
      const canMarkChannel = registry.get(
        serverEnvironment.markOpenBotChannelRead.permissionAtom(environmentId),
      );
      const canMarkBot = registry.get(
        serverEnvironment.changeOpenBotUnread.permissionAtom(environmentId),
      );
      if (canMarkChannel) {
        const channelsResult = registry.get(
          serverEnvironment.openbotChannelsLive({ environmentId, input: {} }),
        );
        const channels = AsyncResult.getOrElse(channelsResult, () => null)?.channels ?? [];
        for (const channel of channels) {
          if (!channel.archived && openBotChannelIsUnread(channel)) {
            await markChannelRead({ environmentId, input: openBotChannelReadAll(channel) });
          }
        }
      }
      if (canMarkBot) {
        const botsResult = registry.get(
          serverEnvironment.openbotBotsLive({ environmentId, input: {} }),
        );
        const markersResult = registry.get(
          serverEnvironment.openbotUnread({ environmentId, input: {} }),
        );
        const bots = AsyncResult.getOrElse(botsResult, () => null)?.bots ?? [];
        const markers = AsyncResult.getOrElse(markersResult, () => []);
        for (const bot of bots) {
          if (bot.hiddenAt != null) continue;
          const dms = directThreads(environmentId, bot);
          const read = openBotReadState(dms, bot.id, markers);
          for (const marker of read.marked) {
            await changeUnread({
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
            await visit({ environmentId, input: { threadId: dm.id, visitedAt: dm.updatedAt } });
          }
        }
      }
    }
  };

  const menus: AppBarMenu[] = [];
  if (availableTargets.length > 1) {
    menus.push({
      title: gt`Filter environments`,
      icon:
        selectedIds === null
          ? "line.3.horizontal.decrease"
          : "line.3.horizontal.decrease.circle.fill",
      items: [
        {
          id: "all",
          title: gt`All connected environments`,
          selected: selectedIds === null,
          onPress: selectAll,
        },
        ...availableTargets.map((entry) => ({
          id: `environment:${entry.environmentId}`,
          title: entry.label,
          icon: ENVIRONMENT_MACHINE_SYMBOLS[resolveEnvironmentMachineKind(entry.serverConfig)],
          subtitle: entry.displayUrl ?? undefined,
          selected: selectedIds === null || selectedIds.has(entry.environmentId),
          onPress: () => toggleEnvironment(entry.environmentId),
        })),
      ],
    });
  }

  if (primaryTarget !== null) {
    menus.push({
      title: gt`Create`,
      icon: "plus",
      items: [
        {
          id: "create-group",
          inline: true,
          items: [
            {
              id: "new-channel",
              title: gt`New channel`,
              icon: "bubble.left.and.bubble.right",
              onPress: () =>
                push("SettingsOpenBotChannelSettings", {
                  environmentId: primaryTarget.environmentId,
                  channelId: null,
                }),
            },
            {
              id: "new-bot",
              title: gt`New bot`,
              icon: "person.badge.plus",
              onPress: () =>
                push("SettingsOpenBotBot", {
                  environmentId: primaryTarget.environmentId,
                  botId: null,
                }),
            },
            {
              id: "new-folder",
              title: gt`New folder`,
              icon: "folder.badge.plus",
              onPress: () => handleCreateFolder(primaryTarget.environmentId),
            },
          ],
        },
        {
          id: "sort",
          title: gt`Sort`,
          icon: "line.3.horizontal.decrease",
          items: [
            {
              id: "sort:manual",
              title: gt`Manual`,
              selected: sortOrder === "manual",
              onPress: () => setSortOrder("manual"),
            },
            {
              id: "sort:recent",
              title: gt`Recent`,
              selected: sortOrder === "recent",
              onPress: () => setSortOrder("recent"),
            },
            {
              id: "sort:unread-group",
              title: gt`Unread group`,
              selected: sortOrder === "unread-group",
              onPress: () => setSortOrder("unread-group"),
            },
            {
              id: "sort:unread-first",
              title: gt`Unread first`,
              selected: sortOrder === "unread-first",
              onPress: () => setSortOrder("unread-first"),
            },
          ],
        },
        {
          id: "mark-all-read",
          title: gt`Mark all read`,
          icon: "checkmark.circle",
          onPress: () => void handleMarkAllRead(),
        },
      ],
    });
  }

  const actions: AppBarAction[] | undefined =
    primaryTarget !== null
      ? [
          {
            accessibilityLabel: gt`Workspace & server settings`,
            icon: "square.grid.2x2",
            onPress: () => setToolsTargetId(primaryTarget.environmentId),
          },
        ]
      : undefined;

  const activeToolsTarget =
    toolsTargetId === null
      ? null
      : (selectedTargets.find((target) => target.environmentId === toolsTargetId) ?? primaryTarget);

  const openToolsSection = (environmentId: EnvironmentId, section: OpenBotHubSection) => {
    setToolsTargetId(null);
    push("SettingsOpenBotSection", { environmentId, section });
  };

  const trimmedQuery = query.trim();

  return (
    <SettingsScreen
      workspaceRoot={workspaceRoot}
      title={title}
      actions={actions}
      menus={menus.length > 0 ? menus : undefined}
      search={{
        mode: "inline",
        value: query,
        onChangeText: setQuery,
        placeholder: gt`Search bots & channels`,
      }}
    >
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        keyboardDismissMode="on-drag"
        onScroll={onFabScroll}
        scrollEventThrottle={16}
        contentContainerClassName="gap-5 px-4 pt-3"
        contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}
      >
        {selectedTargets.length === 0 ? (
          <EmptyState
            variant="plain"
            title={gt`No connected environment`}
            detail={gt`Connect an environment to manage its bots and channels.`}
          />
        ) : (
          selectedTargets.map((target) => (
            <EnvironmentOpenBotSection
              key={target.environmentId}
              target={target}
              preview={preview}
              showHeader={selectedTargets.length > 1}
              query={trimmedQuery}
              sortOrder={sortOrder}
              onOpenTools={() => setToolsTargetId(target.environmentId)}
            />
          ))
        )}
      </ScrollView>

      {activeToolsTarget !== null ? (
        <Sheet title={gt`Workspace & server settings`} onClose={() => setToolsTargetId(null)}>
          <SheetScrollView
            contentContainerStyle={{
              paddingHorizontal: 16,
              paddingTop: 12,
              gap: 20,
            }}
          >
            {selectedTargets.length > 1 ? (
              <View className="flex-row flex-wrap gap-2">
                {selectedTargets.map((target) => (
                  <Button
                    key={target.environmentId}
                    size="compact"
                    tone={
                      target.environmentId === activeToolsTarget.environmentId
                        ? "primary"
                        : "secondary"
                    }
                    label={target.label}
                    onPress={() => setToolsTargetId(target.environmentId)}
                  />
                ))}
              </View>
            ) : null}

            <ListSection title={gt`Workspace`}>
              {OPENBOT_WORKSPACE_ITEMS.map((item) => (
                <ListRow
                  key={item.id}
                  icon={item.icon}
                  label={m(item.label)}
                  onPress={() => openToolsSection(activeToolsTarget.environmentId, item.id)}
                />
              ))}
            </ListSection>

            <ListSection title={gt`Server settings`}>
              {OPENBOT_SERVER_SETTINGS_ITEMS.map((item) => (
                <ListRow
                  key={item.id}
                  icon={item.icon}
                  label={m(item.label)}
                  onPress={() => openToolsSection(activeToolsTarget.environmentId, item.id)}
                />
              ))}
            </ListSection>
          </SheetScrollView>
        </Sheet>
      ) : null}
    </SettingsScreen>
  );
}

function EnvironmentOpenBotSection({
  target,
  showHeader,
  preview,
  query,
  sortOrder,
  onOpenTools,
}: {
  readonly target: SettingsTarget;
  readonly showHeader: boolean;
  readonly preview: OpenBotMarketLink | null;
  readonly query: string;
  readonly sortOrder: InboxSortOrder;
  readonly onOpenTools: () => void;
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const rippleStyle = useResolveClassNames("bg-subtle-strong");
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

  const restoreChannel = useAtomCommand(serverEnvironment.restoreOpenBotChannel, {
    reportFailure: false,
  });
  const deleteChannel = useAtomCommand(serverEnvironment.deleteOpenBotChannel, {
    reportFailure: false,
  });
  const restoreBot = useAtomCommand(serverEnvironment.restoreOpenBotBot, { reportFailure: false });
  const setMuted = useAtomCommand(serverEnvironment.setOpenBotBotMuted);
  const setHidden = useAtomCommand(serverEnvironment.setOpenBotBotHidden);
  const changeOpenBotSidebarPin = useAtomCommand(serverEnvironment.changeOpenBotSidebarPin, {
    reportFailure: false,
  });
  const changeOpenBotSidebar = useAtomCommand(serverEnvironment.changeOpenBotSidebar, {
    reportFailure: false,
  });
  const createOpenBotBot = useAtomCommand(serverEnvironment.createOpenBotBot, {
    reportFailure: false,
  });
  const changeUnread = useAtomCommand(serverEnvironment.changeOpenBotUnread);
  const visit = useAtomCommand(threadEnvironment.visit);
  const markChannelRead = useAtomCommand(serverEnvironment.markOpenBotChannelRead);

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
  const openFollowUps = (followUpsSnapshot?.items ?? []).filter((item) => item.state === "open");
  const proactiveOffers = followUpsSnapshot?.assistance.offers ?? [];
  const followUpsAttentionCount = openFollowUps.length + proactiveOffers.length;
  const directThreads = openBotDirectThreads(
    useAtomValue(environmentThreadShells.quietThreadShellsAtom),
  );

  const [collapsed, setCollapsed] = useState<readonly string[]>([]);
  const [kindFilter, setKindFilter] = useState<"all" | "channel" | "agent">("all");
  const [attentionOpen, setAttentionOpen] = useState(true);
  const [showArchived, setShowArchived] = useState(false);
  const [showHidden, setShowHidden] = useState(false);
  const [showRemoved, setShowRemoved] = useState(false);

  const push = (name: string, params: Record<string, unknown>) => {
    navigation.dispatch(StackActions.push(name, params));
  };

  const openSection = (section: OpenBotHubSection, focusTaskId?: string) => {
    push("SettingsOpenBotSection", {
      environmentId,
      section,
      ...(focusTaskId ? { focusTaskId } : undefined),
    });
  };

  const mutateSidebar = async (input: OpenBotSidebarAction) => {
    const result = await changeOpenBotSidebar({ environmentId, input });
    if (result._tag === "Success") return result.value;
    reportOpenBotFailure(gt`Folders`, result);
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

  const openBotChat = (bot: OpenBotBot) => {
    const latestDm = reads.get(bot.id)?.latest;
    if (latestDm) {
      push("Thread", { environmentId, threadId: latestDm.id });
      return;
    }
    if (bot.projectId) {
      push("Thread", {
        draft: {
          requestId: uuidv4(),
          environmentId: String(environmentId),
          projectId: String(bot.projectId),
          title: bot.name,
        },
      });
      return;
    }
    push("SettingsOpenBotBot", { environmentId, botId: bot.id });
  };

  const markBotUnreadChange = async (input: OpenBotUnreadChange) => {
    await changeUnread({ environmentId, input });
  };

  const handleRestoreChannel = async (channel: OpenBotChannelSummary) => {
    const outcome = await restoreChannel({
      environmentId,
      input: { channelId: channel.id },
    });
    reportOpenBotFailure(gt`Could not restore channel`, outcome);
  };

  const handleDeleteChannel = (channel: OpenBotChannelSummary) => {
    Dialog.confirm({
      title: gt`Delete #${{ name: channel.name }}?`,
      message: gt`This permanently removes the channel and its history.`,
      confirmText: gt`Delete`,
      destructive: true,
      onConfirm: () => {
        void deleteChannel({ environmentId, input: { channelId: channel.id } }).then((outcome) => {
          reportOpenBotFailure(gt`Could not delete channel`, outcome);
        });
      },
    });
  };

  const editFolderName = (folder?: OpenBotFolder, parentId?: string) => {
    Dialog.prompt({
      title: folder ? gt`Rename folder` : gt`New folder`,
      initialValue: folder?.name ?? "",
      confirmText: gt`Save`,
      onConfirm: (value) => {
        const name = value.trim();
        if (!name) return;
        void mutateSidebar(
          folder
            ? { type: "rename", sectionId: folder.id, name }
            : { type: "create", name, ...(parentId ? { parentId } : {}) },
        );
      },
    });
  };

  const removeFolder = (folder: OpenBotFolder) => {
    Dialog.confirm({
      title: gt`Delete folder`,
      message: folder.path,
      confirmText: gt`Delete`,
      destructive: true,
      onConfirm: () => {
        void mutateSidebar({ type: "delete", sectionId: folder.id });
      },
    });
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
  const pinnedItems: UnifiedChatItem[] = [];
  for (const pin of pins?.items ?? []) {
    if (pin.kind === "agent") {
      const bot = botsById.get(pin.id);
      if (bot && matchesBot(bot)) pinnedItems.push(botToUnified(bot));
    } else {
      const channel = channelsById.get(pin.id);
      if (channel && matchesChannel(channel)) pinnedItems.push(channelToUnified(channel));
    }
  }

  // 2. Collapsible "Needs you" attention items
  const attentionItems: AttentionItem[] = [];
  for (const channel of activeChannels) {
    if (!matchesChannel(channel)) continue;
    const isUnread = openBotChannelIsUnread(channel);
    if (channel.activeTasks <= 0 && !isUnread) continue;
    const subtitle =
      channel.activeTasks > 0
        ? gt`Working · ${{ count: channel.activeTasks }} active`
        : channel.lastMessage?.text
          ? channelMessageCopyText(channel.lastMessage.text)
          : gt`Unread messages`;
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
      ? gt`Task failed · ${{ title: failedTask.title }}`
      : activeTask
        ? gt`Working · ${{ title: activeTask.title }}`
        : read?.latest?.title
          ? expandChatTagReferences(read.latest.title)
          : gt`Unread direct message`;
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

  // 3. Unassigned mixed list (globally pinned items excluded)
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
  ): ContextAction[] => {
    const sectionId = layout?.agentAssignments[id];
    const actions: ContextAction[] = [];

    if (kind === "agent") {
      actions.push({
        title: gt`Bot settings`,
        icon: "gearshape",
        run: () => push("SettingsOpenBotBot", { environmentId, botId: id }),
      });
    } else {
      actions.push({
        title: gt`Channel settings`,
        icon: "gearshape",
        run: () => push("SettingsOpenBotChannelSettings", { environmentId, channelId: id }),
      });
    }

    const read = kind === "agent" ? reads.get(id) : undefined;
    if (canMark && read?.latest) {
      const threadId = read.latest.id;
      if (read.unread) {
        actions.push({
          title: gt`Mark read`,
          icon: "checkmark.circle",
          run: () => {
            void (async () => {
              for (const marker of read.marked) {
                await markBotUnreadChange({
                  _tag: "read",
                  botId: id,
                  threadId: marker.threadId,
                  token: marker.token,
                  lastReadMessageId: marker.messageId,
                });
              }
              for (const dm of read.unseen) {
                await visit({ environmentId, input: { threadId: dm.id, visitedAt: dm.updatedAt } });
              }
            })();
          },
        });
      } else {
        actions.push({
          title: gt`Mark unread`,
          icon: "circle.fill",
          run: () => void markBotUnreadChange({ _tag: "unread", botId: id, threadId }),
        });
      }
    }

    const channel = kind === "channel" ? channelsById.get(id) : undefined;
    if (canMarkChannel && channel) {
      const unread = openBotChannelIsUnread(channel);
      actions.push({
        title: unread ? gt`Mark read` : gt`Mark unread`,
        icon: unread ? "checkmark.circle" : "circle.fill",
        run: () => {
          const input = unread
            ? openBotChannelReadAll(channel)
            : { channelId: id, markUnread: true as const };
          void markChannelRead({ environmentId, input });
        },
      });
    }

    const addPin = (folder: boolean) => {
      const pinned = (folder ? folderPins : globalPins).has(kind, id);
      actions.push({
        title: folder
          ? pinned
            ? gt`Unpin from folder`
            : gt`Pin in folder`
          : pinned
            ? gt`Unpin`
            : gt`Pin`,
        icon: pinned ? "pin.slash" : "pin",
        run: () => {
          void changeOpenBotSidebarPin({
            environmentId,
            input: { change: { _tag: "set", folder, item: { kind, id }, pinned: !pinned } },
          }).then((result) => {
            reportOpenBotFailure(gt`Pin`, result);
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
          title: isMuted ? gt`Unmute bot` : gt`Mute bot`,
          icon: isMuted ? "bell.badge" : "eye.slash",
          run: () =>
            void setMuted({
              environmentId,
              input: { botId: bot.id, muted: !isMuted },
            }),
        });
      }
      if (bot && canHide) {
        actions.push({
          title: gt`Hide bot`,
          icon: "eye.slash",
          run: () =>
            void setHidden({
              environmentId,
              input: { botId: bot.id, hidden: true },
            }),
        });
      }
    }

    if (layout && canEdit) {
      if (siblings && !globalPins.has(kind, id) && sortOrder === "manual") {
        for (const dir of ["up", "down"] as const) {
          const input = openBotChatMove(siblings, id, sectionId ?? null, dir);
          if (input) {
            actions.push({
              title: dir === "up" ? gt`Move up` : gt`Move down`,
              icon: dir === "up" ? "arrow.up" : "arrow.down",
              run: () => void mutateSidebar(input),
            });
          }
        }
      }
      if (sectionId) {
        actions.push({
          title: gt`Remove from folder`,
          icon: "folder",
          run: () => void mutateSidebar({ type: "assign", agentId: id, sectionId: null }),
        });
      }
      for (const folderTarget of groups.folders) {
        if (folderTarget.id !== sectionId) {
          actions.push({
            title: gt`Move to` + " · " + folderTarget.path,
            icon: "folder",
            run: () =>
              void mutateSidebar({ type: "assign", agentId: id, sectionId: folderTarget.id }),
          });
        }
      }
    }

    return actions;
  };

  const buildFolderActions = (folder: OpenBotFolder): ContextAction[] => {
    if (!layout || !canEdit) return [];
    const actions: ContextAction[] = [
      { title: gt`Rename folder`, icon: "pencil", run: () => editFolderName(folder) },
    ];
    if (folder.ancestors.length + 1 < OPENBOT_FOLDER_LEVELS) {
      actions.push({
        title: gt`New subfolder`,
        icon: "folder.badge.plus",
        run: () => editFolderName(undefined, folder.id),
      });
    }
    for (const direction of ["up", "down"] as const) {
      const input = openBotFolderMove(groups.folders, folder, direction);
      if (input) {
        actions.push({
          title: direction === "up" ? gt`Move up` : gt`Move down`,
          icon: direction === "up" ? "arrow.up" : "arrow.down",
          run: () => void mutateSidebar(input),
        });
      }
    }
    const nest = (parentId: string | null) =>
      void mutateSidebar({ type: "nest", sectionId: folder.id, parentId, beforeSectionId: null });
    if (folder.parentId) {
      actions.push({
        title: gt`Move to top level`,
        icon: "folder",
        run: () => nest(null),
      });
    }
    for (const folderTarget of openBotFolderTargets(groups.folders, folder)) {
      actions.push({
        title: gt`Move to` + " · " + folderTarget.path,
        icon: "folder",
        run: () => nest(folderTarget.id),
      });
    }
    if (canOperateBots) {
      actions.push({
        title: gt`Duplicate folder`,
        icon: "square.on.square",
        run: () =>
          void duplicateOpenBotFolder(
            folder,
            layout,
            bots,
            mutateSidebar,
            async (source, name, sectionId) => {
              const result = await createOpenBotBot({
                environmentId,
                input: { name, sectionId, copyFromBotId: source.id },
              });
              if (result._tag === "Success") return result.value;
              reportOpenBotFailure(gt`Could not create bot`, result);
              return null;
            },
          ),
      });
    }
    actions.push({
      title: gt`Delete folder`,
      icon: "trash",
      destructive: true,
      run: () => removeFolder(folder),
    });
    return actions;
  };

  const renderChatRow = (
    item: UnifiedChatItem,
    isLast: boolean,
    options?: { readonly showFolderPin?: boolean },
  ) => {
    const actions = buildChatActions(item.kind, item.id, item.siblings);
    const isFolderPinned = Boolean(options?.showFolderPin && folderPins.has(item.kind, item.id));

    const name = item.kind === "agent" ? item.bot.name : item.channel.name;
    const secondaryTitle = item.kind === "agent" ? item.bot.title : "";
    const previewLine =
      item.kind === "channel"
        ? item.channel.lastMessage?.text
          ? channelMessageCopyText(item.channel.lastMessage.text)
          : item.channel.title || gt`No messages yet`
        : reads.get(item.bot.id)?.latest?.title
          ? expandChatTagReferences(reads.get(item.bot.id)!.latest!.title)
          : item.bot.title || gt`Tap to start chatting`;

    const onPress = () => {
      if (item.kind === "channel") {
        push("SettingsOpenBotChannel", { environmentId, channelId: item.channel.id });
      } else {
        openBotChat(item.bot);
      }
    };

    return (
      <View key={`${item.kind}:${item.id}`}>
        <Menu
          shouldOpenOnLongPress
          title={name}
          actions={toMenuActions(actions)}
          onPressAction={({ nativeEvent }) => actions[Number(nativeEvent.event)]?.run()}
        >
          <RowPressable
            accessibilityRole="button"
            accessibilityLabel={name}
            onPress={onPress}
            android_ripple={{ color: rippleStyle.backgroundColor }}
            unstable_pressDelay={Platform.OS === "android" ? 50 : undefined}
            className="min-h-16 flex-row items-center gap-3 bg-grouped-card px-4 py-3"
          >
            {item.kind === "channel" ? (
              <View className="size-10 overflow-hidden rounded-xl">
                <ChannelAvatar
                  environmentId={environmentId}
                  channel={item.channel}
                  bots={bots}
                  size={40}
                />
              </View>
            ) : (
              <MemberAvatar
                environmentId={environmentId}
                bots={bots}
                id={item.bot.id}
                name={item.bot.name}
                size={40}
              />
            )}

            <View className="min-w-0 flex-1 gap-0.5">
              <View className="flex-row items-center gap-1.5">
                {item.kind === "channel" ? (
                  <Text
                    textRole="body"
                    className="font-t3-semibold text-primary-text"
                    numberOfLines={1}
                  >
                    #
                  </Text>
                ) : null}
                <Text
                  textRole="body"
                  className={cn(
                    "shrink text-foreground",
                    item.unread ? "font-t3-semibold" : "font-t3-medium",
                  )}
                  numberOfLines={1}
                >
                  {name}
                </Text>
                {item.kind === "channel" ? (
                  <View className="flex-row items-center gap-0.5 rounded-md bg-primary/10 px-1.5 py-0.5">
                    <Text textRole="micro" className="font-t3-medium text-primary-text">
                      <T>Channel</T>
                    </Text>
                    {item.channel.members.length > 0 ? (
                      <Text
                        textRole="micro"
                        className="font-t3-medium text-primary-text tabular-nums"
                      >
                        · {item.channel.members.length}
                      </Text>
                    ) : null}
                  </View>
                ) : (
                  <View className="rounded-md bg-subtle px-1.5 py-0.5">
                    <Text textRole="micro" className="font-t3-medium text-foreground-muted">
                      <T>Bot</T>
                    </Text>
                  </View>
                )}
                {isFolderPinned ? (
                  <SymbolView name="pin" size={11} tintColorClassName="accent-foreground-muted" />
                ) : null}
                {item.active ? (
                  <View className="rounded-full bg-warning px-1.5 py-0.5">
                    <Text textRole="micro" className="font-t3-medium text-warning-foreground">
                      <T>Working</T>
                    </Text>
                  </View>
                ) : secondaryTitle.length > 0 ? (
                  <Text
                    textRole="label"
                    className="min-w-0 flex-1 text-foreground-muted"
                    numberOfLines={1}
                  >
                    {secondaryTitle}
                  </Text>
                ) : null}
              </View>
              <Text textRole="label" className="text-foreground-muted" numberOfLines={1}>
                {previewLine}
              </Text>
            </View>

            <View className="items-end justify-center gap-1.5 pl-1">
              {item.updatedAt.length > 0 ? (
                <Text
                  textRole="caption"
                  className="text-foreground-tertiary tabular-nums"
                  numberOfLines={1}
                >
                  <RelativeTime timestamp={item.updatedAt} />
                </Text>
              ) : null}
              {item.kind === "channel" && item.unreadCount > 0 ? (
                <View className="min-w-5 items-center justify-center rounded-full bg-primary px-1.5 py-0.5">
                  <Text
                    textRole="micro"
                    className="font-t3-semibold text-primary-foreground tabular-nums"
                  >
                    {item.unreadCount > 99 ? "99+" : item.unreadCount}
                  </Text>
                </View>
              ) : item.unread ? (
                <View className="size-2 rounded-full bg-primary" />
              ) : null}
            </View>
          </RowPressable>
        </Menu>
        {!isLast ? <View className="ml-[68px] border-b border-border-subtle" /> : null}
      </View>
    );
  };

  const hasVisibleContent =
    pinnedItems.length > 0 ||
    attentionItems.length > 0 ||
    mobileBridgeRequests.length > 0 ||
    followUpsAttentionCount > 0 ||
    visibleFolderGroups.length > 0 ||
    unreadGroupItems.length > 0 ||
    mainListItems.length > 0;

  const isLoading = channelList === null && botList === null;
  const hasSecondaryDisclosures =
    archivedChannels.length > 0 || hiddenBots.length > 0 || removedBots.length > 0;

  return (
    <View className="gap-5">
      {showHeader ? (
        <Text textRole="footnote" className="px-1 font-t3-semibold text-foreground-muted">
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

      {activeChannels.length > 0 && visibleBots.length > 0 ? (
        <SegmentedControl
          selected={kindFilter}
          onSelect={setKindFilter}
          options={[
            { value: "all", label: gt`All` },
            { value: "channel", label: gt`Channels` },
            { value: "agent", label: gt`Bots` },
          ]}
        />
      ) : null}

      {pinnedItems.length > 0 ? (
        <View className="-mx-1 flex-row flex-wrap">
          {pinnedItems.map((item) => {
            const name = item.kind === "agent" ? item.bot.name : item.channel.name;
            const actions = buildChatActions(item.kind, item.id);
            const onPress = () => {
              if (item.kind === "channel") {
                push("SettingsOpenBotChannel", { environmentId, channelId: item.channel.id });
              } else {
                openBotChat(item.bot);
              }
            };
            return (
              <View key={`pin:${item.kind}:${item.id}`} className="w-1/4 px-1 py-1.5">
                <Menu
                  shouldOpenOnLongPress
                  title={name}
                  actions={toMenuActions(actions)}
                  onPressAction={({ nativeEvent }) => actions[Number(nativeEvent.event)]?.run()}
                >
                  <RowPressable
                    accessibilityRole="button"
                    accessibilityLabel={name}
                    onPress={onPress}
                    android_ripple={{ color: rippleStyle.backgroundColor }}
                    className="items-center rounded-2xl px-1 py-1.5"
                  >
                    <View className="relative size-[52px]">
                      {item.kind === "channel" ? (
                        <View className="size-[52px] overflow-hidden rounded-2xl">
                          <ChannelAvatar
                            environmentId={environmentId}
                            channel={item.channel}
                            bots={bots}
                            size={52}
                          />
                        </View>
                      ) : (
                        <MemberAvatar
                          environmentId={environmentId}
                          bots={bots}
                          id={item.bot.id}
                          name={item.bot.name}
                          size={52}
                        />
                      )}
                      {item.kind === "channel" ? (
                        <View className="absolute -bottom-0.5 -left-0.5 size-4 items-center justify-center rounded-md border border-screen bg-primary">
                          <Text textRole="micro" className="font-t3-bold text-primary-foreground">
                            #
                          </Text>
                        </View>
                      ) : null}
                      {item.kind === "channel" && item.unreadCount > 0 ? (
                        <View className="absolute -top-0.5 -right-0.5 min-w-5 items-center justify-center rounded-full border-2 border-screen bg-primary px-1 py-0.5">
                          <Text
                            textRole="micro"
                            className="font-t3-semibold text-primary-foreground tabular-nums"
                          >
                            {item.unreadCount > 99 ? "99+" : item.unreadCount}
                          </Text>
                        </View>
                      ) : item.unread ? (
                        <View className="absolute top-0 right-0 size-3.5 rounded-full border-2 border-screen bg-primary" />
                      ) : item.active ? (
                        <View className="absolute top-0 right-0 size-3.5 rounded-full border-2 border-screen bg-warning-foreground" />
                      ) : null}
                    </View>
                    <Text
                      textRole="caption"
                      className={cn(
                        "mt-1.5 text-center text-foreground",
                        item.unread ? "font-t3-semibold" : "font-t3-medium",
                      )}
                      numberOfLines={1}
                    >
                      {name}
                    </Text>
                  </RowPressable>
                </Menu>
              </View>
            );
          })}
        </View>
      ) : null}

      {attentionItems.length > 0 ||
      mobileBridgeRequests.length > 0 ||
      followUpsAttentionCount > 0 ? (
        <View className="gap-2">
          <RowPressable
            accessibilityRole="button"
            accessibilityState={{ expanded: attentionOpen }}
            onPress={() => setAttentionOpen((open) => !open)}
            className="flex-row items-center justify-between rounded-xl px-2 py-1"
          >
            <View className="flex-row items-center gap-2">
              <Text textRole="footnote" className="font-t3-semibold text-foreground-muted">
                <T>Needs you</T>
              </Text>
              <View className="min-w-5 items-center justify-center rounded-full bg-warning px-2 py-0.5">
                <Text
                  textRole="micro"
                  className="font-t3-semibold text-warning-foreground tabular-nums"
                >
                  {attentionItems.length + mobileBridgeRequests.length + followUpsAttentionCount}
                </Text>
              </View>
            </View>
            <SymbolView
              name={attentionOpen ? "chevron.down" : "chevron.right"}
              size={13}
              tintColorClassName="accent-foreground-muted"
              weight="semibold"
            />
          </RowPressable>

          {attentionOpen ? (
            <>
              <BotMobileBridgeCard environmentId={environmentId} compactMargin />
              {followUpsAttentionCount > 0 ? (
                <SettingsSection>
                  <ListRow
                    icon="bell.badge"
                    label={gt`Follow-ups & proactive offers`}
                    detail={String(followUpsAttentionCount)}
                    onPress={() => openSection("followUps")}
                  />
                </SettingsSection>
              ) : null}
              {attentionItems.length > 0 ? (
                <SettingsSection>
                  {attentionItems.map((entry, index) => {
                    const isLast = index === attentionItems.length - 1;
                    const onPress = () => {
                      if (entry.kind === "channel") {
                        push("SettingsOpenBotChannel", {
                          environmentId,
                          channelId: entry.channel.id,
                        });
                      } else if (entry.task && !reads.get(entry.bot.id)?.latest) {
                        openSection("tasks", entry.task.id);
                      } else {
                        openBotChat(entry.bot);
                      }
                    };
                    return (
                      <View key={entry.key}>
                        <RowPressable
                          accessibilityRole="button"
                          onPress={onPress}
                          android_ripple={{ color: rippleStyle.backgroundColor }}
                          unstable_pressDelay={Platform.OS === "android" ? 50 : undefined}
                          className="min-h-14 flex-row items-center gap-3 bg-grouped-card px-4 py-2.5"
                        >
                          {entry.kind === "channel" ? (
                            <View className="size-9 overflow-hidden rounded-xl">
                              <ChannelAvatar
                                environmentId={environmentId}
                                channel={entry.channel}
                                bots={bots}
                                size={36}
                              />
                            </View>
                          ) : (
                            <MemberAvatar
                              environmentId={environmentId}
                              bots={bots}
                              id={entry.bot.id}
                              name={entry.bot.name}
                              size={36}
                            />
                          )}
                          <View className="min-w-0 flex-1 gap-0.5">
                            <View className="flex-row items-center gap-1.5">
                              <Text
                                textRole="footnote"
                                className="shrink font-t3-semibold text-foreground"
                                numberOfLines={1}
                              >
                                {entry.kind === "channel"
                                  ? `# ${entry.channel.name}`
                                  : entry.bot.name}
                              </Text>
                              <View
                                className={cn(
                                  "rounded-md px-1.5 py-0.5",
                                  entry.kind === "channel" ? "bg-primary/10" : "bg-subtle",
                                )}
                              >
                                <Text
                                  textRole="micro"
                                  className={cn(
                                    "font-t3-medium",
                                    entry.kind === "channel"
                                      ? "text-primary-text"
                                      : "text-foreground-muted",
                                  )}
                                >
                                  {entry.kind === "channel" ? <T>Channel</T> : <T>Bot</T>}
                                </Text>
                              </View>
                            </View>
                            <Text
                              textRole="caption"
                              className={
                                entry.urgent ? "text-warning-foreground" : "text-foreground-muted"
                              }
                              numberOfLines={1}
                            >
                              {entry.subtitle}
                            </Text>
                          </View>
                          <View className="items-end gap-1 pl-1">
                            {entry.updatedAt.length > 0 ? (
                              <Text
                                textRole="caption"
                                className="text-foreground-tertiary tabular-nums"
                              >
                                <RelativeTime timestamp={entry.updatedAt} />
                              </Text>
                            ) : null}
                            {entry.kind === "channel" && entry.channel.unreadCount > 0 ? (
                              <View className="min-w-5 items-center justify-center rounded-full bg-primary px-1.5 py-0.5">
                                <Text
                                  textRole="micro"
                                  className="font-t3-semibold text-primary-foreground tabular-nums"
                                >
                                  {entry.channel.unreadCount > 99
                                    ? "99+"
                                    : entry.channel.unreadCount}
                                </Text>
                              </View>
                            ) : (
                              <View
                                className={cn(
                                  "size-2 rounded-full",
                                  entry.urgent ? "bg-warning-foreground" : "bg-primary",
                                )}
                              />
                            )}
                          </View>
                        </RowPressable>
                        {!isLast ? <View className="ml-16 border-b border-border-subtle" /> : null}
                      </View>
                    );
                  })}
                </SettingsSection>
              ) : null}
            </>
          ) : null}
        </View>
      ) : null}

      {unreadGroupItems.length > 0 ? (
        <SettingsSection title={gt`Unread`}>
          {unreadGroupItems.map((item, index) =>
            renderChatRow(item, index === unreadGroupItems.length - 1),
          )}
        </SettingsSection>
      ) : null}

      {visibleFolderGroups.map(({ folder, rows, unreadBadgeCount }) => {
        const closed = !isSearching && collapsed.includes(folder.id);
        const toggleFolder = () =>
          setCollapsed((keys) =>
            keys.includes(folder.id) ? keys.filter((id) => id !== folder.id) : [...keys, folder.id],
          );
        const folderActions = buildFolderActions(folder);

        const folderToggle = (
          <RowPressable
            accessibilityRole="button"
            accessibilityState={{ expanded: !closed }}
            onPress={toggleFolder}
            className="min-w-0 flex-1 flex-row items-center gap-2 rounded-xl px-2 py-1.5"
          >
            <SymbolView
              name={closed ? "chevron.right" : "chevron.down"}
              size={12}
              tintColorClassName="accent-foreground-muted"
              weight="semibold"
            />
            <SymbolView
              name={closed ? "folder" : "folder.fill"}
              size={15}
              tintColorClassName="accent-foreground-muted"
            />
            <Text
              textRole="footnote"
              className="shrink font-t3-semibold text-foreground-muted"
              numberOfLines={1}
            >
              {folder.name}
            </Text>
            <Text textRole="caption" className="text-foreground-tertiary tabular-nums">
              {rows.length}
            </Text>
            {closed && unreadBadgeCount > 0 ? (
              <View className="min-w-5 items-center justify-center rounded-full bg-primary px-1.5 py-0.5">
                <Text
                  textRole="micro"
                  className="font-t3-semibold text-primary-foreground tabular-nums"
                >
                  {unreadBadgeCount > 99 ? "99+" : unreadBadgeCount}
                </Text>
              </View>
            ) : null}
          </RowPressable>
        );

        return (
          <View
            key={folder.id}
            style={{ paddingLeft: folder.ancestors.length * 12 }}
            className="gap-1.5"
          >
            <View className="flex-row items-center justify-between gap-1">
              {folderActions.length > 0 ? (
                <Menu
                  shouldOpenOnLongPress
                  title={folder.name}
                  actions={toMenuActions(folderActions)}
                  onPressAction={({ nativeEvent }) =>
                    folderActions[Number(nativeEvent.event)]?.run()
                  }
                >
                  {folderToggle}
                </Menu>
              ) : (
                folderToggle
              )}
              {folderActions.length > 0 ? (
                <Menu
                  accessibilityLabel={folder.name}
                  accessibilityRole="button"
                  title={folder.name}
                  actions={toMenuActions(folderActions)}
                  onPressAction={({ nativeEvent }) =>
                    folderActions[Number(nativeEvent.event)]?.run()
                  }
                >
                  <View className="size-9 items-center justify-center">
                    <SymbolView
                      name="ellipsis"
                      size={16}
                      tintColorClassName="accent-foreground-muted"
                    />
                  </View>
                </Menu>
              ) : null}
            </View>
            {closed ? null : rows.length > 0 ? (
              <SettingsSection>
                {rows.map((row, index) =>
                  renderChatRow(row, index === rows.length - 1, { showFolderPin: true }),
                )}
              </SettingsSection>
            ) : (
              <SettingsSection>
                <View className="px-4 py-3">
                  <Text textRole="label" className="text-foreground-muted">
                    <T>Empty folder</T>
                  </Text>
                </View>
              </SettingsSection>
            )}
          </View>
        );
      })}

      {mainListItems.length > 0 ? (
        <SettingsSection
          title={
            visibleFolderGroups.length > 0 || unreadGroupItems.length > 0
              ? gt`Conversations`
              : undefined
          }
        >
          {mainListItems.map((item, index) =>
            renderChatRow(item, index === mainListItems.length - 1),
          )}
        </SettingsSection>
      ) : null}

      {!hasVisibleContent ? (
        isLoading ? (
          <View className="px-2 py-6">
            <Text textRole="footnote" className="text-center text-foreground-muted">
              <T>Loading bots and channels…</T>
            </Text>
          </View>
        ) : isSearching ? (
          <EmptyState
            variant="plain"
            title={gt`No matching bots or channels`}
            detail={gt`Try another name or search full message history below.`}
          />
        ) : (
          <View className="items-center gap-3 py-6">
            <EmptyState
              variant="plain"
              title={gt`No bots or channels yet`}
              detail={gt`Create a bot or channel to start chatting.`}
            />
            {canOperateBots || canOperateChannels ? (
              <View className="flex-row flex-wrap justify-center gap-2">
                {canOperateBots ? (
                  <Button
                    size="compact"
                    tone="primary"
                    icon="plus"
                    label={gt`New bot`}
                    onPress={() => push("SettingsOpenBotBot", { environmentId, botId: null })}
                  />
                ) : null}
                {canOperateChannels ? (
                  <Button
                    size="compact"
                    tone="secondary"
                    icon="plus"
                    label={gt`New channel`}
                    onPress={() =>
                      push("SettingsOpenBotChannelSettings", { environmentId, channelId: null })
                    }
                  />
                ) : null}
              </View>
            ) : null}
          </View>
        )
      ) : null}

      {isSearching ? (
        <SettingsSection>
          <ListRow
            icon="magnifyingglass"
            label={gt`Search messages for "${{ query }}"`}
            onPress={() => openSection("search")}
          />
        </SettingsSection>
      ) : null}

      {!isSearching && hasSecondaryDisclosures ? (
        <SettingsSection>
          {archivedChannels.length > 0 ? (
            <View>
              <RowPressable
                accessibilityRole="button"
                accessibilityState={{ expanded: showArchived }}
                onPress={() => setShowArchived((open) => !open)}
                android_ripple={{ color: rippleStyle.backgroundColor }}
                className="flex-row items-center justify-between bg-grouped-card px-4 py-3"
              >
                <View className="flex-row items-center gap-2.5">
                  <SymbolView
                    name="archivebox"
                    size={16}
                    tintColorClassName="accent-foreground-muted"
                  />
                  <Text textRole="footnote" className="text-foreground-muted">
                    <T>Archived channels</T>
                  </Text>
                </View>
                <View className="flex-row items-center gap-2">
                  <Text textRole="caption" className="text-foreground-tertiary tabular-nums">
                    {archivedChannels.length}
                  </Text>
                  <SymbolView
                    name={showArchived ? "chevron.down" : "chevron.right"}
                    size={13}
                    tintColorClassName="accent-foreground-muted"
                    weight="semibold"
                  />
                </View>
              </RowPressable>
              {showArchived
                ? archivedChannels.map((channel) => (
                    <View
                      key={channel.id}
                      className="flex-row items-center justify-between gap-2 border-t border-border-subtle bg-grouped-card px-4 py-2.5"
                    >
                      <RowPressable
                        accessibilityRole="button"
                        className="min-w-0 flex-1 py-1"
                        onPress={() =>
                          push("SettingsOpenBotChannel", { environmentId, channelId: channel.id })
                        }
                      >
                        <Text
                          textRole="footnote"
                          className="font-t3-medium text-foreground-muted"
                          numberOfLines={1}
                        >
                          #{channel.name}
                        </Text>
                      </RowPressable>
                      {canOperateChannels && canAdmin ? (
                        <View className="flex-row items-center gap-2">
                          <Button
                            size="compact"
                            tone="secondary"
                            label={gt`Restore`}
                            onPress={() => void handleRestoreChannel(channel)}
                          />
                          <Button
                            size="compact"
                            tone="danger"
                            label={gt`Delete`}
                            onPress={() => handleDeleteChannel(channel)}
                          />
                        </View>
                      ) : null}
                    </View>
                  ))
                : null}
              {hiddenBots.length > 0 || removedBots.length > 0 ? (
                <View className="ml-11 border-b border-border-subtle" />
              ) : null}
            </View>
          ) : null}

          {hiddenBots.length > 0 ? (
            <View>
              <RowPressable
                accessibilityRole="button"
                accessibilityState={{ expanded: showHidden }}
                onPress={() => setShowHidden((open) => !open)}
                android_ripple={{ color: rippleStyle.backgroundColor }}
                className="flex-row items-center justify-between bg-grouped-card px-4 py-3"
              >
                <View className="flex-row items-center gap-2.5">
                  <SymbolView
                    name="eye.slash"
                    size={16}
                    tintColorClassName="accent-foreground-muted"
                  />
                  <Text textRole="footnote" className="text-foreground-muted">
                    <T>Hidden bots</T>
                  </Text>
                </View>
                <View className="flex-row items-center gap-2">
                  <Text textRole="caption" className="text-foreground-tertiary tabular-nums">
                    {hiddenBots.length}
                  </Text>
                  <SymbolView
                    name={showHidden ? "chevron.down" : "chevron.right"}
                    size={13}
                    tintColorClassName="accent-foreground-muted"
                    weight="semibold"
                  />
                </View>
              </RowPressable>
              {showHidden
                ? hiddenBots.map((bot) => (
                    <View
                      key={bot.id}
                      className="flex-row items-center justify-between gap-2 border-t border-border-subtle bg-grouped-card px-4 py-2.5"
                    >
                      <RowPressable
                        accessibilityRole="button"
                        onPress={() => push("SettingsOpenBotBot", { environmentId, botId: bot.id })}
                        className="min-w-0 flex-1 flex-row items-center gap-3 py-0.5"
                      >
                        <MemberAvatar
                          environmentId={environmentId}
                          bots={bots}
                          id={bot.id}
                          name={bot.name}
                          size={32}
                        />
                        <Text
                          textRole="footnote"
                          numberOfLines={1}
                          className="min-w-0 flex-1 text-foreground-muted"
                        >
                          {bot.name}
                        </Text>
                      </RowPressable>
                      {canHide ? (
                        <Button
                          size="compact"
                          tone="secondary"
                          label={gt`Show`}
                          onPress={() =>
                            void setHidden({
                              environmentId,
                              input: { botId: bot.id, hidden: false },
                            })
                          }
                        />
                      ) : null}
                    </View>
                  ))
                : null}
              {removedBots.length > 0 ? (
                <View className="ml-11 border-b border-border-subtle" />
              ) : null}
            </View>
          ) : null}

          {removedBots.length > 0 ? (
            <View>
              <RowPressable
                accessibilityRole="button"
                accessibilityState={{ expanded: showRemoved }}
                onPress={() => setShowRemoved((open) => !open)}
                android_ripple={{ color: rippleStyle.backgroundColor }}
                className="flex-row items-center justify-between bg-grouped-card px-4 py-3"
              >
                <View className="flex-row items-center gap-2.5">
                  <SymbolView name="trash" size={16} tintColorClassName="accent-foreground-muted" />
                  <Text textRole="footnote" className="text-foreground-muted">
                    <T>Removed bots</T>
                  </Text>
                </View>
                <View className="flex-row items-center gap-2">
                  <Text textRole="caption" className="text-foreground-tertiary tabular-nums">
                    {removedBots.length}
                  </Text>
                  <SymbolView
                    name={showRemoved ? "chevron.down" : "chevron.right"}
                    size={13}
                    tintColorClassName="accent-foreground-muted"
                    weight="semibold"
                  />
                </View>
              </RowPressable>
              {showRemoved
                ? removedBots.map((bot) => (
                    <View
                      key={bot.id}
                      className="flex-row items-center justify-between gap-2 border-t border-border-subtle bg-grouped-card px-4 py-2.5"
                    >
                      <View className="min-w-0 flex-1">
                        <Text
                          textRole="footnote"
                          className="font-t3-medium text-foreground-muted"
                          numberOfLines={1}
                        >
                          {bot.name}
                        </Text>
                        <Text textRole="caption" className="text-foreground-tertiary">
                          {bot.title || gt`Removed`}
                        </Text>
                      </View>
                      {canOperateBots ? (
                        <Button
                          size="compact"
                          tone="secondary"
                          label={gt`Restore`}
                          onPress={() =>
                            void restoreBot({ environmentId, input: { botId: bot.id } }).then(
                              (outcome) => {
                                reportOpenBotFailure(gt`Could not restore bot`, outcome);
                              },
                            )
                          }
                        />
                      ) : null}
                    </View>
                  ))
                : null}
            </View>
          ) : null}
        </SettingsSection>
      ) : null}

      {!isSearching ? (
        <SettingsSection>
          <ListRow
            icon="square.grid.2x2"
            label={gt`Workspace & server settings`}
            onPress={onOpenTools}
          />
        </SettingsSection>
      ) : null}
    </View>
  );
}
