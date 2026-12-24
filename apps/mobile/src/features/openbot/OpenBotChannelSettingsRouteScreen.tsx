import { useAtomValue } from "@effect/atom-react";
import {
  useNavigation,
  usePreventRemove,
  useRoute,
  type RouteProp,
} from "@react-navigation/native";
import { AuthAccessWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  OPENBOT_CHANNEL_PARALLEL_LIMIT_DEFAULT,
  OPENBOT_CHANNEL_PARALLEL_LIMIT_MAX,
  OPENBOT_CHANNEL_PARALLEL_LIMIT_MIN,
  type OpenBotChannel,
  type OpenBotChannelRetryRule,
} from "@t3tools/contracts/openbotChannels";
import { channelBrowserKey, channelBrowserOf } from "@t3tools/shared/openbotChannelPresentation";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { T, useGT } from "gt-react-native";
import { Fragment, useRef, useState } from "react";
import { Pressable, type ScrollViewInstance, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { ListRow } from "../../components/ui/ListRow";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { cn } from "../../lib/cn";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsScreen } from "../settings/components/SettingsScreen";
import { SettingsSection } from "../settings/components/SettingsSection";
import { SettingsSwitchRow } from "../settings/components/SettingsSwitchRow";
import { useMessageTimeFormatter } from "../threads/useMessageTimeFormatter";
import { BotContextControls } from "./BotContextControls";
import { ChannelFoldersSection } from "./OpenBotChannelFolders";
import { ChannelRoutinesSection } from "./OpenBotChannelRoutines";
import { OpenBotMemoryText } from "./OpenBotMemoryText";
import { ChannelPictureSection } from "./OpenBotPictureEditors";
import { OpenBotShareCardButton } from "./OpenBotShareCard";
import { reportOpenBotFailure } from "./openbotHelpers";

export interface OpenBotChannelSettingsParams {
  readonly environmentId: EnvironmentId;
  readonly channelId: string | null;
}

type ChannelSubPage = "members" | "routing" | "memories" | "folders" | "routines";

export function OpenBotChannelSettingsRouteScreen() {
  const route =
    useRoute<
      RouteProp<Record<string, OpenBotChannelSettingsParams>, "SettingsOpenBotChannelSettings">
    >();
  const { environmentId, channelId } = route.params;
  const pageResult = useAtomValue(
    serverEnvironment.openbotChannelLive({
      environmentId,
      input: { channelId: channelId ?? "__new__" },
    }),
  );
  const existing =
    channelId !== null ? AsyncResult.getOrElse(pageResult, () => null)?.channel : null;
  return (
    <ChannelSettingsForm
      key={`${environmentId}:${channelId ?? "new"}:${existing?.revision ?? 0}`}
      environmentId={environmentId}
      channelId={channelId}
      existing={existing ?? null}
    />
  );
}

