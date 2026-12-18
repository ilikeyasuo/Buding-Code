import {
  AuthAccessWriteScope,
  OPENBOT_CHANNEL_PARALLEL_LIMIT_DEFAULT,
  OPENBOT_CHANNEL_PARALLEL_LIMIT_MAX,
  OPENBOT_CHANNEL_PARALLEL_LIMIT_MIN,
  type EnvironmentId,
  type OpenBotChannel,
  type OpenBotChannelRetryRule,
} from "@t3tools/contracts";
import { useEnvironmentScope } from "../../state/session";
import { OpenBotMemoryText } from "./OpenBotMemoryText";
import { useAtomValue } from "@effect/atom-react";
import { useNavigation, useRoute, type RouteProp } from "@react-navigation/native";
import { AsyncResult } from "effect/reactivity";
import { T, useGT } from "gt-react-native";
import { useState } from "react";
import { Pressable, TextInput, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { channelBrowserKey, channelBrowserOf } from "@t3tools/shared/openbotChannelPresentation";
import { ThemedSwitch } from "../../components/ui/ThemedSwitch";
import { cn } from "../../lib/cn";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsScreen } from "../settings/components/SettingsScreen";
import { SettingsSection } from "../settings/components/SettingsSection";
import { useMessageTimeFormatter } from "../threads/useMessageTimeFormatter";
import { ChannelFoldersSection } from "./OpenBotChannelFolders";
import { ChannelRoutinesSection } from "./OpenBotChannelRoutines";
import { ChannelPictureSection } from "./OpenBotPictureEditors";
import { reportOpenBotFailure } from "./openbotHelpers";

