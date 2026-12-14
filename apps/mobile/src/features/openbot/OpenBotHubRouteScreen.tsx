import { AuthAccessWriteScope } from "@t3tools/contracts";
import { useEnvironmentScope } from "../../state/session";
import { expandChatTagReferences } from "@t3tools/shared/chat-tag-references";
import {
  compareHiddenBots,
  openBotPinOrder,
  sortChannels,
} from "@t3tools/shared/openbotChannelPresentation";
import { useAtomValue } from "@effect/atom-react";
import { StackActions, useNavigation } from "@react-navigation/native";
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
import { ChannelAvatar, MemberAvatar } from "./OpenBotAvatars";

export function OpenBotHubRouteScreen() {
  const gt = useGT();
  const environmentMenu = useSettingsEnvironmentMenu();
  const { selectedTargets } = useSettingsEnvironmentFilter();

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
}: {
  readonly target: SettingsTarget;
  readonly showHeader: boolean;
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
  const pinOrder = openBotPinOrder(pins?.items ?? []);
  const changePin = useAtomCommand(serverEnvironment.changeOpenBotSidebarPin);
  const pinButton = (kind: OpenBotSidebarPin["kind"], id: string) => {
    if (!pins || !canPin) return null;
    const pinned = pinOrder.has(kind, id);
    const toggle = () =>
      changePin({
        environmentId,
        input: { change: { _tag: "set", folder: false, item: { kind, id }, pinned: !pinned } },
      });
    return (
      <Button
        size="compact"
        tone="secondary"
        label={pinned ? gt`Unpin` : gt`Pin`}
        onPress={() => void toggle()}
      />
    );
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

  return (
    <View className="gap-5">
      {showHeader ? (
        <Text className="px-1 font-t3-semibold text-sm text-foreground-muted">{target.label}</Text>
      ) : null}

      <SettingsSection title={gt`Channels`}>
        {activeChannels.length === 0 ? (
          <View className="px-4 py-3">
            <Text className="text-sm text-foreground-muted">
              {channelList === null ? gt`Loading channels…` : gt`No channels yet.`}
            </Text>
          </View>
        ) : (
          pinOrder.ordered("channel", activeChannels).map((channel) => (
            <View
              key={channel.id}
              className="flex-row items-center border-b border-border-subtle pr-4"
            >
              <Pressable
                accessibilityRole="button"
                onPress={() =>
                  push("SettingsOpenBotChannel", { environmentId, channelId: channel.id })
                }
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
                ) : null}
              </Pressable>
              {pinButton("channel", channel.id)}
            </View>
          ))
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
          pinOrder.ordered("agent", visibleBots).map((bot) => (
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
                      {bot.name}
                    </Text>
                    {bot.title.length > 0 ? (
                      <Text
                        className="min-w-0 flex-1 text-xs text-foreground-muted"
                        numberOfLines={1}
                      >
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
              {pinButton("agent", bot.id)}
            </View>
          ))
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
    </View>
  );
}
