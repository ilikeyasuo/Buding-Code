import { AuthOrchestrationOperateScope, type DesktopBotDisplay } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import {
  ArrowUpIcon,
  BotIcon,
  CheckIcon,
  ChevronUpIcon,
  CircleAlertIcon,
  CircleStopIcon,
  EllipsisIcon,
  ExternalLinkIcon,
  MessageCircleIcon,
  MonitorIcon,
  ShieldCheckIcon,
} from "lucide-react";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { cn, newMessageId } from "../../../lib/utils";
import { useEnvironmentScope } from "../../../state/session";
import { threadEnvironment } from "../../../state/threads";
import { useOrchestrationCommand } from "../../../state/use-orchestration-command";
import { revealThreadPopout } from "../../../threadPopoutStore";
import { MemberAvatar } from "../../channels/ChannelAvatar";
import { useOpenBotMessage } from "../../chat/citationProcedure";
import { Button } from "../../ui/button";
import { Input } from "../../ui/input";
import { type BotActivity, type ActivityMode } from "./activity";
import { BotPanelWindow } from "./BotPanelWindow";
import { islandSize, type IslandPreference } from "./preferences";

const MemberRequest = lazy(async () => ({
  default: (await import("../../channels/ChannelRequests")).MemberRequest,
}));
const ChildApprovals = lazy(async () => ({
  default: (await import("../../chat/ChildThreadApprovals")).ChildThreadApprovals,
}));
const statusIcon = {
  idle: CheckIcon,
  working: EllipsisIcon,
  message: MessageCircleIcon,
  question: MessageCircleIcon,
  approval: ShieldCheckIcon,
  takeover: MonitorIcon,
  failed: CircleAlertIcon,
};

function useActivityLabel(mode: ActivityMode | "idle") {
  const gt = useGT();
  switch (mode) {
    case "idle":
      return gt`Ready`;
    case "working":
      return gt`Working`;
    case "message":
      return gt`New reply`;
    case "question":
      return gt`Input needed`;
    case "approval":
      return gt`Approval needed`;
    case "takeover":
      return gt`Take over`;
    case "failed":
      return gt`Failed`;
  }
}

function Face({ item }: { readonly item: BotActivity }) {
  const { bot, thread } = item;
  return (
    <MemberAvatar
      id={bot.id}
      name={bot.name}
      avatarHue={bot.avatarHue}
      avatarSeed={bot.avatarSeed}
      environmentId={thread.environmentId}
      avatarUrl={bot.avatarUrl}
      className="size-5"
    />
  );
}

export function IslandHeader({
  preference,
  notch,
  items,
  expanded,
  onClick,
  folded = false,
}: {
  readonly preference: IslandPreference;
  readonly notch: DesktopBotDisplay["notch"];
  readonly items: readonly BotActivity[];
  readonly expanded: boolean;
  readonly onClick: () => void;
  readonly folded?: boolean;
}) {
  const item = items[0];
  const mode = item ? item.mode : "idle";
  const label = useActivityLabel(mode);
  const size = islandSize(preference, notch, !item);
  const Icon = statusIcon[mode];
  return (
    <button
      type="button"
      className={cn(
        "flex cursor-pointer items-center justify-between overflow-hidden bg-black px-2.5 text-xs font-medium text-white focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring",
        !expanded && (notch ? "rounded-b-2xl" : "rounded-full"),
      )}
      aria-label={label}
      aria-expanded={expanded}
      onClick={onClick}
      style={{
        width: expanded ? "100%" : folded && notch ? notch.width : size.width,
        height: size.height,
      }}
    >
      <span className={cn("flex min-w-0 flex-1 items-center gap-1.5", folded && "invisible")}>
        {item ? (
          <>
            <span className="flex shrink-0 -space-x-1">
              {items.map((entry) => (
                <Face key={entry.key} item={entry} />
              ))}
            </span>
            {items.length == 1 ? <span className="truncate">{item.bot.name}</span> : null}
          </>
        ) : (
          <BotIcon className="size-4" aria-hidden />
        )}
      </span>
      {notch && <span style={{ width: notch.width }} />}
      <span
        className={cn(
          "flex min-w-0 flex-1 items-center justify-end gap-1.5",
          folded && "invisible",
        )}
      >
        <Icon
          aria-hidden
          className={cn(
            "size-4 shrink-0",
            mode == "idle"
              ? "text-success"
              : mode == "failed"
                ? "text-error"
                : mode == "working"
                  ? "text-info"
                  : "text-warning",
          )}
        />
        {item ? <span className="truncate">{label}</span> : null}
        {expanded && <ChevronUpIcon aria-hidden className="size-3" />}
      </span>
    </button>
  );
}

