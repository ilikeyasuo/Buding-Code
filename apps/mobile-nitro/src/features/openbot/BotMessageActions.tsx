import { waitMessages } from "@t3tools/shared/openbotRoutineSchedule";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { AuthFilesystemReadScope, AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { MessageId, type ProjectId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  isOpenBotWorkThreadId,
  OPENBOT_MESSAGE_REACTIONS,
  type OpenBotMessageChange,
  type OpenBotMessageState,
} from "@t3tools/contracts/openbot";
import { threadHandoffClosesComposer } from "@t3tools/client-runtime/state/peerLinks";
import { formatMessageTimestamp } from "@t3tools/shared/messageTimestamp";
import { openBotQuoteText } from "@t3tools/shared/openbotQuote";
import { T3UIKit } from "app-t3uikit";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { msg } from "gt-i18n";
import { Button } from "../../ui/Button.tsx";
import { useIsFocused } from "../../lib/screenState.ts";
import {
  type ContextType,
  createContext,
  lazy,
  Suspense,
  type ReactNode,
  use,
  useState,
  useEffect,
  useRef,
} from "react";
import { botProjects } from "../../state/botProjects.ts";
import { serverEnvironment } from "../../state/server.ts";
import { reportOpenBotFailure } from "./openbotHelpers.ts";
import {
  openChannelQueueSheet,
  openContextUsageSheet,
  openMemoryChangesSheet,
  openSideQuestionSheet,
  openThreadTurnThinkingSheet,
} from "./OpenBotChannelOverlays.tsx";
import { syncOpenBotLiveActivity } from "../notifications/openbotLiveActivity.ts";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { renderRoot, Text, TextInput, View, ViewController } from "nitro-ui-renderer";
import { m as mNow, useMessages } from "../../i18n/messages.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { readComposerDraft } from "../../state/composerDrafts.ts";
import { useEnvironmentScope } from "../../state/server.ts";
import { environmentThreadDetails, environmentThreadShells } from "../../state/threads.ts";
import { queueComposerDraft } from "../thread/Composer.tsx";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { MenuOverlay } from "../../ui/MenuButton.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { ScrollPage } from "../../ui/ScrollPage.tsx";
import { SegmentedControl } from "../../ui/SegmentedControl.tsx";
import { useSafeArea } from "../../ui/safeArea.ts";
import { confirmAlert, copyText, showAlert } from "../../ui/uikit.ts";
import { useTheme } from "../../ui/theme.ts";

type Action = OpenBotMessageChange["change"];
const BotActions = createContext<{
  state: OpenBotMessageState;
  deletedMessageIds: ReadonlySet<MessageId>;
  botId: string;
  botName: string;
  thread: ScopedThreadRef;
  markUnread: (messageId: MessageId) => void;
  replyToMessage: (messageId: MessageId) => void;
  threadOpen: boolean;
  apply: (messageId: MessageId, change: Action, source?: ThreadId) => Promise<void>;
  deleteMessage: (messageId: MessageId) => Promise<void>;
  canOperate: boolean;
} | null>(null);

export function useIsBotMessageDeleted(id: string | null): boolean {
  const chat = use(BotActions);
  if (!chat || id === null) return false;
  return chat.deletedMessageIds.has(MessageId.make(id));
}

export function useActiveBotId(): string | null {
  return use(BotActions)?.botId ?? null;
}
type Props = {
  onUnread: (id: MessageId) => void;
  thread: ScopedThreadRef | null;
  projectId: ProjectId | null;
  children: ReactNode;
};

export function BotMessageProvider({ thread, projectId, children, onUnread }: Props) {
  const bot = useAtomValue(botProjects(thread?.environmentId ?? null), (bots) =>
    bots?.find((entry) => entry.projectId == projectId),
  );
  if (!thread || !bot || isOpenBotWorkThreadId(thread.threadId)) return children;
  return (
    <BotSession thread={thread} botId={bot.id} botName={bot.name} onUnread={onUnread}>
      {children}
    </BotSession>
  );
}

function BotSession({
  onUnread,
  thread,
  botId,
  botName,
  children,
}: {
  onUnread: (id: MessageId) => void;
  thread: ScopedThreadRef;
  botId: string;
  botName: string;
  children: ReactNode;
}) {
  const m = useMessages();
  const { threadId, environmentId } = thread;
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);

  const state = AsyncResult.getOrElse(
    useAtomValue(
      serverEnvironment.openbotMessageState({ environmentId, input: { botId, threadId } }),
    ),
    () => null,
  );

  const focused = useIsFocused();
  const markers = useAtomValue(serverEnvironment.openbotUnread({ environmentId, input: {} }));
  const entered = useRef<string | null>(null);
  // Consume only the marker present on entry, keeping new marks until the thread reopens.
  useEffect(() => {
    if (!focused) {
      entered.current = null;
      return;
    }
    const id = `${environmentId}:${threadId}`;
    if (entered.current == id || markers._tag != "Success" || markers.waiting) return;
    entered.current = id;
    const marker = markers.value.find((item) => item.botId == botId && item.threadId == threadId);
    if (!marker) return;
    onUnread(marker.messageId);
    if (canOperate) {
      const detail = appAtomRegistry.get(environmentThreadDetails.threadAtom(thread));
      const deletedIds = new Set<MessageId>(state?.deletedMessageIds ?? []);
      const latestVisibleMessage = detail?.projection.messages
        .filter((entry) => !deletedIds.has(entry.id))
        .at(-1);
      const lastReadMessageId = latestVisibleMessage?.id ?? marker.messageId;
      void runAtomCommand(appAtomRegistry, serverEnvironment.changeOpenBotUnread, {
        environmentId,
        input: { _tag: "read", botId, threadId, token: marker.token, lastReadMessageId },
      });
    }
  }, [environmentId, threadId, botId, markers, canOperate, focused, onUnread, state, thread]);
  const markUnread = async (messageId: MessageId) => {
    const result = await runAtomCommand(appAtomRegistry, serverEnvironment.changeOpenBotUnread, {
      environmentId,
      input: { _tag: "unread", botId, threadId, messageId },
    });
    reportOpenBotFailure(m(msg("Could not update the message.")), result, m);
  };
  const apply = async (messageId: MessageId, change: Action, source = threadId) => {
    if (!canOperate) return;
    const result = await runAtomCommand(appAtomRegistry, serverEnvironment.changeOpenBotMessage, {
      environmentId,
      input: { botId, threadId: source, messageId, change },
    });
    reportOpenBotFailure(m(msg("Could not update the message.")), result, m);
  };
  const deleteMessage = async (messageId: MessageId) => {
    if (!canOperate) return;
    const confirmed = await confirmAlert({
      title: m(msg("Delete this message?")),
      message: m(
        msg("This removes the message for everyone in this chat. Bots can still remember it."),
      ),
      confirmTitle: m(msg("Delete message")),
      destructive: true,
    });
    if (!confirmed) return;
    const result = await runAtomCommand(appAtomRegistry, serverEnvironment.changeOpenBotMessage, {
      environmentId,
      input: { botId, threadId, messageId, change: { _tag: "delete" } },
    });
    reportOpenBotFailure(m(msg("Could not delete the message.")), result, m);
  };
  const shell = useAtomValue(environmentThreadShells.quietThreadShellAtom(thread));
  const runStatus = shell?.latestRun?.status ?? null;
  const hasPendingApprovals = shell?.hasPendingApprovals === true;
  const hasPendingUserInput = shell?.hasPendingUserInput === true;

  useEffect(() => {
    if (hasPendingApprovals) {
      void syncOpenBotLiveActivity({
        environmentId,
        kind: "bot",
        targetId: botId,
        targetName: botName,
        botName,
        statusText: m(msg`Approval needed · ${{ name: botName }}`),
        phase: "waiting_for_approval",
      });
      return;
    }
    if (hasPendingUserInput) {
      void syncOpenBotLiveActivity({
        environmentId,
        kind: "bot",
        targetId: botId,
        targetName: botName,
        botName,
        statusText: m(msg`Waiting for input · ${{ name: botName }}`),
        phase: "waiting_for_input",
      });
      return;
    }
    if (runStatus === "running" || runStatus === "preparing") {
      void syncOpenBotLiveActivity({
        environmentId,
        kind: "bot",
        targetId: botId,
        targetName: botName,
        botName,
        statusText: m(msg`${{ name: botName }} is working`),
        phase: runStatus === "preparing" ? "starting" : "running",
      });
      return;
    }
    if (runStatus === "failed") {
      void syncOpenBotLiveActivity({
        environmentId,
        kind: "bot",
        targetId: botId,
        targetName: botName,
        botName,
        statusText: m(msg("Failed")),
        phase: "failed",
      });
      return;
    }
    void syncOpenBotLiveActivity({
      environmentId,
      kind: "bot",
      targetId: botId,
      targetName: botName,
      botName,
      statusText: m(msg("Done")),
      phase: "completed",
    });
  }, [environmentId, botId, botName, runStatus, hasPendingApprovals, hasPendingUserInput, m]);

  const threadOpen =
    shell !== null && shell.archivedAt === null && !threadHandoffClosesComposer(shell.handoff);
  const replyToMessage = (messageId: MessageId) => {
    if (!threadOpen) return;
    const detail = appAtomRegistry.get(environmentThreadDetails.threadAtom(thread));
    const target = detail?.projection.messages.find((entry) => entry.id === messageId);
    if (!target) return;
    const snippet = openBotQuoteText(target.text).trim().slice(0, 240);
    const quoteLine = snippet.length > 0 ? `> ${snippet}\n\n` : "";
    if (!quoteLine) return;
    const draftKey = `${thread.environmentId}:${thread.threadId}`;
    const existing = readComposerDraft(draftKey).text;
    const nextText = existing.trim().length > 0 ? `${quoteLine}${existing}` : quoteLine;
    queueComposerDraft(thread, nextText, "append");
  };
  const deletedMessageIds = new Set<MessageId>(state?.deletedMessageIds ?? []);
  return (
    <BotActions
      value={
        state
          ? {
              state,
              deletedMessageIds,
              thread,
              botId,
              botName,
              apply,
              deleteMessage,
              canOperate,
              markUnread,
              replyToMessage,
              threadOpen,
            }
          : null
      }
    >
      {children}
    </BotActions>
  );
}

