// oxlint-disable effecttsgo/global-date -- Usage windows are calendar days in the viewer's zone, derived from wall-clock "now" via Intl.
import { UsageDay, type UsageSummaryInput } from "@t3tools/contracts/usage";
import * as Schema from "effect/Schema";

export const USAGE_WINDOW_PRESETS = ["today", "yesterday", "24h", "7d", "30d", "90d"] as const;

export const UsageWindowPresetSchema = Schema.Literals(USAGE_WINDOW_PRESETS);
export type UsageWindowPreset = typeof UsageWindowPresetSchema.Type;

export const LegacyUsageWindowDaysSchema = Schema.Literals([1, 7, 30, 90]);
export type LegacyUsageWindowDays = typeof LegacyUsageWindowDaysSchema.Type;

export const DEFAULT_USAGE_WINDOW_PRESET: UsageWindowPreset = "30d";

const HOUR_MS = 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;

const isUsageWindowPreset = Schema.is(UsageWindowPresetSchema);
const isLegacyUsageWindowDays = Schema.is(LegacyUsageWindowDaysSchema);

const dayFormatters = new Map<string, Intl.DateTimeFormat>();
const dateTimeFormatters = new Map<string, Intl.DateTimeFormat>();

function getDayFormatter(timeZone: string): Intl.DateTimeFormat {
  let formatter = dayFormatters.get(timeZone);
  if (formatter === undefined) {
    formatter = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
    if (dayFormatters.size >= 16) dayFormatters.clear();
    dayFormatters.set(timeZone, formatter);
  }
  return formatter;
}

function getDateTimeFormatter(timeZone: string): Intl.DateTimeFormat {
  let formatter = dateTimeFormatters.get(timeZone);
  if (formatter === undefined) {
    formatter = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    });
    if (dateTimeFormatters.size >= 16) dateTimeFormatters.clear();
    dateTimeFormatters.set(timeZone, formatter);
  }
  return formatter;
}

function resolveTimeZone(requested: string | undefined): string {
  const candidate =
    requested && requested.trim().length > 0
      ? requested
      : Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  try {
    getDayFormatter(candidate);
    return candidate;
  } catch {
    return "UTC";
  }
}

function formatDayInZone(ms: number, timeZone: string): string {
  const parts = getDayFormatter(timeZone).formatToParts(ms);
  const year = parts.find((part) => part.type === "year")!.value;
  const month = parts.find((part) => part.type === "month")!.value;
  const day = parts.find((part) => part.type === "day")!.value;
  return `${year}-${month}-${day}`;
}

function shiftCalendarDay(day: string, deltaDays: number): string {
  const [year = 0, month = 1, dayOfMonth = 1] = day
    .split("-")
    .map((part) => Number.parseInt(part, 10));
  return new Date(Date.UTC(year, month - 1, dayOfMonth + deltaDays)).toISOString().slice(0, 10);
}

function zoneOffsetMs(ms: number, timeZone: string): number {
  const wholeSecondMs = Math.floor(ms / 1000) * 1000;
  const parts = getDateTimeFormatter(timeZone).formatToParts(wholeSecondMs);
  const read = (type: Intl.DateTimeFormatPartTypes) =>
    Number.parseInt(parts.find((part) => part.type === type)!.value, 10);
  const hour = read("hour") % 24;
  const wallAsUtc = Date.UTC(
    read("year"),
    read("month") - 1,
    read("day"),
    hour,
    read("minute"),
    read("second"),
    0,
  );
  return wallAsUtc - wholeSecondMs;
}

