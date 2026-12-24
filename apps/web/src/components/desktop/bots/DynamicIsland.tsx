import {
  derivePendingThreadRequests,
  userInputDraftKey,
} from "@t3tools/client-runtime/state/thread-requests";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { DesktopBotDisplay } from "@t3tools/contracts/ipc";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import {
  ArrowUpIcon,
  BotIcon,
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ChevronUpIcon,
  CircleAlertIcon,
  CircleStopIcon,
  EllipsisIcon,
  ExternalLinkIcon,
  MessageCircleIcon,
  MessageSquareReplyIcon,
  MonitorIcon,
  ShieldCheckIcon,
} from "lucide-react";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { useComposerDraftStore } from "../../../composerDraftStore";
import { cn, newMessageId } from "../../../lib/utils";
import { usePendingUserInputQuestionIndex } from "../../../questionAttachments";
import { derivePendingApprovals } from "../../../session-logic";
import { useQuietThreadProjection } from "../../../state/entities";
import { useEnvironments } from "../../../state/environments";
import { useEnvironmentScope } from "../../../state/session";
import { threadEnvironment } from "../../../state/threads";
import { useAtomCommand } from "../../../state/use-atom-command";
import { useOrchestrationCommand } from "../../../state/use-orchestration-command";
import { revealThreadPopout } from "../../../threadPopoutStore";
import { MemberAvatar } from "../../channels/ChannelAvatar";
import { useOpenBotMessage } from "../../chat/citationProcedure";
import {
  usePendingThreadRequests,
  usePendingUserInputDraft,
} from "../../chat/usePendingThreadRequests";
import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import { Input } from "../../ui/input";
import { type BotActivity, type ActivityMode } from "./activity";
import { BotPanelWindow } from "./BotPanelWindow";
import { islandInlineReply, islandSize, type IslandPreference } from "./preferences";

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
  limited: CircleAlertIcon,
  failed: CircleAlertIcon,
};

const APPROVAL_TRUNCATION_CHARS = 500;

function isSecretQuestion(question: {
  readonly id: string;
  readonly header?: string | undefined;
  readonly question: string;
  readonly isSecret?: boolean | undefined;
}): boolean {
  if ("isSecret" in question && question.isSecret === true) return true;
  return false;
}

function isTruncatedApproval(approval: {
  readonly detail?: string | null | undefined;
  readonly truncated?: boolean | undefined;
}): boolean {
  if ("truncated" in approval && approval.truncated === true) return true;
  const detail = approval.detail ?? "";
  return detail.length > APPROVAL_TRUNCATION_CHARS || detail.includes("[truncated]");
}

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
    case "limited":
      return gt`Usage limit`;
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
        "flex cursor-pointer items-center justify-between overflow-hidden bg-black px-2.5 text-xs font-medium text-white transition-[opacity,background-color] duration-150 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring",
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