function BotWaits() {
  const chat = use(BotActions);
  const m = useMessages();
  const theme = useTheme();
  const waits = chat?.state.waits;
  if (!chat || !waits?.length) return null;
  const title = m(waitMessages.title);
  const cancel = async (waitId: string) => {
    if (!chat.canOperate) return;
    const input = { botId: chat.botId, change: { _tag: "cancelWait" as const, waitId } };
    const outcome = await runAtomCommand(
      appAtomRegistry,
      serverEnvironment.changeOpenBotChannelRoutine,
      { environmentId: chat.thread.environmentId, input },
    );
    reportOpenBotFailure(m(waitMessages.failed), outcome, m);
  };
  const select = async (id: string) => {
    const wait = waits.find((wait) => wait.id == id);
    if (!wait) return;
    const index = await showAlert(wait.note, wait.request, [
      { title: m(msg("Cancel")), style: "cancel" as const },
      ...(chat.canOperate ? [{ title: m(waitMessages.cancel) }] : []),
    ]);
    if (index == 1) await cancel(id);
  };
  return (
    <View
      layout={{
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 8,
        paddingLeft: 14,
        paddingRight: 14,
        paddingTop: 10,
        paddingBottom: 10,
        borderWidth: 1,
      }}
      style={{
        background: theme.groupedCard,
        borderColor: theme.border,
        cornerRadius: 14,
      }}
    >
      <View layout={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1 }}>
        <Icon name="clock" size={14} color={theme.secondary} />
        <Text color={theme.foreground} fontSize={13} fontWeight="medium" numberOfLines={1}>
          {`${title} (${String(waits.length)})`}
        </Text>
      </View>
      <Icon name="chevron.up.chevron.down" size={12} color={theme.iconMuted} />
      <MenuOverlay
        accessibilityTitle={title}
        items={waits.map((wait) => ({
          id: wait.id,
          title: wait.note,
          subtitle: m(waitMessages[wait.state]),
          on: false,
          group: "waits",
        }))}
        onSelect={(id) => void select(id)}
      />
    </View>
  );
}

