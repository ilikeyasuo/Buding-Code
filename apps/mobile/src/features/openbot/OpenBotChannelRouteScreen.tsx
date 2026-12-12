import { useAtomValue } from "@effect/atom-react";
import { StackActions, useNavigation, useRoute, type RouteProp } from "@react-navigation/native";
import {
  OPENBOT_CHANNEL_ASSIGNMENT_LIMIT_ERROR,
  OPENBOT_LOCAL_MEMBER_ID,
  openBotChannelActiveRuns,
  openBotChannelWorkerIds,
  openBotDictatedReply,
  type ChatAttachment,
  type EnvironmentId,
  type OpenBotBot,
  type OpenBotChannelPage,
  type OpenBotChannelMessage,
  type OpenBotChannelTaskAction,
  type OpenBotChannelTaskWait,
} from "@t3tools/contracts";
import { expandChatTagReferences, leadingAddress } from "@t3tools/shared/chat-tag-references";
import {
  awaitingChannelReplies,
  channelRows,
  stoppedChannelTasks,
} from "@t3tools/shared/openbotChannelPresentation";
import { AsyncResult } from "effect/reactivity";
import { T, useGT, Var } from "gt-react-native";
import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  View,
  type ScrollViewInstance,
} from "react-native";

import { AppBar } from "../../components/ui/AppBar";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { EmptyState } from "../../components/ui/EmptyState";
import { FilePreviewModal, type FilePreviewSource } from "../../components/ui/FilePreviewModal";
import { Menu } from "../../components/ui/Menu";
import { useFormattingLocale } from "../../i18n/formattingLocale";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { readAloudController } from "../read-aloud/playback";
import { ReadAloudBar } from "../read-aloud/ReadAloudBar";
import { useReadAloudSettings } from "../read-aloud/useReadAloudSettings";
import { ChannelAvatar } from "./OpenBotAvatars";
import { OpenBotChannelComposer } from "./OpenBotChannelComposer";
import { OpenBotChannelRequests } from "./OpenBotChannelRequests";
import { ChannelTimeline, channelMessageReadAloudId } from "./OpenBotChannelTimeline";
import { reportOpenBotFailure } from "./openbotHelpers";

export interface OpenBotChannelRouteParams {
  readonly environmentId: EnvironmentId;
  readonly channelId: string;
}

/** OpenBot reads a dictated message's reply only while it is still this recent. */
const DICTATED_REPLY_LIFETIME_MS = 10 * 60_000;

export function OpenBotChannelRouteScreen() {
  const gt = useGT();
  const navigation = useNavigation();
  const route =
    useRoute<RouteProp<Record<string, OpenBotChannelRouteParams>, "SettingsOpenBotChannel">>();
  const { environmentId, channelId } = route.params;
  const pageResult = useAtomValue(
    serverEnvironment.openbotChannelLive({ environmentId, input: { channelId } }),
  );
  const page = AsyncResult.getOrElse(pageResult, () => null);
  return page ? (
    <ChannelView key={`${environmentId}:${channelId}`} environmentId={environmentId} page={page} />
  ) : (
    <View className="flex-1 bg-screen">
      <AppBar title={gt`Channel`} onBack={() => navigation.goBack()} />
      <EmptyState
        variant="plain"
        title={
          pageResult._tag === "Failure" ? gt`Could not load the channel.` : gt`Loading channel…`
        }
        detail=""
      />
    </View>
  );
}

