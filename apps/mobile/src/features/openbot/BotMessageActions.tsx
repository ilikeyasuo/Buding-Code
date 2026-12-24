import { waitMessages } from "@t3tools/shared/openbotRoutineSchedule";
import { resolveThreadListStatus } from "@t3tools/client-runtime/state/thread-status";
import { useIsFocused } from "@react-navigation/native";
import { useAtomValue } from "@effect/atom-react";
import { AuthFilesystemReadScope, AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { MessageId, type ProjectId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  isOpenBotWorkThreadId,
  OPENBOT_MESSAGE_REACTIONS,
  type OpenBotMessageChange,
  type OpenBotMessageState,
} from "@t3tools/contracts/openbot";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { Button } from "../../components/ui/Button";
import {
  createContext,
  lazy,
  Suspense,
  type ReactNode,
  use,
  useState,
  useEffect,
  useRef,
} from "react";
import { botProjects } from "../../state/botProjects";
import { appAtomRegistry } from "../../state/atom-registry";
import { serverEnvironment } from "../../state/server";
import { environmentThreadDetails, environmentThreadShells } from "../../state/threads";
import { syncOpenBotLiveActivity } from "../agent-awareness/openbotLiveActivity";
import { reportOpenBotFailure } from "./openbotHelpers";
import {
  OpenBotContextUsageSheet,
  OpenBotMemoryChangesSheet,
  OpenBotThreadTurnThinkingSheet,
} from "./OpenBotInspectionSheets";
import { OpenBotQueuedMessagesModal, OpenBotSideQuestionModal } from "./OpenBotChannelOverlays";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { msg, useGT, useMessages } from "gt-react-native";
import { Alert, Platform, Pressable, TextInput, View } from "react-native";
import { copyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import { EmptyState } from "../../components/ui/EmptyState";
import { IconButton } from "../../components/ui/IconButton";
import { ListSection } from "../../components/ui/ListSection";
import { Menu } from "../../components/ui/Menu";
import { RowPressable } from "../../components/ui/RowPressable";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { Sheet } from "../../components/ui/Sheet";
import { SheetScrollView } from "../../components/ui/SheetScrollView";
import * as Dialog from "../../components/ui/Dialog";
import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { requestThreadMessageJump } from "../threads/threadMessageJump";
import { useOpenLinkedThread } from "../threads/useOpenLinkedThread";

type Action = OpenBotMessageChange["change"];
const BotActions = createContext<{
  state: OpenBotMessageState;
  deletedMessageIds: ReadonlySet<MessageId>;
  botId: string;
  botName: string;
  thread: ScopedThreadRef;
  markUnread: (messageId: MessageId) => void;
  replyToMessage?: ((text: string) => void) | undefined;
  apply: (messageId: MessageId, change: Action, source?: ThreadId) => Promise<void>;
  deleteMessage: (messageId: MessageId) => void;
  canOperate: boolean;
} | null>(null);

const EMPTY_DELETED_IDS: ReadonlySet<MessageId> = new Set();

export function useDeletedBotMessageIds(): ReadonlySet<MessageId> {
  return use(BotActions)?.deletedMessageIds ?? EMPTY_DELETED_IDS;
}

export function useActiveBotId(): string | null {
  return use(BotActions)?.botId ?? null;
}
type Props = {
  thread: ScopedThreadRef | null;
  projectId: ProjectId | null;
  onReplyToMessage?: ((text: string) => void) | undefined;
  children: ReactNode;
};

export function BotMessageProvider({ thread, projectId, onReplyToMessage, children }: Props) {
  const bot = useAtomValue(botProjects(thread?.environmentId ?? null), (bots) =>
    bots?.find((entry) => entry.projectId == projectId),
  );
  if (!thread || !bot || isOpenBotWorkThreadId(thread.threadId)) return children;
  return (
    <BotSession
      thread={thread}
      botId={bot.id}
      botName={bot.name}
      onReplyToMessage={onReplyToMessage}
    >
      {children}
    </BotSession>
  );
}

function BotSession({
  thread,
  botId,
  botName,
  onReplyToMessage,
  children,
}: {
  thread: ScopedThreadRef;
  botId: string;
  botName: string;
  onReplyToMessage?: ((text: string) => void) | undefined;
  children: ReactNode;
}) {
  const m = useMessages();
  const { threadId, environmentId } = thread;
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const update = useAtomCommand(serverEnvironment.changeOpenBotMessage, { reportFailure: false });
  const state = AsyncResult.getOrElse(
    useAtomValue(
      serverEnvironment.openbotMessageState({ environmentId, input: { botId, threadId } }),
    ),
    () => null,
  );
  const changeUnread = useAtomCommand(serverEnvironment.changeOpenBotUnread);

  const markers = useAtomValue(serverEnvironment.openbotUnread({ environmentId, input: {} }));
  const threadShell = useAtomValue(environmentThreadShells.quietThreadShellAtom(thread));
  const threadStatus = threadShell ? resolveThreadListStatus(threadShell) : null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- syncs Bot DM turn lifecycle updates to iOS Live Activities
  useEffect(() => {
    if (!threadStatus) return;
    if (threadStatus === "approval") {
      void syncOpenBotLiveActivity({
        environmentId,
        kind: "bot",
        targetId: botId,
        targetName: botName,
        botName,
        statusText: m(msg("Waiting for approval")),
        phase: "waiting_for_approval",
      });
    } else if (
      threadStatus === "input" ||
      threadStatus === "action" ||
      threadStatus === "request"
    ) {
      void syncOpenBotLiveActivity({
        environmentId,
        kind: "bot",
        targetId: botId,
        targetName: botName,
        botName,
        statusText: m(msg("Waiting for input")),
        phase: "waiting_for_input",
      });
    } else if (threadStatus === "preparing") {
      void syncOpenBotLiveActivity({
        environmentId,
        kind: "bot",
        targetId: botId,
        targetName: botName,
        botName,
        statusText: m(msg("Starting…")),
        phase: "starting",
      });
    } else if (threadStatus === "working" || threadStatus === "waiting") {
      void syncOpenBotLiveActivity({
        environmentId,
        kind: "bot",
        targetId: botId,
        targetName: botName,
        botName,
        statusText: m(msg("Working…")),
        phase: "running",
      });
    } else if (threadStatus === "failed" || threadStatus === "limited") {
      void syncOpenBotLiveActivity({
        environmentId,
        kind: "bot",
        targetId: botId,
        targetName: botName,
        botName,
        statusText: m(msg("Failed")),
        phase: "failed",
      });
    } else if (threadStatus === "ready") {
      void syncOpenBotLiveActivity({
        environmentId,
        kind: "bot",
        targetId: botId,
        targetName: botName,
        botName,
        statusText: m(msg("Done")),
        phase: "completed",
      });
    }
  }, [environmentId, botId, botName, threadStatus, m]);
  const markUnread = async (messageId: MessageId) => {
    await changeUnread({ environmentId, input: { _tag: "unread", botId, threadId, messageId } });
  };
  const focused = useIsFocused();
  const entered = useRef<string | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Consume the marker once upon entry. A mark made while reading must survive until the next visit.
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
    requestThreadMessageJump(scopedThreadKey(thread), marker.messageId);
    if (canOperate) {
      const detail = appAtomRegistry.get(environmentThreadDetails.threadAtom(thread));
      const deletedIds = new Set<MessageId>(state?.deletedMessageIds ?? []);
      const latestVisibleMessage = detail?.projection.messages
        .filter((entry) => !deletedIds.has(entry.id))
        .at(-1);
      const lastReadMessageId = latestVisibleMessage?.id ?? marker.messageId;
      void changeUnread({
        environmentId,
        input: { _tag: "read", botId, threadId, token: marker.token, lastReadMessageId },
      });
    }
  }, [environmentId, threadId, botId, markers, canOperate, changeUnread, thread, focused, state]);
  const apply = async (messageId: MessageId, change: Action, source = threadId) => {
    if (!canOperate) return;
    const result = await update({
      environmentId,
      input: { botId, threadId: source, messageId, change },
    });
    reportOpenBotFailure(m(msg("Could not update the message.")), result);
  };
  const deleteMessage = (messageId: MessageId) => {
    if (!canOperate) return;
    void Dialog.confirm({
      title: m(msg("Delete this message?")),
      message: m(
        msg("This removes the message for everyone in this chat. Bots can still remember it."),
      ),
      confirmText: m(msg("Delete message")),
      destructive: true,
      onConfirm: async () => {
        const result = await update({
          environmentId,
          input: { botId, threadId, messageId, change: { _tag: "delete" } },
        });
        reportOpenBotFailure(m(msg("Could not delete the message.")), result);
      },
    });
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
              replyToMessage: onReplyToMessage,
            }
          : null
      }
    >
      {children}
    </BotActions>
  );
}

