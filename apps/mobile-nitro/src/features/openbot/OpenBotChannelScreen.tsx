import { trackOpenBotChannelRead } from "@t3tools/client-runtime/state/thread-status";
import { AuthAccessWriteScope } from "@t3tools/contracts";
import { useEnvironmentScope } from "../../state/server.ts";
import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  OPENBOT_CHANNEL_ASSIGNMENT_LIMIT_ERROR,
  isOwnOpenBotMessage,
  openBotChannelActiveRuns,
  openBotChannelWorkerIds,
  ThreadId,
  type AssistantCitation,
  type ChatAttachment,
  type EnvironmentId,
  type OpenBotBot,
  type OpenBotChannel,
  type OpenBotChannelDecisionRoute,
  type OpenBotChannelMessage,
  type OpenBotChannelPage,
  type OpenBotChannelStepKind,
  type OpenBotChannelTaskAction,
  type OpenBotChannelTaskWait,
  type OpenBotChannelWorkStep,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { formatAssistantCitationHref } from "@t3tools/shared/assistantCitations";
import { leadingAddress } from "@t3tools/shared/chat-tag-references";
import {
  awaitingChannelReplies,
  channelRows,
  channelTaskInlineInstruction,
  channelTaskInstructionPreview,
  stoppedChannelTasks,
  type ChannelRow,
} from "@t3tools/shared/openbotChannelPresentation";
import {
  appendOpenBotMention,
  editOpenBotMentionDraft,
  emptyOpenBotMentionDraft,
  insertOpenBotMention,
  serializeOpenBotMentionDraft,
  type OpenBotMentionDraft,
} from "@t3tools/shared/openbotMentionDraft";
import { openBotQuoteText } from "@t3tools/shared/openbotQuote";
import { AsyncResult } from "effect/reactivity";
import { msg } from "gt-i18n";
import {
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  type ComponentRef,
  type ReactNode,
} from "react";
import { useNavigation, useRoute, type StackNavigationProp } from "nitro-ui-navigation";
import {
  List,
  ListDataSource,
  ScrollView,
  ScrollViewContent,
  Text,
  TextInput,
  View,
  type ListRenderers,
} from "nitro-ui-renderer";

import { useFormattingLocale, useMessages } from "../../i18n/messages.ts";
import type { SettingsRoutes } from "../../routes.ts";
import { discardAttachmentFiles } from "../../state/attachmentCache.ts";
import {
  attachmentSendBlockReason,
  pickDraftAttachments,
  previewDraftAttachments,
  removeDraftAttachment,
  restoreDraftAttachments,
  takeDraftAttachments,
  uploadAttachmentsForSend,
  useAttachmentUploadStatuses,
  useDraftAttachments,
} from "../../state/composerAttachments.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { Button } from "../../ui/Button.tsx";
import { KeyboardInset } from "../../ui/KeyboardInset.tsx";
import { NavigationBar } from "../../ui/NavigationBar.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useSafeArea } from "../../ui/safeArea.ts";
import { useTheme } from "../../ui/theme.ts";
import { alert, chooseOption, confirmAlert } from "../../ui/uikit.ts";
import { AttachButton, AttachmentStrip } from "../thread/AttachmentStrip.tsx";
import { readAloudController } from "../voice/ReadAloud.tsx";
import { useVoiceConversation, VoiceConversationBar } from "../voice/VoiceConversation.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { useDictation } from "../thread/dictation.ts";
import { resolveVoiceComposerPresentation } from "../voice/voiceInputPresentation.ts";
import { ChannelAvatar, MemberAvatar } from "./OpenBotAvatars.tsx";
import { OpenBotChannelRequests } from "./OpenBotChannelRequests.tsx";
import { ChannelTimelineRow, type ChannelTimelineActions } from "./OpenBotChannelTimeline.tsx";
import { reportOpenBotFailure } from "./openbotHelpers.ts";

type Navigation = StackNavigationProp<SettingsRoutes>;

type ChannelListRows = {
  older: {
    readonly label: string;
    readonly loading: boolean;
    readonly onPress: () => void;
  };
  empty: {
    readonly environmentId: EnvironmentId;
    readonly channel: OpenBotChannel;
    readonly bots: ReadonlyArray<OpenBotBot>;
    readonly foregroundColor: string;
    readonly secondaryColor: string;
  };
  row: {
    readonly threadRef: ScopedThreadRef;
    readonly row: ChannelRow;
    readonly messages: ReadonlyArray<OpenBotChannelMessage>;
    readonly bots: ReadonlyArray<OpenBotBot>;
    readonly waits: ReadonlyArray<ReactNode> | undefined;
    readonly decisionRoutes: Readonly<Record<string, OpenBotChannelDecisionRoute>> | undefined;
    readonly unreadFromId: string | null;
    readonly archived: boolean;
    readonly actions: ChannelTimelineActions;
  };
};

const channelListRenderers: ListRenderers<ChannelListRows> = {
  older: ({ item }) => (
    <View layout={{ alignItems: "center", paddingBottom: 8 }}>
      <Button
        compact
        tone="secondary"
        disabled={item.data.loading}
        label={item.data.label}
        onPress={item.data.onPress}
      />
    </View>
  ),
  empty: ({ item }) => (
    <View layout={{ alignItems: "center", gap: 8, paddingTop: 64, paddingBottom: 64 }}>
      <ChannelAvatar
        environmentId={item.data.environmentId}
        channel={item.data.channel}
        bots={item.data.bots}
        size={56}
      />
      <Text fontSize={17} fontWeight="semibold" color={item.data.foregroundColor}>
        {item.data.channel.name}
      </Text>
      {item.data.channel.title ? (
        <Text fontSize={14} color={item.data.secondaryColor} numberOfLines={0}>
          {item.data.channel.title}
        </Text>
      ) : null}
      {item.data.channel.instructions ? (
        <Text fontSize={14} color={item.data.secondaryColor} numberOfLines={0}>
          {item.data.channel.instructions}
        </Text>
      ) : null}
    </View>
  ),
  row: ({ item }) => (
    <ChannelTimelineRow
      threadRef={item.data.threadRef}
      row={item.data.row}
      messages={item.data.messages}
      bots={item.data.bots}
      waits={item.data.waits}
      decisionRoutes={item.data.decisionRoutes}
      unreadFromId={item.data.unreadFromId}
      archived={item.data.archived}
      actions={item.data.actions}
    />
  ),
};

