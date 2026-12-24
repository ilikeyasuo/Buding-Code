import { trackOpenBotChannelRead } from "@t3tools/client-runtime/state/thread-status";
import { AuthAccessWriteScope } from "@t3tools/contracts/auth";
import { useEnvironmentScope } from "../../state/server.ts";
import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { AssistantCitation } from "@t3tools/contracts/assistantCitations";
import { ThreadId, type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  PROVIDER_SEND_TURN_MAX_INPUT_CHARS,
  type ChatAttachment,
} from "@t3tools/contracts/chatAttachment";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { OpenBotBot } from "@t3tools/contracts/openbot";
import {
  OPENBOT_CHANNEL_ASSIGNMENT_LIMIT_ERROR,
  isOwnOpenBotMessage,
  openBotChannelActiveRuns,
  openBotChannelWorkerIds,
  type OpenBotChannel,
  type OpenBotChannelDecisionRoute,
  type OpenBotChannelMessage,
  type OpenBotChannelPage,
  type OpenBotChannelStepKind,
  type OpenBotChannelTask,
  type OpenBotChannelTaskAction,
  type OpenBotChannelTaskWait,
  type OpenBotChannelWorkStep,
} from "@t3tools/contracts/openbotChannels";
import {
  assistantCitationLabel,
  collectAssistantCitations,
  serializeAssistantCitation,
  withAssistantCitationComment,
} from "@t3tools/shared/assistantCitations";
import { expandChatTagReferences, leadingAddress } from "@t3tools/shared/chat-tag-references";
import { resolveComposerChipRange } from "@t3tools/shared/composerInlineTokens";
import {
  flattenThemeColor,
  isDarkThemeColor,
  themeAccentWithContrast,
} from "@t3tools/shared/mobileTheme";
import {
  awaitingChannelReplies,
  channelRows,
  channelTaskInlineInstruction,
  channelTaskInstructionPreview,
  stoppedChannelTasks,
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
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg } from "gt-i18n";
import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Platform } from "nitro-ui-core";
import { LiquidGlassView } from "nitro-ui-glass";
import { useNavigation, useRoute, type StackNavigationProp } from "nitro-ui-navigation";
import {
  List,
  ListDataSource,
  ScrollView,
  ScrollViewContent,
  Text,
  View,
  type ListRenderers,
} from "nitro-ui-renderer";

import {
  rtlRowDirection,
  rtlTextAlign,
  useFormattingLocale,
  useLayoutDirection,
  useMessages,
} from "../../i18n/messages.ts";
import { useIsSplitExpanded } from "../../navigation/splitView.ts";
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
import { preferencesAtom } from "../../state/preferences.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { Button } from "../../ui/Button.tsx";
import { useIOSChromePosture, usesLargeIOSComposerControls } from "../../ui/chromePosture.ts";
import {
  ComposerEditor,
  type ComposerChip,
  type ComposerEditorHandle,
} from "../../ui/ComposerEditor.tsx";
import { useAppearanceTypography } from "../../ui/fonts.ts";
import { Icon } from "../../ui/Icon.tsx";
import { chipIcons } from "../../ui/icons/chipIcons.ts";
import { KeyboardInset } from "../../ui/KeyboardInset.tsx";
import { NavigationBar } from "../../ui/NavigationBar.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useBarLineBeside, useBottomInset } from "../../ui/bottomInsets.ts";
import { useSafeArea } from "../../ui/safeArea.ts";
import { type Theme, useTheme } from "../../ui/theme.ts";
import { alert, chooseOption, confirmAlert, showAlert } from "../../ui/uikit.ts";
import {
  assistantCitationDraftWithinLimit,
  openAssistantCitationSheet,
} from "../thread/AssistantCitationSheet.tsx";
import { AttachButton, AttachmentStrip } from "../thread/AttachmentStrip.tsx";
import { nextComposerTextSize } from "../thread/composerTextSize.logic.ts";
import { useDictation } from "../thread/dictation.ts";
import { useThreadContentInsets } from "../thread/embedWidth.ts";
import { readAloudController } from "../voice/ReadAloud.tsx";
import { useVoiceConversation, VoiceConversationBar } from "../voice/VoiceConversation.tsx";
import { resolveVoiceComposerPresentation } from "../voice/voiceInputPresentation.ts";
import { BotSafeModeBanner } from "./BotSafeModeBanner.tsx";
import { ChannelSearchBar } from "./ChannelSearchBar.tsx";
import { ChannelAvatar, MemberAvatar } from "./OpenBotAvatars.tsx";
import { OpenBotChannelRequests } from "./OpenBotChannelRequests.tsx";
import {
  resolveChannelPinnedIdSet,
  resolveChannelPinnedMessages,
  resolveViewerReactions,
} from "./openbotChannelMarks.ts";
import {
  loadChannelPinIds,
  openChannelPinsSheet,
  openChannelQueueSheet,
  openChannelThinkingSheet,
  openContextUsageSheet,
  openMemoryChangesSheet,
  openSideQuestionSheet,
  saveChannelPinIds,
} from "./OpenBotChannelOverlays.tsx";
import { syncOpenBotLiveActivity } from "../notifications/openbotLiveActivity.ts";
import { pendingOpenBotVoiceLaunchAtom } from "../intents/intentsRuntime.ts";
import {
  ChannelTimelineRow,
  foldConsecutiveRoutineRuns,
  type ChannelTimelineActions,
  type DisplayChannelRow,
} from "./OpenBotChannelTimeline.tsx";
import { reportOpenBotFailure } from "./openbotHelpers.ts";
import { enqueueOpenBotChannelMessage } from "./openbotChannelOutbox.ts";
import { OpenBotChannelOutboxStrip } from "./OpenBotChannelOutboxStrip.tsx";

type Navigation = StackNavigationProp<SettingsRoutes>;

const MAX_JUMP_OLDER_PAGES = 20;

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
    readonly row: DisplayChannelRow;
    readonly messages: ReadonlyArray<OpenBotChannelMessage>;
    readonly bots: ReadonlyArray<OpenBotBot>;
    readonly waits: ReadonlyArray<ReactNode> | undefined;
    readonly decisionRoutes: Readonly<Record<string, OpenBotChannelDecisionRoute>> | undefined;
    readonly unreadFromId: string | null;
    readonly searchMatch: "active" | "match" | undefined;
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
      searchMatch={item.data.searchMatch}
      archived={item.data.archived}
      actions={item.data.actions}
    />
  ),
};

const sameOlderRow = (
  left: { readonly data: ChannelListRows["older"] },
  right: { readonly data: ChannelListRows["older"] },
) => left.data.label === right.data.label && left.data.loading === right.data.loading;

const sameEmptyRow = (
  left: { readonly data: ChannelListRows["empty"] },
  right: { readonly data: ChannelListRows["empty"] },
) =>
  left.data.channel === right.data.channel &&
  left.data.bots === right.data.bots &&
  left.data.foregroundColor === right.data.foregroundColor &&
  left.data.secondaryColor === right.data.secondaryColor;

const sameChannelRow = (
  left: { readonly data: ChannelListRows["row"] },
  right: { readonly data: ChannelListRows["row"] },
) =>
  left.data.row === right.data.row &&
  left.data.messages === right.data.messages &&
  left.data.bots === right.data.bots &&
  left.data.waits === right.data.waits &&
  left.data.decisionRoutes === right.data.decisionRoutes &&
  left.data.unreadFromId === right.data.unreadFromId &&
  left.data.searchMatch === right.data.searchMatch &&
  left.data.archived === right.data.archived &&
  left.data.actions === right.data.actions;

