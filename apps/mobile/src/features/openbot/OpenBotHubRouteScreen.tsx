import { openBotMarketLink, type OpenBotMarketLink } from "@t3tools/shared/openbotLinks";
import { BotAgentTasks } from "./BotAgentTasks";
import { BotConversationSearch } from "./BotConversationSearch";
import { BotRemoteDesktop } from "./BotRemoteDesktop";
import { BotImport } from "./BotImport";
import { BotMarketplace } from "./BotMarketplace";
import { BotVault } from "./BotVault";
import { BotCrm } from "./BotCrm";
import { BotIntegrations } from "./BotIntegrations";
import { BotEmail } from "./BotEmail";
import { BotTransfer } from "./BotTransfer";
import { BotComputerUse } from "./BotComputerUse";
import { BotExtensions } from "./BotExtensions";
import { BotLibrary } from "./BotLibrary";
import { BotAdminPolicies } from "./BotAdminPolicies";
import { BotBrowserProfiles } from "./BotBrowserProfiles";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  openBotDirectThreads,
  openBotReadState,
} from "@t3tools/client-runtime/state/thread-status";
import { environmentThreadShells, threadEnvironment } from "../../state/threads";
import { MessageId, ThreadId, type OpenBotUnreadChange } from "@t3tools/contracts";
import { requestThreadMessageJump } from "../threads/threadMessageJump";
import { Menu } from "../../components/ui/Menu";
import {
  OPENBOT_FOLDER_LEVELS,
  openBotChannelIsUnread,
  openBotChannelReadAll,
  type OpenBotSidebarAction,
  type OpenBotBot,
  AuthAccessWriteScope,
} from "@t3tools/contracts";
import { useEnvironmentScope } from "../../state/session";
import { expandChatTagReferences } from "@t3tools/shared/chat-tag-references";
import {
  compareHiddenBots,
  duplicateOpenBotFolder,
  openBotFolderRows,
  openBotFolderMove,
  openBotFolderTargets,
  openBotChatMove,
  type OpenBotFolder,
  openBotPinOrder,
  sortChannels,
} from "@t3tools/shared/openbotChannelPresentation";
import { useAtomValue } from "@effect/atom-react";
import { StackActions, useNavigation, type StaticScreenProps } from "@react-navigation/native";
import type { OpenBotSidebarPin, OpenBotChannelSummary } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { T, useGT, Var } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { EmptyState } from "../../components/ui/EmptyState";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { cn } from "../../lib/cn";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { useSettingsEnvironmentMenu } from "../settings/components/SettingsEnvironmentFilterHeader";
import { SettingsScreen } from "../settings/components/SettingsScreen";
import { SettingsSection } from "../settings/components/SettingsSection";
import {
  useSettingsEnvironmentFilter,
  type SettingsTarget,
} from "../settings/settings-environment-filter";
import { reportOpenBotFailure } from "./openbotHelpers";
import { BotSchedule } from "./BotSchedule.tsx";
import { BotDashboard } from "./BotDashboard.tsx";
import { BotWorkflows } from "./BotWorkflows.tsx";
import { ChannelAvatar, MemberAvatar } from "./OpenBotAvatars";

export function OpenBotHubRouteScreen({
  route,
}: StaticScreenProps<{ openbot: string } | undefined>) {
  const gt = useGT();
  const environmentMenu = useSettingsEnvironmentMenu();
  const { selectedTargets } = useSettingsEnvironmentFilter();
  const preview = openBotMarketLink(route.params?.openbot);

  return (
    <SettingsScreen title={gt`Bots & channels`} menus={[environmentMenu]}>
      <ScrollView contentContainerClassName="gap-6 px-4 py-4">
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
            />
          ))
        )}
      </ScrollView>
    </SettingsScreen>
  );
}

