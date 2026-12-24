import { useAtomValue } from "@effect/atom-react";
import {
  LegendList,
  type LegendListRef,
  type LegendListRenderItemProps,
} from "@legendapp/list/react-native";
import { StackActions, useNavigation, useRoute, type RouteProp } from "@react-navigation/native";
import { trackOpenBotChannelRead } from "@t3tools/client-runtime/state/thread-status";
import type { AssistantCitation } from "@t3tools/contracts/assistantCitations";
import { AuthAccessWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ChatAttachment } from "@t3tools/contracts/chatAttachment";
import type { OpenBotBot } from "@t3tools/contracts/openbot";
import {
  OPENBOT_CHANNEL_ASSIGNMENT_LIMIT_ERROR,
  isOwnOpenBotMessage,
  openBotChannelActiveRuns,
  openBotChannelWorkerIds,
  type OpenBotChannelPage,
  type OpenBotChannelMessage,
  type OpenBotChannelStepKind,
  type OpenBotChannelTask,
  type OpenBotChannelTaskAction,
  type OpenBotChannelTaskWait,
  type OpenBotChannelWorkStep,
} from "@t3tools/contracts/openbotChannels";
import { serializeAssistantCitation } from "@t3tools/shared/assistantCitations";
import { expandChatTagReferences, leadingAddress } from "@t3tools/shared/chat-tag-references";
import {
  awaitingChannelReplies,
  channelRows,
  channelTaskInlineInstruction,
  channelTaskInstructionPreview,
  stoppedChannelTasks,
} from "@t3tools/shared/openbotChannelPresentation";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { T, useGT, Var } from "gt-react-native";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentPropsWithRef,
  type ReactNode,
} from "react";
import { Platform, Pressable, ScrollView, useWindowDimensions, View } from "react-native";
import {
  KeyboardStickyView,
  useKeyboardState,
  useReanimatedKeyboardAnimation,
} from "react-native-keyboard-controller";
import Animated, { useAnimatedStyle, useSharedValue } from "react-native-reanimated";

import { COMPOSER_BOTTOM_GUTTER, useComposerBottomInset } from "../../components/ComposerSurface";
import { AppBar } from "../../components/ui/AppBar";
import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { EmptyState } from "../../components/ui/EmptyState";
import { FilePreviewModal, type FilePreviewSource } from "../../components/ui/FilePreviewModal";
import { Menu } from "../../components/ui/Menu";
import { Toast } from "../../components/ui/Toast";
import { useBarOverlap } from "../../components/ui/useBarInset";
import { useFormattingLocale } from "../../i18n/formattingLocale";
import { cn } from "../../lib/cn";
import { useStableCallback } from "../../lib/useStableCallback";
import { NativeScrollViewMarker } from "../../native/NativeScrollViewMarker";
import { useOpenPullRequest } from "../../native/useOpenPullRequest";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { useMarkdownPreviewStyles } from "../files/FileMarkdownPreview";
import { ReadAloudBar } from "../read-aloud/ReadAloudBar";
import { ComposerPopoverHost } from "../threads/ComposerPopoverHost";
import { useMessageTimeFormatter } from "../threads/useMessageTimeFormatter";
import { BotSafeModeBanner } from "./BotSafeModeBanner";
import { ChannelSearchBar } from "./ChannelSearchBar";
import { ChannelAvatar } from "./OpenBotAvatars";
import {
  OpenBotChannelComposer,
  type OpenBotChannelPendingCitation,
} from "./OpenBotChannelComposer";
import {
  resolveChannelPinnedIdSet,
  resolveChannelPinnedMessages,
  resolveViewerReactions,
} from "./openbotChannelMarks";
import { OpenBotChannelRequests } from "./OpenBotChannelRequests";
import {
  OpenBotChannelPinsModal,
  OpenBotQueuedMessagesModal,
  OpenBotSideQuestionModal,
  OpenBotTurnThinkingModal,
  loadChannelPinIds,
  saveChannelPinIds,
} from "./OpenBotChannelOverlays";
import { OpenBotContextUsageSheet, OpenBotMemoryChangesSheet } from "./OpenBotInspectionSheets";
import { syncOpenBotLiveActivity } from "../agent-awareness/openbotLiveActivity";
import {
  ChannelMessagesContext,
  ChannelTimelineContext,
  ChannelTimelineRow,
  channelRowsEqual,
  foldConsecutiveRoutineRuns,
  type ChannelTimelineActions,
  type ChannelTimelineContextValue,
  type DisplayChannelRow,
} from "./OpenBotChannelTimeline";
import { reportOpenBotFailure } from "./openbotHelpers";

const EMPTY_BOTS: ReadonlyArray<OpenBotBot> = [];
const EMPTY_WAITS: ReadonlyMap<string, ReadonlyArray<ReactNode>> = new Map();
const EMPTY_NOTES: ReadonlySet<string> = new Set();
const MAX_JUMP_OLDER_PAGES = 20;

const channelRowKey = (row: DisplayChannelRow) => row.key;
const channelRowType = (row: DisplayChannelRow) => row.kind;

function ChannelScrollView(props: ComponentPropsWithRef<typeof ScrollView>) {
  return (
    <NativeScrollViewMarker style={{ flex: 1 }}>
      <ScrollView {...props} className={cn(props.className, "bg-screen")} />
    </NativeScrollViewMarker>
  );
}

function renderChannelScrollView(props: ComponentPropsWithRef<typeof ScrollView>) {
  return <ChannelScrollView {...props} />;
}

interface ScrollMetricsEvent {
  readonly contentOffset: { readonly y: number };
  readonly contentSize: { readonly height: number };
  readonly layoutMeasurement: { readonly height: number };
}

export interface OpenBotChannelRouteParams {
  readonly environmentId: EnvironmentId;
  readonly channelId: string;
}