function ChannelView(props: {
  readonly environmentId: EnvironmentId;
  readonly page: OpenBotChannelPage;
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const locale = useFormattingLocale();
  const { environmentId, page } = props;
  const channel = page.channel;
  const bots =
    AsyncResult.getOrElse(
      useAtomValue(serverEnvironment.openbotBotsLive({ environmentId, input: {} })),
      () => null,
    )?.bots ?? [];
  const summary = AsyncResult.getOrElse(
    useAtomValue(serverEnvironment.openbotChannelsLive({ environmentId, input: {} })),
    () => null,
  )?.channels.find((entry) => entry.id === channel.id);
  const send = useAtomCommand(serverEnvironment.sendOpenBotChannelMessage, {
    reportFailure: false,
  });
  const act = useAtomCommand(serverEnvironment.actOnOpenBotChannelTask, { reportFailure: false });
  const markRead = useAtomCommand(serverEnvironment.markOpenBotChannelRead, {
    reportFailure: false,
  });
  const readOlder = useAtomCommand(serverEnvironment.readOpenBotChannelOlder, {
    reportFailure: false,
  });
  const deleteMessage = useAtomCommand(serverEnvironment.deleteOpenBotChannelMessage, {
    reportFailure: false,
  });
  const restoreChannel = useAtomCommand(serverEnvironment.restoreOpenBotChannel, {
    reportFailure: false,
  });
  const [older, setOlder] = useState<OpenBotChannelPage | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [replyTo, setReplyTo] = useState<OpenBotChannelMessage | null>(null);
  const [previewFile, setPreviewFile] = useState<FilePreviewSource | null>(null);
  const [stopping, setStopping] = useState(false);
  // The unread count when the channel opened marks where the divider goes; reading clears it.
  const [unreadAtOpen] = useState(() => summary?.unreadCount ?? 0);
  const readAloud = useReadAloudSettings();
  const scrollRef = useRef<ScrollViewInstance>(null);
  const atBottom = useRef(true);

  // A message sent by dictation, found among the person's own once it lands, whose reply is read.
  const [dictated, setDictated] = useState<{
    readonly afterSequence: number;
    readonly sentAt: number;
  } | null>(null);
  const dictatedMessage =
    dictated === null
      ? undefined
      : page.messages.find(
          (entry) =>
            entry.sequence > dictated.afterSequence &&
            entry.author.kind == "member" &&
            entry.author.id == OPENBOT_LOCAL_MEMBER_ID,
        );
  const dictatedReply = dictatedMessage ? openBotDictatedReply(page, dictatedMessage.id) : null;
  const dictatedAnswer = dictatedReply?.answer ?? null;
  const dictatedSentAt = dictatedReply === null ? null : (dictated?.sentAt ?? null);
  // Each dictated message has its reply read once, even as the page keeps changing.
  const readDictation = useRef<number | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the reply aloud once its task ends, as OpenBot's "Read replies aloud" does
  useEffect(() => {
    if (dictatedSentAt === null || readDictation.current === dictatedSentAt) return;
    readDictation.current = dictatedSentAt;
    if (dictatedAnswer && Date.now() - dictatedSentAt < DICTATED_REPLY_LIFETIME_MS) {
      void readAloudController.start(
        channelMessageReadAloudId(environmentId, dictatedAnswer),
        dictatedAnswer.message.text,
        readAloud,
      );
    }
  }, [dictatedSentAt, dictatedAnswer, readAloud, environmentId]);

  const unread = summary?.unreadCount ?? 0;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells the server the person has seen the channel up to its newest message
  useEffect(() => {
    if (unread === 0 || page.throughSequence === 0) return;
    void markRead({
      environmentId,
      input: { channelId: channel.id, throughSequence: page.throughSequence },
    });
  }, [unread, page.throughSequence, environmentId, channel.id, markRead]);

  const history = page.olderCursor == null ? null : older;
  const allMessages = history
    ? [
        ...history.messages.filter((entry) => entry.sequence < page.messages[0]!.sequence),
        ...page.messages,
      ]
    : page.messages;
  const rows = channelRows(allMessages, history ? [...history.tasks, ...page.tasks] : page.tasks);
  const olderCursor = history ? history.olderCursor : page.olderCursor;
  const olderCount = history ? history.olderCount : page.olderCount;
  const unreadFromId =
    unreadAtOpen > 0
      ? (rows
          .filter(
            (row) =>
              row.kind == "message" &&
              !(
                row.entry.author.kind == "member" && row.entry.author.id == OPENBOT_LOCAL_MEMBER_ID
              ),
          )
          .at(-unreadAtOpen)?.key ??
        rows.find((row) => row.kind != "day")?.key ??
        null)
      : null;
  const memberIds = channel.members.map((member) => member.agentId);
  const members = memberIds.flatMap((id) => bots.filter((bot) => bot.id === id));
  const nameOf = (id: string | null) =>
    id === null ? gt`A member` : (bots.find((bot) => bot.id === id)?.name ?? id);

  const loadOlder = async () => {
    if (olderCursor === null || loadingOlder) return;
    setLoadingOlder(true);
    const result = await readOlder({
      environmentId,
      input: { channelId: channel.id, beforeSequence: olderCursor },
    }).finally(() => setLoadingOlder(false));
    if (result._tag !== "Success") {
      reportOpenBotFailure(gt`Could not load older messages.`, result);
      return;
    }
    const ids = new Set(allMessages.map((entry) => entry.id));
    const added = result.value.messages.filter((entry) => !ids.has(entry.id));
    setOlder({
      ...result.value,
      messages: [...added, ...allMessages],
      tasks: [...result.value.tasks, ...(history?.tasks ?? [])].filter(
        (task) =>
          (task.state == "completed" || task.state == "cancelled") &&
          !page.tasks.some((current) => current.id == task.id),
      ),
    });
  };
  const onSend = async (
    text: string,
    attachments: ReadonlyArray<ChatAttachment>,
    byDictation: boolean,
  ) => {
    const afterSequence = page.messages.at(-1)?.sequence ?? 0;
    const result = await send({
      environmentId,
      input: {
        channelId: channel.id,
        text,
        recipientAgentId: leadingAddress(text).mentions[0]?.id ?? null,
        replyToMessageId: replyTo?.id ?? null,
        attachments,
      },
    });
    if (reportOpenBotFailure(gt`Could not send the message.`, result)) return false;
    if (result._tag !== "Success") return false;
    setReplyTo(null);
    atBottom.current = true;
    setDictated(
      byDictation && readAloud.readReplies && readAloud.provider !== "off"
        ? { afterSequence, sentAt: Date.now() }
        : null,
    );
    return true;
  };
  const onTask = async (
    taskId: string,
    action: OpenBotChannelTaskAction,
    recipientAgentId: string | null = null,
  ) => {
    const result = await act({
      environmentId,
      input: { channelId: channel.id, taskId, action, recipientAgentId },
    });
    reportOpenBotFailure(gt`The channel action failed.`, result);
    return result._tag == "Success";
  };
  const stop = async (ids: ReadonlyArray<string>) => {
    if (stopping) return;
    setStopping(true);
    for (const id of ids) {
      if (!(await onTask(id, "stop"))) break;
    }
    setStopping(false);
  };
  const onDelete = (entry: OpenBotChannelMessage) => {
    Dialog.confirm({
      title: gt`Delete this message?`,
      message: gt`This removes the message for everyone in this chat. Bots can still remember it.`,
      confirmText: gt`Delete message`,
      destructive: true,
      onConfirm: async () => {
        const result = await deleteMessage({
          environmentId,
          input: { channelId: channel.id, messageId: entry.id },
        });
        if (reportOpenBotFailure(gt`Could not delete the message.`, result)) return;
        setOlder(
          (current) =>
            current && {
              ...current,
              messages: current.messages.filter((item) => item.id != entry.id),
            },
        );
        if (replyTo?.id == entry.id) setReplyTo(null);
      },
    });
  };
  const restore = async () => {
    const result = await restoreChannel({ environmentId, input: { channelId: channel.id } });
    reportOpenBotFailure(gt`Could not restore channel`, result);
  };

  const activeRuns = channel.archived ? [] : openBotChannelActiveRuns(page);
  const stopped = channel.archived ? [] : stoppedChannelTasks(page.tasks);
  const working = channel.archived ? [] : openBotChannelWorkerIds(page);
  const awaiting = channel.archived ? [] : awaitingChannelReplies(page.tasks);
  const waitText = useWaitText(channel.id, bots);
  const waits = new Map<string, ReactNode[]>();
  const notes = new Set<string>();
  for (const wait of channel.archived ? [] : (page.waits ?? [])) {
    const text = waitText(wait);
    if (!text) continue;
    const id = page.tasks.find((task) => task.id == wait.taskId)?.requestMessageId;
    if (!id || !rows.some((row) => row.key == id)) {
      notes.add(text);
      continue;
    }
    const items = waits.get(id) ?? [];
    items.push(
      <View key={wait.taskId} className="flex-row items-center justify-end gap-2 py-0.5">
        <Text className="shrink text-xs text-foreground-muted" accessibilityRole="text">
          {text}
        </Text>
        {wait.reason == "agent-busy" ? (
          <ReassignMenu
            busy
            members={members.filter((member) => member.id != wait.agentId)}
            onPick={(agentId) => void onTask(wait.taskId, "reassign", agentId)}
          />
        ) : null}
      </View>,
    );
    waits.set(id, items);
  }

  return (
    <KeyboardAvoidingView
      className="flex-1 bg-screen"
      behavior={Platform.OS === "ios" ? "padding" : undefined}
    >
      <AppBar
        title={channel.name}
        subtitle={[channel.title, gt`${{ count: memberIds.length }} members`]
          .filter(Boolean)
          .join(" · ")}
        onBack={() => navigation.goBack()}
        actions={
          channel.archived
            ? []
            : [
                {
                  icon: "gearshape",
                  accessibilityLabel: gt`Channel settings`,
                  onPress: () =>
                    navigation.dispatch(
                      StackActions.push("SettingsOpenBotChannelSettings", {
                        environmentId,
                        channelId: channel.id,
                      }),
                    ),
                },
              ]
        }
      />

      <ScrollView
        ref={scrollRef}
        className="flex-1"
        contentContainerClassName="px-4 py-4"
        keyboardShouldPersistTaps="handled"
        scrollEventThrottle={64}
        onScroll={({ nativeEvent }) => {
          const { contentOffset, contentSize, layoutMeasurement } = nativeEvent;
          atBottom.current = contentSize.height - contentOffset.y - layoutMeasurement.height < 48;
        }}
        onContentSizeChange={() => {
          if (atBottom.current) scrollRef.current?.scrollToEnd({ animated: false });
        }}
      >
        {olderCursor !== null ? (
          <View className="items-center pb-2">
            <Button
              size="compact"
              tone="secondary"
              loading={loadingOlder}
              label={
                olderCount != undefined
                  ? gt`Load ${{ count: olderCount }} older messages`
                  : gt`Load older messages`
              }
              onPress={() => {
                atBottom.current = false;
                void loadOlder();
              }}
            />
          </View>
        ) : null}
        {rows.length === 0 ? (
          <View className="items-center gap-2 py-16">
            <ChannelAvatar environmentId={environmentId} channel={channel} bots={bots} size={56} />
            <Text className="font-t3-semibold text-base text-foreground">{channel.name}</Text>
            {channel.title ? (
              <Text className="text-center text-sm text-foreground-muted">{channel.title}</Text>
            ) : null}
            {channel.instructions ? (
              <Text className="text-center text-sm text-foreground-muted">
                {channel.instructions}
              </Text>
            ) : null}
          </View>
        ) : (
          <ChannelTimeline
            environmentId={environmentId}
            rows={rows}
            messages={allMessages}
            bots={bots}
            waits={waits}
            unreadFromId={unreadFromId}
            archived={channel.archived}
            actions={{
              onReply: setReplyTo,
              onDelete,
              onPressPreview: setPreviewFile,
            }}
          />
        )}
      </ScrollView>

      <View className="gap-1.5 px-4 pt-1.5">
        {!channel.archived && memberIds.length == 0 ? (
          <Text className="text-xs text-foreground-muted">
            <T>Add bots in the channel settings to start working.</T>
          </Text>
        ) : null}
        {awaiting.length > 0 ? (
          <View className="gap-1 rounded-xl border border-border-subtle px-3 py-2">
            <Text className="font-t3-medium text-xs text-foreground">
              <T>Waiting for replies</T> · {awaiting.filter((item) => item.finished).length}/
              {awaiting.length}
            </Text>
            {awaiting.map(({ task, parent, finished }) => (
              <View key={task.id} className="flex-row items-center gap-2">
                <Text className="font-t3-medium text-xs text-foreground">
                  {nameOf(task.ownerAgentId)}
                </Text>
                <Text className="min-w-0 flex-1 text-xs text-foreground-muted" numberOfLines={1}>
                  {expandChatTagReferences(task.instruction).slice(0, 160)}
                </Text>
                <Text className="text-xs text-foreground-muted">
                  {task.state == "queued" ? (
                    <T>Asked</T>
                  ) : task.state == "completed" ? (
                    <T>Replied</T>
                  ) : finished ? (
                    <T>Failed</T>
                  ) : (
                    <T>Working</T>
                  )}
                </Text>
                {task.state == "completed" && parent.ownerAgentId ? (
                  <Text className="text-xs text-foreground-muted">
                    <T>
                      <Var>{nameOf(parent.ownerAgentId)}</Var> reads it next
                    </T>
                  </Text>
                ) : null}
                {!finished ? (
                  <Button
                    size="compact"
                    tone="text"
                    label={gt`Stop`}
                    disabled={stopping}
                    onPress={() => void stop([task.id])}
                  />
                ) : null}
              </View>
            ))}
          </View>
        ) : null}
        {working.length > 0 || activeRuns.length > 0 ? (
          <View className="flex-row items-center gap-2">
            <View className="size-1.5 rounded-full bg-success" />
            <Text className="min-w-0 flex-1 text-xs text-foreground-muted" numberOfLines={1}>
              {working.length === 1 ? (
                <T context="after a bot's name">
                  <Var>{working.map(nameOf).join(", ")}</Var> is working
                </T>
              ) : working.length > 1 ? (
                <T context="after several bots' names">
                  <Var>{new Intl.ListFormat(locale).format(working.map(nameOf))}</Var> are working
                </T>
              ) : null}
            </Text>
            {activeRuns.length == 0 ? null : (
              <Button
                size="compact"
                tone="secondary"
                icon="stop.fill"
                label={gt`Stop`}
                disabled={stopping}
                onPress={() => void stop(activeRuns)}
              />
            )}
          </View>
        ) : null}
        {[...notes].map((note) => (
          <Text key={note} className="text-xs text-foreground-muted">
            {note}
          </Text>
        ))}
        {stopped.map((task) => {
          const owners = new Set(
            page.tasks.flatMap((item) =>
              item.rootTaskId == task.rootTaskId && item.ownerAgentId ? [item.ownerAgentId] : [],
            ),
          );
          return (
            <View
              key={task.id}
              className="gap-1.5 rounded-xl border border-border-subtle bg-sheet px-3 py-2"
            >
              <Text className="text-xs text-foreground" numberOfLines={2}>
                <Text className="font-t3-semibold text-xs text-foreground">
                  {nameOf(task.ownerAgentId)}
                </Text>{" "}
                {expandChatTagReferences(task.instruction)}
              </Text>
              {task.error == OPENBOT_CHANNEL_ASSIGNMENT_LIMIT_ERROR ? (
                <Text className="text-xs text-foreground-muted">
                  {owners.size > 1 ? (
                    <T>
                      <Var>{new Intl.ListFormat(locale).format([...owners].map(nameOf))}</Var>{" "}
                      handed this task to each other too many times. It stopped so it does not loop.
                    </T>
                  ) : (
                    <T>
                      Members handed this task to each other too many times. It stopped so it does
                      not loop.
                    </T>
                  )}
                </Text>
              ) : task.error ? (
                <Text className="text-xs text-foreground-muted" numberOfLines={2}>
                  {task.error}
                </Text>
              ) : null}
              <View className="flex-row flex-wrap items-center justify-end gap-1.5">
                {task.ownerAgentId === null || memberIds.includes(task.ownerAgentId) ? (
                  <Button
                    size="compact"
                    tone="primary"
                    label={gt`Continue`}
                    onPress={() => void onTask(task.id, "resume")}
                  />
                ) : null}
                <ReassignMenu
                  members={members.filter((member) => member.id !== task.ownerAgentId)}
                  onPick={(agentId) => void onTask(task.id, "reassign", agentId)}
                />
                <Button
                  size="compact"
                  tone="text"
                  label={gt`Cancel task`}
                  onPress={() => void onTask(task.id, "cancel")}
                />
              </View>
            </View>
          );
        })}
      </View>

      {!channel.archived && summary?.threads?.length ? (
        <OpenBotChannelRequests
          environmentId={environmentId}
          threads={summary.threads}
          members={members}
        />
      ) : null}
      <ReadAloudBar environmentId={environmentId} threadId={`openbot-channel:${channel.id}`} />
      {channel.archived ? (
        <View className="flex-row items-center gap-3 border-t border-border-subtle px-4 py-3">
          <Text className="min-w-0 flex-1 text-sm text-foreground-muted">
            <T>This channel was deleted. You can read it, but not post in it.</T>
          </Text>
          <Button
            size="compact"
            tone="secondary"
            label={gt`Restore channel`}
            onPress={() => void restore()}
          />
        </View>
      ) : (
        <OpenBotChannelComposer
          environmentId={environmentId}
          channel={channel}
          bots={bots}
          replyTo={replyTo}
          onCancelReply={() => setReplyTo(null)}
          onPressPreview={setPreviewFile}
          onSend={onSend}
        />
      )}
      <FilePreviewModal source={previewFile} onRequestClose={() => setPreviewFile(null)} />
    </KeyboardAvoidingView>
  );
}

function ReassignMenu(props: {
  readonly busy?: boolean;
  readonly members: ReadonlyArray<OpenBotBot>;
  readonly onPick: (agentId: string) => void;
}) {
  const gt = useGT();
  if (props.members.length === 0) return null;
  const label = props.busy ? gt`Ask someone else` : gt`Reassign`;
  return (
    <Menu
      accessible
      accessibilityRole="button"
      accessibilityLabel={label}
      actions={props.members.map((member) => ({ id: member.id, title: member.name }))}
      onPressAction={({ nativeEvent }) => props.onPick(nativeEvent.event)}
    >
      <View className="rounded-full px-2.5 py-1">
        <Text className="font-t3-medium text-xs text-primary-text">{label}</Text>
      </View>
    </Menu>
  );
}

function useWaitText(channelId: string, bots: ReadonlyArray<OpenBotBot>) {
  const gt = useGT();
  const locale = useFormattingLocale();
  const nameOf = (id: string | undefined) => bots.find((bot) => bot.id == id)?.name;
  return (wait: OpenBotChannelTaskWait) => {
    const name = nameOf(wait.agentId);
    if (!name) return null;
    if (wait.reason == "resource") {
      const holder = nameOf(wait.holderAgentId);
      if (holder && wait.resource == "browser")
        return gt`Waiting - ${{ holder }} uses the browser before ${{ name }}`;
      if (holder && wait.folderName)
        return gt`Waiting - ${{ holder }} uses the folder ${{ folder: wait.folderName }} before ${{ name }}`;
    }
    if (wait.reason == "channel-full") {
      const names = (wait.workingAgentIds ?? []).flatMap((id) => nameOf(id) ?? []);
      if (names.length)
        return gt`Waiting - ${{ name }} starts when a place is free. Working now: ${{ working: new Intl.ListFormat(locale).format(names) }}`;
    }
    if (wait.reason == "agent-working")
      return gt`Waiting - ${{ name }} starts after its current work`;
    if (wait.reason == "agent-busy") {
      return wait.channelId != channelId && wait.channelName
        ? gt`Waiting - ${{ name }} is working in ${{ channel: wait.channelName }}`
        : gt`Waiting - ${{ name }} finishes another task first`;
    }
    return gt`Waiting - ${{ name }} starts when a running task ends`;
  };
}
