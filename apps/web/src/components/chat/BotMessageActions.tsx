import { useOpenBotMessage } from "./citationProcedure";
import { useAtomValue } from "@effect/atom-react";
import {
  AuthFilesystemReadScope,
  AuthOrchestrationOperateScope,
  isOpenBotWorkThreadId,
  MessageId,
  OPENBOT_CHANNEL_MESSAGE_MAX_LENGTH,
  OPENBOT_MESSAGE_REACTIONS,
  type EnvironmentId,
  type OpenBotBot,
  type OpenBotChannelSummary,
  type OpenBotMessageChange,
  type OpenBotMessageState,
  type ProjectId,
  type ScopedThreadRef,
  type ThreadId,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { T, useGT, useMessages, Var } from "gt-react";
import { waitMessages } from "@t3tools/shared/openbotRoutineSchedule";
import {
  ClockIcon,
  HashIcon,
  MailIcon,
  PinIcon,
  PinOffIcon,
  SmilePlusIcon,
  Trash2Icon,
} from "lucide-react";
import {
  createContext,
  lazy,
  Suspense,
  type ReactNode,
  use,
  useEffect,
  useRef,
  useState,
} from "react";

import { cn } from "~/lib/utils";
import { requestConfirmDialog } from "../../confirmDialog";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { useOpenBotEnvironments, useProjectBot } from "../../state/botProjects";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { environmentThreadDetails } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { ChannelAvatar } from "../channels/ChannelAvatar";
import { reportChannelFailure } from "../channels/ChannelDialog";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";
import { toastManager } from "../ui/toast";
import { ToggleGroup, ToggleGroupItem } from "../ui/toggle-group";

type Action = OpenBotMessageChange["change"];

const BotActions = createContext<{
  state: OpenBotMessageState;
  deletedMessageIds: ReadonlySet<MessageId>;
  thread: ScopedThreadRef;
  botId: string;
  hasBot: boolean;
  canOperate: boolean;
  canSendToChannel: boolean;
  channels: ReadonlyArray<OpenBotChannelSummary>;
  markUnread: (messageId: MessageId) => void;
  apply: (messageId: MessageId, change: Action, threadId?: ThreadId) => Promise<void>;
  deleteMessage: (messageId: MessageId) => Promise<void>;
  openSendToChannel: (text: string) => void;
} | null>(null);

export function useIsBotMessageDeleted(id: string): boolean {
  const chat = use(BotActions);
  if (!chat) return false;
  return chat.deletedMessageIds.has(MessageId.make(id));
}

export function BotMessageProvider(props: {
  thread: ScopedThreadRef | null;
  projectId: ProjectId | null;
  open?: (id: ThreadId) => void;
  children: ReactNode;
}) {
  if (!props.thread || !props.projectId || isOpenBotWorkThreadId(props.thread.threadId))
    return props.children;
  return (
    <BotScope thread={props.thread} projectId={props.projectId}>
      {props.children}
    </BotScope>
  );
}

function BotScope({
  thread,
  projectId,
  children,
}: {
  thread: ScopedThreadRef;
  projectId: ProjectId;
  children: ReactNode;
}) {
  const openBotEnv = useOpenBotEnvironments().find(
    (entry) => entry.environmentId == thread.environmentId,
  );
  const bot = useProjectBot(thread.environmentId, projectId);
  if (!openBotEnv || AsyncResult.isInitial(openBotEnv.bots)) return children;
  const agentId = bot?.id ?? "code";
  const bots = AsyncResult.getOrElse(openBotEnv.bots, () => null)?.bots ?? [];
  const channels =
    AsyncResult.getOrElse(openBotEnv.channels, () => null)?.channels.filter(
      (channel) => !channel.archived,
    ) ?? [];
  return (
    <BotSession
      key={agentId}
      thread={thread}
      botId={agentId}
      hasBot={bot != null}
      bots={bots}
      channels={channels}
    >
      {children}
    </BotSession>
  );
}

function BotSession({
  thread,
  botId,
  hasBot,
  bots,
  channels,
  children,
}: {
  thread: ScopedThreadRef;
  botId: string;
  hasBot: boolean;
  bots: ReadonlyArray<OpenBotBot>;
  channels: ReadonlyArray<OpenBotChannelSummary>;
  children: ReactNode;
}) {
  const gt = useGT();
  const { threadId, environmentId } = thread;
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const canSendChannelMessage = useAtomValue(
    serverEnvironment.sendOpenBotChannelMessage.permissionAtom(environmentId),
  );
  const canSendToChannel = canOperate && canSendChannelMessage;
  const update = useAtomCommand(serverEnvironment.changeOpenBotMessage, { reportFailure: false });
  const snapshot = useAtomValue(
    serverEnvironment.openbotMessageState({ environmentId, input: { botId, threadId } }),
  );
  const state = AsyncResult.getOrElse(snapshot, () => null);
  const jump = useOpenBotMessage();
  const changeUnread = useAtomCommand(serverEnvironment.changeOpenBotUnread);
  const [forwardText, setForwardText] = useState<string | null>(null);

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
    if (canOperate) {
      const detail = appAtomRegistry.get(environmentThreadDetails.threadAtom(thread));
      const deletedIds = new Set<MessageId>(state?.deletedMessageIds ?? []);
      const latestVisibleMessage = detail?.projection.messages
        .filter((msg) => !deletedIds.has(msg.id))
        .at(-1);
      const lastReadMessageId = latestVisibleMessage?.id ?? marker.messageId;
      void changeUnread({
        environmentId,
        input: { _tag: "read", botId, threadId, token: marker.token, lastReadMessageId },
      });
    }
  }, [environmentId, threadId, botId, markers, canOperate, changeUnread, jumpTo, state, thread]);

  const apply = async (messageId: MessageId, change: Action, source = threadId) => {
    if (!canOperate) return;
    const result = await update({
      environmentId,
      input: { botId, threadId: source, messageId, change },
    });
    reportChannelFailure(gt`Could not update the message.`, result);
  };

  const deleteMessage = async (messageId: MessageId) => {
    if (!canOperate) return;
    const message = `${gt`Delete this message?`}\n${gt`This removes the message for everyone in this chat. Bots can still remember it.`}`;
    const confirmed =
      (await requestConfirmDialog(message, { variant: "destructive", initialFocus: "cancel" })) ??
      window.confirm(message);
    if (!confirmed) return;
    const result = await update({
      environmentId,
      input: { botId, threadId, messageId, change: { _tag: "delete" } },
    });
    reportChannelFailure(gt`Could not delete the message.`, result);
  };

  const openSendToChannel = (text: string) => {
    if (!canSendToChannel || channels.length === 0) return;
    setForwardText(text);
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
              hasBot,
              canOperate,
              canSendToChannel,
              channels,
              apply,
              deleteMessage,
              markUnread,
              openSendToChannel,
            }
          : null
      }
    >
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
      {forwardText !== null ? (
        <SendToChannelDialog
          environmentId={environmentId}
          bots={bots}
          channels={channels}
          text={forwardText}
          onClose={() => setForwardText(null)}
        />
      ) : null}
    </BotActions>
  );
}