function BotSkillQuestion() {
  const chat = use(BotActions);
  const suggestion = chat?.state.skillSuggestion;
  if (!chat?.canOperate || !suggestion) return null;
  return (
    <SkillQuestion
      key={suggestion.id}
      thread={chat.thread}
      botId={chat.botId}
      suggestion={suggestion}
    />
  );
}
function SkillQuestion({
  thread,
  botId,
  suggestion,
}: {
  thread: ScopedThreadRef;
  botId: string;
  suggestion: NonNullable<OpenBotMessageState["skillSuggestion"]>;
}) {
  const { environmentId } = thread;
  const m = useMessages();
  const canRead = useEnvironmentScope(environmentId, AuthFilesystemReadScope);
  const theme = useTheme();
  const [busy, setBusy] = useState(false);
  if (!canRead) return null;
  const decide = async (accept: boolean) => {
    setBusy(true);
    const result = await runAtomCommand(appAtomRegistry, serverEnvironment.changeOpenBotSkill, {
      environmentId,
      input: { botId, change: { _tag: "decide", suggestionId: suggestion.id, accept } },
    });
    reportOpenBotFailure(m(msg("Could not update skill")), result, m);
    setBusy(false);
  };
  return (
    <View
      layout={{
        gap: 6,
        paddingLeft: 14,
        paddingRight: 14,
        paddingTop: 10,
        paddingBottom: 10,
        borderWidth: 1,
      }}
      style={{
        background: theme.groupedCard,
        borderColor: theme.border,
        cornerRadius: 14,
      }}
    >
      <Text fontSize={14} fontWeight="medium" color={theme.primaryText} numberOfLines={1}>
        {m(msg("Skill learning"))} · {suggestion.name}
      </Text>
      <Text fontSize={12} color={theme.secondary} numberOfLines={0}>
        {suggestion.message}
      </Text>
      <View layout={{ flexDirection: "row", gap: 6 }}>
        <Button
          compact
          tone="secondary"
          label={m(msg("Reject"))}
          disabled={busy}
          onPress={() => void decide(false)}
        />
        <Button
          compact
          tone="primary"
          label={m(msg("Accept"))}
          disabled={busy}
          onPress={() => void decide(true)}
        />
      </View>
    </View>
  );
}