export function BotWaits() {
  const chat = use(BotActions);
  const m = useMessages();
  const change = useAtomCommand(serverEnvironment.changeOpenBotChannelRoutine, {
    reportFailure: false,
  });
  const waits = chat?.state.waits;
  if (!chat || !waits?.length) return null;
  const title = m(waitMessages.title);
  const cancel = async (waitId: string) => {
    if (!chat.canOperate) return;
    const input = { botId: chat.botId, change: { _tag: "cancelWait" as const, waitId } };
    const outcome = await change({ environmentId: chat.thread.environmentId, input });
    reportOpenBotFailure(m(waitMessages.failed), outcome);
  };
  const select = (id: string) => {
    const wait = waits.find((wait) => wait.id == id);
    if (!wait) return;
    Alert.alert(wait.note, wait.request, [
      { text: m(msg("Cancel")), style: "cancel" },
      ...(chat.canOperate
        ? [{ text: m(waitMessages.cancel), onPress: () => void cancel(id) }]
        : []),
    ]);
  };
  return (
    <Menu
      accessible
      accessibilityRole="button"
      accessibilityLabel={title}
      actions={waits.map((wait) => ({
        id: wait.id,
        title: wait.note,
        subtitle: m(waitMessages[wait.state]),
      }))}
      onPressAction={({ nativeEvent }) => select(nativeEvent.event)}
    >
      <View className="flex-row items-center gap-2 px-4 py-2">
        <SymbolView name="clock" size={14} tintColorClassName="accent-foreground-muted" />
        <Text className="text-sm text-foreground-muted">
          {title} ({waits.length})
        </Text>
      </View>
    </Menu>
  );
}