/** Persistent header control for pinned messages so pins never shift the timeline layout. */
export function BotPinnedMessagesButton(props: {
  readonly thread: ScopedThreadRef | null;
  readonly projectId: ProjectId | null;
  readonly onOpenThread: (threadId: ThreadId) => void;
}) {
  if (!props.thread || !props.projectId || isOpenBotWorkThreadId(props.thread.threadId)) {
    return null;
  }
  return (
    <BotPinnedMessagesScope
      thread={props.thread}
      projectId={props.projectId}
      onOpenThread={props.onOpenThread}
    />
  );
}

function BotPinnedMessagesScope({
  thread,
  projectId,
  onOpenThread,
}: {
  readonly thread: ScopedThreadRef;
  readonly projectId: ProjectId;
  readonly onOpenThread: (threadId: ThreadId) => void;
}) {
  const openBotEnv = useOpenBotEnvironments().find(
    (entry) => entry.environmentId == thread.environmentId,
  );
  const bot = useProjectBot(thread.environmentId, projectId);
  if (!openBotEnv || AsyncResult.isInitial(openBotEnv.bots)) return null;
  const botId = bot?.id ?? "code";
  return (
    <BotPinnedMessagesPopover
      key={`${thread.environmentId}:${botId}:${thread.threadId}`}
      thread={thread}
      botId={botId}
      botName={bot?.name ?? null}
      hasBot={bot != null}
      onOpenThread={onOpenThread}
    />
  );
}