const EMPTY_QUEUED_COUNT_ATOM = Atom.make(0);

export function BotThreadBanners({
  topInset,
  contentSidesLeft = 0,
  contentSidesRight = 0,
  onOpenThread,
  onJump,
}: {
  readonly topInset?: number;
  readonly contentSidesLeft?: number;
  readonly contentSidesRight?: number;
  readonly onOpenThread: (id: ThreadId) => void;
  readonly onJump?: (messageId: MessageId) => void;
}) {
  const chat = use(BotActions);
  if (!chat) return null;
  return (
    <BotThreadBannersContent
      chat={chat}
      topInset={topInset}
      contentSidesLeft={contentSidesLeft}
      contentSidesRight={contentSidesRight}
      onOpenThread={onOpenThread}
      onJump={onJump}
    />
  );
}

function BotThreadBannersContent({
  chat,
  topInset,
  contentSidesLeft,
  contentSidesRight,
  onOpenThread,
  onJump,
}: {
  readonly chat: NonNullable<ContextType<typeof BotActions>>;
  readonly topInset?: number;
  readonly contentSidesLeft: number;
  readonly contentSidesRight: number;
  readonly onOpenThread: (id: ThreadId) => void;
  readonly onJump?: (messageId: MessageId) => void;
}) {
  const m = useMessages();
  const theme = useTheme();
  const safeTop = useSafeArea("top").top;
  const resolvedTopInset = topInset ?? safeTop;
  const canRead = useEnvironmentScope(chat.thread.environmentId, AuthFilesystemReadScope);
  const queuedCount = useAtomValue(
    chat ? environmentThreadDetails.queuedCountAtom(chat.thread) : EMPTY_QUEUED_COUNT_ATOM,
  );
  const hasSkillQuestion = Boolean(chat.canOperate && canRead && chat.state.skillSuggestion);
  const agents = [{ id: chat.botId, name: chat.botName }];

  return (
    <View
      layout={{
        paddingTop: resolvedTopInset,
        paddingLeft: contentSidesLeft,
        paddingRight: contentSidesRight,
      }}
      style={{ background: theme.screen }}
    >
      {hasSkillQuestion ? (
        <View layout={{ paddingLeft: 12, paddingRight: 12, paddingTop: 6, paddingBottom: 6 }}>
          <BotSkillQuestion />
        </View>
      ) : null}
      <View
        layout={{
          flexDirection: "row",
          flexWrap: "wrap",
          alignItems: "center",
          gap: 6,
          paddingLeft: 12,
          paddingRight: 12,
          paddingTop: 6,
          paddingBottom: 6,
        }}
      >
        <BotWaits />
        <BotPins open={onOpenThread} onJump={onJump} />
        <Button
          compact
          tone="secondary"
          label={m(msg("Thinking"))}
          onPress={() =>
            openThreadTurnThinkingSheet({
              threadRef: chat.thread,
              botName: chat.botName,
            })
          }
        />
        <Button
          compact
          tone="secondary"
          label={m(msg("Memory"))}
          onPress={() =>
            openMemoryChangesSheet({
              environmentId: chat.thread.environmentId,
              agents,
            })
          }
        />
        <Button
          compact
          tone="secondary"
          label={m(msg("Context"))}
          onPress={() =>
            openContextUsageSheet({
              environmentId: chat.thread.environmentId,
              agents,
            })
          }
        />
        {chat.canOperate ? (
          <>
            <Button
              compact
              tone="secondary"
              label={m(msg("Side question"))}
              onPress={() =>
                openSideQuestionSheet({
                  environmentId: chat.thread.environmentId,
                  agents,
                  threadId: chat.thread.threadId,
                })
              }
            />
            {queuedCount > 0 ? (
              <Button
                compact
                tone="secondary"
                label={m(msg`Queue (${{ count: queuedCount }})`)}
                onPress={() =>
                  openChannelQueueSheet({
                    environmentId: chat.thread.environmentId,
                    agents,
                    tasks: [],
                    waits: [],
                    nameOf: () => chat.botName,
                    stopping: false,
                    onStopTask: () => {},
                  })
                }
              />
            ) : null}
          </>
        ) : null}
      </View>
      <View layout={{ height: 1 }} style={{ background: theme.separator }} />
    </View>
  );
}