function ChannelSettingsForm({
  environmentId,
  channelId,
  existing,
}: {
  readonly environmentId: EnvironmentId;
  readonly channelId: string | null;
  readonly existing: OpenBotChannel | null;
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const scrollRef = useRef<ScrollViewInstance>(null);
  const leavingRef = useRef(false);

  const botsResult = useAtomValue(serverEnvironment.openbotBotsLive({ environmentId, input: {} }));
  const canAdmin = useEnvironmentScope(environmentId, AuthAccessWriteScope);
  const bots = AsyncResult.getOrElse(botsResult, () => null)?.bots ?? [];

  const saveChannel = useAtomCommand(serverEnvironment.saveOpenBotChannel, {
    reportFailure: false,
  });
  const archiveChannel = useAtomCommand(serverEnvironment.archiveOpenBotChannel, {
    reportFailure: false,
  });
  const deleteChannel = useAtomCommand(serverEnvironment.deleteOpenBotChannel, {
    reportFailure: false,
  });
  const changeContext = useAtomCommand(serverEnvironment.changeOpenBotChannelContext, {
    reportFailure: false,
  });
  const canSetRetry = useAtomValue(
    serverEnvironment.setOpenBotChannelRetry.permissionAtom(environmentId),
  );
  const setRetry = useAtomCommand(serverEnvironment.setOpenBotChannelRetry, {
    reportFailure: false,
  });

  const [subPage, setSubPage] = useState<ChannelSubPage | null>(null);
  const [name, setName] = useState(existing?.name ?? "");
  const [title, setTitle] = useState(existing?.title ?? "");
  const [instructions, setInstructions] = useState(existing?.instructions ?? "");
  const [memberIds, setMemberIds] = useState<string[]>(
    existing ? existing.members.map((m) => m.agentId) : [],
  );
  const [memberSearch, setMemberSearch] = useState("");
  const [leadAgentId, setLeadAgentId] = useState<string | null>(existing?.leadAgentId ?? null);
  const [isolated, setIsolated] = useState(existing?.isolated ?? false);
  const [decisionRoutingEnabled, setDecisionRoutingEnabled] = useState(
    existing?.decisionRoutingEnabled !== false,
  );
  const [parallelLimit, setParallelLimit] = useState(
    existing?.parallelLimit ?? OPENBOT_CHANNEL_PARALLEL_LIMIT_DEFAULT,
  );
  const [pendingRetryRule, setPendingRetryRule] = useState<OpenBotChannelRetryRule | null>(null);
  const retryRule: OpenBotChannelRetryRule = pendingRetryRule ?? existing?.retryRule ?? "wait";
  const [browserKey, setBrowserKey] = useState(() => channelBrowserKey(existing?.browser));
  const memberBots = bots.filter((bot) => memberIds.includes(bot.id));
  const browserOptions = [
    { value: "none", label: gt`No one` },
    { value: "members", label: gt`All members` },
    ...memberBots.map((bot) => ({
      value: `member:${bot.id}`,
      label: bot.name,
    })),
  ];
  const [saving, setSaving] = useState(false);

  const openSubPage = (next: ChannelSubPage) => {
    setSubPage(next);
    scrollRef.current?.scrollTo({ y: 0, animated: false });
  };

  usePreventRemove(subPage !== null, ({ data }) => {
    if (leavingRef.current) {
      navigation.dispatch(data.action);
      return;
    }
    setSubPage(null);
    scrollRef.current?.scrollTo({ y: 0, animated: false });
  });

  const toggleMember = (botId: string) => {
    if (browserKey == `member:${botId}`) setBrowserKey("none");
    setMemberIds((prev) => {
      if (prev.includes(botId)) {
        const next = prev.filter((id) => id !== botId);
        if (leadAgentId === botId) setLeadAgentId(next[0] ?? null);
        return next;
      }
      if (prev.length === 0) setLeadAgentId(botId);
      return [...prev, botId];
    });
  };

  const canSave = name.trim().length > 0 && memberIds.length > 0 && !saving;

  const handleSave = async () => {
    const trimmed = name.trim();
    if (!trimmed || memberIds.length === 0 || saving) return;
    setSaving(true);
    const outcome = await saveChannel({
      environmentId,
      input: {
        ...(channelId === null ? {} : { channelId }),
        draft: {
          name: trimmed,
          title: title.trim(),
          instructions: instructions.trim(),
          members: memberIds.map((agentId) => ({ agentId })),
          leadAgentId: leadAgentId && memberIds.includes(leadAgentId) ? leadAgentId : memberIds[0]!,
          isolated,
          decisionRoutingEnabled,
          parallelLimit,
          browser: channelBrowserOf(browserKey),
          ...(existing ? { icon: existing.icon ?? null } : {}),
        },
      },
    }).finally(() => setSaving(false));
    if (!reportOpenBotFailure(gt`Could not save channel`, outcome)) {
      leavingRef.current = true;
      navigation.goBack();
    }
  };

  const runContextAction = (
    action: "new-conversation" | "compact" | "delete-history",
    confirmTitle: string,
    confirmMessage: string,
  ) => {
    if (!channelId) return;
    Dialog.confirm({
      title: confirmTitle,
      message: confirmMessage,
      confirmText: gt`Confirm`,
      destructive: action === "delete-history",
      onConfirm: async () => {
        const outcome = await changeContext({ environmentId, input: { channelId, action } });
        reportOpenBotFailure(gt`Action failed`, outcome);
      },
    });
  };

  const normalizedMemberSearch = memberSearch.trim().toLowerCase();
  const visibleBots = bots.filter((bot) => {
    if (!normalizedMemberSearch) return true;
    return `${bot.name} ${bot.title}`.toLowerCase().includes(normalizedMemberSearch);
  });
  const effectiveLeadId =
    leadAgentId && memberIds.includes(leadAgentId) ? leadAgentId : (memberIds[0] ?? null);
  const hasLead = effectiveLeadId !== null;
  const leadBot = memberBots.find((bot) => bot.id === effectiveLeadId) ?? null;
  const parallelOptions = Array.from(
    { length: OPENBOT_CHANNEL_PARALLEL_LIMIT_MAX - OPENBOT_CHANNEL_PARALLEL_LIMIT_MIN + 1 },
    (_, index) => OPENBOT_CHANNEL_PARALLEL_LIMIT_MIN + index,
  );
  const retryOptions: ReadonlyArray<{
    readonly value: OpenBotChannelRetryRule;
    readonly label: string;
    readonly description: string;
  }> = [
    {
      value: "wait",
      label: gt`Wait for me`,
      description: gt`Pause and let you retry or pick another bot.`,
    },
    {
      value: "backup",
      label: gt`Try backup model`,
      description: gt`Automatically retry with the bot's fallback model.`,
    },
    {
      value: "lead",
      label: gt`Hand off to lead`,
      description: gt`Automatically hand off failed work to the channel lead.`,
    },
  ];
  const handleRetryRuleChange = async (value: OpenBotChannelRetryRule) => {
    if (!channelId || !canSetRetry || pendingRetryRule !== null || value === retryRule) return;
    if (value === "lead" && !hasLead) return;
    setPendingRetryRule(value);
    const outcome = await setRetry({ environmentId, input: { channelId, rule: value } });
    setPendingRetryRule(null);
    reportOpenBotFailure(gt`Could not update automatic retries.`, outcome);
  };

  const screenTitle = (() => {
    switch (subPage) {
      case "members":
        return gt`Members`;
      case "routing":
        return gt`Routing & privacy`;
      case "memories":
        return gt`Memories`;
      case "folders":
        return gt`Folders`;
      case "routines":
        return gt`Routines`;
      case null:
        return channelId ? gt`Channel settings` : gt`New channel`;
    }
  })();

  const routingDetail = leadBot
    ? `${leadBot.name} · ${parallelLimit}`
    : `${decisionRoutingEnabled ? gt`Auto` : gt`Manual`} · ${parallelLimit}`;

  return (
    <SettingsScreen
      title={screenTitle}
      // Native Back pops before removal guards; a bar action lets the guard return to overview first.
      guardBack={subPage !== null}
      actions={[
        {
          accessibilityLabel: channelId ? gt`Save channel` : gt`Create channel`,
          icon: "checkmark",
          disabled: !canSave,
          loading: saving,
          onPress: () => void handleSave(),
        },
      ]}
    >
      <ScrollView
        ref={scrollRef}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        contentInsetAdjustmentBehavior="automatic"
        className="flex-1"
        contentContainerClassName="gap-5 px-4 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        {subPage === null ? (
          <>
            {existing ? (
              <>
                <ChannelPictureSection
                  environmentId={environmentId}
                  channel={existing}
                  bots={bots}
                />
                <View className="flex-row justify-end">
                  <OpenBotShareCardButton
                    target={{
                      kind: "channel",
                      name: existing.name,
                      title: existing.title ?? "",
                      memberNames: existing.members.map(
                        (member) =>
                          bots.find((candidate) => candidate.id === member.agentId)?.name ??
                          member.agentId,
                      ),
                    }}
                  />
                </View>
              </>
            ) : null}

            <SettingsSection title={gt`Details`}>
              <View className="gap-3 px-4 py-3">
                <TextInput
                  value={name}
                  onChangeText={setName}
                  placeholder={gt`Channel name`}
                  className="min-h-10 rounded-xl border border-border-subtle bg-screen px-3 py-2 text-sm text-foreground"
                />
                <TextInput
                  value={title}
                  onChangeText={setTitle}
                  placeholder={gt`Title (optional)`}
                  className="min-h-10 rounded-xl border border-border-subtle bg-screen px-3 py-2 text-sm text-foreground"
                />
                <TextInput
                  value={instructions}
                  onChangeText={setInstructions}
                  placeholder={gt`Channel instructions (optional)`}
                  multiline
                  className="min-h-24 rounded-xl border border-border-subtle bg-screen px-3 py-2 text-sm text-foreground"
                />
              </View>
            </SettingsSection>

            <SettingsSection title={gt`Configuration`}>
              <ListRow
                icon="person.2"
                label={gt`Members`}
                detail={String(memberIds.length)}
                onPress={() => openSubPage("members")}
              />
              <View className="ml-4 h-px bg-border-subtle" />
              <ListRow
                icon="slider.horizontal.3"
                label={gt`Routing & privacy`}
                detail={routingDetail}
                onPress={() => openSubPage("routing")}
              />
              {channelId ? (
                <>
                  <View className="ml-4 h-px bg-border-subtle" />
                  <ListRow
                    icon="brain"
                    label={gt`Memories`}
                    onPress={() => openSubPage("memories")}
                  />
                  {existing ? (
                    <>
                      <View className="ml-4 h-px bg-border-subtle" />
                      <ListRow
                        icon="folder"
                        label={gt`Folders`}
                        onPress={() => openSubPage("folders")}
                      />
                    </>
                  ) : null}
                  <View className="ml-4 h-px bg-border-subtle" />
                  <ListRow
                    icon="calendar.badge.clock"
                    label={gt`Routines`}
                    onPress={() => openSubPage("routines")}
                  />
                </>
              ) : null}
            </SettingsSection>

            {channelId ? (
              <>
                <SettingsSection title={gt`Conversation`}>
                  <ListActionRow
                    icon="plus.bubble"
                    label={gt`New conversation`}
                    description={gt`Start fresh bot threads while keeping channel messages.`}
                    onPress={() =>
                      runContextAction(
                        "new-conversation",
                        gt`Start a new conversation?`,
                        gt`Each bot will start on a fresh thread while channel messages stay.`,
                      )
                    }
                  />
                  <View className="ml-4 h-px bg-border-subtle" />
                  <ListActionRow
                    icon="arrow.down.right.and.arrow.up.left"
                    label={gt`Compact context`}
                    description={gt`Ask each member bot's active thread to compact its context.`}
                    onPress={() =>
                      runContextAction(
                        "compact",
                        gt`Compact context?`,
                        gt`Ask each member bot's active thread to compact its context.`,
                      )
                    }
                  />
                  <View className="ml-4 h-px bg-border-subtle" />
                  <ListActionRow
                    icon="trash"
                    tone="danger"
                    label={gt`Delete history`}
                    onPress={() =>
                      runContextAction(
                        "delete-history",
                        gt`Delete channel history?`,
                        gt`This removes all messages and bot threads in this channel.`,
                      )
                    }
                  />
                </SettingsSection>

                {leadBot ? (
                  <BotContextControls
                    environmentId={environmentId}
                    agentId={leadBot.id}
                    agentName={leadBot.name}
                    channelId={channelId}
                  />
                ) : null}

                {canAdmin ? (
                  <SettingsSection title={gt`Danger zone`}>
                    {!existing?.archived ? (
                      <>
                        <ListActionRow
                          icon="archivebox"
                          label={gt`Archive channel`}
                          onPress={() =>
                            Dialog.confirm({
                              title: gt`Archive channel?`,
                              message: gt`You can restore archived channels later.`,
                              confirmText: gt`Archive`,
                              onConfirm: async () => {
                                const outcome = await archiveChannel({
                                  environmentId,
                                  input: { channelId },
                                });
                                if (!reportOpenBotFailure(gt`Could not archive channel`, outcome)) {
                                  leavingRef.current = true;
                                  navigation.goBack();
                                }
                              },
                            })
                          }
                        />
                        <View className="ml-4 h-px bg-border-subtle" />
                      </>
                    ) : null}
                    <ListActionRow
                      icon="trash"
                      tone="danger"
                      label={gt`Delete permanently`}
                      onPress={() =>
                        Dialog.confirm({
                          title: gt`Delete channel permanently?`,
                          message: gt`This cannot be undone.`,
                          confirmText: gt`Delete`,
                          destructive: true,
                          onConfirm: async () => {
                            const outcome = await deleteChannel({
                              environmentId,
                              input: { channelId },
                            });
                            if (!reportOpenBotFailure(gt`Could not delete channel`, outcome)) {
                              leavingRef.current = true;
                              navigation.goBack();
                            }
                          },
                        })
                      }
                    />
                  </SettingsSection>
                ) : null}
              </>
            ) : null}
          </>
        ) : null}

        {subPage === "members" ? (
          <SettingsSection title={gt`Members`}>
            {bots.length === 0 ? (
              <View className="px-4 py-3">
                <Text className="text-sm text-foreground-muted">
                  <T>Create a bot first to add members.</T>
                </Text>
              </View>
            ) : (
              <>
                <View className="border-b border-border-subtle px-4 py-2.5">
                  <TextInput
                    value={memberSearch}
                    onChangeText={setMemberSearch}
                    placeholder={gt`Search members…`}
                    autoCapitalize="none"
                    autoCorrect={false}
                    className="min-h-9 rounded-xl border border-border-subtle bg-screen px-3 py-1.5 text-sm text-foreground"
                  />
                </View>
                {visibleBots.length === 0 ? (
                  <View className="px-4 py-3">
                    <Text className="text-xs text-foreground-muted">{gt`No matching bots.`}</Text>
                  </View>
                ) : (
                  visibleBots.map((bot, index) => {
                    const selected = memberIds.includes(bot.id);
                    const isLead = selected && effectiveLeadId === bot.id;
                    return (
                      <Fragment key={bot.id}>
                        {index > 0 ? <View className="ml-4 h-px bg-border-subtle" /> : null}
                        <View className="flex-row items-center justify-between gap-2 px-4 py-3">
                          <Pressable
                            accessibilityRole="checkbox"
                            accessibilityState={{ checked: selected }}
                            className="min-w-0 flex-1"
                            onPress={() => toggleMember(bot.id)}
                          >
                            <Text
                              className={cn(
                                "font-t3-medium text-sm",
                                selected ? "text-foreground" : "text-foreground-muted",
                              )}
                            >
                              {selected ? "✓ " : ""}
                              {bot.name}
                            </Text>
                            {bot.title ? (
                              <Text className="text-xs text-foreground-muted" numberOfLines={1}>
                                {bot.title}
                              </Text>
                            ) : null}
                          </Pressable>
                          {selected ? (
                            <Button
                              size="compact"
                              tone={isLead ? "primary" : "secondary"}
                              label={isLead ? gt`Lead` : gt`Set lead`}
                              onPress={() => setLeadAgentId(bot.id)}
                            />
                          ) : null}
                        </View>
                      </Fragment>
                    );
                  })
                )}
              </>
            )}
          </SettingsSection>
        ) : null}

        {subPage === "routing" ? (
          <>
            {memberBots.length > 0 ? (
              <SettingsSection title={gt`Channel lead`}>
                {memberBots.map((bot, index) => (
                  <ListChoiceRow
                    key={bot.id}
                    separated={index > 0}
                    label={bot.name}
                    description={bot.title || undefined}
                    selected={effectiveLeadId === bot.id}
                    onPress={() => setLeadAgentId(bot.id)}
                  />
                ))}
              </SettingsSection>
            ) : null}

            <SettingsSection title={gt`Routing & concurrency`}>
              <SettingsSwitchRow
                label={gt`Decision routing`}
                subtitle={gt`Automatically choose which member handles messages without @mentions.`}
                value={decisionRoutingEnabled}
                onValueChange={setDecisionRoutingEnabled}
              />
              {!existing?.archived ? (
                <>
                  <View className="ml-4 h-px bg-border-subtle" />
                  <View className="gap-2 px-4 py-3">
                    <Text className="font-t3-medium text-sm text-foreground">
                      <T>Max concurrent bots</T>
                    </Text>
                    <Text className="text-xs text-foreground-muted">
                      <T>
                        How many bots can work at the same time in this channel. Extra bots queue
                        until a slot frees up.
                      </T>
                    </Text>
                    <SegmentedControl
                      selected={parallelLimit}
                      onSelect={setParallelLimit}
                      options={parallelOptions.map((option) => ({
                        value: option,
                        label:
                          option === OPENBOT_CHANNEL_PARALLEL_LIMIT_DEFAULT
                            ? gt`${{ count: String(option) }} (default)`
                            : String(option),
                      }))}
                    />
                  </View>
                </>
              ) : null}
            </SettingsSection>

            {channelId ? (
              <SettingsSection
                title={gt`Automatic retries`}
                footer={
                  retryRule !== "wait"
                    ? gt`Up to 3 retries. Only 1 if the turn cost more than $0.25.`
                    : gt`Choose what happens when a member hits a temporary error or rate limit.`
                }
              >
                {retryOptions.map((option, index) => {
                  const disabled =
                    !canSetRetry ||
                    pendingRetryRule !== null ||
                    (option.value === "lead" && !hasLead);
                  return (
                    <ListChoiceRow
                      key={option.value}
                      separated={index > 0}
                      label={option.label}
                      description={option.description}
                      selected={retryRule === option.value}
                      disabled={disabled}
                      onPress={() => void handleRetryRuleChange(option.value)}
                    />
                  );
                })}
              </SettingsSection>
            ) : null}

            <SettingsSection title={gt`Privacy`}>
              <SettingsSwitchRow
                label={gt`Keep memories in this channel`}
                subtitle={gt`Isolate learned memories from other channels.`}
                value={isolated}
                onValueChange={setIsolated}
              />
            </SettingsSection>

            <SettingsSection title={gt`Browser access`}>
              {browserOptions.map(({ value, label }, index) => (
                <ListChoiceRow
                  key={value}
                  separated={index > 0}
                  label={label}
                  selected={value === browserKey}
                  onPress={() => setBrowserKey(value)}
                />
              ))}
            </SettingsSection>
          </>
        ) : null}

        {subPage === "memories" && channelId ? (
          <ChannelMemoriesSection environmentId={environmentId} channelId={channelId} />
        ) : null}

        {subPage === "folders" && existing ? (
          <ChannelFoldersSection environmentId={environmentId} channel={existing} />
        ) : null}

        {subPage === "routines" && channelId ? (
          <ChannelRoutinesSection environmentId={environmentId} target={{ channelId }} />
        ) : null}
      </ScrollView>
    </SettingsScreen>
  );
}

