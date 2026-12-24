// oxlint-disable effecttsgo/global-date -- The calendar is displayed in the viewer's local time zone.
import type { OpenBotBot } from "@t3tools/contracts/openbot";
import type {
  OpenBotChannelSummary,
  OpenBotRoutineCalendar,
  OpenBotRoutineCalendarInput,
  OpenBotRoutineTarget,
} from "@t3tools/contracts/openbotChannels";
import {
  addCalendarDays,
  addCalendarMonths,
  calendarDayOf,
  calendarDayDate,
  calendarDays,
  calendarHourOf,
  calendarMonthStart,
  calendarWeekStart,
  clockChangeDay,
} from "@t3tools/openbot-vendor/calendar-dates";
import { msg } from "gt-i18n";

export const calendarLabels = {
  title: msg("Routine calendar"),
  today: msg("Today"),
  previous: msg("Previous"),
  next: msg("Next"),
  day: msg("Day"),
  week: msg("Week"),
  month: msg("Month"),
  empty: msg("No routines on this day."),
  upcoming: msg("Upcoming"),
  none: msg("No upcoming runs."),
  clock: msg("Clocks change on this date"),
  active: msg("Active"),
  paused: msg("Paused"),
  completed: msg("Completed"),
  failed: msg("Failed"),
  add: msg("Add routine"),
  loading: msg("Loading…"),
  error: msg("Could not load the schedule."),
};

export type CalendarView = "week" | "day" | "month";
export type CalendarSlot = { kind: "once"; date: string; time: string };
export type CalendarSelection = { target: OpenBotRoutineTarget; name: string } & (
  | { routineId: string; slot?: never }
  | { routineId?: never; slot: CalendarSlot }
);

const timeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

export function calendarToday(minute: string) {
  return calendarDayOf(new Date(minute + ":00Z"), timeZone());
}

export function calendarWindow(anchor: string, view: CalendarView, locale: string) {
  const zone = timeZone();
  const monthStart = calendarMonthStart(anchor);
  const days =
    view == "day" ? [anchor] : view == "week" ? calendarDays(calendarWeekStart(anchor, 1), 7) : [];
  if (view == "month") {
    const next = addCalendarMonths(anchor, 1);
    for (
      let week = calendarWeekStart(monthStart, 1);
      week < next;
      week = addCalendarDays(week, 7)
    ) {
      days.push(...calendarDays(week, 7));
    }
  }
  // One extra UTC day at either edge covers every local offset, even across clock changes.
  const input: OpenBotRoutineCalendarInput = {
    from: addCalendarDays(days[0]!, -1) + "T00:00:00.000Z",
    to: addCalendarDays(days.at(-1)!, 2) + "T00:00:00.000Z",
  };
  const format = (options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat(locale, { ...options, timeZone: "UTC" });
  const heading = format({
    month: "short",
    year: "numeric",
    ...(view == "month" ? {} : { day: "numeric" }),
  });
  const date = format({ weekday: "short", month: "short", day: "numeric" });
  const weekday = format({ weekday: "short" });
  const outside = (day: string) => view == "month" && calendarMonthStart(day) != monthStart;
  return {
    days,
    input,
    zone,
    outside,
    changeDay: clockChangeDay(
      days.filter((day) => !outside(day)),
      zone,
    ),
    title:
      view == "week"
        ? heading.format(calendarDayDate(days[0]!)) +
          " – " +
          heading.format(calendarDayDate(days[6]!))
        : heading.format(calendarDayDate(anchor)),
    weekday: (day: string) => weekday.format(calendarDayDate(day)),
    date: (day: string) => date.format(calendarDayDate(day)),
    move: (direction: 1 | -1) =>
      view == "month"
        ? addCalendarMonths(anchor, direction)
        : addCalendarDays(anchor, direction * (view == "week" ? 7 : 1)),
  };
}

export function calendarSlot(day: string, minute: string): CalendarSlot | null {
  const today = calendarToday(minute);
  if (day < today) return null;
  const hour = day == today ? calendarHourOf(new Date(minute + ":00Z"), timeZone()) + 1 : 9;
  return hour >= 24
    ? null
    : { kind: "once", date: day, time: String(hour).padStart(2, "0") + ":00" };
}

type Routine = OpenBotRoutineCalendar["routines"][number];
type Run = OpenBotRoutineCalendar["runs"][number];

function calendarStatus(status: Run["status"], active: boolean) {
  switch (status) {
    case "scheduled":
      return active ? "active" : "paused";
    case "queued":
    case "running":
      return "active";
    case "succeeded":
    case "cancelled":
      return "completed";
    case "failed":
    case "needs-attention":
    case "interrupted":
      return "failed";
  }
}

export type CalendarEntry = {
  id: string;
  routine: Routine;
  selection: CalendarSelection;
  day: string;
  time: string;
  status: ReturnType<typeof calendarStatus>;
};

export function calendarEntries(
  calendar: OpenBotRoutineCalendar,
  bots: readonly OpenBotBot[],
  channels: readonly OpenBotChannelSummary[],
  minute: string,
  locale: string,
) {
  const now = minute + ":00.000Z";
  const zone = timeZone();
  const time = new Intl.DateTimeFormat(locale, {
    hour: "numeric",
    minute: "2-digit",
    timeZone: zone,
  });
  const byId = new Map<string, { routine: Routine; selection: CalendarSelection }>();
  for (const routine of calendar.routines) {
    const { owner, id: routineId } = routine;
    if (owner.kind == "agent") {
      const bot = bots.find((b) => b.id == owner.agentId);
      if (bot)
        byId.set(routineId, {
          routine,
          selection: { target: { botId: bot.id }, name: bot.name, routineId },
        });
    } else {
      const channel = channels.find((c) => c.id == owner.channelId);
      if (channel && !channel.archived)
        byId.set(routineId, {
          routine,
          selection: { target: { channelId: channel.id }, name: "#" + channel.name, routineId },
        });
    }
  }
  const paused = new Set<string>();
  const byDay = new Map<string, CalendarEntry[]>();
  const upcoming: CalendarEntry[] = [];
  for (const run of [...calendar.runs].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0))) {
    const saved = byId.get(run.routineId);
    if (!saved) continue;
    const at = new Date(run.at);
    const day = calendarDayOf(at, zone);
    const status = calendarStatus(run.status, saved.routine.active);
    if (status == "paused") {
      const key = day + "@" + run.routineId;
      if (paused.has(key)) continue;
      paused.add(key);
    }
    const entry: CalendarEntry = { ...saved, id: run.id, day, time: time.format(at), status };
    const group = byDay.get(day);
    if (group) group.push(entry);
    else byDay.set(day, [entry]);
    if (status == "active" && run.at >= now && upcoming.length < 6) upcoming.push(entry);
  }
  return { byDay, upcoming };
}