const pendingBotPinJumps = new Map<string, MessageId>();

export function requestBotPinJump(environmentId: string, threadId: ThreadId, messageId: MessageId) {
  pendingBotPinJumps.set(`${environmentId}:${threadId}`, messageId);
}

export function takePendingBotPinJump(environmentId: string, threadId: ThreadId): MessageId | null {
  const key = `${environmentId}:${threadId}`;
  const value = pendingBotPinJumps.get(key) ?? null;
  if (value !== null) pendingBotPinJumps.delete(key);
  return value;
}

interface BotPinsSheetTarget {
  readonly session: number;
  readonly thread: ScopedThreadRef;
  readonly botId: string;
  readonly canOperate: boolean;
  readonly onOpenThread: (id: ThreadId) => void;
  readonly onJump?: (messageId: MessageId) => void;
}

const EMPTY_BOT_MESSAGE_STATE_ATOM = Atom.make(AsyncResult.initial<OpenBotMessageState, never>());
const pinsSheetTargetAtom = Atom.make<BotPinsSheetTarget | null>(null).pipe(Atom.keepAlive);
let pinsSheet: ViewController | undefined;
let nativeUIKit: T3UIKit | undefined;
let pinsSheetSessions = 0;
const uikit = () => (nativeUIKit ??= new T3UIKit());

function dismissBotPinsSheet(session: number) {
  if (appAtomRegistry.get(pinsSheetTargetAtom)?.session !== session) return;
  appAtomRegistry.set(pinsSheetTargetAtom, null);
  uikit().dismissSheet();
}

function openBotPinsSheet(input: Omit<BotPinsSheetTarget, "session">): void {
  const session = ++pinsSheetSessions;
  appAtomRegistry.set(pinsSheetTargetAtom, { session, ...input });
  if (pinsSheet === undefined) {
    pinsSheet = new ViewController();
    renderRoot(
      <RegistryContext.Provider value={appAtomRegistry}>
        <BotPinsSheetHost />
      </RegistryContext.Provider>,
      pinsSheet,
    );
  }
  uikit().presentSheet(
    pinsSheet,
    mNow(msg("Pinned messages")),
    "",
    () => {},
    () => {
      if (appAtomRegistry.get(pinsSheetTargetAtom)?.session === session) {
        appAtomRegistry.set(pinsSheetTargetAtom, null);
      }
    },
  );
}

function BotPinsSheetHost() {
  const target = useAtomValue(pinsSheetTargetAtom);
  if (target === null) return null;
  return (
    <BotPinsSheetContent
      key={target.session}
      target={target}
      onClose={() => dismissBotPinsSheet(target.session)}
    />
  );
}

