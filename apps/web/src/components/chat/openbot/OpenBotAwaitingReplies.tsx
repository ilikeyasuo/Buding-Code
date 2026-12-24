import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OpenBotBot } from "@t3tools/contracts/openbot";
import type { OpenBotAgentTask } from "@t3tools/contracts/openbotAgentTasks";
import type { OpenBotQueueItem } from "@t3tools/contracts/openbotRuntime";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { T, useGT, Var } from "gt-react";
import {
  CheckCircle2Icon,
  ChevronDownIcon,
  ChevronRightIcon,
  ClockIcon,
  SquareIcon,
  XCircleIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useEffectEvent, useState } from "react";

import { cn } from "../../../lib/utils";
import { serverEnvironment } from "../../../state/server";
import { useAtomCommand } from "../../../state/use-atom-command";
import { MemberAvatar } from "../../channels/ChannelAvatar";
import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import { Spinner } from "../../ui/spinner";

const PREVIEW_LIMIT = 160;

export type AwaitingReplyState = "asked" | "working" | "replied" | "failed" | "stopped";

function awaitingReplyEnded(state: AwaitingReplyState): boolean {
  return state === "replied" || state === "failed" || state === "stopped";
}

export interface AwaitingReplyItem {
  readonly id: string;
  readonly agent?: Pick<
    OpenBotBot,
    "id" | "name" | "avatarUrl" | "avatarSeed" | "avatarHue"
  > | null;
  readonly name: string;
  readonly state: AwaitingReplyState;
  readonly preview?: string | undefined;
  readonly detail?: string | undefined;
  readonly stopTarget?:
    | { readonly kind: "task"; readonly agentId: string; readonly taskId: string }
    | { readonly kind: "delivery"; readonly agentId: string; readonly deliveryId: string }
    | undefined;
}

function previewText(text: string): string {
  const result = /^\s*Result:[ \t]*(.*?)(?=^\s*Evidence:|(?![\s\S]))/imsu.exec(text)?.[1]?.trim();
  const compact = (result || text).replace(/\s+/gu, " ").trim();
  return compact.length > PREVIEW_LIMIT ? `${compact.slice(0, PREVIEW_LIMIT)}…` : compact;
}

function queueStatusToState(status: OpenBotQueueItem["status"]): AwaitingReplyState | null {
  switch (status) {
    case "queued":
      return "asked";
    case "starting":
    case "running":
      return "working";
    case "completed":
      return "replied";
    case "cancelled":
      return "stopped";
    case "failed":
    case "interrupted":
      return "failed";
  }
}

function taskToAwaitingState(task: OpenBotAgentTask): AwaitingReplyState | null {
  if (task.state === "queued") return "asked";
  if (task.state === "running") return "working";
  if (task.state === "idle" && task.outcome === "completed") return "replied";
  if (task.outcome === "failed") return "failed";
  if (task.outcome === "interrupted") return "stopped";
  return null;
}

function deriveAgentAwaitingReplies(input: {
  readonly selfBot: Pick<OpenBotBot, "id" | "name">;
  readonly threadId: string | null;
  readonly bots: ReadonlyArray<
    Pick<OpenBotBot, "id" | "name" | "avatarUrl" | "avatarSeed" | "avatarHue">
  >;
  readonly tasks: ReadonlyArray<OpenBotAgentTask>;
  readonly queueItems: ReadonlyArray<OpenBotQueueItem>;
  readonly fallbackName: string;
  readonly readsNextLabel: string;
}): readonly AwaitingReplyItem[] {
  const botsById = new Map(input.bots.map((bot) => [bot.id, bot]));
  const items: AwaitingReplyItem[] = [];
  const seen = new Set<string>();

  for (const task of input.tasks) {
    const isChildOfThread = input.threadId !== null && task.parentThreadId === input.threadId;
    const isDelegatedBySelf =
      task.origin === "agent" &&
      (isChildOfThread || (task.agentId === input.selfBot.id && task.closedAt === null));
    if (!isChildOfThread && !isDelegatedBySelf) continue;
    if (task.closedAt !== null) continue;
    const state = taskToAwaitingState(task);
    if (!state) continue;
    const id = `task:${task.id}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const bot = botsById.get(task.agentId) ?? null;
    items.push({
      id,
      agent: bot,
      name: bot?.name ?? input.fallbackName,
      state,
      preview: previewText(task.progress || task.title),
      ...(state === "replied" ? { detail: input.readsNextLabel } : {}),
      ...(!awaitingReplyEnded(state)
        ? { stopTarget: { kind: "task" as const, agentId: task.agentId, taskId: task.id } }
        : {}),
    });
  }

  for (const delivery of input.queueItems) {
    if (delivery.channelId !== null || delivery.senderKind !== "agent") continue;
    const state = delivery.status === "queued" ? "replied" : queueStatusToState(delivery.status);
    if (!state) continue;
    const id = `delivery:${delivery.deliveryId}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const bot = botsById.get(delivery.agentId) ?? null;
    items.push({
      id,
      agent: bot,
      name: bot?.name ?? input.fallbackName,
      state,
      preview: previewText(delivery.text),
      ...(state === "replied" ? { detail: input.readsNextLabel } : {}),
      ...(delivery.status === "queued"
        ? {
            stopTarget: {
              kind: "delivery" as const,
              agentId: delivery.agentId,
              deliveryId: delivery.deliveryId,
            },
          }
        : {}),
    });
  }

  return items;
}

