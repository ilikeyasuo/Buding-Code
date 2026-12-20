import { useAtomValue } from "@effect/atom-react";
import type {
  EnvironmentId,
  OpenBotRoutineCalendar,
  OpenBotRoutineSchedule,
} from "@t3tools/contracts";
import {
  calendarEntries,
  calendarLabels as labels,
  calendarSlot,
  calendarToday,
  calendarWindow,
  type CalendarEntry,
  type CalendarSelection,
  type CalendarView,
} from "@t3tools/shared/openbotRoutineCalendar";
import { routineScheduleSummary } from "@t3tools/shared/openbotRoutineSchedule";
import type { WorkflowCommand } from "@t3tools/shared/openbotWorkflowDraft";
import { AsyncResult } from "effect/reactivity";
import { T, useGT, useLocale, useMessages } from "gt-react";
import { ChevronLeftIcon, ChevronRightIcon, PlusIcon, WorkflowIcon } from "lucide-react";
import { useState } from "react";
import { requestConfirmDialog } from "../../confirmDialog";
import { useNowMinute } from "../../hooks/useNowMinute";
import type { OpenBotEnvironment } from "../../state/botProjects";
import { formatEnvironmentQueryError } from "../../state/query";
import { WorkspaceQueryFailure } from "./WorkspaceReadOnlyBanner";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { ChannelRoutines } from "../channels/ChannelRoutines";
import { Button } from "../ui/button";
import { Dialog, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../ui/dialog";
import { Tooltip, TooltipTrigger, TooltipPopup } from "../ui/tooltip";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import type { LocalWorkflow } from "./BotWorkflows";
import { WorkflowEditor } from "./WorkflowEditor";

export type CalendarWorkflow = {
  readonly workflowId: string;
  readonly nodeId: string;
  readonly name: string;
  readonly timezone: string;
  readonly schedule: OpenBotRoutineSchedule;
  readonly runs: readonly string[];
};

function calendarWorkflowsOf(
  calendar: OpenBotRoutineCalendar & { readonly workflows?: readonly CalendarWorkflow[] },
): readonly CalendarWorkflow[] {
  return calendar.workflows ?? [];
}

function localDayOf(date: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    timeZone,
  }).formatToParts(date);
  const year = parts.find((part) => part.type == "year")?.value ?? "0000";
  const month = parts.find((part) => part.type == "month")?.value ?? "01";
  const day = parts.find((part) => part.type == "day")?.value ?? "01";
  return `${year}-${month}-${day}`;
}

type WorkflowScheduleEntry = {
  readonly kind: "workflow";
  readonly id: string;
  readonly at: string;
  readonly day: string;
  readonly time: string;
  readonly workflow: CalendarWorkflow;
};

type RoutineScheduleEntry = CalendarEntry & {
  readonly kind: "routine";
  readonly at: string;
};

type ScheduleEntry = RoutineScheduleEntry | WorkflowScheduleEntry;

