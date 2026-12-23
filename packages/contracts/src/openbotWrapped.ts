import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";
import { OpenBotAvatarHue } from "./openbot.ts";

export const OPENBOT_WRAPPED_DAYPARTS = ["morning", "afternoon", "evening", "night"] as const;
export const OpenBotWrappedDaypart = Schema.Literals(OPENBOT_WRAPPED_DAYPARTS);
export type OpenBotWrappedDaypart = typeof OpenBotWrappedDaypart.Type;

export const OPENBOT_WRAPPED_LIMITS = {
  days: 400,
  weeks: 60,
  agents: 100,
  models: 40,
  routines: 100,
  name: 200,
} as const;

const DAY_MS = 86_400_000;

export function openbotWrappedDayCount(start: string, end: string): number {
  return (
    Math.round((Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / DAY_MS) + 1
  );
}

export function openbotWrappedWeekday(start: string, dayIndex: number): number {
  const utc = DateTime.toDateUtc(
    DateTime.makeUnsafe(Date.parse(`${start}T00:00:00Z`) + dayIndex * DAY_MS),
  );
  return (utc.getUTCDay() + 6) % 7;
}

export function openbotWrappedWeekOf(start: string, dayIndex: number): number {
  return Math.floor((openbotWrappedWeekday(start, 0) + dayIndex) / 7);
}

export function openbotWrappedWeekCount(start: string, end: string): number {
  return openbotWrappedWeekOf(start, openbotWrappedDayCount(start, end) - 1) + 1;
}

export const OpenBotWrappedSummaryInput = Schema.Struct({
  year: Schema.optionalKey(Schema.Int),
  timeZone: Schema.optionalKey(Schema.String),
});
export type OpenBotWrappedSummaryInput = typeof OpenBotWrappedSummaryInput.Type;

export const OpenBotWrappedHeatmapDay = Schema.Struct({
  date: Schema.String,
  messages: Schema.Int,
  userMessages: Schema.Int,
  assistantMessages: Schema.Int,
  threads: Schema.Int,
});
export type OpenBotWrappedHeatmapDay = typeof OpenBotWrappedHeatmapDay.Type;

export const OpenBotWrappedBotMetric = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  title: Schema.String,
  avatarUrl: Schema.NullOr(Schema.String),
  avatarHue: Schema.NullOr(OpenBotAvatarHue),
  avatarSeed: Schema.optionalKey(Schema.String),
  threads: Schema.Int,
  archivedThreads: Schema.Int,
  messages: Schema.Int,
  userMessages: Schema.Int,
  assistantMessages: Schema.Int,
  estimatedTokens: Schema.Int,
  weekly: Schema.optionalKey(Schema.Array(Schema.Int)),
});
export type OpenBotWrappedBotMetric = typeof OpenBotWrappedBotMetric.Type;

export const OpenBotWrappedModelMetric = Schema.Struct({
  model: Schema.String,
  provider: Schema.String,
  threads: Schema.Int,
  turns: Schema.Int,
  estimatedTokens: Schema.Int,
  estimatedCostUsd: Schema.Number,
  weekly: Schema.optionalKey(Schema.Array(Schema.Int)),
});
export type OpenBotWrappedModelMetric = typeof OpenBotWrappedModelMetric.Type;

export const OpenBotWrappedDayparts = Schema.Struct({
  morning: Schema.Array(Schema.Int),
  afternoon: Schema.Array(Schema.Int),
  evening: Schema.Array(Schema.Int),
  night: Schema.Array(Schema.Int),
});
export type OpenBotWrappedDayparts = typeof OpenBotWrappedDayparts.Type;

export const OpenBotWrappedRecapAgent = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  turns: Schema.Int,
  weekly: Schema.Array(Schema.Int),
});
export type OpenBotWrappedRecapAgent = typeof OpenBotWrappedRecapAgent.Type;

export const OpenBotWrappedRecapModel = Schema.Struct({
  id: Schema.String,
  turns: Schema.Int,
  tokens: Schema.Int,
  outputTokens: Schema.Int,
  weekly: Schema.Array(Schema.Int),
});
export type OpenBotWrappedRecapModel = typeof OpenBotWrappedRecapModel.Type;

export const OpenBotWrappedRecapRoutine = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  scheduledRuns: Schema.Int,
  weekly: Schema.Array(Schema.Int),
  hourly: Schema.Array(Schema.Int),
});
export type OpenBotWrappedRecapRoutine = typeof OpenBotWrappedRecapRoutine.Type;

export const OpenBotWrappedProfileKind = Schema.Literals([
  "automator",
  "dynamicDuo",
  "teamCaptain",
  "nightOwl",
  "earlyBird",
  "weekendBuilder",
  "regular",
]);
export type OpenBotWrappedProfileKind = typeof OpenBotWrappedProfileKind.Type;

export const OpenBotWrappedSummary = Schema.Struct({
  generatedAt: Schema.String,
  year: Schema.Int,
  timeZone: Schema.String,
  rangeStart: Schema.NullOr(Schema.String),
  rangeEnd: Schema.NullOr(Schema.String),
  totalThreads: Schema.Int,
  archivedThreads: Schema.Int,
  activeThreads: Schema.Int,
  totalChannels: Schema.Int,
  totalBots: Schema.Int,
  totalMessages: Schema.Int,
  totalUserMessages: Schema.Int,
  totalAssistantMessages: Schema.Int,
  activeDays: Schema.Int,
  longestStreak: Schema.Int,
  busiestDay: Schema.NullOr(Schema.String),
  busiestDayCount: Schema.Int,
  peakHour: Schema.Int,
  hourlyActivity: Schema.Array(Schema.Int),
  weekendShare: Schema.Number,
  calendar42Days: Schema.Array(OpenBotWrappedHeatmapDay),
  topBots: Schema.Array(OpenBotWrappedBotMetric),
  topModels: Schema.Array(OpenBotWrappedModelMetric),
  leadBotShare: Schema.Number,
  routineCount: Schema.Int,
  routineRuns: Schema.Int,
  scheduledRoutineRuns: Schema.Int,
  estimatedInputTokens: Schema.Int,
  estimatedOutputTokens: Schema.Int,
  estimatedTotalTokens: Schema.Int,
  estimatedCostUsd: Schema.Number,
  profile: OpenBotWrappedProfileKind,
  start: Schema.optionalKey(Schema.String),
  end: Schema.optionalKey(Schema.String),
  daily: Schema.optionalKey(Schema.Array(Schema.Int)),
  userDaily: Schema.optionalKey(Schema.Array(Schema.Int)),
  hourly: Schema.optionalKey(Schema.Array(Schema.Int)),
  dayparts: Schema.optionalKey(OpenBotWrappedDayparts),
  activeAgents: Schema.optionalKey(Schema.Int),
  agents: Schema.optionalKey(Schema.Array(OpenBotWrappedRecapAgent)),
  models: Schema.optionalKey(Schema.Array(OpenBotWrappedRecapModel)),
  tokens: Schema.optionalKey(Schema.Int),
  outputTokens: Schema.optionalKey(Schema.Int),
  otherRuns: Schema.optionalKey(Schema.Int),
  routines: Schema.optionalKey(Schema.Array(OpenBotWrappedRecapRoutine)),
});
export type OpenBotWrappedSummary = typeof OpenBotWrappedSummary.Type;
