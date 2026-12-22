import { useAtomValue } from "@effect/atom-react";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import {
  OPENBOT_ROUTINE_INSTRUCTION_MAX_LENGTH,
  OPENBOT_ROUTINE_NAME_MAX_LENGTH,
  type EnvironmentId,
  type OpenBotBot,
  type OpenBotChannelSummary,
  type OpenBotRoutineCalendar,
  type OpenBotRoutineSchedule,
} from "@t3tools/contracts";
import {
  calendarEntries,
  calendarLabels as labels,
  calendarSlot,
  calendarToday,
  calendarWindow,
  type CalendarEntry,
  type CalendarSelection,
  type CalendarSlot,
  type CalendarView,
} from "@t3tools/shared/openbotRoutineCalendar";
import { routineScheduleSummary } from "@t3tools/shared/openbotRoutineSchedule";
import type { WorkflowCommand } from "@t3tools/shared/openbotWorkflowDraft";
import { useNavigate } from "@tanstack/react-router";
import { AsyncResult } from "effect/reactivity";
import { Plural, T, useGT, useLocale, useMessages, Var } from "gt-react";
import {
  CalendarClockIcon,
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  GlobeIcon,
  PauseCircleIcon,
  PlusIcon,
  RotateCwIcon,
  WorkflowIcon,
  XIcon,
} from "lucide-react";
import { useId, useState } from "react";
import { requestConfirmDialog } from "../../confirmDialog";
import { useNewThreadHandler } from "../../hooks/useHandleNewThread";
import { useNowMinute } from "../../hooks/useNowMinute";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import type { OpenBotEnvironment } from "../../state/botProjects";
import { useQuietThreadShells } from "../../state/entities";
import { formatEnvironmentQueryError } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { ChannelAvatar, MemberAvatar, botLook } from "../channels/ChannelAvatar";
import { ChannelRoutines } from "../channels/ChannelRoutines";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Dialog, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import type { LocalWorkflow } from "./BotWorkflows";
import { WorkflowEditor } from "./WorkflowEditor";
import { WorkspaceQueryFailure } from "./WorkspaceReadOnlyBanner";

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

function localHourOf(date: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    hour: "numeric",
    hourCycle: "h23",
    timeZone,
  }).formatToParts(date);
  const raw = Number(parts.find((part) => part.type === "hour")?.value ?? "0");
  return Number.isFinite(raw) ? raw % 24 : 0;
}

function zoneLabel(zone: string): string {
  return zone.replaceAll("_", " ");
}

function timezoneAnswersKey(environmentId: EnvironmentId): string {
  return `openbot:routine-timezone-answers:${environmentId}`;
}

function readAnsweredZones(environmentId: EnvironmentId, localZone: string): readonly string[] {
  try {
    const raw = window.localStorage.getItem(timezoneAnswersKey(environmentId));
    if (!raw) return [];
    const [storedZone, ...answered] = raw.split("\n");
    return storedZone === localZone ? answered : [];
  } catch {
    return [];
  }
}

function writeAnsweredZone(
  environmentId: EnvironmentId,
  localZone: string,
  sourceZone: string,
): void {
  try {
    const existing = readAnsweredZones(environmentId, localZone);
    const next = existing.includes(sourceZone) ? existing : [...existing, sourceZone];
    window.localStorage.setItem(timezoneAnswersKey(environmentId), [localZone, ...next].join("\n"));
  } catch {
    // Ignore storage unavailability in restricted contexts.
  }
}

function addCalendarDays(day: string, delta: number): string {
  const [year = 1970, month = 1, date = 1] = day.split("-").map(Number);
  const next = new Date(Date.UTC(year, month - 1, date + delta));
  const y = String(next.getUTCFullYear()).padStart(4, "0");
  const m = String(next.getUTCMonth() + 1).padStart(2, "0");
  const d = String(next.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function routineOnceInstantMs(date: string, time: string, timeZone: string): number {
  const [year = 1970, month = 1, day = 1] = date.split("-").map(Number);
  const [hour = 0, minute = 0] = time.split(":").map(Number);
  const utcGuess = Date.UTC(year, month - 1, day, hour, minute, 0);
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    }).formatToParts(new Date(utcGuess));
    const num = (type: string) => Number(parts.find((part) => part.type === type)?.value ?? 0);
    const asUtc = Date.UTC(
      num("year"),
      num("month") - 1,
      num("day"),
      num("hour"),
      num("minute"),
      num("second"),
    );
    return utcGuess - (asUtc - utcGuess);
  } catch {
    return utcGuess;
  }
}

