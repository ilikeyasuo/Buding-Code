import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";

export const OPENBOT_WORKFLOWS_USAGE_ID = "openbot:workflows" as const;

export const OpenBotUsageTokens = Schema.Struct({
  uncachedInput: Schema.NullOr(Schema.Int),
  cachedInput: Schema.NullOr(Schema.Int),
  cacheCreation: Schema.NullOr(Schema.Int),
  output: Schema.NullOr(Schema.Int),
});
export type OpenBotUsageTokens = typeof OpenBotUsageTokens.Type;

export const OpenBotAnalyticsTotals = Schema.Struct({
  ...OpenBotUsageTokens.fields,
  processedTokens: Schema.Int,
  estimatedCostUsd: Schema.NullOr(Schema.Number),
  sessions: Schema.Int,
  userMessages: Schema.Int,
  assistantMessages: Schema.Int,
  turns: Schema.Int,
  missingUsageTurns: Schema.Int,
  unpricedRecords: Schema.Int,
  incompleteRecords: Schema.Int,
});
export type OpenBotAnalyticsTotals = typeof OpenBotAnalyticsTotals.Type;

export const OpenBotAnalyticsDay = Schema.Struct({
  date: Schema.String,
  ...OpenBotAnalyticsTotals.fields,
});
export type OpenBotAnalyticsDay = typeof OpenBotAnalyticsDay.Type;

export const OpenBotAnalyticsModel = Schema.Struct({
  provider: Schema.String,
  model: Schema.String,
  share: Schema.Number,
  ...OpenBotAnalyticsTotals.fields,
});
export type OpenBotAnalyticsModel = typeof OpenBotAnalyticsModel.Type;

export const OpenBotAnalyticsAgent = Schema.Struct({
  agentId: Schema.String,
  share: Schema.Number,
  ...OpenBotAnalyticsTotals.fields,
});
export type OpenBotAnalyticsAgent = typeof OpenBotAnalyticsAgent.Type;

export const OpenBotAnalyticsProviderDay = Schema.Struct({
  date: Schema.String,
  provider: Schema.String,
  processedTokens: Schema.Int,
  cachedInput: Schema.optionalKey(Schema.NullOr(Schema.Int)),
  estimatedCostUsd: Schema.NullOr(Schema.Number),
});
export type OpenBotAnalyticsProviderDay = typeof OpenBotAnalyticsProviderDay.Type;

export const OpenBotAnalyticsSkill = Schema.Struct({
  skill: Schema.String,
  loads: Schema.Int,
  tokens: Schema.Int,
  estimatedCostUsd: Schema.NullOr(Schema.Number),
  agents: Schema.Int,
  share: Schema.Number,
});
export type OpenBotAnalyticsSkill = typeof OpenBotAnalyticsSkill.Type;

export const OpenBotAgentAnalyticsInput = Schema.Struct({
  agentId: Schema.String,
  startDate: Schema.String,
  endDate: Schema.String,
  timeZone: Schema.String,
});
export type OpenBotAgentAnalyticsInput = typeof OpenBotAgentAnalyticsInput.Type;

export const OpenBotAgentAnalytics = Schema.Struct({
  agentId: Schema.String,
  startDate: Schema.String,
  endDate: Schema.String,
  timeZone: Schema.String,
  collectionStartedAt: Schema.String,
  updatedAt: Schema.NullOr(Schema.String),
  totals: OpenBotAnalyticsTotals,
  daily: Schema.Array(OpenBotAnalyticsDay),
  models: Schema.Array(OpenBotAnalyticsModel),
});
export type OpenBotAgentAnalytics = typeof OpenBotAgentAnalytics.Type;

export const OpenBotHostAnalyticsInput = Schema.Struct({
  startDate: Schema.String,
  endDate: Schema.String,
  timeZone: Schema.String,
  agentId: Schema.optionalKey(Schema.String),
});
export type OpenBotHostAnalyticsInput = typeof OpenBotHostAnalyticsInput.Type;