function BotPinsSheetContent(props: {
  readonly target: BotPinsSheetTarget;
  readonly onClose: () => void;
}) {
  const { target, onClose } = props;
  const { thread, botId, canOperate } = target;
  const theme = useTheme();
  const m = useMessages();
  const [scope, setScope] = useState<"current" | "all">("current");
  const [query, setQuery] = useState("");
  const state = AsyncResult.getOrElse(
    useAtomValue(
      serverEnvironment.openbotMessageState({
        environmentId: thread.environmentId,
        input: { botId, threadId: thread.threadId },
      }),
    ),
    () => null,
  );
  const allPins = state?.pins ?? [];
  const currentPins = allPins.filter((pin) => pin.threadId === thread.threadId);
  const scopedPins = scope === "current" ? currentPins : allPins;
  const trimmed = query.trim().toLocaleLowerCase();
  const visiblePins =
    trimmed.length === 0
      ? scopedPins
      : scopedPins.filter(
          (pin) =>
            pin.text.toLocaleLowerCase().includes(trimmed) ||
            (pin.threadTitle ?? "").toLocaleLowerCase().includes(trimmed),
        );

  const openPin = (pin: OpenBotMessageState["pins"][number]) => {
    onClose();
    if (pin.threadId !== thread.threadId) {
      requestBotPinJump(thread.environmentId, pin.threadId, pin.messageId);
      target.onOpenThread(pin.threadId);
    } else {
      target.onJump?.(pin.messageId);
    }
  };

  const unpin = async (pin: OpenBotMessageState["pins"][number]) => {
    if (!canOperate) return;
    const result = await runAtomCommand(appAtomRegistry, serverEnvironment.changeOpenBotMessage, {
      environmentId: thread.environmentId,
      input: {
        botId,
        threadId: pin.threadId,
        messageId: pin.messageId,
        change: { _tag: "pin", pinned: false },
      },
    });
    reportOpenBotFailure(m(msg("Could not update the message.")), result, m);
  };

  return (
    <ScrollPage
      lazy
      gap={16}
      paddingTop={16}
      paddingBottom={24}
      paddingHorizontal={20}
      background={theme.sheet}
    >
      <SegmentedControl
        selected={scope}
        onSelect={setScope}
        options={[
          {
            value: "current",
            label: m(msg`Current chat (${{ count: currentPins.length }})`),
          },
          {
            value: "all",
            label: m(msg`All (${{ count: allPins.length }})`),
          },
        ]}
      />
      {scopedPins.length > 2 ? (
        <View layout={{ padding: 10 }} style={{ background: theme.screen, cornerRadius: 12 }}>
          <TextInput
            defaultValue={query}
            placeholder={m(msg("Filter pinned messages…"))}
            onTextChanged={(event) => setQuery(event.text)}
            layout={{ minHeight: 28 }}
          />
        </View>
      ) : null}
      {visiblePins.length === 0 ? (
        <View
          layout={{
            alignItems: "center",
            gap: 8,
            paddingTop: 40,
            paddingBottom: 40,
            paddingLeft: 16,
            paddingRight: 16,
          }}
        >
          <View
            layout={{
              width: 48,
              height: 48,
              alignItems: "center",
              justifyContent: "center",
              marginBottom: 4,
            }}
            style={{ background: theme.groupedCard, cornerRadius: 24 }}
          >
            <Icon name="pin" size={20} color={theme.secondary} />
          </View>
          <Text fontSize={15} fontWeight="semibold" color={theme.foreground} textAlign="center">
            {scope === "current"
              ? m(msg("No pinned messages in this chat"))
              : m(msg("No pinned messages"))}
          </Text>
          {scope === "current" && allPins.length > 0 ? (
            <>
              <Text fontSize={13} color={theme.secondary} textAlign="center">
                {m(msg`${{ count: allPins.length }} pinned in other chats`)}
              </Text>
              <Button
                compact
                tone="secondary"
                label={m(msg("Show all"))}
                onPress={() => setScope("all")}
              />
            </>
          ) : null}
        </View>
      ) : (
        <GroupedSection>
          {visiblePins.map((pin) => {
            const isOther = pin.threadId !== thread.threadId;
            const meta = [
              scope === "all"
                ? pin.threadTitle || (isOther ? m(msg("Other chat")) : m(msg("Current chat")))
                : null,
              pin.pinnedBy ? m(msg`Pinned by ${{ name: pin.pinnedBy }}`) : null,
            ]
              .filter((part): part is string => part !== null && part.length > 0)
              .join(" · ");
            return (
              <View
                key={`${pin.threadId}:${pin.messageId}`}
                layout={{
                  flexDirection: "row",
                  alignItems: "center",
                  paddingLeft: 16,
                  paddingRight: 12,
                  paddingTop: 12,
                  paddingBottom: 12,
                  gap: 10,
                }}
              >
                <Pressable layout={{ flex: 1, gap: 4 }} onPress={() => openPin(pin)}>
                  <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                    <Text
                      fontSize={14}
                      fontWeight="semibold"
                      color={theme.foreground}
                      numberOfLines={1}
                      layout={{ flexShrink: 1 }}
                    >
                      {pin.author === "user" ? m(msg("You")) : m(msg("Assistant"))}
                    </Text>
                    <Text fontSize={12} color={theme.secondary}>
                      {formatMessageTimestamp(pin.createdAt)}
                    </Text>
                  </View>
                  <View layout={{ flexDirection: "row", gap: 8 }}>
                    <View
                      layout={{ width: 2 }}
                      style={{ background: theme.primary, cornerRadius: 1 }}
                    />
                    <Text
                      fontSize={14}
                      color={theme.secondary}
                      numberOfLines={2}
                      layout={{ flex: 1 }}
                    >
                      {pin.text}
                    </Text>
                  </View>
                  {meta ? (
                    <Text fontSize={12} color={theme.muted} numberOfLines={1}>
                      {meta}
                    </Text>
                  ) : null}
                </Pressable>
                <Pressable
                  onPress={() => copyText(pin.text)}
                  layout={{
                    width: 32,
                    height: 32,
                    alignItems: "center",
                    justifyContent: "center",
                  }}
                >
                  <Icon name="doc.on.doc" size={15} color={theme.secondary} />
                </Pressable>
                {canOperate ? (
                  <Pressable
                    onPress={() => void unpin(pin)}
                    layout={{
                      width: 34,
                      height: 34,
                      alignItems: "center",
                      justifyContent: "center",
                    }}
                  >
                    <Icon name="pin.slash" size={16} color={theme.secondary} />
                  </Pressable>
                ) : null}
              </View>
            );
          })}
        </GroupedSection>
      )}
    </ScrollPage>
  );
}

