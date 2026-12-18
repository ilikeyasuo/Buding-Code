import { trackOpenBotChannelRead } from "@t3tools/client-runtime/state/thread-status";
import { AuthAccessWriteScope } from "@t3tools/contracts";
import { useEnvironmentScope } from "../../state/session";
import { useAtomValue } from "@effect/atom-react";
import {
  type AssistantCitation,
  type ChatAttachment,
  type EnvironmentId,
  OPENBOT_CHANNEL_ASSIGNMENT_LIMIT_ERROR,
  OPENBOT_CHANNEL_MESSAGE_MAX_LENGTH,
  OPENBOT_LOCAL_MEMBER_ID,
  isOwnOpenBotMessage,
  type OpenBotChannelTaskWait,
  type OpenBotBot,
  type OpenBotChannelMessage,
  type OpenBotChannelPage,
  type OpenBotChannelTaskAction,
  type OpenBotChannelThread,
  openBotChannelActiveRuns,
  openBotChannelWorkerIds,
  openBotDictatedReply,
} from "@t3tools/contracts";
import { expandChatTagReferences, leadingAddress } from "@t3tools/shared/chat-tag-references";
import { AsyncResult } from "effect/reactivity";
import { T, useGT, useLocale, useMessages, Var } from "gt-react";
import { Settings2Icon, UsersRoundIcon } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { formatAssistantCitationForComposer } from "../../composer-logic";
import { requestConfirmDialog } from "../../confirmDialog";
import { isElectron } from "../../env";
import { useClientSettings, useEnvironmentSettings } from "../../hooks/useSettings";
import type { AssistantCitationSourceAnchor } from "../../lib/assistantTextSelection";
import { readAloudController } from "../../speech/readAloud";
import { useOpenBotEnvironments } from "../../state/botProjects";
import { formatEnvironmentQueryError } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "../ui/empty";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { SidebarInset } from "../ui/sidebar";
import { toastManager } from "../ui/toast";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import type { ComposerPromptEditorHandle } from "../ComposerPromptEditorTiptap";
import { AssistantCitationClickContext } from "../chat/AssistantCitationChip";
import { revealCitationTarget } from "../chat/AssistantCitationSource";
import { AssistantSelectionToolbar } from "../chat/AssistantSelectionToolbar";
import { BotVoiceButton } from "../chat/BotVoiceButton";
import { RemoteDesktopHeaderButton } from "../remoteDesktop/RemoteDesktopWorkspace";
import { ChannelActivityBar } from "./ChannelActivityBar";
import { ChannelAvatar } from "./ChannelAvatar";
import { channelCitationThreadId, isChannelCitation } from "./channelCitations";
import { ChannelRequests } from "./ChannelRequests";
import { ChannelComposer } from "./ChannelComposer";
import { reportChannelFailure, useChannelLifecycle, useEnvironmentBots } from "./ChannelDialog";
import { ChannelSettingsSheet } from "./ChannelSettingsSheet";
import { ChannelTimeline } from "./ChannelTimeline";
import {
  applyAutoMentionForMember,
  applyChannelCitationToDraft,
  readChannelDraft,
  useChannelReplyId,
  updateChannelDraft,
} from "./channelDraftStore";
import {
  awaitingChannelReplies,
  channelReadAloudId,
  channelRows,
  channelTaskInstructionPreview,
  isLongChannelMessage,
  stoppedChannelTasks,
} from "@t3tools/shared/openbotChannelPresentation";
import {
  closeChannelSettings,
  openChannelSettings,
  useChannelSettingsOpen,
} from "./channelSettingsStore";

/** OpenBot's DICTATION_LIFETIME_MS: a reply after this long is not read aloud. */
const DICTATED_REPLY_LIFETIME_MS = 10 * 60_000;
const EMPTY_CHANNEL_THREADS: readonly OpenBotChannelThread[] = [];

interface PendingChannelSend {
  readonly id: string;
  readonly afterSequence: number;
  readonly entry: OpenBotChannelMessage;
  readonly decisionPending: boolean;
}