export default function BotSchedule({
  environments,
  close,
  onOpenWorkflow,
  workflowsByEnvironment,
}: {
  environments: readonly OpenBotEnvironment[];
  close: () => void;
  onOpenWorkflow?: (environmentId: EnvironmentId, workflowId: string) => void;
  workflowsByEnvironment?: ReadonlyMap<EnvironmentId, readonly CalendarWorkflow[]>;
}) {
  const m = useMessages();
  const locale = useLocale();
  const minute = useNowMinute();
  const today = calendarToday(minute);
  const [anchor, setAnchor] = useState(today);
  const [view, setView] = useState<CalendarView>("week");
  const range = calendarWindow(anchor, view, locale);
  const showDay = (day: string) => {
    setAnchor(day);
    setView("day");
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogPopup className="sm:max-w-6xl">
        <DialogHeader>
          <DialogTitle>{m(labels.title)}</DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 pb-3">
            <div className="flex items-center gap-1">
              <Button variant="outline" size="sm" onClick={() => setAnchor(today)}>
                {m(labels.today)}
              </Button>
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label={m(labels.previous)}
                onClick={() => setAnchor(range.move(-1))}
              >
                <ChevronLeftIcon aria-hidden />
              </Button>
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label={m(labels.next)}
                onClick={() => setAnchor(range.move(1))}
              >
                <ChevronRightIcon aria-hidden />
              </Button>
            </div>
            <div className="mr-auto">
              <h3 className="text-sm font-medium">{range.title}</h3>
              <p className="text-xs text-muted-foreground">{range.zone.replaceAll("_", " ")}</p>
            </div>
            <div className="flex gap-1">
              {(["day", "week", "month"] as const).map((mode) => (
                <Button
                  key={mode}
                  size="sm"
                  variant={view == mode ? "secondary" : "ghost"}
                  aria-pressed={view == mode}
                  onClick={() => setView(mode)}
                >
                  {m(labels[mode])}
                </Button>
              ))}
            </div>
          </div>
          {range.changeDay ? (
            <p className="mb-2 text-xs text-muted-foreground">
              {m(labels.clock)} · {range.date(range.changeDay)}
            </p>
          ) : null}
          <div className="space-y-6">
            {environments.map((environment) => (
              <ScheduleGrid
                key={environment.environmentId}
                environment={environment}
                showLabel={environments.length > 1}
                range={range}
                view={view}
                minute={minute}
                today={today}
                showDay={showDay}
                onOpenWorkflow={onOpenWorkflow}
                extraWorkflows={workflowsByEnvironment?.get(environment.environmentId)}
              />
            ))}
          </div>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}

const dots = {
  active: "bg-primary",
  paused: "bg-muted-foreground/45",
  completed: "bg-success",
  failed: "bg-destructive",
};

function ScheduleWorkflowDialog({
  environment,
  workflowId,
  onSelectWorkflow,
  onClose,
}: {
  environment: OpenBotEnvironment;
  workflowId: string;
  onSelectWorkflow: (id: string) => void;
  onClose: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { environmentId } = environment;
  const [local, setLocal] = useState<LocalWorkflow | null>(null);
  const [busy, setBusy] = useState(false);
  const command = useAtomCommand(serverEnvironment.openbotWorkflowAction);
  const params = { environmentId, input: { workflowId } };
  const detail = useAtomValue(serverEnvironment.openbotWorkflowDetail(params));
  const runs = useAtomValue(serverEnvironment.openbotWorkflowRuns(params));
  const act: WorkflowCommand = async (input) => {
    if (busy) return null;
    setBusy(true);
    const result = await command({ environmentId, input });
    setBusy(false);
    return result._tag == "Success" ? result.value : null;
  };
  const leave = async () => {
    if (
      busy ||
      (local?.dirty &&
        !(await requestConfirmDialog(gt`Discard unsaved workflow changes?`, {
          variant: "destructive",
        })))
    )
      return;
    setLocal(null);
    onClose();
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) void leave();
      }}
    >
      <DialogPopup className="sm:max-w-6xl">
        <DialogHeader>
          <DialogTitle>
            <T>Workflow</T>
          </DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <fieldset className="min-w-0" disabled={busy} aria-busy={busy}>
            {AsyncResult.isFailure(detail) ? (
              <p role="alert">{formatEnvironmentQueryError(detail.cause, m)}</p>
            ) : AsyncResult.isFailure(runs) ? (
              <p role="alert">{formatEnvironmentQueryError(runs.cause, m)}</p>
            ) : !AsyncResult.isSuccess(detail) || !AsyncResult.isSuccess(runs) ? (
              <T>Loading…</T>
            ) : detail.value.needsNewerApp ? (
              <p role="alert">
                <T>Update the host to edit this workflow.</T>
              </p>
            ) : (
              <WorkflowEditor
                environment={environment}
                detail={detail.value}
                page={runs.value}
                local={local}
                update={setLocal}
                onCreated={(id) => {
                  setLocal(null);
                  onSelectWorkflow(id);
                }}
                act={act}
                busy={busy}
              />
            )}
          </fieldset>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}