export function OpenBotChannelScreen() {
  const m = useMessages();
  const theme = useTheme();
  const topInset = useSafeArea("top").top;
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
      <Text
        fontSize={15}
        color={theme.secondary}
        layout={{ paddingTop: topInset + 16, paddingLeft: 16, paddingRight: 16, paddingBottom: 16 }}
      >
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
  const bottomInset = useBottomInset();
  const contentSides = useThreadContentInsets();
  const splitExpanded = useIsSplitExpanded();
  const barLine = useBarLineBeside();
  const chromePosture = useIOSChromePosture();
  const usesLargeControls =
    Platform.OS === "ios" && usesLargeIOSComposerControls(chromePosture, splitExpanded);
  const duoPortraitOffset = chromePosture === "duo-unfolded-portrait" ? -3 : 0;
  const composerBottom =
    Platform.OS === "ios"
      ? Math.max(
          0,
          (usesLargeControls
            ? Math.max(bottomInset, 12) + 2
            : Math.max(bottomInset, 12) +
              (chromePosture === "phone" || chromePosture === "duo-folded" ? 6 : 0)) +
            duoPortraitOffset,
        )
      : barLine !== undefined
        ? barLine + 2
        : bottomInset + 8;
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
  const [stopping, setStopping] = useState(false);
  const [stepsOpen, setStepsOpen] = useState(false);
  const [pinIds, setPinIds] = useState<string[]>(() =>
    loadChannelPinIds(environmentId, channel.id),
  );
  const [awaitingOpen, setAwaitingOpen] = useState(false);
  const [stoppedOpen, setStoppedOpen] = useState(false);
  const [jumpTarget, setJumpTarget] = useState<{
    readonly key: string;
    readonly nonce: number;
  } | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchIndex, setSearchIndex] = useState(0);
  const [searchFocusRequestId, setSearchFocusRequestId] = useState(0);
  const [expandedRoutineGroups, setExpandedRoutineGroups] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [jumpNotice, setJumpNotice] = useState<string | null>(null);
  const jumpNoticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mountedRef = useRef(true);
  const jumpRequestRef = useRef(0);
  const pendingJumpMessageIdRef = useRef<string | null>(null);
  const autoMentionRef = useRef<((agentId: string, name: string) => void) | null>(null);
  const citeRef = useRef<((citation: AssistantCitation) => void) | null>(null);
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
  const allMessages = useMemo(
    () =>
      history
        ? [
            ...history.messages.filter((entry) => entry.sequence < page.messages[0]!.sequence),
            ...page.messages,
          ]
        : page.messages,
    [history, page.messages],
  );
  const rawRows = useMemo(
    () => channelRows(allMessages, history ? [...history.tasks, ...page.tasks] : page.tasks),
    [allMessages, history, page.tasks],
  );
  const olderCursor = history ? history.olderCursor : page.olderCursor;
  const olderCount = history ? history.olderCount : page.olderCount;
  const unreadFromId = useMemo(
    () =>
      unreadAtOpen > 0
        ? (rawRows
            .filter((row) => row.kind == "message" && !isOwnOpenBotMessage(row.entry))
            .at(-unreadAtOpen)?.key ??
          rawRows.find((row) => row.kind != "day")?.key ??
          null)
        : null,
    [rawRows, unreadAtOpen],
  );
  const foldedRows = useMemo(
    () => foldConsecutiveRoutineRuns(rawRows, unreadFromId),
    [rawRows, unreadFromId],
  );
  const rows = useMemo<ReadonlyArray<DisplayChannelRow>>(() => {
    if (expandedRoutineGroups.size === 0) return foldedRows;
    const next: DisplayChannelRow[] = [];
    for (const row of foldedRows) {
      if (row.kind === "routine-group" && expandedRoutineGroups.has(row.key)) {
        next.push(...row.items);
      } else {
        next.push(row);
      }
    }
    return next;
  }, [foldedRows, expandedRoutineGroups]);
  const searchTerms = useMemo(
    () => (searchOpen ? searchQuery.trim().toLocaleLowerCase().split(/\s+/u).filter(Boolean) : []),
    [searchOpen, searchQuery],
  );
  const searchMatchKeys = useMemo(
    () =>
      searchTerms.length === 0
        ? []
        : rawRows.flatMap((row) => {
            if (row.kind === "day" || row.kind === "routing" || row.kind === "reset") return [];
            const haystack =
              `${row.entry.author.name} ${expandChatTagReferences(row.entry.message.text)}`.toLocaleLowerCase();
            return searchTerms.every((term) => haystack.includes(term)) ? [row.key] : [];
          }),
    [rawRows, searchTerms],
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
  const latestRowsRef = useRef(rows);
  const latestAllMessagesRef = useRef(allMessages);
  const latestOlderCursorRef = useRef(olderCursor);
  const latestHistoryTasksRef = useRef(history?.tasks ?? []);
  const latestPageTasksRef = useRef(page.tasks);
  const latestLoadingOlderRef = useRef(loadingOlder);
  useLayoutEffect(() => {
    latestRowsRef.current = rows;
    latestAllMessagesRef.current = allMessages;
    latestOlderCursorRef.current = olderCursor;
    latestHistoryTasksRef.current = history?.tasks ?? [];
    latestPageTasksRef.current = page.tasks;
    latestLoadingOlderRef.current = loadingOlder;
  });
  useEffect(() => {
    if (!activeSearchMatchId) return;
    const direct = latestRowsRef.current.find((row) => row.key === activeSearchMatchId);
    if (direct) {
      pendingJumpMessageIdRef.current = null;
      setJumpTarget((prev) => ({ key: activeSearchMatchId, nonce: (prev?.nonce ?? 0) + 1 }));
      return;
    }
    const group = latestRowsRef.current.find(
      (row) =>
        row.kind === "routine-group" && row.items.some((item) => item.key === activeSearchMatchId),
    );
    if (group) {
      pendingJumpMessageIdRef.current = activeSearchMatchId;
      setExpandedRoutineGroups((prev) => {
        if (prev.has(group.key)) return prev;
        const next = new Set(prev);
        next.add(group.key);
        return next;
      });
    }
  }, [activeSearchMatchId]);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (jumpNoticeTimerRef.current) clearTimeout(jumpNoticeTimerRef.current);
    };
  }, []);
  const showJumpNotice = useEffectEvent((message: string) => {
    setJumpNotice(message);
    if (jumpNoticeTimerRef.current) clearTimeout(jumpNoticeTimerRef.current);
    jumpNoticeTimerRef.current = setTimeout(() => {
      setJumpNotice(null);
      jumpNoticeTimerRef.current = null;
    }, 3200);
  });
  const memberIds = useMemo(
    () => channel.members.map((member) => member.agentId),
    [channel.members],
  );
  const members = useMemo(
    () => memberIds.flatMap((id) => bots.filter((bot) => bot.id === id)),
    [memberIds, bots],
  );
  const nameOf = (id: string | null) =>
    id === null ? m(msg("A member")) : (bots.find((bot) => bot.id === id)?.name ?? id);
  const listOf = (names: ReadonlyArray<string>) => new Intl.ListFormat(locale).format(names);

  const fetchOlderPage = async (beforeSequence: number) => {
    setLoadingOlder(true);
    const result = await runAtomCommand(
      appAtomRegistry,
      serverEnvironment.readOpenBotChannelOlder,
      { environmentId, input: { channelId: channel.id, beforeSequence } },
    ).finally(() => {
      if (mountedRef.current) setLoadingOlder(false);
    });
    if (result._tag !== "Success") {
      reportOpenBotFailure(m(msg("Could not load older messages.")), result, m);
      return null;
    }
    return result.value;
  };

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
    enqueueOpenBotChannelMessage({
      environmentId,
      channelId: channel.id,
      channelName: channel.name,
      text,
      recipientAgentId: leadingAddress(text).mentions[0]?.id ?? null,
      replyToMessageId: replyTo?.id ?? null,
      attachments,
    });
    setReplyTo(null);
    setJumpTarget(null);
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
  const canMarkMessage = useAtomValue(
    serverEnvironment.openbotChannelMessageMark.permissionAtom(environmentId),
  );
  const [pinOverrides, setPinOverrides] = useState<Readonly<Record<string, boolean>>>({});
  const [reactionOverrides, setReactionOverrides] = useState<
    Readonly<Record<string, string | null>>
  >({});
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
  const applyPinChange = async (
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
    const result = await runAtomCommand(
      appAtomRegistry,
      serverEnvironment.openbotChannelMessageMark,
      {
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
      },
      { reportFailure: false },
    );
    if (result._tag === "Success") {
      setPinOverrides((prev) => {
        if (!(messageId in prev)) return prev;
        const next = { ...prev };
        delete next[messageId];
        return next;
      });
    }
  };
  const togglePin = (entry: OpenBotChannelMessage) => {
    const nextPinned = !pinnedIdSet.has(entry.id);
    void applyPinChange(entry.id, nextPinned, {
      authorName: entry.author.name,
      text: entry.message.text,
    });
  };
  const unpinMessage = (messageId: string) => {
    void applyPinChange(messageId, false);
  };
  const toggleReaction = async (entry: OpenBotChannelMessage, emoji: string) => {
    if (!canMarkMessage) return;
    const current = viewerReactions[entry.id] ?? null;
    const nextEmoji = current === emoji ? null : emoji;
    setReactionOverrides((prev) => ({ ...prev, [entry.id]: nextEmoji }));
    const result = await runAtomCommand(
      appAtomRegistry,
      serverEnvironment.openbotChannelMessageMark,
      {
        environmentId,
        input: {
          channelId: channel.id,
          messageId: entry.id,
          change: { _tag: "reaction", emoji: nextEmoji },
        },
      },
      { reportFailure: false },
    );
    if (result._tag === "Success" || result._tag === "Failure") {
      setReactionOverrides((prev) => {
        if (!(entry.id in prev)) return prev;
        const next = { ...prev };
        delete next[entry.id];
        return next;
      });
    }
  };

  const liveActivityWorkingCount = working.length;
  const liveActivityStepLabel = workingSteps.at(-1)?.label ?? "";
  useEffect(() => {
    if (channel.archived) return;
    if (liveActivityWorkingCount > 0 || activeRuns.length > 0) {
      void syncOpenBotLiveActivity({
        environmentId,
        kind: "channel",
        targetId: channel.id,
        targetName: channel.name,
        statusText: liveActivityStepLabel || m(msg`Working in #${{ channel: channel.name }}`),
        phase: "running",
      });
    } else {
      void syncOpenBotLiveActivity({
        environmentId,
        kind: "channel",
        targetId: channel.id,
        targetName: channel.name,
        statusText: m(msg("Done")),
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
    m,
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
  const reassignRef = useRef(reassign);
  useLayoutEffect(() => {
    reassignRef.current = reassign;
  });
  const waitText = useWaitText(channel.id, bots);
  const { waits, notes } = useMemo(() => {
    const waitMap = new Map<string, ReactNode[]>();
    const noteSet = new Set<string>();
    for (const wait of channel.archived ? [] : (page.waits ?? [])) {
      const text = waitText(wait);
      if (!text) continue;
      const id = page.tasks.find((task) => task.id == wait.taskId)?.requestMessageId;
      if (!id || !rows.some((row) => row.key == id)) {
        noteSet.add(text);
        continue;
      }
      const others = members.filter((member) => member.id != wait.agentId);
      const items = waitMap.get(id) ?? [];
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
              onPress={() => void reassignRef.current(wait.taskId, others, true)}
            />
          ) : null}
        </View>,
      );
      waitMap.set(id, items);
    }
    return { waits: waitMap, notes: noteSet };
  }, [channel.archived, page.waits, page.tasks, rows, members, waitText, theme.secondary, m]);

  const jumpToMessage = async (messageId: string) => {
    const existingRow = latestRowsRef.current.find(
      (row) =>
        row.key === messageId ||
        (row.kind === "routine-group" && row.items.some((item) => item.key === messageId)),
    );
    if (existingRow) {
      if (existingRow.kind === "routine-group") {
        pendingJumpMessageIdRef.current = messageId;
        setExpandedRoutineGroups((prev) => {
          if (prev.has(existingRow.key)) return prev;
          const next = new Set(prev);
          next.add(existingRow.key);
          return next;
        });
        return;
      }
      pendingJumpMessageIdRef.current = null;
      setJumpTarget((prev) => ({ key: messageId, nonce: (prev?.nonce ?? 0) + 1 }));
      return;
    }
    if (latestOlderCursorRef.current === null) {
      showJumpNotice(m(msg("Quoted message is no longer in this channel.")));
      return;
    }
    if (latestLoadingOlderRef.current) {
      showJumpNotice(m(msg("Quoted message isn't loaded yet.")));
      return;
    }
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
      pendingJumpMessageIdRef.current = messageId;
      return;
    }
    showJumpNotice(
      failed || cursor !== null
        ? m(msg("Quoted message isn't loaded yet."))
        : m(msg("Quoted message is no longer in this channel.")),
    );
  };

  const triggerJumpToMessage = (messageId: string) => {
    void jumpToMessage(messageId);
  };

  const handleReply = (entry: OpenBotChannelMessage) => {
    setReplyTo(entry);
    if (entry.author.kind === "agent" && memberIds.includes(entry.author.id)) {
      autoMentionRef.current?.(entry.author.id, nameOf(entry.author.id));
    }
  };

  const handleCite = (_entry: OpenBotChannelMessage, citation: AssistantCitation) => {
    citeRef.current?.(citation);
  };

  const timelineHandlersRef = useRef({
    onReply: handleReply,
    onCite: handleCite,
    onDelete: (entry: OpenBotChannelMessage) => void onDelete(entry),
    onTogglePin: togglePin,
    onToggleReaction: (entry: OpenBotChannelMessage, emoji: string) =>
      void toggleReaction(entry, emoji),
    onJumpToMessage: triggerJumpToMessage,
    onSendCardReply: (replyText: string) => onSend(replyText, []),
    loadOlder: () => void loadOlder(),
  });
  useLayoutEffect(() => {
    timelineHandlersRef.current = {
      onReply: handleReply,
      onCite: handleCite,
      onDelete: (entry: OpenBotChannelMessage) => void onDelete(entry),
      onTogglePin: togglePin,
      onToggleReaction: (entry: OpenBotChannelMessage, emoji: string) =>
        void toggleReaction(entry, emoji),
      onJumpToMessage: triggerJumpToMessage,
      onSendCardReply: (replyText: string) => onSend(replyText, []),
      loadOlder: () => void loadOlder(),
    };
  });
  const timelineActions = useMemo<ChannelTimelineActions>(
    () => ({
      onReply: (entry) => timelineHandlersRef.current.onReply(entry),
      onCite: (entry, citation) => timelineHandlersRef.current.onCite(entry, citation),
      onDelete: (entry) => timelineHandlersRef.current.onDelete(entry),
      onTogglePin: canMarkMessage
        ? (entry) => timelineHandlersRef.current.onTogglePin(entry)
        : undefined,
      pinnedIds: pinnedIdSet,
      onToggleReaction: canMarkMessage
        ? (entry, emoji) => timelineHandlersRef.current.onToggleReaction(entry, emoji)
        : undefined,
      reactionsByMessage: page.reactionsByMessage,
      serverViewerReactions: page.reactions,
      viewerReactions,
      onJumpToMessage: (messageId) => timelineHandlersRef.current.onJumpToMessage(messageId),
      onSendCardReply: (replyText) => timelineHandlersRef.current.onSendCardReply(replyText),
    }),
    [canMarkMessage, pinnedIdSet, page.reactionsByMessage, page.reactions, viewerReactions],
  );

  const [listDataSource] = useState(
    () =>
      new ListDataSource<ChannelListRows>({
        isContentEqualByType: {
          older: sameOlderRow,
          empty: sameEmptyRow,
          row: sameChannelRow,
        },
      }),
  );
  useEffect(() => {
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
          onPress: () => timelineHandlersRef.current.loadOlder(),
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
        const isRoutineGroup = row.kind === "routine-group";
        const groupHasActive =
          isRoutineGroup && row.items.some((item) => activeSearchMatchId === item.key);
        const groupHasMatch =
          isRoutineGroup && row.items.some((item) => searchMatchIds?.has(item.key) === true);
        const isActive = activeSearchMatchId === row.key || groupHasActive;
        const isMatch = isActive || searchMatchIds?.has(row.key) === true || groupHasMatch;
        const searchMatch: "active" | "match" | undefined = isActive
          ? "active"
          : isMatch
            ? "match"
            : undefined;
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
            searchMatch,
            archived: channel.archived,
            actions: timelineActions,
          },
        });
      }
    }
    listDataSource.replaceData(items);
    const pendingTargetId = pendingJumpMessageIdRef.current;
    if (pendingTargetId) {
      const directMatch = rows.find((row) => row.key === pendingTargetId);
      if (directMatch) {
        pendingJumpMessageIdRef.current = null;
        setJumpTarget((prev) => ({ key: pendingTargetId, nonce: (prev?.nonce ?? 0) + 1 }));
      } else {
        const groupMatch = rows.find(
          (row) =>
            row.kind === "routine-group" && row.items.some((item) => item.key === pendingTargetId),
        );
        if (groupMatch) {
          setExpandedRoutineGroups((prev) => {
            if (prev.has(groupMatch.key)) return prev;
            const next = new Set(prev);
            next.add(groupMatch.key);
            return next;
          });
        } else if (allMessages.some((entry) => entry.id === pendingTargetId)) {
          pendingJumpMessageIdRef.current = null;
          showJumpNotice(m(msg("Quoted message is no longer in this channel.")));
        }
      }
    }
  }, [
    activeSearchMatchId,
    allMessages,
    bots,
    channel,
    environmentId,
    listDataSource,
    loadingOlder,
    m,
    olderCount,
    olderCursor,
    page.decisionRoutes,
    rows,
    searchMatchIds,
    theme.foreground,
    theme.secondary,
    threadRef,
    timelineActions,
    unreadFromId,
    waits,
  ]);

  const listAnchor = jumpTarget
    ? {
        type: "row" as const,
        key: jumpTarget.key,
        alignment: jumpTarget.nonce % 2 === 0 ? 0.5 : 0.499,
      }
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

  const hasStatusCards =
    (!channel.archived && memberIds.length === 0) ||
    awaiting.length > 0 ||
    working.length > 0 ||
    workingSteps.length > 0 ||
    notes.size > 0 ||
    stopped.length > 0;
  const channelAccessory = channel.archived ? null : (
    <>
      {hasStatusCards ? (
        <View layout={{ gap: 6 }}>
          {!channel.archived && memberIds.length == 0 ? (
            <Text
              fontSize={12}
              color={theme.secondary}
              layout={{ paddingLeft: 4, paddingRight: 4 }}
            >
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
                <Pressable
                  onPress={() => setStepsOpen((current) => !current)}
                  layout={{ gap: 2, paddingLeft: 4, paddingRight: 4 }}
                >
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
                <View
                  layout={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 8,
                    paddingLeft: 4,
                    paddingRight: 4,
                  }}
                >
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
            <Text
              key={note}
              fontSize={12}
              color={theme.secondary}
              numberOfLines={0}
              layout={{ paddingLeft: 4, paddingRight: 4 }}
            >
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
      {workingSteps.length > 0 || queuedTasks.length > 0 ? (
        <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
          {workingSteps.length > 0 ? (
            <Button
              compact
              tone="secondary"
              label={m(msg`Thinking (${{ count: workingSteps.length }})`)}
              onPress={() =>
                openChannelThinkingSheet({
                  steps: workingSteps,
                  commentary: commentaryMessages,
                  nameOf,
                })
              }
            />
          ) : null}
          {queuedTasks.length > 0 ? (
            <Button
              compact
              tone="secondary"
              label={m(msg`Queue (${{ count: queuedTasks.length }})`)}
              onPress={() =>
                openChannelQueueSheet({
                  environmentId,
                  agents: members.map((member) => ({ id: member.id, name: member.name })),
                  tasks: queuedTasks,
                  waits: page.waits ?? [],
                  nameOf,
                  stopping,
                  onStopTask: (taskId) => void stop([taskId]),
                  onContinueTask: (taskId) => void onTask(taskId, "resume"),
                  onJumpToMessage: triggerJumpToMessage,
                })
              }
            />
          ) : null}
        </View>
      ) : null}
      <OpenBotChannelRequests
        environmentId={environmentId}
        channelId={channel.id}
        tasks={page.tasks}
        threads={summary?.threads ?? []}
        members={members}
      />
    </>
  );

  return (
    <KeyboardInset anchorsToEnd layout={{ flex: 1 }} style={{ background: theme.screen }}>
      <NavigationBar
        minimization="automatic"
        title={{ text: channel.name, subtitle }}
        actions={{
          items: [
            {
              id: "search",
              title: m(msg("Search messages")),
              systemImage: "magnifyingglass",
            },
            ...(channel.archived
              ? []
              : [
                  ...(members.length > 0
                    ? [
                        {
                          id: "turn-thinking",
                          title: m(msg("Turn thinking")),
                          systemImage: "brain",
                        },
                        {
                          id: "memory-changes",
                          title: m(msg("Memory changes")),
                          systemImage: "bookmark",
                        },
                        {
                          id: "context-usage",
                          title: m(msg("Context usage")),
                          systemImage: "gauge",
                        },
                        {
                          id: "side-question",
                          title: m(msg("Side question")),
                          systemImage: "questionmark.bubble",
                        },
                        {
                          id: "queue",
                          title: m(msg("Queued messages")),
                          systemImage: "list.bullet",
                        },
                      ]
                    : []),
                  ...(pinnedMessages.length > 0
                    ? [
                        {
                          id: "pins",
                          title: m(msg`Pinned (${{ count: pinnedMessages.length }})`),
                          systemImage: "pin",
                        },
                      ]
                    : []),
                  { id: "settings", title: m(msg("Channel settings")), systemImage: "gearshape" },
                ]),
          ],
          onSelect: (id) => {
            if (id === "search") {
              openSearch();
              return;
            }
            if (id === "turn-thinking") {
              openChannelThinkingSheet({
                steps: workingSteps,
                commentary: commentaryMessages,
                nameOf,
              });
              return;
            }
            if (id === "memory-changes") {
              openMemoryChangesSheet({
                environmentId,
                agents: members.map((member) => ({ id: member.id, name: member.name })),
              });
              return;
            }
            if (id === "context-usage") {
              openContextUsageSheet({
                environmentId,
                agents: members.map((member) => ({ id: member.id, name: member.name })),
                channelId: channel.id,
              });
              return;
            }
            if (id === "side-question") {
              openSideQuestionSheet({
                environmentId,
                agents: members.map((member) => ({ id: member.id, name: member.name })),
                channelId: channel.id,
              });
              return;
            }
            if (id === "queue") {
              openChannelQueueSheet({
                environmentId,
                agents: members.map((member) => ({ id: member.id, name: member.name })),
                tasks: queuedTasks,
                waits: page.waits ?? [],
                nameOf,
                stopping,
                onStopTask: (taskId) => void stop([taskId]),
                onContinueTask: (taskId) => void onTask(taskId, "resume"),
                onJumpToMessage: triggerJumpToMessage,
              });
              return;
            }
            if (id === "pins") {
              openChannelPinsSheet({
                pinnedMessages,
                onJumpToMessage: triggerJumpToMessage,
                onUnpin: unpinMessage,
              });
              return;
            }
            if (id === "settings") {
              navigation.push("OpenBotChannelSettings", {
                environmentId,
                channelId: channel.id,
              });
            }
          },
        }}
      />

      <ChannelTopChrome
        environmentId={environmentId}
        left={contentSides.left + 16}
        right={contentSides.right + 16}
        searchOpen={searchOpen}
        searchQuery={searchQuery}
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
        onCloseSearch={closeSearch}
        onOpenAdminPolicies={() =>
          navigation.push("OpenBotSection", {
            environmentId,
            section: "policies",
          })
        }
      />

      {jumpNotice ? (
        <View
          layout={{
            paddingLeft: contentSides.left + 16,
            paddingRight: contentSides.right + 16,
            paddingTop: 6,
            paddingBottom: 6,
            alignItems: "center",
          }}
        >
          <View
            layout={{ paddingLeft: 12, paddingRight: 12, paddingTop: 6, paddingBottom: 6 }}
            style={{ background: theme.groupedCard, cornerRadius: 999 }}
          >
            <Text fontSize={12} color={theme.secondary} numberOfLines={2}>
              {jumpNotice}
            </Text>
          </View>
        </View>
      ) : null}

      <List
        dataSource={listDataSource}
        renderers={channelListRenderers}
        estimatedItemSize={88}
        {...(listAnchor ? { anchorItem: listAnchor } : {})}
        contentPadding={{
          left: contentSides.left + 16,
          right: contentSides.right + 16,
          top: 12,
          bottom: 16,
        }}
        layout={{ flex: 1 }}
      />

      {channel.archived ? (
        <ArchivedBar
          left={contentSides.left + 12}
          right={contentSides.right + 12}
          bottom={composerBottom}
          onRestore={canAdmin ? () => void restore() : undefined}
        />
      ) : (
        <ChannelComposer
          afterSequence={page.throughSequence}
          environmentId={environmentId}
          channel={channel}
          bots={bots}
          replyTo={replyTo}
          canStop={working.length > 0 || activeRuns.length > 0}
          stopping={stopping}
          onStop={() => void stop(activeRuns)}
          onCancelReply={() => setReplyTo(null)}
          onJumpToMessage={triggerJumpToMessage}
          autoMentionRef={autoMentionRef}
          citeRef={citeRef}
          left={contentSides.left + 12}
          right={contentSides.right + 12}
          bottom={composerBottom}
          usesLargeControls={usesLargeControls}
          accessory={channelAccessory}
          onSend={onSend}
        />
      )}
    </KeyboardInset>
  );
}

/**
 * Renders Safe Mode banner and in-channel search bar right below the native NavigationBar,
 * subscribing to top safe-area insets only while at least one of them is visible so normal
 * timeline scrolling never re-renders on navigation-bar minimization frames.
 */
function ChannelTopChrome(props: {
  readonly environmentId: EnvironmentId;
  readonly left: number;
  readonly right: number;
  readonly searchOpen: boolean;
  readonly searchQuery: string;
  readonly currentIndex: number;
  readonly totalMatches: number;
  readonly focusRequestId: number;
  readonly onQueryChange: (query: string) => void;
  readonly onPrevious: () => void;
  readonly onNext: () => void;
  readonly onCloseSearch: () => void;
  readonly onOpenAdminPolicies: () => void;
}) {
  const accessResult = useAtomValue(
    serverEnvironment.openbotAccess({ environmentId: props.environmentId, input: {} }),
  );
  const safeModeActive = AsyncResult.isSuccess(accessResult) && accessResult.value.safeMode.active;
  if (!safeModeActive && !props.searchOpen) return null;
  return <ChannelTopChromeContent {...props} />;
}

function ChannelTopChromeContent(props: {
  readonly environmentId: EnvironmentId;
  readonly left: number;
  readonly right: number;
  readonly searchOpen: boolean;
  readonly searchQuery: string;
  readonly currentIndex: number;
  readonly totalMatches: number;
  readonly focusRequestId: number;
  readonly onQueryChange: (query: string) => void;
  readonly onPrevious: () => void;
  readonly onNext: () => void;
  readonly onCloseSearch: () => void;
  readonly onOpenAdminPolicies: () => void;
}) {
  const topInset = useSafeArea("top").top;
  return (
    <View
      layout={{
        gap: 8,
        paddingTop: topInset + 8,
        paddingLeft: props.left,
        paddingRight: props.right,
        paddingBottom: 6,
      }}
    >
      <BotSafeModeBanner
        environmentId={props.environmentId}
        onOpenAdminPolicies={props.onOpenAdminPolicies}
      />
      <ChannelSearchBar
        open={props.searchOpen}
        query={props.searchQuery}
        currentIndex={props.currentIndex}
        totalMatches={props.totalMatches}
        focusRequestId={props.focusRequestId}
        onQueryChange={props.onQueryChange}
        onPrevious={props.onPrevious}
        onNext={props.onNext}
        onClose={props.onCloseSearch}
      />
    </View>
  );
}

/** apps/mobile's composer surface: untinted glass on iOS; elevated card surface + border on Android. */
function ChannelComposerSurface(props: { readonly radius: number; readonly children: ReactNode }) {
  const theme = useTheme();
  return (
    <View
      style={{
        cornerRadius: props.radius,
        ...(Platform.OS === "android"
          ? {
              background: theme.composerSurface,
              borderWidth: 1,
              borderColor: theme.composerBorder,
            }
          : {
              boxShadow: [{ offsetX: 0, offsetY: 6, blurRadius: 28, color: theme.composerShadow }],
            }),
      }}
    >
      <View style={{ cornerRadius: props.radius }} layout={{ overflow: "hidden" }}>
        {Platform.OS === "android" ? null : (
          <LiquidGlassView
            interactive={false}
            isUserInteractionEnabled={false}
            style={{ cornerRadius: props.radius }}
            layout={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }}
          />
        )}
        {props.children}
      </View>
    </View>
  );
}

function ArchivedBar(props: {
  readonly left: number;
  readonly right: number;
  readonly bottom: number;
  readonly onRestore: (() => void) | undefined;
}) {
  const m = useMessages();
  const theme = useTheme();
  const direction = useLayoutDirection();
  return (
    <View
      layout={{
        position: "absolute",
        left: props.left,
        right: props.right,
        bottom: props.bottom,
      }}
    >
      <ChannelComposerSurface radius={20}>
        <View
          layout={{
            flexDirection: rtlRowDirection(direction),
            alignItems: "center",
            gap: 12,
            paddingLeft: 16,
            paddingRight: 16,
            paddingTop: 12,
            paddingBottom: 12,
          }}
        >
          <Text
            fontSize={14}
            color={theme.secondary}
            textAlign={rtlTextAlign(direction)}
            numberOfLines={0}
            layout={{ flex: 1 }}
          >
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
      </ChannelComposerSurface>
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

const COMPOSER_BUTTON = 44;
const COMPOSER_MAX_INPUT_HEIGHT = 140;
const COMPOSER_FONT_SIZE = 16;
const COMPOSER_LINE_HEIGHT = 23;
const COMPOSER_TEXT_INSET = (COMPOSER_BUTTON - COMPOSER_LINE_HEIGHT) / 2;
const COMPOSER_MIN_MEASURABLE_WIDTH = 3 * COMPOSER_FONT_SIZE;
const COMPOSER_EXPANDED_TEXT_INSET = 14;
const EDITOR_FILL_LAYOUT = { flex: 1 } as const;

const readableChannelChipAccents = new WeakMap<Theme, Map<string, string>>();

function channelChipColor(theme: Theme, accent: string): string {
  if (accent === "") return theme.foreground;
  let cache = readableChannelChipAccents.get(theme);
  if (cache === undefined) {
    cache = new Map();
    readableChannelChipAccents.set(theme, cache);
  }
  let color = cache.get(accent);
  if (color === undefined) {
    const v = theme.variables;
    const darkText = isDarkThemeColor(v["--color-foreground"]);
    const surfaces = (
      [
        ["--color-user-bubble", "--color-user-bubble-foreground"],
        ["--color-thread-canvas", "--color-md-body"],
        ["--color-composer-surface", "--color-foreground"],
      ] as const
    )
      .filter(([, text]) => isDarkThemeColor(v[text]) === darkText)
      .map(([surface]) => flattenThemeColor(v[surface], v["--color-screen"]));
    color = themeAccentWithContrast(accent, surfaces, 5);
    cache.set(accent, color);
  }
  return color;
}

function channelComposerChips(
  draft: OpenBotMentionDraft,
  theme: Theme,
): ReadonlyArray<ComposerChip> {
  const citations = collectAssistantCitations(draft.text);
  const overlapsCitation = (start: number, end: number) =>
    citations.some((citation) => start < citation.end && end > citation.start);
  const citationColor = channelChipColor(theme, "#8a70dd");
  const mentionColor = channelChipColor(theme, "#0096af");
  const chips: ComposerChip[] = [
    ...citations.map((match) => ({
      source: match.source,
      start: match.start,
      end: match.end,
      label: assistantCitationLabel(match.citation),
      detail: "",
      systemImage: "text.bubble",
      iconAsset: chipIcons["message-circle"]?.asset ?? "",
      tintsIcon: true,
      color: citationColor,
    })),
    ...draft.mentions.flatMap((mention) => {
      const source = `@${mention.name}`;
      const start = mention.start;
      const end = start + source.length;
      if (draft.text.slice(start, end) !== source || overlapsCitation(start, end)) return [];
      return [
        {
          source,
          start,
          end,
          label: source,
          detail: "",
          systemImage: "at",
          iconAsset: chipIcons["bot"]?.asset ?? "",
          tintsIcon: true,
          color: mentionColor,
        },
      ];
    }),
  ];
  return chips.sort((left, right) => left.start - right.start);
}

function ChannelRoundButton(props: {
  readonly icon: string;
  readonly onPress: () => void;
  readonly filled: boolean;
  readonly large?: boolean;
  readonly enabled?: boolean;
  readonly tone?: "danger";
}) {
  const theme = useTheme();
  const enabled = props.enabled ?? true;
  const danger = props.tone === "danger";
  const sendSize = props.large ? 42 : 30;
  const sendIconSize = props.large ? 19 : 15;
  const iconSize = props.large ? 20 : 18;
  return (
    <Pressable
      onPress={() => {
        if (enabled) props.onPress();
      }}
      layout={{
        width: props.filled && props.large ? 52 : COMPOSER_BUTTON,
        height: COMPOSER_BUTTON,
        justifyContent: "center",
        alignItems: "center",
      }}
    >
      {props.filled ? (
        <View
          layout={{
            width: sendSize,
            height: sendSize,
            justifyContent: "center",
            alignItems: "center",
          }}
          style={{
            background: !enabled
              ? theme.composerSendDisabled
              : danger
                ? theme.dangerBackground
                : theme.primary,
            cornerRadius: sendSize / 2,
          }}
        >
          <Icon
            name={props.icon}
            size={sendIconSize}
            color={!enabled ? theme.tertiary : danger ? theme.danger : theme.primaryForeground}
          />
        </View>
      ) : (
        <Icon
          name={props.icon}
          size={iconSize}
          color={enabled ? theme.foreground : theme.tertiary}
        />
      )}
    </Pressable>
  );
}

function ChannelComposer(props: {
  readonly environmentId: EnvironmentId;
  readonly channel: OpenBotChannel;
  readonly bots: ReadonlyArray<OpenBotBot>;
  readonly replyTo: OpenBotChannelMessage | null;
  readonly afterSequence: number;
  readonly canStop?: boolean;
  readonly stopping?: boolean;
  readonly onStop?: () => void;
  readonly onCancelReply: () => void;
  readonly onJumpToMessage?: (messageId: string) => void;
  readonly autoMentionRef: { current: ((agentId: string, name: string) => void) | null };
  readonly citeRef: { current: ((citation: AssistantCitation) => void) | null };
  readonly left: number;
  readonly right: number;
  readonly bottom: number;
  readonly usesLargeControls: boolean;
  readonly accessory?: ReactNode;
  readonly onSend: (text: string, attachments: ReadonlyArray<ChatAttachment>) => Promise<boolean>;
}) {
  const m = useMessages();
  const theme = useTheme();
  const direction = useLayoutDirection();
  const { uiFonts } = useAppearanceTypography();
  const composerEnterBehavior = useAtomValue(preferencesAtom, (p) => p.composerEnterBehavior);
  const { environmentId, channel, usesLargeControls } = props;
  const draftKey = `openbot-channel:${environmentId}:${channel.id}`;
  const [body, setBody] = useState(emptyOpenBotMentionDraft);
  const bodyRef = useRef<OpenBotMentionDraft>(emptyOpenBotMentionDraft);
  const selectionRef = useRef<{ readonly start: number; readonly end: number } | null>(null);
  const [cursorEnd, setCursorEnd] = useState(0);
  const [manualMentionOpen, setManualMentionOpen] = useState(false);
  const [dictated, setDictated] = useState(false);
  const editorRef = useRef<ComposerEditorHandle | null>(null);
  const [textSize, setTextSize] = useState({
    height: COMPOSER_LINE_HEIGHT,
    expanded: false,
    inlineWidth: 0,
  });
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
  const pendingVoiceLaunch = useAtomValue(pendingOpenBotVoiceLaunchAtom);
  useEffect(() => {
    if (
      !pendingVoiceLaunch ||
      pendingVoiceLaunch.environmentId !== environmentId ||
      pendingVoiceLaunch.channelId !== channel.id ||
      Date.now() - pendingVoiceLaunch.requestedAt > 15_000
    ) {
      return;
    }
    appAtomRegistry.set(pendingOpenBotVoiceLaunchAtom, null);
    if (conversation.available && !conversation.open) {
      void conversation.start();
    }
  }, [pendingVoiceLaunch, environmentId, channel.id, conversation]);

  useEffect(() => {
    if (!conversation.open) {
      void syncOpenBotLiveActivity({
        environmentId,
        kind: "voice",
        targetKind: "channel",
        targetId: channel.id,
        targetName: channel.name,
        statusText: m(msg("Voice ended")),
        phase: "completed",
      });
      return;
    }
    const statusText =
      conversation.state.phase === "starting"
        ? m(msg("Connecting voice…"))
        : conversation.state.phase === "speaking"
          ? m(msg("Speaking"))
          : m(msg("Listening"));
    void syncOpenBotLiveActivity({
      environmentId,
      kind: "voice",
      targetKind: "channel",
      targetId: channel.id,
      targetName: channel.name,
      statusText,
      phase: conversation.state.phase === "starting" ? "starting" : "running",
    });
  }, [conversation.open, conversation.state.phase, environmentId, channel.id, channel.name, m]);
  const [sending, setSending] = useState(false);
  const attachments = useDraftAttachments(draftKey);
  const uploadStatuses = useAttachmentUploadStatuses();
  const hasServerConfig = useAtomValue(
    serverEnvironment.configValueAtom(environmentId),
    (config) => config !== null,
  );
  const botById = new Map(props.bots.map((bot) => [bot.id, bot]));
  const chipsFor = (draft: OpenBotMentionDraft) => channelComposerChips(draft, theme);
  const applyDraft = (next: OpenBotMentionDraft, nextCursor?: number) => {
    const caret = Math.max(0, Math.min(nextCursor ?? next.text.length, next.text.length));
    bodyRef.current = next;
    selectionRef.current = { start: caret, end: caret };
    setBody(next);
    if (next.text.length === 0) {
      setDictated(false);
      setTextSize((current) => ({
        height: COMPOSER_LINE_HEIGHT,
        expanded: false,
        inlineWidth: current.inlineWidth,
      }));
    }
    editorRef.current?.setDocument(
      { text: next.text, selectionStart: caret, selectionEnd: caret },
      chipsFor(next),
    );
    setCursorEnd(caret);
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
      selection: selectionRef.current ?? {
        start: bodyRef.current.text.length,
        end: bodyRef.current.text.length,
      },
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
  const hasPayload = text.length > 0 || attachments.length > 0;
  const canSend = hasPayload && block === null && !sending && !capturing && !transcribing;
  const showsStop = Boolean(props.canStop && props.onStop && !hasPayload && !sending);

  const { autoMentionRef, citeRef } = props;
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

  const insertCitation = useEffectEvent((citation: AssistantCitation) => {
    if (sending) return;
    const current = bodyRef.current;
    const range = selectionRef.current ?? {
      start: current.text.length,
      end: current.text.length,
    };
    const prefix = range.start > 0 && !/\s/.test(current.text[range.start - 1]!) ? " " : "";
    const inserted = `${prefix}${serializeAssistantCitation(citation)} `;
    const nextText = current.text.slice(0, range.start) + inserted + current.text.slice(range.end);
    if (!assistantCitationDraftWithinLimit(nextText)) {
      void showAlert(
        m(msg("Could not add quote")),
        m(
          msg(
            "This quote would make the message too long to send. Shorten the draft or select less text.",
          ),
        ),
      );
      return;
    }
    const next = editOpenBotMentionDraft(current, nextText);
    applyDraft(next, range.start + inserted.length);
    editorRef.current?.focus();
  });
  useEffect(() => {
    citeRef.current = insertCitation;
    return () => {
      citeRef.current = null;
    };
  }, [citeRef]);

  const openChip = (source: string, start: number, end: number) => {
    const cited = collectAssistantCitations(source)[0];
    if (cited === undefined) return;
    const citation = cited.citation;
    const original = bodyRef.current.text;
    const liveRange = () => {
      if (sending) return null;
      return resolveComposerChipRange(original, bodyRef.current.text, { source, start, end });
    };
    const withComment = (comment: string) => {
      const range = liveRange();
      if (!range) return null;
      const updated = serializeAssistantCitation(withAssistantCitationComment(citation, comment));
      const hasTrailingSpace = range.current[range.end] === " ";
      const nextText =
        range.current.slice(0, range.start) + updated + range.current.slice(range.end);
      return assistantCitationDraftWithinLimit(nextText)
        ? { nextText, caret: range.start + updated.length + (hasTrailingSpace ? 1 : 0) }
        : null;
    };
    openAssistantCitationSheet({
      citation,
      onRemove: () => {
        const range = liveRange();
        if (!range) return;
        const after = range.current[range.end] === " " ? range.end + 1 : range.end;
        const nextText = range.current.slice(0, range.start) + range.current.slice(after);
        applyDraft(editOpenBotMentionDraft(bodyRef.current, nextText), range.start);
      },
      onCommentChange: (comment) => {
        const change = withComment(comment);
        if (change) {
          applyDraft(editOpenBotMentionDraft(bodyRef.current, change.nextText), change.caret);
        }
      },
      canChangeComment: (comment) => withComment(comment) !== null,
      onOpenThread: (target) => {
        props.onJumpToMessage?.(target.messageId);
      },
    });
  };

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
    const fullText = serializeOpenBotMentionDraft(bodyRef.current).trim();
    setSending(true);
    const uploaded = await uploadAttachmentsForSend(environmentId, sendingAttachments);
    if (uploaded._tag === "Failed") {
      setSending(false);
      alert(m(msg("Could not send the message.")), uploaded.message);
      return;
    }
    const release = takeDraftAttachments(draftKey, environmentId, sendingAttachments);
    const sent = await props.onSend(fullText, uploaded.references).finally(() => setSending(false));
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

  const minHeight = usesLargeControls ? 62 : 48;
  const rowPadding = usesLargeControls ? 9 : 0;
  const rowPaddingVertical = usesLargeControls ? 9 : 2;
  const pillRadius = minHeight / 2;
  const expanded = textSize.expanded && body.text !== "";
  const editorHeight = Math.min(
    COMPOSER_MAX_INPUT_HEIGHT,
    Math.max(COMPOSER_BUTTON, textSize.height + 2 * COMPOSER_TEXT_INSET),
  );
  const editorScrolls = textSize.height + 2 * COMPOSER_TEXT_INSET > COMPOSER_MAX_INPUT_HEIGHT;

  const outerLayout = useMemo(
    () => ({
      position: "absolute" as const,
      left: props.left,
      right: props.right,
      bottom: props.bottom,
      gap: 6,
    }),
    [props.left, props.right, props.bottom],
  );
  const pillContainerLayout = useMemo(
    () => ({
      minHeight,
      paddingLeft: rowPadding,
      paddingRight: rowPadding,
      paddingTop: rowPaddingVertical,
      paddingBottom: rowPaddingVertical,
    }),
    [minHeight, rowPadding, rowPaddingVertical],
  );
  const textLayout = useMemo(
    () => ({
      flex: 1,
      minWidth: expanded || attachments.length > 0 ? 0 : ("40%" as const),
      height: editorHeight,
      marginLeft: expanded ? COMPOSER_EXPANDED_TEXT_INSET - rowPadding : 2,
      marginRight: expanded ? COMPOSER_EXPANDED_TEXT_INSET - rowPadding : 0,
    }),
    [expanded, attachments.length, editorHeight, rowPadding],
  );

  if (conversation.open) {
    return (
      <View
        layout={{
          position: "absolute",
          left: props.left,
          right: props.right,
          bottom: props.bottom,
        }}
      >
        <VoiceConversationBar {...conversation} />
      </View>
    );
  }

  const leadingControls = (
    <>
      <AttachButton
        size={COMPOSER_BUTTON}
        enabled={!sending}
        supportsFiles={hasServerConfig}
        onPick={(source) =>
          void pickDraftAttachments({
            key: draftKey,
            environmentId,
            source,
            readExistingCount: () => 0,
          })
        }
      />
      {channel.members.length > 0 ? (
        <Pressable
          disabled={sending}
          onPress={() => setManualMentionOpen((open) => !open)}
          layout={{
            width: 34,
            height: COMPOSER_BUTTON,
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <View
            layout={{
              width: 28,
              height: 28,
              alignItems: "center",
              justifyContent: "center",
            }}
            style={showMentionPopover ? { background: theme.subtle, cornerRadius: 14 } : undefined}
          >
            <Text
              fontSize={16}
              fontWeight="semibold"
              color={showMentionPopover ? theme.primaryText : theme.secondary}
            >
              @
            </Text>
          </View>
        </Pressable>
      ) : null}
    </>
  );

  const trailingControls = (
    <>
      {expanded ? <View layout={{ flex: 1 }} /> : null}
      {conversation.available &&
      dictation.isAvailable &&
      !text &&
      !attachments.length &&
      !sending &&
      !showsStop ? (
        <ChannelRoundButton
          icon="headphones"
          onPress={conversation.call.start}
          filled={false}
          large={usesLargeControls}
        />
      ) : null}
      {dictation.isAvailable ? (
        <ChannelRoundButton
          icon="mic"
          onPress={() => {
            readAloudController.stop();
            dictation.start();
          }}
          filled={false}
          large={usesLargeControls}
          enabled={!sending}
        />
      ) : null}
      {showsStop ? (
        <ChannelRoundButton
          icon="stop.fill"
          onPress={() => props.onStop?.()}
          filled
          large={usesLargeControls}
          enabled={!props.stopping}
          tone="danger"
        />
      ) : (
        <ChannelRoundButton
          icon="arrow.up"
          onPress={() => void send()}
          filled
          large={usesLargeControls}
          enabled={canSend}
        />
      )}
    </>
  );

  return (
    <View layout={outerLayout}>
      <OpenBotChannelOutboxStrip environmentId={environmentId} channelId={channel.id} />
      {props.accessory}
      {showMentionPopover && hasMentionMatches ? (
        <View
          style={{
            cornerRadius: 16,
            ...(Platform.OS === "android"
              ? { background: theme.glassFallback, borderWidth: 1, borderColor: theme.border }
              : {}),
          }}
          layout={{ overflow: "hidden" }}
        >
          {Platform.OS === "android" ? null : (
            <LiquidGlassView
              effect="clear"
              tintColor={theme.glassSurface}
              interactive={false}
              isUserInteractionEnabled={false}
              layout={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }}
            />
          )}
          <ScrollView layout={{ flex: undefined, maxHeight: 192 }}>
            <ScrollViewContent>
              {showEveryoneOption ? (
                <Pressable
                  onPress={() => pickMention(null, "everyone")}
                  layout={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 10,
                    paddingLeft: 14,
                    paddingRight: 14,
                    paddingTop: 10,
                    paddingBottom: 10,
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
              {mentionMembers.map((member, index) => {
                const selected = body.mentions.some(({ id }) => id === member.id);
                return (
                  <View key={member.id}>
                    {showEveryoneOption || index > 0 ? (
                      <View layout={{ height: 0.5 }} style={{ background: theme.border }} />
                    ) : null}
                    <Pressable
                      onPress={() => pickMention(member.id, member.name)}
                      layout={{
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 10,
                        paddingLeft: 14,
                        paddingRight: 14,
                        paddingTop: 10,
                        paddingBottom: 10,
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
                  </View>
                );
              })}
            </ScrollViewContent>
          </ScrollView>
        </View>
      ) : null}
      {block !== null || dictation.state.error ? (
        <Text
          fontSize={12}
          color={theme.danger}
          numberOfLines={3}
          layout={{ paddingLeft: 16, paddingRight: 16 }}
        >
          {dictation.state.error ?? block ?? ""}
        </Text>
      ) : null}
      <ChannelComposerSurface radius={pillRadius}>
        {props.replyTo ? (
          <View
            layout={{
              flexDirection: rtlRowDirection(direction),
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
              paddingLeft: 16,
              paddingRight: 14,
              paddingTop: 10,
              paddingBottom: 2,
            }}
          >
            <Pressable
              layout={{ flex: 1 }}
              onPress={() => {
                if (props.replyTo) props.onJumpToMessage?.(props.replyTo.id);
              }}
            >
              <Text
                fontSize={12}
                color={theme.secondary}
                textAlign={rtlTextAlign(direction)}
                numberOfLines={1}
              >
                {`${m(msg("Replying to"))} ${props.replyTo.author.name}: ${openBotQuoteText(props.replyTo.message.text)}`}
              </Text>
            </Pressable>
            <Pressable onPress={props.onCancelReply}>
              <Text fontSize={12} fontWeight="medium" color={theme.primaryText}>
                {m(msg("Cancel"))}
              </Text>
            </Pressable>
          </View>
        ) : null}
        {attachments.length > 0 ? (
          <View layout={{ paddingLeft: 14, paddingRight: 14, paddingTop: 10, paddingBottom: 2 }}>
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
          </View>
        ) : null}
        <View layout={pillContainerLayout}>
          {capturing || transcribing ? (
            <View
              layout={{
                flexDirection: "row",
                alignItems: "center",
                gap: 8,
                paddingLeft: 14,
                paddingRight: 8,
                minHeight: COMPOSER_BUTTON,
              }}
            >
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
            </View>
          ) : (
            <>
              <View layout={{ flexDirection: "row", alignItems: "flex-end", gap: 2 }}>
                {expanded ? null : leadingControls}
                <View layout={textLayout}>
                  <ComposerEditor
                    placeholder={m(msg`Message ${{ channel: channel.name }}`)}
                    textColor={theme.foreground}
                    placeholderColor={theme.secondary}
                    fontSize={COMPOSER_FONT_SIZE}
                    font={uiFonts.regular}
                    lineHeight={COMPOSER_LINE_HEIGHT}
                    contentInsetVertical={COMPOSER_TEXT_INSET}
                    editable={!sending}
                    scrollEnabled={editorScrolls}
                    enterBehavior={composerEnterBehavior}
                    submitTitle={m(msg("Send"))}
                    alternateSubmitTitle={m(msg("Send"))}
                    textPasteThresholdBytes={0}
                    maxInputChars={PROVIDER_SEND_TURN_MAX_INPUT_CHARS}
                    onAttach={(handle) => {
                      editorRef.current = handle;
                      const current = bodyRef.current;
                      handle.setDocument(
                        {
                          text: current.text,
                          selectionStart: selectionRef.current?.start ?? current.text.length,
                          selectionEnd: selectionRef.current?.end ?? current.text.length,
                        },
                        chipsFor(current),
                      );
                      return () => {
                        if (editorRef.current === handle) editorRef.current = null;
                      };
                    }}
                    onChange={(state) => {
                      if (!state.text) setDictated(false);
                      const next = editOpenBotMentionDraft(bodyRef.current, state.text);
                      bodyRef.current = next;
                      selectionRef.current = {
                        start: state.selectionStart,
                        end: state.selectionEnd,
                      };
                      setBody(next);
                      setCursorEnd(state.selectionEnd);
                      editorRef.current?.setChips(next.text, chipsFor(next));
                    }}
                    onSelectionChange={(state) => {
                      selectionRef.current = {
                        start: state.selectionStart,
                        end: state.selectionEnd,
                      };
                      setCursorEnd(state.selectionEnd);
                    }}
                    onSubmit={() => void send()}
                    onChipPress={openChip}
                    onContentSizeChange={(width, height, viewWidth) => {
                      setTextSize((size) =>
                        nextComposerTextSize(
                          size,
                          { width, height, viewWidth },
                          bodyRef.current.text,
                          {
                            lineHeight: COMPOSER_LINE_HEIGHT,
                            minMeasurableWidth: COMPOSER_MIN_MEASURABLE_WIDTH,
                          },
                        ),
                      );
                    }}
                    layout={EDITOR_FILL_LAYOUT}
                  />
                </View>
                {expanded ? null : trailingControls}
              </View>
              {expanded ? (
                <View layout={{ flexDirection: "row", alignItems: "center", gap: 2 }}>
                  {leadingControls}
                  {trailingControls}
                </View>
              ) : null}
            </>
          )}
        </View>
      </ChannelComposerSurface>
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
  return useMemo(() => {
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
  }, [bots, channelId, locale, m]);
}
