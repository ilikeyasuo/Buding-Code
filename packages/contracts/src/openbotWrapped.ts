import * as Schema from "effect/Schema";
import { OpenBotAvatarHue } from "./openbot.ts";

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
});
export type OpenBotWrappedBotMetric = typeof OpenBotWrappedBotMetric.Type;

export const OpenBotWrappedModelMetric = Schema.Struct({
  model: Schema.String,
  provider: Schema.String,
  threads: Schema.Int,
  turns: Schema.Int,
  estimatedTokens: Schema.Int,
  estimatedCostUsd: Schema.Number,
});
export type OpenBotWrappedModelMetric = typeof OpenBotWrappedModelMetric.Type;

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
});
export type OpenBotWrappedSummary = typeof OpenBotWrappedSummary.Type;
