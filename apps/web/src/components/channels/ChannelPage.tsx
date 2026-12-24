import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { trackOpenBotChannelRead } from "@t3tools/client-runtime/state/thread-status";
import { AuthAccessWriteScope } from "@t3tools/contracts/auth";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { useEnvironmentScope } from "../../state/session";
import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import type {
  LegendListRef,
  MaintainScrollAtEndOptions,
  NativeScrollEvent,
  NativeSyntheticEvent,
} from "@legendapp/list/react";
import type { AssistantCitation } from "@t3tools/contracts/assistantCitations";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ChatAttachment } from "@t3tools/contracts/chatAttachment";
import type { OpenBotBot } from "@t3tools/contracts/openbot";
import {
  OPENBOT_CHANNEL_ASSIGNMENT_LIMIT_ERROR,
  OPENBOT_CHANNEL_MESSAGE_MAX_LENGTH,
  OPENBOT_LOCAL_MEMBER_ID,
  isOwnOpenBotMessage,
  type OpenBotAttachment,
  type OpenBotChannelFolderChange,
  type OpenBotChannelTask,
  type OpenBotChannelTaskWait,
  type OpenBotChannelMessage,
  type OpenBotChannelPage,
  type OpenBotChannelTaskAction,
  type OpenBotChannelThread,
  openBotChannelActiveRuns,
  openBotChannelWorkerIds,
  openBotDictatedReply,
} from "@t3tools/contracts/openbotChannels";
import { expandChatTagReferences, leadingAddress } from "@t3tools/shared/chat-tag-references";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { T, useGT, useLocale, useMessages, Var } from "gt-react";
import {
  ClockIcon,
  FolderInputIcon,
  HistoryIcon,
  MessageCircleQuestionIcon,
  PaperclipIcon,
  PinIcon,
  PinOffIcon,
  SearchIcon,
  Settings2Icon,
  Share2Icon,
  UsersRoundIcon,
} from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState, type DragEvent, type ReactNode } from "react";