function zonedStartOfDayMs(day: string, timeZone: string): number {
  const targetAsUtc = Date.parse(`${day}T00:00:00.000Z`);
  const firstGuess = targetAsUtc - zoneOffsetMs(targetAsUtc, timeZone);
  const secondGuess = targetAsUtc - zoneOffsetMs(firstGuess, timeZone);
  // Zones that spring forward at 00:00 (e.g. America/Havana) push secondGuess to the previous day.
  if (
    formatDayInZone(secondGuess, timeZone) !== day &&
    formatDayInZone(firstGuess, timeZone) === day
  ) {
    return firstGuess;
  }
  // If DST fell back across midnight, keep the earlier 00:00 occurrence.
  const earlier = secondGuess - HOUR_MS;
  if (
    formatDayInZone(earlier, timeZone) === day &&
    zoneOffsetMs(earlier, timeZone) !== zoneOffsetMs(secondGuess, timeZone)
  ) {
    const earlierStart = targetAsUtc - zoneOffsetMs(earlier, timeZone);
    if (formatDayInZone(earlierStart, timeZone) === day) return earlierStart;
  }
  return secondGuess;
}

export function windowDaysToPreset(days: LegacyUsageWindowDays): UsageWindowPreset {
  switch (days) {
    case 1:
      return "24h";
    case 7:
      return "7d";
    case 30:
      return "30d";
    case 90:
      return "90d";
  }
}

export function windowPresetDays(preset: UsageWindowPreset): number {
  switch (preset) {
    case "today":
    case "yesterday":
    case "24h":
      return 1;
    case "7d":
      return 7;
    case "30d":
      return 30;
    case "90d":
      return 90;
  }
}

export function decodeUsageWindowPreset(raw: unknown): UsageWindowPreset {
  if (typeof raw !== "object" || raw === null) return DEFAULT_USAGE_WINDOW_PRESET;
  if ("windowPreset" in raw && isUsageWindowPreset(raw.windowPreset)) return raw.windowPreset;
  if ("windowDays" in raw && isLegacyUsageWindowDays(raw.windowDays)) {
    return windowDaysToPreset(raw.windowDays);
  }
  return DEFAULT_USAGE_WINDOW_PRESET;
}

export function resolveUsageWindow(
  preset: UsageWindowPreset,
  now = new Date(),
  timeZone?: string,
): UsageSummaryInput {
  const resolvedTimeZone = resolveTimeZone(timeZone);
  const localToday = formatDayInZone(now.getTime(), resolvedTimeZone);

  if (preset === "today") {
    const sinceTimeMs = zonedStartOfDayMs(localToday, resolvedTimeZone);
    const todayDay = UsageDay.make(localToday);
    return {
      sinceDay: todayDay,
      untilDay: todayDay,
      timeZone: resolvedTimeZone,
      resolution: "hour",
      sinceTime: new Date(sinceTimeMs).toISOString(),
      untilTime: now.toISOString(),
    };
  }

  if (preset === "yesterday") {
    const localYesterday = shiftCalendarDay(localToday, -1);
    const sinceTimeMs = zonedStartOfDayMs(localYesterday, resolvedTimeZone);
    const untilTimeMs = zonedStartOfDayMs(localToday, resolvedTimeZone) - 1;
    const yesterdayDay = UsageDay.make(localYesterday);
    return {
      sinceDay: yesterdayDay,
      untilDay: yesterdayDay,
      timeZone: resolvedTimeZone,
      resolution: "hour",
      sinceTime: new Date(sinceTimeMs).toISOString(),
      untilTime: new Date(untilTimeMs).toISOString(),
    };
  }

  if (preset === "24h") {
    const untilTimeMs = Math.floor(now.getTime() / MINUTE_MS) * MINUTE_MS;
    const sinceTimeMs = untilTimeMs - 24 * HOUR_MS;
    return {
      sinceDay: UsageDay.make(formatDayInZone(sinceTimeMs, resolvedTimeZone)),
      untilDay: UsageDay.make(formatDayInZone(untilTimeMs, resolvedTimeZone)),
      timeZone: resolvedTimeZone,
      resolution: "hour",
      sinceTime: new Date(sinceTimeMs).toISOString(),
      untilTime: new Date(untilTimeMs).toISOString(),
    };
  }

  const days = windowPresetDays(preset);
  return {
    sinceDay: UsageDay.make(shiftCalendarDay(localToday, -(days - 1))),
    untilDay: UsageDay.make(localToday),
    timeZone: resolvedTimeZone,
    resolution: "day",
  };
}
