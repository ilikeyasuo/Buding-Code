import { waitMessages } from "@t3tools/shared/openbotRoutineSchedule";
import { useAtomValue } from "@effect/atom-react";
import {
  AuthFilesystemReadScope,
  AuthOrchestrationOperateScope,
  isOpenBotWorkThreadId,
  MessageId,
  OPENBOT_MESSAGE_REACTIONS,
  type OpenBotMessageChange,
  type OpenBotMessageState,
  type ProjectId,
  type ScopedThreadRef,
  type ThreadId,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { msg } from "gt-i18n";
import { Button } from "../../ui/Button.tsx";
import { useIsFocused } from "../../lib/screenState.ts";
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
import { botProjects } from "../../state/botProjects.ts";
import { serverEnvironment } from "../../state/server.ts";
import { reportOpenBotFailure } from "./openbotHelpers.ts";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { Text, View } from "nitro-ui-renderer";
import { useMessages } from "../../i18n/messages.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { useEnvironmentScope } from "../../state/server.ts";
import { environmentThreadDetails } from "../../state/threads.ts";
import { MenuOverlay } from "../../ui/MenuButton.tsx";
import { confirmAlert, showAlert } from "../../ui/uikit.ts";
import { useTheme } from "../../ui/theme.ts";

type Action = OpenBotMessageChange["change"];
const BotActions = createContext<{
  state: OpenBotMessageState;
  deletedMessageIds: ReadonlySet<MessageId>;
  botId: string;
  thread: ScopedThreadRef;
  markUnread: (messageId: MessageId) => void;
  apply: (messageId: MessageId, change: Action, source?: ThreadId) => Promise<void>;
  deleteMessage: (messageId: MessageId) => Promise<void>;
  canOperate: boolean;
} | null>(null);

export function useIsBotMessageDeleted(id: string | null): boolean {
  const chat = use(BotActions);
  if (!chat || id === null) return false;
  return chat.deletedMessageIds.has(MessageId.make(id));
}
type Props = {
  onUnread: (id: MessageId) => void;
  thread: ScopedThreadRef | null;
  projectId: ProjectId | null;
  children: ReactNode;
};

export function BotMessageProvider({ thread, projectId, children, onUnread }: Props) {
  const botId = useAtomValue(
    botProjects(thread?.environmentId ?? null),
    (bots) => bots?.find((bot) => bot.projectId == projectId)?.id,
  );
  if (!thread || !botId || isOpenBotWorkThreadId(thread.threadId)) return children;
  return (
    <BotSession thread={thread} botId={botId} onUnread={onUnread}>
      {children}
    </BotSession>
  );
}

function BotSession({
  onUnread,
  thread,
  botId,
  children,
}: {
  onUnread: (id: MessageId) => void;
  thread: ScopedThreadRef;
  botId: string;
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
              apply,
              deleteMessage,
              canOperate,
              markUnread,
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
    <View layout={{ padding: 8 }}>
      <Text color={theme.secondary} fontSize={13}>
        {title} ({String(waits.length)})
      </Text>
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
    <View layout={{ gap: 4, paddingHorizontal: 14, paddingVertical: 8 }}>
      <Text fontSize={14} color={theme.primaryText} numberOfLines={1}>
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

export function BotPins({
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
  const title = m(msg("Pinned messages"));
  const select = async (id: string) => {
    const pin = pins[Number(id)];
    if (!pin) return;
    const options = [{ title: m(msg("Cancel")), style: "cancel" as const }];
    const other = pin.threadId != chat.thread.threadId;
    const canJumpHere = !other && onJump !== undefined;
    const primaryLabel = other ? m(msg("Open thread")) : m(msg("Go to message"));
    const hasPrimary = other || canJumpHere;
    const index = await showAlert(pin.threadTitle, pin.text, [
      ...options,
      ...(hasPrimary ? [{ title: primaryLabel }] : []),
      ...(chat.canOperate ? [{ title: m(msg("Unpin message")) }] : []),
    ]);
    if (index == 1 && hasPrimary) {
      if (other) {
        requestBotPinJump(chat.thread.environmentId, pin.threadId, pin.messageId);
        open(pin.threadId);
      } else {
        onJump?.(pin.messageId);
      }
    } else if (index == (hasPrimary ? 2 : 1) && chat.canOperate) {
      await chat.apply(pin.messageId, { _tag: "pin", pinned: false }, pin.threadId);
    }
  };
  return (
    <View layout={{ padding: 8 }}>
      <Text color={theme.secondary} fontSize={13}>
        📌 {title} ({String(pins.length)})
      </Text>
      <MenuOverlay
        accessibilityTitle={title}
        items={pins.map((pin, i) => ({
          id: String(i),
          title: pin.text,
          subtitle: pin.threadTitle,
          on: false,
          group: "pins",
        }))}
        onSelect={(id) => void select(id)}
      />
    </View>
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
