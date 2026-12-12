import { leadingAddress, expandChatTagReferences } from "@t3tools/shared/chat-tag-references";
import { openBotQuoteText } from "@t3tools/shared/openbotQuote";
import {
  appendOpenBotMention,
  editOpenBotMentionDraft,
  emptyOpenBotMentionDraft,
  serializeOpenBotMentionDraft,
} from "@t3tools/shared/openbotMentionDraft";
import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { OpenBotChannelMessage, OpenBotChannelTask } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { msg } from "gt-i18n";
import { useEffect, useState } from "react";
import { useNavigation, useRoute, type StackNavigationProp } from "nitro-ui-navigation";
import { ScrollView, ScrollViewContent, Text, TextInput, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import type { SettingsRoutes } from "../../routes.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { Button } from "../../ui/Button.tsx";
import { NavigationBar } from "../../ui/NavigationBar.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useSafeArea } from "../../ui/safeArea.ts";
import { useTheme } from "../../ui/theme.ts";
import { confirmAlert } from "../../ui/uikit.ts";
import { reportOpenBotFailure } from "./openbotHelpers.ts";

type Navigation = StackNavigationProp<SettingsRoutes>;

export function OpenBotChannelScreen() {
  const m = useMessages();
  const theme = useTheme();
  const insets = useSafeArea();
  const navigation = useNavigation<Navigation>();
  const { environmentId, channelId } = useRoute().params as SettingsRoutes["OpenBotChannel"];

  const pageResult = useAtomValue(
    serverEnvironment.openbotChannelLive({ environmentId, input: { channelId } }),
  );
  const botsResult = useAtomValue(serverEnvironment.openbotBotsLive({ environmentId, input: {} }));

  const [body, setBody] = useState(emptyOpenBotMentionDraft);
  const draft = body.text;
  const setDraft = (text: string) => setBody((current) => editOpenBotMentionDraft(current, text));
  const [inputResetKey, setInputResetKey] = useState(0);
  const [replyTo, setReplyTo] = useState<OpenBotChannelMessage | null>(null);
  const [olderMessages, setOlderMessages] = useState<OpenBotChannelMessage[]>([]);
  const [olderCursor, setOlderCursor] = useState<number | null | undefined>(undefined);
  const [sending, setSending] = useState(false);

  const page = AsyncResult.getOrElse(pageResult, () => null);
  const bots = AsyncResult.getOrElse(botsResult, () => null)?.bots ?? [];
  const botById = new Map(bots.map((bot) => [bot.id, bot]));
  const channel = page?.channel ?? null;
  const latestSequence = page?.messages.at(-1)?.sequence ?? 0;

  useEffect(() => {
    if (latestSequence <= 0) return;
    void runAtomCommand(appAtomRegistry, serverEnvironment.markOpenBotChannelRead, {
      environmentId,
      input: { channelId, throughSequence: latestSequence },
    });
  }, [channelId, environmentId, latestSequence]);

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
  const messageById = new Map(allMessages.map((entry) => [entry.id, entry]));

  const appendMention = (agentId: string | null, label: string) => {
    const next = appendOpenBotMention(body, agentId == null ? null : { id: agentId, name: label });
    if (next === body) return;
    setBody(next);
    setInputResetKey((k) => k + 1);
  };

  const handleSend = async () => {
    const text = serializeOpenBotMentionDraft(body).trim();
    if (!text || sending || channel?.archived) return;
    setSending(true);
    const outcome = await runAtomCommand(
      appAtomRegistry,
      serverEnvironment.sendOpenBotChannelMessage,
      {
        environmentId,
        input: {
          channelId,
          text,
          recipientAgentId: leadingAddress(text).mentions[0]?.id ?? null,
          replyToMessageId: replyTo?.id ?? null,
          attachments: [],
        },
      },
    ).finally(() => setSending(false));
    if (!reportOpenBotFailure(m(msg("Could not send message")), outcome, m)) {
      setBody(emptyOpenBotMentionDraft);
      setInputResetKey((k) => k + 1);
      setReplyTo(null);
    }
  };

  const handleTaskAction = async (
    task: OpenBotChannelTask,
    action: "stop" | "resume" | "cancel",
  ) => {
    const outcome = await runAtomCommand(
      appAtomRegistry,
      serverEnvironment.actOnOpenBotChannelTask,
      {
        environmentId,
        input: { channelId, taskId: task.id, action, recipientAgentId: null },
      },
    );
    reportOpenBotFailure(m(msg("Could not update task")), outcome, m);
  };

  const handleLoadOlder = async () => {
    if (effectiveOlderCursor === null) return;
    const outcome = await runAtomCommand(
      appAtomRegistry,
      serverEnvironment.readOpenBotChannelOlder,
      { environmentId, input: { channelId, beforeSequence: effectiveOlderCursor } },
    );
    if (outcome._tag === "Success") {
      setOlderMessages((prev) => [...outcome.value.messages, ...prev]);
      setOlderCursor(outcome.value.olderCursor);
    } else {
      reportOpenBotFailure(m(msg("Could not load earlier messages")), outcome, m);
    }
  };

  const handleDeleteMessage = async (entry: OpenBotChannelMessage) => {
    const confirmed = await confirmAlert({
      title: m(msg("Delete message")),
      message: expandChatTagReferences(entry.message.text).slice(0, 140),
      confirmTitle: m(msg("Delete")),
      destructive: true,
    });
    if (!confirmed) return;
    const outcome = await runAtomCommand(
      appAtomRegistry,
      serverEnvironment.deleteOpenBotChannelMessage,
      { environmentId, input: { channelId, messageId: entry.id } },
    );
    reportOpenBotFailure(m(msg("Could not delete message")), outcome, m);
  };

  const handleRestore = async () => {
    const outcome = await runAtomCommand(appAtomRegistry, serverEnvironment.restoreOpenBotChannel, {
      environmentId,
      input: { channelId },
    });
    reportOpenBotFailure(m(msg("Could not restore channel")), outcome, m);
  };

  return (
    <View layout={{ flex: 1 }} style={{ background: theme.screen }}>
      <NavigationBar
        title={{ text: channel ? `#${channel.name}` : m(msg("Channel")) }}
        actions={{
          items: [{ id: "settings", title: m(msg("Channel settings")), systemImage: "gearshape" }],
          onSelect: (id) => {
            if (id === "settings") {
              navigation.push("OpenBotChannelSettings", { environmentId, channelId });
            }
          },
        }}
      />

      {channel?.archived ? (
        <View
          layout={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            paddingLeft: 16,
            paddingRight: 16,
            paddingTop: 10,
            paddingBottom: 10,
          }}
          style={{ background: theme.subtle }}
        >
          <Text fontSize={13} color={theme.secondary}>
            {m(msg("This channel is archived and read-only."))}
          </Text>
          <Button
            compact
            tone="secondary"
            label={m(msg("Restore"))}
            onPress={() => void handleRestore()}
          />
        </View>
      ) : null}

      {openTasks.length > 0 || stoppedTasks.length > 0 || waits.length > 0 ? (
        <View
          layout={{
            gap: 8,
            paddingLeft: 16,
            paddingRight: 16,
            paddingTop: 10,
            paddingBottom: 10,
          }}
          style={{ background: theme.subtle }}
        >
          {openTasks.map((task) => {
            // An unaddressed request is the lead's until it picks who answers.
            const ownerId = task.ownerAgentId ?? channel?.leadAgentId;
            const owner = ownerId ? (botById.get(ownerId)?.name ?? ownerId) : m(msg("Bot"));
            return (
              <View
                key={task.id}
                layout={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                }}
              >
                <Text fontSize={13} color={theme.foreground} layout={{ flex: 1 }}>
                  {`${owner} ${m(msg("is working…"))}`}
                </Text>
                <Button
                  compact
                  tone="danger"
                  label={m(msg("Stop"))}
                  onPress={() => void handleTaskAction(task, "stop")}
                />
              </View>
            );
          })}
          {stoppedTasks.map((task) => {
            // An unaddressed request is the lead's until it picks who answers.
            const ownerId = task.ownerAgentId ?? channel?.leadAgentId;
            const owner = ownerId ? (botById.get(ownerId)?.name ?? ownerId) : m(msg("Bot"));
            return (
              <View
                key={task.id}
                layout={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                }}
              >
                <Text fontSize={13} color={theme.secondary} layout={{ flex: 1 }}>
                  {`${m(msg("Paused"))} · ${owner}`}
                </Text>
                <View layout={{ flexDirection: "row", gap: 6 }}>
                  <Button
                    compact
                    tone="secondary"
                    label={m(msg("Resume"))}
                    onPress={() => void handleTaskAction(task, "resume")}
                  />
                  <Button
                    compact
                    tone="text"
                    label={m(msg("Cancel"))}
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
                fontSize={12}
                color={theme.warning}
              >
                {`${m(msg("Waiting"))} · ${botName} (${wait.reason})`}
              </Text>
            );
          })}
        </View>
      ) : null}

      <ScrollView layout={{ flex: 1 }}>
        <ScrollViewContent
          layout={{
            gap: 10,
            paddingLeft: 16,
            paddingRight: 16,
            paddingTop: 12,
            paddingBottom: 16,
          }}
        >
          {effectiveOlderCursor !== null ? (
            <Button
              compact
              tone="secondary"
              label={m(msg("Load earlier messages"))}
              onPress={() => void handleLoadOlder()}
            />
          ) : null}
          {page === null ? (
            <Text fontSize={15} color={theme.secondary}>
              {m(msg("Loading channel…"))}
            </Text>
          ) : allMessages.length === 0 ? (
            <View layout={{ gap: 6, paddingTop: 24 }}>
              <Text fontSize={18} fontWeight="semibold" color={theme.foreground}>
                {`#${page.channel.name}`}
              </Text>
              <Text fontSize={14} color={theme.secondary} numberOfLines={0}>
                {page.channel.instructions ||
                  page.channel.title ||
                  m(msg("Send a message and mention a bot to start working."))}
              </Text>
            </View>
          ) : (
            allMessages.map((entry) => {
              const isPerson = entry.author.kind === "member";
              const quoted = entry.message.replyToMessageId
                ? messageById.get(entry.message.replyToMessageId)
                : undefined;
              const attachmentCount = entry.message.attachments?.length ?? 0;
              return (
                <View
                  key={entry.id}
                  layout={{
                    alignSelf: isPerson ? "flex-end" : "flex-start",
                    gap: 4,
                    paddingLeft: 14,
                    paddingRight: 14,
                    paddingTop: 10,
                    paddingBottom: 10,
                  }}
                  style={{
                    background: isPerson ? theme.subtleStrong : theme.groupedCard,
                    cornerRadius: 16,
                  }}
                >
                  <View
                    layout={{
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 12,
                    }}
                  >
                    <Text fontSize={12} fontWeight="semibold" color={theme.secondary}>
                      {entry.author.name}
                    </Text>
                    <View layout={{ flexDirection: "row", gap: 10 }}>
                      <Pressable onPress={() => setReplyTo(entry)}>
                        <Text fontSize={12} color={theme.primaryText}>
                          {m(msg("Reply"))}
                        </Text>
                      </Pressable>
                      <Pressable onPress={() => void handleDeleteMessage(entry)}>
                        <Text fontSize={12} color={theme.danger}>
                          {m(msg("Delete"))}
                        </Text>
                      </Pressable>
                    </View>
                  </View>
                  {quoted ? (
                    <Text fontSize={12} color={theme.tertiary} numberOfLines={2}>
                      {`> ${quoted.author.name}: ${openBotQuoteText(quoted.message.text)}`}
                    </Text>
                  ) : null}
                  <Text fontSize={15} color={theme.foreground} numberOfLines={0}>
                    {expandChatTagReferences(entry.message.text)}
                  </Text>
                  {attachmentCount > 0 ? (
                    <Text fontSize={12} color={theme.secondary}>
                      {`${attachmentCount} ${m(msg("attachment(s)"))}`}
                    </Text>
                  ) : null}
                </View>
              );
            })
          )}
        </ScrollViewContent>
      </ScrollView>

      {channel && !channel.archived ? (
        <View
          layout={{
            gap: 8,
            paddingLeft: 16,
            paddingRight: 16,
            paddingTop: 10,
            paddingBottom: Math.max(12, insets.bottom),
          }}
          style={{ background: theme.groupedCard }}
        >
          {replyTo ? (
            <View
              layout={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
              }}
            >
              <Text fontSize={12} color={theme.secondary} numberOfLines={1} layout={{ flex: 1 }}>
                {`${m(msg("Replying to"))} ${replyTo.author.name}: ${openBotQuoteText(replyTo.message.text)}`}
              </Text>
              <Pressable onPress={() => setReplyTo(null)}>
                <Text fontSize={12} color={theme.primaryText}>
                  {m(msg("Cancel"))}
                </Text>
              </Pressable>
            </View>
          ) : null}
          {channel.members.length > 0 ? (
            <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
              <Pressable onPress={() => appendMention(null, "everyone")}>
                <View
                  layout={{ paddingLeft: 10, paddingRight: 10, paddingTop: 4, paddingBottom: 4 }}
                  style={{ background: theme.subtle, cornerRadius: 12 }}
                >
                  <Text fontSize={12} color={theme.secondary}>
                    @everyone
                  </Text>
                </View>
              </Pressable>
              {channel.members.map((member) => {
                const name = botById.get(member.agentId)?.name ?? member.agentId;
                const selected = body.mentions.some(({ id }) => id == member.agentId);
                return (
                  <Pressable
                    key={member.agentId}
                    onPress={() => appendMention(member.agentId, name)}
                  >
                    <View
                      layout={{
                        paddingLeft: 10,
                        paddingRight: 10,
                        paddingTop: 4,
                        paddingBottom: 4,
                      }}
                      style={{
                        background: selected ? theme.primary : theme.subtle,
                        cornerRadius: 12,
                      }}
                    >
                      <Text
                        fontSize={12}
                        color={selected ? theme.primaryForeground : theme.secondary}
                      >
                        {`@${name}`}
                      </Text>
                    </View>
                  </Pressable>
                );
              })}
            </View>
          ) : null}
          <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <View
              layout={{
                flex: 1,
                paddingLeft: 12,
                paddingRight: 12,
                paddingTop: 6,
                paddingBottom: 6,
              }}
              style={{ background: theme.screen, cornerRadius: 14 }}
            >
              <TextInput
                key={inputResetKey}
                defaultValue={draft}
                placeholder={`#${channel.name}`}
                multiline
                onTextChanged={(change) => setDraft(change.text)}
                layout={{ minHeight: 32 }}
              />
            </View>
            <Button
              compact
              tone="primary"
              label={m(msg("Send"))}
              disabled={draft.trim().length === 0 || sending}
              onPress={() => void handleSend()}
            />
          </View>
        </View>
      ) : null}
    </View>
  );
}
