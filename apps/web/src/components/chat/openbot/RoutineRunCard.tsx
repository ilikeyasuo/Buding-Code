import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { Plural, T, Var, part, plural, useGT } from "gt-react";
import {
  ArrowUpRightIcon,
  CalendarClockIcon,
  CheckCircle2Icon,
  ChevronRightIcon,
  Clock3Icon,
  EllipsisIcon,
  MessageCircleIcon,
  MinusIcon,
  PuzzleIcon,
  SquareIcon,
  TriangleAlertIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useId, useState } from "react";

import { cn } from "../../../lib/utils";
import { serverEnvironment } from "../../../state/server";
import { openOpenBotWorkspaceModal } from "../../sidebar/OpenBotWorkspaceModalsHost";
import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../../ui/menu";
import { Spinner } from "../../ui/spinner";

export type OpenBotRoutineRunStatus =
  | "queued"
  | "running"
  | "needs-attention"
  | "succeeded"
  | "failed"
  | "cancelled"
  | "interrupted";

export type OpenBotRoutineRunRequestKind = "approval" | "question" | "takeover";

export interface OpenBotRoutineRunEntry {
  readonly runId: string;
  readonly routineId: string;
  readonly routineName: string;
  readonly status: OpenBotRoutineRunStatus;
  readonly startedAt: string;
  readonly endedAt?: string | null | undefined;
  readonly progress?: string | undefined;
  readonly instruction?: string | undefined;
  readonly answer?: string | undefined;
  readonly failure?: string | undefined;
  readonly request?: OpenBotRoutineRunRequestKind | undefined;
  readonly question?: string | undefined;
  readonly threadId?: string | undefined;
  readonly agentId?: string | undefined;
  readonly channelId?: string | undefined;
}

export interface OpenBotRoutineRunCardData {
  readonly kind: "routine-run";
  readonly runs: ReadonlyArray<OpenBotRoutineRunEntry>;
}

type NormalizedRunStatus = "queued" | "running" | "waiting" | "completed" | "failed" | "stopped";

const STATUS_TO_ICON: Record<OpenBotRoutineRunStatus, NormalizedRunStatus> = {
  queued: "queued",
  running: "running",
  "needs-attention": "waiting",
  succeeded: "completed",
  failed: "failed",
  cancelled: "stopped",
  interrupted: "stopped",
};

const EMPTY_ROUTINES_ATOM = Atom.make<null>(null).pipe(
  Atom.withLabel("openbot-routine-run-card-empty"),
);

function isRoutineRunActive(run: Pick<OpenBotRoutineRunEntry, "status">): boolean {
  return run.status === "running" || run.status === "needs-attention" || run.status === "queued";
}

function parseTimestamp(value: string | null | undefined, fallback: number): number {
  if (!value) return fallback;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function formatDuration(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1_000));
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = String(totalSeconds % 60).padStart(2, "0");
  return `${minutes}m ${seconds}s`;
}

