import { useAtomValue } from "@effect/atom-react";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { resolveThreadWorkingStartedAt } from "@t3tools/client-runtime/state/models";
import { openBotDirectThreads } from "@t3tools/client-runtime/state/thread-status";
import {
  type EnvironmentId,
  type OpenBotBot,
  type OpenBotChannelSummary,
  type OpenBotChannelTask,
  type OpenBotChannelTaskAction,
  type ThreadId,
} from "@t3tools/contracts";
import { channelTaskInstructionPreview } from "@t3tools/shared/openbotChannelPresentation";
import { useNavigate } from "@tanstack/react-router";
import { AsyncResult, Atom } from "effect/reactivity";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  AlertCircleIcon,
  ArrowUpRightIcon,
  BotIcon,
  CheckCircle2Icon,
  ClockIcon,
  HashIcon,
  ListTodoIcon,
  PauseCircleIcon,
  PlayIcon,
  RotateCwIcon,
  SearchIcon,
  SendIcon,
  SquareIcon,
  XCircleIcon,
  XIcon,
} from "lucide-react";
import { useId, useState } from "react";

import { requestConfirmDialog } from "../../confirmDialog";
import { useNewThreadHandler } from "../../hooks/useHandleNewThread";
import { resolveThreadAttentionKind } from "../../state/botActivitySummary";
import type { OpenBotEnvironment } from "../../state/botProjects";
import { formatEnvironmentQueryError } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { environmentThreadShells } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { formatRelativeTimeLabel } from "../../timestampFormat";
import { AgentTasksPanel } from "../channels/AgentTasksPanel";
import { botLook, MemberAvatar } from "../channels/ChannelAvatar";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { Label } from "../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";

type TaskFilterBucket = "all" | "working" | "waiting" | "stopped" | "done";
type TaskBucket = Exclude<TaskFilterBucket, "all">;
type TaskDisplayStatus =
  | "running"
  | "queued"
  | "waiting"
  | "retrying"
  | "approval"
  | "input"
  | "paused"
  | "completed"
  | "failed"
  | "cancelled";

interface WorkspaceChannelTaskItem {
  readonly kind: "channel";
  readonly key: string;
  readonly bucket: TaskBucket;
  readonly displayStatus: TaskDisplayStatus;
  readonly title: string;
  readonly channel: OpenBotChannelSummary;
  readonly task: OpenBotChannelTask;
  readonly ownerBot: OpenBotBot | null;
  readonly ownerName: string | null;
  readonly error: string | null;
  readonly retryAttempt: number | null;
  readonly retryLimit: number | null;
  readonly updatedAt: string;
}

interface WorkspaceThreadTaskItem {
  readonly kind: "thread";
  readonly key: string;
  readonly bucket: TaskBucket;
  readonly displayStatus: TaskDisplayStatus;
  readonly title: string;
  readonly threadId: ThreadId;
  readonly ownerBot: OpenBotBot;
  readonly ownerName: string;
  readonly error: null;
  readonly retryAttempt: null;
  readonly retryLimit: null;
  readonly updatedAt: string;
}

type WorkspaceTaskItem = WorkspaceChannelTaskItem | WorkspaceThreadTaskItem;

const BUCKET_PRIORITY: Readonly<Record<TaskBucket, number>> = {
  working: 0,
  waiting: 1,
  stopped: 2,
  done: 3,
};

function classifyChannelTask(task: OpenBotChannelTask): {
  readonly bucket: TaskBucket;
  readonly displayStatus: TaskDisplayStatus;
} {
  switch (task.state) {
    case "running":
      return { bucket: "working", displayStatus: "running" };
    case "queued":
      return { bucket: "working", displayStatus: "queued" };
    case "waiting":
      return {
        bucket: "waiting",
        displayStatus: task.retry?.at != null ? "retrying" : "waiting",
      };
    case "paused":
      return { bucket: "stopped", displayStatus: "paused" };
    case "completed":
      return { bucket: "done", displayStatus: "completed" };
    case "failed":
      return { bucket: "done", displayStatus: "failed" };
    case "cancelled":
      return { bucket: "done", displayStatus: "cancelled" };
  }
}

const environmentTasksAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get) => {
    const botsResult = get(serverEnvironment.openbotBotsLive({ environmentId, input: {} }));
    const channelsResult = get(serverEnvironment.openbotChannelsLive({ environmentId, input: {} }));
    const bots = AsyncResult.getOrElse(botsResult, () => null)?.bots ?? [];
    const channels = AsyncResult.getOrElse(channelsResult, () => null)?.channels ?? [];
    const botsById = new Map(bots.map((bot) => [bot.id, bot]));
    const liveChannels = channels.filter((channel) => !channel.archived);

    const items: WorkspaceTaskItem[] = [];
    let channelsLoading = channelsResult._tag === "Initial";

    for (const channel of liveChannels) {
      const pageResult = get(
        serverEnvironment.openbotChannelLive({ environmentId, input: { channelId: channel.id } }),
      );
      if (pageResult._tag === "Initial") {
        channelsLoading = true;
        continue;
      }
      const page = AsyncResult.getOrElse(pageResult, () => null);
      if (!page) continue;

      const messageAtById = new Map(
        page.messages.map((entry) => [entry.id, entry.message.createdAt]),
      );

      for (const task of page.tasks) {
        const ownerBot = task.ownerAgentId ? (botsById.get(task.ownerAgentId) ?? null) : null;
        const ownerName = ownerBot?.name ?? task.ownerAgentId;
        const { bucket, displayStatus } = classifyChannelTask(task);
        const title = channelTaskInstructionPreview(
          task.instruction,
          task.ownerAgentId,
          ownerName ?? "",
        );
        const updatedAt =
          messageAtById.get(task.requestMessageId) ?? channel.lastMessage?.at ?? channel.createdAt;
        items.push({
          kind: "channel",
          key: `channel:${channel.id}:${task.id}`,
          bucket,
          displayStatus,
          title,
          channel,
          task,
          ownerBot,
          ownerName,
          error: task.error,
          retryAttempt: task.retry ? task.retry.attempt : null,
          retryLimit: task.retry ? task.retry.limit : null,
          updatedAt,
        });
      }
    }

    const threads = get(environmentThreadShells.quietThreadShellsAtom);
    const direct = openBotDirectThreads(threads);
    for (const bot of bots) {
      if (bot.hiddenAt != null) continue;
      const dms = direct(environmentId, bot);
      let recentDoneAdded = 0;
      for (const dm of dms) {
        const working = resolveThreadWorkingStartedAt(dm) !== null;
        const attention = resolveThreadAttentionKind(dm);
        let bucket: TaskBucket;
        let displayStatus: TaskDisplayStatus;
        if (working) {
          bucket = "working";
          displayStatus = "running";
        } else if (attention === "approval") {
          bucket = "waiting";
          displayStatus = "approval";
        } else if (attention === "input") {
          bucket = "waiting";
          displayStatus = "input";
        } else if (attention === "failed") {
          bucket = "done";
          displayStatus = "failed";
        } else {
          if (recentDoneAdded >= 3) continue;
          recentDoneAdded += 1;
          bucket = "done";
          displayStatus = "completed";
        }
        items.push({
          kind: "thread",
          key: `thread:${dm.id}`,
          bucket,
          displayStatus,
          title: dm.title,
          threadId: dm.id,
          ownerBot: bot,
          ownerName: bot.name,
          error: null,
          retryAttempt: null,
          retryLimit: null,
          updatedAt: dm.updatedAt,
        });
      }
    }

    items.sort(
      (left, right) =>
        BUCKET_PRIORITY[left.bucket] - BUCKET_PRIORITY[right.bucket] ||
        right.updatedAt.localeCompare(left.updatedAt),
    );

    return { bots, liveChannels, items, loading: channelsLoading };
  }),
);

function TaskStatusBadge({ status }: { readonly status: TaskDisplayStatus }) {
  switch (status) {
    case "running":
      return (
        <Badge variant="success" size="sm">
          <T>Running</T>
        </Badge>
      );
    case "queued":
      return (
        <Badge variant="info" size="sm">
          <T>Queued</T>
        </Badge>
      );
    case "retrying":
      return (
        <Badge variant="warning" size="sm">
          <T>Retrying</T>
        </Badge>
      );
    case "waiting":
      return (
        <Badge variant="warning" size="sm">
          <T>Waiting</T>
        </Badge>
      );
    case "approval":
      return (
        <Badge variant="warning" size="sm">
          <T>Needs approval</T>
        </Badge>
      );
    case "input":
      return (
        <Badge variant="warning" size="sm">
          <T>Needs input</T>
        </Badge>
      );
    case "paused":
      return (
        <Badge variant="secondary" size="sm">
          <T>Paused</T>
        </Badge>
      );
    case "completed":
      return (
        <Badge variant="outline" size="sm">
          <T>Completed</T>
        </Badge>
      );
    case "failed":
      return (
        <Badge variant="error" size="sm">
          <T>Failed</T>
        </Badge>
      );
    case "cancelled":
      return (
        <Badge variant="secondary" size="sm">
          <T>Canceled</T>
        </Badge>
      );
  }
}