function EnvironmentOpenBotSection({
  target,
  showHeader,
  preview,
}: {
  readonly target: SettingsTarget;
  readonly showHeader: boolean;
  readonly preview: OpenBotMarketLink | null;
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const environmentId = target.environmentId;
  const canAdmin = useEnvironmentScope(environmentId, AuthAccessWriteScope);
  const channelsResult = useAtomValue(
    serverEnvironment.openbotChannelsLive({ environmentId, input: {} }),
  );
  const botsResult = useAtomValue(serverEnvironment.openbotBotsLive({ environmentId, input: {} }));
  const canOperateBots = useAtomValue(
    serverEnvironment.createOpenBotBot.permissionAtom(environmentId),
  );
  const canOperateChannels = useAtomValue(
    serverEnvironment.saveOpenBotChannel.permissionAtom(environmentId),
  );
  const restoreChannel = useAtomCommand(serverEnvironment.restoreOpenBotChannel, {
    reportFailure: false,
  });
  const deleteChannel = useAtomCommand(serverEnvironment.deleteOpenBotChannel, {
    reportFailure: false,
  });
  const restoreBot = useAtomCommand(serverEnvironment.restoreOpenBotBot, { reportFailure: false });
  const [showArchived, setShowArchived] = useState(false);

  const pins = AsyncResult.getOrElse(
    useAtomValue(serverEnvironment.openbotSidebarPins({ environmentId, input: {} })),
    () => null,
  );
  const canPin = useAtomValue(
    serverEnvironment.changeOpenBotSidebarPin.permissionAtom(environmentId),
  );
  const changeOpenBotSidebarPin = useAtomCommand(serverEnvironment.changeOpenBotSidebarPin, {
    reportFailure: false,
  });
  const changeOpenBotSidebar = useAtomCommand(serverEnvironment.changeOpenBotSidebar, {
    reportFailure: false,
  });
  const createOpenBotBot = useAtomCommand(serverEnvironment.createOpenBotBot, {
    reportFailure: false,
  });
  const layout = AsyncResult.getOrElse(
    useAtomValue(serverEnvironment.openbotSidebarLayout({ environmentId, input: {} })),
    () => null,
  );
  const canEdit = useAtomValue(
    serverEnvironment.changeOpenBotSidebar.permissionAtom(environmentId),
  );
  const [collapsed, setCollapsed] = useState<readonly string[]>([]);
  type Action = { title: string; run: () => void; destructive?: boolean };
  const menu = (title: string, actions: Action[]) =>
    actions.length ? (
      <Menu
        accessibilityLabel={title}
        accessibilityRole="button"
        actions={actions.map(({ title, destructive }, i) => ({
          id: String(i),
          title,
          attributes: { destructive: !!destructive },
        }))}
        onPressAction={({ nativeEvent }) => actions[Number(nativeEvent.event)]?.run()}
      >
        <View className="size-11 items-center justify-center">
          <Text className="text-lg text-foreground-muted">•••</Text>
        </View>
      </Menu>
    ) : null;
  const mutate = async (input: OpenBotSidebarAction) => {
    const result = await changeOpenBotSidebar({ environmentId, input });
    if (result._tag == "Success") return result.value;
    reportOpenBotFailure(gt`Folders`, result);
    return null;
  };
  const channelList = AsyncResult.getOrElse(channelsResult, () => null);
  const botList = AsyncResult.getOrElse(botsResult, () => null);
  const { live: activeChannels, archived: archivedChannels } = sortChannels(
    channelList?.channels ?? [],
  );
  const bots = botList?.bots ?? [];
  const [showHidden, setShowHidden] = useState(false);
  const [focusedTask, setFocusedTask] = useState<{
    readonly id: string;
    readonly nonce: number;
  } | null>(null);
  const hiddenBots = bots.filter((bot) => bot.hiddenAt != null).sort(compareHiddenBots);
  const visibleBots = bots.filter((bot) => bot.hiddenAt == null);
  const removedBots = botList?.removed ?? [];

  const push = (name: string, params: Record<string, unknown>) => {
    navigation.dispatch(StackActions.push(name, params));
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

  const changeUnread = useAtomCommand(serverEnvironment.changeOpenBotUnread);
  const visit = useAtomCommand(threadEnvironment.visit);
  const markChannelRead = useAtomCommand(serverEnvironment.markOpenBotChannelRead);
  const canMarkChannel = useAtomValue(
    serverEnvironment.markOpenBotChannelRead.permissionAtom(environmentId),
  );
  const canMark = useAtomValue(serverEnvironment.changeOpenBotUnread.permissionAtom(environmentId));
  const markers = AsyncResult.getOrElse(
    useAtomValue(serverEnvironment.openbotUnread({ environmentId, input: {} })),
    () => [],
  );
  const directThreads = openBotDirectThreads(
    useAtomValue(environmentThreadShells.quietThreadShellsAtom),
  );
  const reads = new Map(
    visibleBots.map((bot) => {
      const dms = directThreads(environmentId, bot);
      return [bot.id, { ...openBotReadState(dms, bot.id, markers), latest: dms[0] }];
    }),
  );
  const mark = async (input: OpenBotUnreadChange) => {
    await changeUnread({ environmentId, input });
  };
  const groups = openBotFolderRows(layout, pins, visibleBots, activeChannels);
  const globalPins = openBotPinOrder(pins?.items ?? []);
  const folderPins = openBotPinOrder(pins?.folderItems ?? []);
  const mainBotIds = groups.bots
    .filter((bot) => !globalPins.has("agent", bot.id))
    .map((bot) => bot.id);
  const mainChannelIds = groups.channels
    .filter((channel) => !globalPins.has("channel", channel.id))
    .map((channel) => channel.id);
  const chatMenu = (
    kind: OpenBotSidebarPin["kind"],
    id: string,
    name: string,
    siblings?: readonly string[],
  ) => {
    const sectionId = layout?.agentAssignments[id];
    const actions: Action[] = [];
    const read = kind == "agent" ? reads.get(id) : undefined;
    if (canMark && read?.latest) {
      const threadId = read.latest.id;
      if (read.unread)
        actions.push({
          title: gt`Mark read`,
          run: async () => {
            for (const marker of read.marked)
              await mark({
                _tag: "read",
                botId: id,
                threadId: marker.threadId,
                token: marker.token,
                lastReadMessageId: marker.messageId,
              });
            for (const dm of read.unseen)
              await visit({ environmentId, input: { threadId: dm.id, visitedAt: dm.updatedAt } });
          },
        });
      else
        actions.push({
          title: gt`Mark unread`,
          run: () => void mark({ _tag: "unread", botId: id, threadId }),
        });
    }
    const channel = kind == "channel" ? activeChannels.find((item) => item.id == id) : undefined;
    if (canMarkChannel && channel) {
      const unread = openBotChannelIsUnread(channel);
      actions.push({
        title: unread ? gt`Mark read` : gt`Mark unread`,
        run: async () => {
          const input = unread
            ? openBotChannelReadAll(channel)
            : { channelId: id, markUnread: true as const };
          await markChannelRead({ environmentId, input });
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
        run: async () => {
          const result = await changeOpenBotSidebarPin({
            environmentId,
            input: { change: { _tag: "set", folder, item: { kind, id }, pinned: !pinned } },
          });
          reportOpenBotFailure(gt`Pin`, result);
        },
      });
    };
    if (pins && canPin) {
      addPin(false);
      if (sectionId && !globalPins.has(kind, id)) addPin(true);
    }
    if (layout && canEdit) {
      if (siblings && !globalPins.has(kind, id))
        for (const dir of ["up", "down"] as const) {
          const input = openBotChatMove(siblings, id, sectionId ?? null, dir);
          if (input)
            actions.push({
              title: dir == "up" ? gt`Move up` : gt`Move down`,
              run: () => void mutate(input),
            });
        }
      if (sectionId)
        actions.push({
          title: gt`Remove from folder`,
          run: () => void mutate({ type: "assign", agentId: id, sectionId: null }),
        });
      for (const target of groups.folders) {
        if (target.id != sectionId)
          actions.push({
            title: gt`Move to` + " · " + target.path,
            run: () => void mutate({ type: "assign", agentId: id, sectionId: target.id }),
          });
      }
    }
    return menu(name, actions);
  };
  const editName = async (folder?: OpenBotFolder, parentId?: string) => {
    const options = {
      title: folder ? gt`Rename folder` : gt`New folder`,
      initialValue: folder?.name ?? "",
      confirmText: gt`Save`,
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
    Dialog.prompt({ ...options, onConfirm: save });
  };
  const removeFolder = async (folder: OpenBotFolder) => {
    const remove = () => void mutate({ type: "delete", sectionId: folder.id });
    Dialog.confirm({
      title: gt`Delete folder`,
      message: folder.path,
      confirmText: gt`Delete`,
      destructive: true,
      onConfirm: remove,
    });
  };
  const folderMenu = (folder: OpenBotFolder) => {
    if (!layout || !canEdit) return null;
    const actions: Action[] = [{ title: gt`Rename folder`, run: () => void editName(folder) }];
    if (folder.ancestors.length + 1 < OPENBOT_FOLDER_LEVELS)
      actions.push({ title: gt`New folder`, run: () => void editName(undefined, folder.id) });
    for (const direction of ["up", "down"] as const) {
      const input = openBotFolderMove(groups.folders, folder, direction);
      if (input)
        actions.push({
          title: direction == "up" ? gt`Move up` : gt`Move down`,
          run: () => void mutate(input),
        });
    }
    const nest = (parentId: string | null) =>
      void mutate({ type: "nest", sectionId: folder.id, parentId, beforeSectionId: null });
    if (folder.parentId) actions.push({ title: gt`Remove from folder`, run: () => nest(null) });
    for (const target of openBotFolderTargets(groups.folders, folder)) {
      actions.push({ title: gt`Move to` + " · " + target.path, run: () => nest(target.id) });
    }
    if (canOperateBots)
      actions.push({
        title: gt`Duplicate folder`,
        run: () =>
          void duplicateOpenBotFolder(
            folder,
            layout,
            bots,
            mutate,
            async (source, name, sectionId) => {
              const result = await createOpenBotBot({
                environmentId,
                input: { name, sectionId, copyFromBotId: source.id },
              });
              if (result._tag == "Success") return result.value;
              reportOpenBotFailure(gt`Could not create bot`, result);
              return null;
            },
          ),
      });
    actions.push({
      title: gt`Delete folder`,
      destructive: true,
      run: () => void removeFolder(folder),
    });
    return menu(folder.name, actions);
  };
  const channelRow = (channel: OpenBotChannelSummary, siblings?: readonly string[]) => (
    <View key={channel.id} className="flex-row items-center border-b border-border-subtle pr-4">
      <Pressable
        accessibilityRole="button"
        onPress={() => push("SettingsOpenBotChannel", { environmentId, channelId: channel.id })}
        className="flex-1 flex-row items-center gap-3 px-4 py-3 active:bg-subtle"
      >
        <ChannelAvatar environmentId={environmentId} channel={channel} bots={bots} />
        <View className="min-w-0 flex-1 gap-0.5">
          <View className="flex-1 flex-row items-center gap-2">
            <Text className="font-t3-medium text-base text-foreground" numberOfLines={1}>
              {channel.name}
            </Text>
            {channel.activeTasks > 0 ? (
              <Text className="font-t3-medium text-xs text-primary">
                <T>Working</T>
              </Text>
            ) : null}
          </View>
          <Text className="text-xs text-foreground-muted" numberOfLines={1}>
            {channel.lastMessage?.text
              ? expandChatTagReferences(channel.lastMessage.text)
              : channel.title || gt`No messages yet`}
          </Text>
        </View>
        {channel.unreadCount > 0 ? (
          <View className="min-w-6 items-center justify-center rounded-full bg-primary px-1.5 py-0.5">
            <Text className="font-t3-semibold text-xs text-primary-foreground">
              {channel.unreadCount}
            </Text>
          </View>
        ) : channel.manualUnreadToken !== undefined ? (
          <View className="size-2 rounded-full bg-primary" />
        ) : null}
      </Pressable>
      {chatMenu("channel", channel.id, channel.name, siblings)}
    </View>
  );
  const botRow = (bot: OpenBotBot, siblings?: readonly string[]) => (
    <View key={bot.id} className="flex-row items-center border-b border-border-subtle pr-4">
      <Pressable
        accessibilityRole="button"
        onPress={() => push("SettingsOpenBotBot", { environmentId, botId: bot.id })}
        className="flex-1 flex-row items-center justify-between gap-3 px-4 py-3 active:bg-subtle"
      >
        <MemberAvatar
          environmentId={environmentId}
          bots={bots}
          id={bot.id}
          name={bot.name}
          size={36}
        />
        <View className="min-w-0 flex-1 gap-0.5">
          <View className="flex-row items-baseline gap-2">
            <Text className="font-t3-medium text-base text-foreground" numberOfLines={1}>
              {reads.get(bot.id)?.unread ? "● " : ""}
              {bot.name}
            </Text>
            {bot.title.length > 0 ? (
              <Text className="min-w-0 flex-1 text-xs text-foreground-muted" numberOfLines={1}>
                {bot.title}
              </Text>
            ) : null}
          </View>
          <Text className="text-xs text-foreground-muted" numberOfLines={1}>
            {bot.modelSelection?.model ?? gt`Default model`} · {bot.runtimeMode}
          </Text>
        </View>
        <Text className={cn("text-xs text-primary-text")}>
          <T>Edit</T>
        </Text>
      </Pressable>
      {chatMenu("agent", bot.id, bot.name, siblings)}
    </View>
  );
  return (
    <View className="gap-5">
      {showHeader ? (
        <Text className="px-1 font-t3-semibold text-sm text-foreground-muted">{target.label}</Text>
      ) : null}

      {preview ? (
        <BotMarketplace
          key={preview.link}
          environmentId={environmentId}
          botId={null}
          modelSelection={null}
          incoming={{ preview, bots, autoOpen: !showHeader }}
        />
      ) : null}
      <BotDashboard environmentId={environmentId} bots={bots} menu={menu} />
      <BotWorkflows
        environmentId={environmentId}
        bots={bots}
        channels={activeChannels}
        menu={menu}
      />
      <BotSchedule
        environmentId={environmentId}
        bots={bots}
        channels={channelList?.channels ?? []}
        menu={menu}
      />
      <BotVault environmentId={environmentId} />
      <BotCrm environmentId={environmentId} />
      <BotIntegrations environmentId={environmentId} />
      <BotEmail environmentId={environmentId} />
      <BotTransfer environmentId={environmentId} />
      <BotComputerUse environmentId={environmentId} />
      <BotLibrary environmentId={environmentId} />
      <BotAdminPolicies
        environmentId={environmentId}
        bots={bots}
        channels={channelList?.channels ?? []}
      />
      <BotExtensions environmentId={environmentId} />
      {groups.folders.length > 0 || (layout && canEdit) ? (
        <SettingsSection title={gt`Folders`}>
          {groups.groups.map(({ folder, rows }) => {
            if (folder.ancestors.some((id) => collapsed.includes(id))) return null;
            const closed = collapsed.includes(folder.id);
            const toggle = () =>
              setCollapsed((keys) =>
                keys.includes(folder.id)
                  ? keys.filter((id) => id != folder.id)
                  : [...keys, folder.id],
              );
            const label = (closed ? "▸ " : "▾ ") + folder.name + " (" + rows.length + ")";
            return (
              <View key={folder.id} style={{ paddingLeft: folder.ancestors.length * 12 }}>
                <View className="flex-row items-center pl-4 pr-2">
                  <View className="min-w-0 flex-1">
                    <Pressable
                      accessibilityRole="button"
                      accessibilityState={{ expanded: !closed }}
                      onPress={toggle}
                      className="py-3"
                    >
                      <Text numberOfLines={1} className="font-t3-semibold text-sm text-foreground">
                        {label}
                      </Text>
                    </Pressable>
                  </View>
                  {folderMenu(folder)}
                </View>
                {closed
                  ? null
                  : rows.map((row) =>
                      row.kind == "agent"
                        ? botRow(row.bot, row.siblings)
                        : channelRow(row.channel, row.siblings),
                    )}
              </View>
            );
          })}
          {layout && canEdit ? (
            <View className="px-4 py-3">
              <Button
                size="compact"
                tone="secondary"
                icon="plus"
                label={gt`New folder`}
                onPress={() => void editName()}
              />
            </View>
          ) : null}
        </SettingsSection>
      ) : null}
      <SettingsSection title={gt`Channels`}>
        {activeChannels.length === 0 ? (
          <View className="px-4 py-3">
            <Text className="text-sm text-foreground-muted">
              {channelList === null ? gt`Loading channels…` : gt`No channels yet.`}
            </Text>
          </View>
        ) : (
          groups.channels.map((item) => channelRow(item, mainChannelIds))
        )}
        {canOperateChannels ? (
          <View className="px-4 py-3">
            <Button
              size="compact"
              tone="secondary"
              icon="plus"
              label={gt`New channel`}
              onPress={() =>
                push("SettingsOpenBotChannelSettings", { environmentId, channelId: null })
              }
            />
          </View>
        ) : null}
      </SettingsSection>

      {archivedChannels.length > 0 ? (
        <SettingsSection title={gt`Archived channels`}>
          <Pressable
            accessibilityRole="button"
            onPress={() => setShowArchived((open) => !open)}
            className="flex-row items-center justify-between px-4 py-3 active:bg-subtle"
          >
            <Text className="text-sm text-foreground-muted">
              <T>
                <Var>{archivedChannels.length}</Var> archived
              </T>
            </Text>
            <Text className="font-t3-medium text-xs text-primary-text">
              {showArchived ? gt`Hide` : gt`Show`}
            </Text>
          </Pressable>
          {showArchived
            ? archivedChannels.map((channel) => (
                <View
                  key={channel.id}
                  className="flex-row items-center justify-between gap-2 border-t border-border-subtle px-4 py-3"
                >
                  <Pressable
                    className="min-w-0 flex-1"
                    onPress={() =>
                      push("SettingsOpenBotChannel", { environmentId, channelId: channel.id })
                    }
                  >
                    <Text
                      className="font-t3-medium text-sm text-foreground-muted"
                      numberOfLines={1}
                    >
                      #{channel.name}
                    </Text>
                  </Pressable>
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
        </SettingsSection>
      ) : null}

      <SettingsSection title={gt`Bots`}>
        {bots.length === 0 ? (
          <View className="px-4 py-3">
            <Text className="text-sm text-foreground-muted">
              {botList === null ? gt`Loading bots…` : gt`No bots yet.`}
            </Text>
          </View>
        ) : (
          groups.bots.map((item) => botRow(item, mainBotIds))
        )}
        {hiddenBots.length > 0 ? (
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded: showHidden }}
            onPress={() => setShowHidden((expanded) => !expanded)}
            className="flex-row items-center justify-between px-4 py-3 active:bg-subtle"
          >
            <Text className="text-sm text-foreground-muted">
              {gt`Hidden bots`} ({hiddenBots.length})
            </Text>
            <Text className="text-xs text-primary-text">{showHidden ? gt`Hide` : gt`Show`}</Text>
          </Pressable>
        ) : null}
        {showHidden
          ? hiddenBots.map((bot) => (
              <Pressable
                key={bot.id}
                accessibilityRole="button"
                onPress={() => push("SettingsOpenBotBot", { environmentId, botId: bot.id })}
                className="flex-row items-center gap-3 px-4 py-3 active:bg-subtle"
              >
                <MemberAvatar
                  environmentId={environmentId}
                  bots={bots}
                  id={bot.id}
                  name={bot.name}
                  size={36}
                />
                <Text numberOfLines={1} className="flex-1 text-sm text-foreground-muted">
                  {bot.name}
                </Text>
                <Text className="text-xs text-primary-text">
                  <T>Edit</T>
                </Text>
              </Pressable>
            ))
          : null}
        {removedBots.map((bot) => (
          <View
            key={bot.id}
            className="flex-row items-center justify-between gap-2 border-b border-border-subtle px-4 py-3"
          >
            <View className="min-w-0 flex-1">
              <Text className="font-t3-medium text-sm text-foreground-muted" numberOfLines={1}>
                {bot.name}
              </Text>
              <Text className="text-xs text-foreground-muted">
                <T>Removed</T>
              </Text>
            </View>
            {canOperateBots ? (
              <Button
                size="compact"
                tone="secondary"
                label={gt`Restore`}
                onPress={() =>
                  void restoreBot({ environmentId, input: { botId: bot.id } }).then((outcome) => {
                    reportOpenBotFailure(gt`Could not restore bot`, outcome);
                  })
                }
              />
            ) : null}
          </View>
        ))}
        {canOperateBots ? (
          <View className="px-4 py-3">
            <Button
              size="compact"
              tone="secondary"
              icon="plus"
              label={gt`New bot`}
              onPress={() => push("SettingsOpenBotBot", { environmentId, botId: null })}
            />
          </View>
        ) : null}
      </SettingsSection>
      <BotConversationSearch
        environmentId={environmentId}
        bots={bots}
        openChannel={(channelId) => push("SettingsOpenBotChannel", { environmentId, channelId })}
        openDm={(hit) => {
          const threadId = ThreadId.make(hit.conversationId);
          if (hit.messageId) {
            requestThreadMessageJump(
              scopedThreadKey({ environmentId, threadId }),
              MessageId.make(hit.messageId),
            );
          }
          push("Thread", { environmentId, threadId });
        }}
        openTask={(taskId) => {
          setFocusedTask((prev) => ({ id: taskId, nonce: (prev?.nonce ?? 0) + 1 }));
        }}
      />
      <BotAgentTasks
        environmentId={environmentId}
        bots={bots}
        focusTaskId={focusedTask?.id ?? null}
        focusNonce={focusedTask?.nonce ?? 0}
      />
      <BotRemoteDesktop environmentId={environmentId} />
      <BotBrowserProfiles environmentId={environmentId} bots={bots} />
      <BotImport
        key={environmentId}
        environmentId={environmentId}
        openBot={(botId) => push("SettingsOpenBotBot", { environmentId, botId })}
      />
    </View>
  );
}