function useLiveClock(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- ticks 1-second timer while any routine run is active
  useEffect(() => {
    if (!active) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => {
      const delay = 1_000 - (Date.now() % 1_000);
      timer = setTimeout(() => {
        setNow(Date.now());
        schedule();
      }, delay);
    };
    schedule();
    return () => {
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [active]);
  return now;
}

function RunStatusGlyph({
  status,
  label,
}: {
  readonly status: NormalizedRunStatus;
  readonly label: string;
}) {
  return (
    <span
      role="img"
      aria-label={label}
      data-state={status}
      className={cn(
        "flex size-5 shrink-0 items-center justify-center rounded-full",
        status === "completed" && "text-success",
        status === "failed" && "text-destructive",
        status === "waiting" && "text-warning-foreground",
        status === "running" && "text-primary",
        (status === "queued" || status === "stopped") && "text-muted-foreground",
      )}
    >
      {status === "queued" ? (
        <Clock3Icon className="size-3.5" aria-hidden />
      ) : status === "waiting" ? (
        <TriangleAlertIcon className="size-3.5" aria-hidden />
      ) : status === "running" ? (
        <Spinner className="size-3.5" />
      ) : status === "completed" ? (
        <CheckCircle2Icon className="size-3.5" aria-hidden />
      ) : status === "failed" ? (
        <XIcon className="size-3.5" aria-hidden />
      ) : (
        <MinusIcon className="size-3.5" aria-hidden />
      )}
    </span>
  );
}

export interface RoutineRunCardProps {
  readonly environmentId: EnvironmentId;
  readonly data: OpenBotRoutineRunCardData;
  readonly botId?: string | null | undefined;
  readonly channelId?: string | null | undefined;
  readonly onOpenRoutine?: ((routine: { routineId: string; name: string }) => void) | undefined;
  readonly onOpenThread?: ((run: OpenBotRoutineRunEntry) => void) | undefined;
  readonly onStopRun?: ((run: OpenBotRoutineRunEntry) => Promise<void> | void) | undefined;
}

export function RoutineRunCard({
  environmentId,
  data,
  botId,
  channelId,
  onOpenRoutine,
  onOpenThread,
  onStopRun,
}: RoutineRunCardProps) {
  const gt = useGT();
  const listId = useId();
  const [choice, setChoice] = useState<boolean | undefined>(undefined);

  const firstRun = data.runs[0];
  const targetChannelId = firstRun?.channelId ?? channelId ?? null;
  const targetBotId = firstRun?.agentId ?? botId ?? null;
  const target = targetChannelId
    ? { channelId: targetChannelId }
    : targetBotId
      ? { botId: targetBotId }
      : null;

  const routinesResult = useAtomValue(
    target
      ? serverEnvironment.openbotChannelRoutinesLive({ environmentId, input: target })
      : EMPTY_ROUTINES_ATOM,
  );
  const knownRoutineIds = new Set(
    routinesResult && AsyncResult.isSuccess(routinesResult)
      ? routinesResult.value.routines.map((entry) => entry.id)
      : [],
  );

  const statusLabel = (run: OpenBotRoutineRunEntry): string => {
    if (run.request === "approval") return gt`Waiting for approval`;
    if (run.request === "question") return gt`Waiting for answer`;
    if (run.request === "takeover") return gt`Waiting for takeover`;
    switch (run.status) {
      case "queued":
        return gt`Queued`;
      case "running":
        return gt`Running`;
      case "needs-attention":
        return gt`Needs attention`;
      case "succeeded":
        return gt`Succeeded`;
      case "failed":
        return gt`Failed`;
      case "cancelled":
        return gt`Cancelled`;
      case "interrupted":
        return gt`Interrupted`;
    }
  };

  const openActionLabel = (request: OpenBotRoutineRunRequestKind | undefined): string => {
    if (request === "approval") return gt`Review approval`;
    if (request === "question") return gt`Answer question`;
    if (request === "takeover") return gt`Take over browser`;
    return gt`Open routine thread`;
  };

  const rows = data.runs.map((run) => {
    const normalizedStatus: NormalizedRunStatus = run.request
      ? "waiting"
      : STATUS_TO_ICON[run.status];
    const stateLabel = statusLabel(run);
    let activityText = stateLabel;
    let activityGlyph: "tool" | "text" | null = null;
    if (normalizedStatus === "waiting") {
      activityText = run.question ?? stateLabel;
      activityGlyph = "text";
    } else if (normalizedStatus === "running") {
      if (run.progress) {
        activityText = run.progress;
        activityGlyph = "tool";
      } else if (run.instruction) {
        activityText = run.instruction;
        activityGlyph = "text";
      }
    } else if (normalizedStatus === "failed" && run.failure) {
      activityText = run.failure;
    } else if (normalizedStatus === "completed" && run.answer) {
      activityText = run.answer;
      activityGlyph = "text";
    }
    return {
      run,
      status: normalizedStatus,
      stateLabel,
      activityText,
      activityGlyph,
      active: isRoutineRunActive(run),
    };
  });

  const total = rows.length;
  const runningCount = rows.filter((row) => row.active).length;
  const failedCount = rows.filter((row) => row.status === "failed").length;
  const stoppedCount = rows.filter((row) => row.status === "stopped").length;
  const finishedCount = total - runningCount;
  const doneCount = Math.max(0, finishedCount - failedCount - stoppedCount);
  const now = useLiveClock(runningCount > 0);

  const single = total === 1;
  const expanded = single || (choice ?? runningCount > 0);

  const groupStart = rows.reduce(
    (min, row) => Math.min(min, parseTimestamp(row.run.startedAt, now)),
    now,
  );
  const groupEnd =
    runningCount > 0
      ? now
      : rows.reduce(
          (max, row) => Math.max(max, parseTimestamp(row.run.endedAt, Number.NaN)),
          Number.NEGATIVE_INFINITY,
        );
  const groupElapsed = Number.isFinite(groupEnd) ? formatDuration(groupEnd - groupStart) : null;

  const openRoutineSettings = (run: OpenBotRoutineRunEntry) => {
    if (onOpenRoutine) {
      onOpenRoutine({ routineId: run.routineId, name: run.routineName });
      return;
    }
    openOpenBotWorkspaceModal("schedule", { itemId: run.routineId });
  };

  if (total === 0) return null;

  return (
    <section
      role="group"
      aria-label={gt`Routines`}
      data-single-routine={single ? "" : undefined}
      className="flex w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-border/80 bg-card text-sm text-card-foreground"
    >
      {!single ? (
        <button
          type="button"
          aria-expanded={expanded}
          aria-controls={expanded ? listId : undefined}
          onClick={() => setChoice(!expanded)}
          className="flex w-full items-center gap-2 border-b border-border/60 bg-muted/25 px-3 py-2 text-left text-xs hover:bg-muted/40"
        >
          <span className="min-w-0 flex-1 truncate font-medium text-foreground">
            {runningCount > 0 ? (
              <Plural
                n={total}
                one={
                  <T>
                    Running <Var>{total}</Var> routine
                  </T>
                }
              >
                <T>
                  Running <Var>{total}</Var> routines
                </T>
              </Plural>
            ) : (
              <Plural
                n={total}
                one={
                  <T>
                    Ran <Var>{total}</Var> routine
                  </T>
                }
              >
                <T>
                  Ran <Var>{total}</Var> routines
                </T>
              </Plural>
            )}
          </span>
          {runningCount > 0 ? (
            <Badge size="sm" variant="info">
              {gt`${{ finished: finishedCount }}/${{ total }}`}
            </Badge>
          ) : (
            <Badge size="sm" variant={failedCount > 0 ? "error" : "secondary"}>
              {[
                doneCount > 0 ? gt`${{ count: doneCount }} done` : null,
                stoppedCount > 0 ? gt`${{ count: stoppedCount }} stopped` : null,
                failedCount > 0
                  ? gt`${plural(
                      { count: failedCount },
                      {
                        one: part`${{ count: failedCount }} failed`,
                        other: part`${{ count: failedCount }} failed`,
                      },
                    )}`
                  : null,
              ]
                .filter((partText): partText is string => Boolean(partText))
                .join(" · ")}
            </Badge>
          )}
          {groupElapsed ? (
            <span className="shrink-0 font-mono text-2xs tabular-nums text-muted-foreground">
              {groupElapsed}
            </span>
          ) : null}
          <ChevronRightIcon
            className={cn(
              "size-3.5 shrink-0 text-muted-foreground transition-transform",
              expanded && "rotate-90",
            )}
            aria-hidden
          />
        </button>
      ) : null}

      {expanded ? (
        <ul id={listId} className="divide-y divide-border/50">
          {rows.map(({ run, status, stateLabel, activityText, activityGlyph, active }) => {
            const elapsed =
              active || run.endedAt
                ? formatDuration(
                    parseTimestamp(active ? null : run.endedAt, now) -
                      parseTimestamp(run.startedAt, now),
                  )
                : null;
            const canOpenSettings =
              knownRoutineIds.size === 0 || knownRoutineIds.has(run.routineId);
            const canOpenThread = Boolean(onOpenThread && run.threadId);
            const canStop = Boolean(onStopRun && active);
            const hasMenu = canOpenSettings || canOpenThread || canStop;

            return (
              <li
                key={run.runId}
                data-run-id={run.runId}
                className="flex items-center gap-2 px-3 py-2"
              >
                <button
                  type="button"
                  disabled={!canOpenThread}
                  onClick={() => {
                    if (canOpenThread) onOpenThread?.(run);
                  }}
                  className={cn(
                    "flex min-w-0 flex-1 items-center gap-2.5 text-left",
                    canOpenThread && "cursor-pointer hover:opacity-90",
                  )}
                >
                  <RunStatusGlyph status={status} label={stateLabel} />
                  <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="truncate text-xs font-medium text-foreground">
                      {run.routineName}
                    </span>
                    <span className="flex min-w-0 items-center gap-1 text-xs text-muted-foreground">
                      {activityGlyph === "tool" ? (
                        <PuzzleIcon className="size-3 shrink-0" aria-hidden />
                      ) : activityGlyph === "text" ? (
                        <MessageCircleIcon className="size-3 shrink-0" aria-hidden />
                      ) : null}
                      <span className={cn("truncate", status === "failed" && "text-destructive")}>
                        {activityText}
                      </span>
                    </span>
                  </span>
                  {elapsed ? (
                    <span className="shrink-0 font-mono text-2xs tabular-nums text-muted-foreground">
                      {elapsed}
                    </span>
                  ) : null}
                  {canOpenThread ? (
                    <ChevronRightIcon
                      className="size-3.5 shrink-0 text-muted-foreground"
                      aria-hidden
                    />
                  ) : null}
                </button>

                {hasMenu ? (
                  <Menu>
                    <MenuTrigger
                      render={
                        <Button
                          type="button"
                          size="icon-xs"
                          variant="ghost"
                          aria-label={gt`More actions for ${{ name: run.routineName }}`}
                        />
                      }
                    >
                      <EllipsisIcon className="size-3.5" aria-hidden />
                    </MenuTrigger>
                    <MenuPopup align="end">
                      {canOpenThread ? (
                        <MenuItem onClick={() => onOpenThread?.(run)}>
                          <ArrowUpRightIcon aria-hidden />
                          {openActionLabel(run.request)}
                        </MenuItem>
                      ) : null}
                      {canOpenSettings ? (
                        <MenuItem onClick={() => openRoutineSettings(run)}>
                          <CalendarClockIcon aria-hidden />
                          <T>Routine settings</T>
                        </MenuItem>
                      ) : null}
                      {canStop ? (
                        <>
                          {canOpenThread || canOpenSettings ? <MenuSeparator /> : null}
                          <MenuItem onClick={() => void onStopRun?.(run)}>
                            <SquareIcon aria-hidden />
                            <T context="verb, stops a running routine">Stop</T>
                          </MenuItem>
                        </>
                      ) : null}
                    </MenuPopup>
                  </Menu>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}
    </section>
  );
}