export function OpenBotChannelScreen() {
  const m = useMessages();
  const theme = useTheme();
  const { environmentId, channelId } = useRoute().params as SettingsRoutes["OpenBotChannel"];
  const pageResult = useAtomValue(
    serverEnvironment.openbotChannelLive({ environmentId, input: { channelId } }),
  );
  const page = AsyncResult.getOrElse(pageResult, () => null);
  if (page) {
    return (
      <ChannelView
        key={`${environmentId}:${channelId}`}
        environmentId={environmentId}
        page={page}
      />
    );
  }
  return (
    <View layout={{ flex: 1 }} style={{ background: theme.screen }}>
      <NavigationBar title={{ text: m(msg("Channel")) }} />
      <Text fontSize={15} color={theme.secondary} layout={{ padding: 16 }}>
        {pageResult._tag === "Failure"
          ? m(msg("Could not load the channel."))
          : m(msg("Loading channel…"))}
      </Text>
    </View>
  );
}

function ChannelView(props: {
  readonly environmentId: EnvironmentId;
  readonly page: OpenBotChannelPage;
}) {
  const m = useMessages();
  const theme = useTheme();
  const locale = useFormattingLocale();
  const navigation = useNavigation<Navigation>();
  const { environmentId, page } = props;
  const canAdmin = useEnvironmentScope(environmentId, AuthAccessWriteScope);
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
  const [older, setOlder] = useState<OpenBotChannelPage | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [replyTo, setReplyTo] = useState<OpenBotChannelMessage | null>(null);
  const [pendingCitation, setPendingCitation] = useState<{
    readonly snippet: string;
    readonly nonce: number;
  } | null>(null);
  const [stopping, setStopping] = useState(false);
  const [stepsOpen, setStepsOpen] = useState(false);
  const [awaitingOpen, setAwaitingOpen] = useState(false);
  const [stoppedOpen, setStoppedOpen] = useState(false);
  const [nearBottom, setNearBottom] = useState(true);
  const [jumpTarget, setJumpTarget] = useState<{
    readonly key: string;
    readonly nonce: number;
  } | null>(null);
  const maxScrollYRef = useRef(0);
  const lastScrollYRef = useRef(0);
  const autoMentionRef = useRef<((agentId: string, name: string) => void) | null>(null);
  // The unread count when the channel opened marks where the divider goes; reading clears it.
  const [unreadAtOpen] = useState(() => summary?.unreadCount ?? 0);
  // Attachments and links resolve against the environment; this ref only names the channel.
  const threadRef = useMemo(
    () => ({ environmentId, threadId: ThreadId.make(`openbot-channel:${channel.id}`) }),
    [environmentId, channel.id],
  );

  const [readOnView] = useState(trackOpenBotChannelRead);
  useEffect(() => {
    const input = readOnView(summary, page.throughSequence);
    if (!input) return;
    void runAtomCommand(appAtomRegistry, serverEnvironment.markOpenBotChannelRead, {
      environmentId,
      input,
    });
  }, [readOnView, summary, page.throughSequence, environmentId]);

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
          .filter((row) => row.kind == "message" && !isOwnOpenBotMessage(row.entry))
          .at(-unreadAtOpen)?.key ??
        rows.find((row) => row.kind != "day")?.key ??
        null)
      : null;
  const memberIds = channel.members.map((member) => member.agentId);
  const members = memberIds.flatMap((id) => bots.filter((bot) => bot.id === id));
  const nameOf = (id: string | null) =>
    id === null ? m(msg("A member")) : (bots.find((bot) => bot.id === id)?.name ?? id);
  const listOf = (names: ReadonlyArray<string>) => new Intl.ListFormat(locale).format(names);

  const loadOlder = async () => {
    if (olderCursor === null || loadingOlder) return;
    setLoadingOlder(true);
    const result = await runAtomCommand(
      appAtomRegistry,
      serverEnvironment.readOpenBotChannelOlder,
      { environmentId, input: { channelId: channel.id, beforeSequence: olderCursor } },
    ).finally(() => setLoadingOlder(false));
    if (result._tag !== "Success") {
      reportOpenBotFailure(m(msg("Could not load older messages.")), result, m);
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
  const onSend = async (text: string, attachments: ReadonlyArray<ChatAttachment>) => {
    const result = await runAtomCommand(
      appAtomRegistry,
      serverEnvironment.sendOpenBotChannelMessage,
      {
        environmentId,
        input: {
          channelId: channel.id,
          text,
          recipientAgentId: leadingAddress(text).mentions[0]?.id ?? null,
          replyToMessageId: replyTo?.id ?? null,
          attachments,
        },
      },
    );
    if (reportOpenBotFailure(m(msg("Could not send the message.")), result, m)) return false;
    if (result._tag !== "Success") return false;
    setReplyTo(null);
    setJumpTarget(null);
    setNearBottom(true);
    return true;
  };
  const onTask = async (
    taskId: string,
    action: OpenBotChannelTaskAction,
    recipientAgentId: string | null = null,
  ) => {
    const result = await runAtomCommand(
      appAtomRegistry,
      serverEnvironment.actOnOpenBotChannelTask,
      { environmentId, input: { channelId: channel.id, taskId, action, recipientAgentId } },
    );
    reportOpenBotFailure(m(msg("The channel action failed.")), result, m);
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
  const reassign = async (taskId: string, candidates: ReadonlyArray<OpenBotBot>, busy: boolean) => {
    const index = await chooseOption(
      busy ? m(msg("Ask someone else")) : m(msg("Reassign")),
      candidates.map((member) => ({ title: member.name, selected: false })),
    );
    const picked = candidates[index];
    if (picked) await onTask(taskId, "reassign", picked.id);
  };
  const onDelete = async (entry: OpenBotChannelMessage) => {
    const confirmed = await confirmAlert({
      title: m(msg("Delete this message?")),
      message: m(
        msg("This removes the message for everyone in this chat. Bots can still remember it."),
      ),
      confirmTitle: m(msg("Delete message")),
      destructive: true,
    });
    if (!confirmed) return;
    const result = await runAtomCommand(
      appAtomRegistry,
      serverEnvironment.deleteOpenBotChannelMessage,
      { environmentId, input: { channelId: channel.id, messageId: entry.id } },
    );
    if (reportOpenBotFailure(m(msg("Could not delete the message.")), result, m)) return;
    setOlder(
      (current) =>
        current && {
          ...current,
          messages: current.messages.filter((item) => item.id != entry.id),
        },
    );
    if (replyTo?.id == entry.id) setReplyTo(null);
  };
  const restore = async () => {
    const result = await runAtomCommand(appAtomRegistry, serverEnvironment.restoreOpenBotChannel, {
      environmentId,
      input: { channelId: channel.id },
    });
    reportOpenBotFailure(m(msg("Could not restore channel")), result, m);
  };

  const activeRuns = channel.archived ? [] : openBotChannelActiveRuns(page);
  const stopped = channel.archived ? [] : stoppedChannelTasks(page.tasks);
  const working = channel.archived ? [] : openBotChannelWorkerIds(page);
  const workingSteps: readonly OpenBotChannelWorkStep[] = channel.archived
    ? []
    : (page.workingSteps ?? []);
  const showSteps = stepsOpen && workingSteps.length > 0;
  const latestStep = workingSteps.at(-1) ?? null;
  let latestRunningStepId: string | null = null;
  for (let index = workingSteps.length - 1; index >= 0; index -= 1) {
    const step = workingSteps[index];
    if (step?.status === "running") {
      latestRunningStepId = step.id;
      break;
    }
  }
  const multiWorker = new Set([...working, ...workingSteps.map((step) => step.agentId)]).size > 1;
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
    const others = members.filter((member) => member.id != wait.agentId);
    const items = waits.get(id) ?? [];
    items.push(
      <View
        key={wait.taskId}
        layout={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "flex-end",
          gap: 8,
          paddingTop: 2,
          paddingBottom: 2,
        }}
      >
        <Text fontSize={12} color={theme.secondary} numberOfLines={0} layout={{ flexShrink: 1 }}>
          {text}
        </Text>
        {wait.reason == "agent-busy" && others.length > 0 ? (
          <Button
            compact
            tone="text"
            label={m(msg("Ask someone else"))}
            onPress={() => void reassign(wait.taskId, others, true)}
          />
        ) : null}
      </View>,
    );
    waits.set(id, items);
  }

  const jumpToMessage = (messageId: string) => {
    if (!rows.some((row) => row.key === messageId)) return;
    setNearBottom(false);
    setJumpTarget((prev) => ({ key: messageId, nonce: (prev?.nonce ?? 0) + 1 }));
  };

  const handleReply = (entry: OpenBotChannelMessage) => {
    setReplyTo(entry);
    if (entry.author.kind === "agent" && memberIds.includes(entry.author.id)) {
      autoMentionRef.current?.(entry.author.id, nameOf(entry.author.id));
    }
  };

  const handleCite = (entry: OpenBotChannelMessage, citation: AssistantCitation) => {
    handleReply(entry);
    const label =
      citation.text
        .replace(/\s+/g, " ")
        .trim()
        .replace(/[\\[\]]/g, "\\$&") || "Assistant quote";
    const { comment, ...baseCitation } = citation;
    const snippet = comment
      ? `[${label}](${formatAssistantCitationHref(baseCitation)}) ${comment}`
      : `[${label}](${formatAssistantCitationHref(citation)})`;
    setPendingCitation((prev) => ({ snippet, nonce: (prev?.nonce ?? 0) + 1 }));
  };

  const [listDataSource] = useState(() => new ListDataSource<ChannelListRows>());
  useEffect(() => {
    const timelineActions: ChannelTimelineActions = {
      onReply: handleReply,
      onCite: handleCite,
      onDelete: (entry) => void onDelete(entry),
      onJumpToMessage: jumpToMessage,
    };
    const items: Array<
      | { type: "older"; key: string; data: ChannelListRows["older"] }
      | { type: "empty"; key: string; data: ChannelListRows["empty"] }
      | { type: "row"; key: string; data: ChannelListRows["row"] }
    > = [];
    if (olderCursor !== null) {
      items.push({
        type: "older",
        key: "older",
        data: {
          label:
            olderCount != undefined
              ? m(msg`Load ${{ count: olderCount }} older messages`)
              : m(msg("Load older messages")),
          loading: loadingOlder,
          onPress: () => {
            setNearBottom(false);
            void loadOlder();
          },
        },
      });
    }
    if (rows.length === 0) {
      items.push({
        type: "empty",
        key: "empty",
        data: {
          environmentId,
          channel,
          bots,
          foregroundColor: theme.foreground,
          secondaryColor: theme.secondary,
        },
      });
    } else {
      for (const row of rows) {
        items.push({
          type: "row",
          key: row.key,
          data: {
            threadRef,
            row,
            messages: allMessages,
            bots,
            waits: waits.get(row.key),
            decisionRoutes: page.decisionRoutes,
            unreadFromId,
            archived: channel.archived,
            actions: timelineActions,
          },
        });
      }
    }
    listDataSource.replaceData(items);
  });

  const lastRowKey = rows.at(-1)?.key;
  const listAnchor = jumpTarget
    ? {
        type: "row" as const,
        key: jumpTarget.key,
        alignment: jumpTarget.nonce % 2 === 0 ? 0.5 : 0.499,
      }
    : nearBottom && lastRowKey
      ? { type: "row" as const, key: lastRowKey, alignment: 1 }
      : undefined;

  const subtitle = [channel.title, m(msg`${{ count: memberIds.length }} members`)]
    .filter(Boolean)
    .join(" · ");
  const card = { background: theme.groupedCard, cornerRadius: 12 } as const;
  const cardLayout = {
    gap: 6,
    paddingLeft: 12,
    paddingRight: 12,
    paddingTop: 8,
    paddingBottom: 8,
  } as const;

  return (
    <KeyboardInset anchorsToEnd layout={{ flex: 1 }} style={{ background: theme.screen }}>
      <NavigationBar
        title={{ text: channel.name, subtitle }}
        actions={
          channel.archived
            ? undefined
            : {
                items: [
                  { id: "settings", title: m(msg("Channel settings")), systemImage: "gearshape" },
                ],
                onSelect: (id) => {
                  if (id === "settings") {
                    navigation.push("OpenBotChannelSettings", {
                      environmentId,
                      channelId: channel.id,
                    });
                  }
                },
              }
        }
      />

      <List
        dataSource={listDataSource}
        renderers={channelListRenderers}
        estimatedItemSize={88}
        {...(listAnchor ? { anchorItem: listAnchor } : {})}
        contentPadding={{ left: 16, right: 16, top: 12, bottom: 16 }}
        onScroll={(event) => {
          const y = event.contentOffset.y;
          if (y > maxScrollYRef.current) maxScrollYRef.current = y;
          const movingUp = y < lastScrollYRef.current - 4;
          lastScrollYRef.current = y;
          if (movingUp && maxScrollYRef.current - y > 64) {
            setNearBottom(false);
          } else if (maxScrollYRef.current - y <= 48) {
            setNearBottom(true);
            setJumpTarget(null);
          }
        }}
        layout={{ flex: 1 }}
      />

      {(!channel.archived && memberIds.length === 0) ||
      awaiting.length > 0 ||
      working.length > 0 ||
      workingSteps.length > 0 ||
      notes.size > 0 ||
      stopped.length > 0 ? (
        <View
          layout={{ gap: 6, paddingLeft: 16, paddingRight: 16, paddingTop: 6, paddingBottom: 4 }}
        >
          {!channel.archived && memberIds.length == 0 ? (
            <Text fontSize={12} color={theme.secondary}>
              {m(msg("Add bots in the channel settings to start working."))}
            </Text>
          ) : null}
          {awaiting.length > 0 ? (
            <View layout={cardLayout} style={card}>
              <Pressable
                disabled={awaiting.length === 1}
                onPress={() => setAwaitingOpen((open) => !open)}
                layout={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                }}
              >
                <Text fontSize={12} fontWeight="medium" color={theme.foreground}>
                  {`${m(msg("Waiting for replies"))} · ${awaiting.filter((item) => item.finished).length}/${awaiting.length}`}
                </Text>
                {awaiting.length > 1 ? (
                  <Icon
                    name={awaitingOpen ? "chevron.up" : "chevron.down"}
                    size={12}
                    color={theme.iconMuted}
                  />
                ) : null}
              </Pressable>
              {awaiting.length === 1 || awaitingOpen
                ? awaiting.map(({ task, parent, finished }) => (
                    <View
                      key={task.id}
                      layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}
                    >
                      <Text fontSize={12} fontWeight="medium" color={theme.foreground}>
                        {nameOf(task.ownerAgentId)}
                      </Text>
                      <Text
                        fontSize={12}
                        color={theme.secondary}
                        numberOfLines={1}
                        layout={{ flex: 1 }}
                      >
                        {channelTaskInstructionPreview(
                          task.instruction,
                          task.ownerAgentId,
                          nameOf(task.ownerAgentId),
                        ).slice(0, 160)}
                      </Text>
                      <Text fontSize={12} color={theme.secondary}>
                        {task.state == "queued"
                          ? m(msg("Asked"))
                          : task.state == "completed"
                            ? parent.ownerAgentId
                              ? `${m(msg("Replied"))} · ${m(msg`${{ name: nameOf(parent.ownerAgentId) }} reads it next`)}`
                              : m(msg("Replied"))
                            : finished
                              ? m(msg("Failed"))
                              : m(msg("Working"))}
                      </Text>
                      {!finished ? (
                        <Button
                          compact
                          tone="text"
                          label={m(msg("Stop"))}
                          disabled={stopping}
                          onPress={() => void stop([task.id])}
                        />
                      ) : null}
                    </View>
                  ))
                : null}
            </View>
          ) : null}
          {working.length > 0 || workingSteps.length > 0 ? (
            <View layout={{ gap: 6 }}>
              {workingSteps.length > 0 ? (
                <Pressable onPress={() => setStepsOpen((current) => !current)} layout={{ gap: 2 }}>
                  <View layout={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                    <View
                      layout={{ width: 6, height: 6 }}
                      style={{ background: "#22c55e", cornerRadius: 3 }}
                    />
                    <Text
                      fontSize={12}
                      color={theme.secondary}
                      numberOfLines={1}
                      layout={{ flex: 1 }}
                    >
                      {working.length === 1
                        ? m(
                            msg({
                              context: "after a bot's name",
                            })`${{ name: nameOf(working[0]!) }} is working`,
                          )
                        : working.length > 1
                          ? m(
                              msg({
                                context: "after several bots' names",
                              })`${{ names: listOf(working.map(nameOf)) }} are working`,
                            )
                          : latestStep
                            ? `${multiWorker ? `${nameOf(latestStep.agentId)}: ` : ""}${latestStep.label}`
                            : ""}
                    </Text>
                    <Text fontSize={12} color={theme.muted}>
                      {String(workingSteps.length)}
                    </Text>
                    <Icon
                      name={showSteps ? "chevron.up" : "chevron.down"}
                      size={12}
                      color={theme.iconMuted}
                    />
                  </View>
                  {working.length > 0 && latestStep ? (
                    <Text
                      fontSize={12}
                      color={theme.muted}
                      numberOfLines={1}
                      layout={{ paddingLeft: 12 }}
                    >
                      {`${multiWorker ? `${nameOf(latestStep.agentId)}: ` : ""}${latestStep.label}`}
                    </Text>
                  ) : null}
                </Pressable>
              ) : (
                <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                  <View
                    layout={{ width: 6, height: 6 }}
                    style={{ background: "#22c55e", cornerRadius: 3 }}
                  />
                  <Text
                    fontSize={12}
                    color={theme.secondary}
                    numberOfLines={1}
                    layout={{ flex: 1 }}
                  >
                    {working.length === 1
                      ? m(
                          msg({
                            context: "after a bot's name",
                          })`${{ name: nameOf(working[0]!) }} is working`,
                        )
                      : working.length > 1
                        ? m(
                            msg({
                              context: "after several bots' names",
                            })`${{ names: listOf(working.map(nameOf)) }} are working`,
                          )
                        : ""}
                  </Text>
                </View>
              )}
              {showSteps ? (
                <View layout={cardLayout} style={card}>
                  <ScrollView layout={{ flex: undefined, maxHeight: 180 }}>
                    <ScrollViewContent layout={{ gap: 6 }}>
                      {workingSteps.map((step) => {
                        const isLatestRunning = step.id === latestRunningStepId;
                        const failed = step.status === "failed";
                        return (
                          <View key={step.id} layout={{ gap: 2 }}>
                            <View layout={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                              <View
                                layout={{
                                  width: 14,
                                  height: 14,
                                  alignItems: "center",
                                  justifyContent: "center",
                                }}
                              >
                                {step.status === "running" ? (
                                  <View
                                    layout={{ width: 6, height: 6 }}
                                    style={{ background: "#22c55e", cornerRadius: 3 }}
                                  />
                                ) : step.status === "completed" ? (
                                  <Icon name="checkmark" size={11} color={theme.iconMuted} />
                                ) : (
                                  <View
                                    layout={{ width: 6, height: 6 }}
                                    style={{ background: theme.danger, cornerRadius: 3 }}
                                  />
                                )}
                              </View>
                              <Icon
                                name={workStepIcon(step.kind)}
                                size={12}
                                color={
                                  failed
                                    ? theme.danger
                                    : isLatestRunning
                                      ? theme.foreground
                                      : theme.iconMuted
                                }
                              />
                              {multiWorker ? (
                                <Text fontSize={12} fontWeight="medium" color={theme.foreground}>
                                  {nameOf(step.agentId)}
                                </Text>
                              ) : null}
                              <Text
                                fontSize={12}
                                fontWeight={isLatestRunning ? "medium" : undefined}
                                color={
                                  failed
                                    ? theme.danger
                                    : isLatestRunning
                                      ? theme.foreground
                                      : theme.secondary
                                }
                                numberOfLines={1}
                                layout={{ flex: 1 }}
                              >
                                {step.label}
                              </Text>
                            </View>
                            {step.error ? (
                              <Text
                                fontSize={12}
                                color={theme.danger}
                                numberOfLines={4}
                                layout={{ paddingLeft: 20 }}
                              >
                                {step.error}
                              </Text>
                            ) : null}
                          </View>
                        );
                      })}
                    </ScrollViewContent>
                  </ScrollView>
                </View>
              ) : null}
            </View>
          ) : null}
          {[...notes].map((note) => (
            <Text key={note} fontSize={12} color={theme.secondary} numberOfLines={0}>
              {note}
            </Text>
          ))}
          {stopped.length > 1 ? (
            <Pressable
              onPress={() => setStoppedOpen((open) => !open)}
              layout={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
                paddingLeft: 12,
                paddingRight: 12,
                paddingTop: 8,
                paddingBottom: 8,
              }}
              style={card}
            >
              <Text fontSize={12} fontWeight="medium" color={theme.foreground}>
                {m(msg`${{ count: stopped.length }} stopped tasks need attention`)}
              </Text>
              <Icon
                name={stoppedOpen ? "chevron.up" : "chevron.down"}
                size={12}
                color={theme.iconMuted}
              />
            </Pressable>
          ) : null}
          {stopped.length === 1 || stoppedOpen
            ? stopped.map((task) => {
                const owners = new Set(
                  page.tasks.flatMap((item) =>
                    item.rootTaskId == task.rootTaskId && item.ownerAgentId
                      ? [item.ownerAgentId]
                      : [],
                  ),
                );
                const others = members.filter((member) => member.id !== task.ownerAgentId);
                const ownerName = nameOf(task.ownerAgentId);
                const instructionText = channelTaskInlineInstruction(
                  task.instruction,
                  task.ownerAgentId,
                  ownerName,
                );
                return (
                  <View key={task.id} layout={cardLayout} style={card}>
                    <Text fontSize={12} color={theme.foreground} numberOfLines={2}>
                      {instructionText ? `${ownerName} ${instructionText}` : ownerName}
                    </Text>
                    {task.error == OPENBOT_CHANNEL_ASSIGNMENT_LIMIT_ERROR ? (
                      <Text fontSize={12} color={theme.secondary} numberOfLines={0}>
                        {owners.size > 1
                          ? m(
                              msg`${{ names: listOf([...owners].map(nameOf)) }} handed this task to each other too many times. It stopped so it does not loop.`,
                            )
                          : m(
                              msg(
                                "Members handed this task to each other too many times. It stopped so it does not loop.",
                              ),
                            )}
                      </Text>
                    ) : task.error ? (
                      <Text fontSize={12} color={theme.secondary} numberOfLines={2}>
                        {task.error}
                      </Text>
                    ) : null}
                    <View
                      layout={{
                        flexDirection: "row",
                        flexWrap: "wrap",
                        justifyContent: "flex-end",
                        gap: 6,
                      }}
                    >
                      {task.ownerAgentId === null || memberIds.includes(task.ownerAgentId) ? (
                        <Button
                          compact
                          tone="primary"
                          label={m(msg("Continue"))}
                          onPress={() => void onTask(task.id, "resume")}
                        />
                      ) : null}
                      {others.length > 0 ? (
                        <Button
                          compact
                          tone="secondary"
                          label={m(msg("Reassign"))}
                          onPress={() => void reassign(task.id, others, false)}
                        />
                      ) : null}
                      <Button
                        compact
                        tone="text"
                        label={m(msg("Cancel task"))}
                        onPress={() => void onTask(task.id, "cancel")}
                      />
                    </View>
                  </View>
                );
              })
            : null}
        </View>
      ) : null}

      {!channel.archived ? (
        <OpenBotChannelRequests
          environmentId={environmentId}
          channelId={channel.id}
          tasks={page.tasks}
          threads={summary?.threads ?? []}
          members={members}
        />
      ) : null}
      {channel.archived ? (
        <ArchivedBar onRestore={canAdmin ? () => void restore() : undefined} />
      ) : (
        <ChannelComposer
          afterSequence={page.throughSequence}
          environmentId={environmentId}
          channel={channel}
          bots={bots}
          replyTo={replyTo}
          pendingCitation={pendingCitation}
          canStop={working.length > 0 || activeRuns.length > 0}
          stopping={stopping}
          onStop={() => void stop(activeRuns)}
          onCancelReply={() => setReplyTo(null)}
          onJumpToMessage={jumpToMessage}
          autoMentionRef={autoMentionRef}
          onSend={onSend}
        />
      )}
    </KeyboardInset>
  );
}