function Reply({
  item,
  close,
  onTypingChange,
}: {
  readonly item: BotActivity;
  readonly close: () => void;
  readonly onTypingChange?: ((typing: boolean) => void) | undefined;
}) {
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
    else {
      onTypingChange?.(false);
      close();
    }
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
        <div className="min-w-0 flex-1">
          <Input
            aria-label={label}
            placeholder={label}
            disabled={busy}
            value={text}
            onFocus={() => onTypingChange?.(true)}
            onBlur={(event) => {
              if (!event.target.value.trim()) onTypingChange?.(false);
            }}
            onChange={(event) => {
              const nextValue = event.target.value;
              setText(nextValue);
              setRetry(null);
              onTypingChange?.(nextValue.trim().length > 0);
            }}
          />
        </div>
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

function useOpenIslandThread(defaultEnvironmentId: EnvironmentId, close: () => void) {
  const navigate = useNavigate();
  return (threadId: ThreadId, environmentId?: EnvironmentId) => {
    const target = { environmentId: environmentId ?? defaultEnvironmentId, threadId };
    close();
    if (revealThreadPopout(target)) return;
    void window.desktopBridge?.revealWindow();
    void navigate({ to: "/$environmentId/$threadId", params: target });
  };
}

function IslandApprovalPanel({
  threadRef,
  item,
  close,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly item: BotActivity;
  readonly close: () => void;
}) {
  const gt = useGT();
  const openChildThread = useOpenIslandThread(threadRef.environmentId, close);
  const projection = useQuietThreadProjection(threadRef);
  const canRespond = useEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope);
  const respond = useAtomCommand(threadEnvironment.respondToApproval, { reportFailure: false });
  const [declining, setDeclining] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pendingApproval = projection
    ? (derivePendingApprovals(derivePendingThreadRequests(projection.projection).approvals)[0] ??
      null)
    : null;

  if (pendingApproval && isTruncatedApproval(pendingApproval)) {
    const decline = async () => {
      if (!canRespond || declining) return;
      setDeclining(true);
      setError(null);
      const res = await respond({
        environmentId: threadRef.environmentId,
        input: {
          threadId: threadRef.threadId,
          requestId: pendingApproval.requestId,
          decision: "cancel",
        },
      });
      setDeclining(false);
      if (res._tag === "Failure") {
        setError(gt`Could not decline the approval.`);
      } else {
        close();
      }
    };
    return (
      <div className="flex flex-col gap-2 rounded-lg border border-warning/40 bg-warning/10 p-2.5 text-xs">
        <p className="font-medium text-foreground">
          <T>Approval preview is truncated. Review the full request in chat before approving.</T>
        </p>
        {pendingApproval.detail ? (
          <p className="max-h-20 overflow-y-auto whitespace-pre-wrap break-words font-mono text-2xs text-muted-foreground">
            {pendingApproval.detail.slice(0, APPROVAL_TRUNCATION_CHARS)}…
          </p>
        ) : null}
        <div className="flex items-center justify-end gap-1.5">
          <Button
            type="button"
            size="xs"
            variant="ghost"
            disabled={!canRespond || declining}
            onClick={() => void decline()}
          >
            <T>Decline</T>
          </Button>
        </div>
        {error ? (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        ) : null}
      </div>
    );
  }

  return (
    <Suspense
      fallback={
        <p role="status" className="text-xs">
          <T>Loading request…</T>
        </p>
      }
    >
      <MemberRequest threadRef={threadRef} bot={item.bot} />
      {item.thread.pendingSubagentRequest && (
        <ChildApprovals threadRef={threadRef} onOpenThread={openChildThread} />
      )}
    </Suspense>
  );
}

