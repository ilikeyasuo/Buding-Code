import { openBotMarketLink, type OpenBotMarketLink } from "@t3tools/shared/openbotLinks";
import { BotMarketplace } from "./BotMarketplace.tsx";
import {
  openBotDirectThreads,
  openBotReadState,
} from "@t3tools/client-runtime/state/thread-status";
import { environmentThreadShells, threadEnvironment } from "../../state/threads.ts";
import { type OpenBotUnreadChange } from "@t3tools/contracts";
import { MenuOverlay } from "../../ui/MenuButton.tsx";
import { prompt } from "../../ui/uikit.ts";
import {
  OPENBOT_FOLDER_LEVELS,
  openBotChannelIsUnread,
  openBotChannelReadAll,
  type OpenBotSidebarAction,
  type OpenBotBot,
  AuthAccessWriteScope,
} from "@t3tools/contracts";
import { useEnvironmentScope } from "../../state/server.ts";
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
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { OpenBotSidebarPin, OpenBotChannelSummary } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { msg } from "gt-i18n";
import { useState } from "react";
import { useNavigation, useRoute, type StackNavigationProp } from "nitro-ui-navigation";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { openAppLink } from "../../navigation/rootNavigation.ts";
import type { SettingsRoutes } from "../../routes.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { Button } from "../../ui/Button.tsx";
import { GroupedRow, GroupedSection } from "../../ui/Grouped.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { confirmAlert } from "../../ui/uikit.ts";
import { Note, SettingsPage } from "../settings/controls.tsx";
import { settingsTargetsAtom, type SettingsTarget } from "../settings/EnvironmentPicker.tsx";
import { ChannelAvatar, MemberAvatar } from "./OpenBotAvatars.tsx";
import {
  OPENBOT_HUB_SECTION_GROUPS,
  type OpenBotHubSection,
  type OpenBotHubSectionItem,
} from "./OpenBotSectionScreen.tsx";
import { reportOpenBotFailure } from "./openbotHelpers.ts";

const PINNED_COLUMNS = 4;

const WORKSPACE_TOOL_SECTION_IDS: readonly OpenBotHubSection[] = [
  "search",
  "tasks",
  "dashboard",
  "workflows",
  "schedule",
  "library",
  "marketplace",
  "remoteDesktop",
  "email",
  "crm",
];

const SERVER_SETTING_SECTION_IDS: readonly OpenBotHubSection[] = [
  "policies",
  "integrations",
  "vault",
  "browserProfiles",
  "computerUse",
  "extensions",
  "transfer",
];

const SECTION_ITEM_BY_ID = new Map<OpenBotHubSection, OpenBotHubSectionItem>(
  OPENBOT_HUB_SECTION_GROUPS.flatMap((group) => group.items.map((item) => [item.id, item])),
);

const HUB_SECTION_GROUPS = [
  {
    id: "workspace-tools",
    title: msg("Workspace tools"),
    items: WORKSPACE_TOOL_SECTION_IDS.flatMap((id) => {
      const item = SECTION_ITEM_BY_ID.get(id);
      return item ? [item] : [];
    }),
  },
  {
    id: "server-settings",
    title: msg("Server settings"),
    items: SERVER_SETTING_SECTION_IDS.flatMap((id) => {
      const item = SECTION_ITEM_BY_ID.get(id);
      return item ? [item] : [];
    }),
  },
] as const;

type Navigation = StackNavigationProp<SettingsRoutes>;