export interface OpenBotChannelSettingsParams {
  readonly environmentId: EnvironmentId;
  readonly channelId: string | null;
}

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
  const browserOptions = [
    { value: "none", label: gt`No one` },
    { value: "members", label: gt`All members` },
    ...bots
      .filter((bot) => memberIds.includes(bot.id))
      .map((bot) => ({
        value: `member:${bot.id}`,
        label: bot.name,
      })),
  ];
  const [saving, setSaving] = useState(false);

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
  const hasLead = leadAgentId !== null && memberIds.includes(leadAgentId);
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

  return (
    <SettingsScreen title={channelId ? gt`Channel settings` : gt`New channel`}>
      <ScrollView contentContainerClassName="gap-6 px-4 py-4">
        {existing ? (
          <ChannelPictureSection environmentId={environmentId} channel={existing} bots={bots} />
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
                visibleBots.map((bot) => {
                  const selected = memberIds.includes(bot.id);
                  const isLead = selected && leadAgentId === bot.id;
                  return (
                    <View
                      key={bot.id}
                      className="flex-row items-center justify-between gap-2 border-b border-border-subtle px-4 py-3"
                    >
                      <Pressable className="min-w-0 flex-1" onPress={() => toggleMember(bot.id)}>
                        <Text
                          className={cn(
                            "font-t3-medium text-sm",
                            selected ? "text-foreground" : "text-foreground-muted",
                          )}
                        >
                          {selected ? "✓ " : ""}
                          {bot.name}
                        </Text>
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
                  );
                })
              )}
            </>
          )}
        </SettingsSection>

        <SettingsSection title={gt`Routing & concurrency`}>
          <View className="flex-row items-center justify-between gap-3 border-b border-border-subtle px-4 py-3">
            <View className="min-w-0 flex-1">
              <Text className="font-t3-medium text-sm text-foreground">
                <T>Decision routing</T>
              </Text>
              <Text className="text-xs text-foreground-muted">
                <T>Automatically choose which member handles messages without @mentions.</T>
              </Text>
            </View>
            <ThemedSwitch
              value={decisionRoutingEnabled}
              onValueChange={setDecisionRoutingEnabled}
            />
          </View>
          <View className="gap-2 border-b border-border-subtle px-4 py-3">
            <Text className="font-t3-medium text-sm text-foreground">
              <T>Max concurrent bots</T>
            </Text>
            <Text className="text-xs text-foreground-muted">
              <T>
                How many bots can work at the same time in this channel. Extra bots queue until a
                slot frees up.
              </T>
            </Text>
            <View className="flex-row flex-wrap gap-1.5">
              {parallelOptions.map((option) => (
                <Button
                  key={option}
                  size="compact"
                  tone={parallelLimit === option ? "primary" : "secondary"}
                  label={
                    option === OPENBOT_CHANNEL_PARALLEL_LIMIT_DEFAULT
                      ? `${option} (${gt`default`})`
                      : String(option)
                  }
                  onPress={() => setParallelLimit(option)}
                />
              ))}
            </View>
          </View>
          {channelId ? (
            <View className="gap-2 px-4 py-3">
              <Text className="font-t3-medium text-sm text-foreground">
                <T>Automatic retries</T>
              </Text>
              <Text className="text-xs text-foreground-muted">
                <T>Choose what happens when a member hits a temporary error or rate limit.</T>
              </Text>
              {retryOptions.map((option) => {
                const disabled =
                  !canSetRetry ||
                  pendingRetryRule !== null ||
                  (option.value === "lead" && !hasLead);
                const checked = retryRule === option.value;
                return (
                  <Pressable
                    key={option.value}
                    accessibilityRole="radio"
                    accessibilityState={{ checked, disabled }}
                    disabled={disabled}
                    className="gap-0.5 rounded-lg border border-border-subtle px-3 py-2"
                    onPress={() => void handleRetryRuleChange(option.value)}
                  >
                    <Text
                      className={cn(
                        "text-sm",
                        checked ? "font-t3-medium text-foreground" : "text-foreground-muted",
                      )}
                    >
                      {`${checked ? "✓ " : ""}${option.label}`}
                    </Text>
                    <Text className="text-xs text-foreground-muted">{option.description}</Text>
                  </Pressable>
                );
              })}
              {retryRule !== "wait" ? (
                <Text className="text-xs text-foreground-muted">
                  <T>Up to 3 retries. Only 1 if the turn cost more than $0.25.</T>
                </Text>
              ) : null}
            </View>
          ) : null}
        </SettingsSection>

        <SettingsSection title={gt`Privacy & browser`}>
          <View className="flex-row items-center justify-between gap-3 border-b border-border-subtle px-4 py-3">
            <View className="min-w-0 flex-1">
              <Text className="font-t3-medium text-sm text-foreground">
                <T>Keep memories in this channel</T>
              </Text>
              <Text className="text-xs text-foreground-muted">
                <T>Isolate learned memories from other channels.</T>
              </Text>
            </View>
            <ThemedSwitch value={isolated} onValueChange={setIsolated} />
          </View>
          <View className="gap-2 px-4 py-3">
            <Text className="font-t3-medium text-sm text-foreground">
              <T>Browser access</T>
            </Text>
            {browserOptions.map(({ value, label }) => (
              <Pressable
                key={value}
                accessibilityRole="radio"
                accessibilityState={{ checked: value == browserKey }}
                className="py-2"
                onPress={() => setBrowserKey(value)}
              >
                <Text
                  className={
                    value == browserKey
                      ? "text-sm font-t3-medium text-foreground"
                      : "text-sm text-foreground-muted"
                  }
                >
                  {`${value == browserKey ? "✓ " : ""}${label}`}
                </Text>
              </Pressable>
            ))}
          </View>
        </SettingsSection>

        <Button
          fullWidth
          tone="primary"
          label={channelId ? gt`Save channel` : gt`Create channel`}
          disabled={name.trim().length === 0 || memberIds.length === 0 || saving}
          loading={saving}
          onPress={() => void handleSave()}
        />

        {channelId ? (
          <>
            <ChannelMemoriesSection environmentId={environmentId} channelId={channelId} />
            {existing ? (
              <ChannelFoldersSection environmentId={environmentId} channel={existing} />
            ) : null}
            <ChannelRoutinesSection environmentId={environmentId} target={{ channelId }} />

            <SettingsSection title={gt`Conversation`}>
              <View className="flex-row flex-wrap gap-2 px-4 py-3">
                <Button
                  size="compact"
                  tone="secondary"
                  label={gt`New conversation`}
                  onPress={() =>
                    runContextAction(
                      "new-conversation",
                      gt`Start a new conversation?`,
                      gt`Each bot will start on a fresh thread while channel messages stay.`,
                    )
                  }
                />
                <Button
                  size="compact"
                  tone="secondary"
                  label={gt`Compact context`}
                  onPress={() =>
                    runContextAction(
                      "compact",
                      gt`Compact context?`,
                      gt`Ask each member bot's active thread to compact its context.`,
                    )
                  }
                />
                <Button
                  size="compact"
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
              </View>
            </SettingsSection>

            {canAdmin ? (
              <SettingsSection title={gt`Danger zone`}>
                <View className="flex-row flex-wrap gap-2 px-4 py-3">
                  {!existing?.archived ? (
                    <Button
                      size="compact"
                      tone="secondary"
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
                              navigation.goBack();
                            }
                          },
                        })
                      }
                    />
                  ) : null}
                  <Button
                    size="compact"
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
                            navigation.goBack();
                          }
                        },
                      })
                    }
                  />
                </View>
              </SettingsSection>
            ) : null}
          </>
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
            onSave={async (text) => {
              const outcome = await change({
                environmentId,
                input: { channelId, change: { _tag: "update", memoryId: memory.id, text } },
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
