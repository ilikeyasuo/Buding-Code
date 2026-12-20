import { useAtomValue } from "@effect/atom-react";
import type {
  EnvironmentId,
  OpenBotAgentTask,
  OpenBotAgentTaskMessage,
  OpenBotBot,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  ArchiveIcon,
  BotIcon,
  CheckCircle2Icon,
  ChevronDownIcon,
  ChevronRightIcon,
  ClockIcon,
  GitBranchIcon,
  LoaderCircleIcon,
  MessageSquareIcon,
  PlusIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  SendIcon,
  SquareIcon,
  XCircleIcon,
} from "lucide-react";
import { useEffect, useEffectEvent, useId, useRef, useState } from "react";

import { cn } from "../../lib/utils";
import { formatEnvironmentQueryError } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { formatRelativeTimeLabel } from "../../timestampFormat";
import ChatMarkdown from "../ChatMarkdown";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { MemberAvatar } from "./ChannelAvatar";

interface ThreadMessageCacheEntry {
  readonly loading: boolean;
  readonly error: string | null;
  readonly messages: readonly OpenBotAgentTaskMessage[];
}

function stateBadgeVariant(
  state: OpenBotAgentTask["state"],
  outcome: OpenBotAgentTask["outcome"],
): "info" | "warning" | "success" | "error" | "secondary" | "outline" {
  if (state === "running") return "info";
  if (state === "queued") return "warning";
  if (state === "closed") {
    if (outcome === "failed") return "error";
    if (outcome === "completed") return "success";
    return "outline";
  }
  if (outcome === "failed") return "error";
  if (outcome === "completed") return "success";
  return "secondary";
}

function stateLabel(task: OpenBotAgentTask, gt: ReturnType<typeof useGT>): string {
  switch (task.state) {
    case "queued":
      return gt`Queued`;
    case "running":
      return gt`Running`;
    case "idle":
      return gt`Idle`;
    case "closed":
      return gt`Closed`;
  }
}

function outcomeLabel(
  outcome: OpenBotAgentTask["outcome"],
  gt: ReturnType<typeof useGT>,
): string | null {
  switch (outcome) {
    case "completed":
      return gt`Completed`;
    case "failed":
      return gt`Failed`;
    case "interrupted":
      return gt`Stopped`;
    case null:
      return null;
  }
}

function originLabel(origin: OpenBotAgentTask["origin"], gt: ReturnType<typeof useGT>): string {
  switch (origin) {
    case "user":
      return gt`User`;
    case "agent":
      return gt`Bot`;
    case "branch":
      return gt`Branch`;
  }
}

function roleLabel(role: OpenBotAgentTaskMessage["role"], gt: ReturnType<typeof useGT>): string {
  switch (role) {
    case "user":
      return gt`You`;
    case "assistant":
      return gt`Bot`;
    case "system":
      return gt`System`;
  }
}