function IslandQuestionPanel({
  threadRef,
  item,
  inlineReply,
  onTypingChange,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly item: BotActivity;
  readonly inlineReply: boolean;
  readonly onTypingChange?: ((typing: boolean) => void) | undefined;
}) {
  const gt = useGT();
  const { environmentId, threadId } = threadRef;
  const projection = useQuietThreadProjection(threadRef);
  const canRespond = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const [error, setError] = useState<string | null>(null);
  const promptRef = useRef("");
  const composerRef = useRef(null);
  const supportsQuestionAttachments =
    useEnvironments().environments.find((entry) => entry.environmentId === environmentId)
      ?.serverConfig != null;
  const scope = { environmentId, activeThreadId: threadId, supportsQuestionAttachments };
  const requests = usePendingThreadRequests({
    ...scope,
    serverProjection: projection?.projection ?? null,
    pendingRequests: projection ? derivePendingThreadRequests(projection.projection) : null,
    composerDraftTarget: threadRef,
    setComposerDraftPrompt: (target, prompt) =>
      useComposerDraftStore.getState().setPrompt(target, prompt),
    promptRef,
    composerRef,
    setThreadError: (_id, message) => setError(message),
  });
  const { activePendingProgress: progress } = usePendingUserInputDraft({
    ...scope,
    activePendingUserInput: requests.activePendingUserInput,
  });

  const pendingInput = requests.activePendingUserInput;
  const question = progress?.activeQuestion ?? null;
  const hasPendingSecret = Boolean(
    projection?.projection.visibleTurnItems.some(
      (entry) => entry.item.type === "secret_request" && entry.item.secretStatus === "pending",
    ),
  );

  if (hasPendingSecret) {
    return (
      <div className="rounded-lg border border-warning/40 bg-warning/10 p-2.5 text-xs text-foreground">
        <T>This request asks for a secret value. Open chat to respond safely.</T>
      </div>
    );
  }

  if (!pendingInput || !progress || !question) {
    return (
      <Suspense
        fallback={
          <p role="status" className="text-xs text-muted-foreground">
            <T>Loading request…</T>
          </p>
        }
      >
        <MemberRequest threadRef={threadRef} bot={item.bot} />
      </Suspense>
    );
  }

  const containsSecretQuestion = pendingInput.questions.some((entry) => isSecretQuestion(entry));
  if (containsSecretQuestion) {
    return (
      <div className="rounded-lg border border-warning/40 bg-warning/10 p-2.5 text-xs text-foreground">
        <T>This question asks for sensitive input. Open chat to answer privately.</T>
      </div>
    );
  }

  const totalQuestions = pendingInput.questions.length;
  const currentIndex = progress.questionIndex;
  const requestKey = userInputDraftKey(environmentId, threadId, pendingInput.requestId);
  const disabled = !canRespond || requests.activePendingIsResponding;

  const setQuestionIndex = (nextIndex: number) => {
    const clamped = Math.max(0, Math.min(totalQuestions - 1, nextIndex));
    usePendingUserInputQuestionIndex.setState((current) => ({
      ...current,
      [requestKey]: clamped,
    }));
  };

  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <span className="truncate text-xs font-medium text-muted-foreground">
          {question.header || item.bot.name}
        </span>
        {totalQuestions > 1 ? (
          <div className="flex shrink-0 items-center gap-1">
            <Button
              type="button"
              size="icon-micro"
              variant="ghost"
              aria-label={gt`Previous question`}
              disabled={disabled || currentIndex <= 0}
              onClick={() => setQuestionIndex(currentIndex - 1)}
            >
              <ChevronLeftIcon aria-hidden />
            </Button>
            <span className="min-w-8 text-center text-xs text-muted-foreground tabular-nums">
              {currentIndex + 1} / {totalQuestions}
            </span>
            <Button
              type="button"
              size="icon-micro"
              variant="ghost"
              aria-label={gt`Next question`}
              disabled={disabled || currentIndex >= totalQuestions - 1}
              onClick={() => setQuestionIndex(currentIndex + 1)}
            >
              <ChevronRightIcon aria-hidden />
            </Button>
          </div>
        ) : null}
      </div>

      <div
        key={question.id}
        className="flex min-w-0 flex-col gap-2 transition-opacity duration-150 ease-out"
      >
        <p className="max-h-24 overflow-y-auto whitespace-pre-wrap break-words text-sm font-medium">
          {question.question}
        </p>

        {question.options.length > 0 ? (
          <div className="flex flex-col gap-1">
            {question.options.map((option, index) => {
              const optionValue = option.value ?? option.label;
              const selected =
                !progress.usingCustomAnswer && progress.selectedOptionValues.includes(optionValue);
              return (
                <button
                  key={optionValue}
                  type="button"
                  disabled={!inlineReply || disabled}
                  aria-pressed={selected}
                  onClick={() => {
                    if (!inlineReply || disabled) return;
                    const toggled = requests.onSelectActivePendingUserInputOption(
                      question.id,
                      optionValue,
                    );
                    if (toggled && !question.multiSelect) {
                      requests.onAdvanceActivePendingUserInput();
                    }
                  }}
                  className={cn(
                    "flex w-full items-start gap-2 rounded-lg border px-2.5 py-1.5 text-start text-xs transition-colors duration-150",
                    selected
                      ? "border-primary bg-primary/10 text-foreground"
                      : "border-border/70 bg-muted/30 text-foreground hover:bg-muted",
                    (!inlineReply || disabled) && "cursor-default opacity-80",
                  )}
                >
                  <span className="mt-0.5 inline-flex size-4 shrink-0 items-center justify-center rounded bg-background text-2xs font-medium text-muted-foreground tabular-nums">
                    {index + 1}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium">{option.label}</span>
                    {option.description ? (
                      <span className="block text-muted-foreground">{option.description}</span>
                    ) : null}
                  </span>
                </button>
              );
            })}
          </div>
        ) : null}

        {inlineReply ? (
          <form
            className="flex items-center gap-1.5"
            onSubmit={(event) => {
              event.preventDefault();
              if (!disabled && progress.canAdvance) {
                requests.onAdvanceActivePendingUserInput();
              }
            }}
          >
            {question.allowCustomAnswer !== false ? (
              <div className="min-w-0 flex-1">
                <Input
                  size="sm"
                  disabled={disabled}
                  aria-label={gt`Type your answer`}
                  placeholder={gt`Type your answer…`}
                  value={progress.customAnswer}
                  onFocus={() => onTypingChange?.(true)}
                  onBlur={(event) => {
                    if (!event.target.value.trim()) onTypingChange?.(false);
                  }}
                  onChange={(event) => {
                    const nextVal = event.target.value;
                    requests.onChangeActivePendingUserInputCustomAnswer(question.id, nextVal);
                    onTypingChange?.(nextVal.trim().length > 0);
                  }}
                />
              </div>
            ) : null}
            <Button
              type="submit"
              size="xs"
              disabled={
                disabled ||
                !progress.canAdvance ||
                (progress.isLastQuestion && !progress.isComplete)
              }
            >
              {progress.isLastQuestion ? (
                <T context="verb, submits answers">Submit</T>
              ) : (
                <T context="button that goes to the next question">Next</T>
              )}
            </Button>
          </form>
        ) : (
          <p className="text-xs text-muted-foreground">
            <T>Inline replies are paused. Enable inline replies or open chat to respond.</T>
          </p>
        )}
      </div>

      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}