function TaskStatusIcon({ status }: { readonly status: TaskDisplayStatus }) {
  switch (status) {
    case "running":
    case "queued":
      return <span aria-hidden className="size-2 shrink-0 rounded-full bg-success" />;
    case "waiting":
    case "retrying":
    case "approval":
    case "input":
      return <ClockIcon className="size-3.5 shrink-0 text-warning-foreground" aria-hidden />;
    case "paused":
      return <PauseCircleIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />;
    case "completed":
      return <CheckCircle2Icon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />;
    case "failed":
      return <AlertCircleIcon className="size-3.5 shrink-0 text-destructive" aria-hidden />;
    case "cancelled":
      return <XCircleIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />;
  }
}

function EnvironmentTasksPanel({
  environment,
  showLabel,
  close,
  initialTab = "live",
  focusTaskId = null,
}: {
  readonly environment: OpenBotEnvironment;
  readonly showLabel: boolean;
  readonly close: () => void;
  readonly initialTab?: "live" | "agent-threads" | undefined;
  readonly focusTaskId?: string | null | undefined;
}) {
  const { environmentId } = environment;
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const createThread = useNewThreadHandler();
  const promptId = useId();

  const data = useAtomValue(environmentTasksAtom(environmentId));
  const agentTasksResult = useAtomValue(
    serverEnvironment.openbotAgentTasks({ environmentId, input: {} }),
  );
  const agentTaskCount = AsyncResult.isSuccess(agentTasksResult)
    ? agentTasksResult.value.tasks.length
    : 0;
  const [sectionTab, setSectionTab] = useState<"live" | "agent-threads">(initialTab);
  const canOperateTasks = useAtomValue(
    serverEnvironment.actOnOpenBotChannelTask.permissionAtom(environmentId),
  );
  const canSendChannel = useAtomValue(
    serverEnvironment.sendOpenBotChannelMessage.permissionAtom(environmentId),
  );
  const actOnTask = useAtomCommand(serverEnvironment.actOnOpenBotChannelTask, {
    reportFailure: false,
  });
  const sendChannelMessage = useAtomCommand(serverEnvironment.sendOpenBotChannelMessage, {
    reportFailure: false,
  });

  const [targetKey, setTargetKey] = useState<string>("");
  const [instruction, setInstruction] = useState("");
  const [dispatching, setDispatching] = useState(false);
  const [filter, setFilter] = useState<TaskFilterBucket>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [busyTaskKey, setBusyTaskKey] = useState<string | null>(null);

  const visibleBots = data.bots.filter((bot) => bot.hiddenAt == null);
  const dispatchTargets = [
    ...visibleBots.map((bot) => ({
      key: `bot:${bot.id}`,
      kind: "bot" as const,
      id: bot.id,
      label: bot.name,
      bot,
    })),
    ...(canSendChannel
      ? data.liveChannels.map((channel) => ({
          key: `channel:${channel.id}`,
          kind: "channel" as const,
          id: channel.id,
          label: `#${channel.name}`,
          channel,
        }))
      : []),
  ];

  const effectiveTarget =
    dispatchTargets.find((target) => target.key === targetKey) ?? dispatchTargets[0] ?? null;

  const targetLabelOf = (key: string) =>
    dispatchTargets.find((target) => target.key === key)?.label ?? key;

  const handleDispatch = async () => {
    const text = instruction.trim();
    if (!text || !effectiveTarget || dispatching) return;
    setDispatching(true);
    if (effectiveTarget.kind === "channel") {
      const result = await sendChannelMessage({
        environmentId,
        input: {
          channelId: effectiveTarget.id,
          text,
          recipientAgentId: null,
          replyToMessageId: null,
          attachments: [],
        },
      });
      setDispatching(false);
      if (result._tag === "Failure") {
        toastManager.add({
          type: "error",
          title: gt`Could not dispatch task`,
          description: formatEnvironmentQueryError(result.cause, m) ?? undefined,
        });
        return;
      }
      setInstruction("");
      toastManager.add({
        type: "success",
        title: gt`Task dispatched to ${{ target: effectiveTarget.label }}`,
      });
      return;
    }

    const draft = await createThread(
      scopeProjectRef(environmentId, effectiveTarget.bot.projectId),
      { prompt: text },
    ).catch(() => null);
    setDispatching(false);
    if (draft) {
      setInstruction("");
      toastManager.add({
        type: "success",
        title: gt`Task dispatched to ${{ target: effectiveTarget.label }}`,
      });
      close();
    }
  };

  const runTaskAction = async (
    item: WorkspaceChannelTaskItem,
    action: OpenBotChannelTaskAction,
  ) => {
    if (!canOperateTasks || busyTaskKey !== null) return;
    if (action === "cancel") {
      const confirmed = await requestConfirmDialog(
        `${gt`Cancel task?`}\n${item.title}: ${gt`You cannot continue canceled tasks.`}`,
        { variant: "destructive" },
      );
      if (!confirmed) return;
    }
    setBusyTaskKey(item.key);
    const result = await actOnTask({
      environmentId,
      input: {
        channelId: item.channel.id,
        taskId: item.task.id,
        action,
        recipientAgentId: null,
      },
    });
    setBusyTaskKey(null);
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Could not update task`,
        description: formatEnvironmentQueryError(result.cause, m) ?? undefined,
      });
    }
  };

  const openTaskTarget = (item: WorkspaceTaskItem) => {
    close();
    if (item.kind === "channel") {
      void navigate({
        to: "/channels/$environmentId/$channelId",
        params: { environmentId, channelId: item.channel.id },
      });
      return;
    }
    void navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId, threadId: item.threadId },
    });
  };

  const counts = {
    all: data.items.length,
    working: data.items.filter((item) => item.bucket === "working").length,
    waiting: data.items.filter((item) => item.bucket === "waiting").length,
    stopped: data.items.filter((item) => item.bucket === "stopped").length,
    done: data.items.filter((item) => item.bucket === "done").length,
  };

  const needle = searchQuery.trim().toLowerCase();
  const filteredItems = data.items.filter((item) => {
    if (filter !== "all" && item.bucket !== filter) return false;
    if (!needle) return true;
    const channelText =
      item.kind === "channel" ? `#${item.channel.name} ${item.channel.title}` : "";
    const haystack =
      `${item.title} ${item.ownerName ?? ""} ${channelText} ${item.error ?? ""}`.toLowerCase();
    return haystack.includes(needle);
  });

  return (
    <section className="space-y-4">
      {showLabel ? <h3 className="text-sm font-semibold">{environment.label}</h3> : null}

      <div className="flex flex-wrap items-center gap-1.5 border-b border-border pb-2.5">
        <Button
          type="button"
          size="xs"
          variant={sectionTab === "live" ? "secondary" : "ghost"}
          onClick={() => setSectionTab("live")}
        >
          <T>Live &amp; channel tasks</T>
          <Badge size="sm" variant="outline">
            {counts.all}
          </Badge>
        </Button>
        <Button
          type="button"
          size="xs"
          variant={sectionTab === "agent-threads" ? "secondary" : "ghost"}
          onClick={() => setSectionTab("agent-threads")}
        >
          <T>Agent task threads</T>
          <Badge size="sm" variant="outline">
            {agentTaskCount}
          </Badge>
        </Button>
      </div>

      {sectionTab === "agent-threads" ? (
        <AgentTasksPanel
          environmentId={environmentId}
          bots={data.bots}
          showHeading={false}
          focusTaskId={focusTaskId}
        />
      ) : (
        <>
          <form
            className="grid gap-3 rounded-xl border bg-card p-3.5"
            onSubmit={(event) => {
              event.preventDefault();
              void handleDispatch();
            }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Label htmlFor={promptId}>
                <T>Dispatch a new task</T>
              </Label>
              {dispatchTargets.length > 0 && effectiveTarget ? (
                <div className="min-w-44">
                  <Select
                    value={effectiveTarget.key}
                    onValueChange={(value) => {
                      if (value) setTargetKey(value);
                    }}
                  >
                    <SelectTrigger size="sm" aria-label={gt`Target bot or channel`}>
                      <SelectValue>{(value: string) => targetLabelOf(value)}</SelectValue>
                    </SelectTrigger>
                    <SelectPopup align="end">
                      {dispatchTargets.map((target) => (
                        <SelectItem key={target.key} value={target.key}>
                          <span className="inline-flex items-center gap-1.5">
                            {target.kind === "channel" ? (
                              <HashIcon className="size-3.5 text-muted-foreground" aria-hidden />
                            ) : (
                              <BotIcon className="size-3.5 text-muted-foreground" aria-hidden />
                            )}
                            <span>{target.label}</span>
                          </span>
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                </div>
              ) : null}
            </div>
            <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
              <div className="min-w-0 flex-1">
                <Textarea
                  id={promptId}
                  rows={2}
                  value={instruction}
                  disabled={dispatching || effectiveTarget === null}
                  placeholder={
                    effectiveTarget
                      ? gt`Ask ${{ target: effectiveTarget.label }} to run a task…`
                      : gt`Create a bot or channel to dispatch tasks…`
                  }
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                      event.preventDefault();
                      void handleDispatch();
                    }
                  }}
                  onChange={(event) => setInstruction(event.target.value)}
                />
              </div>
              <Button
                type="submit"
                size="sm"
                disabled={
                  dispatching || effectiveTarget === null || instruction.trim().length === 0
                }
              >
                <SendIcon className="size-3.5" aria-hidden />
                {dispatching ? <T>Dispatching…</T> : <T>Dispatch</T>}
              </Button>
            </div>
          </form>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  { id: "all", label: gt`All`, count: counts.all },
                  { id: "working", label: gt`Working`, count: counts.working },
                  { id: "waiting", label: gt`Waiting`, count: counts.waiting },
                  { id: "stopped", label: gt`Stopped`, count: counts.stopped },
                  { id: "done", label: gt`Done`, count: counts.done },
                ] as const
              ).map((pill) => (
                <Button
                  key={pill.id}
                  type="button"
                  size="xs-pill"
                  variant={filter === pill.id ? "default" : "outline"}
                  aria-pressed={filter === pill.id}
                  onClick={() => setFilter(pill.id)}
                >
                  <span>{pill.label}</span>
                  <span className="tabular-nums opacity-75">{pill.count}</span>
                </Button>
              ))}
            </div>

            <div className="w-full sm:w-64">
              <InputGroup>
                <InputGroupAddon align="inline-start">
                  <SearchIcon className="size-3.5 text-muted-foreground" aria-hidden />
                </InputGroupAddon>
                <InputGroupInput
                  type="search"
                  size="sm"
                  value={searchQuery}
                  aria-label={gt`Search tasks`}
                  placeholder={gt`Search tasks…`}
                  onChange={(event) => setSearchQuery(event.target.value)}
                />
                {searchQuery.length > 0 ? (
                  <InputGroupAddon align="inline-end">
                    <Button
                      type="button"
                      size="icon-micro"
                      variant="ghost"
                      aria-label={gt`Clear search`}
                      onClick={() => setSearchQuery("")}
                    >
                      <XIcon className="size-3" aria-hidden />
                    </Button>
                  </InputGroupAddon>
                ) : null}
              </InputGroup>
            </div>
          </div>

          {data.loading && data.items.length === 0 ? (
            <p className="py-8 text-center text-sm text-muted-foreground">
              <T>Loading tasks…</T>
            </p>
          ) : filteredItems.length === 0 ? (
            <div className="rounded-xl border border-dashed px-4 py-10 text-center">
              <p className="text-sm font-medium text-foreground">
                {data.items.length === 0 ? (
                  <T>No workspace tasks yet</T>
                ) : (
                  <T>No tasks match this filter</T>
                )}
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                {data.items.length === 0 ? (
                  <T>
                    Dispatch a task above or message any bot or channel to see live activity here.
                  </T>
                ) : (
                  <T>Try clearing your search or switching status filters.</T>
                )}
              </p>
            </div>
          ) : (
            <ul className="divide-y rounded-xl border bg-card">
              {filteredItems.map((item) => {
                const busy = busyTaskKey === item.key;
                const channelTask = item.kind === "channel" ? item : null;
                const canContinue =
                  channelTask !== null &&
                  canOperateTasks &&
                  (channelTask.task.state === "paused" || channelTask.task.state === "failed");
                const canRetryNow =
                  channelTask !== null &&
                  canOperateTasks &&
                  channelTask.task.state === "waiting" &&
                  channelTask.task.retry !== undefined;
                const canStop =
                  channelTask !== null &&
                  canOperateTasks &&
                  (channelTask.task.state === "running" || channelTask.task.state === "queued");
                const canCancel =
                  channelTask !== null &&
                  canOperateTasks &&
                  (channelTask.task.state === "queued" ||
                    channelTask.task.state === "running" ||
                    channelTask.task.state === "waiting" ||
                    channelTask.task.state === "paused");

                return (
                  <li
                    key={item.key}
                    className="flex flex-wrap items-start justify-between gap-3 p-3"
                  >
                    <div className="min-w-0 flex-1 space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <TaskStatusIcon status={item.displayStatus} />
                        <button
                          type="button"
                          onClick={() => openTaskTarget(item)}
                          className="min-w-0 flex-1 truncate text-start text-sm font-medium text-foreground underline-offset-2 hover:underline"
                        >
                          {item.title}
                        </button>
                        <TaskStatusBadge status={item.displayStatus} />
                      </div>

                      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                        {item.ownerBot ? (
                          <span className="inline-flex items-center gap-1.5">
                            <MemberAvatar
                              id={item.ownerBot.id}
                              name={item.ownerBot.name}
                              {...botLook(environmentId, data.bots, item.ownerBot.id)}
                              className="size-4 text-3xs"
                            />
                            <span className="font-medium text-foreground">
                              {item.ownerBot.name}
                            </span>
                          </span>
                        ) : item.ownerName ? (
                          <span>{item.ownerName}</span>
                        ) : null}
                        {item.kind === "channel" ? (
                          <span className="inline-flex items-center gap-0.5 rounded-md bg-muted/60 px-1.5 py-0.5 text-foreground">
                            <HashIcon className="size-3 text-muted-foreground" aria-hidden />
                            <span>{item.channel.name}</span>
                          </span>
                        ) : (
                          <span>
                            <T>Direct message</T>
                          </span>
                        )}
                        {item.retryAttempt !== null && item.retryLimit !== null ? (
                          <span className="tabular-nums">
                            <T>
                              Retry <Var>{item.retryAttempt}</Var>/<Var>{item.retryLimit}</Var>
                            </T>
                          </span>
                        ) : null}
                        {item.updatedAt ? (
                          <>
                            <span aria-hidden>·</span>
                            <span>{formatRelativeTimeLabel(item.updatedAt, undefined, m)}</span>
                          </>
                        ) : null}
                      </div>

                      {item.error ? (
                        <p className="line-clamp-2 text-xs text-destructive wrap-anywhere">
                          {item.error}
                        </p>
                      ) : null}
                    </div>

                    <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                      {canContinue && channelTask ? (
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          disabled={busy}
                          onClick={() => void runTaskAction(channelTask, "resume")}
                        >
                          <PlayIcon className="size-3" aria-hidden />
                          <T>Continue</T>
                        </Button>
                      ) : null}
                      {canRetryNow && channelTask ? (
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          disabled={busy}
                          onClick={() => void runTaskAction(channelTask, "retry-now")}
                        >
                          <RotateCwIcon className="size-3" aria-hidden />
                          <T>Retry</T>
                        </Button>
                      ) : null}
                      {canStop && channelTask ? (
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          disabled={busy}
                          onClick={() => void runTaskAction(channelTask, "stop")}
                        >
                          <SquareIcon className="size-3" aria-hidden />
                          <T>Stop</T>
                        </Button>
                      ) : null}
                      {canCancel && channelTask ? (
                        <Button
                          type="button"
                          size="xs"
                          variant="destructive-outline"
                          disabled={busy}
                          onClick={() => void runTaskAction(channelTask, "cancel")}
                        >
                          <XIcon className="size-3" aria-hidden />
                          <T>Cancel</T>
                        </Button>
                      ) : null}
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost"
                        onClick={() => openTaskTarget(item)}
                      >
                        <span>
                          <T>Open</T>
                        </span>
                        <ArrowUpRightIcon className="size-3" aria-hidden />
                      </Button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </>
      )}
    </section>
  );
}

export default function BotTasksPage({
  environments,
  close,
  initialTab,
  focusTaskId = null,
}: {
  readonly environments: readonly OpenBotEnvironment[];
  readonly close: () => void;
  readonly initialTab?: "live" | "agent-threads" | undefined;
  readonly focusTaskId?: string | null | undefined;
}) {
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogPopup className="sm:max-w-5xl">
        <DialogHeader>
          <DialogTitle>
            <span className="inline-flex items-center gap-2">
              <ListTodoIcon className="size-4" aria-hidden />
              <T>Tasks</T>
            </span>
          </DialogTitle>
          <DialogDescription>
            <T>Dispatch tasks and triage live work across all bots and channels.</T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="space-y-6">
            {environments.map((environment) => (
              <EnvironmentTasksPanel
                key={environment.environmentId}
                environment={environment}
                showLabel={environments.length > 1}
                close={close}
                initialTab={initialTab}
                focusTaskId={focusTaskId}
              />
            ))}
          </div>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
