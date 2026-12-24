// oxlint-disable effecttsgo/global-date -- The routine picker uses the viewer's local calendar.
import {
  OPENBOT_ROUTINE_CRON_MAX_LENGTH,
  type OpenBotChannelRoutine,
  type OpenBotWebhook,
  type OpenBotWebhookInput,
  type OpenBotWebhookResult,
  type OpenBotChannelRoutineInput,
  type OpenBotRoutineSchedule as RoutineSchedule,
} from "@t3tools/contracts/openbotChannels";
import {
  eventFilterDraft,
  eventFiltersFromDrafts,
  eventFilterDraftsValid,
} from "@t3tools/openbot-vendor/event-filter-value";
import { mSource, msg, type M } from "gt-i18n";

// OpenBot's routine-schedule-draft presets, plus lossless editing for interval and advanced triggers.
type HoursWindow = { start: string; end: string } | null;
type Advanced = Extract<RoutineSchedule, { kind: "advanced" }>;
export type RoutineScheduleDraft =
  | Exclude<RoutineSchedule, { kind: "hourly" | "daily" }>
  | {
      kind: "hourly";
      everyHours: number;
      days: readonly number[];
      window: HoursWindow;
      minute?: number;
    }
  | { kind: "daily"; days: readonly number[]; time: string }
  | { kind: "yearly"; month: number; day: number; time: string };

type RoutineDraftKind = RoutineScheduleDraft["kind"];
export type RoutineSave = Extract<
  OpenBotChannelRoutineInput["change"],
  { _tag: "create" | "update" }
>;

export const waitMessages = {
  title: msg("Open waits"),
  waiting: msg("Waiting for an event"),
  resuming: msg("Resuming the request"),
  woken: msg("Event received"),
  cancel: msg("Cancel wait"),
  failed: msg("Could not cancel the wait."),
};

export const botRoutineMessages = {
  created: msg("Routine created"),
  updated: msg("Routine updated"),
  allowAutomation: msg("Allow local scripts"),
  automationHelp: msg(
    "Host scripts can message this bot, run routines, read results, answer questions, approve actions, switch models and accounts, and reset chat context.",
  ),
  copyCommand: msg("Copy run command"),
  automationError: msg("Could not update local script access."),
  commandError: msg("Could not get the run command."),
  separate: msg("Run in a separate thread"),
  script: msg("Check script"),
  help: msg(
    "Before each scheduled run, OpenBot runs this script from the agent's scripts folder. When the script finds nothing new, the run ends without the model.",
  ),
  remove: msg("Remove script"),
  failed: msg("The check script was not removed. Try again."),
};

export function routineSave(
  initial: OpenBotChannelRoutine | null,
  fields: Pick<
    OpenBotChannelRoutine,
    "name" | "instruction" | "active" | "limitPolicy" | "missedPolicy"
  >,
  edited: RoutineScheduleDraft | null,
  timezone: string,
  separate?: boolean,
): RoutineSave {
  const previous = initial && "botId" in initial && initial.runIn == "thread";
  const runIn =
    separate != null && separate != !!previous
      ? { runIn: separate ? ("thread" as const) : ("chat" as const) }
      : {};
  if (!initial) {
    return {
      _tag: "create",
      ...runIn,
      ...fields,
      timezone: timezone.trim(),
      schedule: edited ? routineScheduleFromDraft(edited) : DEFAULT_SCHEDULE,
    };
  }
  // Sending a schedule replaces the stored trigger and recomputes its next run.
  const schedule = edited && routineScheduleFromDraft(edited);
  return {
    _tag: "update",
    routineId: initial.id,
    ...runIn,
    ...fields,
    ...(schedule && JSON.stringify(schedule) != JSON.stringify(initial.trigger.schedule)
      ? { schedule }
      : {}),
  };
}

export const ROUTINE_KINDS = {
  once: msg("Once"),
  hourly: msg("Hourly"),
  daily: msg("Daily"),
  weekdays: msg("Weekdays"),
  weekly: msg("Weekly"),
  monthly: msg("Monthly"),
  yearly: msg("Yearly"),
  interval: msg("Interval"),
  advanced: msg("Advanced"),
  custom: msg("Custom"),
} satisfies Record<RoutineDraftKind, string>;

export const ROUTINE_TIMEZONE_PLACEHOLDER = "Europe/London";
export const ROUTINE_DRAFT_KINDS = Object.keys(ROUTINE_KINDS) as RoutineDraftKind[];