function IslandDetails({
  items,
  activities,
  inlineReply,
  onToggleInlineReply,
  onSelectActivity,
  onTypingChange,
  close,
  dismiss,
  takeOver,
}: {
  readonly items: readonly BotActivity[];
  readonly activities: readonly BotActivity[];
  readonly inlineReply: boolean;
  readonly onToggleInlineReply?: ((enabled: boolean) => void) | undefined;
  readonly onSelectActivity: (activity: BotActivity) => void;
  readonly onTypingChange?: ((typing: boolean) => void) | undefined;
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
    if (item.mode == "failed" || item.mode == "limited") dismiss(item);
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
  const openChildThread = useOpenIslandThread(thread.environmentId, close);
  const ref = { environmentId: thread.environmentId, threadId: thread.id };
  const navigableActivities =
    mode == "working" ? [] : activities.filter((entry) => entry.mode != "working");
  const currentActivityIndex = navigableActivities.findIndex((entry) => entry.key == item.key);
  const showActivityPager = navigableActivities.length > 1 && currentActivityIndex >= 0;

  const stepActivity = (delta: number) => {
    if (!showActivityPager) return;
    const nextIndex =
      (currentActivityIndex + delta + navigableActivities.length) % navigableActivities.length;
    const target = navigableActivities[nextIndex];
    if (target) onSelectActivity(target);
  };

  const count =
    mode == "message"
      ? activities.filter(
          (entry) => entry.mode == "message" && entry.thread.environmentId == thread.environmentId,
        ).length
      : activities.filter((entry) => entry.mode != "working" && entry.mode != "message").length - 1;

  if (mode == "working")
    return (
      <div className="flex flex-col gap-2">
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
                  <span className="truncate text-xs text-muted-foreground">
                    {entry.thread.title}
                  </span>
                </span>
              </button>
              {inlineReply ? <StopButton item={entry} close={close} /> : null}
            </div>
          ))}
        </div>
        {onToggleInlineReply ? (
          <footer className="flex items-center justify-end border-t pt-2">
            <Button
              type="button"
              size="xs"
              variant={inlineReply ? "secondary" : "ghost"}
              aria-pressed={inlineReply}
              onClick={() => onToggleInlineReply(!inlineReply)}
            >
              <MessageSquareReplyIcon aria-hidden />
              {inlineReply ? <T>Inline actions on</T> : <T>Inline actions off</T>}
            </Button>
          </footer>
        ) : null}
      </div>
    );

  const pending = mode == "approval" || mode == "question";
  return (
    <div className="flex min-w-0 flex-col gap-2 transition-opacity duration-150 ease-out">
      {showActivityPager ? (
        <div className="flex items-center justify-between gap-2 border-b pb-1.5">
          <div className="flex min-w-0 items-center gap-1.5">
            <Face item={item} />
            <span className="truncate text-xs font-medium">{item.bot.name}</span>
            <Badge variant="outline" size="sm">
              {currentActivityIndex + 1} / {navigableActivities.length}
            </Badge>
          </div>
          <div className="flex shrink-0 items-center gap-0.5">
            <Button
              type="button"
              size="icon-micro"
              variant="ghost"
              aria-label={gt`Previous item`}
              onClick={() => stepActivity(-1)}
            >
              <ChevronLeftIcon aria-hidden />
            </Button>
            <Button
              type="button"
              size="icon-micro"
              variant="ghost"
              aria-label={gt`Next item`}
              onClick={() => stepActivity(1)}
            >
              <ChevronRightIcon aria-hidden />
            </Button>
          </div>
        </div>
      ) : null}

      {mode == "question" ? (
        <>
          <IslandQuestionPanel
            threadRef={ref}
            item={item}
            inlineReply={inlineReply}
            onTypingChange={onTypingChange}
          />
          {thread.pendingSubagentRequest ? (
            <Suspense>
              <ChildApprovals threadRef={ref} onOpenThread={openChildThread} />
            </Suspense>
          ) : null}
        </>
      ) : mode == "approval" ? (
        <IslandApprovalPanel threadRef={ref} item={item} close={close} />
      ) : (
        <p className="max-h-32 overflow-y-auto whitespace-pre-wrap break-words text-sm">
          {mode == "failed"
            ? (thread.runtime?.lastError ?? gt`Thread failed`)
            : mode == "limited"
              ? (thread.runtime?.lastError ?? gt`Usage limit reached. Open chat to switch models.`)
              : mode == "takeover"
                ? item.takeover?.origin
                : thread.source.latestVisibleMessage?.text.slice(0, 600)}
        </p>
      )}
      {mode == "message" && inlineReply ? (
        <Reply item={item} close={close} onTypingChange={onTypingChange} />
      ) : null}
      <footer className="flex flex-wrap items-center justify-end gap-2">
        <span className="mr-auto text-xs text-muted-foreground">
          {mode == "message"
            ? gt`${{ count }} unread`
            : pending && count > 0
              ? gt`${{ count }} more waiting`
              : null}
        </span>
        {onToggleInlineReply ? (
          <Button
            type="button"
            size="icon-xs"
            variant={inlineReply ? "secondary" : "ghost"}
            aria-label={inlineReply ? gt`Disable inline replies` : gt`Enable inline replies`}
            title={inlineReply ? gt`Inline replies on` : gt`Inline replies off`}
            aria-pressed={inlineReply}
            onClick={() => onToggleInlineReply(!inlineReply)}
          >
            <MessageSquareReplyIcon aria-hidden />
          </Button>
        ) : null}
        {(mode == "failed" || mode == "limited") && (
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
          {mode == "takeover"
            ? gt`Take over`
            : mode == "failed" || mode == "limited"
              ? gt`Open details`
              : gt`Open chat`}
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
  onToggleInlineReply,
}: {
  readonly display: DesktopBotDisplay;
  readonly preference: IslandPreference;
  readonly activities: readonly BotActivity[];
  readonly hide: () => void;
  readonly dismiss: (item: BotActivity) => void;
  readonly takeOver: (key: string) => void;
  readonly onToggleInlineReply?: ((enabled: boolean) => void) | undefined;
}) {
  const gt = useGT();
  const [held, setHeld] = useState<string | null>(null);
  const [heldSnapshot, setHeldSnapshot] = useState<BotActivity | null>(null);
  const [keyboard, setKeyboard] = useState<string | null>(null);
  const [typing, setTyping] = useState(false);
  const [hover, setHover] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  const pendingFocusFieldRef = useRef<HTMLInputElement | HTMLTextAreaElement | null>(null);
  const clear = () => window.clearTimeout(timer.current);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Each display owns its hover timer until it is disconnected.
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const close = () => {
    clear();
    pendingFocusFieldRef.current = null;
    setKeyboard(null);
    setTyping(false);
    setHeld(null);
    setHeldSnapshot(null);
    setHover(false);
  };
  const holdActivity = (target: BotActivity) => {
    setHeld(target.key);
    setHeldSnapshot(target);
  };
  const inlineReply = islandInlineReply(preference);
  const liveMatch = held ? activities.find((candidate) => candidate.key == held) : undefined;
  const sameThreadMatch =
    !liveMatch && heldSnapshot
      ? activities.find(
          (candidate) =>
            candidate.thread.environmentId == heldSnapshot.thread.environmentId &&
            candidate.thread.id == heldSnapshot.thread.id &&
            candidate.mode == heldSnapshot.mode,
        )
      : undefined;
  // Snapshot active BotActivity while typing so incoming messages never collapse or wipe the draft reply.
  const locked =
    liveMatch ??
    (typing && heldSnapshot ? heldSnapshot : sameThreadMatch) ??
    (held && typing && heldSnapshot ? heldSnapshot : undefined);
  const item = locked ?? activities[0];
  const expanded = locked != null;
  const keyboardActive = expanded && keyboard !== null && (keyboard == locked.key || typing);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Re-focus clicked text input after native BotPanelWindow promotes keyboard focus.
  useEffect(() => {
    if (!keyboardActive) return;
    const field = pendingFocusFieldRef.current;
    if (!field || !field.isConnected) return;
    let cancelled = false;
    const focusField = () => {
      if (cancelled || !field.isConnected) return;
      if (field.ownerDocument.activeElement !== field) {
        field.focus();
      }
    };
    const frame = window.requestAnimationFrame(() => {
      focusField();
      window.setTimeout(focusField, 40);
    });
    return () => {
      cancelled = true;
      window.cancelAnimationFrame(frame);
    };
  }, [keyboardActive]);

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
    else holdActivity(item);
  };
  if (!item && !preference.idle) return null;
  const notch = display.notch;
  const folded = !item && !!notch && !hover;
  return (
    <BotPanelWindow
      surface="island"
      displayId={display.id}
      keyboard={keyboardActive}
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
                maxHeight: Math.min(420, display.workArea.height),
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
            ...(onToggleInlineReply
              ? [
                  {
                    id: "inline-reply",
                    label: inlineReply ? gt`Disable inline replies` : gt`Enable inline replies`,
                  },
                ]
              : []),
            { id: "hide", label: gt`Hide Dynamic Island` },
          ]);
          if (selected == "inline-reply") onToggleInlineReply?.(!inlineReply);
          if (selected == "hide") hide();
        }}
        onMouseEnter={() => {
          clear();
          setHover(true);
          if (item && !expanded) timer.current = window.setTimeout(() => holdActivity(item), 300);
        }}
        onMouseLeave={(event) => {
          clear();
          const doc = event.currentTarget.ownerDocument;
          timer.current = window.setTimeout(() => {
            if (!typing && !doc.activeElement?.matches("input,textarea,[contenteditable]")) close();
          }, 100);
        }}
        onPointerDownCapture={(event) => {
          if (!expanded) return;
          const target = event.target;
          const textField =
            target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement
              ? target
              : target instanceof HTMLElement
                ? target.closest<HTMLInputElement | HTMLTextAreaElement>("input,textarea")
                : null;
          if (textField) {
            pendingFocusFieldRef.current = textField;
            setTyping(true);
          }
          setKeyboard(locked.key);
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
              key={`${locked.thread.environmentId}:${locked.thread.id}:${locked.mode}`}
              items={items}
              activities={activities}
              inlineReply={inlineReply}
              onToggleInlineReply={onToggleInlineReply}
              onTypingChange={setTyping}
              onSelectActivity={(nextItem) => {
                setTyping(false);
                holdActivity(nextItem);
                if (keyboard) setKeyboard(nextItem.key);
              }}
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
