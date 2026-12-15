import { AuthAccessWriteScope } from "@t3tools/contracts";
import { useEnvironmentScope } from "../../state/session";
import { OpenBotMemoryText } from "./OpenBotMemoryText";
import { useAtomValue } from "@effect/atom-react";
import { useNavigation, useRoute, type RouteProp } from "@react-navigation/native";
import type { EnvironmentId, OpenBotChannel } from "@t3tools/contracts";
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

  const [name, setName] = useState(existing?.name ?? "");
  const [title, setTitle] = useState(existing?.title ?? "");
  const [instructions, setInstructions] = useState(existing?.instructions ?? "");
  const [memberIds, setMemberIds] = useState<string[]>(
    existing ? existing.members.map((m) => m.agentId) : [],
  );
  const [leadAgentId, setLeadAgentId] = useState<string | null>(existing?.leadAgentId ?? null);
  const [isolated, setIsolated] = useState(existing?.isolated ?? false);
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
            bots.map((bot) => {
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
  const result = useAtomValue(
    serverEnvironment.openbotChannelMemoriesLive({ environmentId, input: { channelId } }),
  );
  const change = useAtomCommand(serverEnvironment.changeOpenBotChannelMemory, {
    reportFailure: false,
  });
  const [text, setText] = useState("");
  const memories = AsyncResult.getOrElse(result, () => null)?.memories ?? [];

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
      </View>
      {memories.map((memory) => (
        <View key={memory.id} className="gap-1.5 border-b border-border-subtle px-4 py-3">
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