import { cn } from "~/lib/utils";
import { formatAssistantCitationForComposer } from "../../composer-logic";
import { requestConfirmDialog } from "../../confirmDialog";
import { isDesktopLocalConnectionTarget } from "../../connection/desktopLocal";
import { isElectron } from "../../env";
import { useNowMinute } from "../../hooks/useNowMinute";
import { useClientSettings, useEnvironmentSettings } from "../../hooks/useSettings";
import { useStableCallback } from "../../hooks/useStableCallback";
import type { AssistantCitationSourceAnchor } from "../../lib/assistantTextSelection";
import { resolveEffectiveReadAloudSettings } from "../../speech/dictatedBotReply";
import { readAloudController } from "../../speech/readAloud";
import { useOpenBotEnvironments } from "../../state/botProjects";
import { useEnvironments } from "../../state/environments";
import { formatEnvironmentQueryError } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { environmentThreadShells } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "../ui/empty";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";
import { SidebarInset } from "../ui/sidebar";
import { toastManager } from "../ui/toast";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import type { ComposerPromptEditorHandle } from "../ComposerPromptEditorTiptap";
import { AssistantCitationClickContext } from "../chat/AssistantCitationChip";
import { revealCitationTarget } from "../chat/AssistantCitationSource";
import { AssistantSelectionToolbar } from "../chat/AssistantSelectionToolbar";
import { BotVoiceButton } from "../chat/BotVoiceButton";
import { resolveLocalFilePath } from "../chat/folderDrop";
import { splitTransferredFiles } from "../chat/workspaceFileDrop";
import { ChatVisualBackdropLayer } from "../chat/openbot/ChatVisualBackdropLayer";
import { CreditsHoldCard, type OpenBotCreditsHoldCardData } from "../chat/openbot/CreditsHoldCard";
import { OpenBotContextMenuButton } from "../chat/openbot/OpenBotContextMenuButton";
import { OpenBotQueueBar, OpenBotQueueHeaderButton } from "../chat/openbot/OpenBotQueueBar";
import { OpenBotSideQuestionSheet } from "../chat/openbot/OpenBotSideQuestionSheet";
import { SendToChannelDialog } from "../chat/openbot/SendToChannelDialog";
import { noteSocialFollowMessageSent } from "../chat/openbot/SocialFollowToast";
import { noteAgentRequest } from "../chat/openbot/agentRequests";
import { parseOpenBotMessageCards } from "../chat/openbot/parseOpenBotChatCards";
import { RemoteDesktopHeaderButton } from "../remoteDesktop/RemoteDesktopWorkspace";
import { ExternalBridgeBadges } from "../sidebar/ExternalBridgeBadges";
import { OpenBotSafeModeBanner } from "../sidebar/OpenBotSafeModeBanner";
import { ChannelActivityBar } from "./ChannelActivityBar";
import { ChannelAvatar } from "./ChannelAvatar";
import { channelCitationThreadId, isChannelCitation } from "./channelCitations";
import { channelMarksKey, useChannelMessageMarksStore } from "./channelMessageMarksStore";
import {
  clearChannelMessageJump,
  peekChannelMessageJump,
  subscribeChannelMessageJump,
} from "./channelMessageJumpStore";
import { ChannelRequests } from "./ChannelRequests";
import { ChannelComposer, stageAndUploadChannelFiles } from "./ChannelComposer";
import { reportChannelFailure, useChannelLifecycle, useEnvironmentBots } from "./ChannelDialog";
import {
  preferredChannelScrollBehavior,
  ReplyReturnButton,
  ScrollToLatestButton,
  UnreadMessagesBanner,
} from "./ChannelNavigation";
import { ChannelSearchBar } from "./ChannelSearchBar";
import { ChannelSettingsSheet } from "./ChannelSettingsSheet";
import { openOpenBotShareCard } from "../sidebar/OpenBotShareCard";
import { ChannelTimeline, type ChannelTimelineActions } from "./ChannelTimeline";
import {
  applyAutoMentionForMember,
  applyChannelCitationToDraft,
  readChannelDraft,
  useChannelReplyId,
  updateChannelDraft,
} from "./channelDraftStore";
import {
  type ChannelRow,
  awaitingChannelReplies,
  channelReadAloudId,
  channelRows,
  channelTaskInlineInstruction,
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
const EMPTY_WAITS: ReadonlyMap<string, ReadonlyArray<ReactNode>> = new Map();
const EMPTY_STRING_SET: ReadonlySet<string> = new Set();
const CHANNEL_TIMELINE_HEADER = <div aria-hidden className="h-3.5" />;
const MAX_OLDER_JUMP_PAGES = 20;
const CHANNEL_MAINTAIN_SCROLL_AT_END = {
  animated: false,
  on: {
    dataChange: true,
    footerLayout: false,
    itemLayout: false,
    layout: false,
  },
} as const satisfies MaintainScrollAtEndOptions;
const CHANNEL_MAINTAIN_SCROLL_AT_END_STREAMING = {
  animated: false,
  on: {
    dataChange: true,
    footerLayout: false,
    itemLayout: true,
    layout: true,
  },
} as const satisfies MaintainScrollAtEndOptions;

function rowsLikelyOverflow(rows: ReadonlyArray<ChannelRow>): boolean {
  if (rows.length > 8) return true;
  let estimatedPx = 0;
  for (const row of rows) {
    if (row.kind === "day" || row.kind === "routing" || row.kind === "reset") {
      estimatedPx += 32;
    } else {
      const textLen = row.entry.message.text.length;
      const attachmentPx = (row.entry.message.attachments?.length ?? 0) * 64;
      estimatedPx += 64 + Math.ceil(textLen / 70) * 22 + attachmentPx;
    }
    if (estimatedPx > 600) return true;
  }
  return false;
}

interface PendingChannelSend {
  readonly id: string;
  readonly afterSequence: number;
  readonly entry: OpenBotChannelMessage;
  readonly decisionPending: boolean;
}

let nextPendingSendSequence = 0;

const CHAT_ATTACHMENT_ID_PATTERN = /^[a-z0-9_-]+$/i;

function toOptimisticAttachments(attachments: ReadonlyArray<ChatAttachment>): OpenBotAttachment[] {
  return attachments.map((attachment, index) => ({
    id: CHAT_ATTACHMENT_ID_PATTERN.test(attachment.id)
      ? attachment.id
      : attachment.id.replace(/[^a-z0-9_-]/gi, "-") || `pending-attachment-${index}`,
    name: attachment.name,
    size: attachment.sizeBytes,
    kind: attachment.type === "image" ? "image" : "file",
    mimeType: attachment.mimeType,
    previewKind:
      attachment.type === "image"
        ? "image"
        : attachment.mimeType === "application/pdf"
          ? "pdf"
          : attachment.mimeType.startsWith("text/")
            ? "text"
            : "none",
    previewUrl: null,
  }));
}

function createPendingChannelSend(input: {
  readonly channelId: string;
  readonly afterSequence: number;
  readonly authorName: string;
  readonly text: string;
  readonly attachments: ReadonlyArray<ChatAttachment>;
  readonly replyToMessageId: string | null;
  readonly decisionPending: boolean;
}): PendingChannelSend {
  nextPendingSendSequence += 1;
  const pendingId = `pending-${Date.now()}-${nextPendingSendSequence}`;
  const createdAt = new Date().toISOString();
  const optimisticAttachments = toOptimisticAttachments(input.attachments);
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
        ...(optimisticAttachments.length > 0 ? { attachments: optimisticAttachments } : {}),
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
  const channelAtom = serverEnvironment.openbotChannelLive({
    environmentId,
    input: { channelId },
  });
  const result = useAtomValue(channelAtom);
  const retry = useAtomRefresh(channelAtom);
  const page = AsyncResult.getOrElse(result, () => null);
  if (props.embedded && page)
    return <ChannelView key={channelId} environmentId={environmentId} page={page} embedded />;

  if (props.embedded)
    return (
      <div className="grid flex-1 place-items-center p-4 text-sm" role="status">
        {result._tag == "Failure" ? (
          <div className="flex flex-col items-center gap-3 text-center">
            <p>{formatEnvironmentQueryError(result.cause, messages)}</p>
            <Button type="button" size="sm" variant="outline" onClick={retry}>
              <T>Retry</T>
            </Button>
          </div>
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
                <>
                  <EmptyDescription>
                    {formatEnvironmentQueryError(result.cause, messages)}
                  </EmptyDescription>
                  <div className="mt-2">
                    <Button type="button" size="sm" variant="outline" onClick={retry}>
                      <T>Retry</T>
                    </Button>
                  </div>
                </>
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
  const canSend = useAtomValue(
    serverEnvironment.sendOpenBotChannelMessage.permissionAtom(environmentId),
  );
  const canOperateTasks = useAtomValue(
    serverEnvironment.actOnOpenBotChannelTask.permissionAtom(environmentId),
  );
  const channel = page.channel;
  const bots = useEnvironmentBots(environmentId);
  const listed = useOpenBotEnvironments().find((entry) => entry.environmentId === environmentId);
  const allChannels =
    (listed ? AsyncResult.getOrElse(listed.channels, () => null) : null)?.channels ?? [];
  const summary = allChannels.find((entry) => entry.id === channel.id);
  const forwardTargetChannels = allChannels.filter(
    (entry) => !entry.archived && entry.id !== channel.id,
  );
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
  const listRef = useRef<LegendListRef | null>(null);
  const [timelineViewport, setTimelineViewport] = useState<HTMLElement | null>(null);
  const [expandedMessageIds, setExpandedMessageIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [searchOpen, setSearchOpen] = useState(false);
  const [sideQuestionOpen, setSideQuestionOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchIndex, setSearchIndex] = useState(0);
  const [searchFocusRequestId, setSearchFocusRequestId] = useState(0);
  const [isDragOver, setIsDragOver] = useState(false);
  const dragDepthRef = useRef(0);
  const [scrolledUpAtSequence, setScrolledUpAtSequence] = useState<number | null>(null);
  const [dismissedNewCountAtSequence, setDismissedNewCountAtSequence] = useState(0);
  const [jumpingToTarget, setJumpingToTarget] = useState(false);
  const [replyReturn, setReplyReturn] = useState<{
    readonly fromMessageId: string;
    readonly scrollTop: number;
  } | null>(null);
  const [unreadBannerDismissed, setUnreadBannerDismissed] = useState(false);
  const [manualUnreadFromId, setManualUnreadFromId] = useState<string | null>(null);
  const [forwardText, setForwardText] = useState<string | null>(null);
  const [markingRead, setMarkingRead] = useState(false);
  const [continuingAll, setContinuingAll] = useState(false);
  const [showRetryHistory, setShowRetryHistory] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [readOnView] = useState(trackOpenBotChannelRead);
  const [pageVisibleAndFocused, setPageVisibleAndFocused] = useState(
    () =>
      typeof document === "undefined" ||
      (document.visibilityState === "visible" && document.hasFocus()),
  );
  const highlightCleanupRef = useRef<(() => void) | null>(null);
  const jumpFrameRef = useRef<number | null>(null);
  const jumpTokenRef = useRef(0);
  const timelineViewportSizeRef = useRef<{
    readonly width: number;
    readonly height: number;
  } | null>(null);
  const locale = useLocale();
  const waitText = useWaitText(channel.id, bots);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancels any active citation pulse, pending jump frame, and CSS range highlight on unmount
  useEffect(
    () => () => {
      jumpTokenRef.current += 1;
      if (jumpFrameRef.current !== null) {
        cancelAnimationFrame(jumpFrameRef.current);
        jumpFrameRef.current = null;
      }
      highlightCleanupRef.current?.();
    },
    [],
  );
  // Latch the unread count once summary loads so opening before channels finish loading still marks the divider.
  const [latchedUnread, setLatchedUnread] = useState<number | null>(() =>
    summary !== undefined ? summary.unreadCount : null,
  );
  if (latchedUnread === null && summary !== undefined) {
    setLatchedUnread(summary.unreadCount);
  }
  const unreadAtOpen = latchedUnread ?? 0;
  const readAloudSetting = useClientSettings((settings) => settings.readAloud);
  const agentExtrasResult = useAtomValue(
    serverEnvironment.openbotAgentExtras({ environmentId, input: {} }),
  );
  const serverReadRepliesAloud =
    AsyncResult.getOrElse(agentExtrasResult, () => null)?.voiceAudio.readRepliesAloud === true;
  const readAloud = resolveEffectiveReadAloudSettings(readAloudSetting, serverReadRepliesAloud);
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
  const visiblePendingSends =
    pendingSends.length === 0
      ? pendingSends
      : pendingSends.filter(
          (pending) =>
            !persistedMessages.some(
              (entry) =>
                entry.sequence > pending.afterSequence &&
                isOwnOpenBotMessage(entry) &&
                entry.message.text.trim() === pending.entry.message.text.trim() &&
                (entry.message.attachments?.length ?? 0) ===
                  (pending.entry.message.attachments?.length ?? 0),
            ),
        );
  const allMessages =
    visiblePendingSends.length > 0
      ? [...persistedMessages, ...visiblePendingSends.map((pending) => pending.entry)]
      : persistedMessages;
  const decisionPendingIds = visiblePendingSends
    .filter((pending) => pending.decisionPending)
    .map((pending) => pending.id);
  const pendingDecisionIds =
    decisionPendingIds.length > 0 ? new Set(decisionPendingIds) : EMPTY_STRING_SET;
  const sendingPendingIds = visiblePendingSends
    .filter((pending) => !pending.decisionPending)
    .map((pending) => pending.id);
  const pendingSendingIds =
    sendingPendingIds.length > 0 ? new Set(sendingPendingIds) : EMPTY_STRING_SET;
  const reply = replyId == null ? null : (allMessages.find((entry) => entry.id == replyId) ?? null);
  const olderCursor = history ? history.olderCursor : page.olderCursor;
  const olderCount = history ? history.olderCount : page.olderCount;
  const memberIds = channel.members.map((member) => member.agentId);
  const members = memberIds.flatMap((id) => bots.filter((bot) => bot.id === id));
  const lead = bots.find((bot) => bot.id === channel.leadAgentId);
  const nameOf = (id: string | null) =>
    id === null ? gt`A member` : (bots.find((bot) => bot.id === id)?.name ?? id);
  const latestPersistedSequence = persistedMessages.at(-1)?.sequence ?? 0;
  const latestPersistedSequenceRef = useRef(latestPersistedSequence);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps latest sequence readable inside the scroll callback without re-creating it on every message
  useEffect(() => {
    latestPersistedSequenceRef.current = latestPersistedSequence;
  }, [latestPersistedSequence]);

  const setTimelineList = useStableCallback((list: LegendListRef | null) => {
    listRef.current = list;
    const scrollNode = list?.getScrollableNode() ?? null;
    setTimelineViewport(scrollNode);
    return () => {
      if (listRef.current === list) listRef.current = null;
      setTimelineViewport((current) => (current === scrollNode ? null : current));
    };
  });

  const handleTimelineScroll = useStableCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent;
      const scrollable = contentSize.height > layoutMeasurement.height + 80;
      const distanceFromBottom = contentSize.height - layoutMeasurement.height - contentOffset.y;
      const followingEnd = listRef.current?.getState().isFollowingEnd === true;
      const away = scrollable && !followingEnd && distanceFromBottom > 80;
      if (away) {
        setScrolledUpAtSequence((current) => current ?? latestPersistedSequenceRef.current);
      } else {
        setScrolledUpAtSequence(null);
        setDismissedNewCountAtSequence(0);
        setJumpingToTarget(false);
      }
    },
  );

  const handleTimelineLayout = useStableCallback(
    (event: { nativeEvent: { layout: { width: number; height: number } } }) => {
      const { width, height } = event.nativeEvent.layout;
      const previous = timelineViewportSizeRef.current;
      timelineViewportSizeRef.current = { width, height };
      if (previous === null || (previous.width === width && previous.height === height)) return;
      if (searchOpen || jumpingToTarget || scrolledUpAtSequence !== null) return;
      const list = listRef.current;
      const scrollNode = list?.getScrollableNode();
      if (scrollNode && scrollNode.scrollHeight > scrollNode.clientHeight + 2) {
        void list?.scrollToEnd({ animated: false });
      }
    },
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tracks window focus and document visibility so channels are only marked read when actively viewed
  useEffect(() => {
    const view = timelineViewport?.ownerDocument.defaultView ?? window;
    const doc = view.document;
    const sync = () => {
      setPageVisibleAndFocused(doc.visibilityState === "visible" && doc.hasFocus());
    };
    sync();
    view.addEventListener("focus", sync);
    view.addEventListener("blur", sync);
    doc.addEventListener("visibilitychange", sync);
    return () => {
      view.removeEventListener("focus", sync);
      view.removeEventListener("blur", sync);
      doc.removeEventListener("visibilitychange", sync);
    };
  }, [timelineViewport]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells the server the person has seen the channel up to its newest message once visible and focused
  useEffect(() => {
    if (!pageVisibleAndFocused || manualUnreadFromId !== null) return;
    const input = readOnView(summary, page.throughSequence);
    if (!input) return;
    void markRead({
      environmentId,
      input,
    });
  }, [
    pageVisibleAndFocused,
    manualUnreadFromId,
    readOnView,
    summary,
    page.throughSequence,
    environmentId,
    markRead,
  ]);

  const openSearch = () => {
    setSearchOpen(true);
    setSearchFocusRequestId((current) => current + 1);
  };
  const closeSearch = () => {
    setSearchOpen(false);
    setSearchQuery("");
    setSearchIndex(0);
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- binds Cmd+F / Ctrl+F to open the in-channel search bar and Escape to close it
  useEffect(() => {
    const view = timelineViewport?.ownerDocument.defaultView ?? window;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === "f") {
        event.preventDefault();
        setSearchOpen(true);
        setSearchFocusRequestId((current) => current + 1);
        return;
      }
      if (searchOpen && event.key === "Escape") {
        event.preventDefault();
        setSearchOpen(false);
        setSearchQuery("");
        setSearchIndex(0);
      }
    };
    view.addEventListener("keydown", onKeyDown);
    return () => view.removeEventListener("keydown", onKeyDown);
  }, [timelineViewport, searchOpen]);

  const rows = channelRows(allMessages, history ? [...history.tasks, ...page.tasks] : page.tasks);
  const initialScrollAtEnd = rowsLikelyOverflow(rows);
  const rowKeys = new Set(rows.map((row) => row.key));
  const unreadFromId =
    manualUnreadFromId ??
    (unreadAtOpen > 0
      ? (rows
          .filter((row) => row.kind == "message" && !isOwnOpenBotMessage(row.entry))
          .at(-unreadAtOpen)?.key ??
        rows.find((row) => row.kind != "day")?.key ??
        null)
      : null);

  const searchTerms = searchOpen
    ? searchQuery.trim().toLocaleLowerCase().split(/\s+/u).filter(Boolean)
    : [];
  const searchMatchKeys =
    searchTerms.length === 0
      ? []
      : rows.flatMap((row) => {
          if (row.kind === "day" || row.kind === "routing" || row.kind === "reset") return [];
          const haystack =
            `${row.entry.author.name} ${expandChatTagReferences(row.entry.message.text)}`.toLocaleLowerCase();
          return searchTerms.every((term) => haystack.includes(term)) ? [row.key] : [];
        });
  const clampedSearchIndex =
    searchMatchKeys.length > 0
      ? ((searchIndex % searchMatchKeys.length) + searchMatchKeys.length) % searchMatchKeys.length
      : 0;
  const activeSearchMatchId =
    searchOpen && searchMatchKeys.length > 0 ? (searchMatchKeys[clampedSearchIndex] ?? null) : null;
  const searchMatchIds =
    searchOpen && searchMatchKeys.length > 0 ? new Set(searchMatchKeys) : undefined;

  const scrollSearchMatchIntoView = useEffectEvent((matchKey: string) => {
    const scrollNode = listRef.current?.getScrollableNode() ?? timelineViewport;
    if (!scrollNode) return;
    const doc = scrollNode.ownerDocument;
    const target = doc.getElementById(`channel-row-${matchKey}`);
    if (target) {
      const view = doc.defaultView ?? window;
      const topInset = Math.min(120, scrollNode.clientHeight / 3);
      const targetTop =
        scrollNode.scrollTop +
        target.getBoundingClientRect().top -
        scrollNode.getBoundingClientRect().top -
        topInset;
      scrollNode.scrollTo({
        top: targetTop,
        behavior: preferredChannelScrollBehavior(view),
      });
      return;
    }
    const rowIndex = rows.findIndex((row) => row.key === matchKey);
    if (rowIndex >= 0) {
      void listRef.current?.scrollToIndex({
        index: rowIndex,
        animated: false,
        viewPosition: 0.35,
      });
    }
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scrolls the active search match into view when navigating search results
  useEffect(() => {
    if (!activeSearchMatchId) return;
    scrollSearchMatchIntoView(activeSearchMatchId);
  }, [activeSearchMatchId]);

  const isScrolledAway = scrolledUpAtSequence !== null;
  const newMessagesWhileScrolledUp =
    scrolledUpAtSequence === null
      ? 0
      : persistedMessages.filter(
          (entry) =>
            entry.sequence > Math.max(scrolledUpAtSequence, dismissedNewCountAtSequence) &&
            !isOwnOpenBotMessage(entry),
        ).length;

  const cancelPendingJump = () => {
    jumpTokenRef.current += 1;
    if (jumpFrameRef.current !== null) {
      cancelAnimationFrame(jumpFrameRef.current);
      jumpFrameRef.current = null;
    }
  };

  const waitForElementAndRun = (
    elementId: string,
    token: number,
    onFound: (element: HTMLElement) => void,
    attemptsLeft = 16,
  ) => {
    if (jumpTokenRef.current !== token) return;
    const doc = timelineViewport?.ownerDocument ?? document;
    const element = doc.getElementById(elementId);
    if (element) {
      onFound(element);
      return;
    }
    if (attemptsLeft <= 0) return;
    jumpFrameRef.current = requestAnimationFrame(() => {
      jumpFrameRef.current = null;
      waitForElementAndRun(elementId, token, onFound, attemptsLeft - 1);
    });
  };

  const scrollToLatest = () => {
    cancelPendingJump();
    setJumpingToTarget(false);
    const list = listRef.current;
    if (list) {
      const view = timelineViewport?.ownerDocument.defaultView ?? window;
      void list.scrollToEnd({ animated: preferredChannelScrollBehavior(view) === "smooth" });
    }
    setScrolledUpAtSequence(null);
    setDismissedNewCountAtSequence(0);
    setReplyReturn(null);
  };

  const jumpToUnread = () => {
    setUnreadBannerDismissed(true);
    setJumpingToTarget(true);
    const scrollNode = listRef.current?.getScrollableNode() ?? timelineViewport;
    if (!scrollNode) return;
    const doc = scrollNode.ownerDocument;
    const view = doc.defaultView ?? window;
    const scrollToTarget = (target: HTMLElement) => {
      const targetTop =
        scrollNode.scrollTop +
        target.getBoundingClientRect().top -
        scrollNode.getBoundingClientRect().top -
        16;
      scrollNode.scrollTo({ top: targetTop, behavior: preferredChannelScrollBehavior(view) });
    };
    const target =
      doc.getElementById("channel-unread-divider") ??
      (unreadFromId ? doc.getElementById(`channel-row-${unreadFromId}`) : null);
    if (target) {
      scrollToTarget(target);
      return;
    }
    if (!unreadFromId) return;
    const rowIndex = rows.findIndex((row) => row.key === unreadFromId);
    if (rowIndex < 0 || !listRef.current) return;
    cancelPendingJump();
    const token = jumpTokenRef.current;
    void listRef.current
      .scrollToIndex({ index: rowIndex, animated: false, viewPosition: 0.15 })
      .finally(() => {
        if (jumpTokenRef.current !== token) return;
        jumpFrameRef.current = requestAnimationFrame(() => {
          jumpFrameRef.current = null;
          waitForElementAndRun("channel-unread-divider", token, scrollToTarget);
        });
      });
  };

  const handleMarkBannerRead = async () => {
    if (markingRead) return;
    setMarkingRead(true);
    const result = await markRead({
      environmentId,
      input: {
        channelId: channel.id,
        throughSequence: page.throughSequence,
        ...(summary?.manualUnreadToken === undefined
          ? {}
          : { manualUnreadToken: summary.manualUnreadToken }),
      },
    }).finally(() => setMarkingRead(false));
    if (result._tag !== "Success") {
      reportChannelFailure(gt`Could not mark messages as read.`, result);
      return;
    }
    setUnreadBannerDismissed(true);
    setManualUnreadFromId(null);
    setLatchedUnread(0);
  };

  const returnToReply = () => {
    const saved = replyReturn;
    setReplyReturn(null);
    const scrollNode = listRef.current?.getScrollableNode() ?? timelineViewport;
    if (!saved || !scrollNode) return;
    const doc = scrollNode.ownerDocument;
    const view = doc.defaultView ?? window;
    const animated = preferredChannelScrollBehavior(view) === "smooth";
    const fromRow = doc.getElementById(`channel-row-${saved.fromMessageId}`);
    if (fromRow) {
      const topInset = Math.min(120, scrollNode.clientHeight / 3);
      const targetTop =
        scrollNode.scrollTop +
        fromRow.getBoundingClientRect().top -
        scrollNode.getBoundingClientRect().top -
        topInset;
      scrollNode.scrollTo({
        top: targetTop,
        behavior: preferredChannelScrollBehavior(view),
      });
      return;
    }
    const rowIndex = rows.findIndex((row) => row.key === saved.fromMessageId);
    if (rowIndex >= 0 && listRef.current) {
      void listRef.current.scrollToIndex({
        index: rowIndex,
        animated,
        viewPosition: 0.35,
      });
      return;
    }
    void listRef.current?.scrollToOffset({ offset: saved.scrollTop, animated });
  };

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
    setJumpingToTarget(false);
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
      attachments,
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
    noteSocialFollowMessageSent();
    const targetBotId = recipientAgentId ?? lead?.id ?? members[0]?.id ?? null;
    if (targetBotId) noteAgentRequest(environmentId, targetBotId);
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

  const onCancelTask = async (task: OpenBotChannelTask) => {
    if (!canOperateTasks) return;
    const subject = channelTaskInstructionPreview(
      task.instruction,
      task.ownerAgentId,
      nameOf(task.ownerAgentId),
    );
    const message = `${gt`Cancel task`}\n${subject}: ${gt`You cannot continue canceled tasks.`}`;
    const confirmed =
      (await requestConfirmDialog(message, { variant: "destructive" })) ?? window.confirm(message);
    if (!confirmed) return;
    await onTask(task.id, "cancel");
  };

  const handleQueueChannelTaskAction = async (
    taskId: string,
    action: "stop" | "cancel",
  ): Promise<boolean> => {
    if (!canOperateTasks) return false;
    if (action === "cancel") {
      const targetTask = page.tasks.find((item) => item.id === taskId);
      if (targetTask) {
        const subject = channelTaskInstructionPreview(
          targetTask.instruction,
          targetTask.ownerAgentId,
          nameOf(targetTask.ownerAgentId),
        );
        const message = `${gt`Cancel task`}\n${subject}: ${gt`You cannot continue canceled tasks.`}`;
        const confirmed =
          (await requestConfirmDialog(message, { variant: "destructive" })) ??
          window.confirm(message);
        if (!confirmed) return false;
      }
    }
    return onTask(taskId, action);
  };

  const revealLoadedMessage = (
    messageId: string,
    citation?: AssistantCitation,
    fromMessageId?: string,
  ): boolean => {
    const resolvedEntry = allMessages.find(
      (entry) => entry.id === messageId || entry.message.id === messageId,
    );
    const targetRowId = resolvedEntry?.id ?? messageId;
    const doc = timelineViewport?.ownerDocument ?? document;
    const mountedTarget = doc.getElementById(`channel-row-${targetRowId}`);
    const rowIndex = rows.findIndex((row) => row.key === targetRowId);
    if (!mountedTarget && rowIndex < 0) return false;

    cancelPendingJump();
    const token = jumpTokenRef.current;
    setJumpingToTarget(true);

    if (fromMessageId && fromMessageId !== targetRowId) {
      const scrollNode = listRef.current?.getScrollableNode() ?? timelineViewport;
      setReplyReturn({
        fromMessageId,
        scrollTop: scrollNode?.scrollTop ?? 0,
      });
    }

    const reveal = (liveTarget: HTMLElement) => {
      highlightCleanupRef.current?.();
      const source = citation
        ? Array.from(
            liveTarget.querySelectorAll<HTMLElement>("[data-assistant-citation-source]"),
          ).find(
            (element) =>
              element.dataset.assistantCitationSource === targetRowId ||
              element.dataset.assistantCitationSource === messageId,
          )
        : undefined;
      const scrollContainer = listRef.current?.getScrollableNode() ?? timelineViewport;
      const dispose = revealCitationTarget({
        target: liveTarget,
        source,
        citation,
        scrollContainer,
        m: messages,
      });
      const cleanup = () => {
        dispose();
        if (highlightCleanupRef.current === cleanup) highlightCleanupRef.current = null;
      };
      highlightCleanupRef.current = cleanup;
    };

    const mayBeCollapsed =
      resolvedEntry !== undefined &&
      resolvedEntry.author.kind === "agent" &&
      resolvedEntry.message.status !== "streaming" &&
      isLongChannelMessage(expandChatTagReferences(resolvedEntry.message.text)) &&
      !expandedMessageIds.has(targetRowId);

    if (mayBeCollapsed) {
      setExpandedMessageIds((current) => {
        if (current.has(targetRowId)) return current;
        const next = new Set(current);
        next.add(targetRowId);
        return next;
      });
    }

    if (mountedTarget) {
      if (mayBeCollapsed) {
        jumpFrameRef.current = requestAnimationFrame(() => {
          jumpFrameRef.current = null;
          if (jumpTokenRef.current !== token) return;
          const liveTarget = doc.getElementById(`channel-row-${targetRowId}`);
          if (liveTarget) reveal(liveTarget);
        });
        return true;
      }
      reveal(mountedTarget);
      return true;
    }

    const list = listRef.current;
    if (!list) return true;
    void list
      .scrollToIndex({
        index: rowIndex,
        animated: false,
        viewPosition: 0.35,
      })
      .finally(() => {
        if (jumpTokenRef.current !== token) return;
        jumpFrameRef.current = requestAnimationFrame(() => {
          jumpFrameRef.current = null;
          waitForElementAndRun(`channel-row-${targetRowId}`, token, reveal);
        });
      });
    return true;
  };

  const revealLoadedMessageStable = useStableCallback(revealLoadedMessage);

  const loadOlderUntilMessage = async (
    messageId: string,
    citation?: AssistantCitation,
    fromMessageId?: string,
  ) => {
    cancelPendingJump();
    const token = jumpTokenRef.current;
    let cursor = olderCursor;
    const seenIds = new Set(allMessages.map((entry) => entry.id));
    const prependedMessageBatches: OpenBotChannelMessage[][] = [];
    const prependedTaskBatches: ReadonlyArray<OpenBotChannelTask>[] = [];
    let foundEntry: OpenBotChannelMessage | undefined;

    for (let attempt = 0; attempt < MAX_OLDER_JUMP_PAGES && cursor !== null; attempt += 1) {
      if (jumpTokenRef.current !== token) return;
      const result = await readOlder({
        environmentId,
        input: { channelId: channel.id, beforeSequence: cursor },
      });
      if (jumpTokenRef.current !== token) return;
      if (result._tag !== "Success") {
        toastManager.add({
          type: "warning",
          title: gt`Could not load the cited response`,
          description: gt`Click the citation to try again.`,
        });
        return;
      }
      const added: OpenBotChannelMessage[] = [];
      for (const entry of result.value.messages) {
        if (!seenIds.has(entry.id)) {
          seenIds.add(entry.id);
          added.push(entry);
        }
      }
      prependedMessageBatches.unshift(added);
      prependedTaskBatches.unshift(result.value.tasks);
      const nextMessages = [...prependedMessageBatches.flat(), ...allMessages];
      const nextTasks = [...prependedTaskBatches.flat(), ...(history?.tasks ?? [])].filter(
        (task) =>
          (task.state == "completed" || task.state == "cancelled") &&
          !page.tasks.some((current) => current.id == task.id),
      );
      setOlder({
        ...result.value,
        messages: nextMessages,
        tasks: nextTasks,
      });
      foundEntry = added.find((entry) => entry.id === messageId || entry.message.id === messageId);
      if (foundEntry) break;
      if (result.value.olderCursor === cursor) break;
      cursor = result.value.olderCursor;
    }

    if (jumpTokenRef.current !== token) return;
    if (!foundEntry) {
      toastManager.add({
        type: "warning",
        title:
          cursor !== null
            ? gt`Could not load the cited response`
            : gt`The cited response is unavailable`,
        ...(cursor !== null ? { description: gt`Click the citation to try again.` } : {}),
      });
      return;
    }
    const foundId = foundEntry.id;
    jumpFrameRef.current = requestAnimationFrame(() => {
      jumpFrameRef.current = null;
      if (jumpTokenRef.current !== token) return;
      revealLoadedMessageStable(foundId, citation, fromMessageId);
    });
  };

  const jumpToMessage = (
    messageId: string,
    citation?: AssistantCitation,
    fromMessageId?: string,
  ) => {
    if (revealLoadedMessage(messageId, citation, fromMessageId)) return;
    if (olderCursor !== null) {
      void loadOlderUntilMessage(messageId, citation, fromMessageId);
      return;
    }
    toastManager.add({
      type: "warning",
      title: gt`The cited response is unavailable`,
    });
  };

  const applyPendingSearchJump = useEffectEvent(() => {
    const pending = peekChannelMessageJump(environmentId, channel.id);
    if (!pending) return;
    const matched = allMessages.find(
      (entry) => entry.id === pending.messageId || entry.message.id === pending.messageId,
    );
    const targetRowId = matched?.id ?? pending.messageId;
    const hasRow =
      rows.some((row) => row.key === targetRowId) ||
      Boolean(document.getElementById(`channel-row-${targetRowId}`));
    if (!hasRow && olderCursor === null) return;
    clearChannelMessageJump(environmentId, channel.id, pending.messageId);
    jumpToMessage(targetRowId);
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Subscribe to external global-search jump store and reveal the row once loaded.
  useEffect(() => {
    const schedule = () => {
      queueMicrotask(() => {
        applyPendingSearchJump();
      });
    };
    if (allMessages.length >= 0 && environmentId && channel.id) {
      schedule();
    }
    return subscribeChannelMessageJump(schedule);
  }, [environmentId, channel.id, allMessages.length]);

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

  const handleReplyStable = useStableCallback(handleReply);
  const handleDeleteStable = useStableCallback((entry: OpenBotChannelMessage) => {
    void onDelete(entry);
  });
  const handleJumpToMessageStable = useStableCallback(
    (messageId: string, fromMessageId?: string) => {
      jumpToMessage(messageId, undefined, fromMessageId);
    },
  );
  const handleSendCardReplyStable = useStableCallback(
    async (text: string, replyToMessageId?: string) => {
      if (channel.archived || !canSend || !text.trim()) return false;
      const result = await send({
        environmentId,
        input: {
          channelId: channel.id,
          text: text.trim(),
          recipientAgentId: null,
          replyToMessageId: replyToMessageId ?? null,
          attachments: [],
        },
      });
      if (result._tag !== "Success") {
        reportChannelFailure(gt`Could not send the message.`, result);
        return false;
      }
      return true;
    },
  );
  const handleInsertQuoteStable = useStableCallback((quotedText: string) => {
    if (channel.archived) return;
    const prefix = `> ${quotedText.replace(/\n/gu, "\n> ")}\n\n`;
    updateChannelDraft(draftKey, (current) => ({
      body: {
        ...current.body,
        text: `${current.body.text ? `${current.body.text}\n` : ""}${prefix}`.slice(
          0,
          OPENBOT_CHANNEL_MESSAGE_MAX_LENGTH,
        ),
      },
    }));
    const nextText = readChannelDraft(draftKey).body.text;
    inputRef.current?.requestSelectionRange(nextText, {
      start: nextText.length,
      end: nextText.length,
    });
    requestAnimationFrame(() => inputRef.current?.focusAtEnd());
  });
  const handleMarkUnreadStable = useStableCallback((entry: OpenBotChannelMessage) => {
    if (channel.archived) return;
    setManualUnreadFromId(entry.id);
    setUnreadBannerDismissed(false);
    void markRead({
      environmentId,
      input: { channelId: channel.id, markUnread: true },
    }).then((result) => {
      if (result._tag !== "Success") {
        setManualUnreadFromId(null);
        reportChannelFailure(gt`Could not mark channel unread.`, result);
        return;
      }
      toastManager.add({ type: "info", title: gt`Marked unread from here` });
    });
  });
  const handleSendToChannelStable = useStableCallback((text: string) => {
    if (channel.archived || forwardTargetChannels.length === 0) return;
    setForwardText(text);
  });
  const handleCollapseMessageStable = useStableCallback(handleCollapseMessage);
  const timelineActions: ChannelTimelineActions = {
    onReply: handleReplyStable,
    onDelete: handleDeleteStable,
    onMarkUnread: channel.archived ? undefined : handleMarkUnreadStable,
    onSendToChannel:
      !channel.archived && forwardTargetChannels.length > 0 ? handleSendToChannelStable : undefined,
    onJumpToMessage: handleJumpToMessageStable,
    onSendReply: handleSendCardReplyStable,
    onInsertQuote: handleInsertQuoteStable,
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
  const stoppedIds = new Set(stopped.map((task) => task.id));
  const retryHistory = channel.archived
    ? []
    : page.tasks.filter(
        (task) =>
          !stoppedIds.has(task.id) &&
          task.retry !== undefined &&
          (task.state === "completed" || task.state === "failed" || task.state === "cancelled"),
      );
  const continuableStopped = stopped.filter(
    (task) => task.ownerAgentId === null || memberIds.includes(task.ownerAgentId),
  );
  const continueAllStopped = async () => {
    if (!canOperateTasks || continuingAll || continuableStopped.length === 0) return;
    setContinuingAll(true);
    for (const task of continuableStopped) {
      if (!(await onTask(task.id, "resume"))) break;
    }
    setContinuingAll(false);
  };
  const working = channel.archived ? [] : openBotChannelWorkerIds(page);
  const awaiting = channel.archived ? [] : awaitingChannelReplies(page.tasks);
  const queuedTaskCount = (() => {
    if (channel.archived) return 0;
    const queuedIds = new Set<string>();
    for (const item of page.tasks) {
      if (item.state === "queued") queuedIds.add(item.id);
    }
    for (const wait of page.waits ?? []) {
      if (wait.reason === "agent-busy") queuedIds.add(wait.taskId);
    }
    return queuedIds.size;
  })();
  const canQueryUsageLimits = useAtomValue(
    serverEnvironment.openbotAdminPoliciesAction.permissionAtom(environmentId),
  );
  const runUsageLimitQuery = useAtomCommand(serverEnvironment.openbotAdminPoliciesAction, {
    reportFailure: false,
  });
  const [limitedAgents, setLimitedAgents] = useState<ReadonlyMap<string, number | null>>(
    () => new Map(),
  );
  const nowMinute = useNowMinute();
  const threadLimitWaitsAtom = Atom.make((get) => {
    const resets = new Map<string, number | null>();
    for (const entry of summary?.threads ?? EMPTY_CHANNEL_THREADS) {
      const shell = get(
        environmentThreadShells.quietThreadShellAtom(
          scopeThreadRef(environmentId, ThreadId.make(entry.threadId)),
        ),
      );
      const rawReset = shell?.runtime?.usageLimitResetAt ?? null;
      if (!rawReset) continue;
      const parsed = Date.parse(rawReset);
      resets.set(entry.agentId, Number.isFinite(parsed) ? parsed : null);
    }
    return resets;
  });
  const threadLimitResets = useAtomValue(threadLimitWaitsAtom);
  const hasLimitRelevantTasks =
    !channel.archived &&
    (members.length > 0 ||
      stopped.length > 0 ||
      awaiting.some((item) => item.task.state === "queued"));
  const limitPollKey = hasLimitRelevantTasks
    ? `${environmentId}:${channel.id}:${stopped.map((t) => t.id).join(",")}:${awaiting.map((a) => a.task.id).join(",")}:${nowMinute}`
    : null;
  const queryUsageLimits = useEffectEvent(() =>
    runUsageLimitQuery({
      environmentId,
      input: { _tag: "usageLimitStatus" },
    }),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Poll usage-limit reset timestamps while channel members or stopped/queued tasks are active.
  useEffect(() => {
    if (!canQueryUsageLimits || !limitPollKey) return;
    let cancelled = false;
    void queryUsageLimits().then((res) => {
      if (cancelled || res._tag !== "Success" || res.value._tag !== "usageLimits") return;
      setLimitedAgents(
        new Map(res.value.limitedAgents.map((entry) => [entry.agentId, entry.resetsAt])),
      );
    });
    return () => {
      cancelled = true;
    };
  }, [canQueryUsageLimits, limitPollKey]);
  const activeLimitedAgents = (() => {
    const merged = new Map<string, number | null>();
    if (canQueryUsageLimits && limitPollKey) {
      for (const [agentId, resetsAt] of limitedAgents) {
        merged.set(agentId, resetsAt);
      }
    }
    for (const [agentId, resetsAt] of threadLimitResets) {
      if (!merged.has(agentId) || (merged.get(agentId) === null && resetsAt !== null)) {
        merged.set(agentId, resetsAt);
      }
    }
    return merged.size > 0 ? merged : null;
  })();
  const channelLimitWaits = (() => {
    if (channel.archived || !activeLimitedAgents) return [];
    const memberSet = new Set(memberIds);
    const items: Array<{ readonly agentId: string; readonly resetsAt: number | null }> = [];
    for (const [agentId, resetsAt] of activeLimitedAgents) {
      if (!memberSet.has(agentId)) continue;
      if (resetsAt !== null && resetsAt <= Date.parse(nowMinute)) continue;
      items.push({ agentId, resetsAt });
    }
    return items;
  })();
  const googleAppsResult = useAtomValue(
    serverEnvironment.openbotGoogleApps({ environmentId, input: {} }),
  );
  const googleAppsSnapshot = AsyncResult.getOrElse(googleAppsResult, () => null);
  const activeCreditsHold: {
    readonly key: string;
    readonly data: OpenBotCreditsHoldCardData;
  } | null = (() => {
    if (channel.archived) return null;
    const stopCard = googleAppsSnapshot?.stopCard;
    if (stopCard && stopCard.stop === "credits") {
      return {
        key: `channel:${channel.id}:google-apps:${stopCard.app}`,
        data: {
          kind: "credits-hold",
          reason: "balance",
          cost: Math.max(1, stopCard.limitCredits ?? 1),
          balance: 0,
          message: stopCard.message,
        },
      };
    }
    for (
      let index = page.messages.length - 1;
      index >= Math.max(0, page.messages.length - 6);
      index -= 1
    ) {
      const entry = page.messages[index];
      if (!entry || entry.author.kind !== "agent") continue;
      const parsed = parseOpenBotMessageCards(entry.message.text);
      const holdCard = parsed.cards.find(
        (card): card is OpenBotCreditsHoldCardData => card.kind === "credits-hold",
      );
      if (holdCard) {
        return { key: `channel:${channel.id}:msg:${entry.id}`, data: holdCard };
      }
    }
    const creditStoppedTask = stopped.find(
      (task) => task.error !== null && /\bcredits?\b/iu.test(task.error),
    );
    if (creditStoppedTask?.error) {
      return {
        key: `channel:${channel.id}:task:${creditStoppedTask.id}`,
        data: {
          kind: "credits-hold",
          reason: /\bdisabled|turned off\b/iu.test(creditStoppedTask.error)
            ? "agentsOff"
            : "balance",
          cost: 1,
          canEnable: canAdmin,
          message: creditStoppedTask.error,
        },
      };
    }
    return null;
  })();
  const marksKey = channelMarksKey(environmentId, channel.id);
  const channelPinsRecord = useChannelMessageMarksStore(
    (state) => state.byChannelKey[marksKey]?.pins,
  );
  const hydrateChannelMarks = useChannelMessageMarksStore((state) => state.hydrateFromServer);
  const syncChannelMarksFromPage = useChannelMessageMarksStore((state) => state.syncFromPage);
  const setChannelPinned = useChannelMessageMarksStore((state) => state.setPinned);
  const restoreChannelMarks = useChannelMessageMarksStore((state) => state.restoreEntry);
  const fetchChannelMessageMarks = useAtomCommand(serverEnvironment.openbotChannelMessageMarks, {
    reportFailure: false,
    reportDefect: false,
  });
  const saveChannelMessageMark = useAtomCommand(serverEnvironment.openbotChannelMessageMark, {
    reportFailure: false,
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Synchronize channel pins and emoji reactions from the live server page snapshot.
  useEffect(() => {
    syncChannelMarksFromPage(environmentId, channel.id, page);
  }, [environmentId, channel.id, page, syncChannelMarksFromPage]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Hydrate server-persisted channel pins and reactions when opening a channel.
  useEffect(() => {
    let active = true;
    void fetchChannelMessageMarks({
      environmentId,
      input: { channelId: channel.id },
    }).then((result) => {
      if (!active || result._tag !== "Success") return;
      hydrateChannelMarks(environmentId, channel.id, result.value);
    });
    return () => {
      active = false;
    };
  }, [environmentId, channel.id, fetchChannelMessageMarks, hydrateChannelMarks]);

  const handleUnpinMessage = async (messageId: string) => {
    const previous = setChannelPinned(environmentId, channel.id, null, messageId);
    const result = await saveChannelMessageMark({
      environmentId,
      input: {
        channelId: channel.id,
        messageId,
        change: { _tag: "pin", pinned: false },
      },
    });
    if (result._tag === "Success") {
      hydrateChannelMarks(environmentId, channel.id, result.value);
      return;
    }
    restoreChannelMarks(environmentId, channel.id, previous);
    toastManager.add({ type: "error", title: gt`Could not unpin message` });
  };

  const channelPins = channelPinsRecord
    ? Object.values(channelPinsRecord).toSorted((left, right) =>
        right.pinnedAt.localeCompare(left.pinnedAt),
      )
    : [];
  const [pinsPopoverOpen, setPinsPopoverOpen] = useState(false);
  const formatLimitResetLabel = (resetsAt: number | null) => {
    if (resetsAt === null) return gt`Usage limited`;
    const remainingMs = resetsAt - Date.parse(nowMinute);
    if (remainingMs <= 60_000) return gt`Limit resets soon`;
    const totalMinutes = Math.ceil(remainingMs / 60_000);
    if (totalMinutes < 60) return gt`Resets in ${{ minutes: totalMinutes }}m`;
    const hours = Math.floor(totalMinutes / 60);
    const minutes = totalMinutes % 60;
    return minutes > 0 ? gt`Resets in ${{ hours }}h ${{ minutes }}m` : gt`Resets in ${{ hours }}h`;
  };
  const activeWaits = channel.archived ? undefined : page.waits;
  let waits: ReadonlyMap<string, ReadonlyArray<ReactNode>> = EMPTY_WAITS;
  const notes = new Set<string>();
  if (activeWaits && activeWaits.length > 0) {
    const nextWaits = new Map<string, ReactNode[]>();
    for (const wait of activeWaits) {
      const text = waitText(wait);
      if (!text) continue;
      const id = page.tasks.find((task) => task.id == wait.taskId)?.requestMessageId;
      if (!id || !rowKeys.has(id)) {
        notes.add(text);
        continue;
      }
      const items = nextWaits.get(id) ?? [];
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
      nextWaits.set(id, items);
    }
    if (nextWaits.size > 0) waits = nextWaits;
  }

  const handleTimelineLoad = useStableCallback(() => {
    if (initialScrollAtEnd || searchOpen || jumpingToTarget) return;
    const list = listRef.current;
    const scrollNode = list?.getScrollableNode();
    if (scrollNode && scrollNode.scrollHeight > scrollNode.clientHeight + 2) {
      void list?.scrollToEnd({ animated: false });
    }
  });

  const hasStreamingMessage = allMessages.some((entry) => entry.message.status === "streaming");
  const timelineMaintainScrollAtEnd =
    searchOpen || jumpingToTarget
      ? false
      : hasStreamingMessage
        ? CHANNEL_MAINTAIN_SCROLL_AT_END_STREAMING
        : CHANNEL_MAINTAIN_SCROLL_AT_END;
  const timelineMaintainVisibleContentPosition = !searchOpen && !jumpingToTarget;
  const timelineListHeader =
    olderCursor === null && rows.length > 0 ? (
      CHANNEL_TIMELINE_HEADER
    ) : (
      <div className="mx-auto w-full max-w-3xl px-4">
        {olderCursor !== null ? (
          <div className="flex justify-center pt-4 pb-2">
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
        ) : null}
      </div>
    );

  const canDropFiles = !channel.archived && canSend;
  const showUnreadBanner = unreadAtOpen > 0 && !unreadBannerDismissed && unreadFromId !== null;
  const clearDragOverlay = () => {
    dragDepthRef.current = 0;
    setIsDragOver(false);
  };

  return (
    <AssistantCitationClickContext value={handleOpenChannelCitation}>
      <div
        className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden bg-background"
        onDragEnter={(event) => {
          if (!canDropFiles || !event.dataTransfer.types.includes("Files")) return;
          dragDepthRef.current += 1;
          setIsDragOver(true);
        }}
        onDragOver={(event) => {
          if (!canDropFiles) return;
          if (event.dataTransfer.types.includes("Files")) event.preventDefault();
        }}
        onDragLeave={(event) => {
          if (!canDropFiles || !event.dataTransfer.types.includes("Files")) return;
          dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
          if (dragDepthRef.current === 0) setIsDragOver(false);
        }}
        onDrop={(event) => {
          if (!canDropFiles) return;
          clearDragOverlay();
          if (event.dataTransfer.files.length === 0) return;
          event.preventDefault();
          void stageAndUploadChannelFiles({
            environmentId,
            draftKey,
            picked: Array.from(event.dataTransfer.files),
            limitReachedTitle: gt`The attachment limit has been reached.`,
            messages,
          });
        }}
      >
        {isDragOver ? (
          <ChannelFileAndFolderDropOverlay
            environmentId={environmentId}
            channelId={channel.id}
            channelName={channel.name}
            onDropHandled={clearDragOverlay}
          />
        ) : null}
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
            {!channel.archived ? (
              <ExternalBridgeBadges
                environmentId={environmentId}
                channelId={channel.id}
                interactive
              />
            ) : null}
            {!channel.archived ? <RemoteDesktopHeaderButton environmentId={environmentId} /> : null}
            {!channel.archived && memberIds.length > 0 ? (
              <BotVoiceButton
                disabled={!canSend}
                target={{
                  environmentId,
                  channelId: channel.id,
                  afterSequence: page.messages.at(-1)?.sequence ?? 0,
                  send: (text) => onSend(text, [], false),
                }}
              />
            ) : null}
            {!channel.archived && members.length > 0 ? (
              <>
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label={gt`Side question`}
                  aria-pressed={sideQuestionOpen}
                  title={gt`Side question`}
                  onClick={() => setSideQuestionOpen(true)}
                >
                  <MessageCircleQuestionIcon aria-hidden />
                </Button>
                <OpenBotContextMenuButton
                  key={`${environmentId}:${channel.id}`}
                  environmentId={environmentId}
                  bots={members}
                  defaultAgentId={channel.leadAgentId ?? members[0]?.id ?? null}
                  channelId={channel.id}
                  size="icon-sm"
                />
                <OpenBotQueueHeaderButton
                  environmentId={environmentId}
                  bots={members}
                  defaultAgentId={channel.leadAgentId ?? members[0]?.id ?? null}
                  channelId={channel.id}
                  liveSignal={page}
                  onChannelTaskAction={canOperateTasks ? handleQueueChannelTaskAction : undefined}
                  size="icon-sm"
                />
              </>
            ) : null}
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label={gt`Share card`}
              title={gt`Share card`}
              onClick={() =>
                openOpenBotShareCard({
                  kind: "channel",
                  name: channel.name,
                  title: channel.title,
                  memberNames: members.map((member) => member.name),
                })
              }
            >
              <Share2Icon aria-hidden />
            </Button>
            {channelPins.length > 0 ? (
              <Popover open={pinsPopoverOpen} onOpenChange={setPinsPopoverOpen}>
                <PopoverTrigger
                  render={
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      aria-label={gt`Pinned messages (${{ count: channelPins.length }})`}
                      title={gt`Pinned messages`}
                    />
                  }
                >
                  <PinIcon aria-hidden />
                </PopoverTrigger>
                <PopoverPopup align="end" className="w-80">
                  <PopoverTitle className="mb-2 flex items-center justify-between">
                    <span>
                      <T>Pinned messages</T>
                    </span>
                    <Badge size="sm" variant="secondary">
                      {channelPins.length}
                    </Badge>
                  </PopoverTitle>
                  <ul className="max-h-64 space-y-1.5 overflow-y-auto">
                    {channelPins.map((pin) => (
                      <li
                        key={pin.messageId}
                        className="flex items-start gap-2 rounded-lg border border-border/60 p-2 text-xs"
                      >
                        <button
                          type="button"
                          onClick={() => {
                            setPinsPopoverOpen(false);
                            jumpToMessage(pin.messageId);
                          }}
                          className="min-w-0 flex-1 text-left outline-none hover:underline"
                        >
                          <div className="font-medium text-foreground">{pin.authorName}</div>
                          <p className="line-clamp-2 text-muted-foreground">{pin.text}</p>
                        </button>
                        {!channel.archived && canSend ? (
                          <Button
                            type="button"
                            size="icon-xs"
                            variant="ghost"
                            aria-label={gt`Unpin message`}
                            onClick={() => void handleUnpinMessage(pin.messageId)}
                          >
                            <PinOffIcon className="size-3" aria-hidden />
                          </Button>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                </PopoverPopup>
              </Popover>
            ) : null}
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label={gt`Search messages`}
              aria-pressed={searchOpen}
              onClick={openSearch}
            >
              <SearchIcon aria-hidden />
            </Button>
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

        <OpenBotSafeModeBanner environmentId={environmentId} />

        <div className="relative flex min-h-0 flex-1 flex-col">
          <ChatVisualBackdropLayer />
          <div className="relative z-10 flex min-h-0 flex-1 flex-col">
            <ChannelSearchBar
              open={searchOpen}
              query={searchQuery}
              currentIndex={clampedSearchIndex}
              totalMatches={searchMatchKeys.length}
              focusRequestId={searchFocusRequestId}
              onQueryChange={(next) => {
                setSearchQuery(next);
                setSearchIndex(0);
              }}
              onPrevious={() => {
                if (searchMatchKeys.length === 0) return;
                setSearchIndex(
                  (current) => (current - 1 + searchMatchKeys.length) % searchMatchKeys.length,
                );
              }}
              onNext={() => {
                if (searchMatchKeys.length === 0) return;
                setSearchIndex((current) => (current + 1) % searchMatchKeys.length);
              }}
              onClose={closeSearch}
            />
            {showUnreadBanner ? (
              <div className="pointer-events-none absolute inset-x-0 top-3 z-20 flex justify-center px-4">
                <UnreadMessagesBanner
                  count={unreadAtOpen}
                  busy={markingRead}
                  onJumpToUnread={jumpToUnread}
                  onMarkRead={() => void handleMarkBannerRead()}
                />
              </div>
            ) : null}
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
              searchMatchIds={searchMatchIds}
              activeSearchMatchId={activeSearchMatchId}
              onCollapseMessage={handleCollapseMessageStable}
              actions={timelineActions}
              listRef={setTimelineList}
              initialScrollAtEnd={initialScrollAtEnd}
              maintainScrollAtEnd={timelineMaintainScrollAtEnd}
              maintainVisibleContentPosition={timelineMaintainVisibleContentPosition}
              onScroll={handleTimelineScroll}
              onLoad={handleTimelineLoad}
              onLayout={handleTimelineLayout}
              listHeader={timelineListHeader}
            />
          </div>
          {replyReturn !== null || isScrolledAway ? (
            <div className="pointer-events-none absolute inset-x-0 bottom-3 z-20 flex justify-center gap-2 px-4">
              {replyReturn !== null ? (
                <ReplyReturnButton onBack={returnToReply} onStay={() => setReplyReturn(null)} />
              ) : null}
              {isScrolledAway ? (
                <ScrollToLatestButton
                  newMessageCount={newMessagesWhileScrolledUp}
                  onClick={scrollToLatest}
                  onDismiss={
                    newMessagesWhileScrolledUp > 0
                      ? () => setDismissedNewCountAtSequence(latestPersistedSequence)
                      : undefined
                  }
                />
              ) : null}
            </div>
          ) : null}
        </div>
        {!channel.archived ? (
          <AssistantSelectionToolbar
            viewport={timelineViewport}
            isWorking={working.length > 0}
            threadRef={{ environmentId, threadId: channelCitationThreadId(channel.id) }}
            onCite={handleCiteChannelText}
          />
        ) : null}

        <div className="mx-auto flex w-full max-w-3xl shrink-0 flex-col gap-1.5 px-4 pt-1 pb-2 empty:hidden">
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
                  {task.state === "queued" &&
                  task.ownerAgentId &&
                  activeLimitedAgents?.has(task.ownerAgentId) ? (
                    <Badge size="sm" variant="warning">
                      {formatLimitResetLabel(activeLimitedAgents.get(task.ownerAgentId) ?? null)}
                    </Badge>
                  ) : null}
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
          {!channel.archived && members.length > 0 && queuedTaskCount > 0 ? (
            <OpenBotQueueBar
              environmentId={environmentId}
              bots={members}
              defaultAgentId={channel.leadAgentId ?? members[0]?.id ?? null}
              queuedCountHint={queuedTaskCount}
              channelId={channel.id}
              liveSignal={page}
              onChannelTaskAction={canOperateTasks ? handleQueueChannelTaskAction : undefined}
            />
          ) : null}
          {[...notes].map((note) => (
            <p key={note} role="status" className="text-xs text-muted-foreground">
              {note}
            </p>
          ))}
          {channelLimitWaits.length > 0 ? (
            <div
              role="status"
              data-channel-limit-waits="true"
              className="flex flex-wrap items-center gap-2 rounded-xl border border-warning/40 bg-warning/8 px-3 py-2 text-xs"
            >
              <ClockIcon className="size-3.5 shrink-0 text-warning" aria-hidden />
              <span className="font-medium text-foreground">
                <T>Provider usage limit active</T>
              </span>
              <div className="flex flex-wrap items-center gap-1.5">
                {channelLimitWaits.map((wait) => (
                  <Badge key={wait.agentId} size="sm" variant="warning">
                    {nameOf(wait.agentId)} · {formatLimitResetLabel(wait.resetsAt)}
                  </Badge>
                ))}
              </div>
            </div>
          ) : null}
          {activeCreditsHold ? (
            <CreditsHoldCard
              cardKey={activeCreditsHold.key}
              data={activeCreditsHold.data}
              onReply={!channel.archived && canSend ? handleSendCardReplyStable : undefined}
            />
          ) : null}
          {(canOperateTasks && continuableStopped.length > 1) || retryHistory.length > 0 ? (
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
              <span>
                {stopped.length > 0 ? (
                  <T>
                    <Var>{stopped.length}</Var> stopped tasks
                  </T>
                ) : (
                  <T>Retry activity</T>
                )}
              </span>
              <div className="flex items-center gap-1.5">
                {retryHistory.length > 0 ? (
                  <Button
                    type="button"
                    size="xs"
                    variant={showRetryHistory ? "secondary" : "ghost"}
                    aria-pressed={showRetryHistory}
                    onClick={() => setShowRetryHistory((value) => !value)}
                  >
                    <HistoryIcon className="size-3" aria-hidden />
                    <T>
                      Retry activity (<Var>{retryHistory.length}</Var>)
                    </T>
                  </Button>
                ) : null}
                {canOperateTasks && continuableStopped.length > 1 ? (
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={continuingAll}
                    onClick={() => void continueAllStopped()}
                  >
                    <T>Continue all</T>
                  </Button>
                ) : null}
              </div>
            </div>
          ) : null}
          {showRetryHistory && retryHistory.length > 0 ? (
            <div className="space-y-1.5 rounded-xl border border-border/70 bg-muted/20 p-2.5 text-xs">
              {retryHistory.map((task) => {
                const ownerName = nameOf(task.ownerAgentId);
                return (
                  <div key={task.id} className="flex flex-wrap items-center gap-2">
                    <span className="font-medium text-foreground">{ownerName}</span>
                    <span className="min-w-0 flex-1 truncate text-muted-foreground">
                      {channelTaskInlineInstruction(task.instruction, task.ownerAgentId, ownerName)}
                    </span>
                    {task.retry ? (
                      <Badge size="sm" variant="outline">
                        <T>
                          Attempt <Var>{task.retry.attempt}</Var>/<Var>{task.retry.limit}</Var>
                        </T>
                      </Badge>
                    ) : null}
                    {task.retry?.fallback ? (
                      <Badge size="sm" variant="secondary">
                        {task.retry.fallback === "backup" ? (
                          <T>Backup model</T>
                        ) : (
                          <T>Lead fallback</T>
                        )}
                      </Badge>
                    ) : null}
                    <Badge
                      size="sm"
                      variant={
                        task.state === "completed"
                          ? "success"
                          : task.state === "failed"
                            ? "error"
                            : "outline"
                      }
                    >
                      {task.state === "completed" ? (
                        <T>Completed</T>
                      ) : task.state === "failed" ? (
                        <T>Failed</T>
                      ) : task.state === "cancelled" ? (
                        <T>Cancelled</T>
                      ) : task.state === "running" ? (
                        <T>Running</T>
                      ) : (
                        <T>Queued</T>
                      )}
                    </Badge>
                  </div>
                );
              })}
            </div>
          ) : null}
          {stopped.map((task) => {
            const ownerName = nameOf(task.ownerAgentId);
            const instructionText = channelTaskInlineInstruction(
              task.instruction,
              task.ownerAgentId,
              ownerName,
            );
            const owners = new Set(
              page.tasks.flatMap((item) =>
                item.rootTaskId == task.rootTaskId && item.ownerAgentId ? [item.ownerAgentId] : [],
              ),
            );
            return (
              <section
                key={task.id}
                aria-label={gt`${{ name: ownerName }}'s task stopped`}
                className="flex items-center gap-3 rounded-xl border bg-card px-3 py-2"
              >
                <div className="min-w-0 flex-1 text-xs">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <p className="min-w-0 truncate">
                      <span className="font-semibold">{ownerName}</span>
                      {instructionText ? ` ${instructionText}` : null}
                    </p>
                    {task.retry ? (
                      <Badge size="sm" variant="outline">
                        <T>
                          Attempt <Var>{task.retry.attempt}</Var>/<Var>{task.retry.limit}</Var>
                        </T>
                      </Badge>
                    ) : null}
                    {task.retry?.fallback ? (
                      <Badge size="sm" variant="secondary">
                        {task.retry.fallback === "backup" ? (
                          <T>Backup model</T>
                        ) : (
                          <T>Lead fallback</T>
                        )}
                      </Badge>
                    ) : null}
                    {task.ownerAgentId && activeLimitedAgents?.has(task.ownerAgentId) ? (
                      <Badge size="sm" variant="warning">
                        {formatLimitResetLabel(activeLimitedAgents.get(task.ownerAgentId) ?? null)}
                      </Badge>
                    ) : null}
                  </div>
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
                {canOperateTasks ? (
                  <>
                    {task.ownerAgentId === null || memberIds.includes(task.ownerAgentId) ? (
                      <Button
                        size="xs"
                        disabled={continuingAll}
                        onClick={() => void onTask(task.id, "resume")}
                      >
                        <T>Continue</T>
                      </Button>
                    ) : null}
                    <ReassignMenu
                      members={members.filter((member) => member.id !== task.ownerAgentId)}
                      onPick={(agentId) => void onTask(task.id, "reassign", agentId)}
                    />
                    <Button
                      size="xs"
                      variant="ghost"
                      disabled={continuingAll}
                      onClick={() => void onCancelTask(task)}
                    >
                      <T>Cancel task</T>
                    </Button>
                  </>
                ) : null}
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
            decisionRoutingEnabled={channel.decisionRoutingEnabled !== false}
            workingCount={working.length}
            suppressDragDrop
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
        {forwardText !== null && forwardTargetChannels.length > 0 ? (
          <SendToChannelDialog
            environmentId={environmentId}
            bots={bots}
            channels={forwardTargetChannels}
            text={forwardText}
            onClose={() => setForwardText(null)}
          />
        ) : null}
        {!channel.archived && members.length > 0 ? (
          <OpenBotSideQuestionSheet
            key={`${environmentId}:${channel.id}`}
            open={sideQuestionOpen}
            onOpenChange={setSideQuestionOpen}
            environmentId={environmentId}
            bots={members}
            defaultAgentId={channel.leadAgentId ?? members[0]?.id ?? null}
            channelId={channel.id}
          />
        ) : null}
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

function channelFolderBasename(folderPath: string): string {
  const trimmed = folderPath.replace(/[\\/]+$/, "");
  if (trimmed.length === 0) return folderPath;
  const parts = trimmed.split(/[\\/]/);
  return parts.at(-1) || folderPath;
}

function ChannelFileAndFolderDropOverlay(props: {
  readonly environmentId: EnvironmentId;
  readonly channelId: string;
  readonly channelName: string;
  readonly onDropHandled: () => void;
}) {
  const gt = useGT();
  const canEditFolders = useAtomValue(
    serverEnvironment.changeOpenBotChannelFolder.permissionAtom(props.environmentId),
  );
  const changeFolder = useAtomCommand(serverEnvironment.changeOpenBotChannelFolder, {
    reportFailure: false,
  });
  const { environments } = useEnvironments();
  const [overFolderZone, setOverFolderZone] = useState(false);

  const environment = environments.find((entry) => entry.environmentId === props.environmentId);
  const getPathForFile = window.desktopBridge?.getPathForFile;
  const canDropLocalFolder =
    getPathForFile !== undefined &&
    environment !== undefined &&
    isDesktopLocalConnectionTarget(environment.entry.target);

  if (!canEditFolders || !canDropLocalFolder) {
    return (
      <div
        data-channel-drop-overlay="true"
        className="pointer-events-none absolute inset-3 z-40 flex flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-primary/70 bg-background/85 text-sm font-medium text-foreground backdrop-blur-xs"
      >
        <PaperclipIcon aria-hidden className="size-6 text-primary" />
        <span>
          <T>Drop files to attach</T>
        </span>
      </div>
    );
  }

  const mutateFolder = (
    change:
      | { readonly _tag: "add"; readonly path: string }
      | { readonly _tag: "remove"; readonly path: string },
  ) =>
    changeFolder({
      environmentId: props.environmentId,
      input: { channelId: props.channelId, change },
    });

  const reportOutcome = (change: OpenBotChannelFolderChange) => {
    const folder = channelFolderBasename(change.path);
    switch (change._tag) {
      case "replaced":
        toastManager.add({
          type: "success",
          title: gt`Added ${{ folder }} to ${{ channel: props.channelName }}`,
        });
        return;
      case "added": {
        const { replaced } = change;
        const id = toastManager.add({
          type: "success",
          title: gt`Added ${{ folder }} to ${{ channel: props.channelName }}`,
          actionProps: {
            children: gt`Undo`,
            onClick: () => {
              toastManager.close(id);
              void (async () => {
                await mutateFolder({ _tag: "remove", path: change.path });
                for (const previous of replaced) {
                  await mutateFolder({ _tag: "add", path: previous });
                }
              })();
            },
          },
        });
        return;
      }
      case "removed":
        toastManager.add({
          type: "info",
          title: gt`Removed ${{ folder }} from ${{ channel: props.channelName }}`,
        });
        return;
      case "covered":
        toastManager.add({
          type: "info",
          title:
            change.folder === change.path
              ? gt`${{ folder }} is already added`
              : gt`${{ folder }} is in ${{ parent: channelFolderBasename(change.folder) }}, which is already added`,
        });
        return;
      case "refused":
        toastManager.add({
          type: "error",
          title:
            change.refusal === "outside" || change.refusal === "root"
              ? gt`Choose a subfolder of the workspace, the shared folder or an added folder.`
              : change.refusal === "limit"
                ? gt`This channel has reached its folder limit`
                : change.refusal === "protected"
                  ? gt`You cannot add ${{ folder }}: it holds app data or member workspaces`
                  : gt`${{ folder }} is not a folder on this computer`,
        });
        return;
    }
  };

  const grantFolders = async (folders: ReadonlyArray<File>) => {
    for (const folder of folders) {
      const folderPath = resolveLocalFilePath(folder, getPathForFile);
      if (folderPath === null) {
        toastManager.add({
          type: "error",
          title: gt`Could not read the folder path.`,
        });
        continue;
      }
      const result = await mutateFolder({ _tag: "add", path: folderPath });
      if (result._tag !== "Success") {
        reportChannelFailure(gt`Could not change the folders.`, result);
        continue;
      }
      reportOutcome(result.value);
    }
  };

  const handleFolderZoneDragEnter = (event: DragEvent<HTMLDivElement>) => {
    if (!event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    setOverFolderZone(true);
  };

  const handleFolderZoneDragOver = (event: DragEvent<HTMLDivElement>) => {
    if (!event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = "copy";
    setOverFolderZone(true);
  };

  const handleFolderZoneDragLeave = (event: DragEvent<HTMLDivElement>) => {
    if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) {
      return;
    }
    setOverFolderZone(false);
  };

  const handleFolderZoneDrop = (event: DragEvent<HTMLDivElement>) => {
    setOverFolderZone(false);
    if (!event.dataTransfer.types.includes("Files")) return;
    const { folders } = splitTransferredFiles(event.dataTransfer);
    // Non-folder drops bubble to the channel drop handler so file attachments still work.
    if (folders.length === 0) return;
    event.preventDefault();
    event.stopPropagation();
    props.onDropHandled();
    void grantFolders(folders);
  };

  return (
    <div
      data-channel-drop-overlay="true"
      className="pointer-events-none absolute inset-2 z-40 grid grid-cols-1 gap-2 sm:grid-cols-2"
    >
      <div className="flex items-center justify-center rounded-2xl border-2 border-dashed border-primary/60 bg-primary/[0.035] p-4">
        <div
          role="status"
          className="flex items-center gap-2 rounded-full border border-primary/25 bg-background/95 px-4 py-2.5 text-sm font-medium text-foreground shadow-lg"
        >
          <PaperclipIcon className="size-4 shrink-0 text-primary" aria-hidden />
          <T>Drop files to attach</T>
        </div>
      </div>
      <div
        data-channel-folder-drop-zone="true"
        data-dragging={overFolderZone ? "" : undefined}
        onDragEnter={handleFolderZoneDragEnter}
        onDragOver={handleFolderZoneDragOver}
        onDragLeave={handleFolderZoneDragLeave}
        onDrop={handleFolderZoneDrop}
        className={cn(
          "pointer-events-auto flex items-center justify-center rounded-2xl border-2 border-dashed p-4 transition-colors",
          overFolderZone
            ? "border-primary bg-primary/[0.1]"
            : "border-primary/45 bg-background/75 backdrop-blur-xs",
        )}
      >
        <div
          role="status"
          className="pointer-events-none flex items-center gap-2 rounded-full border border-primary/25 bg-background/95 px-4 py-2.5 text-sm font-medium text-foreground shadow-lg"
        >
          <FolderInputIcon className="size-4 shrink-0 text-primary" aria-hidden />
          <T>
            Drop folder to grant <Var>{props.channelName}</Var> access
          </T>
        </div>
      </div>
    </div>
  );
}