export function BotSkillQuestion() {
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
  const change = useAtomCommand(serverEnvironment.changeOpenBotSkill, { reportFailure: false });
  const [busy, setBusy] = useState(false);
  if (!canRead) return null;
  const decide = async (accept: boolean) => {
    setBusy(true);
    const result = await change({
      environmentId,
      input: { botId, change: { _tag: "decide", suggestionId: suggestion.id, accept } },
    });
    reportOpenBotFailure(m(msg("Could not update skill")), result);
    setBusy(false);
  };
  return (
    <View className="gap-1 px-4 py-2">
      <Text numberOfLines={1} className="text-sm font-medium text-foreground">
        {m(msg("Skill learning"))} · {suggestion.name}
      </Text>
      <Text className="text-xs text-foreground-muted">{suggestion.message}</Text>
      <View className="flex-row gap-1.5">
        <Button
          size="compact"
          tone="secondary"
          label={m(msg("Reject"))}
          disabled={busy}
          onPress={() => void decide(false)}
        />
        <Button
          size="compact"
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

export function BotThreadBanners({ topInset = 0 }: { readonly topInset?: number }) {
  const chat = use(BotActions);
  const gt = useGT();
  const canRead = useEnvironmentScope(chat?.thread.environmentId ?? null, AuthFilesystemReadScope);
  const queuedCount = useAtomValue(
    chat ? environmentThreadDetails.queuedCountAtom(chat.thread) : EMPTY_QUEUED_COUNT_ATOM,
  );
  const [sideQuestionOpen, setSideQuestionOpen] = useState(false);
  const [queueOpen, setQueueOpen] = useState(false);
  const [thinkingOpen, setThinkingOpen] = useState(false);
  const [memoryChangesOpen, setMemoryChangesOpen] = useState(false);
  const [contextUsageOpen, setContextUsageOpen] = useState(false);
  const hasSkillQuestion = Boolean(chat?.canOperate && canRead && chat.state.skillSuggestion);
  const hasWaits = Boolean(chat?.state.waits?.length);
  const hasPins = Boolean(chat?.state.pins.length);
  const hasQuickTools = Boolean(chat);
  if (!hasSkillQuestion && !hasWaits && !hasPins && !hasQuickTools) return null;
  const agents = chat ? [{ id: chat.botId, name: chat.botName }] : [];
  return (
    <View
      style={topInset > 0 ? { paddingTop: topInset } : undefined}
      className={
        Platform.OS === "android"
          ? "border-b border-border-subtle bg-thread-canvas"
          : "border-b border-border-subtle bg-screen"
      }
    >
      <BotSkillQuestion />
      {hasWaits || hasPins || hasQuickTools ? (
        <View
          className={
            hasSkillQuestion
              ? "flex-row flex-wrap items-center gap-1 border-t border-border-subtle px-2 py-1"
              : "flex-row flex-wrap items-center gap-1 px-2 py-1"
          }
        >
          <BotWaits />
          <BotPins />
          {hasQuickTools && chat ? (
            <>
              <Button
                size="compact"
                tone="secondary"
                label={gt`Thinking`}
                onPress={() => setThinkingOpen(true)}
              />
              <Button
                size="compact"
                tone="secondary"
                label={gt`Memory`}
                onPress={() => setMemoryChangesOpen(true)}
              />
              <Button
                size="compact"
                tone="secondary"
                label={gt`Context`}
                onPress={() => setContextUsageOpen(true)}
              />
              {chat.canOperate ? (
                <>
                  <Button
                    size="compact"
                    tone="secondary"
                    label={gt`Side question`}
                    onPress={() => setSideQuestionOpen(true)}
                  />
                  {queuedCount > 0 ? (
                    <Button
                      size="compact"
                      tone="secondary"
                      label={gt`Queue (${{ count: queuedCount }})`}
                      onPress={() => setQueueOpen(true)}
                    />
                  ) : null}
                </>
              ) : null}
              <OpenBotThreadTurnThinkingSheet
                visible={thinkingOpen}
                onClose={() => setThinkingOpen(false)}
                threadRef={chat.thread}
                botName={chat.botName}
              />
              <OpenBotMemoryChangesSheet
                visible={memoryChangesOpen}
                onClose={() => setMemoryChangesOpen(false)}
                environmentId={chat.thread.environmentId}
                target={{ kind: "bot", botId: chat.botId, botName: chat.botName }}
              />
              <OpenBotContextUsageSheet
                visible={contextUsageOpen}
                onClose={() => setContextUsageOpen(false)}
                environmentId={chat.thread.environmentId}
                agents={agents}
              />
              <OpenBotSideQuestionModal
                visible={sideQuestionOpen}
                onClose={() => setSideQuestionOpen(false)}
                environmentId={chat.thread.environmentId}
                agents={agents}
                threadId={chat.thread.threadId}
              />
              <OpenBotQueuedMessagesModal
                visible={queueOpen}
                onClose={() => setQueueOpen(false)}
                environmentId={chat.thread.environmentId}
                agents={agents}
                tasks={[]}
                waits={[]}
                nameOf={() => chat.botName}
                stopping={false}
                onStopTask={() => {}}
              />
            </>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

type PinnedMessagesScopeFilter = "current" | "all";

export function BotPins() {
  const chat = use(BotActions);
  const gt = useGT();
  const openLinkedThread = useOpenLinkedThread();
  const [open, setOpen] = useState(false);
  const [scope, setScope] = useState<PinnedMessagesScopeFilter>("current");
  const [query, setQuery] = useState("");
  const allPins = chat?.state.pins ?? [];
  if (!chat || !allPins.length) return null;
  const currentPins = allPins.filter((pin) => pin.threadId === chat.thread.threadId);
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
  const title = gt`Pinned messages`;
  const triggerLabel =
    currentPins.length > 0 ? gt`Pinned messages (${{ count: currentPins.length }})` : title;
  const jumpToPin = (pin: OpenBotMessageState["pins"][number]) => {
    setOpen(false);
    const ref = { environmentId: chat.thread.environmentId, threadId: pin.threadId };
    requestThreadMessageJump(scopedThreadKey(ref), pin.messageId);
    if (pin.threadId !== chat.thread.threadId) openLinkedThread(ref);
  };
  return (
    <>
      <Pressable
        accessible
        accessibilityRole="button"
        accessibilityLabel={triggerLabel}
        onPress={() => {
          setScope("current");
          setOpen(true);
        }}
        className="flex-row items-center gap-2 px-4 py-2 active:opacity-70"
      >
        <SymbolView name="pin" size={14} tintColorClassName="accent-foreground-muted" />
        <Text className="text-sm text-foreground-muted">{triggerLabel}</Text>
      </Pressable>
      {open ? (
        <Sheet title={title} onClose={() => setOpen(false)}>
          <SheetScrollView
            contentContainerStyle={{
              paddingHorizontal: 20,
              paddingTop: 12,
              gap: 16,
            }}
          >
            <SegmentedControl
              role="tab"
              options={[
                {
                  value: "current" as const,
                  label:
                    currentPins.length > 0
                      ? gt`Current chat (${{ count: currentPins.length }})`
                      : gt`Current chat`,
                },
                {
                  value: "all" as const,
                  label: allPins.length > 0 ? gt`All (${{ count: allPins.length }})` : gt`All`,
                },
              ]}
              selected={scope}
              onSelect={setScope}
            />
            {scopedPins.length > 2 ? (
              <TextInput
                accessibilityLabel={gt`Filter pinned messages`}
                placeholder={gt`Filter pinned messages…`}
                value={query}
                onChangeText={setQuery}
                autoCapitalize="none"
                autoCorrect={false}
                className="min-h-10 rounded-xl border border-border-subtle bg-screen px-3 py-2 text-sm text-foreground"
              />
            ) : null}
            {visiblePins.length === 0 ? (
              <EmptyState
                variant="plain"
                title={
                  scope === "current" ? gt`No pinned messages in this chat` : gt`No pinned messages`
                }
                detail={gt`Pin important messages to find them quickly here.`}
              />
            ) : (
              <ListSection>
                {visiblePins.map((pin, index) => {
                  const authorLabel =
                    pin.author === "user"
                      ? gt({ context: "author of the user's own message" })`You`
                      : chat.botName || gt`Bot`;
                  const meta = [authorLabel, scope === "all" ? pin.threadTitle : null, pin.pinnedBy]
                    .filter((part): part is string => Boolean(part))
                    .join(" · ");
                  return (
                    <View key={`${pin.threadId}:${pin.messageId}`}>
                      {index > 0 ? <View className="ml-4 h-hairline bg-border-subtle" /> : null}
                      <View className="flex-row items-center bg-grouped-card pr-2">
                        <RowPressable
                          accessibilityRole="button"
                          accessibilityLabel={[meta, pin.text].filter(Boolean).join(", ")}
                          className="min-w-0 flex-1 px-4 py-3"
                          onPress={() => jumpToPin(pin)}
                        >
                          {meta ? (
                            <Text
                              numberOfLines={1}
                              textRole="footnote"
                              className="text-foreground-muted"
                            >
                              {meta}
                            </Text>
                          ) : null}
                          <Text
                            numberOfLines={3}
                            textRole="body"
                            className="mt-0.5 text-foreground"
                          >
                            {pin.text}
                          </Text>
                        </RowPressable>
                        <IconButton
                          accessibilityLabel={gt`Copy message`}
                          icon="doc.on.doc"
                          tintColorClassName="accent-foreground-muted"
                          onPress={() => void copyTextWithHaptic(pin.text)}
                        />
                        {chat.canOperate ? (
                          <IconButton
                            accessibilityLabel={gt`Unpin message`}
                            icon="pin.slash"
                            tintColorClassName="accent-foreground-muted"
                            onPress={() =>
                              void chat.apply(
                                pin.messageId,
                                { _tag: "pin", pinned: false },
                                pin.threadId,
                              )
                            }
                          />
                        ) : null}
                      </View>
                    </View>
                  );
                })}
              </ListSection>
            )}
          </SheetScrollView>
        </Sheet>
      ) : null}
    </>
  );
}

const RoutineCard = lazy(async () => ({
  default: (await import("./OpenBotChannelRoutines")).ChannelRoutinesSection,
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
  text,
  canMarkUnread = false,
  canDelete = true,
}: {
  readonly id: string;
  readonly text?: string | undefined;
  readonly canMarkUnread?: boolean;
  readonly canDelete?: boolean;
}) {
  const chat = use(BotActions);
  const m = useMessages();

  if (!chat) return null;
  const messageId = MessageId.make(id);
  const pinned = chat.state.pins.some(
    (pin) => pin.threadId == chat.thread.threadId && pin.messageId == messageId,
  );
  const current = chat.state.reactions[messageId];
  const botReaction = chat.state.botReactions[messageId];
  if (!chat.canOperate && !current && !pinned && !botReaction) return null;
  const title = m(msg("Message actions"));
  const replyText = text?.trim() ?? "";
  const canReply = Boolean(chat.replyToMessage && replyText.length > 0);
  const items = [
    ...(canReply
      ? [{ id: "reply", title: m(msg("Reply")), image: "arrowshape.turn.up.left" }]
      : []),
    ...(canMarkUnread ? [{ id: "unread", title: m(msg("Mark unread")), image: "envelope" }] : []),
    { id: "pin", title: pinned ? m(msg("Unpin message")) : m(msg("Pin message")), image: "pin" },
    ...OPENBOT_MESSAGE_REACTIONS.map((emoji) => ({
      id: emoji,
      title: emoji,
      state: emoji == current ? ("on" as const) : ("off" as const),
    })),
    ...(canDelete
      ? [
          {
            id: "delete",
            title: m(msg("Delete message")),
            image: "trash",
            attributes: { destructive: true },
          },
        ]
      : []),
  ];
  const select = (key: string) => {
    if (key == "reply") {
      if (canReply) chat.replyToMessage?.(replyText);
      return;
    }
    if (key == "unread") {
      if (canMarkUnread) chat.markUnread(messageId);
      return;
    }
    if (key == "delete") {
      if (canDelete) chat.deleteMessage(messageId);
      return;
    }
    void chat.apply(
      messageId,
      key == "pin"
        ? { _tag: "pin", pinned: !pinned }
        : { _tag: "reaction", emoji: current == key ? null : key },
    );
  };
  const icon = (
    <View className="h-8 min-w-8 flex-row items-center justify-center">
      {pinned ? (
        <SymbolView name="pin" size={14} tintColorClassName="accent-foreground-muted" />
      ) : null}
      {botReaction ? <Text>{botReaction}</Text> : null}
      {current ? (
        <Text>{current}</Text>
      ) : !pinned ? (
        <SymbolView name="face.smiling" size={16} tintColorClassName="accent-foreground-muted" />
      ) : null}
    </View>
  );
  return chat.canOperate ? (
    <Menu
      accessible
      accessibilityRole="button"
      accessibilityLabel={title}
      actions={items}
      onPressAction={({ nativeEvent }) => select(nativeEvent.event)}
    >
      {icon}
    </Menu>
  ) : (
    icon
  );
}