type PinnedMessagesScopeFilter = "current" | "all";

function BotPinnedMessagesPopover({
  thread,
  botId,
  botName,
  hasBot,
  onOpenThread,
}: {
  readonly thread: ScopedThreadRef;
  readonly botId: string;
  readonly botName: string | null;
  readonly hasBot: boolean;
  readonly onOpenThread: (threadId: ThreadId) => void;
}) {
  const gt = useGT();
  const { environmentId, threadId } = thread;
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const update = useAtomCommand(serverEnvironment.changeOpenBotMessage, { reportFailure: false });
  const snapshot = useAtomValue(
    serverEnvironment.openbotMessageState({ environmentId, input: { botId, threadId } }),
  );
  const state = AsyncResult.getOrElse(snapshot, () => null);
  const jump = useOpenBotMessage();
  const [open, setOpen] = useState(false);
  const [scope, setScope] = useState<PinnedMessagesScopeFilter>("current");

  const allPins = state?.pins ?? [];
  const currentPins = allPins.filter((pin) => pin.threadId === threadId);
  if (!hasBot && allPins.length === 0) return null;

  const visiblePins = scope === "current" ? currentPins : allPins;

  const unpin = async (messageId: MessageId, sourceThreadId: ThreadId) => {
    if (!canOperate) return;
    const result = await update({
      environmentId,
      input: { botId, threadId: sourceThreadId, messageId, change: { _tag: "pin", pinned: false } },
    });
    reportChannelFailure(gt`Could not update the message.`, result);
  };

  return (
    <Popover
      open={open}
      onOpenChange={(nextOpen) => {
        setOpen(nextOpen);
        if (nextOpen) {
          setScope("current");
        }
      }}
    >
      <PopoverTrigger
        render={
          <Button
            type="button"
            size={currentPins.length > 0 ? "xs" : "icon-xs"}
            variant="ghost"
            aria-label={
              currentPins.length > 0
                ? gt`Pinned messages (${{ count: currentPins.length }})`
                : gt`Pinned messages`
            }
            title={gt`Pinned messages`}
          />
        }
      >
        <PinIcon aria-hidden />
        {currentPins.length > 0 ? <span className="tabular-nums">{currentPins.length}</span> : null}
      </PopoverTrigger>
      <PopoverPopup align="end" width="md">
        <div className="flex flex-col gap-2">
          <PopoverTitle>
            <T>Pinned messages</T>
          </PopoverTitle>
          <ToggleGroup
            className="w-full *:flex-1"
            aria-label={gt`Filter pinned messages`}
            value={[scope]}
            onValueChange={([next]) => {
              if (next === "current" || next === "all") {
                setScope(next);
              }
            }}
          >
            <ToggleGroupItem value="current">
              <T>Current chat</T>
              {currentPins.length > 0 ? (
                <span className="tabular-nums opacity-70">{currentPins.length}</span>
              ) : null}
            </ToggleGroupItem>
            <ToggleGroupItem value="all">
              <T>All</T>
              {allPins.length > 0 ? (
                <span className="tabular-nums opacity-70">{allPins.length}</span>
              ) : null}
            </ToggleGroupItem>
          </ToggleGroup>
        </div>
        {visiblePins.length === 0 ? (
          <div className="flex flex-col items-center gap-1.5 py-6 text-center" role="status">
            <PinIcon className="size-5 text-muted-foreground/60" aria-hidden />
            <p className="text-sm font-medium">
              {scope === "current" ? (
                <T>No pinned messages in this chat</T>
              ) : (
                <T>No pinned messages</T>
              )}
            </p>
            <p className="text-xs text-muted-foreground">
              <T>Pin important messages to find them quickly here.</T>
            </p>
          </div>
        ) : (
          <div className="mt-2 max-h-80 divide-y overflow-y-auto">
            {visiblePins.map((pin) => {
              const authorLabel =
                pin.author === "user"
                  ? gt({ context: "author of the user's own message" })`You`
                  : (botName ?? gt`Bot`);
              const meta = [authorLabel, scope === "all" ? pin.threadTitle : null, pin.pinnedBy]
                .filter((part): part is string => Boolean(part))
                .join(" · ");
              return (
                <div
                  className="flex items-start gap-2 py-2"
                  key={`${pin.threadId}:${pin.messageId}`}
                >
                  <button
                    type="button"
                    className="grid min-w-0 flex-1 cursor-pointer gap-1 rounded-sm text-left text-sm focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset focus-visible:outline-none"
                    onClick={() => {
                      setOpen(false);
                      // Open target thread before scheduling the jump so cross-thread navigation lands cleanly.
                      if (pin.threadId !== threadId) {
                        onOpenThread(pin.threadId);
                      }
                      jump({ environmentId, threadId: pin.threadId, messageId: pin.messageId });
                    }}
                  >
                    <span className="truncate text-xs text-muted-foreground">{meta}</span>
                    <span className="line-clamp-3 wrap-anywhere">{pin.text}</span>
                  </button>
                  {canOperate ? (
                    <Button
                      size="icon-xs"
                      variant="ghost"
                      aria-label={gt`Unpin message`}
                      title={gt`Unpin message`}
                      onClick={() => void unpin(pin.messageId, pin.threadId)}
                    >
                      <PinOffIcon aria-hidden />
                    </Button>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}
      </PopoverPopup>
    </Popover>
  );
}

function SendToChannelDialog({
  environmentId,
  bots,
  channels,
  text,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly bots: ReadonlyArray<OpenBotBot>;
  readonly channels: ReadonlyArray<OpenBotChannelSummary>;
  readonly text: string;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const send = useAtomCommand(serverEnvironment.sendOpenBotChannelMessage, {
    reportFailure: false,
  });
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(channels[0]?.id ?? null);
  const [sending, setSending] = useState(false);

  const normalizedQuery = query.trim().toLowerCase();
  const filtered =
    normalizedQuery.length === 0
      ? channels
      : channels.filter(
          (channel) =>
            channel.name.toLowerCase().includes(normalizedQuery) ||
            channel.title.toLowerCase().includes(normalizedQuery),
        );
  const selectedChannel =
    filtered.find((channel) => channel.id === selectedId) ?? filtered[0] ?? null;

  const submitTo = async (channel: OpenBotChannelSummary) => {
    if (sending) return;
    setSending(true);
    const result = await send({
      environmentId,
      input: {
        channelId: channel.id,
        text: text.slice(0, OPENBOT_CHANNEL_MESSAGE_MAX_LENGTH),
        recipientAgentId: null,
        replyToMessageId: null,
        attachments: [],
      },
    });
    setSending(false);
    if (result._tag !== "Success") {
      reportChannelFailure(gt`Could not send to channel.`, result);
      return;
    }
    toastManager.add({
      type: "success",
      title: gt`Sent to #${{ channel: channel.name }}`,
    });
    onClose();
  };

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next && !sending) onClose();
      }}
    >
      <DialogPopup className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>
            <T>Send to channel</T>
          </DialogTitle>
          <DialogDescription>
            <T>Choose an active channel to post this message to.</T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="grid gap-3">
            <div className="rounded-lg border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
              <p className="line-clamp-4 whitespace-pre-wrap wrap-anywhere">{text}</p>
            </div>
            {channels.length > 5 ? (
              <Input
                size="sm"
                value={query}
                disabled={sending}
                onChange={(event) => setQuery(event.currentTarget.value)}
                placeholder={gt`Filter channels…`}
                aria-label={gt`Filter channels`}
              />
            ) : null}
            {filtered.length === 0 ? (
              <p className="py-4 text-center text-sm text-muted-foreground">
                <T>No matching channels.</T>
              </p>
            ) : (
              <div
                role="radiogroup"
                aria-label={gt`Choose channel`}
                className="flex max-h-64 flex-col gap-1 overflow-y-auto"
              >
                {filtered.map((channel) => {
                  const selected = selectedChannel?.id === channel.id;
                  return (
                    <button
                      key={channel.id}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      disabled={sending}
                      onClick={() => setSelectedId(channel.id)}
                      onDoubleClick={() => void submitTo(channel)}
                      className={cn(
                        "flex w-full cursor-pointer items-center gap-2.5 rounded-lg border px-2.5 py-2 text-left text-sm transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset focus-visible:outline-none disabled:pointer-events-none disabled:opacity-60",
                        selected
                          ? "border-primary/50 bg-accent text-foreground"
                          : "border-transparent hover:bg-muted/60",
                      )}
                    >
                      <ChannelAvatar
                        environmentId={environmentId}
                        channel={channel}
                        bots={bots}
                        className="size-7 rounded-lg"
                      />
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-1 truncate font-medium">
                          <HashIcon
                            className="size-3.5 shrink-0 text-muted-foreground"
                            aria-hidden
                          />
                          <span className="truncate">{channel.name}</span>
                        </span>
                        {channel.title.trim().length > 0 ? (
                          <span className="block truncate text-xs text-muted-foreground">
                            {channel.title}
                          </span>
                        ) : null}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button type="button" size="sm" variant="outline" disabled={sending} onClick={onClose}>
            <T>Cancel</T>
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={!selectedChannel || sending}
            onClick={() => {
              if (selectedChannel) void submitTo(selectedChannel);
            }}
          >
            {selectedChannel ? (
              <T>
                Send to #<Var>{selectedChannel.name}</Var>
              </T>
            ) : (
              <T>Send</T>
            )}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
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

export function BotMessageReactions({
  id,
  align = "start",
  className,
}: {
  readonly id: string;
  readonly align?: "start" | "end";
  readonly className?: string;
}) {
  const gt = useGT();
  const chat = use(BotActions);
  if (!chat) return null;
  const messageId = MessageId.make(id);
  const pinned = chat.state.pins.some(
    (pin) => pin.threadId == chat.thread.threadId && pin.messageId == messageId,
  );
  const current = chat.state.reactions[messageId] ?? null;
  const botReaction = chat.state.botReactions[messageId] ?? null;

  const pills: Array<{
    readonly emoji: string;
    readonly count: number;
    readonly reactedByUser: boolean;
  }> = [];
  if (botReaction !== null && current === botReaction) {
    pills.push({ emoji: current, count: 2, reactedByUser: true });
  } else {
    if (botReaction !== null) {
      pills.push({ emoji: botReaction, count: 1, reactedByUser: false });
    }
    if (current !== null) {
      pills.push({ emoji: current, count: 1, reactedByUser: true });
    }
  }

  if (!pinned && pills.length === 0) return null;

  return (
    <div
      className={cn(
        "flex flex-wrap items-center gap-1",
        align === "end" ? "justify-end" : "justify-start",
        className,
      )}
      data-bot-message-reactions="true"
    >
      {pinned ? (
        <Badge variant="secondary" size="sm">
          <PinIcon aria-hidden />
          <T>Pinned</T>
        </Badge>
      ) : null}
      {pills.length > 0 ? (
        <div role="group" aria-label={gt`Reactions`} className="flex flex-wrap items-center gap-1">
          {pills.map((pill) => {
            const toggleLabel = pill.reactedByUser
              ? gt`Remove ${{ emoji: pill.emoji }} reaction`
              : gt`React with ${{ emoji: pill.emoji }}`;
            const readonlyLabel =
              pill.count > 1
                ? gt`${{ emoji: pill.emoji }} reaction, ${{ count: pill.count }}`
                : gt`${{ emoji: pill.emoji }} reaction`;
            return chat.canOperate ? (
              <Button
                key={pill.emoji}
                type="button"
                size="xs-pill"
                variant={pill.reactedByUser ? "secondary" : "outline"}
                aria-pressed={pill.reactedByUser}
                aria-label={toggleLabel}
                onClick={() =>
                  void chat.apply(messageId, {
                    _tag: "reaction",
                    emoji: pill.reactedByUser ? null : pill.emoji,
                  })
                }
              >
                <span aria-hidden>{pill.emoji}</span>
                <span className="tabular-nums">{pill.count}</span>
              </Button>
            ) : (
              <Badge
                key={pill.emoji}
                variant="outline"
                size="sm"
                role="img"
                aria-label={readonlyLabel}
              >
                <span aria-hidden>{pill.emoji}</span>
                <span className="tabular-nums">{pill.count}</span>
              </Badge>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

export function BotMessageActions({
  id,
  text,
  canMarkUnread = false,
  canDelete = true,
}: {
  readonly id: string;
  readonly text?: string;
  readonly canMarkUnread?: boolean;
  readonly canDelete?: boolean;
}) {
  const gt = useGT();
  const chat = use(BotActions);
  const [open, setOpen] = useState(false);
  if (!chat || !chat.canOperate) return null;
  const messageId = MessageId.make(id);
  const pinned = chat.state.pins.some(
    (pin) => pin.threadId == chat.thread.threadId && pin.messageId == messageId,
  );
  const current = chat.state.reactions[messageId];
  const trimmedText = text?.trim() ?? "";
  const showSendToChannel =
    chat.canSendToChannel && chat.channels.length > 0 && trimmedText.length > 0;

  return (
    <div className="flex items-center gap-0.5">
      {canMarkUnread ? (
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label={gt`Mark unread`}
          title={gt`Mark unread`}
          onClick={() => chat.markUnread(messageId)}
        >
          <MailIcon aria-hidden />
        </Button>
      ) : null}
      {showSendToChannel ? (
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label={gt`Send to channel`}
          title={gt`Send to channel`}
          onClick={() => chat.openSendToChannel(trimmedText)}
        >
          <HashIcon aria-hidden />
        </Button>
      ) : null}
      <Button
        size="icon-xs"
        variant={pinned ? "secondary" : "ghost"}
        aria-pressed={pinned}
        aria-label={pinned ? gt`Unpin message` : gt`Pin message`}
        title={pinned ? gt`Unpin message` : gt`Pin message`}
        onClick={() => void chat.apply(messageId, { _tag: "pin", pinned: !pinned })}
      >
        {pinned ? <PinOffIcon aria-hidden /> : <PinIcon aria-hidden />}
      </Button>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger
          render={
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label={gt`React to message`}
              title={gt`React to message`}
            />
          }
        >
          <SmilePlusIcon aria-hidden />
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
                aria-label={gt`React with ${{ emoji }}`}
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
      {canDelete ? (
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label={gt`Delete message`}
          title={gt`Delete message`}
          onClick={() => void chat.deleteMessage(messageId)}
        >
          <Trash2Icon aria-hidden />
        </Button>
      ) : null}
    </div>
  );
}
