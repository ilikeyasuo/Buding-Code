import { AuthAccessWriteScope } from "@t3tools/contracts";
import { useEnvironmentScope } from "../../state/server.ts";
import { expandChatTagReferences } from "@t3tools/shared/chat-tag-references";
import {
  compareHiddenBots,
  openBotPinOrder,
  sortChannels,
} from "@t3tools/shared/openbotChannelPresentation";
import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { OpenBotSidebarPin, OpenBotChannelSummary } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { msg } from "gt-i18n";
import { useState } from "react";
import { useNavigation, type StackNavigationProp } from "nitro-ui-navigation";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import type { SettingsRoutes } from "../../routes.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { Button } from "../../ui/Button.tsx";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { confirmAlert } from "../../ui/uikit.ts";
import { Note, SettingsPage } from "../settings/controls.tsx";
import { settingsTargetsAtom, type SettingsTarget } from "../settings/EnvironmentPicker.tsx";
import { ChannelAvatar, MemberAvatar } from "./OpenBotAvatars.tsx";
import { reportOpenBotFailure } from "./openbotHelpers.ts";

type Navigation = StackNavigationProp<SettingsRoutes>;

export function OpenBotScreen() {
  const m = useMessages();
  const targets = useAtomValue(settingsTargetsAtom);

  return (
    <SettingsPage>
      {targets.length === 0 ? (
        <Note>{m(msg("Connect an environment to manage its bots and channels."))}</Note>
      ) : (
        targets.map((target) => (
          <EnvironmentOpenBotSection
            key={target.environmentId}
            target={target}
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
}: {
  readonly target: SettingsTarget;
  readonly showHeader: boolean;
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
  const pinOrder = openBotPinOrder(pins?.items ?? []);

  const pinButton = (kind: OpenBotSidebarPin["kind"], id: string) => {
    if (!pins || !canPin) return null;
    const pinned = pinOrder.has(kind, id);
    const toggle = () =>
      runAtomCommand(appAtomRegistry, serverEnvironment.changeOpenBotSidebarPin, {
        environmentId,
        input: { change: { _tag: "set", folder: false, item: { kind, id }, pinned: !pinned } },
      });
    return (
      <Button
        compact
        tone="secondary"
        label={pinned ? m(msg("Unpin")) : m(msg("Pin"))}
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

  return (
    <View layout={{ gap: 20 }}>
      {showHeader ? (
        <Text fontSize={14} fontWeight="semibold" color={theme.secondary}>
          {target.label}
        </Text>
      ) : null}

      <GroupedSection title={m(msg("Channels"))}>
        {activeChannels.length === 0 ? (
          <View layout={{ paddingLeft: 18, paddingRight: 18, paddingTop: 12, paddingBottom: 12 }}>
            <Text fontSize={15} color={theme.secondary}>
              {channelList === null ? m(msg("Loading channels…")) : m(msg("No channels yet."))}
            </Text>
          </View>
        ) : (
          pinOrder.ordered("channel", activeChannels).map((channel) => (
            <View
              key={channel.id}
              layout={{ flexDirection: "row", alignItems: "center", paddingRight: 14 }}
            >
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
                    <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                      <Text fontSize={16} fontWeight="medium" color={theme.foreground}>
                        {channel.name}
                      </Text>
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
                  ) : null}
                </View>
              </Pressable>
              {pinButton("channel", channel.id)}
            </View>
          ))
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
          pinOrder.ordered("agent", visibleBots).map((bot) => (
            <View
              key={bot.id}
              layout={{ flexDirection: "row", alignItems: "center", paddingRight: 14 }}
            >
              <Pressable
                layout={{ flex: 1 }}
                onPress={() => navigation.push("OpenBotBot", { environmentId, botId: bot.id })}
              >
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
                    <Text fontSize={16} fontWeight="medium" color={theme.foreground}>
                      {bot.title.length > 0 ? `${bot.name} · ${bot.title}` : bot.name}
                    </Text>
                    <Text fontSize={13} color={theme.secondary} numberOfLines={1}>
                      {`${bot.modelSelection?.model ?? m(msg("Default model"))} · ${bot.runtimeMode}`}
                    </Text>
                  </View>
                  <Text fontSize={13} color={theme.primaryText}>
                    {m(msg("Edit"))}
                  </Text>
                </View>
              </Pressable>
              {pinButton("agent", bot.id)}
            </View>
          ))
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
    </View>
  );
}