function StopButton({ item, close }: { readonly item: BotActivity; readonly close: () => void }) {
  const gt = useGT();
  const { thread } = item;
  const canOperate = useEnvironmentScope(thread.environmentId, AuthOrchestrationOperateScope);
  const interrupt = useOrchestrationCommand(threadEnvironment.interruptTurn, {
    reportFailure: false,
  });
  const [state, setState] = useState<"idle" | "pending" | "failed">("idle");
  const runId = thread.source.activeRunId;
  if (!canOperate || !runId) return null;
  const stop = async () => {
    if (state == "pending") return;
    setState("pending");
    const result = await interrupt({
      environmentId: thread.environmentId,
      input: { threadId: thread.id, runId },
    });
    if (result._tag == "Failure") setState("failed");
    else close();
  };
  return (
    <>
      {state == "failed" && (
        <span role="alert" className="text-xs text-destructive">
          <T>Could not stop the task.</T>
        </span>
      )}
      <Button
        size="icon-sm"
        variant="ghost-destructive"
        aria-label={gt`Stop ${{ name: item.bot.name }}`}
        disabled={state == "pending"}
        onClick={() => void stop()}
      >
        <CircleStopIcon aria-hidden />
      </Button>
    </>
  );
}

function Reply({ item, close }: { readonly item: BotActivity; readonly close: () => void }) {
  const gt = useGT();
  const { thread } = item;
  const canOperate = useEnvironmentScope(thread.environmentId, AuthOrchestrationOperateScope);
  const send = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [retry, setRetry] = useState<ReturnType<typeof newMessageId> | null>(null);
  if (!canOperate) return null;
  const submit = async () => {
    if (busy || !text.trim()) return;
    const messageId = retry ?? newMessageId();
    setBusy(true);
    const result = await send({
      environmentId: thread.environmentId,
      input: {
        threadId: thread.id,
        message: { role: "user", text: text.trim(), messageId, attachments: [] },
        modelSelection: thread.modelSelection,
        runtimeMode: thread.runtimeMode,
        interactionMode: thread.interactionMode,
        dispatchMode: item.bot.busyMessageMode == "steer" ? "steer" : "queue",
      },
    });
    setBusy(false);
    if (result._tag == "Failure") setRetry(messageId);
    else close();
  };
  const label = gt`Reply to ${{ name: item.bot.name }}`;
  return (
    <>
      <form
        className="flex items-center gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <Input
          aria-label={label}
          placeholder={label}
          disabled={busy}
          value={text}
          onChange={(event) => {
            setText(event.target.value);
            setRetry(null);
          }}
        />
        <Button size="icon-sm" type="submit" disabled={busy || !text.trim()} aria-label={gt`Send`}>
          <ArrowUpIcon aria-hidden />
        </Button>
      </form>
      {retry && (
        <p role="alert" className="text-xs text-destructive">
          <T>Could not send the reply. Try again.</T>
        </p>
      )}
    </>
  );
}

