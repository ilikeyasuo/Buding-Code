import { waitMessages } from "@t3tools/shared/openbotRoutineSchedule";
import { useIsFocused } from "@react-navigation/native";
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
import { environmentThreadDetails } from "../../state/threads";
import { reportOpenBotFailure } from "./openbotHelpers";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { msg, useMessages } from "gt-react-native";
import { Alert, View } from "react-native";
import { Menu } from "../../components/ui/Menu";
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
  thread: ScopedThreadRef;
  markUnread: (messageId: MessageId) => void;
  apply: (messageId: MessageId, change: Action, source?: ThreadId) => Promise<void>;
  deleteMessage: (messageId: MessageId) => void;
  canOperate: boolean;
} | null>(null);

const EMPTY_DELETED_IDS: ReadonlySet<MessageId> = new Set();

export function useDeletedBotMessageIds(): ReadonlySet<MessageId> {
  return use(BotActions)?.deletedMessageIds ?? EMPTY_DELETED_IDS;
}
type Props = { thread: ScopedThreadRef | null; projectId: ProjectId | null; children: ReactNode };

export function BotMessageProvider({ thread, projectId, children }: Props) {
  const botId = useAtomValue(
    botProjects(thread?.environmentId ?? null),
    (bots) => bots?.find((bot) => bot.projectId == projectId)?.id,
  );
  if (!thread || !botId || isOpenBotWorkThreadId(thread.threadId)) return children;
  return (
    <BotSession thread={thread} botId={botId}>
      {children}
    </BotSession>
  );
}

function BotSession({
  thread,
  botId,
  children,
}: {
  thread: ScopedThreadRef;
  botId: string;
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
    <View className="gap-1 border-b border-border-subtle px-4 py-2">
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

export function BotPins() {
  const chat = use(BotActions);
  const m = useMessages();
  const open = useOpenLinkedThread();
  if (!chat?.state.pins.length) return null;
  const pins = chat.state.pins;
  const title = m(msg("Pinned messages"));
  const select = (id: string) => {
    const [index, action] = id.split("/");
    const pin = pins[Number(index)];
    if (!pin) return;
    if (action == "unpin") {
      void chat.apply(pin.messageId, { _tag: "pin", pinned: false }, pin.threadId);
      return;
    }
    const ref = { environmentId: chat.thread.environmentId, threadId: pin.threadId };
    requestThreadMessageJump(scopedThreadKey(ref), pin.messageId);
    if (pin.threadId != chat.thread.threadId) open(ref);
  };
  return (
    <Menu
      accessible
      accessibilityRole="button"
      accessibilityLabel={title}
      actions={pins.map((pin, i) => ({
        id: String(i),
        title: pin.text,
        subtitle: pin.threadTitle,
        ...(chat.canOperate
          ? {
              subactions: [
                { id: i + "/jump", title: m(msg("Go to message")) },
                { id: i + "/unpin", title: m(msg("Unpin message")), image: "pin.slash" },
              ],
            }
          : {}),
      }))}
      onPressAction={({ nativeEvent }) => select(nativeEvent.event)}
    >
      <View className="flex-row items-center gap-2 px-4 py-2">
        <SymbolView name="pin" size={14} tintColorClassName="accent-foreground-muted" />
        <Text className="text-sm text-foreground-muted">
          {title} ({pins.length})
        </Text>
      </View>
    </Menu>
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
  canMarkUnread = false,
  canDelete = true,
}: {
  readonly id: string;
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
  const items = [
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
