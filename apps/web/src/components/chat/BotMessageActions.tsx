import { useOpenBotMessage } from "./citationProcedure";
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
import { T, useGT, useMessages } from "gt-react";
import { waitMessages } from "@t3tools/shared/openbotRoutineSchedule";
import { ClockIcon, MailIcon, PinIcon, PinOffIcon, SmilePlusIcon } from "lucide-react";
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

import { useOpenBotEnvironments, useProjectBot } from "../../state/botProjects";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { reportChannelFailure } from "../channels/ChannelDialog";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";

type Action = OpenBotMessageChange["change"];
const BotActions = createContext<{
  state: OpenBotMessageState;
  thread: ScopedThreadRef;
  botId: string;
  hasBot: boolean;
  markUnread: (messageId: MessageId) => void;
  apply: (messageId: MessageId, change: Action, threadId?: ThreadId) => Promise<void>;
  canOperate: boolean;
} | null>(null);

export function BotMessageProvider(props: {
  thread: ScopedThreadRef | null;
  projectId: ProjectId | null;
  open: (id: ThreadId) => void;
  children: ReactNode;
}) {
  if (!props.thread || !props.projectId || isOpenBotWorkThreadId(props.thread.threadId))
    return props.children;
  return (
    <BotScope thread={props.thread} projectId={props.projectId} open={props.open}>
      {props.children}
    </BotScope>
  );
}

function BotScope({
  thread,
  projectId,
  open,
  children,
}: {
  thread: ScopedThreadRef;
  projectId: ProjectId;
  open: (id: ThreadId) => void;
  children: ReactNode;
}) {
  const openBotEnv = useOpenBotEnvironments().find(
    (entry) => entry.environmentId == thread.environmentId,
  );
  const bot = useProjectBot(thread.environmentId, projectId);
  if (!openBotEnv || AsyncResult.isInitial(openBotEnv.bots)) return children;
  const agentId = bot?.id ?? "code";
  return (
    <BotSession key={agentId} thread={thread} botId={agentId} hasBot={bot != null} open={open}>
      {children}
    </BotSession>
  );
}