function followsClock(routine: OpenBotRoutineCalendar["routines"][number], nowMs: number): boolean {
  const { schedule } = routine;
  if (schedule.kind === "interval") return false;
  if (schedule.kind === "once") {
    return routineOnceInstantMs(schedule.date, schedule.time, routine.timezone) > nowMs;
  }
  return true;
}

function weekdayOfDay(day: string): number {
  const [year = 1970, month = 1, date = 1] = day.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, date)).getUTCDay();
}

const HOURS = Array.from({ length: 24 }, (_, hour) => hour);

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

type InlineSlotDraft = {
  readonly day: string;
  readonly time: string;
  readonly initialBotId?: string;
};

type QuickScheduleKind = "once" | "daily" | "weekly";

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
  const showsToday =
    view === "month" ? anchor.slice(0, 7) === today.slice(0, 7) : range.days.includes(today);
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
              <Button
                variant="outline"
                size="sm"
                disabled={showsToday}
                onClick={() => setAnchor(today)}
              >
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
              <p className="text-xs text-muted-foreground">{zoneLabel(range.zone)}</p>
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
                closeSchedule={close}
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

function StatusGlyph({
  status,
  kind,
}: {
  readonly status: "active" | "paused" | "completed" | "failed";
  readonly kind?: "workflow" | undefined;
}) {
  if (kind === "workflow") {
    return <WorkflowIcon aria-hidden className="mt-0.5 size-3.5 shrink-0 text-primary" />;
  }
  if (status === "paused") {
    return (
      <PauseCircleIcon aria-hidden className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
    );
  }
  if (status === "completed") {
    return <CheckIcon aria-hidden className="mt-0.5 size-3.5 shrink-0 text-success" />;
  }
  if (status === "failed") {
    return <XIcon aria-hidden className="mt-0.5 size-3.5 shrink-0 text-destructive" />;
  }
  return <span aria-hidden className={"mt-1 size-2 shrink-0 rounded-full " + dots[status]} />;
}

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