function ScheduleGrid({
  environment,
  showLabel,
  range,
  view,
  minute,
  today,
  showDay,
  onOpenWorkflow,
  extraWorkflows,
}: {
  environment: OpenBotEnvironment;
  showLabel: boolean;
  range: ReturnType<typeof calendarWindow>;
  view: CalendarView;
  minute: string;
  today: string;
  showDay: (day: string) => void;
  onOpenWorkflow?: ((environmentId: EnvironmentId, workflowId: string) => void) | undefined;
  extraWorkflows?: readonly CalendarWorkflow[] | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  const { environmentId } = environment;
  const result = useAtomValue(
    serverEnvironment.openbotRoutineCalendar({ environmentId, input: range.input }),
  );
  const allowed = useAtomValue(
    serverEnvironment.changeOpenBotChannelRoutine.permissionAtom(environmentId),
  );
  const workflowAllowed = useAtomValue(
    serverEnvironment.openbotWorkflowAction.permissionAtom(environmentId),
  );
  const [selection, select] = useState<CalendarSelection | null>(null);
  const [openedWorkflowId, setOpenedWorkflowId] = useState<string | null>(null);
  if (AsyncResult.isFailure(result)) return <WorkspaceQueryFailure cause={result.cause} />;
  if (!AsyncResult.isSuccess(result)) return <p>{m(labels.loading)}</p>;
  const bots = AsyncResult.getOrElse(environment.bots, () => null)?.bots ?? [];
  const channels = AsyncResult.getOrElse(environment.channels, () => null)?.channels ?? [];
  const base = calendarEntries(result.value, bots, channels, minute, locale);
  const runAtById = new Map(result.value.runs.map((run) => [run.id, run.at]));
  const byDay = new Map<string, ScheduleEntry[]>();
  for (const [day, list] of base.byDay) {
    byDay.set(
      day,
      list.map((item) => ({
        ...item,
        kind: "routine" as const,
        at: runAtById.get(item.id) ?? "",
      })),
    );
  }
  const nowIso = minute + ":00.000Z";
  const timeFormatter = new Intl.DateTimeFormat(locale, {
    hour: "numeric",
    minute: "2-digit",
    timeZone: range.zone,
  });
  const calendarWorkflows = extraWorkflows ?? calendarWorkflowsOf(result.value);
  const upcomingCandidates: ScheduleEntry[] = base.upcoming.map((item) => ({
    ...item,
    kind: "routine" as const,
    at: runAtById.get(item.id) ?? "",
  }));
  for (const workflow of calendarWorkflows) {
    for (const at of workflow.runs) {
      const date = new Date(at);
      const day = localDayOf(date, range.zone);
      const item: WorkflowScheduleEntry = {
        kind: "workflow",
        id: `workflow:${workflow.workflowId}:${workflow.nodeId}@${at}`,
        at,
        day,
        time: timeFormatter.format(date),
        workflow,
      };
      const group = byDay.get(day);
      if (group) group.push(item);
      else byDay.set(day, [item]);
      if (at >= nowIso) upcomingCandidates.push(item);
    }
  }
  for (const group of byDay.values()) {
    group.sort((left, right) => left.at.localeCompare(right.at));
  }
  const upcoming = upcomingCandidates
    .toSorted((left, right) => left.at.localeCompare(right.at))
    .slice(0, 6);

  const entry = (item: ScheduleEntry, compact: boolean, withDay = false) => {
    const time = withDay ? range.date(item.day) + " · " + item.time : item.time;
    if (item.kind == "workflow") {
      const workflowLabel = gt`Workflow`;
      const description = [
        workflowLabel,
        time,
        item.workflow.name,
        m(labels.active),
        routineScheduleSummary(item.workflow.schedule, m),
        item.workflow.timezone,
      ].join(" · ");
      const canOpen = Boolean(onOpenWorkflow) || workflowAllowed;
      return (
        <Tooltip key={item.id}>
          <TooltipTrigger
            render={<button type="button" />}
            className="flex w-full min-w-0 items-start gap-1.5 rounded-md px-1.5 py-1 text-left text-xs hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:pointer-events-none"
            disabled={!canOpen}
            aria-label={description}
            onClick={() => {
              if (onOpenWorkflow) onOpenWorkflow(environmentId, item.workflow.workflowId);
              else setOpenedWorkflowId(item.workflow.workflowId);
            }}
          >
            <WorkflowIcon aria-hidden className="mt-0.5 size-3.5 shrink-0 text-primary" />
            <span className="min-w-0 flex-1">
              <span className="block truncate tabular-nums text-muted-foreground">
                {time}
                {" · " + workflowLabel}
                {compact ? "" : " · " + m(labels.active)}
              </span>
              <span className="block truncate font-medium">{item.workflow.name}</span>
            </span>
          </TooltipTrigger>
          <TooltipPopup>{description}</TooltipPopup>
        </Tooltip>
      );
    }
    const { routine, status, selection } = item;
    const description = [
      time,
      selection.name,
      routine.name,
      m(labels[status]),
      routineScheduleSummary(routine.schedule, m),
      routine.timezone,
    ].join(" · ");
    return (
      <Tooltip key={item.id}>
        <TooltipTrigger
          render={<button type="button" />}
          className="flex w-full min-w-0 items-start gap-1.5 rounded-md px-1.5 py-1 text-left text-xs hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:pointer-events-none"
          disabled={!allowed}
          aria-label={description}
          onClick={() => select(selection)}
        >
          <span aria-hidden className={"mt-1 size-2 shrink-0 rounded-full " + dots[status]} />
          <span className="min-w-0 flex-1">
            <span className="block truncate tabular-nums text-muted-foreground">
              {time}
              {" · " + selection.name}
              {compact ? "" : " · " + m(labels[status])}
            </span>
            <span className="block truncate font-medium">{routine.name}</span>
          </span>
        </TooltipTrigger>
        <TooltipPopup>{description}</TooltipPopup>
      </Tooltip>
    );
  };
  const limit = view == "month" ? 3 : view == "week" ? 4 : Infinity;
  return (
    <section className="@container">
      {showLabel ? <h3 className="mb-2 text-sm font-medium">{environment.label}</h3> : null}
      {view == "month" ? (
        <div className="grid grid-cols-7 gap-1 @3xl:hidden">
          {range.days.slice(0, 7).map((day) => (
            <div className="truncate text-center text-xs text-muted-foreground" key={day}>
              {range.weekday(day)}
            </div>
          ))}
          {range.days.map((day) => {
            const entries = byDay.get(day) ?? [];
            return (
              <button
                type="button"
                key={day}
                aria-label={range.date(day) + " · " + entries.length}
                aria-current={day == today ? "date" : undefined}
                className={
                  "flex min-h-11 flex-col items-center justify-center gap-1 rounded-md text-sm tabular-nums hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring " +
                  (range.outside(day)
                    ? "text-muted-foreground/60"
                    : day == today
                      ? "bg-primary/10 font-medium text-primary"
                      : "")
                }
                onClick={() => showDay(day)}
              >
                {Number(day.slice(-2))}
                <span aria-hidden className="flex h-1.5 gap-0.5">
                  {entries.slice(0, 3).map((item) => (
                    <span
                      key={item.id}
                      className={
                        "size-1.5 rounded-full " +
                        dots[item.kind == "workflow" ? "active" : item.status]
                      }
                    />
                  ))}
                </span>
              </button>
            );
          })}
        </div>
      ) : null}
      <div
        className={
          view == "day"
            ? "grid"
            : view == "month"
              ? "hidden @3xl:grid @3xl:grid-cols-7"
              : "grid grid-cols-1 @md:grid-cols-2 @3xl:grid-cols-7"
        }
      >
        {range.days.map((day) => {
          const outside = range.outside(day);
          const slot = allowed && bots.length && !outside ? calendarSlot(day, minute) : null;
          const entries = byDay.get(day) ?? [];
          return (
            <div
              key={day}
              className={
                "min-w-0 border p-1 @3xl:min-h-20 " +
                (outside ? "opacity-55" : day == today ? "bg-primary/5" : "")
              }
            >
              <div className="flex items-center justify-between">
                <button
                  type="button"
                  className={
                    "min-w-0 truncate rounded-md px-1.5 py-1 text-xs font-medium hover:bg-accent " +
                    (day == today ? "text-primary" : "")
                  }
                  aria-current={day == today ? "date" : undefined}
                  onClick={() => showDay(day)}
                >
                  {range.date(day)}
                </button>
                {slot ? (
                  <Menu>
                    <MenuTrigger
                      render={
                        <Button
                          size="icon-xs"
                          variant="ghost"
                          aria-label={m(labels.add) + " · " + range.date(day)}
                        />
                      }
                    >
                      <PlusIcon aria-hidden />
                    </MenuTrigger>
                    <MenuPopup align="end">
                      {bots.map((bot) => (
                        <MenuItem
                          key={bot.id}
                          onClick={() =>
                            select({ target: { botId: bot.id }, name: bot.name, slot })
                          }
                        >
                          {bot.name}
                        </MenuItem>
                      ))}
                    </MenuPopup>
                  </Menu>
                ) : null}
              </div>
              {entries.slice(0, limit).map((item) => entry(item, view != "day"))}
              {entries.length > limit ? (
                <Button variant="ghost" size="sm" onClick={() => showDay(day)}>
                  +{entries.length - limit}
                </Button>
              ) : null}
              {!entries.length && view == "day" ? (
                <p className="p-4 text-center text-sm text-muted-foreground">{m(labels.empty)}</p>
              ) : null}
            </div>
          );
        })}
      </div>
      <h4 className="mt-4 mb-1 text-sm font-medium">{m(labels.upcoming)}</h4>
      {upcoming.length ? (
        <div className="grid grid-cols-1 gap-1 @md:grid-cols-2 @3xl:grid-cols-3">
          {upcoming.map((item) => entry(item, false, true))}
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">{m(labels.none)}</p>
      )}
      {selection && allowed ? (
        <ChannelRoutines
          environmentId={environmentId}
          target={selection.target}
          name={selection.name}
          selection={selection}
          onClose={() => select(null)}
        />
      ) : null}
      {openedWorkflowId && workflowAllowed ? (
        <ScheduleWorkflowDialog
          key={openedWorkflowId}
          environment={environment}
          workflowId={openedWorkflowId}
          onSelectWorkflow={setOpenedWorkflowId}
          onClose={() => setOpenedWorkflowId(null)}
        />
      ) : null}
    </section>
  );
}