export function OpenBotChannelRouteScreen() {
  const gt = useGT();
  const navigation = useNavigation();
  const barOverlap = useBarOverlap();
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
    <View className="flex-1 bg-screen" style={{ paddingTop: barOverlap }}>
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
  const barOverlap = useBarOverlap();
  const composerBottomInset = useComposerBottomInset();
  const { height: windowHeight } = useWindowDimensions();
  const [screenHeight, setScreenHeight] = useState<number | null>(null);
  const [bottomOverlayHeight, setBottomOverlayHeight] = useState(0);
  const popoverHeight = useSharedValue(0);
  const liveBottomOverlayHeight = useSharedValue(0);
  const { height: keyboardTranslation, progress: keyboardProgress } =
    useReanimatedKeyboardAnimation();
  const keyboardInset = useKeyboardState((state) =>
    state.isVisible ? Math.max(0, state.height - composerBottomInset) : 0,
  );
  const effectiveBottomOverlayHeight =
    bottomOverlayHeight > 0 ? bottomOverlayHeight : composerBottomInset + 108;
  const scrollBottomInset = effectiveBottomOverlayHeight + keyboardInset;
  const screenAreaHeight = screenHeight ?? windowHeight;
  const mentionPopoverStyle = useAnimatedStyle(() => {
    const keyboardOffset = keyboardTranslation.value + keyboardProgress.value * composerBottomInset;
    const composerTop = screenAreaHeight + keyboardOffset - liveBottomOverlayHeight.value;
    return {
      maxHeight: Math.min(200, Math.max(0, composerTop - barOverlap - 12)),
    };
  });
  const scrollToBottomLiftStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: -popoverHeight.value }],
  }));
  const { environmentId, page } = props;
  const canAdmin = useEnvironmentScope(environmentId, AuthAccessWriteScope);
  const channel = page.channel;
  const bots =
    AsyncResult.getOrElse(
      useAtomValue(serverEnvironment.openbotBotsLive({ environmentId, input: {} })),
      () => null,
    )?.bots ?? EMPTY_BOTS;
  const markdownStyles = useMarkdownPreviewStyles();
  const formatTime = useMessageTimeFormatter();
  const openLink = useOpenPullRequest();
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
  const canMarkMessage = useAtomValue(
    serverEnvironment.openbotChannelMessageMark.permissionAtom(environmentId),
  );
  const markMessage = useAtomCommand(serverEnvironment.openbotChannelMessageMark, {
    reportFailure: false,
  });
  const [pinOverrides, setPinOverrides] = useState<Readonly<Record<string, boolean>>>({});
  const [reactionOverrides, setReactionOverrides] = useState<
    Readonly<Record<string, string | null>>
  >({});
  const [older, setOlder] = useState<OpenBotChannelPage | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [replyTo, setReplyTo] = useState<OpenBotChannelMessage | null>(null);
  const [pendingCitation, setPendingCitation] = useState<OpenBotChannelPendingCitation | null>(
    null,
  );
  const [previewFile, setPreviewFile] = useState<FilePreviewSource | null>(null);
  const [stopping, setStopping] = useState(false);
  const [stepsOpen, setStepsOpen] = useState(false);
  const [thinkingModalOpen, setThinkingModalOpen] = useState(false);
  const [memoryChangesOpen, setMemoryChangesOpen] = useState(false);
  const [contextUsageOpen, setContextUsageOpen] = useState(false);
  const [queueModalOpen, setQueueModalOpen] = useState(false);
  const [sideQuestionModalOpen, setSideQuestionModalOpen] = useState(false);
  const [pinsModalOpen, setPinsModalOpen] = useState(false);
  const [pinIds, setPinIds] = useState<string[]>(() =>
    loadChannelPinIds(environmentId, channel.id),
  );
  const [awaitingOpen, setAwaitingOpen] = useState(false);
  const [stoppedOpen, setStoppedOpen] = useState(false);
  const [highlightedMessageId, setHighlightedMessageId] = useState<string | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchIndex, setSearchIndex] = useState(0);
  const [searchFocusRequestId, setSearchFocusRequestId] = useState(0);
  const [topOverlayHeight, setTopOverlayHeight] = useState(0);
  const [jumpNotice, setJumpNotice] = useState<string | null>(null);
  const [showScrollToBottom, setShowScrollToBottom] = useState(false);
  const [maintainAtEnd, setMaintainAtEnd] = useState(true);
  const highlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const jumpNoticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mountedRef = useRef(true);
  const jumpRequestRef = useRef(0);
  const pendingScrollMessageIdRef = useRef<string | null>(null);
  // The unread count when the channel opened marks where the divider goes; reading clears it.
  const [unreadAtOpen] = useState(() => summary?.unreadCount ?? 0);
  const listRef = useRef<LegendListRef>(null);
  const didInitialScrollRef = useRef(false);

  const history = page.olderCursor == null ? null : older;
  const allMessages = useMemo(
    () =>
      history
        ? [
            ...history.messages.filter(
              (entry) => page.messages[0] == null || entry.sequence < page.messages[0].sequence,
            ),
            ...page.messages,
          ]
        : page.messages,
    [history, page.messages],
  );
  const messagesById = useMemo(() => {
    const map = new Map<string, OpenBotChannelMessage>();
    for (const message of allMessages) {
      map.set(message.id, message);
    }
    return map;
  }, [allMessages]);
  const allTasks = useMemo(
    () => (history ? [...history.tasks, ...page.tasks] : page.tasks),
    [history, page.tasks],
  );
  const rows = useMemo(() => channelRows(allMessages, allTasks), [allMessages, allTasks]);
  const olderCursor = history ? history.olderCursor : page.olderCursor;
  const olderCount = history ? history.olderCount : page.olderCount;
  const unreadFromId = useMemo(
    () =>
      unreadAtOpen > 0
        ? (rows
            .filter((row) => row.kind == "message" && !isOwnOpenBotMessage(row.entry))
            .at(-unreadAtOpen)?.key ??
          rows.find((row) => row.kind != "day")?.key ??
          null)
        : null,
    [unreadAtOpen, rows],
  );
  const displayRows = useMemo(
    () => foldConsecutiveRoutineRuns(rows, unreadFromId),
    [rows, unreadFromId],
  );
  const searchTerms = useMemo(
    () => (searchOpen ? searchQuery.trim().toLocaleLowerCase().split(/\s+/u).filter(Boolean) : []),
    [searchOpen, searchQuery],
  );
  const searchMatchKeys = useMemo(
    () =>
      searchTerms.length === 0
        ? []
        : rows.flatMap((row) => {
            if (row.kind === "day" || row.kind === "routing" || row.kind === "reset") return [];
            const haystack =
              `${row.entry.author.name} ${expandChatTagReferences(row.entry.message.text)}`.toLocaleLowerCase();
            return searchTerms.every((term) => haystack.includes(term)) ? [row.key] : [];
          }),
    [rows, searchTerms],
  );
  const clampedSearchIndex =
    searchMatchKeys.length > 0
      ? ((searchIndex % searchMatchKeys.length) + searchMatchKeys.length) % searchMatchKeys.length
      : 0;
  const activeSearchMatchId =
    searchOpen && searchMatchKeys.length > 0 ? (searchMatchKeys[clampedSearchIndex] ?? null) : null;
  const searchMatchIds = useMemo(
    () => (searchOpen && searchMatchKeys.length > 0 ? new Set(searchMatchKeys) : undefined),
    [searchOpen, searchMatchKeys],
  );
  const openSearch = () => {
    setSearchOpen(true);
    setSearchFocusRequestId((current) => current + 1);
  };
  const closeSearch = () => {
    setSearchOpen(false);
    setSearchQuery("");
    setSearchIndex(0);
  };
  const atBottom = useRef(true);
  const userScrolledAwayRef = useRef(false);
  const [seenLatest, setSeenLatest] = useState(true);

  const latestRowsRef = useRef(displayRows);
  const latestAllMessagesRef = useRef(allMessages);
  const latestOlderCursorRef = useRef(olderCursor);
  const latestHistoryTasksRef = useRef(history?.tasks ?? []);
  const latestPageTasksRef = useRef(page.tasks);
  const latestLoadingOlderRef = useRef(loadingOlder);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps async jump-to-message paging handlers reading the latest committed timeline state
  useEffect(() => {
    latestRowsRef.current = displayRows;
    latestAllMessagesRef.current = allMessages;
    latestOlderCursorRef.current = olderCursor;
    latestHistoryTasksRef.current = history?.tasks ?? [];
    latestPageTasksRef.current = page.tasks;
    latestLoadingOlderRef.current = loadingOlder;
  }, [displayRows, allMessages, olderCursor, history, page.tasks, loadingOlder]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears highlight/jump-notice timers and marks unmounted on cleanup
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (highlightTimerRef.current) clearTimeout(highlightTimerRef.current);
      if (jumpNoticeTimerRef.current) clearTimeout(jumpNoticeTimerRef.current);
    };
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scrolls LegendList to the active search match when navigating results
  useEffect(() => {
    if (!activeSearchMatchId) return;
    const index = latestRowsRef.current.findIndex(
      (row) =>
        row.key === activeSearchMatchId ||
        (row.kind === "routine-group" &&
          row.items.some((item) => item.key === activeSearchMatchId)),
    );
    if (index < 0) return;
    didInitialScrollRef.current = true;
    userScrolledAwayRef.current = true;
    atBottom.current = false;
    setMaintainAtEnd(false);
    void listRef.current?.scrollToIndex({ index, animated: true, viewPosition: 0.35 });
  }, [activeSearchMatchId]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scrolls LegendList to a quoted target once auto-loaded older pages commit into rows
  useEffect(() => {
    const targetId = pendingScrollMessageIdRef.current;
    if (!targetId) return;
    const index = displayRows.findIndex(
      (row) =>
        row.key === targetId ||
        (row.kind === "routine-group" && row.items.some((item) => item.key === targetId)),
    );
    if (index < 0) {
      if (messagesById.has(targetId)) pendingScrollMessageIdRef.current = null;
      return;
    }
    pendingScrollMessageIdRef.current = null;
    void listRef.current?.scrollToIndex({ index, animated: true, viewPosition: 0.3 });
  }, [displayRows, messagesById]);

  const showJumpNotice = (message: string) => {
    setJumpNotice(message);
    if (jumpNoticeTimerRef.current) clearTimeout(jumpNoticeTimerRef.current);
    jumpNoticeTimerRef.current = setTimeout(() => {
      setJumpNotice(null);
      jumpNoticeTimerRef.current = null;
    }, 3200);
  };

  const flashHighlight = (messageId: string) => {
    setHighlightedMessageId(messageId);
    if (highlightTimerRef.current) clearTimeout(highlightTimerRef.current);
    highlightTimerRef.current = setTimeout(() => {
      setHighlightedMessageId(null);
      highlightTimerRef.current = null;
    }, 1600);
  };

  const scrollToBottom = (animated: boolean) => {
    didInitialScrollRef.current = true;
    userScrolledAwayRef.current = false;
    atBottom.current = true;
    setMaintainAtEnd(true);
    setShowScrollToBottom(false);
    setSeenLatest(true);
    void listRef.current?.scrollToEnd({ animated });
  };

  const handleScrollMetrics = (nativeEvent: ScrollMetricsEvent) => {
    if (!didInitialScrollRef.current) return;
    const { contentOffset, contentSize, layoutMeasurement } = nativeEvent;
    const distanceFromBottom = contentSize.height - contentOffset.y - layoutMeasurement.height;
    const nearBottom = distanceFromBottom < 48;
    if (userScrolledAwayRef.current) {
      atBottom.current = nearBottom;
      if (nearBottom) {
        userScrolledAwayRef.current = false;
        setMaintainAtEnd(true);
        setSeenLatest(true);
      } else {
        setMaintainAtEnd(false);
      }
      setShowScrollToBottom(distanceFromBottom > 120);
      return;
    }
    if (distanceFromBottom > 120 && contentSize.height > layoutMeasurement.height) {
      setShowScrollToBottom(true);
    } else if (nearBottom) {
      setShowScrollToBottom(false);
      setSeenLatest(true);
    }
  };

  const fetchOlderPage = async (beforeSequence: number) => {
    setLoadingOlder(true);
    const result = await readOlder({
      environmentId,
      input: { channelId: channel.id, beforeSequence },
    }).finally(() => {
      if (mountedRef.current) setLoadingOlder(false);
    });
    if (result._tag !== "Success") {
      reportOpenBotFailure(gt`Could not load older messages.`, result);
      return null;
    }
    return result.value;
  };

  const jumpToMessage = async (messageId: string) => {
    const existingIndex = latestRowsRef.current.findIndex(
      (row) =>
        row.key === messageId ||
        (row.kind === "routine-group" && row.items.some((item) => item.key === messageId)),
    );
    if (existingIndex >= 0) {
      pendingScrollMessageIdRef.current = null;
      didInitialScrollRef.current = true;
      userScrolledAwayRef.current = true;
      atBottom.current = false;
      setMaintainAtEnd(false);
      setShowScrollToBottom(true);
      void listRef.current?.scrollToIndex({
        index: existingIndex,
        animated: true,
        viewPosition: 0.3,
      });
      flashHighlight(messageId);
      return;
    }
    if (latestOlderCursorRef.current === null) {
      showJumpNotice(gt`Quoted message is no longer in this channel.`);
      return;
    }
    if (latestLoadingOlderRef.current) {
      showJumpNotice(gt`Quoted message isn't loaded yet.`);
      return;
    }
    didInitialScrollRef.current = true;
    userScrolledAwayRef.current = true;
    atBottom.current = false;
    setMaintainAtEnd(false);
    const requestToken = jumpRequestRef.current + 1;
    jumpRequestRef.current = requestToken;

    let cursor: number | null = latestOlderCursorRef.current;
    const baseMessages = latestAllMessagesRef.current;
    const baseHistoryTasks = latestHistoryTasksRef.current;
    const seenIds = new Set(baseMessages.map((entry) => entry.id));
    const prependedChunks: Array<ReadonlyArray<OpenBotChannelMessage>> = [];
    const prependedTaskChunks: Array<ReadonlyArray<OpenBotChannelTask>> = [];
    let latestLoadedPage: OpenBotChannelPage | null = null;
    let found = false;
    let failed = false;
    let pagesLoaded = 0;

    while (cursor !== null && pagesLoaded < MAX_JUMP_OLDER_PAGES) {
      pagesLoaded += 1;
      const loaded = await fetchOlderPage(cursor);
      if (!mountedRef.current || jumpRequestRef.current !== requestToken) return;
      if (!loaded) {
        failed = true;
        break;
      }
      latestLoadedPage = loaded;
      const added: OpenBotChannelMessage[] = [];
      for (const entry of loaded.messages) {
        if (!seenIds.has(entry.id)) {
          seenIds.add(entry.id);
          added.push(entry);
        }
      }
      if (added.length > 0) {
        prependedChunks.unshift(added);
      }
      if (loaded.tasks.length > 0) {
        prependedTaskChunks.unshift(loaded.tasks);
      }
      if (seenIds.has(messageId)) {
        found = true;
        break;
      }
      if (loaded.olderCursor === cursor && added.length === 0) {
        failed = true;
        break;
      }
      cursor = loaded.olderCursor;
    }

    if (!mountedRef.current || jumpRequestRef.current !== requestToken) return;
    if (latestLoadedPage) {
      const mergedMessages: OpenBotChannelMessage[] = [];
      for (const chunk of prependedChunks) {
        mergedMessages.push(...chunk);
      }
      mergedMessages.push(...baseMessages);

      const mergedTasks: OpenBotChannelTask[] = [];
      for (const chunk of prependedTaskChunks) {
        mergedTasks.push(...chunk);
      }
      mergedTasks.push(...baseHistoryTasks);
      const filteredTasks = mergedTasks.filter(
        (task) =>
          (task.state == "completed" || task.state == "cancelled") &&
          !latestPageTasksRef.current.some((current) => current.id == task.id),
      );
      setOlder({
        ...latestLoadedPage,
        messages: mergedMessages,
        tasks: filteredTasks,
      });
    }
    if (found) {
      pendingScrollMessageIdRef.current = messageId;
      setShowScrollToBottom(true);
      flashHighlight(messageId);
      return;
    }
    showJumpNotice(
      failed || cursor !== null
        ? gt`Quoted message isn't loaded yet.`
        : gt`Quoted message is no longer in this channel.`,
    );
  };

  const handleCite = (entry: OpenBotChannelMessage, citation: AssistantCitation) => {
    const targetBot =
      entry.author.kind === "agent" &&
      channel.members.some((member) => member.agentId === entry.author.id)
        ? {
            id: entry.author.id,
            name: bots.find((bot) => bot.id === entry.author.id)?.name ?? entry.author.name,
          }
        : undefined;
    setPendingCitation((prev) => ({
      citation,
      markdown: serializeAssistantCitation(citation),
      targetBot,
      nonce: (prev?.nonce ?? 0) + 1,
    }));
  };

  const [readOnView] = useState(trackOpenBotChannelRead);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells the server the person has seen the channel up to its newest message once scrolled near the bottom
  useEffect(() => {
    if (!seenLatest) return;
    const input = readOnView(summary, page.throughSequence);
    if (!input) return;
    void markRead({
      environmentId,
      input,
    });
  }, [seenLatest, readOnView, summary, page.throughSequence, environmentId, markRead]);
  const memberIds = channel.members.map((member) => member.agentId);
  const members = memberIds.flatMap((id) => bots.filter((bot) => bot.id === id));
  const nameOf = (id: string | null) =>
    id === null ? gt`A member` : (bots.find((bot) => bot.id === id)?.name ?? id);

  const loadOlder = async () => {
    if (olderCursor === null || loadingOlder) return;
    const loaded = await fetchOlderPage(olderCursor);
    if (!loaded || !mountedRef.current) return;
    const ids = new Set(allMessages.map((entry) => entry.id));
    const added = loaded.messages.filter((entry) => !ids.has(entry.id));
    setOlder({
      ...loaded,
      messages: [...added, ...allMessages],
      tasks: [...loaded.tasks, ...(history?.tasks ?? [])].filter(
        (task) =>
          (task.state == "completed" || task.state == "cancelled") &&
          !page.tasks.some((current) => current.id == task.id),
      ),
    });
  };
  const onSend = async (text: string, attachments: ReadonlyArray<ChatAttachment>) => {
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
    scrollToBottom(true);
    void syncOpenBotLiveActivity({
      environmentId,
      kind: "channel",
      targetId: channel.id,
      targetName: channel.name,
      statusText: gt`Working in #${{ channel: channel.name }}`,
      phase: "starting",
    });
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
        setReplyTo((current) => (current?.id == entry.id ? null : current));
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
  const workingSteps: readonly OpenBotChannelWorkStep[] = channel.archived
    ? []
    : (page.workingSteps ?? []);
  const queuedTasks = useMemo(
    () =>
      channel.archived
        ? []
        : page.tasks.filter(
            (task) =>
              task.state === "queued" || task.state === "waiting" || task.state === "paused",
          ),
    [channel.archived, page.tasks],
  );
  const commentaryMessages = useMemo(
    () =>
      allMessages.filter(
        (entry) =>
          entry.message.itemType === "commentary" ||
          entry.message.itemType === "plan" ||
          entry.message.itemType === "subagents",
      ),
    [allMessages],
  );
  const pinnedIdSet = useMemo(
    () =>
      resolveChannelPinnedIdSet({
        serverPins: page.pins,
        localPinIds: pinIds,
        pinOverrides,
      }),
    [page.pins, pinIds, pinOverrides],
  );
  const pinnedMessages = useMemo(
    () =>
      resolveChannelPinnedMessages({
        channelId: channel.id,
        serverPins: page.pins,
        messages: allMessages,
        pinnedIds: pinnedIdSet,
      }),
    [channel.id, page.pins, allMessages, pinnedIdSet],
  );
  const viewerReactions = useMemo(
    () =>
      resolveViewerReactions({
        serverReactions: page.reactions,
        reactionOverrides,
      }),
    [page.reactions, reactionOverrides],
  );
  const applyPinChange = useStableCallback(
    async (
      messageId: string,
      pinned: boolean,
      metadata?: { readonly authorName: string; readonly text: string },
    ) => {
      setPinOverrides((prev) => ({ ...prev, [messageId]: pinned }));
      setPinIds((prev) => {
        const next = pinned
          ? prev.includes(messageId)
            ? prev
            : [messageId, ...prev]
          : prev.filter((id) => id !== messageId);
        saveChannelPinIds(environmentId, channel.id, next);
        return next;
      });
      if (!canMarkMessage) return;
      const result = await markMessage({
        environmentId,
        input: {
          channelId: channel.id,
          messageId,
          change: {
            _tag: "pin",
            pinned,
            ...(metadata
              ? { authorName: metadata.authorName, text: metadata.text.slice(0, 400) }
              : {}),
          },
        },
      });
      if (result._tag === "Success") {
        setPinOverrides((prev) => {
          if (!(messageId in prev)) return prev;
          const next = { ...prev };
          delete next[messageId];
          return next;
        });
      }
    },
  );
  const togglePin = useStableCallback((entry: OpenBotChannelMessage) => {
    const nextPinned = !pinnedIdSet.has(entry.id);
    void applyPinChange(entry.id, nextPinned, {
      authorName: entry.author.name,
      text: entry.message.text,
    });
  });
  const toggleReaction = useStableCallback(async (entry: OpenBotChannelMessage, emoji: string) => {
    if (!canMarkMessage) return;
    const current = viewerReactions[entry.id] ?? null;
    const nextEmoji = current === emoji ? null : emoji;
    setReactionOverrides((prev) => ({ ...prev, [entry.id]: nextEmoji }));
    const result = await markMessage({
      environmentId,
      input: {
        channelId: channel.id,
        messageId: entry.id,
        change: { _tag: "reaction", emoji: nextEmoji },
      },
    });
    if (result._tag === "Success") {
      setReactionOverrides((prev) => {
        if (!(entry.id in prev)) return prev;
        const next = { ...prev };
        delete next[entry.id];
        return next;
      });
    } else {
      setReactionOverrides((prev) => {
        if (!(entry.id in prev)) return prev;
        const next = { ...prev };
        delete next[entry.id];
        return next;
      });
    }
  });

  const liveActivityWorkingCount = working.length;
  const liveActivityStepLabel = workingSteps.at(-1)?.label ?? "";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- pushes live channel execution updates to OS Live Activity
  useEffect(() => {
    if (channel.archived) return;
    if (liveActivityWorkingCount > 0 || activeRuns.length > 0) {
      void syncOpenBotLiveActivity({
        environmentId,
        kind: "channel",
        targetId: channel.id,
        targetName: channel.name,
        statusText: liveActivityStepLabel || gt`Working in #${{ channel: channel.name }}`,
        phase: "running",
      });
    } else {
      void syncOpenBotLiveActivity({
        environmentId,
        kind: "channel",
        targetId: channel.id,
        targetName: channel.name,
        statusText: gt`Done`,
        phase: "completed",
      });
    }
  }, [
    channel.archived,
    channel.id,
    channel.name,
    environmentId,
    liveActivityWorkingCount,
    liveActivityStepLabel,
    activeRuns.length,
    gt,
  ]);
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
  const activeWaits = channel.archived ? [] : (page.waits ?? []);
  const { waits, notes, waitsKey } = (() => {
    if (activeWaits.length === 0) {
      return { waits: EMPTY_WAITS, notes: EMPTY_NOTES, waitsKey: "" };
    }
    const rowKeySet = new Set(rows.map((row) => row.key));
    const waitsMap = new Map<string, ReactNode[]>();
    const notesSet = new Set<string>();
    const keyParts: string[] = [];
    for (const wait of activeWaits) {
      const text = waitText(wait);
      if (!text) continue;
      const id = page.tasks.find((task) => task.id == wait.taskId)?.requestMessageId;
      if (!id || !rowKeySet.has(id)) {
        notesSet.add(text);
        continue;
      }
      keyParts.push(`${id}:${wait.taskId}:${wait.reason}:${wait.agentId}:${text}`);
      const items = waitsMap.get(id) ?? [];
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
      waitsMap.set(id, items);
    }
    return {
      waits: waitsMap.size > 0 ? waitsMap : EMPTY_WAITS,
      notes: notesSet.size > 0 ? notesSet : EMPTY_NOTES,
      waitsKey: keyParts.join("|"),
    };
  })();

  const decisionRoutes = useMemo(() => {
    if (!page.decisionRoutes) return undefined;
    return Object.keys(page.decisionRoutes).length > 0 ? page.decisionRoutes : undefined;
  }, [page.decisionRoutes]);
  const decisionRoutesKey = useMemo(() => {
    if (!decisionRoutes) return "";
    return Object.entries(decisionRoutes)
      .map(
        ([id, route]) =>
          `${id}:${route.mode}:${route.confidence}:${route.targetBotIds.join(",")}:${route.reason ?? ""}:${route.modelLabel ?? ""}`,
      )
      .join("|");
  }, [decisionRoutes]);

  const stableOnCite = useStableCallback(handleCite);
  const stableOnDelete = useStableCallback(onDelete);
  const stableOnJumpToMessage = useStableCallback((messageId: string) => {
    void jumpToMessage(messageId);
  });
  const stableOnOpenLink = useStableCallback((href: string) => {
    void openLink(href);
  });
  const stableOnSendCardReply = useStableCallback((replyText: string) => onSend(replyText, []));
  const handleLoadOlderPress = useStableCallback(() => {
    didInitialScrollRef.current = true;
    userScrolledAwayRef.current = true;
    atBottom.current = false;
    setMaintainAtEnd(false);
    void loadOlder();
  });

  const timelineActions: ChannelTimelineActions = {
    onReply: setReplyTo,
    onCite: stableOnCite,
    onDelete: stableOnDelete,
    onTogglePin: canMarkMessage ? togglePin : undefined,
    pinnedIds: pinnedIdSet,
    onToggleReaction: canMarkMessage ? toggleReaction : undefined,
    reactionsByMessage: page.reactionsByMessage,
    serverViewerReactions: page.reactions,
    viewerReactions,
    onPressPreview: setPreviewFile,
    onJumpToMessage: stableOnJumpToMessage,
  };
  const windowsDrivePaths = useAtomValue(
    serverEnvironment.configValueAtom(environmentId),
    (config) => config?.environment.capabilities.windowsDrivePaths,
  );
  const timelineContext: ChannelTimelineContextValue = {
    environmentId,
    canAdmin,
    bots,
    archived: channel.archived,
    actions: timelineActions,
    markdownTextStyle: markdownStyles.nativeTextStyle,
    formatTime,
    onOpenLink: stableOnOpenLink,
    onSendCardReply: channel.archived ? undefined : stableOnSendCardReply,
    windowsDrivePaths,
  };

  const marksKey = useMemo(
    () =>
      `${[...pinnedIdSet].join(",")}|${JSON.stringify(page.reactionsByMessage ?? {})}|${JSON.stringify(viewerReactions)}`,
    [pinnedIdSet, page.reactionsByMessage, viewerReactions],
  );
  const listExtraData = `${highlightedMessageId ?? ""}|${activeSearchMatchId ?? ""}|${searchOpen ? searchQuery : ""}|${searchMatchKeys.length}|${unreadFromId ?? ""}|${waitsKey}|${decisionRoutesKey}|${marksKey}`;
  const listContentContainerStyle = useMemo(
    () => ({
      paddingHorizontal: 16,
      paddingTop: barOverlap + topOverlayHeight + 16,
      paddingBottom: scrollBottomInset + 16,
    }),
    [barOverlap, topOverlayHeight, scrollBottomInset],
  );
  const listScrollIndicatorInsets = useMemo(
    () => ({ top: barOverlap + topOverlayHeight, bottom: scrollBottomInset }),
    [barOverlap, topOverlayHeight, scrollBottomInset],
  );
  const listHeader = useMemo(
    () =>
      olderCursor !== null ? (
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
            onPress={handleLoadOlderPress}
          />
        </View>
      ) : null,
    [olderCursor, olderCount, loadingOlder, gt, handleLoadOlderPress],
  );
  const listEmpty = (
    <View className="items-center gap-2 py-16">
      <ChannelAvatar environmentId={environmentId} channel={channel} bots={bots} size={56} />
      <Text className="font-t3-semibold text-base text-foreground">{channel.name}</Text>
      {channel.title ? (
        <Text className="text-center text-sm text-foreground-muted">{channel.title}</Text>
      ) : null}
      {channel.instructions ? (
        <Text className="text-center text-sm text-foreground-muted">{channel.instructions}</Text>
      ) : null}
    </View>
  );
  const renderRow = ({ item }: LegendListRenderItemProps<DisplayChannelRow>) => {
    const isRoutineGroup = item.kind === "routine-group";
    const groupHasActiveMatch =
      isRoutineGroup && item.items.some((entry) => activeSearchMatchId === entry.key);
    const groupHasSearchMatch =
      isRoutineGroup && item.items.some((entry) => searchMatchIds?.has(entry.key) === true);
    const isActiveSearchMatch = activeSearchMatchId === item.key || groupHasActiveMatch;
    const isSearchMatch =
      isActiveSearchMatch || searchMatchIds?.has(item.key) === true || groupHasSearchMatch;
    const searchMatch = isActiveSearchMatch ? "active" : isSearchMatch ? "match" : undefined;
    return (
      <ChannelTimelineRow
        row={item}
        showUnread={item.kind !== "day" && item.key === unreadFromId}
        highlighted={item.key === highlightedMessageId}
        searchMatch={searchMatch}
        decisionRoute={
          item.kind === "message"
            ? (item.entry.decisionRoute ?? decisionRoutes?.[item.entry.id])
            : undefined
        }
        waitNodes={waits.get(item.key)}
      />
    );
  };

  return (
    <View
      className="flex-1 bg-screen"
      onLayout={(event) => {
        const height = event.nativeEvent.layout.height;
        setScreenHeight((current) =>
          current !== null && Math.abs(current - height) <= 1 ? current : height,
        );
      }}
    >
      <AppBar
        title={channel.name}
        subtitle={[channel.title, gt`${{ count: memberIds.length }} members`]
          .filter(Boolean)
          .join(" · ")}
        onBack={() => navigation.goBack()}
        actions={[
          {
            icon: "magnifyingglass" as AppSymbolName,
            accessibilityLabel: gt`Search messages`,
            onPress: openSearch,
          },
          ...(channel.archived
            ? []
            : [
                {
                  icon: "brain" as AppSymbolName,
                  accessibilityLabel: gt`Turn thinking`,
                  onPress: () => setThinkingModalOpen(true),
                },
                {
                  icon: "doc.text" as AppSymbolName,
                  accessibilityLabel: gt`Memory changes`,
                  onPress: () => setMemoryChangesOpen(true),
                },
                ...(members.length > 0
                  ? [
                      {
                        icon: "chart.bar.xaxis" as AppSymbolName,
                        accessibilityLabel: gt`Context usage`,
                        onPress: () => setContextUsageOpen(true),
                      },
                      {
                        icon: "questionmark.bubble" as AppSymbolName,
                        accessibilityLabel: gt`Side question`,
                        onPress: () => setSideQuestionModalOpen(true),
                      },
                      {
                        icon: "list.bullet.indent" as AppSymbolName,
                        accessibilityLabel: gt`Queued messages`,
                        onPress: () => setQueueModalOpen(true),
                      },
                    ]
                  : []),
                ...(pinnedMessages.length > 0
                  ? [
                      {
                        icon: "pin" as AppSymbolName,
                        accessibilityLabel: gt`Pinned messages (${{ count: pinnedMessages.length }})`,
                        onPress: () => setPinsModalOpen(true),
                      },
                    ]
                  : []),
                {
                  icon: "gearshape" as AppSymbolName,
                  accessibilityLabel: gt`Channel settings`,
                  onPress: () =>
                    navigation.dispatch(
                      StackActions.push("SettingsOpenBotChannelSettings", {
                        environmentId,
                        channelId: channel.id,
                      }),
                    ),
                },
              ]),
        ]}
      />

      <View
        pointerEvents="box-none"
        style={{ position: "absolute", top: barOverlap, left: 0, right: 0, zIndex: 20 }}
        className="gap-2 px-4 pt-2"
        onLayout={(event) => {
          const next = event.nativeEvent.layout.height;
          setTopOverlayHeight((current) => (Math.abs(current - next) < 1 ? current : next));
        }}
      >
        <BotSafeModeBanner
          environmentId={environmentId}
          onOpenAdminPolicies={() =>
            navigation.dispatch(
              StackActions.push("SettingsOpenBotSection", {
                environmentId,
                section: "policies",
              }),
            )
          }
        />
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
      </View>

      <ChannelTimelineContext value={timelineContext}>
        <ChannelMessagesContext value={messagesById}>
          <LegendList<DisplayChannelRow>
            ref={listRef}
            style={{ flex: 1 }}
            renderScrollComponent={Platform.OS === "ios" ? renderChannelScrollView : undefined}
            data={displayRows}
            extraData={listExtraData}
            renderItem={renderRow}
            keyExtractor={channelRowKey}
            getItemType={channelRowType}
            itemsAreEqual={channelRowsEqual}
            estimatedItemSize={96}
            drawDistance={500}
            initialScrollAtEnd
            maintainScrollAtEnd={maintainAtEnd && !searchOpen}
            maintainVisibleContentPosition
            contentInsetAdjustmentBehavior="never"
            contentContainerStyle={listContentContainerStyle}
            scrollIndicatorInsets={listScrollIndicatorInsets}
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode={Platform.OS === "ios" ? "interactive" : "on-drag"}
            scrollEventThrottle={32}
            ListHeaderComponent={listHeader}
            ListEmptyComponent={listEmpty}
            onReady={() => {
              didInitialScrollRef.current = true;
            }}
            onScrollBeginDrag={() => {
              didInitialScrollRef.current = true;
              userScrolledAwayRef.current = true;
            }}
            onScroll={({ nativeEvent }) => handleScrollMetrics(nativeEvent)}
            onScrollEndDrag={({ nativeEvent }) => handleScrollMetrics(nativeEvent)}
            onMomentumScrollEnd={({ nativeEvent }) => handleScrollMetrics(nativeEvent)}
          />
        </ChannelMessagesContext>
      </ChannelTimelineContext>

      <KeyboardStickyView
        pointerEvents="box-none"
        style={{ position: "absolute", inset: 0 }}
        offset={{ closed: 0, opened: composerBottomInset }}
      >
        <ComposerPopoverHost hidden={channel.archived} popoverHeight={popoverHeight}>
          <View
            pointerEvents="box-none"
            style={{ position: "absolute", bottom: 0, left: 0, right: 0 }}
          >
            {showScrollToBottom ? (
              <Animated.View
                pointerEvents="box-none"
                style={scrollToBottomLiftStyle}
                className="items-end px-4 pb-2.5"
              >
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={gt`Scroll to bottom`}
                  onPress={() => scrollToBottom(true)}
                  className="size-10 items-center justify-center rounded-full border border-border-subtle bg-screen/95 shadow-sm active:opacity-80"
                >
                  <SymbolView name="arrow.down" size={18} tintColorClassName="accent-foreground" />
                </Pressable>
              </Animated.View>
            ) : null}

            <View
              pointerEvents="box-none"
              onLayout={(event) => {
                const height = event.nativeEvent.layout.height;
                liveBottomOverlayHeight.set(height);
                setBottomOverlayHeight((current) =>
                  Math.abs(current - height) < 1 ? current : height,
                );
              }}
            >
              {jumpNotice ? (
                <View className="px-4 pb-1.5">
                  <Toast
                    singleLine
                    tone="warning"
                    message={jumpNotice}
                    action={
                      olderCursor !== null
                        ? {
                            label: gt`Load older`,
                            onPress: () => {
                              setJumpNotice(null);
                              handleLoadOlderPress();
                            },
                          }
                        : undefined
                    }
                    onDismiss={() => setJumpNotice(null)}
                  />
                </View>
              ) : null}

              {(!channel.archived && memberIds.length === 0) ||
              awaiting.length > 0 ||
              working.length > 0 ||
              workingSteps.length > 0 ||
              notes.size > 0 ||
              stopped.length > 0 ? (
                <View className="mx-3 mb-1 gap-1.5 rounded-2xl border border-border-subtle bg-sheet/95 px-3 py-2">
                  {!channel.archived && memberIds.length == 0 ? (
                    <Text className="text-xs text-foreground-muted">
                      <T>Add bots in the channel settings to start working.</T>
                    </Text>
                  ) : null}
                  {awaiting.length > 0 ? (
                    <View className="gap-1 rounded-xl border border-border-subtle px-3 py-1.5">
                      <Pressable
                        accessibilityRole="button"
                        accessibilityState={{ expanded: awaiting.length === 1 || awaitingOpen }}
                        disabled={awaiting.length === 1}
                        onPress={() => setAwaitingOpen((open) => !open)}
                        className="flex-row items-center justify-between gap-2"
                      >
                        <Text className="font-t3-medium text-xs text-foreground">
                          <T>Waiting for replies</T> ·{" "}
                          {awaiting.filter((item) => item.finished).length}/{awaiting.length}
                        </Text>
                        {awaiting.length > 1 ? (
                          <SymbolView
                            name={awaitingOpen ? "chevron.up" : "chevron.down"}
                            size={12}
                            tintColorClassName="accent-foreground-muted"
                          />
                        ) : null}
                      </Pressable>
                      {awaiting.length === 1 || awaitingOpen
                        ? awaiting.map(({ task, parent, finished }) => (
                            <View key={task.id} className="flex-row items-center gap-2">
                              <Text className="font-t3-medium text-xs text-foreground">
                                {nameOf(task.ownerAgentId)}
                              </Text>
                              <Text
                                className="min-w-0 flex-1 text-xs text-foreground-muted"
                                numberOfLines={1}
                              >
                                {channelTaskInstructionPreview(
                                  task.instruction,
                                  task.ownerAgentId,
                                  nameOf(task.ownerAgentId),
                                ).slice(0, 160)}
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
                          ))
                        : null}
                    </View>
                  ) : null}
                  {working.length > 0 || workingSteps.length > 0 ? (
                    <View className="gap-1.5">
                      {workingSteps.length > 0 ? (
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={showSteps ? gt`Hide steps` : gt`Show steps`}
                          accessibilityState={{ expanded: showSteps }}
                          onPress={() => setStepsOpen((current) => !current)}
                          className="gap-0.5 active:opacity-70"
                        >
                          <View className="flex-row items-center gap-1.5">
                            <View className="size-1.5 rounded-full bg-success" />
                            <Text
                              className="min-w-0 flex-1 text-xs text-foreground-muted"
                              numberOfLines={1}
                            >
                              {working.length === 1 ? (
                                <T context="after a bot's name">
                                  <Var>{working.map(nameOf).join(", ")}</Var> is working
                                </T>
                              ) : working.length > 1 ? (
                                <T context="after several bots' names">
                                  <Var>
                                    {new Intl.ListFormat(locale).format(working.map(nameOf))}
                                  </Var>{" "}
                                  are working
                                </T>
                              ) : latestStep ? (
                                <>
                                  {multiWorker ? `${nameOf(latestStep.agentId)}: ` : ""}
                                  {latestStep.label}
                                </>
                              ) : null}
                            </Text>
                            <Text className="text-xs text-foreground-muted">
                              {workingSteps.length}
                            </Text>
                            <SymbolView
                              name={showSteps ? "chevron.up" : "chevron.down"}
                              size={12}
                              tintColorClassName="accent-foreground-muted"
                            />
                          </View>
                          {working.length > 0 && latestStep ? (
                            <Text className="pl-3 text-xs text-foreground-muted" numberOfLines={1}>
                              {multiWorker ? `${nameOf(latestStep.agentId)}: ` : ""}
                              {latestStep.label}
                            </Text>
                          ) : null}
                        </Pressable>
                      ) : (
                        <View className="flex-row items-center gap-2">
                          <View className="size-1.5 rounded-full bg-success" />
                          <Text
                            className="min-w-0 flex-1 text-xs text-foreground-muted"
                            numberOfLines={1}
                          >
                            {working.length === 1 ? (
                              <T context="after a bot's name">
                                <Var>{working.map(nameOf).join(", ")}</Var> is working
                              </T>
                            ) : working.length > 1 ? (
                              <T context="after several bots' names">
                                <Var>{new Intl.ListFormat(locale).format(working.map(nameOf))}</Var>{" "}
                                are working
                              </T>
                            ) : null}
                          </Text>
                        </View>
                      )}
                      {showSteps ? (
                        <View className="rounded-xl border border-border-subtle bg-sheet px-3 py-2">
                          <ScrollView
                            nestedScrollEnabled
                            style={{ maxHeight: 180 }}
                            contentContainerStyle={{ gap: 6 }}
                          >
                            {workingSteps.map((step) => {
                              const isLatestRunning = step.id === latestRunningStepId;
                              const failed = step.status === "failed";
                              return (
                                <View key={step.id} className="gap-0.5">
                                  <View className="flex-row items-center gap-1.5">
                                    <View className="size-3.5 items-center justify-center">
                                      {step.status === "running" ? (
                                        <View className="size-1.5 rounded-full bg-success" />
                                      ) : step.status === "completed" ? (
                                        <SymbolView
                                          name="checkmark"
                                          size={11}
                                          tintColorClassName="accent-foreground-muted"
                                        />
                                      ) : (
                                        <View className="size-1.5 rounded-full bg-danger" />
                                      )}
                                    </View>
                                    <SymbolView
                                      name={workStepIcon(step.kind)}
                                      size={12}
                                      tintColorClassName={
                                        failed
                                          ? "accent-danger"
                                          : isLatestRunning
                                            ? "accent-foreground"
                                            : "accent-foreground-muted"
                                      }
                                    />
                                    {multiWorker ? (
                                      <Text className="font-t3-medium text-xs text-foreground">
                                        {nameOf(step.agentId)}
                                      </Text>
                                    ) : null}
                                    <Text
                                      className={
                                        failed
                                          ? "min-w-0 flex-1 text-xs text-danger"
                                          : isLatestRunning
                                            ? "min-w-0 flex-1 font-t3-medium text-xs text-foreground"
                                            : "min-w-0 flex-1 text-xs text-foreground-muted"
                                      }
                                      numberOfLines={1}
                                    >
                                      {step.label}
                                    </Text>
                                  </View>
                                  {step.error ? (
                                    <Text className="pl-5 text-xs text-danger" numberOfLines={4}>
                                      {step.error}
                                    </Text>
                                  ) : null}
                                </View>
                              );
                            })}
                          </ScrollView>
                        </View>
                      ) : null}
                    </View>
                  ) : null}
                  {[...notes].map((note) => (
                    <Text key={note} className="text-xs text-foreground-muted">
                      {note}
                    </Text>
                  ))}
                  {stopped.length > 1 ? (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityState={{ expanded: stoppedOpen }}
                      onPress={() => setStoppedOpen((open) => !open)}
                      className="flex-row items-center justify-between gap-2 rounded-xl border border-border-subtle bg-sheet px-3 py-2 active:opacity-70"
                    >
                      <Text className="font-t3-medium text-xs text-foreground">
                        <T>
                          <Var>{stopped.length}</Var> stopped tasks need attention
                        </T>
                      </Text>
                      <SymbolView
                        name={stoppedOpen ? "chevron.up" : "chevron.down"}
                        size={12}
                        tintColorClassName="accent-foreground-muted"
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
                        const ownerName = nameOf(task.ownerAgentId);
                        const instructionText = channelTaskInlineInstruction(
                          task.instruction,
                          task.ownerAgentId,
                          ownerName,
                        );
                        return (
                          <View
                            key={task.id}
                            className="gap-1.5 rounded-xl border border-border-subtle bg-sheet px-3 py-2"
                          >
                            <Text className="text-xs text-foreground" numberOfLines={2}>
                              <Text className="font-t3-semibold text-xs text-foreground">
                                {ownerName}
                              </Text>
                              {instructionText ? ` ${instructionText}` : null}
                            </Text>
                            {task.error == OPENBOT_CHANNEL_ASSIGNMENT_LIMIT_ERROR ? (
                              <Text className="text-xs text-foreground-muted">
                                {owners.size > 1 ? (
                                  <T>
                                    <Var>
                                      {new Intl.ListFormat(locale).format([...owners].map(nameOf))}
                                    </Var>{" "}
                                    handed this task to each other too many times. It stopped so it
                                    does not loop.
                                  </T>
                                ) : (
                                  <T>
                                    Members handed this task to each other too many times. It
                                    stopped so it does not loop.
                                  </T>
                                )}
                              </Text>
                            ) : task.error ? (
                              <Text className="text-xs text-foreground-muted" numberOfLines={2}>
                                {task.error}
                              </Text>
                            ) : null}
                            <View className="flex-row flex-wrap items-center justify-end gap-1.5">
                              {task.ownerAgentId === null ||
                              memberIds.includes(task.ownerAgentId) ? (
                                <Button
                                  size="compact"
                                  tone="primary"
                                  label={gt`Continue`}
                                  onPress={() => void onTask(task.id, "resume")}
                                />
                              ) : null}
                              <ReassignMenu
                                members={members.filter(
                                  (member) => member.id !== task.ownerAgentId,
                                )}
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
                      })
                    : null}
                </View>
              ) : null}

              {workingSteps.length > 0 || queuedTasks.length > 0 ? (
                <View className="mx-3 mb-1.5 flex-row flex-wrap items-center gap-1.5">
                  {workingSteps.length > 0 ? (
                    <Button
                      size="compact"
                      tone="secondary"
                      label={gt`Thinking (${{ count: workingSteps.length }})`}
                      onPress={() => setThinkingModalOpen(true)}
                    />
                  ) : null}
                  {queuedTasks.length > 0 ? (
                    <Button
                      size="compact"
                      tone="secondary"
                      label={gt`Queue (${{ count: queuedTasks.length }})`}
                      onPress={() => setQueueModalOpen(true)}
                    />
                  ) : null}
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
              <ReadAloudBar
                environmentId={environmentId}
                threadId={`openbot-channel:${channel.id}`}
              />
              {channel.archived ? (
                <View
                  className="flex-row items-center gap-3 border-t border-border-subtle bg-sheet px-4 pt-3"
                  style={{ paddingBottom: composerBottomInset + COMPOSER_BOTTOM_GUTTER }}
                >
                  <Text className="min-w-0 flex-1 text-sm text-foreground-muted">
                    <T>This channel was deleted. You can read it, but not post in it.</T>
                  </Text>
                  {canAdmin ? (
                    <Button
                      size="compact"
                      tone="secondary"
                      label={gt`Restore channel`}
                      onPress={() => void restore()}
                    />
                  ) : null}
                </View>
              ) : (
                <OpenBotChannelComposer
                  afterSequence={page.throughSequence}
                  environmentId={environmentId}
                  channel={channel}
                  bots={bots}
                  replyTo={replyTo}
                  pendingCitation={pendingCitation}
                  bottomInset={composerBottomInset}
                  mentionPopoverStyle={mentionPopoverStyle}
                  canStop={working.length > 0 || activeRuns.length > 0}
                  stopping={stopping}
                  onStop={() => void stop(activeRuns)}
                  onCancelReply={() => setReplyTo(null)}
                  onJumpToMessage={stableOnJumpToMessage}
                  onPressPreview={setPreviewFile}
                  onSend={onSend}
                />
              )}
            </View>
          </View>
        </ComposerPopoverHost>
      </KeyboardStickyView>

      <FilePreviewModal source={previewFile} onRequestClose={() => setPreviewFile(null)} />
      <OpenBotTurnThinkingModal
        visible={thinkingModalOpen}
        onClose={() => setThinkingModalOpen(false)}
        steps={workingSteps}
        commentary={commentaryMessages}
        nameOf={nameOf}
      />
      <OpenBotMemoryChangesSheet
        visible={memoryChangesOpen}
        onClose={() => setMemoryChangesOpen(false)}
        environmentId={environmentId}
        target={{ kind: "channel", channelId: channel.id, channelName: channel.name }}
      />
      <OpenBotContextUsageSheet
        visible={contextUsageOpen}
        onClose={() => setContextUsageOpen(false)}
        environmentId={environmentId}
        agents={members.map((member) => ({ id: member.id, name: member.name }))}
        channelId={channel.id}
      />
      <OpenBotQueuedMessagesModal
        visible={queueModalOpen}
        onClose={() => setQueueModalOpen(false)}
        environmentId={environmentId}
        agents={members.map((member) => ({ id: member.id, name: member.name }))}
        tasks={queuedTasks}
        waits={page.waits ?? []}
        nameOf={nameOf}
        stopping={stopping}
        onStopTask={(taskId) => void stop([taskId])}
        onContinueTask={(taskId) => void onTask(taskId, "resume")}
        onJumpToMessage={stableOnJumpToMessage}
      />
      <OpenBotSideQuestionModal
        visible={sideQuestionModalOpen}
        onClose={() => setSideQuestionModalOpen(false)}
        environmentId={environmentId}
        agents={members.map((member) => ({ id: member.id, name: member.name }))}
        channelId={channel.id}
      />
      <OpenBotChannelPinsModal
        visible={pinsModalOpen}
        onClose={() => setPinsModalOpen(false)}
        pinnedMessages={pinnedMessages}
        onJumpToMessage={stableOnJumpToMessage}
        onUnpin={(messageId) => {
          void applyPinChange(messageId, false);
        }}
      />
    </View>
  );
}

function workStepIcon(kind: OpenBotChannelStepKind): AppSymbolName {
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
