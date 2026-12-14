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
import { createContext, type ReactNode, use, useState } from "react";
import { botProjects } from "../../state/botProjects";
import { serverEnvironment } from "../../state/server";
import { reportOpenBotFailure } from "./openbotHelpers";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { msg, useMessages } from "gt-react-native";
import { View } from "react-native";
import { Menu } from "../../components/ui/Menu";
import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { requestThreadMessageJump } from "../threads/threadMessageJump";
import { useOpenLinkedThread } from "../threads/useOpenLinkedThread";

type Action = OpenBotMessageChange["change"];
const BotActions = createContext<{
  state: OpenBotMessageState;
  botId: string;
  thread: ScopedThreadRef;
  apply: (messageId: MessageId, change: Action, source?: ThreadId) => Promise<void>;
  canOperate: boolean;
} | null>(null);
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
  const apply = async (messageId: MessageId, change: Action, source = threadId) => {
    if (!canOperate) return;
    const result = await update({
      environmentId,
      input: { botId, threadId: source, messageId, change },
    });
    reportOpenBotFailure(m(msg("Could not update the message.")), result);
  };
  return (
    <BotActions value={state ? { state, thread, botId, apply, canOperate } : null}>
      {children}
    </BotActions>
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

export function BotMessageActions({ id }: { id: string }) {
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
    { id: "pin", title: pinned ? m(msg("Unpin message")) : m(msg("Pin message")), image: "pin" },
    ...OPENBOT_MESSAGE_REACTIONS.map((emoji) => ({
      id: emoji,
      title: emoji,
      state: emoji == current ? ("on" as const) : ("off" as const),
    })),
  ];
  const select = (key: string) =>
    void chat.apply(
      messageId,
      key == "pin"
        ? { _tag: "pin", pinned: !pinned }
        : { _tag: "reaction", emoji: current == key ? null : key },
    );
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