export function useBotHeaderInspectors(thread: ScopedThreadRef, projectId: ProjectId | null) {
  const bot = useAtomValue(botProjects(thread.environmentId), (bots) =>
    isOpenBotWorkThreadId(thread.threadId)
      ? undefined
      : bots?.find((entry) => entry.projectId == projectId),
  );
  const canOperate = useEnvironmentScope(thread.environmentId, AuthOrchestrationOperateScope);
  if (!bot) return null;
  const agents = [{ id: bot.id, name: bot.name }];
  return {
    botId: bot.id,
    botName: bot.name,
    canOperate,
    openTurnThinking: () => openThreadTurnThinkingSheet({ threadRef: thread, botName: bot.name }),
    openMemoryChanges: () =>
      openMemoryChangesSheet({ environmentId: thread.environmentId, agents }),
    openContextUsage: () => openContextUsageSheet({ environmentId: thread.environmentId, agents }),
    openSideQuestion: () =>
      openSideQuestionSheet({
        environmentId: thread.environmentId,
        agents,
        threadId: thread.threadId,
      }),
    openQueue: () =>
      openChannelQueueSheet({
        environmentId: thread.environmentId,
        agents,
        tasks: [],
        waits: [],
        nameOf: () => bot.name,
        stopping: false,
        onStopTask: () => {},
      }),
  };
}

export function useBotPins(thread: ScopedThreadRef, projectId: ProjectId | null) {
  const botId = useAtomValue(botProjects(thread.environmentId), (bots) =>
    isOpenBotWorkThreadId(thread.threadId)
      ? undefined
      : bots?.find((bot) => bot.projectId == projectId)?.id,
  );
  const canOperate = useEnvironmentScope(thread.environmentId, AuthOrchestrationOperateScope);
  const state = AsyncResult.getOrElse(
    useAtomValue(
      botId
        ? serverEnvironment.openbotMessageState({
            environmentId: thread.environmentId,
            input: { botId, threadId: thread.threadId },
          })
        : EMPTY_BOT_MESSAGE_STATE_ATOM,
    ),
    () => null,
  );
  if (!botId || !state) return null;
  const currentCount = state.pins.filter((pin) => pin.threadId === thread.threadId).length;
  const totalCount = state.pins.length;
  return {
    currentCount,
    totalCount,
    openSheet: (handlers: {
      readonly open: (id: ThreadId) => void;
      readonly onJump?: (messageId: MessageId) => void;
    }) =>
      openBotPinsSheet({
        thread,
        botId,
        canOperate,
        onOpenThread: handlers.open,
        ...(handlers.onJump ? { onJump: handlers.onJump } : {}),
      }),
  };
}