export function deriveThreadAwaitingReplies(input: {
  readonly task: OpenBotAgentTask;
  readonly allTasks: ReadonlyArray<OpenBotAgentTask>;
  readonly bots: ReadonlyArray<
    Pick<OpenBotBot, "id" | "name" | "avatarUrl" | "avatarSeed" | "avatarHue">
  >;
  readonly fallbackName: string;
  readonly readsNextLabel: string;
}): readonly AwaitingReplyItem[] {
  const botsById = new Map(input.bots.map((bot) => [bot.id, bot]));
  const items: AwaitingReplyItem[] = [];
  for (const child of input.allTasks) {
    if (child.id === input.task.id) continue;
    if (child.parentThreadId !== input.task.threadId) continue;
    if (child.closedAt !== null) continue;
    const state = taskToAwaitingState(child);
    if (!state) continue;
    const bot = botsById.get(child.agentId) ?? null;
    items.push({
      id: `task:${child.id}`,
      agent: bot,
      name: bot?.name ?? input.fallbackName,
      state,
      preview: previewText(child.progress || child.title),
      ...(state === "replied" ? { detail: input.readsNextLabel } : {}),
      ...(!awaitingReplyEnded(state)
        ? { stopTarget: { kind: "task" as const, agentId: child.agentId, taskId: child.id } }
        : {}),
    });
  }
  return items;
}

function StateMark({ state }: { readonly state: AwaitingReplyState }) {
  switch (state) {
    case "working":
      return <Spinner className="size-3" />;
    case "asked":
      return <ClockIcon className="size-3 text-muted-foreground" aria-hidden />;
    case "replied":
      return <CheckCircle2Icon className="size-3 text-success" aria-hidden />;
    case "failed":
    case "stopped":
      return <XCircleIcon className="size-3 text-destructive" aria-hidden />;
  }
}