function InlineSlotCreateCard({
  environmentId,
  bots,
  slot,
  timeZone,
  dateLabel,
  onCreated,
  onOpenAdvanced,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly bots: readonly OpenBotBot[];
  readonly slot: InlineSlotDraft;
  readonly timeZone: string;
  readonly dateLabel: string;
  readonly onCreated: () => void;
  readonly onOpenAdvanced: (bot: OpenBotBot, calendarSlot: CalendarSlot) => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const nameId = useId();
  const instructionId = useId();
  const timeId = useId();
  const [botId, setBotId] = useState(() => slot.initialBotId ?? bots[0]?.id ?? "");
  const [name, setName] = useState("");
  const [instruction, setInstruction] = useState("");
  const [kind, setKind] = useState<QuickScheduleKind>("once");
  const [time, setTime] = useState(slot.time);
  const [showErrors, setShowErrors] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const changeRoutine = useAtomCommand(serverEnvironment.changeOpenBotChannelRoutine);

  const selectedBot = bots.find((candidate) => candidate.id === botId) ?? bots[0] ?? null;
  const trimmedName = name.trim();
  const trimmedInstruction = instruction.trim();
  const validTime = /^([01]\d|2[0-3]):[0-5]\d$/.test(time);
  const schedule: OpenBotRoutineSchedule =
    kind === "daily"
      ? { kind: "daily", time }
      : kind === "weekly"
        ? { kind: "weekly", weekday: weekdayOfDay(slot.day), time }
        : { kind: "once", date: slot.day, time };

  const submit = async () => {
    if (saving || !selectedBot) return;
    if (!trimmedName || !trimmedInstruction || !validTime) {
      setShowErrors(true);
      return;
    }
    setSaving(true);
    setError(null);
    const res = await changeRoutine({
      environmentId,
      input: {
        botId: selectedBot.id,
        change: {
          _tag: "create",
          name: trimmedName,
          instruction: trimmedInstruction,
          active: true,
          timezone: timeZone,
          schedule,
        },
      },
    });
    setSaving(false);
    if (res._tag === "Success") {
      toastManager.add({ type: "success", title: gt`Routine created` });
      onCreated();
      onClose();
      return;
    }
    setError(formatEnvironmentQueryError(res.cause, m));
  };

  return (
    <div
      className="mb-4 rounded-lg border bg-card p-3 shadow-xs"
      role="region"
      aria-label={gt`New routine`}
    >
      <div className="mb-3 flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <CalendarClockIcon aria-hidden className="size-4 shrink-0 text-primary" />
          <h4 className="truncate text-sm font-medium">
            <T>New routine</T>
          </h4>
          <Badge variant="outline" size="sm">
            {dateLabel} · {time}
          </Badge>
        </div>
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label={gt`Close`}
          disabled={saving}
          onClick={onClose}
        >
          <XIcon aria-hidden />
        </Button>
      </div>
      <div className="grid gap-3 @xl:grid-cols-2">
        <div className="grid gap-1.5">
          <Label>
            <T>Bot</T>
          </Label>
          <Select
            value={selectedBot?.id ?? ""}
            onValueChange={(value) => {
              if (value) setBotId(value);
            }}
          >
            <SelectTrigger size="sm">
              <SelectValue>{selectedBot?.name ?? gt`Select a bot`}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {bots.map((bot) => (
                <SelectItem key={bot.id} value={bot.id}>
                  <span className="flex items-center gap-2">
                    <MemberAvatar
                      id={bot.id}
                      name={bot.name}
                      {...botLook(environmentId, bots, bot.id)}
                      className="size-4"
                    />
                    <span>{bot.name}</span>
                  </span>
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor={nameId}>
            <T>Routine name</T>
          </Label>
          <Input
            id={nameId}
            size="sm"
            value={name}
            maxLength={OPENBOT_ROUTINE_NAME_MAX_LENGTH}
            placeholder={gt`Morning brief`}
            onChange={(event) => setName(event.target.value)}
          />
          {showErrors && !trimmedName ? (
            <p className="text-xs text-destructive">
              <T>Enter a routine name.</T>
            </p>
          ) : null}
        </div>
        <div className="grid gap-1.5">
          <Label>
            <T>Cadence</T>
          </Label>
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                ["once", gt`Once`],
                ["daily", gt`Daily`],
                ["weekly", gt`Weekly`],
              ] as const
            ).map(([option, label]) => (
              <Button
                key={option}
                type="button"
                size="xs"
                variant={kind === option ? "secondary" : "outline"}
                aria-pressed={kind === option}
                onClick={() => setKind(option)}
              >
                {label}
              </Button>
            ))}
            <Input
              id={timeId}
              size="sm"
              type="time"
              aria-label={gt`Time`}
              className="w-28"
              value={time}
              onChange={(event) => setTime(event.target.value)}
            />
          </div>
          <p className="text-xs text-muted-foreground">
            {routineScheduleSummary(schedule, m)} · {zoneLabel(timeZone)}
          </p>
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor={instructionId}>
            <T>Instruction</T>
          </Label>
          <Textarea
            id={instructionId}
            rows={2}
            value={instruction}
            maxLength={OPENBOT_ROUTINE_INSTRUCTION_MAX_LENGTH}
            placeholder={gt`What should this bot do on each run?`}
            onChange={(event) => setInstruction(event.target.value)}
          />
          {showErrors && !trimmedInstruction ? (
            <p className="text-xs text-destructive">
              <T>Enter an instruction.</T>
            </p>
          ) : null}
        </div>
      </div>
      {error ? (
        <p role="alert" className="mt-2 text-xs text-destructive">
          {error}
        </p>
      ) : null}
      <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
        {selectedBot ? (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            disabled={saving}
            onClick={() =>
              onOpenAdvanced(selectedBot, {
                kind: "once",
                date: slot.day,
                time: validTime ? time : slot.time,
              })
            }
          >
            <T>More schedule options…</T>
          </Button>
        ) : (
          <span />
        )}
        <div className="flex items-center gap-1.5">
          <Button type="button" variant="ghost" size="sm" disabled={saving} onClick={onClose}>
            <T>Cancel</T>
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={saving || !selectedBot}
            onClick={() => void submit()}
          >
            {saving ? <T>Creating…</T> : <T>Create routine</T>}
          </Button>
        </div>
      </div>
    </div>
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
  closeSchedule,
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
  closeSchedule: () => void;
  onOpenWorkflow?: ((environmentId: EnvironmentId, workflowId: string) => void) | undefined;
  extraWorkflows?: readonly CalendarWorkflow[] | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  const navigate = useNavigate();
  const handleNewThread = useNewThreadHandler();
  const quietThreads = useQuietThreadShells();
  const { environmentId } = environment;
  const calendarAtom = serverEnvironment.openbotRoutineCalendar({
    environmentId,
    input: range.input,
  });
  const result = useAtomValue(calendarAtom);
  const allowed = useAtomValue(
    serverEnvironment.changeOpenBotChannelRoutine.permissionAtom(environmentId),
  );
  const workflowAllowed = useAtomValue(
    serverEnvironment.openbotWorkflowAction.permissionAtom(environmentId),
  );
  const policiesAllowed = useAtomValue(
    serverEnvironment.openbotAdminPoliciesAction.permissionAtom(environmentId),
  );
  const changeRoutine = useAtomCommand(serverEnvironment.changeOpenBotChannelRoutine);
  const updateAdminPolicies = useAtomCommand(serverEnvironment.openbotAdminPoliciesAction);
  const [selection, select] = useState<CalendarSelection | null>(null);
  const [inlineSlot, setInlineSlot] = useState<InlineSlotDraft | null>(null);
  const [openedWorkflowId, setOpenedWorkflowId] = useState<string | null>(null);
  const [retryingId, setRetryingId] = useState<string | null>(null);
  const [dismissedZones, setDismissedZones] = useState<readonly string[]>([]);
  const [updatingTimezone, setUpdatingTimezone] = useState(false);

  if (AsyncResult.isFailure(result)) {
    return (
      <section className="space-y-2">
        {showLabel ? <h3 className="text-sm font-medium">{environment.label}</h3> : null}
        <WorkspaceQueryFailure cause={result.cause} />
        <Button variant="outline" size="sm" onClick={() => appAtomRegistry.refresh(calendarAtom)}>
          <RotateCwIcon aria-hidden className="size-3.5" />
          <T>Retry</T>
        </Button>
      </section>
    );
  }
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
  const nowDate = new Date(nowIso);
  const currentHour = localHourOf(nowDate, range.zone);
  const timeFormatter = new Intl.DateTimeFormat(locale, {
    hour: "numeric",
    minute: "2-digit",
    timeZone: range.zone,
  });
  const hourFormatter = new Intl.DateTimeFormat(locale, {
    hour: "numeric",
    timeZone: "UTC",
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

  // Detect timezone mismatch between clock-following routines and the viewer's local timezone.
  const nowMs = Date.parse(minute);
  const answeredZones = readAnsweredZones(environmentId, range.zone);
  const bySourceZone = new Map<string, OpenBotRoutineCalendar["routines"][number][]>();
  for (const routine of result.value.routines) {
    if (!followsClock(routine, nowMs)) continue;
    if (
      routine.timezone === range.zone ||
      answeredZones.includes(routine.timezone) ||
      dismissedZones.includes(`${routine.timezone}>${range.zone}`)
    ) {
      continue;
    }
    const existing = bySourceZone.get(routine.timezone);
    if (existing) existing.push(routine);
    else bySourceZone.set(routine.timezone, [routine]);
  }
  const timezoneMismatch = [...bySourceZone.entries()].toSorted(
    (left, right) => right[1].length - left[1].length,
  )[0];

  const handleDismissTimezoneBanner = (sourceZone: string, persist: boolean) => {
    if (persist) writeAnsweredZone(environmentId, range.zone, sourceZone);
    setDismissedZones((current) => [...current, `${sourceZone}>${range.zone}`]);
  };

  const handleUpdateTimezone = async (sourceZone: string) => {
    if (updatingTimezone || !policiesAllowed) return;
    setUpdatingTimezone(true);
    const policyRes = await updateAdminPolicies({
      environmentId,
      input: { _tag: "updatePolicies", patch: { timezone: range.zone } },
    });
    setUpdatingTimezone(false);
    if (policyRes._tag !== "Success") {
      toastManager.add({
        type: "warning",
        title: gt`Could not update host time zone`,
        description: gt`Target time zone: ${{ zone: zoneLabel(range.zone) }}`,
      });
      return;
    }
    writeAnsweredZone(environmentId, range.zone, sourceZone);
    setDismissedZones((current) => [...current, `${sourceZone}>${range.zone}`]);
    appAtomRegistry.refresh(calendarAtom);
    toastManager.add({
      type: "success",
      title: gt`Host default time zone updated to ${{ zone: zoneLabel(range.zone) }}`,
      description: gt`New routines will use this time zone. Existing routines keep their saved time zone until edited.`,
    });
  };

  const openBotTarget = (bot: OpenBotBot) => {
    closeSchedule();
    const matching = quietThreads
      .filter(
        (thread) =>
          thread.environmentId === environmentId &&
          thread.projectId === bot.projectId &&
          thread.archivedAt === null,
      )
      .toSorted((left, right) => right.updatedAt.localeCompare(left.updatedAt));
    const latest = matching[0];
    if (latest) {
      void navigate({
        to: "/$environmentId/$threadId",
        params: { environmentId, threadId: latest.id },
      });
      return;
    }
    void handleNewThread(scopeProjectRef(environmentId, bot.projectId));
  };

  const openChannelTarget = (channel: OpenBotChannelSummary) => {
    closeSchedule();
    void navigate({
      to: "/channels/$environmentId/$channelId",
      params: { environmentId, channelId: channel.id },
    });
  };

  const retryFailedRun = async (item: RoutineScheduleEntry) => {
    if (!allowed || retryingId === item.id) return;
    setRetryingId(item.id);
    const res = await changeRoutine({
      environmentId,
      input: {
        ...item.selection.target,
        change: { _tag: "test", routineId: item.routine.id },
      },
    });
    setRetryingId(null);
    if (res._tag === "Success") {
      toastManager.add({
        type: "success",
        title: gt`Retried ${{ name: item.routine.name }}`,
      });
      appAtomRegistry.refresh(calendarAtom);
      return;
    }
    toastManager.add({
      type: "error",
      title: formatEnvironmentQueryError(res.cause, m),
    });
  };

  const openHourSlot = (day: string, hour?: number, initialBotId?: string) => {
    if (!allowed || bots.length === 0) return;
    if (day < today) return;
    const defaultSlot = calendarSlot(day, minute);
    if (!defaultSlot) return;
    const chosenHour =
      hour !== undefined && (day !== today || hour > currentHour)
        ? hour
        : Number(defaultSlot.time.slice(0, 2));
    if (chosenHour >= 24) return;
    setInlineSlot({
      day,
      time: `${String(chosenHour).padStart(2, "0")}:00`,
      ...(initialBotId ? { initialBotId } : {}),
    });
  };

  const resolveOwner = (item: RoutineScheduleEntry) => {
    if ("botId" in item.selection.target) {
      const botId = item.selection.target.botId;
      const bot = bots.find((candidate) => candidate.id === botId) ?? null;
      return bot ? ({ kind: "bot", bot } as const) : null;
    }
    const channelId = item.selection.target.channelId;
    const channel = channels.find((candidate) => candidate.id === channelId) ?? null;
    return channel ? ({ kind: "channel", channel } as const) : null;
  };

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
            <StatusGlyph status="active" kind="workflow" />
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
    const { routine, status, selection: itemSelection } = item;
    const owner = resolveOwner(item);
    const description = [
      time,
      itemSelection.name,
      routine.name,
      m(labels[status]),
      routineScheduleSummary(routine.schedule, m),
      routine.timezone,
    ].join(" · ");
    const showRetry = status === "failed" && allowed;
    const isRetrying = retryingId === item.id;
    return (
      <div key={item.id} className="flex min-w-0 items-center gap-1">
        <Tooltip>
          <TooltipTrigger
            render={<button type="button" />}
            className="flex min-w-0 flex-1 items-start gap-1.5 rounded-md px-1.5 py-1 text-left text-xs hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:pointer-events-none"
            disabled={!allowed}
            aria-label={description}
            onClick={() => select(itemSelection)}
          >
            <StatusGlyph status={status} />
            <span className="min-w-0 flex-1">
              <span className="block truncate tabular-nums text-muted-foreground">
                {time}
                {" · " + itemSelection.name}
                {compact ? "" : " · " + m(labels[status])}
              </span>
              <span className="block truncate font-medium">{routine.name}</span>
            </span>
          </TooltipTrigger>
          <TooltipPopup>{description}</TooltipPopup>
        </Tooltip>
        {owner ? (
          <Tooltip>
            <TooltipTrigger
              render={<button type="button" />}
              className="shrink-0 rounded-full p-0.5 hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              aria-label={gt`Open ${{ name: itemSelection.name }}`}
              onClick={() => {
                if (owner.kind === "bot") openBotTarget(owner.bot);
                else openChannelTarget(owner.channel);
              }}
            >
              {owner.kind === "bot" ? (
                <MemberAvatar
                  id={owner.bot.id}
                  name={owner.bot.name}
                  {...botLook(environmentId, bots, owner.bot.id)}
                  className={compact ? "size-4" : "size-5"}
                />
              ) : (
                <ChannelAvatar
                  environmentId={environmentId}
                  channel={owner.channel}
                  bots={bots}
                  className={compact ? "size-4 rounded-sm" : "size-5 rounded-md"}
                />
              )}
            </TooltipTrigger>
            <TooltipPopup>{gt`Open ${{ name: itemSelection.name }}`}</TooltipPopup>
          </Tooltip>
        ) : null}
        {showRetry ? (
          <Button
            type="button"
            variant="outline"
            size={compact ? "icon-xs" : "xs"}
            disabled={isRetrying}
            aria-label={gt`Retry ${{ name: routine.name }}`}
            onClick={() => void retryFailedRun(item)}
          >
            <RotateCwIcon aria-hidden className={isRetrying ? "size-3 animate-spin" : "size-3"} />
            {compact ? null : <T>Retry</T>}
          </Button>
        ) : null}
      </div>
    );
  };

  const isEmpty = result.value.routines.length === 0 && calendarWorkflows.length === 0;
  const limit = view == "month" ? 3 : view == "week" ? 4 : Infinity;
  const activeDay = range.days[0] ?? today;
  const activeDayEntries = byDay.get(activeDay) ?? [];
  const dayEntriesByHour = new Map<number, ScheduleEntry[]>();
  if (view === "day") {
    for (const item of activeDayEntries) {
      const hour = item.at ? localHourOf(new Date(item.at), range.zone) : 0;
      const list = dayEntriesByHour.get(hour);
      if (list) list.push(item);
      else dayEntriesByHour.set(hour, [item]);
    }
  }
  const daySlotAvailable = allowed && bots.length > 0 && calendarSlot(activeDay, minute) !== null;

  return (
    <section className="@container">
      {showLabel ? <h3 className="mb-2 text-sm font-medium">{environment.label}</h3> : null}
      {timezoneMismatch ? (
        <div
          role="status"
          className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-xs"
        >
          <div className="flex min-w-0 items-center gap-2">
            <GlobeIcon aria-hidden className="size-4 shrink-0 text-warning" />
            <p className="min-w-0">
              <T>
                Your local time zone is <Var>{zoneLabel(range.zone)}</Var>, while{" "}
                <Plural
                  n={timezoneMismatch[1].length}
                  one={
                    <>
                      <Var>{timezoneMismatch[1].length}</Var> routine is
                    </>
                  }
                >
                  <Var>{timezoneMismatch[1].length}</Var> routines are
                </Plural>{" "}
                scheduled in <Var>{zoneLabel(timezoneMismatch[0])}</Var>.
              </T>
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {policiesAllowed ? (
              <Button
                type="button"
                size="xs"
                disabled={updatingTimezone}
                onClick={() => void handleUpdateTimezone(timezoneMismatch[0])}
              >
                {updatingTimezone ? <T>Updating…</T> : <T>Update host time zone</T>}
              </Button>
            ) : null}
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={updatingTimezone}
              onClick={() => handleDismissTimezoneBanner(timezoneMismatch[0], true)}
            >
              <T>
                Keep <Var>{zoneLabel(timezoneMismatch[0])}</Var>
              </T>
            </Button>
            <Button
              type="button"
              size="icon-xs"
              variant="ghost"
              aria-label={gt`Dismiss time zone notice`}
              disabled={updatingTimezone}
              onClick={() => handleDismissTimezoneBanner(timezoneMismatch[0], false)}
            >
              <XIcon aria-hidden />
            </Button>
          </div>
        </div>
      ) : null}
      {inlineSlot && allowed && bots.length > 0 ? (
        <InlineSlotCreateCard
          key={`${inlineSlot.day}:${inlineSlot.time}:${inlineSlot.initialBotId ?? ""}`}
          environmentId={environmentId}
          bots={bots}
          slot={inlineSlot}
          timeZone={range.zone}
          dateLabel={range.date(inlineSlot.day)}
          onCreated={() => appAtomRegistry.refresh(calendarAtom)}
          onOpenAdvanced={(bot, advancedSlot) => {
            setInlineSlot(null);
            select({ target: { botId: bot.id }, name: bot.name, slot: advancedSlot });
          }}
          onClose={() => setInlineSlot(null)}
        />
      ) : null}
      {isEmpty ? (
        <div className="flex flex-col items-center justify-center gap-3 rounded-lg border border-dashed px-6 py-10 text-center">
          <span className="grid size-10 place-items-center rounded-full bg-primary/10 text-primary">
            <CalendarClockIcon aria-hidden className="size-5" />
          </span>
          <div className="max-w-md space-y-1">
            <h4 className="text-sm font-medium">
              <T>No scheduled routines yet</T>
            </h4>
            <p className="text-xs text-muted-foreground">
              <T>
                Put recurring briefs, checks, and follow-ups on a calendar so your bots run them on
                schedule.
              </T>
            </p>
          </div>
          {allowed && bots.length === 1 && bots[0] ? (
            <Button
              type="button"
              size="sm"
              onClick={() => {
                const defaultSlot = calendarSlot(today, minute);
                if (defaultSlot) {
                  setInlineSlot({
                    day: defaultSlot.date,
                    time: defaultSlot.time,
                    initialBotId: bots[0]!.id,
                  });
                } else {
                  select({
                    target: { botId: bots[0]!.id },
                    name: bots[0]!.name,
                    slot: { kind: "once", date: addCalendarDays(today, 1), time: "09:00" },
                  });
                }
              }}
            >
              <PlusIcon aria-hidden className="size-4" />
              <T>Create routine</T>
            </Button>
          ) : allowed && bots.length > 1 ? (
            <Menu>
              <MenuTrigger render={<Button type="button" size="sm" />}>
                <PlusIcon aria-hidden className="size-4" />
                <T>Create routine</T>
              </MenuTrigger>
              <MenuPopup align="center">
                {bots.map((bot) => (
                  <MenuItem
                    key={bot.id}
                    onClick={() => {
                      const defaultSlot = calendarSlot(today, minute);
                      setInlineSlot({
                        day: defaultSlot?.date ?? today,
                        time: defaultSlot?.time ?? "09:00",
                        initialBotId: bot.id,
                      });
                    }}
                  >
                    <span className="flex items-center gap-2">
                      <MemberAvatar
                        id={bot.id}
                        name={bot.name}
                        {...botLook(environmentId, bots, bot.id)}
                        className="size-4"
                      />
                      <span>{bot.name}</span>
                    </span>
                  </MenuItem>
                ))}
              </MenuPopup>
            </Menu>
          ) : bots.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              <T>Create a bot first to schedule routines.</T>
            </p>
          ) : null}
        </div>
      ) : (
        <>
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
          {view === "day" ? (
            <div className="overflow-hidden rounded-lg border">
              <div className="flex items-center justify-between border-b bg-muted/30 px-3 py-2">
                <span
                  className={"text-xs font-medium " + (activeDay === today ? "text-primary" : "")}
                >
                  {range.date(activeDay)}
                </span>
                {daySlotAvailable ? (
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    onClick={() => openHourSlot(activeDay)}
                  >
                    <PlusIcon aria-hidden className="size-3.5" />
                    <T>Add routine</T>
                  </Button>
                ) : null}
              </div>
              <div className="divide-y">
                {HOURS.map((hour) => {
                  const hourEntries = dayEntriesByHour.get(hour) ?? [];
                  const hourLabel = hourFormatter.format(new Date(Date.UTC(2000, 0, 3, hour, 0)));
                  const canCreateAtHour =
                    allowed &&
                    bots.length > 0 &&
                    (activeDay > today || (activeDay === today && hour > currentHour));
                  const isCurrentHour = activeDay === today && hour === currentHour;
                  const isSelectedSlot =
                    inlineSlot?.day === activeDay &&
                    inlineSlot.time === `${String(hour).padStart(2, "0")}:00`;
                  return (
                    <div
                      key={hour}
                      className={
                        "group flex min-h-10 items-stretch " +
                        (isSelectedSlot ? "bg-primary/10" : isCurrentHour ? "bg-primary/5" : "")
                      }
                    >
                      <div className="flex w-16 shrink-0 items-start justify-end border-r px-2 py-2 text-2xs tabular-nums text-muted-foreground">
                        {hourLabel}
                      </div>
                      <div className="flex min-w-0 flex-1 flex-col gap-1 p-1.5">
                        {hourEntries.map((item) => entry(item, false))}
                        {canCreateAtHour ? (
                          <button
                            type="button"
                            className={
                              "flex items-center gap-1 rounded-md px-1.5 py-1 text-left text-2xs text-muted-foreground/80 transition-opacity hover:bg-accent hover:text-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring " +
                              (hourEntries.length === 0
                                ? "min-h-6 w-full opacity-0 group-hover:opacity-100"
                                : "self-start opacity-0 group-hover:opacity-100")
                            }
                            aria-label={gt`Add routine at ${{ time: hourLabel }}`}
                            onClick={() => openHourSlot(activeDay, hour)}
                          >
                            <PlusIcon aria-hidden className="size-3" />
                            <span>
                              <T>
                                New at <Var>{hourLabel}</Var>
                              </T>
                            </span>
                          </button>
                        ) : null}
                      </div>
                    </div>
                  );
                })}
              </div>
              {activeDayEntries.length === 0 ? (
                <p className="border-t px-4 py-3 text-center text-xs text-muted-foreground">
                  {m(labels.empty)}
                </p>
              ) : null}
            </div>
          ) : (
            <div
              className={
                view == "month"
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
                            <MenuItem
                              onClick={() => setInlineSlot({ day: slot.date, time: slot.time })}
                            >
                              <T>Quick create…</T>
                            </MenuItem>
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
                    {entries.slice(0, limit).map((item) => entry(item, true))}
                    {entries.length > limit ? (
                      <Button variant="ghost" size="sm" onClick={() => showDay(day)}>
                        +{entries.length - limit}
                      </Button>
                    ) : null}
                  </div>
                );
              })}
            </div>
          )}
          <h4 className="mt-4 mb-1 text-sm font-medium">{m(labels.upcoming)}</h4>
          {upcoming.length ? (
            <div className="grid grid-cols-1 gap-1 @md:grid-cols-2 @3xl:grid-cols-3">
              {upcoming.map((item) => entry(item, false, true))}
            </div>
          ) : (
            <p className="text-xs text-muted-foreground">{m(labels.none)}</p>
          )}
        </>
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
