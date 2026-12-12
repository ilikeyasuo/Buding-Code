import { useAtomValue } from "@effect/atom-react";
import {
  OPENBOT_ROUTINE_CRON_MAX_LENGTH,
  OPENBOT_ROUTINE_INSTRUCTION_MAX_LENGTH,
  OPENBOT_ROUTINE_NAME_MAX_LENGTH,
  type EnvironmentId,
  type OpenBotChannel,
  type OpenBotChannelRoutine,
  type OpenBotChannelRoutineInput,
  type OpenBotChannelRoutineRunStatus,
  type OpenBotRoutineIntervalUnit,
  type OpenBotRoutineLimitPolicy,
  type OpenBotRoutineMissedPolicy,
  type OpenBotRoutineSchedule,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { T, useGT, Var } from "gt-react";
import {
  ChevronRightIcon,
  HistoryIcon,
  PencilIcon,
  PlayIcon,
  PlusIcon,
  Trash2Icon,
} from "lucide-react";
import { useId, useState } from "react";

import { requestConfirmDialog } from "../../confirmDialog";
import { useClientSettings } from "../../hooks/useSettings";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { formatDateTimeTimestamp } from "../../timestampFormat";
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
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { reportChannelFailure } from "./ChannelDialog";

type RoutineChange = OpenBotChannelRoutineInput["change"];
type ScheduleKind = Exclude<OpenBotRoutineSchedule["kind"], "advanced">;

const WEEKDAYS = [0, 1, 2, 3, 4, 5, 6] as const;

function todayDate(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function defaultSchedule(kind: ScheduleKind): OpenBotRoutineSchedule {
  switch (kind) {
    case "hourly":
      return { kind: "hourly", minute: 0 };
    case "daily":
      return { kind: "daily", time: "09:00" };
    case "weekdays":
      return { kind: "weekdays", time: "09:00" };
    case "weekly":
      return { kind: "weekly", weekday: 1, time: "09:00" };
    case "monthly":
      return { kind: "monthly", day: 1, time: "09:00" };
    case "interval":
      return {
        kind: "interval",
        amount: 30,
        unit: "minutes",
        anchorAt: new Date().toISOString(),
      };
    case "once":
      return { kind: "once", date: todayDate(), time: "09:00" };
    case "custom":
      return { kind: "custom", expression: "0 9 * * 1-5" };
  }
}

function useWeekdayLabel() {
  const gt = useGT();
  return (weekday: number) => {
    switch (weekday) {
      case 0:
        return gt`Sunday`;
      case 1:
        return gt`Monday`;
      case 2:
        return gt`Tuesday`;
      case 3:
        return gt`Wednesday`;
      case 4:
        return gt`Thursday`;
      case 5:
        return gt`Friday`;
      case 6:
        return gt`Saturday`;
      default:
        return String(weekday);
    }
  };
}

function useScheduleSummary() {
  const gt = useGT();
  const weekdayLabel = useWeekdayLabel();
  return (schedule: OpenBotRoutineSchedule): string => {
    switch (schedule.kind) {
      case "hourly":
        return gt`Every hour at :${{ minute: String(schedule.minute).padStart(2, "0") }}`;
      case "daily":
        return gt`Every day at ${{ time: schedule.time }}`;
      case "weekdays":
        return gt`Weekdays at ${{ time: schedule.time }}`;
      case "weekly":
        return gt`${{ weekday: weekdayLabel(schedule.weekday) }} at ${{ time: schedule.time }}`;
      case "monthly":
        return gt`Day ${{ day: schedule.day }} of every month at ${{ time: schedule.time }}`;
      case "interval":
        return schedule.unit === "minutes"
          ? gt`Every ${{ amount: schedule.amount }} minutes`
          : schedule.unit === "hours"
            ? gt`Every ${{ amount: schedule.amount }} hours`
            : gt`Every ${{ amount: schedule.amount }} days`;
      case "once":
        return gt`Once on ${{ date: schedule.date }} at ${{ time: schedule.time }}`;
      case "custom":
        return gt`Cron ${{ expression: schedule.expression }}`;
      case "advanced":
        return gt`Advanced schedule`;
    }
  };
}

export function useRunStatusLabel() {
  const gt = useGT();
  return (status: OpenBotChannelRoutineRunStatus) => {
    switch (status) {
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
    }
  };
}

export function runStatusVariant(
  status: OpenBotChannelRoutineRunStatus,
): "default" | "outline" | "secondary" | "success" | "warning" | "error" {
  switch (status) {
    case "succeeded":
      return "success";
    case "failed":
      return "error";
    case "needs-attention":
      return "warning";
    case "running":
      return "default";
    case "queued":
    case "cancelled":
      return "outline";
  }
}

function RoutineRunsList(props: {
  readonly environmentId: EnvironmentId;
  readonly channelId: string;
  readonly routineId: string;
}) {
  const settings = useClientSettings();
  const statusLabel = useRunStatusLabel();
  const runsQuery = useEnvironmentQuery(
    serverEnvironment.openbotChannelRoutineRuns({
      environmentId: props.environmentId,
      input: { channelId: props.channelId, routineId: props.routineId, limit: 10 },
    }),
  );

  if (runsQuery.isPending && runsQuery.data === null) {
    return (
      <p className="text-xs text-muted-foreground" role="status">
        <T>Loading runs…</T>
      </p>
    );
  }
  const runs = runsQuery.data?.runs ?? [];
  if (runs.length === 0) {
    return (
      <p className="text-xs text-muted-foreground">
        <T>No runs yet.</T>
      </p>
    );
  }
  return (
    <ul className="grid gap-1.5 rounded-md bg-muted/40 p-2">
      {runs.map((run) => (
        <li key={run.id} className="grid gap-0.5 text-xs">
          <div className="flex items-center justify-between gap-2">
            <Badge size="sm" variant={runStatusVariant(run.status)}>
              {statusLabel(run.status)}
            </Badge>
            <span className="text-muted-foreground">
              {formatDateTimeTimestamp(run.createdAt, settings.timestampFormat)}
            </span>
          </div>
          {run.error ? <p className="text-destructive">{run.error}</p> : null}
        </li>
      ))}
    </ul>
  );
}

function RoutineEditor(props: {
  readonly initial: OpenBotChannelRoutine | null;
  readonly saving: boolean;
  readonly onSave: (
    draft: Omit<Extract<RoutineChange, { _tag: "create" }>, "_tag" | "timezone">,
  ) => Promise<boolean>;
  readonly onCancel: () => void;
}) {
  const gt = useGT();
  const weekdayLabel = useWeekdayLabel();
  const nameId = useId();
  const instructionId = useId();
  const activeId = useId();
  const limitPolicyId = useId();
  const missedPolicyId = useId();

  const [name, setName] = useState(props.initial?.name ?? "");
  const [instruction, setInstruction] = useState(props.initial?.instruction ?? "");
  const [active, setActive] = useState(props.initial?.active ?? true);
  const [limitPolicy, setLimitPolicy] = useState<OpenBotRoutineLimitPolicy>(
    props.initial?.limitPolicy ?? "wait",
  );
  const [missedPolicy, setMissedPolicy] = useState<OpenBotRoutineMissedPolicy>(
    props.initial?.missedPolicy ?? "skip",
  );
  const [schedule, setSchedule] = useState<OpenBotRoutineSchedule>(
    () => props.initial?.trigger.schedule ?? defaultSchedule("daily"),
  );

  const kind: ScheduleKind = schedule.kind === "advanced" ? "custom" : schedule.kind;
  const trimmedName = name.trim();
  const trimmedInstruction = instruction.trim();
  const scheduleValid = schedule.kind !== "custom" || schedule.expression.trim().length > 0;
  const canSubmit =
    !props.saving && trimmedName.length > 0 && trimmedInstruction.length > 0 && scheduleValid;

  const kindLabel = (value: string) => {
    switch (value) {
      case "hourly":
        return gt`Hourly`;
      case "daily":
        return gt`Daily`;
      case "weekdays":
        return gt`Weekdays`;
      case "weekly":
        return gt`Weekly`;
      case "monthly":
        return gt`Monthly`;
      case "interval":
        return gt`Interval`;
      case "once":
        return gt`Once`;
      case "custom":
        return gt`Custom`;
      default:
        return value;
    }
  };

  return (
    <form
      className="grid gap-3 rounded-lg border p-3"
      onSubmit={async (event) => {
        event.preventDefault();
        // The dialog renders through a portal, so its submit still bubbles into the outer form.
        event.stopPropagation();
        if (!canSubmit) return;
        const normalizedSchedule: OpenBotRoutineSchedule =
          schedule.kind === "custom"
            ? { kind: "custom", expression: schedule.expression.trim() }
            : schedule;
        await props.onSave({
          name: trimmedName,
          instruction: trimmedInstruction,
          active,
          limitPolicy,
          missedPolicy,
          schedule: normalizedSchedule,
        });
      }}
    >
      <div className="grid gap-1.5">
        <Label htmlFor={nameId}>
          <T>Routine name</T>
        </Label>
        <Input
          id={nameId}
          autoFocus
          placeholder={gt`Such as Daily standup`}
          maxLength={OPENBOT_ROUTINE_NAME_MAX_LENGTH}
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor={instructionId}>
          <T>Instruction</T>
        </Label>
        <Textarea
          id={instructionId}
          rows={3}
          placeholder={gt`What should the channel work on when this runs?`}
          maxLength={OPENBOT_ROUTINE_INSTRUCTION_MAX_LENGTH}
          value={instruction}
          onChange={(event) => setInstruction(event.target.value)}
        />
      </div>
      <div className="grid gap-2">
        <span className="text-sm font-medium">
          <T>Schedule</T>
        </span>
        <div className="flex flex-wrap items-center gap-2">
          <Select
            value={kind}
            onValueChange={(next) => {
              if (!next || next == kind) return;
              if (next == "once") setMissedPolicy("run-once");
              setSchedule(defaultSchedule(next as ScheduleKind));
            }}
          >
            <SelectTrigger size="sm" className="w-36" aria-label={gt`Frequency`}>
              <SelectValue>{(value: string) => kindLabel(value)}</SelectValue>
            </SelectTrigger>
            <SelectPopup align="start" alignItemWithTrigger={false}>
              <SelectItem value="daily">
                <T>Daily</T>
              </SelectItem>
              <SelectItem value="weekdays">
                <T>Weekdays</T>
              </SelectItem>
              <SelectItem value="weekly">
                <T>Weekly</T>
              </SelectItem>
              <SelectItem value="hourly">
                <T>Hourly</T>
              </SelectItem>
              <SelectItem value="monthly">
                <T>Monthly</T>
              </SelectItem>
              <SelectItem value="interval">
                <T>Interval</T>
              </SelectItem>
              <SelectItem value="once">
                <T>Once</T>
              </SelectItem>
              <SelectItem value="custom">
                <T>Custom</T>
              </SelectItem>
            </SelectPopup>
          </Select>

          {schedule.kind === "hourly" ? (
            <Input
              type="number"
              size="sm"
              className="w-24"
              min={0}
              max={59}
              aria-label={gt`Minute`}
              value={String(schedule.minute)}
              onChange={(event) => {
                const parsed = Number.parseInt(event.target.value, 10);
                setSchedule({
                  kind: "hourly",
                  minute: Number.isNaN(parsed) ? 0 : Math.min(59, Math.max(0, parsed)),
                });
              }}
            />
          ) : null}

          {schedule.kind === "daily" || schedule.kind === "weekdays" ? (
            <Input
              type="time"
              size="sm"
              className="w-32"
              aria-label={gt`Time`}
              value={schedule.time}
              onChange={(event) => setSchedule({ ...schedule, time: event.target.value })}
            />
          ) : null}

          {schedule.kind === "weekly" ? (
            <>
              <Select
                value={String(schedule.weekday)}
                onValueChange={(value) => {
                  if (value !== null) setSchedule({ ...schedule, weekday: Number(value) });
                }}
              >
                <SelectTrigger size="sm" className="w-36" aria-label={gt`Day`}>
                  <SelectValue>{(value: string) => weekdayLabel(Number(value))}</SelectValue>
                </SelectTrigger>
                <SelectPopup align="start" alignItemWithTrigger={false}>
                  {WEEKDAYS.map((day) => (
                    <SelectItem key={day} value={String(day)}>
                      {weekdayLabel(day)}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
              <Input
                type="time"
                size="sm"
                className="w-32"
                aria-label={gt`Time`}
                value={schedule.time}
                onChange={(event) => setSchedule({ ...schedule, time: event.target.value })}
              />
            </>
          ) : null}

          {schedule.kind === "monthly" ? (
            <>
              <Input
                type="number"
                size="sm"
                className="w-24"
                min={1}
                max={31}
                aria-label={gt`Day of month`}
                value={String(schedule.day)}
                onChange={(event) => {
                  const parsed = Number.parseInt(event.target.value, 10);
                  setSchedule({
                    ...schedule,
                    day: Number.isNaN(parsed) ? 1 : Math.min(31, Math.max(1, parsed)),
                  });
                }}
              />
              <Input
                type="time"
                size="sm"
                className="w-32"
                aria-label={gt`Time`}
                value={schedule.time}
                onChange={(event) => setSchedule({ ...schedule, time: event.target.value })}
              />
            </>
          ) : null}

          {schedule.kind === "interval" ? (
            <>
              <Input
                type="number"
                size="sm"
                className="w-24"
                min={schedule.unit === "minutes" ? 3 : 1}
                max={100000}
                aria-label={gt`Every`}
                value={String(schedule.amount)}
                onChange={(event) => {
                  const parsed = Number.parseInt(event.target.value, 10);
                  setSchedule({
                    ...schedule,
                    amount: Number.isNaN(parsed) ? 3 : Math.max(1, parsed),
                  });
                }}
              />
              <Select
                value={schedule.unit}
                onValueChange={(value) => {
                  if (value) {
                    const unit = value as OpenBotRoutineIntervalUnit;
                    setSchedule({
                      ...schedule,
                      unit,
                      amount: unit === "minutes" ? Math.max(3, schedule.amount) : schedule.amount,
                    });
                  }
                }}
              >
                <SelectTrigger size="sm" className="w-28" aria-label={gt`Unit`}>
                  <SelectValue>
                    {(value: string) =>
                      value === "minutes" ? gt`Minutes` : value === "hours" ? gt`Hours` : gt`Days`
                    }
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup align="start" alignItemWithTrigger={false}>
                  <SelectItem value="minutes">
                    <T>Minutes</T>
                  </SelectItem>
                  <SelectItem value="hours">
                    <T>Hours</T>
                  </SelectItem>
                  <SelectItem value="days">
                    <T>Days</T>
                  </SelectItem>
                </SelectPopup>
              </Select>
            </>
          ) : null}

          {schedule.kind === "once" ? (
            <>
              <Input
                type="date"
                size="sm"
                className="w-40"
                aria-label={gt`Date`}
                value={schedule.date}
                onChange={(event) => setSchedule({ ...schedule, date: event.target.value })}
              />
              <Input
                type="time"
                size="sm"
                className="w-32"
                aria-label={gt`Time`}
                value={schedule.time}
                onChange={(event) => setSchedule({ ...schedule, time: event.target.value })}
              />
            </>
          ) : null}

          {schedule.kind === "custom" ? (
            <Input
              font="mono"
              size="sm"
              className="min-w-44 flex-1"
              aria-label={gt`Cron expression`}
              placeholder="0 9 * * 1-5"
              maxLength={OPENBOT_ROUTINE_CRON_MAX_LENGTH}
              value={schedule.expression}
              onChange={(event) => setSchedule({ kind: "custom", expression: event.target.value })}
            />
          ) : null}
        </div>
      </div>
      {kind != "once" ? (
        <div className="grid gap-1.5">
          <Label htmlFor={limitPolicyId}>
            <T>If the account is at its limit</T>
          </Label>
          <Select
            value={limitPolicy}
            onValueChange={(value) => {
              if (value) setLimitPolicy(value);
            }}
          >
            <SelectTrigger id={limitPolicyId} size="sm">
              <SelectValue>
                {(value: string) =>
                  value == "wait" ? gt`Wait and run after the reset` : gt`Skip this run`
                }
              </SelectValue>
            </SelectTrigger>
            <SelectPopup align="start" alignItemWithTrigger={false}>
              <SelectItem value="wait">{gt`Wait and run after the reset`}</SelectItem>
              <SelectItem value="skip">{gt`Skip this run`}</SelectItem>
            </SelectPopup>
          </Select>
        </div>
      ) : null}
      <div className="grid gap-1.5">
        <Label htmlFor={missedPolicyId}>
          <T>If the server was offline at the scheduled time</T>
        </Label>
        <Select
          value={missedPolicy}
          onValueChange={(value) => {
            if (value) setMissedPolicy(value);
          }}
        >
          <SelectTrigger id={missedPolicyId} size="sm">
            <SelectValue>
              {(value: string) =>
                value == "skip" ? gt`Skip this run` : gt`Run once when the server starts`
              }
            </SelectValue>
          </SelectTrigger>
          <SelectPopup align="start" alignItemWithTrigger={false}>
            <SelectItem value="skip">{gt`Skip this run`}</SelectItem>
            <SelectItem value="run-once">{gt`Run once when the server starts`}</SelectItem>
          </SelectPopup>
        </Select>
      </div>
      <div className="flex items-center justify-between gap-4">
        <Label htmlFor={activeId}>
          <T>Active</T>
        </Label>
        <Switch id={activeId} checked={active} onCheckedChange={setActive} />
      </div>
      <div className="flex justify-end gap-2">
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={props.saving}
          onClick={props.onCancel}
        >
          <T>Cancel</T>
        </Button>
        <Button type="submit" size="sm" disabled={!canSubmit}>
          {props.initial ? <T>Save routine</T> : <T>Create routine</T>}
        </Button>
      </div>
    </form>
  );
}

/** Scheduled routines that run automatically in this channel. */
export function ChannelRoutines(props: {
  readonly environmentId: EnvironmentId;
  readonly channel: OpenBotChannel;
}) {
  const gt = useGT();
  const settings = useClientSettings();
  const scheduleSummary = useScheduleSummary();
  const result = useAtomValue(
    serverEnvironment.openbotChannelRoutinesLive({
      environmentId: props.environmentId,
      input: { channelId: props.channel.id },
    }),
  );
  const data = AsyncResult.getOrElse(result, () => null);
  const routines = data?.routines ?? null;
  const changeRoutine = useAtomCommand(serverEnvironment.changeOpenBotChannelRoutine, {
    reportFailure: false,
  });

  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<"new" | OpenBotChannelRoutine | null>(null);
  const [expandedRunsId, setExpandedRunsId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const run = async (change: RoutineChange, failure: string) => {
    setSaving(true);
    const outcome = await changeRoutine({
      environmentId: props.environmentId,
      input: { channelId: props.channel.id, change },
    }).finally(() => setSaving(false));
    reportChannelFailure(failure, outcome);
    return outcome._tag === "Success";
  };

  const remove = async (routine: OpenBotChannelRoutine) => {
    const message = `${gt`Delete ${{ routine: routine.name }}?`}\n${gt`Its schedule stops running. Existing messages stay in the channel.`}`;
    const confirmed =
      (await requestConfirmDialog(message, { variant: "destructive" })) ?? window.confirm(message);
    if (!confirmed) return;
    await run({ _tag: "delete", routineId: routine.id }, gt`Could not delete the routine.`);
  };

  const testNow = async (routine: OpenBotChannelRoutine) => {
    const ok = await run({ _tag: "test", routineId: routine.id }, gt`Could not run the routine.`);
    if (ok) {
      toastManager.add({
        type: "success",
        title: gt`Started ${{ routine: routine.name }}`,
      });
    }
  };

  const count = routines?.length ?? 0;

  return (
    <>
      <button
        type="button"
        className="-mx-2 flex items-center justify-between gap-4 rounded-md px-2 py-1.5 text-left hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset focus-visible:outline-none"
        onClick={() => setOpen(true)}
      >
        <span className="grid gap-0.5">
          <span className="text-sm font-medium">
            <T>Routines</T>
          </span>
          <span className="text-xs text-muted-foreground">
            <T>Scheduled work this channel runs automatically.</T>
          </span>
        </span>
        <span className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
          {routines === null ? null : (
            <T>
              <Var>{count}</Var> configured
            </T>
          )}
          <ChevronRightIcon aria-hidden className="size-4" />
        </span>
      </button>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) {
            setEditing(null);
            setExpandedRunsId(null);
          }
        }}
      >
        <DialogPopup className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>
              <T>Routines</T>
            </DialogTitle>
            <DialogDescription>
              <T>
                Routines post their instruction to <Var>{props.channel.name}</Var> on a schedule.
              </T>
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <div className="grid gap-4">
              {editing !== null ? (
                <RoutineEditor
                  key={editing === "new" ? "new" : editing.id}
                  initial={editing === "new" ? null : editing}
                  saving={saving}
                  onCancel={() => setEditing(null)}
                  onSave={async (draft) => {
                    const ok =
                      editing === "new"
                        ? await run(
                            {
                              _tag: "create",
                              ...draft,
                              timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
                            },
                            gt`Could not create the routine.`,
                          )
                        : await run(
                            {
                              _tag: "update",
                              routineId: editing.id,
                              ...draft,
                            },
                            gt`Could not update the routine.`,
                          );
                    if (ok) setEditing(null);
                    return ok;
                  }}
                />
              ) : (
                <div>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={saving}
                    onClick={() => setEditing("new")}
                  >
                    <PlusIcon aria-hidden />
                    <T>New routine</T>
                  </Button>
                </div>
              )}

              {routines === null ? (
                <p className="text-sm text-muted-foreground" role="status">
                  <T>Loading routines…</T>
                </p>
              ) : routines.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  <T>No routines yet. Create one to run recurring work in this channel.</T>
                </p>
              ) : (
                <ul className="divide-y">
                  {routines.map((routine) => {
                    const runsOpen = expandedRunsId === routine.id;
                    return (
                      <li key={routine.id} className="grid gap-2 py-3">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2">
                              <span className="truncate text-sm font-medium">{routine.name}</span>
                              {routine.active ? null : (
                                <Badge size="sm" variant="outline">
                                  <T>Paused</T>
                                </Badge>
                              )}
                            </div>
                            <p className="text-xs text-muted-foreground">
                              {scheduleSummary(routine.trigger.schedule)}
                            </p>
                            {routine.active ? (
                              <p className="text-xs text-muted-foreground">
                                <T>
                                  Next run:{" "}
                                  <Var>
                                    {formatDateTimeTimestamp(
                                      routine.trigger.nextRunAt,
                                      settings.timestampFormat,
                                    )}
                                  </Var>
                                </T>
                              </p>
                            ) : null}
                            <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">
                              {routine.instruction}
                            </p>
                          </div>
                          <div className="flex shrink-0 items-center gap-1">
                            <Switch
                              aria-label={gt`Toggle ${{ routine: routine.name }}`}
                              checked={routine.active}
                              disabled={saving}
                              onCheckedChange={(active) =>
                                void run(
                                  { _tag: "update", routineId: routine.id, active },
                                  gt`Could not update the routine.`,
                                )
                              }
                            />
                            <Button
                              type="button"
                              size="icon-xs"
                              variant="ghost"
                              disabled={saving}
                              aria-label={gt`Run ${{ routine: routine.name }} now`}
                              onClick={() => void testNow(routine)}
                            >
                              <PlayIcon aria-hidden />
                            </Button>
                            <Button
                              type="button"
                              size="icon-xs"
                              variant="ghost"
                              aria-label={gt`Runs for ${{ routine: routine.name }}`}
                              onClick={() => setExpandedRunsId(runsOpen ? null : routine.id)}
                            >
                              <HistoryIcon aria-hidden />
                            </Button>
                            <Button
                              type="button"
                              size="icon-xs"
                              variant="ghost"
                              disabled={saving}
                              aria-label={gt`Edit ${{ routine: routine.name }}`}
                              onClick={() => setEditing(routine)}
                            >
                              <PencilIcon aria-hidden />
                            </Button>
                            <Button
                              type="button"
                              size="icon-xs"
                              variant="ghost"
                              disabled={saving}
                              aria-label={gt`Delete ${{ routine: routine.name }}`}
                              onClick={() => void remove(routine)}
                            >
                              <Trash2Icon aria-hidden />
                            </Button>
                          </div>
                        </div>
                        {runsOpen ? (
                          <RoutineRunsList
                            environmentId={props.environmentId}
                            channelId={props.channel.id}
                            routineId={routine.id}
                          />
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </DialogPanel>
        </DialogPopup>
      </Dialog>
    </>
  );
}