let nextPendingSendSequence = 0;

function createPendingChannelSend(input: {
  readonly channelId: string;
  readonly afterSequence: number;
  readonly authorName: string;
  readonly text: string;
  readonly replyToMessageId: string | null;
  readonly decisionPending: boolean;
}): PendingChannelSend {
  nextPendingSendSequence += 1;
  const pendingId = `pending-${Date.now()}-${nextPendingSendSequence}`;
  const createdAt = new Date().toISOString();
  return {
    id: pendingId,
    afterSequence: input.afterSequence,
    decisionPending: input.decisionPending,
    entry: {
      id: pendingId,
      channelId: input.channelId,
      sequence: input.afterSequence + 10_000 + nextPendingSendSequence,
      author: { kind: "member", id: OPENBOT_LOCAL_MEMBER_ID, name: input.authorName },
      taskId: null,
      superseded: false,
      own: true,
      message: {
        id: pendingId,
        author: "user",
        source: "user",
        text: input.text,
        createdAt,
        status: "completed",
        ...(input.replyToMessageId ? { replyToMessageId: input.replyToMessageId } : {}),
      },
    },
  };
}

const currentTimestampMs = () => Date.now();

const escapeMentionRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");

function hasExplicitChannelMention(text: string, members: ReadonlyArray<OpenBotBot>): boolean {
  const trimmed = text.trim();
  if (trimmed.length === 0) return false;
  if (leadingAddress(trimmed).mentions.length > 0) return true;
  if (/(?:^|[\s,，。：:;；(（])@everyone(?=$|[\s,，。：:;；!！?？)）])/iu.test(trimmed)) {
    return true;
  }
  for (const member of members) {
    const name = member.name.trim();
    if (name.length === 0) continue;
    const pattern = new RegExp(
      `(?:^|[\\s,，。：:;；(（])@${escapeMentionRegExp(name)}(?=$|[\\s,，。：:;；!！?？)）])`,
      "iu",
    );
    if (pattern.test(trimmed)) return true;
  }
  return false;
}

export function ChannelPage(props: {
  readonly environmentId: EnvironmentId;
  readonly channelId: string;
  readonly embedded?: boolean;
}) {
  const { environmentId, channelId } = props;
  const messages = useMessages();
  const result = useAtomValue(
    serverEnvironment.openbotChannelLive({ environmentId, input: { channelId } }),
  );
  const page = AsyncResult.getOrElse(result, () => null);
  if (props.embedded && page)
    return <ChannelView key={channelId} environmentId={environmentId} page={page} embedded />;

  if (props.embedded)
    return (
      <div className="grid flex-1 place-items-center p-4 text-sm" role="status">
        {result._tag == "Failure" ? (
          formatEnvironmentQueryError(result.cause, messages)
        ) : (
          <T>Loading channel…</T>
        )}
      </div>
    );
  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      {page ? (
        <ChannelView
          key={`${environmentId}:${channelId}`}
          environmentId={environmentId}
          page={page}
        />
      ) : (
        <div className="flex min-h-0 flex-1 flex-col bg-background">
          <WorkspacePageHeader electron={isElectron} className="border-b border-border" />
          <Empty className="flex-1">
            <EmptyHeader>
              <EmptyTitle>
                {result._tag === "Failure" ? (
                  <T>Could not load the channel.</T>
                ) : (
                  <T>Loading channel…</T>
                )}
              </EmptyTitle>
              {result._tag === "Failure" ? (
                <EmptyDescription>
                  {formatEnvironmentQueryError(result.cause, messages)}
                </EmptyDescription>
              ) : null}
            </EmptyHeader>
          </Empty>
        </div>
      )}
    </SidebarInset>
  );
}