const EVERY_DAY = [0, 1, 2, 3, 4, 5, 6];
const WORKDAYS = [1, 2, 3, 4, 5];
const EVERY_HOURS = [1, 2, 3, 4, 6, 8, 12];
const DEFAULT_TIME = "09:00";
const DEFAULT_SCHEDULE = { kind: "daily", time: DEFAULT_TIME } as const;
const DEFAULT_WINDOW = { start: "09:00", end: "18:00" };
const ALL_MONTHS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];

function draftTime(draft: RoutineScheduleDraft) {
  if (draft.kind == "advanced")
    return draft.time.kind == "at-time" ? draft.time.time : DEFAULT_TIME;
  return "time" in draft ? draft.time : DEFAULT_TIME;
}

function draftDays(draft: RoutineScheduleDraft): readonly number[] | null {
  if (draft.kind == "daily" || draft.kind == "hourly") return draft.days;
  if (draft.kind == "weekly") return [draft.weekday];
  if (draft.kind == "weekdays") return WORKDAYS;
  if (draft.kind == "advanced" && draft.days.kind == "days-of-week") return draft.days.days;
  return null;
}

export function switchDraftKind(
  draft: RoutineScheduleDraft,
  kind: RoutineDraftKind,
  today: Date,
): RoutineScheduleDraft {
  if (draft.kind == kind) return draft;
  const time = draftTime(draft);
  const days = draftDays(draft);
  switch (kind) {
    case "weekdays":
      return { kind, time };
    case "interval":
      return { kind, amount: 30, unit: "minutes", anchorAt: today.toISOString() };
    case "advanced": {
      const schedule = routineScheduleFromDraft(draft);
      if (schedule.kind == "advanced") return schedule;
      return {
        kind,
        months: ALL_MONTHS,
        days:
          draft.kind == "monthly"
            ? { kind: "days-of-month", days: [draft.day] }
            : days && !sameDays(days, EVERY_DAY)
              ? { kind: "days-of-week", days }
              : { kind: "every-day" },
        time:
          draft.kind == "hourly"
            ? { kind: "every", unit: "hours", amount: draft.everyHours }
            : { kind: "at-time", time },
      };
    }
    case "once": {
      const passed = time <= clock(today.getHours(), today.getMinutes());
      const day = passed
        ? new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1)
        : today;
      return { kind, date: routineDateKey(day), time };
    }
    case "hourly":
      return { kind, everyHours: 1, days: days ?? EVERY_DAY, window: DEFAULT_WINDOW };
    case "daily":
      return { kind, days: draft.kind == "weekdays" ? EVERY_DAY : (days ?? EVERY_DAY), time };
    case "weekly":
      return { kind, weekday: days?.[0] ?? today.getDay(), time };
    case "monthly":
      return { kind, day: draft.kind == "yearly" ? draft.day : today.getDate(), time };
    case "yearly": {
      const month = today.getMonth() + 1;
      const day =
        draft.kind == "monthly"
          ? Math.min(draft.day, routineYearlyDaysInMonth(month))
          : today.getDate();
      return { kind, month, day, time };
    }
    case "custom":
      return { kind, expression: routineDraftCron(draft) };
  }
}

function routineDraftCron(draft: RoutineScheduleDraft): string {
  switch (draft.kind) {
    case "once": {
      const date = parseRoutineDateKey(draft.date);
      return `${clockCron(draft.time)} ${date.getDate()} ${date.getMonth() + 1} *`;
    }
    case "weekdays":
      return `${clockCron(draft.time)} * * 1-5`;
    case "interval":
      return intervalCron(draft);
    case "advanced":
      return advancedCron(draft);
    case "hourly":
      return routineHourlyCron(draft);
    case "daily":
      return `${clockCron(draft.time)} * * ${cronDayList(draft.days)}`;
    case "weekly":
      return `${clockCron(draft.time)} * * ${draft.weekday}`;
    case "monthly":
      return `${clockCron(draft.time)} ${draft.day} * *`;
    case "yearly":
      return `${clockCron(draft.time)} ${draft.day} ${draft.month} *`;
    case "custom":
      return draft.expression;
  }
}

function routineHourlyCron(draft: Extract<RoutineScheduleDraft, { kind: "hourly" }>): string {
  const minute = routineHourlyMinute(draft);
  const step = draft.everyHours > 1 ? `/${draft.everyHours}` : "";
  let hours = `*${step}`;
  if (draft.window) {
    const first = Math.floor(routineTimeMinutes(draft.window.start) / 60);
    const last = Math.max(first, Math.floor((windowEndMinutes(draft.window) - minute) / 60));
    const morning = nextDayFirstHour(first, draft.everyHours);
    if (last < 24) hours = `${first}-${last}${step}`;
    else if (morning > last - 24) hours = `${first}-23${step}`;
    else hours = `${first}-23${step},${morning}-${last - 24}${step}`;
  }
  return `${minute} ${hours} * * ${cronDayList(draft.days)}`;
}