export function OpenBotScreen() {
  const m = useMessages();
  const targets = useAtomValue(settingsTargetsAtom);
  const params = useRoute().params as SettingsRoutes["OpenBot"];
  const preview = openBotMarketLink(params?.openbot);

  return (
    <SettingsPage>
      {targets.length === 0 ? (
        <Note>{m(msg("Connect an environment to manage its bots and channels."))}</Note>
      ) : (
        targets.map((target) => (
          <EnvironmentOpenBotSection
            key={target.environmentId}
            target={target}
            preview={preview}
            showHeader={targets.length > 1}
          />
        ))
      )}
    </SettingsPage>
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
  const m = useMessages();
  const theme = useTheme();
  const navigation = useNavigation<Navigation>();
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
  const [showArchived, setShowArchived] = useState(false);

  const pins = AsyncResult.getOrElse(
    useAtomValue(serverEnvironment.openbotSidebarPins({ environmentId, input: {} })),
    () => null,
  );
  const canPin = useAtomValue(
    serverEnvironment.changeOpenBotSidebarPin.permissionAtom(environmentId),
  );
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
      <View layout={{ width: 44, height: 44, alignItems: "center", justifyContent: "center" }}>
        <Text fontSize={19} color={theme.secondary}>
          •••
        </Text>
        <MenuOverlay
          accessibilityTitle={title}
          items={actions.map(({ title, destructive }, i) => ({
            id: String(i),
            title,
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
    if (result._tag == "Success") return result.value;
    reportOpenBotFailure(m(msg("Folders")), result, m);
    return null;
  };
  const channelList = AsyncResult.getOrElse(channelsResult, () => null);
  const botList = AsyncResult.getOrElse(botsResult, () => null);
  const { live: activeChannels, archived: archivedChannels } = sortChannels(
    channelList?.channels ?? [],
  );
  const bots = botList?.bots ?? [];
  const [showHidden, setShowHidden] = useState(false);
  const hiddenBots = bots.filter((bot) => bot.hiddenAt != null).sort(compareHiddenBots);
  const visibleBots = bots.filter((bot) => bot.hiddenAt == null);
  const removedBots = botList?.removed ?? [];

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
    const result = await runAtomCommand(appAtomRegistry, serverEnvironment.changeOpenBotUnread, {
      environmentId,
      input,
    });
    reportOpenBotFailure(m(msg("Could not update the message.")), result, m);
  };
  const groups = openBotFolderRows(layout, pins, visibleBots, activeChannels);
  const globalPins = openBotPinOrder(pins?.items ?? []);
  const folderPins = openBotPinOrder(pins?.folderItems ?? []);
  const unpinnedBots = groups.bots.filter((bot) => !globalPins.has("agent", bot.id));
  const unpinnedChannels = groups.channels.filter(
    (channel) => !globalPins.has("channel", channel.id),
  );
  const mainBotIds = unpinnedBots.map((bot) => bot.id);
  const mainChannelIds = unpinnedChannels.map((channel) => channel.id);
  const botById = new Map(visibleBots.map((bot) => [bot.id, bot]));
  const channelById = new Map(activeChannels.map((channel) => [channel.id, channel]));
  const pinnedEntries: Array<
    | { readonly kind: "agent"; readonly bot: OpenBotBot }
    | { readonly kind: "channel"; readonly channel: OpenBotChannelSummary }
  > = [];
  for (const item of pins?.items ?? []) {
    if (item.kind === "agent") {
      const bot = botById.get(item.id);
      if (bot) pinnedEntries.push({ kind: "agent", bot });
    } else {
      const channel = channelById.get(item.id);
      if (channel) pinnedEntries.push({ kind: "channel", channel });
    }
  }
  const pinnedRows: Array<typeof pinnedEntries> = [];
  for (let index = 0; index < pinnedEntries.length; index += PINNED_COLUMNS) {
    pinnedRows.push(pinnedEntries.slice(index, index + PINNED_COLUMNS));
  }
  const openBot = (bot: OpenBotBot) => {
    const latestDm = reads.get(bot.id)?.latest;
    if (latestDm) {
      openAppLink({ kind: "thread", environmentId, threadId: latestDm.id });
      return;
    }
    navigation.push("OpenBotBot", { environmentId, botId: bot.id });
  };
  const chatMenu = (
    kind: OpenBotSidebarPin["kind"],
    id: string,
    name: string,
    siblings?: readonly string[],
  ) => {
    const sectionId = layout?.agentAssignments[id];
    const actions: Action[] = [];
    if (kind === "agent") {
      actions.push({
        title: m(msg("Bot settings")),
        run: () => navigation.push("OpenBotBot", { environmentId, botId: id }),
      });
    } else {
      actions.push({
        title: m(msg("Channel settings")),
        run: () => navigation.push("OpenBotChannelSettings", { environmentId, channelId: id }),
      });
    }
    const read = kind == "agent" ? reads.get(id) : undefined;
    if (canMark && read?.latest) {
      const threadId = read.latest.id;
      if (read.unread)
        actions.push({
          title: m(msg("Mark read")),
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
              await runAtomCommand(appAtomRegistry, threadEnvironment.visit, {
                environmentId,
                input: { threadId: dm.id, visitedAt: dm.updatedAt },
              });
          },
        });
      else
        actions.push({
          title: m(msg("Mark unread")),
          run: () => void mark({ _tag: "unread", botId: id, threadId }),
        });
    }
    const channel = kind == "channel" ? activeChannels.find((item) => item.id == id) : undefined;
    if (canMarkChannel && channel) {
      const unread = openBotChannelIsUnread(channel);
      actions.push({
        title: unread ? m(msg("Mark read")) : m(msg("Mark unread")),
        run: async () => {
          const input = unread
            ? openBotChannelReadAll(channel)
            : { channelId: id, markUnread: true as const };
          const result = await runAtomCommand(
            appAtomRegistry,
            serverEnvironment.markOpenBotChannelRead,
            { environmentId, input },
          );
          reportOpenBotFailure(m(msg("Could not update the message.")), result, m);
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
        run: async () => {
          const result = await runAtomCommand(
            appAtomRegistry,
            serverEnvironment.changeOpenBotSidebarPin,
            {
              environmentId,
              input: { change: { _tag: "set", folder, item: { kind, id }, pinned: !pinned } },
            },
          );
          reportOpenBotFailure(m(msg("Pin")), result, m);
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
              title: dir == "up" ? m(msg("Move up")) : m(msg("Move down")),
              run: () => void mutate(input),
            });
        }
      if (sectionId)
        actions.push({
          title: m(msg("Remove from folder")),
          run: () => void mutate({ type: "assign", agentId: id, sectionId: null }),
        });
      for (const target of groups.folders) {
        if (target.id != sectionId)
          actions.push({
            title: m(msg("Move to")) + " · " + target.path,
            run: () => void mutate({ type: "assign", agentId: id, sectionId: target.id }),
          });
      }
    }
    return menu(name, actions);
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
    const remove = () => void mutate({ type: "delete", sectionId: folder.id });
    if (
      await confirmAlert({
        title: m(msg("Delete folder")),
        message: folder.path,
        confirmTitle: m(msg("Delete")),
        destructive: true,
      })
    )
      remove();
  };
  const folderMenu = (folder: OpenBotFolder) => {
    if (!layout || !canEdit) return null;
    const actions: Action[] = [
      { title: m(msg("Rename folder")), run: () => void editName(folder) },
    ];
    if (folder.ancestors.length + 1 < OPENBOT_FOLDER_LEVELS)
      actions.push({ title: m(msg("New folder")), run: () => void editName(undefined, folder.id) });
    for (const direction of ["up", "down"] as const) {
      const input = openBotFolderMove(groups.folders, folder, direction);
      if (input)
        actions.push({
          title: direction == "up" ? m(msg("Move up")) : m(msg("Move down")),
          run: () => void mutate(input),
        });
    }
    const nest = (parentId: string | null) =>
      void mutate({ type: "nest", sectionId: folder.id, parentId, beforeSectionId: null });
    if (folder.parentId)
      actions.push({ title: m(msg("Remove from folder")), run: () => nest(null) });
    for (const target of openBotFolderTargets(groups.folders, folder)) {
      actions.push({ title: m(msg("Move to")) + " · " + target.path, run: () => nest(target.id) });
    }
    if (canOperateBots)
      actions.push({
        title: m(msg("Duplicate folder")),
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
              if (result._tag == "Success") return result.value;
              reportOpenBotFailure(m(msg("Could not create bot")), result, m);
              return null;
            },
          ),
      });
    actions.push({
      title: m(msg("Delete folder")),
      destructive: true,
      run: () => void removeFolder(folder),
    });
    return menu(folder.name, actions);
  };
  const channelRow = (channel: OpenBotChannelSummary, siblings?: readonly string[]) => (
    <View
      key={channel.id}
      layout={{ flexDirection: "row", alignItems: "center", paddingRight: 14 }}
    >
      <Pressable
        layout={{ flex: 1 }}
        onPress={() => navigation.push("OpenBotChannel", { environmentId, channelId: channel.id })}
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
                {String(channel.unreadCount)}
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
      {chatMenu("channel", channel.id, channel.name, siblings)}
    </View>
  );
  const botRow = (bot: OpenBotBot, siblings?: readonly string[]) => {
    const read = reads.get(bot.id);
    const hasUnread = Boolean(read?.unread);
    return (
      <View key={bot.id} layout={{ flexDirection: "row", alignItems: "center", paddingRight: 14 }}>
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
              <Text fontSize={16} fontWeight="medium" color={theme.foreground} numberOfLines={1}>
                {bot.title.length > 0 ? `${bot.name} · ${bot.title}` : bot.name}
              </Text>
              <Text fontSize={13} color={theme.secondary} numberOfLines={1}>
                {read?.latest?.title
                  ? read.latest.title
                  : `${bot.modelSelection?.model ?? m(msg("Default model"))} · ${bot.runtimeMode}`}
              </Text>
            </View>
            {hasUnread ? (
              <View
                layout={{ width: 8, height: 8 }}
                style={{ background: theme.primary, cornerRadius: 4 }}
              />
            ) : null}
          </View>
        </Pressable>
        {chatMenu("agent", bot.id, bot.name, siblings)}
      </View>
    );
  };
  return (
    <View layout={{ gap: 20 }}>
      {showHeader ? (
        <Text fontSize={14} fontWeight="semibold" color={theme.secondary}>
          {target.label}
        </Text>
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
              const rowKey = row
                .map((entry) =>
                  entry.kind === "agent" ? `agent:${entry.bot.id}` : `channel:${entry.channel.id}`,
                )
                .join("|");
              const padSlots = ["pad-1", "pad-2", "pad-3"].slice(0, PINNED_COLUMNS - row.length);
              return (
                <View key={rowKey} layout={{ flexDirection: "row", gap: 4 }}>
                  {row.map((entry) => {
                    if (entry.kind === "channel") {
                      const { channel } = entry;
                      const showCount = channel.unreadCount > 0;
                      const showDot = !showCount && channel.manualUnreadToken !== undefined;
                      return (
                        <Pressable
                          key={`channel:${channel.id}`}
                          layout={{
                            flex: 1,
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
                            {channel.members.length > 0 ? (
                              <View
                                layout={{
                                  position: "absolute",
                                  bottom: 0,
                                  right: 0,
                                  flexDirection: "row",
                                  alignItems: "center",
                                  gap: 2,
                                  paddingLeft: 4,
                                  paddingRight: 4,
                                  height: 16,
                                  borderWidth: 1,
                                }}
                                style={{
                                  background: theme.groupedCard,
                                  borderColor: theme.border,
                                  cornerRadius: 8,
                                }}
                              >
                                <Icon name="person.2" size={9} color={theme.secondary} />
                                <Text fontSize={10} fontWeight="semibold" color={theme.secondary}>
                                  {String(channel.members.length)}
                                </Text>
                              </View>
                            ) : null}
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
                                  {channel.unreadCount > 99 ? "99+" : String(channel.unreadCount)}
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
                      );
                    }
                    const { bot } = entry;
                    const hasUnread = Boolean(reads.get(bot.id)?.unread);
                    return (
                      <Pressable
                        key={`agent:${bot.id}`}
                        layout={{
                          flex: 1,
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
                          {hasUnread ? (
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
      {groups.folders.length > 0 ? (
        <GroupedSection title={m(msg("Folders"))}>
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
                      <View layout={{ paddingTop: 12, paddingBottom: 12 }}>
                        <Text
                          fontSize={15}
                          fontWeight="semibold"
                          color={theme.foreground}
                          numberOfLines={1}
                        >
                          {label}
                        </Text>
                      </View>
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
      <GroupedSection title={m(msg("Channels"))}>
        {activeChannels.length === 0 ? (
          <View layout={{ paddingLeft: 18, paddingRight: 18, paddingTop: 12, paddingBottom: 12 }}>
            <Text fontSize={15} color={theme.secondary}>
              {channelList === null ? m(msg("Loading channels…")) : m(msg("No channels yet."))}
            </Text>
          </View>
        ) : (
          unpinnedChannels.map((item) => channelRow(item, mainChannelIds))
        )}
        {canOperateChannels ? (
          <View layout={{ paddingLeft: 18, paddingRight: 18, paddingTop: 10, paddingBottom: 12 }}>
            <Button
              compact
              tone="secondary"
              icon="plus"
              label={m(msg("New channel"))}
              onPress={() =>
                navigation.push("OpenBotChannelSettings", { environmentId, channelId: null })
              }
            />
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

      <GroupedSection title={m(msg("Bots"))}>
        {bots.length === 0 ? (
          <View layout={{ paddingLeft: 18, paddingRight: 18, paddingTop: 12, paddingBottom: 12 }}>
            <Text fontSize={15} color={theme.secondary}>
              {botList === null ? m(msg("Loading bots…")) : m(msg("No bots yet."))}
            </Text>
          </View>
        ) : (
          unpinnedBots.map((item) => botRow(item, mainBotIds))
        )}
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
              <Pressable
                key={bot.id}
                onPress={() => navigation.push("OpenBotBot", { environmentId, botId: bot.id })}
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
                  <MemberAvatar
                    environmentId={environmentId}
                    bots={bots}
                    id={bot.id}
                    name={bot.name}
                    size={36}
                  />
                  <View layout={{ flex: 1 }}>
                    <Text fontSize={15} color={theme.secondary} numberOfLines={1}>
                      {bot.name}
                    </Text>
                  </View>
                  <Text fontSize={13} color={theme.primaryText}>
                    {m(msg("Edit"))}
                  </Text>
                </View>
              </Pressable>
            ))
          : null}
        {removedBots.map((bot) => (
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
        ))}
        {canOperateBots ? (
          <View layout={{ paddingLeft: 18, paddingRight: 18, paddingTop: 10, paddingBottom: 12 }}>
            <Button
              compact
              tone="secondary"
              icon="plus"
              label={m(msg("New bot"))}
              onPress={() => navigation.push("OpenBotBot", { environmentId, botId: null })}
            />
          </View>
        ) : null}
      </GroupedSection>
      {HUB_SECTION_GROUPS.map((group) => (
        <GroupedSection key={group.id} title={m(group.title)}>
          {group.items.map((item) => (
            <GroupedRow
              key={item.id}
              icon={item.icon}
              title={m(item.label)}
              chevron
              onPress={() => navigation.push("OpenBotSection", { environmentId, section: item.id })}
            />
          ))}
        </GroupedSection>
      ))}
    </View>
  );
}