function ArchivedBar(props: { readonly onRestore: (() => void) | undefined }) {
  const m = useMessages();
  const theme = useTheme();
  const insets = useSafeArea();
  return (
    <View
      layout={{
        flexDirection: "row",
        alignItems: "center",
        gap: 12,
        paddingLeft: 16,
        paddingRight: 16,
        paddingTop: 12,
        paddingBottom: Math.max(12, insets.bottom),
      }}
      style={{ background: theme.groupedCard }}
    >
      <Text fontSize={14} color={theme.secondary} numberOfLines={0} layout={{ flex: 1 }}>
        {m(msg("This channel was deleted. You can read it, but not post in it."))}
      </Text>
      {props.onRestore ? (
        <Button
          compact
          tone="secondary"
          label={m(msg("Restore channel"))}
          onPress={props.onRestore}
        />
      ) : null}
    </View>
  );
}

interface MentionQueryMatch {
  readonly start: number;
  readonly end: number;
  readonly query: string;
}

function findActiveMentionQuery(
  draft: OpenBotMentionDraft,
  cursor: number,
): MentionQueryMatch | null {
  const end = Math.max(0, Math.min(cursor, draft.text.length));
  let start = end - 1;
  while (start >= 0 && !/\s/u.test(draft.text[start]!) && draft.text[start] !== "@") {
    start -= 1;
  }
  if (start < 0 || draft.text[start] !== "@") return null;
  if (start > 0 && !/\s/u.test(draft.text[start - 1]!)) return null;
  if (
    draft.mentions.some(
      (mention) =>
        mention.start === start &&
        end <= mention.start + 1 + mention.name.length &&
        draft.text.slice(mention.start, mention.start + 1 + mention.name.length) ===
          `@${mention.name}`,
    )
  ) {
    return null;
  }
  return { start, end, query: draft.text.slice(start + 1, end) };
}