function BotSession({
  thread,
  botId,
  hasBot,
  open,
  children,
}: {
  thread: ScopedThreadRef;
  botId: string;
  hasBot: boolean;
  open: (id: ThreadId) => void;
  children: ReactNode;
}) {
  const gt = useGT();
  const { threadId, environmentId } = thread;
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const update = useAtomCommand(serverEnvironment.changeOpenBotMessage, { reportFailure: false });
  const snapshot = useAtomValue(
    serverEnvironment.openbotMessageState({ environmentId, input: { botId, threadId } }),
  );
  const state = AsyncResult.getOrElse(snapshot, () => null);
  const jump = useOpenBotMessage();
  const [showPins, setShowPins] = useState(false);
  const changeUnread = useAtomCommand(serverEnvironment.changeOpenBotUnread);

  const markers = useAtomValue(serverEnvironment.openbotUnread({ environmentId, input: {} }));
  const markUnread = async (messageId: MessageId) => {
    await changeUnread({ environmentId, input: { _tag: "unread", botId, threadId, messageId } });
  };

  const jumpTo = (source: ThreadId, messageId: MessageId) => {
    jump({ environmentId, threadId: source, messageId });
  };
  const entered = useRef<string | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Consume the marker once upon entry. A mark made while reading must survive until the next visit.
  useEffect(() => {
    const id = `${environmentId}:${threadId}`;
    if (entered.current == id || markers._tag != "Success" || markers.waiting) return;
    entered.current = id;
    const marker = markers.value.find((item) => item.botId == botId && item.threadId == threadId);
    if (!marker) return;
    jumpTo(threadId, marker.messageId);
    if (canOperate)
      void changeUnread({
        environmentId,
        input: { _tag: "read", botId, threadId, token: marker.token },
      });
  }, [environmentId, threadId, botId, markers, canOperate, changeUnread, jumpTo]);
  const apply = async (messageId: MessageId, change: Action, source = threadId) => {
    if (!canOperate) return;
    const result = await update({
      environmentId,
      input: { botId, threadId: source, messageId, change },
    });
    reportChannelFailure(gt`Could not update the message.`, result);
  };
  return (
    <BotActions
      value={state ? { state, thread, botId, hasBot, canOperate, apply, markUnread } : null}
    >
      {state && state.pins.length ? (
        <div className="flex justify-start border-b px-4 py-1">
          <Popover open={showPins} onOpenChange={setShowPins}>
            <PopoverTrigger render={<Button size="xs" variant="ghost" />}>
              <PinIcon aria-hidden />
              <T>Pinned messages</T> {state.pins.length}
            </PopoverTrigger>
            <PopoverPopup align="start" className="w-80">
              <PopoverTitle>
                <T>Pinned messages</T>
              </PopoverTitle>
              <div className="mt-2 max-h-80 divide-y overflow-y-auto">
                {state.pins.map((pin) => (
                  <div
                    className="flex items-center gap-2 py-2"
                    key={pin.threadId + ":" + pin.messageId}
                  >
                    <button
                      type="button"
                      className="grid min-w-0 flex-1 gap-1 text-left text-sm"
                      onClick={() => {
                        setShowPins(false);
                        jumpTo(pin.threadId, pin.messageId);
                        if (pin.threadId != threadId) open(pin.threadId);
                      }}
                    >
                      <span className="truncate text-xs text-muted-foreground">
                        {pin.threadTitle} · {pin.pinnedBy}
                      </span>
                      <span className="line-clamp-3 wrap-anywhere">{pin.text}</span>
                    </button>
                    {canOperate ? (
                      <Button
                        size="icon-xs"
                        variant="ghost"
                        aria-label={gt`Unpin message`}
                        onClick={() =>
                          void apply(pin.messageId, { _tag: "pin", pinned: false }, pin.threadId)
                        }
                      >
                        <PinOffIcon aria-hidden />
                      </Button>
                    ) : null}
                  </div>
                ))}
              </div>
            </PopoverPopup>
          </Popover>
        </div>
      ) : null}
      {hasBot && state?.waits?.length ? (
        <BotWaits thread={thread} botId={botId} waits={state.waits} canOperate={canOperate} />
      ) : null}
      {hasBot && state?.skillSuggestion && canOperate ? (
        <SkillQuestion
          key={state.skillSuggestion.id}
          thread={thread}
          botId={botId}
          suggestion={state.skillSuggestion}
        />
      ) : null}
      {children}
    </BotActions>
  );
}

function BotWaits({
  thread,
  botId,
  waits,
  canOperate,
}: {
  thread: ScopedThreadRef;
  botId: string;
  waits: NonNullable<OpenBotMessageState["waits"]>;
  canOperate: boolean;
}) {
  const m = useMessages();
  const change = useAtomCommand(serverEnvironment.changeOpenBotChannelRoutine, {
    reportFailure: false,
  });
  const cancel = async (waitId: string) => {
    const result = await change({
      environmentId: thread.environmentId,
      input: { botId, change: { _tag: "cancelWait", waitId } },
    });
    reportChannelFailure(m(waitMessages.failed), result);
  };
  return (
    <div className="flex min-w-0 justify-start border-b px-4 py-1">
      <Popover>
        <PopoverTrigger render={<Button size="xs" variant="ghost" />}>
          <ClockIcon aria-hidden />
          {m(waitMessages.title)} {waits.length}
        </PopoverTrigger>
        <PopoverPopup align="start" className="w-80">
          <PopoverTitle>{m(waitMessages.title)}</PopoverTitle>
          <div className="mt-2 max-h-80 divide-y overflow-y-auto">
            {waits.map((wait) => (
              <div key={wait.id} className="grid gap-1 py-2 text-sm wrap-anywhere">
                <span className="text-xs text-muted-foreground">
                  {m(waitMessages[wait.state])} ·{" "}
                  <time dateTime={wait.openedAt}>{new Date(wait.openedAt).toLocaleString()}</time>
                </span>
                <p>{wait.note}</p>
                <p className="border-l-2 pl-2 text-xs text-muted-foreground">{wait.request}</p>
                {canOperate ? (
                  <div>
                    <Button size="xs" variant="outline" onClick={() => void cancel(wait.id)}>
                      {m(waitMessages.cancel)}
                    </Button>
                  </div>
                ) : null}
              </div>
            ))}
          </div>
        </PopoverPopup>
      </Popover>
    </div>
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
  const gt = useGT();
  const { environmentId } = thread;
  const canRead = useEnvironmentScope(environmentId, AuthFilesystemReadScope);
  const change = useAtomCommand(serverEnvironment.changeOpenBotSkill);
  const [busy, setBusy] = useState(false);
  if (!canRead) return null;
  const decide = async (accept: boolean) => {
    setBusy(true);
    await change({
      environmentId,
      input: { botId, change: { _tag: "decide", suggestionId: suggestion.id, accept } },
    });
    setBusy(false);
  };
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2">
      <div className="min-w-0 flex-1 basis-56 text-sm wrap-anywhere">
        <div className="font-medium">
          {gt`Skill learning`} · {suggestion.name}
        </div>
        <p className="text-xs text-muted-foreground">{suggestion.message}</p>
      </div>
      <div className="flex gap-1.5">
        <Button size="xs" variant="outline" disabled={busy} onClick={() => void decide(false)}>
          {gt`Reject`}
        </Button>
        <Button size="xs" disabled={busy} onClick={() => void decide(true)}>
          {gt`Accept`}
        </Button>
      </div>
    </div>
  );
}