function windowEndMinutes(window: NonNullable<HoursWindow>): number {
  const end = routineTimeMinutes(window.end);
  return end < routineTimeMinutes(window.start) ? end + 24 * 60 : end;
}

function nextDayFirstHour(first: number, everyHours: number): number {
  return first % everyHours;
}

function routineHourlyMinute(draft: Extract<RoutineScheduleDraft, { kind: "hourly" }>): number {
  return draft.window ? routineTimeMinutes(draft.window.start) % 60 : (draft.minute ?? 0);
}

function clockCron(time: string): string {
  const minutes = routineTimeMinutes(time);
  return `${minutes % 60} ${Math.floor(minutes / 60)}`;
}

function cronDayList(days: readonly number[]): string {
  const sorted = sortedDays(days);
  return sameDays(sorted, EVERY_DAY) ? "*" : sorted.join(",");
}

export function toggleRoutineDay(days: readonly number[], day: number): readonly number[] {
  if (!days.includes(day)) return [...days, day].sort((left, right) => left - right);
  if (days.length == 1) return days;
  return days.filter((value) => value != day);
}

function routineDateKey(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function parseRoutineDateKey(value: string): Date {
  const [year = 1970, month = 1, day = 1] = value.split("-").map(Number);
  return new Date(year, month - 1, day);
}

const ROUTINE_YEARLY_CALENDAR_YEAR = 2024;

function routineYearlyDaysInMonth(month: number): number {
  return new Date(ROUTINE_YEARLY_CALENDAR_YEAR, month, 0).getDate();
}

export function routineScheduleFromDraft(draft: RoutineScheduleDraft): RoutineSchedule {
  switch (draft.kind) {
    case "once":
    case "weekdays":
    case "advanced":
    case "interval":
    case "weekly":
    case "monthly":
      return draft;
    case "hourly":
      return hourlySchedule(draft);
    case "daily": {
      const days = sortedDays(draft.days);
      if (sameDays(days, EVERY_DAY)) return { kind: "daily", time: draft.time };
      if (sameDays(days, WORKDAYS)) return { kind: "weekdays", time: draft.time };
      return {
        kind: "advanced",
        months: ALL_MONTHS,
        days: { kind: "days-of-week", days },
        time: { kind: "at-time", time: draft.time },
      };
    }
    case "yearly":
      return {
        kind: "advanced",
        months: [draft.month],
        days: { kind: "days-of-month", days: [draft.day] },
        time: { kind: "at-time", time: draft.time },
      };
    case "custom":
      return { kind: "custom", expression: draft.expression.trim() };
  }
}

function hourlySchedule(draft: Extract<RoutineScheduleDraft, { kind: "hourly" }>): RoutineSchedule {
  const days = sortedDays(draft.days);
  const everyDay = sameDays(days, EVERY_DAY);
  const minute = routineHourlyMinute(draft);
  if (!draft.window && draft.everyHours == 1 && everyDay) return { kind: "hourly", minute };
  if (!draft.window && minute == 0) {
    return {
      kind: "advanced",
      months: ALL_MONTHS,
      days: everyDay ? { kind: "every-day" } : { kind: "days-of-week", days },
      time: { kind: "every", amount: draft.everyHours, unit: "hours" },
    };
  }
  return { kind: "custom", expression: routineHourlyCron(draft) };
}

export function routineScheduleToDraft(
  schedule: RoutineSchedule = DEFAULT_SCHEDULE,
): RoutineScheduleDraft {
  switch (schedule.kind) {
    case "hourly":
      return { ...schedule, everyHours: 1, days: EVERY_DAY, window: null };
    case "daily":
      return { ...schedule, days: EVERY_DAY };
    case "advanced":
      return advancedDraft(schedule);
    case "custom":
      return hourlyCronDraft(schedule.expression) ?? schedule;
    default:
      return schedule;
  }
}

function advancedDraft(schedule: Advanced): RoutineScheduleDraft {
  const months = sortedDays(schedule.months);
  const allMonths = sameDays(months, ALL_MONTHS);
  const weekDays = schedule.days.kind == "every-day" ? EVERY_DAY : null;
  const days = schedule.days.kind == "days-of-week" ? sortedDays(schedule.days.days) : weekDays;
  const monthDays = schedule.days.kind == "days-of-month" ? sortedDays(schedule.days.days) : null;
  const time = schedule.time;
  if (time.kind == "at-time") {
    if (allMonths && days) return { kind: "daily", days, time: time.time };
    const [month] = months;
    const [day] = monthDays ?? [];
    if (month != undefined && day != undefined && months.length == 1 && monthDays?.length == 1) {
      return { kind: "yearly", month, day, time: time.time };
    }
    if (allMonths && day != undefined && monthDays?.length == 1)
      return { kind: "monthly", day, time: time.time };
  } else if (allMonths && days && time.unit == "hours" && EVERY_HOURS.includes(time.amount)) {
    return { kind: "hourly", everyHours: time.amount, days, window: null };
  }
  return schedule;
}

function advancedCron(schedule: Advanced): string {
  const time = schedule.time;
  let clock = "0 *";
  if (time.kind == "at-time") {
    const minutes = routineTimeMinutes(time.time);
    clock = `${minutes % 60} ${Math.floor(minutes / 60)}`;
  } else if (time.unit == "minutes") {
    clock = `*/${time.amount} *`;
  } else {
    clock = `0 */${time.amount}`;
  }
  const monthDays = schedule.days.kind == "days-of-month" ? cronList(schedule.days.days) : "*";
  const months = sameDays(sortedDays(schedule.months), ALL_MONTHS)
    ? "*"
    : cronList(schedule.months);
  const weekDays = schedule.days.kind == "days-of-week" ? cronList(schedule.days.days) : "*";
  return `${clock} ${monthDays} ${months} ${weekDays}`;
}

function intervalCron(schedule: Extract<RoutineSchedule, { kind: "interval" }>): string {
  if (schedule.unit == "minutes" && schedule.amount < 60) return `*/${schedule.amount} * * * *`;
  const hoursPerUnit = { minutes: 1 / 60, hours: 1, days: 24 }[schedule.unit];
  const hours = Math.max(1, Math.round(schedule.amount * hoursPerUnit));
  if (hours < 24) return `0 */${hours} * * *`;
  return `0 0 */${Math.min(31, Math.round(hours / 24))} * *`;
}

function hourlyCronDraft(expression: string): RoutineScheduleDraft | null {
  const fields = expression.trim().split(/\s+/);
  if (fields.length != 5) return null;
  const [minuteField = "", hourField = "", monthDay, month, weekDayField = ""] = fields;
  if (monthDay != "*" || month != "*" || !/^\d{1,2}$/.test(minuteField)) return null;
  const minute = Number(minuteField);
  const [evening = "", morning, ...extra] = hourField.split(",");
  const hours = /^(\*|(\d{1,2})-(\d{1,2}))(?:\/(\d{1,2}))?$/.exec(evening);
  const days = cronWeekDays(weekDayField);
  if (minute > 59 || !hours || !days || extra.length > 0) return null;
  const everyHours = hours[4] == undefined ? 1 : Number(hours[4]);
  if (!EVERY_HOURS.includes(everyHours)) return null;
  if (hours[1] == "*") {
    if (morning != undefined) return null;
    return { kind: "hourly", everyHours, days, window: null, ...(minute == 0 ? {} : { minute }) };
  }
  const first = Number(hours[2]);
  let last = Number(hours[3]);
  if (first > last || last > 23) return null;
  if (morning != undefined) {
    const next = last == 23 ? morningLastHour(morning, first, everyHours) : null;
    if (next == null) return null;
    last = next;
  }
  return {
    kind: "hourly",
    everyHours,
    days,
    window: { start: clock(first, minute), end: clock(last, minute) },
  };
}

function morningLastHour(source: string, first: number, everyHours: number): number | null {
  const range = /^(\d{1,2})-(\d{1,2})(?:\/(\d{1,2}))?$/.exec(source);
  if (!range) return null;
  const start = Number(range[1]);
  const last = Number(range[2]);
  const step = range[3] == undefined ? 1 : Number(range[3]);
  if (
    step != everyHours ||
    start != nextDayFirstHour(first, everyHours) ||
    last < start ||
    last >= first
  ) {
    return null;
  }
  return last;
}

function cronWeekDays(field: string): number[] | null {
  if (field == "*") return EVERY_DAY;
  const days = new Set<number>();
  for (const part of field.split(",")) {
    const range = /^(\d)(?:-(\d))?$/.exec(part);
    if (!range) return null;
    const first = Number(range[1]);
    const last = range[2] == undefined ? first : Number(range[2]);
    if (last > 7 || first > last) return null;
    for (let day = first; day <= last; day += 1) days.add(day % 7);
  }
  return sortedDays([...days]);
}

function clock(hour: number, minute: number): string {
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

function cronList(values: readonly number[]): string {
  return sortedDays(values).join(",");
}

function sortedDays(days: readonly number[]): number[] {
  return [...new Set(days)].sort((left, right) => left - right);
}

function sameDays(days: readonly number[], expected: readonly number[]): boolean {
  return days.length == expected.length && expected.every((day) => days.includes(day));
}

function routineTimeMinutes(value: string): number {
  const [hour = 0, minute = 0] = value.split(":").map(Number);
  return hour * 60 + minute;
}

const WEEKDAYS = [
  msg("Sunday"),
  msg("Monday"),
  msg("Tuesday"),
  msg("Wednesday"),
  msg("Thursday"),
  msg("Friday"),
  msg("Saturday"),
];
const MONTHS = [
  msg("January"),
  msg("February"),
  msg("March"),
  msg("April"),
  msg("May"),
  msg("June"),
  msg("July"),
  msg("August"),
  msg("September"),
  msg("October"),
  msg("November"),
  msg("December"),
];
const UNITS = { minutes: msg("Minutes"), hours: msg("Hours"), days: msg("Days") };

export function routineScheduleSummary(schedule: RoutineSchedule, m: M = mSource): string {
  const draft = routineScheduleToDraft(schedule);
  switch (draft.kind) {
    case "hourly": {
      const minute = String(routineHourlyMinute(draft)).padStart(2, "0");
      const every =
        draft.everyHours == 1
          ? m(msg`Every hour at :${{ minute }}`)
          : m(msg`Every ${{ amount: draft.everyHours }} hours at :${{ minute }}`);
      const days = sameDays(draft.days, EVERY_DAY)
        ? null
        : draft.days.map((day) => m(WEEKDAYS[day]!)).join(", ");
      const range = draft.window ? `${draft.window.start}–${draft.window.end}` : null;
      return [days, every, range].filter(Boolean).join(" · ");
    }
    case "daily":
      if (sameDays(draft.days, EVERY_DAY)) return m(msg`Every day at ${{ time: draft.time }}`);
      return m(
        msg`${{ weekday: draft.days.map((day) => m(WEEKDAYS[day]!)).join(", ") }} at ${{ time: draft.time }}`,
      );
    case "weekdays":
      return m(msg`Weekdays at ${{ time: draft.time }}`);
    case "weekly":
      return m(msg`${{ weekday: m(WEEKDAYS[draft.weekday]!) }} at ${{ time: draft.time }}`);
    case "monthly":
      return m(msg`Day ${{ day: draft.day }} of every month at ${{ time: draft.time }}`);
    case "yearly":
      return m(
        msg`Every year on ${{ month: m(MONTHS[draft.month - 1]!) }} ${{ day: draft.day }} at ${{ time: draft.time }}`,
      );
    case "interval":
      return draft.unit == "minutes"
        ? m(msg`Every ${{ amount: draft.amount }} minutes`)
        : draft.unit == "hours"
          ? m(msg`Every ${{ amount: draft.amount }} hours`)
          : m(msg`Every ${{ amount: draft.amount }} days`);
    case "once":
      return m(msg`Once on ${{ date: draft.date }} at ${{ time: draft.time }}`);
    case "advanced":
      return m(msg`Advanced schedule · ${{ expression: advancedCron(draft) }}`);
    case "custom":
      return m(msg`Cron ${{ expression: draft.expression }}`);
  }
}

type ScheduleField =
  | {
      type: "choices";
      label: string;
      multiple: boolean;
      options: {
        value: string;
        label: string;
        selected: boolean;
        select: () => RoutineScheduleDraft;
      }[];
    }
  | {
      type: "number" | "time" | "date" | "text";
      label: string;
      value: string;
      valid: boolean;
      min?: number;
      max?: number;
      maxLength?: number;
      change: (value: string) => RoutineScheduleDraft;
    };

function choices<T extends string | number>(
  label: string,
  values: readonly T[],
  name: (value: T) => string,
  selected: T | readonly T[],
  select: (value: T) => RoutineScheduleDraft,
): ScheduleField {
  return {
    type: "choices",
    label,
    multiple: Array.isArray(selected),
    options: values.map((value) => ({
      value: String(value),
      label: name(value),
      selected: Array.isArray(selected) ? selected.includes(value) : selected == value,
      select: () => select(value),
    })),
  };
}

function numberField(
  label: string,
  value: number,
  min: number,
  max: number,
  update: (value: number) => RoutineScheduleDraft,
): ScheduleField {
  return {
    type: "number",
    label,
    min,
    max,
    value: Number.isFinite(value) ? String(value) : "",
    valid: Number.isInteger(value) && value >= min && value <= max,
    change: (text) => update(text.trim() ? Number(text) : Number.NaN),
  };
}

function timeField(
  label: string,
  value: string,
  change: (time: string) => RoutineScheduleDraft,
): ScheduleField {
  return { type: "time", label, value, valid: /^([01]\d|2[0-3]):[0-5]\d$/.test(value), change };
}

export function routineScheduleFields(
  draft: RoutineScheduleDraft,
  m: M = mSource,
): ScheduleField[] {
  const day = (value: number) => m(WEEKDAYS[value]!);
  const month = (value: number) => m(MONTHS[value - 1]!);
  const weekdays = [1, 2, 3, 4, 5, 6, 0];
  const dayChoices = (
    days: readonly number[],
    select: (days: readonly number[]) => RoutineScheduleDraft,
  ) =>
    choices(m(msg("Days of the week")), weekdays, day, days, (value) =>
      select(toggleRoutineDay(days, value)),
    );
  const timeLabel = m(msg("Time"));
  const amountForUnit = (value: number, unit: string) =>
    unit == "minutes" ? Math.max(3, value) : value;
  const amount = (value: number, unit: string, update: (value: number) => RoutineScheduleDraft) =>
    numberField(m(msg("Every")), value, unit == "minutes" ? 3 : 1, 100_000, update);
  switch (draft.kind) {
    case "hourly": {
      const window = draft.window;
      return [
        choices(m(msg("Every (hours)")), EVERY_HOURS, String, draft.everyHours, (everyHours) => ({
          ...draft,
          everyHours,
        })),
        dayChoices(draft.days, (days) => ({ ...draft, days })),
        choices(
          m(msg("Hours")),
          ["all", "range"] as const,
          (value) => (value == "all" ? m(msg("All day")) : m(msg("Time range"))),
          window ? "range" : "all",
          (value) => ({
            kind: "hourly",
            days: draft.days,
            everyHours: draft.everyHours,
            window: value == "range" ? DEFAULT_WINDOW : null,
          }),
        ),
        ...(window
          ? [
              timeField(m(msg("From")), window.start, (start) => ({
                ...draft,
                window: { ...window, start },
              })),
              timeField(m(msg("To")), window.end, (end) => ({
                ...draft,
                window: { ...window, end },
              })),
            ]
          : [
              numberField(m(msg("Minute")), routineHourlyMinute(draft), 0, 59, (minute) => ({
                ...draft,
                minute,
              })),
            ]),
      ];
    }
    case "advanced": {
      const { days, time } = draft;
      const fields: ScheduleField[] = [
        choices(m(msg("Months")), ALL_MONTHS, month, draft.months, (value) => ({
          ...draft,
          months: toggleRoutineDay(draft.months, value),
        })),
        choices(
          m(msg("Days")),
          ["every-day", "days-of-week", "days-of-month"] as const,
          (kind) =>
            kind == "every-day"
              ? m(msg("Every day"))
              : kind == "days-of-week"
                ? m(msg("Days of the week"))
                : m(msg("Days of the month")),
          days.kind,
          (kind) => ({
            ...draft,
            days:
              kind == "every-day"
                ? { kind }
                : { kind, days: kind == "days-of-week" ? WORKDAYS : [1] },
          }),
        ),
      ];
      if (days.kind == "days-of-week") {
        fields.push(
          dayChoices(days.days, (values) => ({ ...draft, days: { ...days, days: values } })),
        );
      }
      if (days.kind == "days-of-month") {
        fields.push(
          choices(
            m(msg("Days of the month")),
            Array.from({ length: 31 }, (_, index) => index + 1),
            String,
            days.days,
            (value) => ({ ...draft, days: { ...days, days: toggleRoutineDay(days.days, value) } }),
          ),
        );
      }
      fields.push(
        choices(
          m(msg("Time selection")),
          ["at-time", "every"] as const,
          (kind) => (kind == "at-time" ? m(msg("At a set time")) : m(msg("Interval"))),
          time.kind,
          (kind) => ({
            ...draft,
            time:
              kind == "at-time" ? { kind, time: DEFAULT_TIME } : { kind, unit: "hours", amount: 1 },
          }),
        ),
      );
      if (time.kind == "at-time") {
        fields.push(
          timeField(timeLabel, time.time, (value) => ({
            ...draft,
            time: { kind: "at-time", time: value },
          })),
        );
      } else {
        fields.push(
          amount(time.amount, time.unit, (value) => ({
            ...draft,
            time: { ...time, amount: value },
          })),
          choices(
            m(msg("Unit")),
            ["minutes", "hours"] as const,
            (unit) => m(UNITS[unit]),
            time.unit,
            (unit) => ({
              ...draft,
              time: { ...time, unit, amount: amountForUnit(time.amount, unit) },
            }),
          ),
        );
      }
      return fields;
    }
    case "interval":
      return [
        amount(draft.amount, draft.unit, (amount) => ({ ...draft, amount })),
        choices(
          m(msg("Unit")),
          ["minutes", "hours", "days"] as const,
          (unit) => m(UNITS[unit]),
          draft.unit,
          (unit) => ({ ...draft, unit, amount: amountForUnit(draft.amount, unit) }),
        ),
      ];
    case "custom":
      return [
        {
          type: "text",
          label: m(msg("Cron expression")),
          value: draft.expression,
          maxLength: OPENBOT_ROUTINE_CRON_MAX_LENGTH,
          valid:
            draft.expression.trim().length > 0 &&
            draft.expression.trim().length <= OPENBOT_ROUTINE_CRON_MAX_LENGTH,
          change: (expression) => ({ ...draft, expression }),
        },
      ];
    default: {
      const time = timeField(timeLabel, draft.time, (time) => ({ ...draft, time }));
      switch (draft.kind) {
        case "once":
          return [
            {
              type: "date",
              label: m(msg("Date")),
              value: draft.date,
              valid:
                /^\d{4}-\d{2}-\d{2}$/.test(draft.date) &&
                routineDateKey(parseRoutineDateKey(draft.date)) == draft.date,
              change: (date) => ({ ...draft, date }),
            },
            time,
          ];
        case "daily":
          return [dayChoices(draft.days, (days) => ({ ...draft, days })), time];
        case "weekdays":
          return [time];
        case "weekly":
          return [
            choices(m(msg("Day")), weekdays, day, draft.weekday, (weekday) => ({
              ...draft,
              weekday,
            })),
            time,
          ];
        case "monthly":
          return [
            numberField(m(msg("Day of month")), draft.day, 1, 31, (day) => ({ ...draft, day })),
            time,
          ];
        case "yearly":
          return [
            choices(m(msg("Month")), ALL_MONTHS, month, draft.month, (month) => ({
              ...draft,
              month,
              day: Math.min(draft.day, routineYearlyDaysInMonth(month)),
            })),
            numberField(
              m(msg("Day of month")),
              draft.day,
              1,
              routineYearlyDaysInMonth(draft.month),
              (day) => ({ ...draft, day }),
            ),
            time,
          ];
      }
    }
  }
}

export function routineScheduleHint(draft: RoutineScheduleDraft, m: M = mSource) {
  if (draft.kind == "monthly" && draft.day > 28)
    return m(msg`Months without day ${{ day: draft.day }} are skipped.`);
  if (draft.kind == "custom")
    return m(msg("Use five fields for minute, hour, day of month, month and day of week."));
  return null;
}

export type RoutineRow = OpenBotChannelRoutine | OpenBotWebhook;
export type WebhookChange = OpenBotWebhookInput["change"];
export type RoutineSubmit = RoutineSave | Extract<WebhookChange, { _tag: "save" }>;
export type WebhookAction = (change: WebhookChange) => Promise<OpenBotWebhookResult | null>;

export const webhookMessages = {
  description: msg("Run tasks on a schedule or when a signed webhook arrives."),
  trigger: msg("Trigger"),
  webhook: msg("Webhook"),
  schedule: msg("Schedule"),
  type: msg("Event type"),
  any: msg("Any event type"),
  filters: msg("Match all filters"),
  pointer: msg("JSON Pointer"),
  value: msg("Expected value"),
  add: msg("Add filter"),
  remove: msg("Remove filter"),
  invalid: msg(
    "Use a JSON Pointer such as /repository/name, or leave it blank for the entire event data.",
  ),
  details: msg("Webhook settings"),
  copyUrl: msg("Copy webhook URL"),
  endpoint: msg("Webhook URL"),
  pending: msg("The webhook URL is not ready yet."),
  help: msg(
    "Send a signed JSON POST with type and data. OpenBot, Standard Webhooks and Svix signatures are supported.",
  ),
  domain: msg("Webhook domain"),
  domainHelp: msg(
    "Forward /v1/webhooks/ to this host over HTTPS. Changing the domain updates all webhook URLs on this host. Clear it to use the host address.",
  ),
  domainSave: msg("Verify and save domain"),
  secret: msg("Signing secret"),
  copySecret: msg("Copy signing secret"),
  once: msg("Copy this secret now. You cannot view it again."),
  rotate: msg("Generate new secret"),
  give: msg("Give secret to bot"),
  changed: msg("The previous secret will stop working. Update your sender after this change."),
  sender: msg("Use sender’s secret"),
  save: msg("Save secret"),
  given: msg("The bot can now use the signing key."),
  saved: msg("Signing secret updated."),
  test: msg("Send test event"),
  success: msg("Test event started a run."),
  history: msg("Event activity"),
  empty: msg("No events received yet."),
  started: msg("Started"),
  paused: msg("Routine paused"),
  mismatch: msg("Event type did not match"),
  filtered: msg("Filters did not match"),
  error: msg("Could not update the webhook."),
  delete: msg("The webhook URL will stop accepting events. Existing messages stay in the chat."),
  close: msg("Close"),
};

export function webhookDraft(initial: RoutineRow | null) {
  const trigger = initial && "url" in initial ? initial.trigger : null;
  return {
    enabled: !!trigger,
    eventType: trigger?.eventType ?? "",
    nextId: trigger?.filters.length ?? 0,
    filters: trigger
      ? trigger.filters.map((filter, id) => ({ id, ...eventFilterDraft(filter) }))
      : [],
  };
}
export type WebhookDraft = ReturnType<typeof webhookDraft>;
export { eventFilterDraftsValid };

export function submitRoutine(
  initial: RoutineRow | null,
  fields: Pick<
    OpenBotChannelRoutine,
    "name" | "instruction" | "active" | "limitPolicy" | "missedPolicy"
  >,
  edited: RoutineScheduleDraft | null,
  timezone: string,
  separate: boolean | undefined,
  draft: WebhookDraft,
): RoutineSubmit {
  if (!draft.enabled && (!initial || !("url" in initial)))
    return routineSave(initial, fields, edited, timezone, separate);
  const eventType = draft.eventType.trim();
  return {
    _tag: "save",
    ...fields,
    ...(initial ? { routineId: initial.id } : {}),
    ...(separate == null ? {} : { runIn: separate ? "thread" : "chat" }),
    timezone: initial ? initial.timezone : timezone.trim(),
    trigger: draft.enabled
      ? {
          kind: "webhook",
          eventType: eventType.length ? eventType : null,
          filters: eventFiltersFromDrafts(draft.filters),
        }
      : {
          kind: "schedule",
          schedule: edited ? routineScheduleFromDraft(edited) : DEFAULT_SCHEDULE,
        },
  };
}

export function webhookCommand(
  change: OpenBotChannelRoutineInput["change"],
  hooks: readonly OpenBotWebhook[] | undefined,
): WebhookChange | null {
  if (!("routineId" in change)) return null;
  const routine = hooks?.find((item) => item.id == change.routineId);
  if (!routine) return null;
  if (change._tag == "delete" || change._tag == "test") return change;
  if (change._tag != "update" || change.active == null) return null;
  const { id, url: _url, ...fields } = routine;
  return { _tag: "save", ...fields, routineId: id, active: change.active };
}

export type WebhookSecret = { routineId: string; name: string; value: string };

export function webhookSecretAfter(
  previous: WebhookSecret | null,
  change: WebhookChange,
  result: OpenBotWebhookResult,
  hooks: readonly OpenBotWebhook[],
): WebhookSecret | null {
  if (result._tag == "saved" && result.secret) {
    const name =
      change._tag == "save" ? change.name : hooks.find((item) => item.id == result.routineId)?.name;
    return name ? { routineId: result.routineId, name, value: result.secret } : null;
  }
  if (!previous || !("routineId" in change) || change.routineId != previous.routineId)
    return previous;
  if (change._tag == "save" && change.trigger.kind == "webhook")
    return { ...previous, name: change.name };
  return change._tag == "save" ||
    change._tag == "give" ||
    change._tag == "setSecret" ||
    change._tag == "delete"
    ? null
    : previous;
}

export function webhookReceiptLabel(reason: "event-type" | "filter" | "inactive" | null) {
  switch (reason) {
    case "event-type":
      return webhookMessages.mismatch;
    case "filter":
      return webhookMessages.filtered;
    case "inactive":
      return webhookMessages.paused;
    case null:
      return webhookMessages.started;
  }
}