function ChannelComposer(props: {
  readonly environmentId: EnvironmentId;
  readonly channel: OpenBotChannel;
  readonly bots: ReadonlyArray<OpenBotBot>;
  readonly replyTo: OpenBotChannelMessage | null;
  readonly pendingCitation: { readonly snippet: string; readonly nonce: number } | null;
  readonly afterSequence: number;
  readonly canStop?: boolean;
  readonly stopping?: boolean;
  readonly onStop?: () => void;
  readonly onCancelReply: () => void;
  readonly onJumpToMessage?: (messageId: string) => void;
  readonly autoMentionRef: { current: ((agentId: string, name: string) => void) | null };
  readonly onSend: (text: string, attachments: ReadonlyArray<ChatAttachment>) => Promise<boolean>;
}) {
  const m = useMessages();
  const theme = useTheme();
  const insets = useSafeArea();
  const { environmentId, channel } = props;
  const draftKey = `openbot-channel:${environmentId}:${channel.id}`;
  const [body, setBody] = useState(emptyOpenBotMentionDraft);
  const bodyRef = useRef<OpenBotMentionDraft>(emptyOpenBotMentionDraft);
  const [cursorEnd, setCursorEnd] = useState(0);
  const [manualMentionOpen, setManualMentionOpen] = useState(false);
  const [dictated, setDictated] = useState(false);
  const inputRef = useRef<ComponentRef<typeof TextInput> | null>(null);
  const replySource = () => ({
    channel: serverEnvironment.openbotChannelLive({
      environmentId,
      input: { channelId: channel.id },
    }),
    afterSequence: props.afterSequence,
  });
  const conversation = useVoiceConversation(
    environmentId,
    `${environmentId}:openbot-channel:${channel.id}:`,
    async (text) => ((await props.onSend(text, [])) ? replySource() : null),
  );
  const [sending, setSending] = useState(false);
  const attachments = useDraftAttachments(draftKey);
  const uploadStatuses = useAttachmentUploadStatuses();
  const hasServerConfig = useAtomValue(
    serverEnvironment.configValueAtom(environmentId),
    (config) => config !== null,
  );
  const botById = new Map(props.bots.map((bot) => [bot.id, bot]));
  const applyDraft = (next: OpenBotMentionDraft, nextCursor?: number) => {
    bodyRef.current = next;
    setBody(next);
    if (next.text.length === 0) setDictated(false);
    inputRef.current?.setText(next.text);
    setCursorEnd(nextCursor ?? next.text.length);
  };
  const replace = (text: string) => {
    applyDraft(editOpenBotMentionDraft(bodyRef.current, text));
  };
  const dictation = useDictation({
    disabled: sending,
    ownerKey: draftKey,
    label: channel.name,
    readDraft: () => ({
      ownerKey: draftKey,
      text: bodyRef.current.text,
      selection: { start: bodyRef.current.text.length, end: bodyRef.current.text.length },
    }),
    commitDraft: (text) => {
      replace(text);
      setDictated(text.length > 0);
    },
  });
  const phase = dictation.state.phase;
  const capturing = phase === "preparing" || phase === "recording";
  const transcribing = phase === "transcribing" || phase === "post-processing";
  const block = attachmentSendBlockReason(environmentId, attachments, uploadStatuses, m);
  const text = serializeOpenBotMentionDraft(body).trim();
  const canSend =
    (text.length > 0 || attachments.length > 0) &&
    block === null &&
    !sending &&
    !capturing &&
    !transcribing;
  const showsStop = Boolean(
    props.canStop && props.onStop && text.length === 0 && attachments.length === 0 && !sending,
  );

  const { autoMentionRef, pendingCitation } = props;
  const insertAutoMention = useEffectEvent((agentId: string, name: string) => {
    const current = bodyRef.current;
    if (current.mentions.some((entry) => entry.id === agentId)) return;
    const next = appendOpenBotMention(current, { id: agentId, name });
    if (next !== current) applyDraft(next);
  });
  useEffect(() => {
    autoMentionRef.current = insertAutoMention;
    return () => {
      autoMentionRef.current = null;
    };
  }, [autoMentionRef]);

  const lastCitationNonceRef = useRef<number>(0);
  const insertPendingCitation = useEffectEvent(
    (citation: { readonly snippet: string; readonly nonce: number } | null) => {
      if (!citation || citation.nonce === lastCitationNonceRef.current) return;
      lastCitationNonceRef.current = citation.nonce;
      const current = bodyRef.current;
      const prefix = current.text.length === 0 || /\s$/.test(current.text) ? "" : " ";
      const next = editOpenBotMentionDraft(current, `${current.text}${prefix}${citation.snippet} `);
      applyDraft(next);
    },
  );
  useEffect(() => {
    insertPendingCitation(pendingCitation);
  }, [pendingCitation]);

  const activeMention = channel.members.length > 0 ? findActiveMentionQuery(body, cursorEnd) : null;
  const showMentionPopover =
    channel.members.length > 0 && (activeMention !== null || manualMentionOpen);
  const mentionFilter = activeMention ? activeMention.query.trim().toLowerCase() : "";
  const mentionMembers = channel.members
    .map((member) => {
      const bot = botById.get(member.agentId);
      const name = bot?.name ?? member.agentId;
      return { id: member.agentId, name, title: bot?.title ?? "" };
    })
    .filter(
      (member) =>
        mentionFilter.length === 0 ||
        member.name.toLowerCase().includes(mentionFilter) ||
        member.title.toLowerCase().includes(mentionFilter),
    );
  const showEveryoneOption =
    channel.members.length > 1 &&
    (mentionFilter.length === 0 || "everyone".includes(mentionFilter));
  const hasMentionMatches = showEveryoneOption || mentionMembers.length > 0;

  const pickMention = (agentId: string | null, label: string) => {
    const target = agentId == null ? null : { id: agentId, name: label };
    if (activeMention) {
      const next = insertOpenBotMention(
        bodyRef.current,
        target,
        activeMention.start,
        activeMention.end,
      );
      const inserted = target ? `@${target.name} ` : "@everyone ";
      applyDraft(next, activeMention.start + inserted.length);
      setManualMentionOpen(false);
      return;
    }
    const next = appendOpenBotMention(bodyRef.current, target);
    if (next !== bodyRef.current) applyDraft(next);
    setManualMentionOpen(false);
  };

  const send = async () => {
    if (!canSend) return;
    const sendingAttachments = attachments;
    setSending(true);
    const uploaded = await uploadAttachmentsForSend(environmentId, sendingAttachments);
    if (uploaded._tag === "Failed") {
      setSending(false);
      alert(m(msg("Could not send the message.")), uploaded.message);
      return;
    }
    const release = takeDraftAttachments(draftKey, environmentId, sendingAttachments);
    const sent = await props.onSend(text, uploaded.references).finally(() => setSending(false));
    release();
    if (!sent) {
      restoreDraftAttachments(draftKey, environmentId, sendingAttachments);
      return;
    }
    conversation.call.dictated(dictated ? replySource() : null, conversation.scope);
    setDictated(false);
    discardAttachmentFiles(sendingAttachments);
    applyDraft(emptyOpenBotMentionDraft, 0);
    setManualMentionOpen(false);
  };

  if (conversation.open) return <VoiceConversationBar {...conversation} />;
  return (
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
      {props.replyTo ? (
        <View
          layout={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
          }}
        >
          <Pressable
            layout={{ flex: 1 }}
            onPress={() => {
              if (props.replyTo) props.onJumpToMessage?.(props.replyTo.id);
            }}
          >
            <Text fontSize={12} color={theme.secondary} numberOfLines={1}>
              {`${m(msg("Replying to"))} ${props.replyTo.author.name}: ${openBotQuoteText(props.replyTo.message.text)}`}
            </Text>
          </Pressable>
          <Pressable onPress={props.onCancelReply}>
            <Text fontSize={12} color={theme.primary}>
              {m(msg("Cancel"))}
            </Text>
          </Pressable>
        </View>
      ) : null}
      {showMentionPopover && hasMentionMatches ? (
        <View
          layout={{ overflow: "hidden", maxHeight: 192 }}
          style={{ background: theme.screen, cornerRadius: 12 }}
        >
          <ScrollView layout={{ flex: undefined, maxHeight: 192 }}>
            <ScrollViewContent>
              {showEveryoneOption ? (
                <Pressable
                  onPress={() => pickMention(null, "everyone")}
                  layout={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 10,
                    paddingLeft: 12,
                    paddingRight: 12,
                    paddingTop: 8,
                    paddingBottom: 8,
                  }}
                >
                  <View
                    layout={{
                      width: 24,
                      height: 24,
                      alignItems: "center",
                      justifyContent: "center",
                    }}
                    style={{ background: theme.subtle, cornerRadius: 12 }}
                  >
                    <Icon name="person.2" size={13} color={theme.iconMuted} />
                  </View>
                  <View layout={{ flex: 1 }}>
                    <Text fontSize={14} fontWeight="medium" color={theme.foreground}>
                      @everyone
                    </Text>
                    <Text fontSize={12} color={theme.secondary} numberOfLines={1}>
                      {m(msg("Notify all channel members"))}
                    </Text>
                  </View>
                </Pressable>
              ) : null}
              {mentionMembers.map((member) => {
                const selected = body.mentions.some(({ id }) => id === member.id);
                return (
                  <Pressable
                    key={member.id}
                    onPress={() => pickMention(member.id, member.name)}
                    layout={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 10,
                      paddingLeft: 12,
                      paddingRight: 12,
                      paddingTop: 8,
                      paddingBottom: 8,
                    }}
                  >
                    <MemberAvatar
                      environmentId={environmentId}
                      bots={props.bots}
                      id={member.id}
                      name={member.name}
                      size={24}
                    />
                    <View layout={{ flex: 1 }}>
                      <Text
                        fontSize={14}
                        fontWeight="medium"
                        color={theme.foreground}
                        numberOfLines={1}
                      >
                        {`@${member.name}`}
                      </Text>
                      {member.title ? (
                        <Text fontSize={12} color={theme.secondary} numberOfLines={1}>
                          {member.title}
                        </Text>
                      ) : null}
                    </View>
                    {selected ? <Icon name="checkmark" size={14} color={theme.primary} /> : null}
                  </Pressable>
                );
              })}
            </ScrollViewContent>
          </ScrollView>
        </View>
      ) : null}
      <AttachmentStrip
        environmentId={environmentId}
        attachments={attachments}
        queued={[]}
        enabled={!sending}
        onRemove={(id) => removeDraftAttachment(draftKey, environmentId, id)}
        onRemoveQueued={() => undefined}
        onPreview={(id) => previewDraftAttachments(attachments, id)}
        onPreviewQueued={() => undefined}
      />
      {block !== null || dictation.state.error ? (
        <Text fontSize={12} color={theme.danger} numberOfLines={0}>
          {dictation.state.error ?? block ?? ""}
        </Text>
      ) : null}
      <View layout={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
        {capturing || transcribing ? (
          <>
            <Text fontSize={15} color={theme.secondary} layout={{ flex: 1 }}>
              {resolveVoiceComposerPresentation(dictation.state, m).statusLabel ?? ""}
            </Text>
            <Button compact tone="text" label={m(msg("Cancel"))} onPress={dictation.cancel} />
            <Button
              compact
              tone="primary"
              icon="checkmark"
              label={m(msg("Done"))}
              disabled={phase !== "recording"}
              onPress={dictation.stop}
            />
          </>
        ) : (
          <>
            <AttachButton
              size={32}
              enabled={!sending}
              supportsFiles={hasServerConfig}
              onPick={(source) =>
                void pickDraftAttachments({ key: draftKey, environmentId, source })
              }
            />
            {channel.members.length > 0 ? (
              <Pressable
                disabled={sending}
                onPress={() => setManualMentionOpen((open) => !open)}
                layout={{
                  width: 32,
                  height: 32,
                  alignItems: "center",
                  justifyContent: "center",
                }}
                style={
                  showMentionPopover ? { background: theme.subtle, cornerRadius: 16 } : undefined
                }
              >
                <Text
                  fontSize={17}
                  fontWeight="semibold"
                  color={showMentionPopover ? theme.primaryText : theme.secondary}
                >
                  @
                </Text>
              </Pressable>
            ) : null}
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
                ref={inputRef}
                defaultValue=""
                placeholder={m(msg`Message ${{ channel: channel.name }}`)}
                multiline
                onTextChanged={(change) => {
                  if (!change.text) setDictated(false);
                  const next = editOpenBotMentionDraft(bodyRef.current, change.text);
                  bodyRef.current = next;
                  setBody(next);
                  setCursorEnd(change.selectedTextRange?.end ?? change.text.length);
                }}
                onSelectionChanged={(change) => {
                  setCursorEnd(change.selectedTextRange?.end ?? change.text.length);
                }}
                layout={{ minHeight: 32 }}
              />
            </View>
            {conversation.available &&
            dictation.isAvailable &&
            !text &&
            !attachments.length &&
            !sending &&
            !showsStop ? (
              <Pressable onPress={conversation.call.start} layout={{ padding: 8 }}>
                <Icon name="headphones" size={18} color={theme.primaryText} />
              </Pressable>
            ) : null}
            {dictation.isAvailable ? (
              <Pressable
                onPress={() => {
                  readAloudController.stop();
                  dictation.start();
                }}
                layout={{ padding: 8 }}
              >
                <Icon name="mic" size={18} color={theme.primaryText} />
              </Pressable>
            ) : null}
            {showsStop ? (
              <Button
                compact
                tone="contrast"
                icon="stop.fill"
                label={m(msg("Stop"))}
                disabled={props.stopping}
                onPress={() => props.onStop?.()}
              />
            ) : (
              <Button
                compact
                tone="primary"
                label={m(msg("Send"))}
                disabled={!canSend}
                onPress={() => void send()}
              />
            )}
          </>
        )}
      </View>
    </View>
  );
}