const RoutineCard = lazy(async () => ({
  default: (await import("../channels/ChannelRoutines")).ChannelRoutines,
}));

export function BotRoutineCards({ id }: { id: string }) {
  const chat = use(BotActions);
  if (!chat?.hasBot || !chat.canOperate || !chat.state.routineCards) return null;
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

export function BotMessageActions({ id }: { id: string }) {
  const gt = useGT();
  const chat = use(BotActions);
  const [open, setOpen] = useState(false);
  if (!chat) return null;
  const messageId = MessageId.make(id);
  const pinned = chat.state.pins.some(
    (pin) => pin.threadId == chat.thread.threadId && pin.messageId == messageId,
  );
  const current = chat.state.reactions[messageId];
  const botReaction = chat.state.botReactions[messageId];
  if (!chat.canOperate)
    return pinned || current || botReaction ? (
      <span data-marked="true">
        {pinned ? <PinIcon size={12} /> : null}
        {botReaction}
        {current}
      </span>
    ) : null;
  return (
    <div
      data-marked={pinned || current || botReaction ? "true" : undefined}
      className="flex items-center gap-0.5"
    >
      {botReaction ? <span>{botReaction}</span> : null}
      <Button
        size="icon-xs"
        variant="ghost"
        aria-label={gt`Mark unread`}
        title={gt`Mark unread`}
        onClick={() => chat.markUnread(messageId)}
      >
        <MailIcon aria-hidden />
      </Button>
      <Button
        size="icon-xs"
        variant={pinned ? "secondary" : "ghost"}
        aria-pressed={pinned}
        aria-label={pinned ? gt`Unpin message` : gt`Pin message`}
        onClick={() => void chat.apply(messageId, { _tag: "pin", pinned: !pinned })}
      >
        {pinned ? <PinOffIcon aria-hidden /> : <PinIcon aria-hidden />}
      </Button>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger
          render={<Button size="icon-xs" variant="ghost" aria-label={gt`React to message`} />}
        >
          {current ?? <SmilePlusIcon aria-hidden />}
        </PopoverTrigger>
        <PopoverPopup className="w-fit">
          <PopoverTitle className="sr-only">
            <T>React to message</T>
          </PopoverTitle>
          <div className="grid grid-cols-7 gap-1">
            {OPENBOT_MESSAGE_REACTIONS.map((emoji) => (
              <Button
                key={emoji}
                size="icon-sm"
                variant={current == emoji ? "secondary" : "ghost"}
                aria-pressed={current == emoji}
                onClick={() => {
                  setOpen(false);
                  void chat.apply(messageId, {
                    _tag: "reaction",
                    emoji: current == emoji ? null : emoji,
                  });
                }}
              >
                {emoji}
              </Button>
            ))}
          </div>
        </PopoverPopup>
      </Popover>
    </div>
  );
}