function IslandDetails({
  items,
  activities,
  close,
  dismiss,
  takeOver,
}: {
  readonly items: readonly BotActivity[];
  readonly activities: readonly BotActivity[];
  readonly close: () => void;
  readonly dismiss: (item: BotActivity) => void;
  readonly takeOver: (key: string) => void;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const jump = useOpenBotMessage();
  const open = (item: BotActivity) => {
    const { thread, channel } = item;
    const ref = { environmentId: thread.environmentId, threadId: thread.id };
    close();
    if (item.mode == "failed") dismiss(item);
    if (item.mode == "message" && thread.source.latestVisibleMessage) {
      jump({ ...ref, messageId: thread.source.latestVisibleMessage.id });
    }
    if (item.mode == "takeover") takeOver(item.key);
    else if (!channel && revealThreadPopout(ref)) return;
    void window.desktopBridge?.revealWindow();
    if (channel) {
      void navigate({
        to: "/channels/$environmentId/$channelId",
        params: { environmentId: thread.environmentId, channelId: channel.id },
      });
    } else {
      void navigate({ to: "/$environmentId/$threadId", params: ref });
    }
  };
  const item = items[0]!;
  const { mode, thread } = item;
  const ref = { environmentId: thread.environmentId, threadId: thread.id };
  const count =
    mode == "message"
      ? activities.filter(
          (entry) => entry.mode == "message" && entry.thread.environmentId == thread.environmentId,
        ).length
      : activities.filter((entry) => entry.mode != "working" && entry.mode != "message").length - 1;
  if (mode == "working")
    return (
      <div className="divide-y divide-border">
        {items.map((entry) => (
          <div className="flex items-center gap-2 py-1.5" key={entry.key}>
            <button
              type="button"
              className="flex min-w-0 flex-1 items-center gap-2 text-start"
              onClick={() => open(entry)}
            >
              <Face item={entry} />
              <span className="flex min-w-0 flex-col">
                <strong className="truncate text-sm font-medium">{entry.bot.name}</strong>
                <span className="truncate text-xs text-muted-foreground">{entry.thread.title}</span>
              </span>
            </button>
            <StopButton item={entry} close={close} />
          </div>
        ))}
      </div>
    );
  const pending = mode == "approval" || mode == "question";
  return (
    <div className="flex min-w-0 flex-col gap-2">
      {pending ? (
        <Suspense
          fallback={
            <p role="status" className="text-xs">
              <T>Loading request…</T>
            </p>
          }
        >
          <MemberRequest threadRef={ref} bot={item.bot} />
          {thread.pendingSubagentRequest && <ChildApprovals threadRef={ref} />}
        </Suspense>
      ) : (
        <p className="max-h-32 overflow-y-auto whitespace-pre-wrap break-words text-sm">
          {mode == "failed"
            ? (thread.runtime?.lastError ?? gt`Thread failed`)
            : mode == "takeover"
              ? item.takeover?.origin
              : thread.source.latestVisibleMessage?.text.slice(0, 600)}
        </p>
      )}
      {mode == "message" && <Reply item={item} close={close} />}
      <footer className="flex items-center justify-end gap-2">
        <span className="mr-auto text-xs text-muted-foreground">
          {mode == "message"
            ? gt`${{ count }} unread`
            : pending && count > 0
              ? gt`${{ count }} more waiting`
              : null}
        </span>
        {mode == "failed" && (
          <Button
            size="xs"
            variant="ghost"
            onClick={() => {
              dismiss(item);
              close();
            }}
          >
            <T>Dismiss</T>
          </Button>
        )}
        {pending && (
          <Button size="xs" variant="ghost" onClick={close}>
            <T>Later</T>
          </Button>
        )}
        <Button size="xs" variant="outline" onClick={() => open(item)}>
          <ExternalLinkIcon aria-hidden />
          {mode == "takeover" ? gt`Take over` : mode == "failed" ? gt`Open details` : gt`Open chat`}
        </Button>
      </footer>
    </div>
  );
}

export function DynamicIsland({
  display,
  preference,
  activities,
  hide,
  dismiss,
  takeOver,
}: {
  readonly display: DesktopBotDisplay;
  readonly preference: IslandPreference;
  readonly activities: readonly BotActivity[];
  readonly hide: () => void;
  readonly dismiss: (item: BotActivity) => void;
  readonly takeOver: (key: string) => void;
}) {
  const gt = useGT();
  const [held, setHeld] = useState<string | null>(null);
  const [keyboard, setKeyboard] = useState<string | null>(null);
  const [hover, setHover] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  const clear = () => window.clearTimeout(timer.current);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Each display owns its hover timer until it is disconnected.
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const close = () => {
    clear();
    setKeyboard(null);
    setHeld(null);
    setHover(false);
  };
  const locked = activities.find((candidate) => candidate.key == held);
  const item = locked ?? activities[0];
  const expanded = locked != null;
  const items = item ? [item] : [];
  if (item?.mode == "working") {
    for (const candidate of activities) {
      if (
        candidate.mode != "working" ||
        candidate.thread.environmentId != item.thread.environmentId
      )
        continue;
      if (items.some((entry) => entry.bot.id == candidate.bot.id)) continue;
      items.push(candidate);
      if (items.length == 3) break;
    }
  }
  const headerClick = () => {
    clear();
    if (!item) void window.desktopBridge?.revealWindow();
    else if (expanded) close();
    else setHeld(item.key);
  };
  if (!item && !preference.idle) return null;
  const notch = display.notch;
  const folded = !item && !!notch && !hover;
  return (
    <BotPanelWindow
      surface="island"
      displayId={display.id}
      keyboard={expanded && keyboard == locked.key}
      haptics={preference.haptics}
      onBlur={close}
      onClose={hide}
    >
      <section
        className={cn(
          "flex flex-col items-center text-foreground",
          !notch && "pt-1",
          expanded && "overflow-hidden rounded-b-2xl border border-border bg-background",
          expanded && !notch && "rounded-t-2xl",
        )}
        style={
          expanded
            ? {
                width: Math.min(560, display.workArea.width),
                maxHeight: Math.min(380, display.workArea.height),
              }
            : undefined
        }
        aria-label={gt`Dynamic Island`}
        onContextMenu={async (event) => {
          if (
            event.target instanceof HTMLElement &&
            event.target.closest("input,textarea,[contenteditable]")
          )
            return;
          event.preventDefault();
          const selected = await window.desktopBridge?.showContextMenu([
            { id: "hide", label: gt`Hide Dynamic Island` },
          ]);
          if (selected == "hide") hide();
        }}
        onMouseEnter={() => {
          clear();
          setHover(true);
          if (item && !expanded) timer.current = window.setTimeout(() => setHeld(item.key), 300);
        }}
        onMouseLeave={(event) => {
          clear();
          const doc = event.currentTarget.ownerDocument;
          timer.current = window.setTimeout(() => {
            if (!doc.activeElement?.matches("input,textarea,[contenteditable]")) close();
          }, 100);
        }}
        onPointerDownCapture={() => {
          if (expanded) setKeyboard(locked.key);
        }}
        onKeyDown={(event) => {
          if (event.key == "Escape") close();
        }}
      >
        <IslandHeader
          items={items}
          expanded={expanded}
          preference={preference}
          notch={notch}
          folded={folded}
          onClick={headerClick}
        />
        {expanded && (
          <div className="min-h-0 w-full overflow-y-auto p-3">
            <IslandDetails
              key={locked.key}
              items={items}
              activities={activities}
              dismiss={dismiss}
              takeOver={takeOver}
              close={close}
            />
          </div>
        )}
      </section>
    </BotPanelWindow>
  );
}