function ChannelView(props: {
  readonly environmentId: EnvironmentId;
  readonly page: OpenBotChannelPage;
  readonly embedded?: boolean;
}) {
  const gt = useGT();
  const messages = useMessages();
  const { environmentId, page } = props;
  const canAdmin = useEnvironmentScope(environmentId, AuthAccessWriteScope);
  const channel = page.channel;
  const bots = useEnvironmentBots(environmentId);
  const listed = useOpenBotEnvironments().find((entry) => entry.environmentId === environmentId);
  const summary = (
    listed ? AsyncResult.getOrElse(listed.channels, () => null) : null
  )?.channels.find((entry) => entry.id === channel.id);
  const settingsOpen = useChannelSettingsOpen(environmentId, channel.id);
  const lifecycle = useChannelLifecycle();
  const send = useAtomCommand(serverEnvironment.sendOpenBotChannelMessage, {
    reportFailure: false,
  });
  const act = useAtomCommand(serverEnvironment.actOnOpenBotChannelTask, { reportFailure: false });
  const markRead = useAtomCommand(serverEnvironment.markOpenBotChannelRead);
  const readOlder = useAtomCommand(serverEnvironment.readOpenBotChannelOlder, {
    reportFailure: false,
  });
  const deleteMessage = useAtomCommand(serverEnvironment.deleteOpenBotChannelMessage, {
    reportFailure: false,
  });
  const [older, setOlder] = useState<OpenBotChannelPage | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [pendingSends, setPendingSends] = useState<ReadonlyArray<PendingChannelSend>>([]);
  const environmentSettings = useEnvironmentSettings(environmentId);
  const draftKey = JSON.stringify([environmentId, channel.id]);
  const replyId = useChannelReplyId(draftKey);
  const inputRef = useRef<ComposerPromptEditorHandle>(null);
  const [timelineViewport, setTimelineViewport] = useState<HTMLDivElement | null>(null);
  const [expandedMessageIds, setExpandedMessageIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const highlightCleanupRef = useRef<(() => void) | null>(null);
  const jumpFrameRef = useRef<number | null>(null);
  const locale = useLocale();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancels any active citation pulse, pending expand jump frame, and CSS range highlight on unmount
  useEffect(
    () => () => {
      if (jumpFrameRef.current !== null) {
        cancelAnimationFrame(jumpFrameRef.current);
        jumpFrameRef.current = null;
      }
      highlightCleanupRef.current?.();
    },
    [],
  );
  // The unread count when the channel opened marks where the divider goes; reading clears it.
  const [unreadAtOpen] = useState(() => summary?.unreadCount ?? 0);
  const readAloud = useClientSettings((settings) => settings.readAloud);
  // A message sent by dictation, found among the person's own once it lands, whose reply is read.
  const [dictated, setDictated] = useState<{
    readonly afterSequence: number;
    readonly sentAt: number;
  } | null>(null);
  const dictatedMessage =
    dictated === null
      ? undefined
      : page.messages.find(
          (entry) => entry.sequence > dictated.afterSequence && isOwnOpenBotMessage(entry),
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
        channelReadAloudId(dictatedAnswer),
        dictatedAnswer.message.text,
        readAloud,
      );
    }
  }, [dictatedSentAt, dictatedAnswer, readAloud]);

  const history = page.olderCursor == null ? null : older;
  const persistedMessages = history
    ? [
        ...history.messages.filter((entry) => entry.sequence < page.messages[0]!.sequence),
        ...page.messages,
      ]
    : page.messages;
  // Hide an optimistic bubble as soon as the persisted own message arrives on the live stream.
  const visiblePendingSends = pendingSends.filter(
    (pending) =>
      !persistedMessages.some(
        (entry) =>
          entry.sequence > pending.afterSequence &&
          isOwnOpenBotMessage(entry) &&
          entry.message.text.trim() === pending.entry.message.text.trim(),
      ),
  );
  const allMessages =
    visiblePendingSends.length > 0
      ? [...persistedMessages, ...visiblePendingSends.map((pending) => pending.entry)]
      : persistedMessages;
  const pendingDecisionIds = new Set(
    visiblePendingSends.filter((pending) => pending.decisionPending).map((pending) => pending.id),
  );
  const pendingSendingIds = new Set(
    visiblePendingSends.filter((pending) => !pending.decisionPending).map((pending) => pending.id),
  );
  const reply = allMessages.find((entry) => entry.id == replyId) ?? null;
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
  const lead = bots.find((bot) => bot.id === channel.leadAgentId);
  const nameOf = (id: string | null) =>
    id === null ? gt`A member` : (bots.find((bot) => bot.id === id)?.name ?? id);
  const [readOnView] = useState(trackOpenBotChannelRead);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells the server the person has seen the channel up to its newest message
  useEffect(() => {
    const input = readOnView(summary, page.throughSequence);
    if (!input) return;
    void markRead({
      environmentId,
      input,
    });
  }, [readOnView, summary, page.throughSequence, environmentId, markRead]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- archived channels close the shared settings sheet, including when another client archives them
  useEffect(() => {
    if (channel.archived && settingsOpen) closeChannelSettings();
  }, [channel.archived, settingsOpen]);

  const loadOlder = async () => {
    if (olderCursor === null || loadingOlder) return;
    setLoadingOlder(true);
    const result = await readOlder({
      environmentId,
      input: { channelId: channel.id, beforeSequence: olderCursor },
    }).finally(() => setLoadingOlder(false));
    if (result._tag !== "Success") {
      return reportChannelFailure(gt`Could not load older messages.`, result);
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
    const recipientAgentId = leadingAddress(text).mentions[0]?.id ?? null;
    const decisionPending =
      recipientAgentId === null &&
      environmentSettings.channelDecisionModel !== null &&
      channel.decisionRoutingEnabled !== false &&
      members.length >= 2 &&
      !hasExplicitChannelMention(text, members);
    const pending = createPendingChannelSend({
      channelId: channel.id,
      afterSequence,
      authorName: gt`You`,
      text,
      replyToMessageId: reply?.id ?? null,
      decisionPending,
    });
    setPendingSends((current) => [...current, pending]);

    const result = await send({
      environmentId,
      input: {
        channelId: channel.id,
        text,
        recipientAgentId,
        replyToMessageId: reply?.id ?? null,
        attachments,
      },
    }).finally(() => {
      setPendingSends((current) => current.filter((item) => item.id !== pending.id));
    });
    if (result._tag !== "Success") {
      reportChannelFailure(gt`Could not send the message.`, result);
      return false;
    }
    setDictated(
      byDictation && readAloud.readReplies && readAloud.provider !== "off"
        ? { afterSequence, sentAt: currentTimestampMs() }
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
    reportChannelFailure(gt`The channel action failed.`, result);
    return result._tag == "Success";
  };
  const activeRuns = openBotChannelActiveRuns(page);
  const [stopping, setStopping] = useState(false);
  const stop = async (ids: ReadonlyArray<string>) => {
    if (stopping) return;
    setStopping(true);
    for (const id of ids) {
      if (!(await onTask(id, "stop"))) break;
    }
    setStopping(false);
  };
  const onDelete = async (entry: OpenBotChannelMessage) => {
    const message = `${gt`Delete this message?`}\n${gt`This removes the message for everyone in this chat. Bots can still remember it.`}`;
    const confirmed =
      (await requestConfirmDialog(message, { variant: "destructive" })) ?? window.confirm(message);
    if (!confirmed) return;
    const result = await deleteMessage({
      environmentId,
      input: { channelId: channel.id, messageId: entry.id },
    });
    reportChannelFailure(gt`Could not delete the message.`, result);
    if (result._tag != "Success") return;
    setOlder(
      (current) =>
        current && { ...current, messages: current.messages.filter((item) => item.id != entry.id) },
    );
    if (replyId == entry.id) updateChannelDraft(draftKey, () => ({ replyId: null }));
  };

  const handleCollapseMessage = (messageId: string) => {
    setExpandedMessageIds((current) => {
      if (!current.has(messageId)) return current;
      const next = new Set(current);
      next.delete(messageId);
      return next;
    });
  };

  const jumpToMessage = (messageId: string, citation?: AssistantCitation) => {
    const target = document.getElementById(`channel-row-${messageId}`);
    if (!target) {
      toastManager.add({
        type: "warning",
        title:
          olderCursor !== null
            ? gt`Could not load the cited response`
            : gt`The cited response is unavailable`,
        ...(olderCursor !== null ? { description: gt`Click the citation to try again.` } : {}),
      });
      return;
    }

    const reveal = () => {
      const liveTarget = document.getElementById(`channel-row-${messageId}`);
      if (!liveTarget) return;
      highlightCleanupRef.current?.();
      const source = citation
        ? Array.from(
            liveTarget.querySelectorAll<HTMLElement>("[data-assistant-citation-source]"),
          ).find((element) => element.dataset.assistantCitationSource === messageId)
        : undefined;
      const dispose = revealCitationTarget({
        target: liveTarget,
        source,
        citation,
        scrollContainer: timelineViewport,
        m: messages,
      });
      const cleanup = () => {
        dispose();
        if (highlightCleanupRef.current === cleanup) highlightCleanupRef.current = null;
      };
      highlightCleanupRef.current = cleanup;
    };

    if (jumpFrameRef.current !== null) {
      cancelAnimationFrame(jumpFrameRef.current);
      jumpFrameRef.current = null;
    }

    const targetEntry = allMessages.find((entry) => entry.id === messageId);
    const mayBeCollapsed =
      targetEntry !== undefined &&
      targetEntry.author.kind === "agent" &&
      targetEntry.message.status !== "streaming" &&
      isLongChannelMessage(expandChatTagReferences(targetEntry.message.text)) &&
      !expandedMessageIds.has(messageId);

    if (mayBeCollapsed) {
      setExpandedMessageIds((current) => {
        if (current.has(messageId)) return current;
        const next = new Set(current);
        next.add(messageId);
        return next;
      });
      jumpFrameRef.current = requestAnimationFrame(() => {
        jumpFrameRef.current = null;
        reveal();
      });
      return;
    }

    reveal();
  };

  const handleOpenChannelCitation = (citation: AssistantCitation): boolean => {
    if (!isChannelCitation(citation, environmentId, channel.id)) return false;
    jumpToMessage(citation.messageId, citation);
    return true;
  };

  const handleReply = (entry: OpenBotChannelMessage) => {
    const targetMember =
      entry.author.kind === "agent"
        ? members.find((member) => member.id === entry.author.id)
        : undefined;
    updateChannelDraft(draftKey, (current) => ({
      replyId: entry.id,
      ...(targetMember ? applyAutoMentionForMember(current, targetMember) : {}),
    }));
    const nextText = readChannelDraft(draftKey).body.text;
    inputRef.current?.requestSelectionRange(nextText, {
      start: nextText.length,
      end: nextText.length,
    });
    requestAnimationFrame(() => inputRef.current?.focusAtEnd());
  };

  const handleCiteChannelText = (
    citation: AssistantCitation,
    sourceAnchor: AssistantCitationSourceAnchor,
  ): boolean => {
    if (channel.archived) return false;
    const sourceEntry = allMessages.find((entry) => entry.id === citation.messageId);
    const targetMember =
      sourceEntry?.author.kind === "agent"
        ? members.find((member) => member.id === sourceEntry.author.id)
        : undefined;
    const current = readChannelDraft(draftKey);
    const insertAt = inputRef.current?.readSelectionRange().start ?? current.body.text.length;
    const applied = applyChannelCitationToDraft(current, {
      citationText: formatAssistantCitationForComposer(citation, citation.comment),
      insertAt,
      targetMember,
      maxLength: OPENBOT_CHANNEL_MESSAGE_MAX_LENGTH,
    });
    if (!applied) return false;
    updateChannelDraft(draftKey, () => applied.patch);
    inputRef.current?.requestSelectionRange(applied.nextText, {
      start: applied.nextCursor,
      end: applied.nextCursor,
    });
    inputRef.current?.requestCitationComment({
      previousValue: current.body.text,
      value: applied.nextText,
      citationStart: applied.citationStart,
      sourceAnchor,
      insertedSpaces: applied.insertedSpaces,
    });
    return true;
  };

  const stopped = channel.archived ? [] : stoppedChannelTasks(page.tasks);
  const working = channel.archived ? [] : openBotChannelWorkerIds(page);
  const awaiting = channel.archived ? [] : awaitingChannelReplies(page.tasks);
  const waits = new Map<string, ReactNode[]>();
  const notes = new Set<string>();
  const waitText = useWaitText(channel.id, bots);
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
      <div
        key={wait.taskId}
        className="flex items-center justify-end gap-2 text-xs text-muted-foreground"
      >
        <span role="status">{text}</span>
        {wait.reason == "agent-busy" ? (
          <ReassignMenu
            busy
            members={members.filter((member) => member.id != wait.agentId)}
            onPick={(agentId) => void onTask(wait.taskId, "reassign", agentId)}
          />
        ) : null}
      </div>,
    );
    waits.set(id, items);
  }

  return (
    <AssistantCitationClickContext value={handleOpenChannelCitation}>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden bg-background">
        <WorkspacePageHeader
          electron={isElectron && !props.embedded}
          className="border-b border-border"
        >
          <button
            type="button"
            disabled={channel.archived}
            onClick={() => openChannelSettings(environmentId, channel.id)}
            className="flex min-w-0 items-center gap-2.5 rounded-md text-start outline-none [-webkit-app-region:no-drag] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          >
            <ChannelAvatar
              environmentId={environmentId}
              channel={channel}
              bots={bots}
              className="size-7"
            />
            <span className="flex min-w-0 flex-col">
              <span className="flex min-w-0 items-center gap-1.5">
                <h1 dir="auto" className="truncate text-sm font-semibold">
                  {channel.name}
                </h1>
                {channel.title.length > 0 ? (
                  <span className="min-w-0 truncate rounded-md bg-muted px-1.5 py-px text-xs text-muted-foreground">
                    {channel.title}
                  </span>
                ) : null}
              </span>
              <span className="flex items-center gap-1 text-xs text-muted-foreground">
                <UsersRoundIcon aria-hidden className="size-3" />
                {gt`${{ count: memberIds.length }} members`}
              </span>
            </span>
          </button>
          <div className="min-w-0 flex-1" />
          <div
            className="flex items-center gap-1 [-webkit-app-region:no-drag]"
            data-workspace-titlebar-controls
          >
            {!channel.archived ? <RemoteDesktopHeaderButton environmentId={environmentId} /> : null}
            {!channel.archived && memberIds.length > 0 ? (
              <BotVoiceButton
                disabled={false}
                target={{
                  environmentId,
                  channelId: channel.id,
                  afterSequence: page.messages.at(-1)?.sequence ?? 0,
                  send: (text) => onSend(text, [], false),
                }}
              />
            ) : null}
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label={gt`Channel settings`}
              disabled={channel.archived}
              onClick={() => openChannelSettings(environmentId, channel.id)}
            >
              <Settings2Icon aria-hidden />
            </Button>
          </div>
        </WorkspacePageHeader>

        <div
          ref={setTimelineViewport}
          data-assistant-citation-viewport="true"
          className="flex min-h-0 flex-1 flex-col-reverse overflow-y-auto"
        >
          <div>
            {olderCursor !== null ? (
              <div className="flex justify-center pt-4">
                <Button
                  size="xs"
                  variant="outline"
                  disabled={loadingOlder}
                  onClick={() => void loadOlder()}
                >
                  {olderCount != undefined ? (
                    <T>
                      Load <Var>{olderCount}</Var> older messages
                    </T>
                  ) : (
                    <T>Load older messages</T>
                  )}
                </Button>
              </div>
            ) : null}
            {rows.length === 0 ? (
              <Empty className="my-16">
                <EmptyHeader>
                  <EmptyMedia>
                    <ChannelAvatar
                      environmentId={environmentId}
                      channel={channel}
                      bots={bots}
                      className="size-14"
                    />
                  </EmptyMedia>
                  <EmptyTitle>{channel.name}</EmptyTitle>
                  {channel.title ? <EmptyDescription>{channel.title}</EmptyDescription> : null}
                  {channel.instructions ? (
                    <EmptyDescription>{channel.instructions}</EmptyDescription>
                  ) : null}
                </EmptyHeader>
              </Empty>
            ) : (
              <ChannelTimeline
                environmentId={environmentId}
                rows={rows}
                messages={allMessages}
                bots={bots}
                unreadFromId={unreadFromId}
                archived={channel.archived}
                waits={waits}
                decisionRoutes={page.decisionRoutes}
                pendingDecisionIds={pendingDecisionIds}
                pendingSendingIds={pendingSendingIds}
                expandedMessageIds={expandedMessageIds}
                onCollapseMessage={handleCollapseMessage}
                actions={{
                  onReply: handleReply,
                  onDelete: (entry) => void onDelete(entry),
                  onJumpToMessage: (messageId) => jumpToMessage(messageId),
                }}
              />
            )}
          </div>
        </div>
        {!channel.archived ? (
          <AssistantSelectionToolbar
            viewport={timelineViewport}
            isWorking={working.length > 0}
            threadRef={{ environmentId, threadId: channelCitationThreadId(channel.id) }}
            onCite={handleCiteChannelText}
          />
        ) : null}

        <div className="mx-auto flex w-full max-w-3xl flex-col gap-1.5 px-4 empty:hidden">
          {!channel.archived && memberIds.length == 0 ? (
            <p className="text-xs text-muted-foreground">
              <T>Add bots in the channel settings to start working.</T>
            </p>
          ) : null}
          {awaiting.length > 0 ? (
            <details open className="max-h-40 overflow-auto rounded-xl border px-3 py-2 text-xs">
              <summary className="cursor-pointer font-medium">
                <T>Waiting for replies</T> · {awaiting.filter((item) => item.finished).length}/
                {awaiting.length}
              </summary>
              {awaiting.map(({ task, parent, finished }) => (
                <div key={task.id} className="mt-1 flex items-center gap-2">
                  <span className="font-medium">{nameOf(task.ownerAgentId)}</span>
                  <span className="min-w-0 flex-1 truncate text-muted-foreground">
                    {channelTaskInstructionPreview(
                      task.instruction,
                      task.ownerAgentId,
                      nameOf(task.ownerAgentId),
                    ).slice(0, 160)}
                  </span>
                  {task.state == "queued" ? (
                    <T>Asked</T>
                  ) : task.state == "completed" ? (
                    <T>Replied</T>
                  ) : finished ? (
                    <T>Failed</T>
                  ) : (
                    <T>Working</T>
                  )}
                  {task.state == "completed" && parent.ownerAgentId ? (
                    <span>
                      <T>
                        <Var>{nameOf(parent.ownerAgentId)}</Var> reads it next
                      </T>
                    </span>
                  ) : null}
                  {!finished ? (
                    <Button
                      size="xs"
                      variant="ghost"
                      disabled={stopping}
                      onClick={() => void stop([task.id])}
                    >
                      <T>Stop</T>
                    </Button>
                  ) : null}
                </div>
              ))}
            </details>
          ) : null}
          <ChannelActivityBar
            environmentId={environmentId}
            working={working}
            workingSteps={channel.archived ? [] : (page.workingSteps ?? [])}
            activeRuns={activeRuns}
            bots={bots}
            threads={summary?.threads}
            stopping={stopping}
            onStop={() => void stop(activeRuns)}
          />
          {[...notes].map((note) => (
            <p key={note} role="status" className="text-xs text-muted-foreground">
              {note}
            </p>
          ))}
          {stopped.map((task) => {
            const owners = new Set(
              page.tasks.flatMap((item) =>
                item.rootTaskId == task.rootTaskId && item.ownerAgentId ? [item.ownerAgentId] : [],
              ),
            );
            return (
              <section
                key={task.id}
                aria-label={gt`${{ name: nameOf(task.ownerAgentId) }}'s task stopped`}
                className="flex items-center gap-3 rounded-xl border bg-card px-3 py-2"
              >
                <div className="min-w-0 flex-1 text-xs">
                  <p className="truncate">
                    <span className="font-semibold">{nameOf(task.ownerAgentId)}</span>{" "}
                    {channelTaskInstructionPreview(
                      task.instruction,
                      task.ownerAgentId,
                      nameOf(task.ownerAgentId),
                    )}
                  </p>
                  {task.error == OPENBOT_CHANNEL_ASSIGNMENT_LIMIT_ERROR ? (
                    <p className="text-muted-foreground">
                      {owners.size > 1 ? (
                        <T>
                          <Var>{new Intl.ListFormat(locale).format([...owners].map(nameOf))}</Var>{" "}
                          handed this task to each other too many times. It stopped so it does not
                          loop.
                        </T>
                      ) : (
                        <T>
                          Members handed this task to each other too many times. It stopped so it
                          does not loop.
                        </T>
                      )}
                    </p>
                  ) : task.error ? (
                    <p className="truncate text-muted-foreground">{task.error}</p>
                  ) : null}
                </div>
                <>
                  {task.ownerAgentId === null || memberIds.includes(task.ownerAgentId) ? (
                    <Button size="xs" onClick={() => void onTask(task.id, "resume")}>
                      <T>Continue</T>
                    </Button>
                  ) : null}
                  <ReassignMenu
                    members={members.filter((member) => member.id !== task.ownerAgentId)}
                    onPick={(agentId) => void onTask(task.id, "reassign", agentId)}
                  />
                  <Button size="xs" variant="ghost" onClick={() => void onTask(task.id, "cancel")}>
                    <T>Cancel task</T>
                  </Button>
                </>
              </section>
            );
          })}
        </div>

        {!channel.archived ? (
          <ChannelRequests
            environmentId={environmentId}
            channelId={channel.id}
            tasks={page.tasks}
            threads={summary?.threads ?? EMPTY_CHANNEL_THREADS}
            members={members}
          />
        ) : null}
        {channel.archived ? (
          <div className="mx-auto flex w-full max-w-3xl items-center gap-3 px-4 py-4">
            <p className="min-w-0 flex-1 text-sm text-muted-foreground">
              <T>This channel was deleted. You can read it, but not post in it.</T>
            </p>
            {canAdmin ? (
              <Button
                size="sm"
                variant="outline"
                onClick={() => void lifecycle.restore(environmentId, channel)}
              >
                <T>Restore channel</T>
              </Button>
            ) : null}
          </div>
        ) : (
          <ChannelComposer
            environmentId={environmentId}
            members={members}
            lead={lead}
            decisionRoutingEnabled={channel.decisionRoutingEnabled}
            reply={reply}
            draftKey={draftKey}
            inputRef={inputRef}
            onSend={onSend}
          />
        )}

        <ChannelSettingsSheet
          open={!channel.archived && settingsOpen}
          environmentId={environmentId}
          channel={channel}
          bots={bots}
        />
      </div>
    </AssistantCitationClickContext>
  );
}

function ReassignMenu(props: {
  readonly busy?: boolean;
  readonly members: ReadonlyArray<OpenBotBot>;
  readonly onPick: (agentId: string) => void;
}) {
  if (props.members.length === 0) return null;
  return (
    <Menu>
      <MenuTrigger render={<Button size="xs" variant="ghost" />}>
        {props.busy ? <T>Ask someone else</T> : <T>Reassign</T>}
      </MenuTrigger>
      <MenuPopup align="end" side="top">
        {props.members.map((member) => (
          <MenuItem key={member.id} onClick={() => props.onPick(member.id)}>
            {member.name}
          </MenuItem>
        ))}
      </MenuPopup>
    </Menu>
  );
}

function useWaitText(channelId: string, bots: ReadonlyArray<OpenBotBot>) {
  const gt = useGT();
  const locale = useLocale();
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