function ChannelMemoriesSection({
  environmentId,
  channelId,
}: {
  readonly environmentId: EnvironmentId;
  readonly channelId: string;
}) {
  const gt = useGT();
  const formatTime = useMessageTimeFormatter();
  const result = useAtomValue(
    serverEnvironment.openbotChannelMemoriesLive({ environmentId, input: { channelId } }),
  );
  const change = useAtomCommand(serverEnvironment.changeOpenBotChannelMemory, {
    reportFailure: false,
  });
  const [text, setText] = useState("");
  const [search, setSearch] = useState("");
  const memories = AsyncResult.getOrElse(result, () => null)?.memories ?? [];
  const normalizedSearch = search.trim().toLowerCase();
  const filteredMemories = memories.filter((memory) =>
    normalizedSearch.length === 0 ? true : memory.text.toLowerCase().includes(normalizedSearch),
  );

  const handleAdd = async () => {
    const trimmed = text.trim();
    if (!trimmed) return;
    const outcome = await change({
      environmentId,
      input: { channelId, change: { _tag: "create", text: trimmed } },
    });
    if (!reportOpenBotFailure(gt`Could not save memory`, outcome)) setText("");
  };

  const handleDelete = async (memoryId: string) => {
    const outcome = await change({
      environmentId,
      input: { channelId, change: { _tag: "delete", memoryId } },
    });
    reportOpenBotFailure(gt`Could not delete memory`, outcome);
  };

  return (
    <SettingsSection title={gt`Memories`}>
      <View className="gap-2 border-b border-border-subtle px-4 py-3">
        <TextInput
          value={text}
          onChangeText={setText}
          placeholder={gt`Add a channel memory…`}
          className="min-h-10 rounded-xl border border-border-subtle bg-screen px-3 py-2 text-sm text-foreground"
        />
        <Button
          size="compact"
          tone="secondary"
          label={gt`Add memory`}
          disabled={text.trim().length === 0}
          onPress={() => void handleAdd()}
        />
        {memories.length > 0 ? (
          <TextInput
            value={search}
            onChangeText={setSearch}
            placeholder={gt`Search memories…`}
            autoCapitalize="none"
            autoCorrect={false}
            className="min-h-9 rounded-xl border border-border-subtle bg-screen px-3 py-1.5 text-xs text-foreground"
          />
        ) : null}
      </View>
      {filteredMemories.map((memory) => (
        <View key={memory.id} className="gap-1.5 border-b border-border-subtle px-4 py-3">
          <View className="flex-row items-center justify-between gap-2">
            <Text className="text-xs font-t3-medium text-primary-text">
              {memory.origin === "automatic" ? gt`Learned` : gt`Added by you`}
            </Text>
            <Text className="text-xs text-foreground-muted">{formatTime(memory.updatedAt)}</Text>
          </View>
          <OpenBotMemoryText
            text={memory.text}
            kind="channel"
            onSave={async (nextText) => {
              const outcome = await change({
                environmentId,
                input: {
                  channelId,
                  change: { _tag: "update", memoryId: memory.id, text: nextText },
                },
              });
              return !reportOpenBotFailure(gt`Could not update memory`, outcome);
            }}
          />
          <Button
            size="compact"
            tone="text"
            label={gt`Delete`}
            onPress={() => void handleDelete(memory.id)}
          />
        </View>
      ))}
      {memories.length > 0 ? (
        <View className="px-4 py-3">
          <Button
            size="compact"
            tone="danger"
            label={gt`Clear all memories`}
            onPress={() =>
              Dialog.confirm({
                title: gt`Clear all memories?`,
                message: gt`This removes all ${{ count: memories.length }} memories in this channel.`,
                confirmText: gt`Clear`,
                destructive: true,
                onConfirm: async () => {
                  const outcome = await change({
                    environmentId,
                    input: { channelId, change: { _tag: "clear" } },
                  });
                  reportOpenBotFailure(gt`Could not clear memories`, outcome);
                },
              })
            }
          />
        </View>
      ) : null}
    </SettingsSection>
  );
}