function BotPins({
  open,
  onJump,
}: {
  open: (id: ThreadId) => void;
  onJump?: (messageId: MessageId) => void;
}) {
  const chat = use(BotActions);
  const m = useMessages();
  const theme = useTheme();
  if (!chat?.state.pins.length) return null;
  const pins = chat.state.pins;
  const currentCount = pins.filter((pin) => pin.threadId === chat.thread.threadId).length;
  const title = m(msg("Pinned messages"));
  return (
    <Pressable
      onPress={() =>
        openBotPinsSheet({
          thread: chat.thread,
          botId: chat.botId,
          canOperate: chat.canOperate,
          onOpenThread: open,
          ...(onJump ? { onJump } : {}),
        })
      }
      layout={{
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 8,
        paddingLeft: 14,
        paddingRight: 14,
        paddingTop: 10,
        paddingBottom: 10,
        borderWidth: 1,
      }}
      style={{
        background: theme.groupedCard,
        borderColor: theme.border,
        cornerRadius: 14,
      }}
    >
      <View layout={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1 }}>
        <Icon name="pin" size={14} color={theme.secondary} />
        <Text color={theme.foreground} fontSize={13} fontWeight="medium" numberOfLines={1}>
          {currentCount > 0 ? `${title} (${String(currentCount)})` : title}
        </Text>
      </View>
      <Icon name="chevron.right" size={12} color={theme.iconMuted} />
    </Pressable>
  );
}

const RoutineCard = lazy(async () => ({
  default: (await import("./OpenBotChannelRoutines.tsx")).ChannelRoutinesSection,
}));

export function BotRoutineCards({ id }: { id: string }) {
  const chat = use(BotActions);
  if (!chat?.canOperate || !chat.state.routineCards) return null;
  const cards = chat.state.routineCards.filter((card) => card.messageId == id);
  if (!cards.length) return null;
  return (
    <Suspense fallback={null}>
      {cards.map((card) => (
        <RoutineCard
          key={card.routineId}
          card={card}
          environmentId={chat.thread.environmentId}
          target={{ botId: chat.botId }}
        />
      ))}
    </Suspense>
  );
}

export function BotMessageActions({
  id,
  canMarkUnread = false,
  canDelete = true,
}: {
  readonly id: string;
  readonly canMarkUnread?: boolean;
  readonly canDelete?: boolean;
}) {
  const chat = use(BotActions);
  const m = useMessages();
  const theme = useTheme();
  if (!chat) return null;
  const messageId = MessageId.make(id);
  const pinned = chat.state.pins.some(
    (pin) => pin.threadId == chat.thread.threadId && pin.messageId == messageId,
  );
  const current = chat.state.reactions[messageId];
  const botReaction = chat.state.botReactions[messageId];
  if (!chat.canOperate && !current && !pinned && !botReaction) return null;
  const title = m(msg("Message actions"));
  const items = [
    ...(chat.threadOpen
      ? [
          {
            id: "reply",
            title: m(msg("Reply")),
            systemImage: "arrowshape.turn.up.left",
            group: "pin",
            on: false,
          },
        ]
      : []),
    ...(canMarkUnread
      ? [
          {
            id: "unread",
            title: m(msg("Mark unread")),
            systemImage: "envelope",
            group: "pin",
            on: false,
          },
        ]
      : []),
    {
      id: "pin",
      title: pinned ? m(msg("Unpin message")) : m(msg("Pin message")),
      systemImage: "pin",
      on: false,
      group: "pin",
    },
    ...OPENBOT_MESSAGE_REACTIONS.map((emoji) => ({
      id: emoji,
      title: emoji,
      on: emoji == current,
      group: "emoji",
    })),
    ...(canDelete
      ? [
          {
            id: "delete",
            title: m(msg("Delete message")),
            systemImage: "trash",
            destructive: true,
            on: false,
            group: "danger",
          },
        ]
      : []),
  ];
  const select = (key: string) => {
    if (key == "reply") {
      chat.replyToMessage(messageId);
      return;
    }
    if (key == "unread") {
      if (canMarkUnread) void chat.markUnread(messageId);
      return;
    }
    if (key == "delete") {
      if (canDelete) void chat.deleteMessage(messageId);
      return;
    }
    void chat.apply(
      messageId,
      key == "pin"
        ? { _tag: "pin", pinned: !pinned }
        : { _tag: "reaction", emoji: current == key ? null : key },
    );
  };
  return (
    <View layout={{ minWidth: 30, height: 30, alignItems: "center", justifyContent: "center" }}>
      <Text color={theme.secondary} fontSize={14}>
        {pinned ? "📌" : ""}
        {botReaction ?? ""}
        {current ?? (pinned ? "" : "☺")}
      </Text>
      {chat.canOperate ? (
        <MenuOverlay accessibilityTitle={title} items={items} onSelect={select} />
      ) : null}
    </View>
  );
}