function workStepIcon(kind: OpenBotChannelStepKind): string {
  switch (kind) {
    case "thinking":
      return "brain";
    case "command":
      return "terminal";
    case "file_change":
      return "pencil";
    case "file_search":
      return "magnifyingglass";
    case "web_search":
      return "globe";
    case "subagent":
      return "robot";
    case "tool":
      return "wrench.and.screwdriver";
  }
}

function useWaitText(channelId: string, bots: ReadonlyArray<OpenBotBot>) {
  const m = useMessages();
  const locale = useFormattingLocale();
  const nameOf = (id: string | undefined) => bots.find((bot) => bot.id == id)?.name;
  return (wait: OpenBotChannelTaskWait) => {
    const name = nameOf(wait.agentId);
    if (!name) return null;
    if (wait.reason == "resource") {
      const holder = nameOf(wait.holderAgentId);
      if (holder && wait.resource == "browser")
        return m(msg`Waiting - ${{ holder }} uses the browser before ${{ name }}`);
      if (holder && wait.folderName)
        return m(
          msg`Waiting - ${{ holder }} uses the folder ${{ folder: wait.folderName }} before ${{ name }}`,
        );
    }
    if (wait.reason == "channel-full") {
      const names = (wait.workingAgentIds ?? []).flatMap((id) => nameOf(id) ?? []);
      if (names.length)
        return m(
          msg`Waiting - ${{ name }} starts when a place is free. Working now: ${{ working: new Intl.ListFormat(locale).format(names) }}`,
        );
    }
    if (wait.reason == "agent-working")
      return m(msg`Waiting - ${{ name }} starts after its current work`);
    if (wait.reason == "agent-busy") {
      return wait.channelId != channelId && wait.channelName
        ? m(msg`Waiting - ${{ name }} is working in ${{ channel: wait.channelName }}`)
        : m(msg`Waiting - ${{ name }} finishes another task first`);
    }
    return m(msg`Waiting - ${{ name }} starts when a running task ends`);
  };
}