export const OpenBotHostAnalytics = Schema.Struct({
  agentId: Schema.optionalKey(Schema.String),
  startDate: Schema.String,
  endDate: Schema.String,
  timeZone: Schema.String,
  collectionStartedAt: Schema.String,
  updatedAt: Schema.NullOr(Schema.String),
  totals: OpenBotAnalyticsTotals,
  daily: Schema.Array(OpenBotAnalyticsDay),
  models: Schema.Array(OpenBotAnalyticsModel),
  agents: Schema.Array(OpenBotAnalyticsAgent),
  providerDaily: Schema.Array(OpenBotAnalyticsProviderDay),
  skills: Schema.optionalKey(Schema.Array(OpenBotAnalyticsSkill)),
});
export type OpenBotHostAnalytics = typeof OpenBotHostAnalytics.Type;

export const OpenBotMemberMessageStatsInput = Schema.Struct({
  senderIds: Schema.optionalKey(Schema.Array(Schema.String)),
});
export type OpenBotMemberMessageStatsInput = typeof OpenBotMemberMessageStatsInput.Type;

export const OpenBotMemberMessageStats = Schema.Struct({
  firstSentAt: Schema.NullOr(Schema.String),
  sentCount: Schema.Int,
});
export type OpenBotMemberMessageStats = typeof OpenBotMemberMessageStats.Type;

export function openbotAnalyticsTokens(row: {
  readonly processedTokens: number;
  readonly cachedInput?: number | null;
}): number {
  return Math.max(0, row.processedTokens - (row.cachedInput ?? 0));
}

export function openbotAnalyticsCacheHitRate(row: OpenBotUsageTokens): number | null {
  if (row.cachedInput === null || row.uncachedInput === null) return null;
  const input = row.cachedInput + row.uncachedInput + (row.cacheCreation ?? 0);
  return input > 0 ? row.cachedInput / input : null;
}

export function emptyOpenBotAnalyticsTotals(): OpenBotAnalyticsTotals {
  return {
    uncachedInput: null,
    cachedInput: null,
    cacheCreation: null,
    output: null,
    processedTokens: 0,
    estimatedCostUsd: null,
    sessions: 0,
    userMessages: 0,
    assistantMessages: 0,
    turns: 0,
    missingUsageTurns: 0,
    unpricedRecords: 0,
    incompleteRecords: 0,
  };
}

const dateFormatters = new Map<string, Intl.DateTimeFormat>();

function analyticsDateFormatter(timeZone: string): Intl.DateTimeFormat {
  const cached = dateFormatters.get(timeZone);
  if (cached) return cached;
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  dateFormatters.set(timeZone, formatter);
  return formatter;
}

export function openbotAnalyticsDate(date: Date, timeZone: string): string {
  const parts = analyticsDateFormatter(timeZone).formatToParts(date);
  const part = (type: string) => parts.find((value) => value.type === type)?.value;
  return `${part("year")}-${part("month")}-${part("day")}`;
}

export function isValidOpenBotAnalyticsDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(value)) return false;
  const parsed = Date.parse(value);
  return (
    Number.isFinite(parsed) &&
    DateTime.formatIso(DateTime.makeUnsafe(parsed)).slice(0, 10) === value
  );
}

const MAX_ANALYTICS_RANGE_MS = 366 * 86_400_000;

export function validateOpenBotAnalyticsRange(input: {
  readonly startDate: string;
  readonly endDate: string;
  readonly timeZone: string;
}):
  | {
      readonly ok: true;
      readonly startDate: string;
      readonly endDate: string;
      readonly timeZone: string;
    }
  | { readonly ok: false; readonly message: string } {
  if (!input.timeZone || input.timeZone.length > 100) {
    return { ok: false, message: "Invalid analytics request." };
  }
  if (
    !isValidOpenBotAnalyticsDate(input.startDate) ||
    !isValidOpenBotAnalyticsDate(input.endDate)
  ) {
    return { ok: false, message: "Invalid analytics date." };
  }
  if (
    input.startDate > input.endDate ||
    Date.parse(input.endDate) - Date.parse(input.startDate) > MAX_ANALYTICS_RANGE_MS
  ) {
    return { ok: false, message: "Choose an analytics range of at most 367 days." };
  }
  try {
    analyticsDateFormatter(input.timeZone).format(DateTime.toDateUtc(DateTime.makeUnsafe(0)));
  } catch {
    return { ok: false, message: "Invalid analytics time zone." };
  }
  return {
    ok: true,
    startDate: input.startDate,
    endDate: input.endDate,
    timeZone: input.timeZone,
  };
}