export function AgentTasksPanel({
  environmentId,
  bots,
  showHeading = true,
  focusTaskId = null,
}: {
  readonly environmentId: EnvironmentId;
  readonly bots: readonly OpenBotBot[];
  readonly showHeading?: boolean;
  readonly focusTaskId?: string | null | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const botSelectId = useId();
  const titleInputId = useId();
  const briefInputId = useId();

  const snapshotResult = useAtomValue(
    serverEnvironment.openbotAgentTasks({ environmentId, input: {} }),
  );
  const canOperate = useAtomValue(
    serverEnvironment.openbotAgentTaskAction.permissionAtom(environmentId),
  );
  const runAction = useAtomCommand(serverEnvironment.openbotAgentTaskAction, {
    reportFailure: false,
  });

  const activeBots = bots.filter((bot) => !bot.hiddenAt);
  const botsById = new Map(bots.map((bot) => [bot.id, bot]));

  const [showCreateForm, setShowCreateForm] = useState(false);
  const [selectedBotId, setSelectedBotId] = useState<string>("");
  const [newTitle, setNewTitle] = useState("");
  const [newBrief, setNewBrief] = useState("");
  const [starting, setStarting] = useState(false);

  const [busyTaskIds, setBusyTaskIds] = useState<Readonly<Record<string, boolean>>>({});
  const [expandedTaskIds, setExpandedTaskIds] = useState<Readonly<Record<string, boolean>>>({});
  const [messagesByTask, setMessagesByTask] = useState<
    Readonly<Record<string, ThreadMessageCacheEntry>>
  >({});
  const [replyDrafts, setReplyDrafts] = useState<Readonly<Record<string, string>>>({});
  const [branchingMessageId, setBranchingMessageId] = useState<string | null>(null);

  const [showArchived, setShowArchived] = useState(false);
  const [archivedTasks, setArchivedTasks] = useState<readonly OpenBotAgentTask[]>([]);
  const [archivedNextCursor, setArchivedNextCursor] = useState<string | null>(null);
  const [archivedTotal, setArchivedTotal] = useState<number | null>(null);
  const [archivedLoading, setArchivedLoading] = useState(false);
  const [archivedLoaded, setArchivedLoaded] = useState(false);
  const [highlightedTaskId, setHighlightedTaskId] = useState<string | null>(null);
  const focusedKeyRef = useRef<string | null>(null);

  const effectiveBotId =
    selectedBotId && activeBots.some((bot) => bot.id === selectedBotId)
      ? selectedBotId
      : (activeBots[0]?.id ?? "");

  const snapshot = AsyncResult.isSuccess(snapshotResult) ? snapshotResult.value : null;
  const tasks = snapshot?.tasks ?? [];
  const archivedCount = archivedTotal ?? snapshot?.archivedCount ?? 0;

  const setTaskBusy = (taskId: string, busy: boolean) => {
    setBusyTaskIds((current) => {
      if (busy) return { ...current, [taskId]: true };
      const next = { ...current };
      delete next[taskId];
      return next;
    });
  };

  const loadThreadMessages = async (task: OpenBotAgentTask) => {
    setMessagesByTask((current) => ({
      ...current,
      [task.id]: {
        loading: true,
        error: null,
        messages: current[task.id]?.messages ?? [],
      },
    }));
    const outcome = await runAction({
      environmentId,
      input: {
        _tag: "threadMessages",
        agentId: task.agentId,
        taskId: task.id,
      },
    });
    if (outcome._tag === "Failure") {
      setMessagesByTask((current) => ({
        ...current,
        [task.id]: {
          loading: false,
          error: formatEnvironmentQueryError(outcome.cause, m) ?? gt`Could not load task messages.`,
          messages: current[task.id]?.messages ?? [],
        },
      }));
      return;
    }
    const messages = outcome.value._tag === "messages" ? outcome.value.messages : [];
    setMessagesByTask((current) => ({
      ...current,
      [task.id]: {
        loading: false,
        error: null,
        messages,
      },
    }));
  };

  const toggleExpandTask = (task: OpenBotAgentTask) => {
    const nextExpanded = !expandedTaskIds[task.id];
    setExpandedTaskIds((current) => ({ ...current, [task.id]: nextExpanded }));
    if (nextExpanded) {
      void loadThreadMessages(task);
    }
  };

  const handleStartTask = async () => {
    if (!canOperate || starting) return;
    const title = newTitle.trim();
    const brief = newBrief.trim();
    if (!effectiveBotId || !title || !brief) return;
    setStarting(true);
    const outcome = await runAction({
      environmentId,
      input: {
        _tag: "start",
        agentId: effectiveBotId,
        title,
        brief,
        origin: "user",
      },
    });
    setStarting(false);
    if (outcome._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Could not start task thread`,
        description: formatEnvironmentQueryError(outcome.cause, m) ?? undefined,
      });
      return;
    }
    setNewTitle("");
    setNewBrief("");
    setShowCreateForm(false);
    toastManager.add({
      type: "success",
      title: gt`Task thread started`,
    });
  };

  const handleSendMessage = async (task: OpenBotAgentTask) => {
    const text = (replyDrafts[task.id] ?? "").trim();
    if (!canOperate || !text || busyTaskIds[task.id]) return;
    setTaskBusy(task.id, true);
    const outcome = await runAction({
      environmentId,
      input: {
        _tag: "message",
        agentId: task.agentId,
        taskId: task.id,
        text,
      },
    });
    setTaskBusy(task.id, false);
    if (outcome._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Could not send message`,
        description: formatEnvironmentQueryError(outcome.cause, m) ?? undefined,
      });
      return;
    }
    setReplyDrafts((current) => ({ ...current, [task.id]: "" }));
    await loadThreadMessages(task);
  };

  const handleLifecycleAction = async (
    task: OpenBotAgentTask,
    action: "stop" | "close" | "reopen",
  ) => {
    if (!canOperate || busyTaskIds[task.id]) return;
    setTaskBusy(task.id, true);
    const outcome = await runAction({
      environmentId,
      input: {
        _tag: action,
        agentId: task.agentId,
        taskId: task.id,
      },
    });
    setTaskBusy(task.id, false);
    if (outcome._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Could not update task thread`,
        description: formatEnvironmentQueryError(outcome.cause, m) ?? undefined,
      });
      return;
    }
    if (action === "reopen" && archivedLoaded) {
      setArchivedTasks((current) => current.filter((item) => item.id !== task.id));
      setArchivedTotal((current) => (current !== null ? Math.max(0, current - 1) : null));
    }
    if (action === "close" && archivedLoaded && outcome.value._tag === "task") {
      const closedTask = outcome.value.task;
      setArchivedTasks((current) => [
        closedTask,
        ...current.filter((item) => item.id !== closedTask.id),
      ]);
      setArchivedTotal((current) => (current !== null ? current + 1 : null));
    }
  };

  const handleBranchMessage = async (task: OpenBotAgentTask, message: OpenBotAgentTaskMessage) => {
    if (!canOperate || branchingMessageId !== null) return;
    setBranchingMessageId(message.id);
    const outcome = await runAction({
      environmentId,
      input: {
        _tag: "branch",
        agentId: task.agentId,
        sourceThreadId: task.threadId,
        messageId: message.id,
        title: gt`Branch: ${{ title: task.title }}`,
      },
    });
    setBranchingMessageId(null);
    if (outcome._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Could not branch task thread`,
        description: formatEnvironmentQueryError(outcome.cause, m) ?? undefined,
      });
      return;
    }
    toastManager.add({
      type: "success",
      title: gt`Branched task thread created`,
    });
    if (outcome.value._tag === "task") {
      const branched = outcome.value.task;
      setExpandedTaskIds((current) => ({ ...current, [branched.id]: true }));
      void loadThreadMessages(branched);
    }
  };

  const loadArchivedPage = async (cursor: string | null, append: boolean) => {
    if (archivedLoading) return;
    setArchivedLoading(true);
    const outcome = await runAction({
      environmentId,
      input: {
        _tag: "listArchived",
        ...(cursor !== null ? { cursor } : {}),
        limit: 20,
      },
    });
    setArchivedLoading(false);
    if (outcome._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Could not load archived tasks`,
        description: formatEnvironmentQueryError(outcome.cause, m) ?? undefined,
      });
      return;
    }
    if (outcome.value._tag === "archivedPage") {
      const page = outcome.value;
      setArchivedLoaded(true);
      setArchivedNextCursor(page.nextCursor);
      setArchivedTotal(page.total);
      setArchivedTasks((current) => {
        if (!append) return page.tasks;
        const existing = new Set(current.map((item) => item.id));
        return [...current, ...page.tasks.filter((item) => !existing.has(item.id))];
      });
    }
  };

  const toggleArchivedSection = () => {
    const nextOpen = !showArchived;
    setShowArchived(nextOpen);
    if (nextOpen && !archivedLoaded) {
      void loadArchivedPage(null, false);
    }
  };

  const applyFocusedTask = useEffectEvent(() => {
    if (!focusTaskId) return;
    const matchedActive = tasks.find(
      (task) => task.id === focusTaskId || task.threadId === focusTaskId,
    );
    const matchedArchived = archivedTasks.find(
      (task) => task.id === focusTaskId || task.threadId === focusTaskId,
    );
    const target = matchedActive ?? matchedArchived;
    if (target) {
      if (focusedKeyRef.current === `${focusTaskId}:${target.id}`) return;
      focusedKeyRef.current = `${focusTaskId}:${target.id}`;
      setExpandedTaskIds((current) => ({ ...current, [target.id]: true }));
      setHighlightedTaskId(target.id);
      void loadThreadMessages(target);
      window.requestAnimationFrame(() => {
        document
          .getElementById(`agent-task-card-${target.id}`)
          ?.scrollIntoView({ behavior: "smooth", block: "start" });
      });
      return;
    }
    if (!archivedLoaded && !archivedLoading && archivedCount > 0) {
      setShowArchived(true);
      void loadArchivedPage(null, false);
    }
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Auto-expand, load, and scroll to the targeted agent task when opened from global search.
  useEffect(() => {
    if (!focusTaskId) return;
    if (tasks.length < 0 && archivedTasks.length < 0 && archivedLoaded) return;
    queueMicrotask(() => {
      applyFocusedTask();
    });
  }, [focusTaskId, tasks.length, archivedTasks.length, archivedLoaded]);

  const renderTaskCard = (task: OpenBotAgentTask) => {
    const bot = botsById.get(task.agentId) ?? null;
    const busy = Boolean(busyTaskIds[task.id]);
    const expanded = Boolean(expandedTaskIds[task.id]);
    const threadEntry = messagesByTask[task.id];
    const replyDraft = replyDrafts[task.id] ?? "";
    const outcomeText = outcomeLabel(task.outcome, gt);
    const isRunningOrQueued = task.state === "running" || task.state === "queued";
    const isClosed = task.state === "closed";

    return (
      <li
        key={task.id}
        id={`agent-task-card-${task.id}`}
        className={cn(
          "scroll-mt-4 rounded-lg border border-border bg-background/70 transition-colors",
          highlightedTaskId === task.id &&
            "border-primary/60 bg-primary/5 ring-2 ring-inset ring-primary/40",
        )}
      >
        <div className="flex flex-wrap items-start justify-between gap-3 p-3">
          <div className="min-w-0 flex-1 space-y-1.5">
            <div className="flex flex-wrap items-center gap-1.5">
              <Badge size="sm" variant={stateBadgeVariant(task.state, task.outcome)}>
                {task.state === "running" ? (
                  <LoaderCircleIcon className="size-3 animate-spin" aria-hidden />
                ) : task.state === "queued" ? (
                  <ClockIcon className="size-3" aria-hidden />
                ) : task.outcome === "completed" ? (
                  <CheckCircle2Icon className="size-3" aria-hidden />
                ) : task.outcome === "failed" ? (
                  <XCircleIcon className="size-3" aria-hidden />
                ) : null}
                <span>{stateLabel(task, gt)}</span>
              </Badge>
              {outcomeText ? (
                <Badge size="sm" variant="outline">
                  {outcomeText}
                </Badge>
              ) : null}
              <Badge size="sm" variant="secondary">
                {task.origin === "branch" ? <GitBranchIcon className="size-3" aria-hidden /> : null}
                <span>{originLabel(task.origin, gt)}</span>
              </Badge>
              {task.queuedCount > 0 ? (
                <Badge size="sm" variant="warning">
                  <T>
                    <Var>{task.queuedCount}</Var> queued
                  </T>
                </Badge>
              ) : null}
            </div>

            <div className="text-sm font-medium text-foreground wrap-anywhere">{task.title}</div>

            <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              {bot ? (
                <span className="inline-flex items-center gap-1.5">
                  <MemberAvatar
                    environmentId={environmentId}
                    id={bot.id}
                    name={bot.name}
                    avatarUrl={bot.avatarUrl}
                    avatarSeed={bot.avatarSeed}
                    avatarHue={bot.avatarHue}
                    className="size-4"
                  />
                  <span>{bot.name}</span>
                </span>
              ) : (
                <span className="inline-flex items-center gap-1">
                  <BotIcon className="size-3.5" aria-hidden />
                  <span>{task.agentId}</span>
                </span>
              )}
              {task.updatedAt ? (
                <>
                  <span aria-hidden>·</span>
                  <span>{formatRelativeTimeLabel(task.updatedAt, undefined, m)}</span>
                </>
              ) : null}
            </div>

            {task.progress ? (
              <p className="text-xs text-muted-foreground wrap-anywhere">{task.progress}</p>
            ) : null}
            {task.error ? (
              <p className="text-xs text-destructive wrap-anywhere">{task.error}</p>
            ) : null}
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
            <Button
              type="button"
              size="xs"
              variant={expanded ? "secondary" : "outline"}
              onClick={() => toggleExpandTask(task)}
            >
              <MessageSquareIcon className="size-3" aria-hidden />
              <T>Messages</T>
            </Button>
            {canOperate && isRunningOrQueued ? (
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={busy}
                onClick={() => void handleLifecycleAction(task, "stop")}
              >
                <SquareIcon className="size-3" aria-hidden />
                <T>Stop</T>
              </Button>
            ) : null}
            {canOperate && !isClosed ? (
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={busy}
                onClick={() => void handleLifecycleAction(task, "close")}
              >
                <ArchiveIcon className="size-3" aria-hidden />
                <T>Close</T>
              </Button>
            ) : null}
            {canOperate && isClosed ? (
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={busy}
                onClick={() => void handleLifecycleAction(task, "reopen")}
              >
                <RotateCcwIcon className="size-3" aria-hidden />
                <T>Reopen</T>
              </Button>
            ) : null}
          </div>
        </div>

        {expanded ? (
          <div className="border-t border-border bg-muted/20 p-3 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-muted-foreground">
                <T>Task thread</T>
              </span>
              <Button
                type="button"
                size="xs"
                variant="ghost"
                disabled={threadEntry?.loading}
                onClick={() => void loadThreadMessages(task)}
              >
                <RefreshCwIcon className="size-3" aria-hidden />
                <T>Refresh</T>
              </Button>
            </div>

            {threadEntry?.loading && threadEntry.messages.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                <T>Loading messages…</T>
              </p>
            ) : threadEntry?.error ? (
              <p className="text-xs text-destructive">{threadEntry.error}</p>
            ) : !threadEntry || threadEntry.messages.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                <T>No messages yet.</T>
              </p>
            ) : (
              <ol className="max-h-64 space-y-2 overflow-y-auto pr-1">
                {threadEntry.messages.map((message) => (
                  <li
                    key={message.id}
                    className="rounded-md border border-border/70 bg-background/80 p-2.5 text-xs space-y-1.5"
                  >
                    <div className="flex items-center justify-between gap-2 text-muted-foreground">
                      <span className="font-medium text-foreground">
                        {roleLabel(message.role, gt)}
                      </span>
                      <div className="flex items-center gap-2">
                        <span>{formatRelativeTimeLabel(message.createdAt, undefined, m)}</span>
                        {canOperate ? (
                          <Button
                            type="button"
                            size="xs"
                            variant="ghost"
                            disabled={branchingMessageId !== null}
                            onClick={() => void handleBranchMessage(task, message)}
                          >
                            <GitBranchIcon className="size-3" aria-hidden />
                            <T>Branch</T>
                          </Button>
                        ) : null}
                      </div>
                    </div>
                    {message.role === "user" ? (
                      <p className="whitespace-pre-wrap text-foreground/90 wrap-anywhere">
                        {message.text}
                      </p>
                    ) : (
                      <div className="min-w-0 text-xs text-foreground/90">
                        <ChatMarkdown
                          text={message.text}
                          cwd={bot?.workspacePath}
                          environmentId={environmentId}
                        />
                      </div>
                    )}
                  </li>
                ))}
              </ol>
            )}

            {canOperate && !isClosed ? (
              <form
                className="flex items-end gap-2"
                onSubmit={(event) => {
                  event.preventDefault();
                  void handleSendMessage(task);
                }}
              >
                <div className="min-w-0 flex-1">
                  <Textarea
                    rows={2}
                    disabled={busy}
                    aria-label={gt`Send follow-up message`}
                    placeholder={gt`Send a follow-up to this task thread…`}
                    value={replyDraft}
                    onChange={(event) =>
                      setReplyDrafts((current) => ({ ...current, [task.id]: event.target.value }))
                    }
                    onKeyDown={(event) => {
                      if (
                        event.key === "Enter" &&
                        !event.shiftKey &&
                        !event.nativeEvent.isComposing
                      ) {
                        event.preventDefault();
                        void handleSendMessage(task);
                      }
                    }}
                  />
                </div>
                <Button type="submit" size="sm" disabled={busy || !replyDraft.trim()}>
                  <SendIcon className="size-3.5" aria-hidden />
                  <T>Send</T>
                </Button>
              </form>
            ) : null}
          </div>
        ) : null}
      </li>
    );
  };

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        {showHeading ? (
          <div className="space-y-0.5">
            <h3 className="text-sm font-semibold text-foreground">
              <T>Agent task threads</T>
            </h3>
            <p className="text-xs text-muted-foreground">
              <T>Isolated task threads that bots can run, branch, close, and reopen.</T>
            </p>
          </div>
        ) : (
          <div />
        )}
        {canOperate ? (
          <Button
            type="button"
            size="xs"
            variant={showCreateForm ? "secondary" : "default"}
            disabled={activeBots.length === 0}
            onClick={() => setShowCreateForm((open) => !open)}
          >
            <PlusIcon className="size-3.5" aria-hidden />
            <T>New task thread</T>
          </Button>
        ) : null}
      </div>

      {showCreateForm && canOperate ? (
        <form
          className="space-y-3 rounded-lg border border-border bg-muted/30 p-3.5"
          onSubmit={(event) => {
            event.preventDefault();
            void handleStartTask();
          }}
        >
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <Label htmlFor={botSelectId}>
                <T>Bot</T>
              </Label>
              <Select
                value={effectiveBotId}
                onValueChange={(value) => {
                  if (value !== null) setSelectedBotId(value);
                }}
              >
                <SelectTrigger id={botSelectId} size="sm">
                  <SelectValue placeholder={gt`Select a bot`} />
                </SelectTrigger>
                <SelectPopup>
                  {activeBots.map((bot) => (
                    <SelectItem key={bot.id} value={bot.id}>
                      {bot.name}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </div>
            <div className="space-y-1">
              <Label htmlFor={titleInputId}>
                <T>Title</T>
              </Label>
              <Input
                id={titleInputId}
                size="sm"
                placeholder={gt`Short summary of the task`}
                value={newTitle}
                onChange={(event) => setNewTitle(event.target.value)}
              />
            </div>
          </div>

          <div className="space-y-1">
            <Label htmlFor={briefInputId}>
              <T>Brief</T>
            </Label>
            <Textarea
              id={briefInputId}
              rows={3}
              placeholder={gt`Describe the goal, constraints, and expected output…`}
              value={newBrief}
              onChange={(event) => setNewBrief(event.target.value)}
            />
          </div>

          <div className="flex items-center justify-end gap-2">
            <Button
              type="button"
              size="xs"
              variant="ghost"
              disabled={starting}
              onClick={() => setShowCreateForm(false)}
            >
              <T>Cancel</T>
            </Button>
            <Button
              type="submit"
              size="xs"
              disabled={starting || !effectiveBotId || !newTitle.trim() || !newBrief.trim()}
            >
              <SendIcon className="size-3" aria-hidden />
              {starting ? <T>Starting…</T> : <T>Start task</T>}
            </Button>
          </div>
        </form>
      ) : null}

      {AsyncResult.isFailure(snapshotResult) ? (
        <p className="text-xs text-destructive">
          {formatEnvironmentQueryError(snapshotResult.cause, m) ?? gt`Could not load agent tasks.`}
        </p>
      ) : snapshot === null ? (
        <p className="text-xs text-muted-foreground">
          <T>Loading task threads…</T>
        </p>
      ) : tasks.length === 0 ? (
        <div className="rounded-lg border border-dashed border-border px-4 py-6 text-center text-xs text-muted-foreground">
          <T>No active agent task threads.</T>
        </div>
      ) : (
        <ul className="space-y-2">{tasks.map(renderTaskCard)}</ul>
      )}

      {archivedCount > 0 || archivedTasks.length > 0 ? (
        <div className="space-y-2 border-t border-border pt-3">
          <button
            type="button"
            className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-foreground"
            onClick={toggleArchivedSection}
          >
            {showArchived ? (
              <ChevronDownIcon className="size-3.5" aria-hidden />
            ) : (
              <ChevronRightIcon className="size-3.5" aria-hidden />
            )}
            <T>
              Archived task threads (<Var>{archivedCount}</Var>)
            </T>
          </button>

          {showArchived ? (
            <div className="space-y-2">
              {archivedLoading && archivedTasks.length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  <T>Loading archived task threads…</T>
                </p>
              ) : archivedTasks.length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  <T>No archived task threads.</T>
                </p>
              ) : (
                <ul className="space-y-2">{archivedTasks.map(renderTaskCard)}</ul>
              )}
              {archivedNextCursor !== null ? (
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={archivedLoading}
                  onClick={() => void loadArchivedPage(archivedNextCursor, true)}
                >
                  {archivedLoading ? <T>Loading…</T> : <T>Load more</T>}
                </Button>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