export function OpenBotAwaitingRepliesBar({
  environmentId,
  items,
  stoppingIds,
  onStop,
  onDismiss,
  className,
}: {
  readonly environmentId: EnvironmentId;
  readonly items: readonly AwaitingReplyItem[];
  readonly stoppingIds?: ReadonlySet<string> | undefined;
  readonly onStop?: ((item: AwaitingReplyItem) => void) | undefined;
  readonly onDismiss?: (() => void) | undefined;
  readonly className?: string | undefined;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(true);

  if (items.length === 0) return null;

  const total = items.length;
  const done = items.filter((item) => item.state === "replied").length;
  const failed = items.filter((item) => item.state === "failed" || item.state === "stopped").length;
  const settled = items.every((item) => awaitingReplyEnded(item.state));
  const endedWithFailure = failed > 0 && done + failed === total;
  const workingItem = items.find((item) => item.state === "working") ?? null;

  return (
    <section
      data-openbot-awaiting-replies="true"
      aria-label={gt`Waiting for replies`}
      className={cn(
        "rounded-lg border border-border/70 bg-muted/35 px-2.5 py-2 text-xs",
        className,
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left font-medium text-foreground"
          aria-expanded={open}
          onClick={() => setOpen((value) => !value)}
        >
          {open ? (
            <ChevronDownIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
          ) : (
            <ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
          )}
          <span className="truncate">
            {endedWithFailure ? (
              <T>Replies finished</T>
            ) : workingItem ? (
              <T>
                Waiting for <Var>{workingItem.name}</Var>
              </T>
            ) : (
              <T>Waiting for replies</T>
            )}
          </span>
          <Badge size="sm" variant={endedWithFailure ? "error" : "secondary"}>
            {done}/{total}
          </Badge>
        </button>
        {settled && onDismiss ? (
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            aria-label={gt`Dismiss awaiting replies`}
            onClick={onDismiss}
          >
            <XIcon className="size-3" aria-hidden />
          </Button>
        ) : null}
      </div>

      {open ? (
        <ol className="mt-2 space-y-1.5">
          {items.map((item) => {
            const isStopping = stoppingIds?.has(item.id) === true;
            const canStop = item.stopTarget !== undefined && onStop !== undefined;
            return (
              <li
                key={item.id}
                className="flex flex-wrap items-center gap-2 rounded-md border border-border/50 bg-background/70 px-2 py-1.5"
              >
                {item.agent ? (
                  <MemberAvatar
                    environmentId={environmentId}
                    id={item.agent.id}
                    name={item.agent.name}
                    avatarUrl={item.agent.avatarUrl}
                    avatarSeed={item.agent.avatarSeed}
                    avatarHue={item.agent.avatarHue}
                    className="size-4 shrink-0"
                  />
                ) : null}
                <span className="font-medium text-foreground">{item.name}</span>
                {item.preview ? (
                  <span className="min-w-0 flex-1 truncate text-muted-foreground">
                    {item.preview}
                  </span>
                ) : (
                  <span className="flex-1" />
                )}
                {item.detail ? (
                  <span className="text-2xs text-muted-foreground">{item.detail}</span>
                ) : null}
                <span className="inline-flex items-center gap-1 text-2xs text-muted-foreground">
                  <StateMark state={item.state} />
                  {item.state === "asked" ? (
                    <T>Asked</T>
                  ) : item.state === "working" ? (
                    <T>Working</T>
                  ) : item.state === "replied" ? (
                    <T>Replied</T>
                  ) : item.state === "stopped" ? (
                    <T>Stopped</T>
                  ) : (
                    <T>Failed</T>
                  )}
                </span>
                {canStop ? (
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    disabled={isStopping}
                    onClick={() => onStop(item)}
                  >
                    <SquareIcon className="size-3" aria-hidden />
                    <T>Stop</T>
                  </Button>
                ) : null}
              </li>
            );
          })}
        </ol>
      ) : null}
    </section>
  );
}

/** Inline awaiting-replies bar for a Bot DM thread in ChatView. */
export function BotDmAwaitingRepliesBar({
  environmentId,
  bot,
  threadId,
  activeTurnRunning,
}: {
  readonly environmentId: EnvironmentId;
  readonly bot: Pick<OpenBotBot, "id" | "name">;
  readonly threadId: ThreadId;
  readonly activeTurnRunning: boolean;
}) {
  const gt = useGT();
  const botsResult = useAtomValue(serverEnvironment.openbotBotsLive({ environmentId, input: {} }));
  const tasksResult = useAtomValue(
    serverEnvironment.openbotAgentTasks({ environmentId, input: {} }),
  );
  const canOperate = useAtomValue(
    serverEnvironment.openbotAgentTaskAction.permissionAtom(environmentId),
  );
  const runTaskAction = useAtomCommand(serverEnvironment.openbotAgentTaskAction);
  const runQueueAction = useAtomCommand(serverEnvironment.openbotQueueAction, {
    reportFailure: false,
  });

  const [queueItems, setQueueItems] = useState<readonly OpenBotQueueItem[]>([]);
  const [dismissedIds, setDismissedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [stoppingIds, setStoppingIds] = useState<ReadonlySet<string>>(() => new Set());

  const fetchQueue = useEffectEvent(async (envId: EnvironmentId, agentId: string) => {
    const result = await runQueueAction({
      environmentId: envId,
      input: { _tag: "list", agentId },
    });
    if (result._tag === "Success") {
      setQueueItems(result.value.snapshot.deliveries);
    }
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Refresh pending agent-to-agent mailbox replies when entering a Bot DM or while a turn is running.
  useEffect(() => {
    let active = true;
    queueMicrotask(() => {
      if (active) void fetchQueue(environmentId, bot.id);
    });
    if (!activeTurnRunning) {
      return () => {
        active = false;
      };
    }
    const timer = window.setInterval(() => {
      void fetchQueue(environmentId, bot.id);
    }, 3000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [environmentId, bot.id, activeTurnRunning]);

  const bots = AsyncResult.getOrElse(botsResult, () => null)?.bots ?? [];
  const tasks = AsyncResult.getOrElse(tasksResult, () => null)?.tasks ?? [];

  const allItems = deriveAgentAwaitingReplies({
    selfBot: bot,
    threadId,
    bots,
    tasks,
    queueItems,
    fallbackName: gt`Bot`,
    readsNextLabel: gt`${{ name: bot.name }} reads it next`,
  });
  const visibleItems = allItems.filter((item) => !dismissedIds.has(item.id));

  if (visibleItems.length === 0) return null;

  const handleStop = async (item: AwaitingReplyItem) => {
    if (!canOperate || !item.stopTarget) return;
    const target = item.stopTarget;
    setStoppingIds((prev) => new Set([...prev, item.id]));
    const clearStopping = () => {
      setStoppingIds((prev) => {
        const next = new Set(prev);
        next.delete(item.id);
        return next;
      });
    };
    if (target.kind === "task") {
      await runTaskAction({
        environmentId,
        input: {
          _tag: "stop",
          agentId: target.agentId,
          taskId: target.taskId,
        },
      }).finally(clearStopping);
      return;
    }
    const result = await runQueueAction({
      environmentId,
      input: {
        _tag: "cancel",
        agentId: target.agentId,
        deliveryId: target.deliveryId,
      },
    }).finally(clearStopping);
    if (result._tag === "Success") {
      setQueueItems(result.value.snapshot.deliveries);
    }
  };

  return (
    <OpenBotAwaitingRepliesBar
      environmentId={environmentId}
      items={visibleItems}
      stoppingIds={stoppingIds}
      onStop={canOperate ? (item) => void handleStop(item) : undefined}
      onDismiss={() => setDismissedIds(new Set(allItems.map((item) => item.id)))}
      className="mb-2"
    />
  );
}
