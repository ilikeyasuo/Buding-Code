import { leadingAddress, expandChatTagReferences } from "@t3tools/shared/chat-tag-references";
import { openBotQuoteText } from "@t3tools/shared/openbotQuote";
import {
  appendOpenBotMention,
  editOpenBotMentionDraft,
  emptyOpenBotMentionDraft,
  serializeOpenBotMentionDraft,
} from "@t3tools/shared/openbotMentionDraft";
import { useAtomValue } from "@effect/atom-react";
import { StackActions, useNavigation, useRoute, type RouteProp } from "@react-navigation/native";
import type { EnvironmentId, OpenBotChannelMessage, OpenBotChannelTask } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { T, useGT, Var } from "gt-react-native";
import { useEffect, useState } from "react";
import { KeyboardAvoidingView, Platform, Pressable, TextInput, View } from "react-native";

import { AppBar } from "../../components/ui/AppBar";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { EmptyState } from "../../components/ui/EmptyState";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { cn } from "../../lib/cn";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { reportOpenBotFailure } from "./openbotHelpers";

export interface OpenBotChannelRouteParams {
  readonly environmentId: EnvironmentId;
  readonly channelId: string;
}

export function OpenBotChannelRouteScreen() {
  const gt = useGT();
  const navigation = useNavigation();
  const route =
    useRoute<RouteProp<Record<string, OpenBotChannelRouteParams>, "SettingsOpenBotChannel">>();
  const { environmentId, channelId } = route.params;

  const pageResult = useAtomValue(
    serverEnvironment.openbotChannelLive({ environmentId, input: { channelId } }),
  );
  const botsResult = useAtomValue(serverEnvironment.openbotBotsLive({ environmentId, input: {} }));
  const sendMessage = useAtomCommand(serverEnvironment.sendOpenBotChannelMessage, {
    reportFailure: false,
  });
  const actOnTask = useAtomCommand(serverEnvironment.actOnOpenBotChannelTask, {
    reportFailure: false,
  });
  const markRead = useAtomCommand(serverEnvironment.markOpenBotChannelRead, {
    reportFailure: false,
  });
  const loadOlder = useAtomCommand(serverEnvironment.readOpenBotChannelOlder, {
    reportFailure: false,
  });
  const deleteMessage = useAtomCommand(serverEnvironment.deleteOpenBotChannelMessage, {
    reportFailure: false,
  });
  const restoreChannel = useAtomCommand(serverEnvironment.restoreOpenBotChannel, {
    reportFailure: false,
  });

  const [body, setBody] = useState(emptyOpenBotMentionDraft);
  const draft = body.text;
  const setDraft = (text: string) => setBody((current) => editOpenBotMentionDraft(current, text));
  const [replyTo, setReplyTo] = useState<OpenBotChannelMessage | null>(null);
  const replyText = replyTo && openBotQuoteText(replyTo.message.text);
  const [olderMessages, setOlderMessages] = useState<OpenBotChannelMessage[]>([]);
  const [olderCursor, setOlderCursor] = useState<number | null | undefined>(undefined);
  const [sending, setSending] = useState(false);

  const page = AsyncResult.getOrElse(pageResult, () => null);
  const bots = AsyncResult.getOrElse(botsResult, () => null)?.bots ?? [];
  const botById = new Map(bots.map((bot) => [bot.id, bot]));
  const channel = page?.channel ?? null;
  const latestSequence = page?.messages.at(-1)?.sequence ?? 0;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- syncs the server read watermark while this channel is open
  useEffect(() => {
    if (latestSequence <= 0) return;
    void markRead({
      environmentId,
      input: { channelId, throughSequence: latestSequence },
    });
  }, [channelId, environmentId, latestSequence, markRead]);

  const seenIds = new Set<string>();
  const allMessages: OpenBotChannelMessage[] = [];
  for (const entry of [...olderMessages, ...(page?.messages ?? [])]) {
    if (seenIds.has(entry.id)) continue;
    seenIds.add(entry.id);
    allMessages.push(entry);
  }
  const effectiveOlderCursor =
    olderCursor === undefined ? (page?.olderCursor ?? null) : olderCursor;

  const openTasks = (page?.tasks ?? []).filter(
    (task) => task.state === "running" || task.state === "queued" || task.state === "waiting",
  );
  const stoppedTasks = (page?.tasks ?? []).filter((task) => task.state === "paused");
  const waits = page?.waits ?? [];

  const appendMention = (agentId: string | null, label: string) => {
    const next = appendOpenBotMention(body, agentId == null ? null : { id: agentId, name: label });
    if (next === body) return;
    setBody(next);
  };

  const handleSend = async () => {
    const text = serializeOpenBotMentionDraft(body).trim();
    if (!text || sending || channel?.archived) return;
    setSending(true);
    const outcome = await sendMessage({
      environmentId,
      input: {
        channelId,
        text,
        recipientAgentId: leadingAddress(text).mentions[0]?.id ?? null,
        replyToMessageId: replyTo?.id ?? null,
        attachments: [],
      },
    }).finally(() => setSending(false));
    if (!reportOpenBotFailure(gt`Could not send message`, outcome)) {
      setBody(emptyOpenBotMentionDraft);
      setReplyTo(null);
    }
  };

  const handleTaskAction = async (
    task: OpenBotChannelTask,
    action: "stop" | "resume" | "cancel",
  ) => {
    const outcome = await actOnTask({
      environmentId,
      input: {
        channelId,
        taskId: task.id,
        action,
        recipientAgentId: null,
      },
    });
    reportOpenBotFailure(gt`Could not update task`, outcome);
  };

  const handleLoadOlder = async () => {
    if (effectiveOlderCursor === null) return;
    const outcome = await loadOlder({
      environmentId,
      input: { channelId, beforeSequence: effectiveOlderCursor },
    });
    if (outcome._tag === "Success") {
      setOlderMessages((prev) => [...outcome.value.messages, ...prev]);
      setOlderCursor(outcome.value.olderCursor);
    } else {
      reportOpenBotFailure(gt`Could not load earlier messages`, outcome);
    }
  };

  const handleMessageActions = (entry: OpenBotChannelMessage) => {
    Dialog.confirm({
      title: entry.author.name,
      message: expandChatTagReferences(entry.message.text).slice(0, 140),
      confirmText: gt`Delete message`,
      cancelText: gt`Reply`,
      destructive: true,
      onCancel: () => setReplyTo(entry),
      onConfirm: () => {
        void deleteMessage({
          environmentId,
          input: { channelId, messageId: entry.id },
        }).then((outcome) => {
          reportOpenBotFailure(gt`Could not delete message`, outcome);
        });
      },
    });
  };

  const messageById = new Map(allMessages.map((entry) => [entry.id, entry]));

  return (
    <KeyboardAvoidingView
      className="flex-1 bg-screen"
      behavior={Platform.OS === "ios" ? "padding" : undefined}
    >
      <AppBar
        title={channel ? `#${channel.name}` : gt`Channel`}
        onBack={() => navigation.goBack()}
        actions={[
          {
            icon: "gearshape",
            accessibilityLabel: gt`Channel settings`,
            onPress: () =>
              navigation.dispatch(
                StackActions.push("SettingsOpenBotChannelSettings", { environmentId, channelId }),
              ),
          },
        ]}
      />

      {channel?.archived ? (
        <View className="flex-row items-center justify-between border-b border-border-subtle bg-subtle px-4 py-2.5">
          <Text className="text-xs text-foreground-muted">
            <T>This channel is archived and read-only.</T>
          </Text>
          <Button
            size="compact"
            tone="secondary"
            label={gt`Restore`}
            onPress={() =>
              void restoreChannel({
                environmentId,
                input: { channelId },
              }).then((outcome) => {
                reportOpenBotFailure(gt`Could not restore channel`, outcome);
              })
            }
          />
        </View>
      ) : null}

      {openTasks.length > 0 || stoppedTasks.length > 0 || waits.length > 0 ? (
        <View className="gap-2 border-b border-border-subtle bg-subtle/60 px-4 py-2.5">
          {openTasks.map((task) => {
            // An unaddressed request is the lead's until it picks who answers.
            const ownerId = task.ownerAgentId ?? channel?.leadAgentId;
            const owner = ownerId ? (botById.get(ownerId)?.name ?? ownerId) : gt`Bot`;
            return (
              <View key={task.id} className="flex-row items-center justify-between gap-2">
                <Text className="min-w-0 flex-1 text-xs text-foreground" numberOfLines={1}>
                  <T>
                    <Var>{owner}</Var> is working…
                  </T>
                </Text>
                <Button
                  size="compact"
                  tone="danger"
                  icon="stop.fill"
                  label={gt`Stop`}
                  onPress={() => void handleTaskAction(task, "stop")}
                />
              </View>
            );
          })}
          {stoppedTasks.map((task) => {
            // An unaddressed request is the lead's until it picks who answers.
            const ownerId = task.ownerAgentId ?? channel?.leadAgentId;
            const owner = ownerId ? (botById.get(ownerId)?.name ?? ownerId) : gt`Bot`;
            return (
              <View key={task.id} className="flex-row items-center justify-between gap-2">
                <Text className="min-w-0 flex-1 text-xs text-foreground-muted" numberOfLines={1}>
                  <T>
                    Paused · <Var>{owner}</Var>
                  </T>
                </Text>
                <View className="flex-row gap-1.5">
                  <Button
                    size="compact"
                    tone="secondary"
                    icon="play.fill"
                    label={gt`Resume`}
                    onPress={() => void handleTaskAction(task, "resume")}
                  />
                  <Button
                    size="compact"
                    tone="text"
                    label={gt`Cancel`}
                    onPress={() => void handleTaskAction(task, "cancel")}
                  />
                </View>
              </View>
            );
          })}
          {waits.map((wait) => {
            const botName = botById.get(wait.agentId)?.name ?? wait.agentId;
            return (
              <Text
                key={`${wait.taskId}:${wait.agentId}:${wait.reason}`}
                className="text-xs text-warning-foreground"
              >
                <T>
                  Waiting · <Var>{botName}</Var> (<Var>{wait.reason}</Var>)
                </T>
              </Text>
            );
          })}
        </View>
      ) : null}

      <ScrollView contentContainerClassName="gap-3 px-4 py-4">
        {effectiveOlderCursor !== null ? (
          <View className="items-center pb-2">
            <Button
              size="compact"
              tone="secondary"
              label={gt`Load earlier messages`}
              onPress={() => void handleLoadOlder()}
            />
          </View>
        ) : null}

        {page === null ? (
          <EmptyState
            variant="plain"
            title={gt`Loading channel…`}
            detail={gt`Fetching recent channel messages.`}
          />
        ) : allMessages.length === 0 ? (
          <EmptyState
            variant="plain"
            title={`#${page.channel.name}`}
            detail={
              page.channel.instructions ||
              page.channel.title ||
              gt`Send a message and mention a bot to start working.`
            }
          />
        ) : (
          allMessages.map((entry) => {
            const isPerson = entry.author.kind === "member";
            const quoted = entry.message.replyToMessageId
              ? messageById.get(entry.message.replyToMessageId)
              : undefined;
            const attachmentCount = entry.message.attachments?.length ?? 0;
            return (
              <Pressable
                key={entry.id}
                onLongPress={() => handleMessageActions(entry)}
                className={cn(
                  "max-w-[88%] gap-1 rounded-2xl px-3.5 py-2.5",
                  isPerson ? "self-end bg-primary/15" : "self-start bg-subtle",
                )}
              >
                <View className="flex-row items-center justify-between gap-3">
                  <Text className="font-t3-semibold text-xs text-foreground-muted">
                    {entry.author.name}
                  </Text>
                  <Pressable onPress={() => setReplyTo(entry)} hitSlop={6}>
                    <Text className="text-xs text-primary-text">
                      <T>Reply</T>
                    </Text>
                  </Pressable>
                </View>
                {quoted ? (
                  <View className="border-l-2 border-primary/50 pl-2">
                    <Text className="text-xs text-foreground-muted" numberOfLines={2}>
                      {quoted.author.name}: {openBotQuoteText(quoted.message.text)}
                    </Text>
                  </View>
                ) : null}
                <Text className="text-sm text-foreground">
                  {expandChatTagReferences(entry.message.text)}
                </Text>
                {attachmentCount > 0 ? (
                  <Text className="text-xs text-foreground-muted">
                    <T>
                      <Var>{attachmentCount}</Var> attachment(s)
                    </T>
                  </Text>
                ) : null}
              </Pressable>
            );
          })
        )}
      </ScrollView>

      {channel && !channel.archived ? (
        <View className="gap-2 border-t border-border-subtle bg-sheet px-4 py-3">
          {replyTo ? (
            <View className="flex-row items-center justify-between gap-2 rounded-lg bg-subtle px-3 py-1.5">
              <Text className="min-w-0 flex-1 text-xs text-foreground-muted" numberOfLines={1}>
                <T>
                  Replying to <Var>{replyTo.author.name}</Var>: <Var>{replyText}</Var>
                </T>
              </Text>
              <Pressable onPress={() => setReplyTo(null)}>
                <Text className="font-t3-medium text-xs text-primary-text">
                  <T>Cancel</T>
                </Text>
              </Pressable>
            </View>
          ) : null}
          {channel.members.length > 0 ? (
            <View className="flex-row flex-wrap gap-1.5">
              <Pressable
                onPress={() => appendMention(null, "everyone")}
                className="rounded-full bg-subtle px-2.5 py-1"
              >
                <Text className="text-xs text-foreground-muted">@everyone</Text>
              </Pressable>
              {channel.members.map((member) => {
                const name = botById.get(member.agentId)?.name ?? member.agentId;
                const selected = body.mentions.some(({ id }) => id == member.agentId);
                return (
                  <Pressable
                    key={member.agentId}
                    onPress={() => appendMention(member.agentId, name)}
                    className={cn(
                      "rounded-full px-2.5 py-1",
                      selected ? "bg-primary/20" : "bg-subtle",
                    )}
                  >
                    <Text
                      className={cn(
                        "text-xs",
                        selected ? "font-t3-medium text-primary-text" : "text-foreground-muted",
                      )}
                    >
                      @{name}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          ) : null}
          <View className="flex-row items-end gap-2">
            <TextInput
              value={draft}
              onChangeText={setDraft}
              placeholder={gt`Message #${{ name: channel.name }}`}
              multiline
              className="max-h-28 min-h-10 flex-1 rounded-xl border border-border-subtle bg-screen px-3 py-2 text-sm text-foreground"
            />
            <Button
              size="compact"
              tone="primary"
              icon="arrow.up"
              label={gt`Send`}
              disabled={draft.trim().length === 0 || sending}
              loading={sending}
              onPress={() => void handleSend()}
            />
          </View>
        </View>
      ) : null}
    </KeyboardAvoidingView>
  );
}
