import { OpenBotChannelError } from "@t3tools/contracts/openbotChannels";
import {
  OPENBOT_WRAPPED_LIMITS,
  type OpenBotWrappedBotMetric,
  type OpenBotWrappedDaypart,
  type OpenBotWrappedHeatmapDay,
  type OpenBotWrappedModelMetric,
  type OpenBotWrappedProfileKind,
  type OpenBotWrappedRecapAgent,
  type OpenBotWrappedRecapModel,
  type OpenBotWrappedRecapRoutine,
  type OpenBotWrappedSummary,
  type OpenBotWrappedSummaryInput,
  openbotWrappedDayCount,
  openbotWrappedWeekCount,
  openbotWrappedWeekOf,
} from "@t3tools/contracts/openbotWrapped";
import type { OpenBotDatabase } from "@t3tools/openbot-vendor";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type * as SqlClient from "effect/sql/SqlClient";

import {
  OPENBOT_WORKFLOWS_USAGE_ID,
  type OpenBotAgentAnalytics,
  type OpenBotAgentAnalyticsInput,
  type OpenBotAnalyticsAgent,
  type OpenBotAnalyticsDay,
  type OpenBotAnalyticsModel,
  type OpenBotAnalyticsProviderDay,
  type OpenBotAnalyticsSkill,
  type OpenBotAnalyticsTotals,
  type OpenBotHostAnalytics,
  type OpenBotHostAnalyticsInput,
  type OpenBotMemberMessageStats,
  type OpenBotMemberMessageStatsInput,
  type OpenBotUsageTokens,
  emptyOpenBotAnalyticsTotals,
  openbotAnalyticsDate,
  validateOpenBotAnalyticsRange,
} from "@t3tools/contracts/openbotAnalytics";
import {
  parseRateTable,
  priceUsageWithCacheSavings,
  type RateTable,
} from "../usage/usagePricing.ts";

export interface BotWrappedBot {
  readonly id: string;
  readonly projectId: string;
  readonly name: string;
  readonly title: string;
  readonly avatarUrl: string | null;
  readonly avatarHue: OpenBotWrappedBotMetric["avatarHue"];
  readonly avatarSeed?: string | undefined;
}

export interface BotWrappedChannel {
  readonly id: string;
  readonly archived: boolean;
  readonly members: ReadonlyArray<{ readonly agentId: string }>;
}

export interface BotWrappedRoutine {
  readonly id: string;
  readonly name: string;
}

export interface BotWrappedRoutineRun {
  readonly kind: string;
  readonly status?: string | undefined;
  readonly createdAt: string;
  readonly scheduledFor?: string | undefined;
  readonly missed?: unknown;
}

export interface BotWrappedViewer {
  readonly id: string;
  readonly admin: boolean;
}

export interface BotWrappedDeps {
  readonly sqlClientOpt: Option.Option<SqlClient.SqlClient>;
  readonly openbotDb?: OpenBotDatabase["connection"] | undefined;
  readonly viewer: BotWrappedViewer;
  readonly hiddenAgents: ReadonlySet<string>;
  readonly bots: ReadonlyArray<BotWrappedBot>;
  readonly channels: ReadonlyArray<BotWrappedChannel>;
  readonly listAgentRoutines: (botId: string) => ReadonlyArray<BotWrappedRoutine>;
  readonly listAgentRoutineRuns: (
    botId: string,
    routineId: string,
    limit: number,
    withSkipped: boolean,
  ) => ReadonlyArray<BotWrappedRoutineRun>;
  readonly listChannelRoutines: (channelId: string) => ReadonlyArray<BotWrappedRoutine>;
  readonly listChannelRoutineRuns: (
    channelId: string,
    routineId: string,
    limit: number,
    withSkipped: boolean,
  ) => ReadonlyArray<BotWrappedRoutineRun>;
  readonly nowMs?: number | undefined;
}

const DAY_MS = 86_400_000;
const SLOT_MS = 15 * 60 * 1000;
const TOKEN_KEYS = ["uncachedInput", "cachedInput", "cacheCreation", "output"] as const;

const FALLBACK_LITELLM_RATES: Readonly<Record<string, Readonly<Record<string, number>>>> = {
  "anthropic/claude-opus-4-6": {
    input_cost_per_token: 15e-6,
    output_cost_per_token: 75e-6,
    cache_read_input_token_cost: 1.5e-6,
    cache_creation_input_token_cost: 18.75e-6,
  },
  "anthropic/claude-opus-4-5": {
    input_cost_per_token: 15e-6,
    output_cost_per_token: 75e-6,
    cache_read_input_token_cost: 1.5e-6,
    cache_creation_input_token_cost: 18.75e-6,
  },
  "anthropic/claude-sonnet-4-6": {
    input_cost_per_token: 3e-6,
    output_cost_per_token: 15e-6,
    cache_read_input_token_cost: 0.3e-6,
    cache_creation_input_token_cost: 3.75e-6,
  },
  "anthropic/claude-sonnet-4-5": {
    input_cost_per_token: 3e-6,
    output_cost_per_token: 15e-6,
    cache_read_input_token_cost: 0.3e-6,
    cache_creation_input_token_cost: 3.75e-6,
  },
  "anthropic/claude-haiku-4-5": {
    input_cost_per_token: 0.8e-6,
    output_cost_per_token: 4e-6,
    cache_read_input_token_cost: 0.08e-6,
    cache_creation_input_token_cost: 1e-6,
  },
  "openai/gpt-5": {
    input_cost_per_token: 1.25e-6,
    output_cost_per_token: 10e-6,
    cache_read_input_token_cost: 0.125e-6,
  },
  "openai/gpt-5-mini": {
    input_cost_per_token: 0.25e-6,
    output_cost_per_token: 2e-6,
    cache_read_input_token_cost: 0.025e-6,
  },
  "openai/gpt-5-codex": {
    input_cost_per_token: 1.25e-6,
    output_cost_per_token: 10e-6,
    cache_read_input_token_cost: 0.125e-6,
  },
  "openai/gpt-5.4": {
    input_cost_per_token: 2.5e-6,
    output_cost_per_token: 15e-6,
    cache_read_input_token_cost: 0.25e-6,
  },
  "openai/gpt-4.1": {
    input_cost_per_token: 2e-6,
    output_cost_per_token: 8e-6,
    cache_read_input_token_cost: 0.5e-6,
  },
  "openai/gpt-4o": {
    input_cost_per_token: 2.5e-6,
    output_cost_per_token: 10e-6,
    cache_read_input_token_cost: 1.25e-6,
  },
  "openai/o3": {
    input_cost_per_token: 2e-6,
    output_cost_per_token: 8e-6,
    cache_read_input_token_cost: 0.5e-6,
  },
  "gemini/gemini-2.5-pro": {
    input_cost_per_token: 1.25e-6,
    output_cost_per_token: 10e-6,
    cache_read_input_token_cost: 0.31e-6,
  },
  "gemini/gemini-2.5-flash": {
    input_cost_per_token: 0.15e-6,
    output_cost_per_token: 0.6e-6,
    cache_read_input_token_cost: 0.0375e-6,
  },
  "xai/grok-4": {
    input_cost_per_token: 3e-6,
    output_cost_per_token: 15e-6,
    cache_read_input_token_cost: 0.75e-6,
  },
  "deepseek/deepseek-chat": {
    input_cost_per_token: 0.27e-6,
    output_cost_per_token: 1.1e-6,
    cache_read_input_token_cost: 0.07e-6,
  },
};

const FALLBACK_RATE_TABLE: RateTable = parseRateTable(FALLBACK_LITELLM_RATES);

function zeros(length: number): number[] {
  return Array.from({ length }, () => 0);
}

function incrementAt(values: number[], index: number, amount = 1): void {
  if (index >= 0 && index < values.length) {
    values[index] = (values[index] ?? 0) + amount;
  }
}

function daypartOf(hour: number): OpenBotWrappedDaypart {
  if (hour >= 6 && hour < 12) return "morning";
  if (hour >= 12 && hour < 18) return "afternoon";
  if (hour >= 18 && hour < 22) return "evening";
  return "night";
}

function clipRecapName(value: string): string {
  return value.slice(0, OPENBOT_WRAPPED_LIMITS.name);
}

function resolveValidTimeZone(candidate: string | undefined, nowMs: number): string {
  const trimmed = candidate?.trim();
  if (!trimmed) return "UTC";
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: trimmed }).format(
      DateTime.toDateUtc(DateTime.makeUnsafe(nowMs)),
    );
    return trimmed;
  } catch {
    return "UTC";
  }
}

interface DayHourStamp {
  readonly date: string;
  readonly hour: number;
  readonly dayOfWeek: number;
}

function createDayHourFormatter(timeZone: string): (iso: string) => DayHourStamp | null {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    hourCycle: "h23",
  });
  const cache = new Map<number, DayHourStamp>();
  return (iso: string) => {
    const parsed = Date.parse(iso);
    if (!Number.isFinite(parsed)) return null;
    const slot = Math.floor(parsed / SLOT_MS);
    const cached = cache.get(slot);
    if (cached) return cached;
    const parts = formatter.formatToParts(DateTime.toDateUtc(DateTime.makeUnsafe(parsed)));
    const part = (kind: string) => parts.find((item) => item.type === kind)?.value ?? "";
    const date = `${part("year")}-${part("month")}-${part("day")}`;
    const hour = Number(part("hour")) % 24;
    const dayOfWeek = DateTime.toDateUtc(DateTime.makeUnsafe(`${date}T12:00:00Z`)).getUTCDay();
    const stamp: DayHourStamp = { date, hour, dayOfWeek };
    cache.set(slot, stamp);
    return stamp;
  };
}

function tupleKey(parts: ReadonlyArray<string>): string {
  return parts.map((part) => `${part.length}:${part}`).join("|");
}

function isoFromMs(ms: number): string {
  return DateTime.formatIso(DateTime.makeUnsafe(ms));
}

function createAnalyticsDateResolver(timeZone: string): (iso: string) => string | null {
  const cache = new Map<number, string>();
  return (iso: string) => {
    const parsed = Date.parse(iso);
    if (!Number.isFinite(parsed)) return null;
    const slot = Math.floor(parsed / SLOT_MS);
    const cached = cache.get(slot);
    if (cached !== undefined) return cached;
    const date = openbotAnalyticsDate(DateTime.toDateUtc(DateTime.makeUnsafe(parsed)), timeZone);
    cache.set(slot, date);
    return date;
  };
}

function modelRatesPerMillion(model: string): { readonly input: number; readonly output: number } {
  const lower = model.toLowerCase();
  if (lower.includes("opus")) return { input: 15, output: 75 };
  if (lower.includes("haiku") || lower.includes("mini") || lower.includes("flash")) {
    return { input: 0.8, output: 4 };
  }
  if (lower.includes("gpt-5") || lower.includes("o3") || lower.includes("o1")) {
    return { input: 5, output: 20 };
  }
  return { input: 3, output: 15 };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asNonNegativeInt(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return null;
  return Math.round(value);
}

function asNonNegativeNumber(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return null;
  return value;
}

function asNonEmptyString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function parseOpenBotTokensJson(raw: unknown): OpenBotUsageTokens | null {
  if (typeof raw !== "string") return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  const rec = asRecord(parsed);
  if (!rec) return null;
  return {
    uncachedInput: asNonNegativeInt(rec.uncachedInput),
    cachedInput: asNonNegativeInt(rec.cachedInput),
    cacheCreation: asNonNegativeInt(rec.cacheCreation),
    output: asNonNegativeInt(rec.output),
  };
}

function parseProviderTurnUsage(
  payloadJson: string,
  fallbackModel: string | null,
): { readonly tokens: OpenBotUsageTokens; readonly model: string | null } | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(payloadJson);
  } catch {
    return null;
  }
  const rec = asRecord(parsed);
  if (!rec) return null;
  const reportedModel = asNonEmptyString(rec.model);

  const turnUsage = asRecord(rec.turnTokenUsage);
  if (turnUsage) {
    if (turnUsage.localCommand === true) {
      const models = Array.isArray(turnUsage.models) ? turnUsage.models : [];
      const firstModel = asNonEmptyString(models[0]) ?? reportedModel ?? fallbackModel;
      return {
        model: firstModel,
        tokens: { uncachedInput: 0, cachedInput: 0, cacheCreation: 0, output: 0 },
      };
    }
    const input = asNonNegativeInt(turnUsage.inputTokens);
    const cached = asNonNegativeInt(turnUsage.cachedInputTokens);
    const cacheCreation = asNonNegativeInt(turnUsage.cacheCreationTokens);
    const output = asNonNegativeInt(turnUsage.outputTokens);
    const otherUsage = asRecord(turnUsage.otherUsage);
    const otherIn = asNonNegativeInt(otherUsage?.inputTokens) ?? 0;
    const otherOut = asNonNegativeInt(otherUsage?.outputTokens) ?? 0;
    const hasCounts =
      input !== null ||
      output !== null ||
      (cached ?? 0) > 0 ||
      (cacheCreation ?? 0) > 0 ||
      otherIn > 0 ||
      otherOut > 0;
    if (!hasCounts) return null;

    const uncachedInput =
      input !== null
        ? Math.max(0, input - (cached ?? 0) - (cacheCreation ?? 0)) + otherIn
        : otherIn > 0
          ? otherIn
          : null;
    const outputTotal = output !== null ? output + otherOut : otherOut > 0 ? otherOut : null;
    const models = Array.isArray(turnUsage.models) ? turnUsage.models : [];
    const firstModel = asNonEmptyString(models[0]) ?? reportedModel ?? fallbackModel;
    return {
      model: firstModel,
      tokens: {
        uncachedInput,
        cachedInput: cached,
        cacheCreation,
        output: outputTotal,
      },
    };
  }

  const snapshot = asRecord(rec.tokenUsage);
  if (!snapshot) return null;
  const cached = asNonNegativeInt(snapshot.cachedInputTokens);
  const output = asNonNegativeInt(snapshot.outputTokens);
  const usedTokens = asNonNegativeInt(snapshot.usedTokens);
  const rawInput =
    asNonNegativeInt(snapshot.inputTokens) ??
    (usedTokens !== null ? Math.max(0, usedTokens - (output ?? 0)) : null);
  const uncachedInput = rawInput !== null ? Math.max(0, rawInput - (cached ?? 0)) : null;
  if (uncachedInput === null && cached === null && output === null) return null;
  if ((uncachedInput ?? 0) <= 0 && (cached ?? 0) <= 0 && (output ?? 0) <= 0) return null;
  return {
    model: reportedModel ?? fallbackModel,
    tokens: {
      uncachedInput,
      cachedInput: cached,
      cacheCreation: null,
      output,
    },
  };
}

function estimateUsageTokensCostUsd(model: string, tokens: OpenBotUsageTokens): number | null {
  const priced = priceUsageWithCacheSavings(FALLBACK_RATE_TABLE, {
    model,
    totals: {
      uncachedInputTokens: tokens.uncachedInput ?? 0,
      cachedInputTokens: tokens.cachedInput ?? 0,
      cacheCreationTokens: tokens.cacheCreation ?? 0,
      outputTokens: tokens.output ?? 0,
      reasoningTokens: 0,
    },
    speed: "standard",
    modelCalls: 1,
    reportedCostUsd: null,
  });
  return priced.costSource === "unpriced" ? null : priced.costUsd;
}

function queryOpenBotRows(
  db: OpenBotDatabase["connection"] | undefined,
  sql: string,
  params: ReadonlyArray<string | number> = [],
): ReadonlyArray<Record<string, unknown>> {
  if (!db) return [];
  try {
    return db.prepare(sql).all(...params) as Array<Record<string, unknown>>;
  } catch {
    return [];
  }
}

function queryOpenBotRow(
  db: OpenBotDatabase["connection"] | undefined,
  sql: string,
  params: ReadonlyArray<string | number> = [],
): Record<string, unknown> | null {
  if (!db) return null;
  try {
    const row = db.prepare(sql).get(...params);
    return asRecord(row);
  } catch {
    return null;
  }
}

function safeSync<A>(thunk: () => A, fallback: A): A {
  try {
    return thunk();
  } catch {
    return fallback;
  }
}

function visibleChannelsFor(deps: BotWrappedDeps): ReadonlyArray<BotWrappedChannel> {
  return deps.channels.filter(
    (channel) =>
      !channel.archived &&
      (deps.viewer.admin ||
        channel.members.length === 0 ||
        channel.members.some((member) => !deps.hiddenAgents.has(member.agentId))),
  );
}

/**
 * Computes the server-backed OpenBot Wrapped summary, preserving legacy 42-day fields while
 * adding full-year OpenBot ServerRecap series (`daily`, `userDaily`, `hourly`, `dayparts`,
 * per-agent/model `weekly`, and per-routine `scheduledRuns`/`weekly`/`hourly`).
 */
export const computeWrappedSummary = Effect.fn("BotWrapped.wrappedSummary")(function* (
  deps: BotWrappedDeps,
  input: OpenBotWrappedSummaryInput,
) {
  const now = deps.nowMs !== undefined ? DateTime.makeUnsafe(deps.nowMs) : DateTime.nowUnsafe();
  const nowMs = DateTime.toEpochMillis(now);
  const generatedAt = DateTime.formatIso(now);

  const timeZone = resolveValidTimeZone(input.timeZone, nowMs);
  const formatDayHour = createDayHourFormatter(timeZone);
  const todayKey = formatDayHour(generatedAt)?.date ?? generatedAt.slice(0, 10);
  const targetYear =
    input.year !== undefined && Number.isInteger(input.year)
      ? input.year
      : Number.parseInt(todayKey.slice(0, 4), 10);
  const filterByYear = input.year !== undefined && Number.isInteger(input.year);
  const yearStr = String(targetYear).padStart(4, "0");
  const yearPrefix = `${yearStr}-`;

  const recapStart = `${yearStr}-01-01`;
  const recapYearEnd = `${yearStr}-12-31`;
  const recapEnd =
    todayKey < recapStart ? recapStart : todayKey < recapYearEnd ? todayKey : recapYearEnd;
  const dayCount = openbotWrappedDayCount(recapStart, recapEnd);
  const weekCount = openbotWrappedWeekCount(recapStart, recapEnd);

  const placeInRecap = (
    stamp: DayHourStamp | null,
  ): { readonly day: number; readonly week: number; readonly hour: number } | null => {
    if (!stamp || stamp.date < recapStart || stamp.date > recapEnd) return null;
    const day = openbotWrappedDayCount(recapStart, stamp.date) - 1;
    return { day, week: openbotWrappedWeekOf(recapStart, day), hour: stamp.hour };
  };

  const visibleBots = deps.bots.filter((bot) => !deps.hiddenAgents.has(bot.id));
  const hiddenProjectIds = new Set(
    deps.bots.filter((bot) => deps.hiddenAgents.has(bot.id)).map((bot) => bot.projectId),
  );
  const visibleBotByProjectId = new Map(visibleBots.map((bot) => [bot.projectId, bot] as const));
  const visibleBotById = new Map(visibleBots.map((bot) => [bot.id, bot] as const));
  const visibleChannels = visibleChannelsFor(deps);
  const visibleChannelIds = new Set(visibleChannels.map((channel) => channel.id));

  const botStats = new Map<
    string,
    {
      id: string;
      name: string;
      title: string;
      avatarUrl: string | null;
      avatarHue: OpenBotWrappedBotMetric["avatarHue"];
      avatarSeed: string | undefined;
      threads: number;
      archivedThreads: number;
      messages: number;
      userMessages: number;
      assistantMessages: number;
      estimatedTokens: number;
      weekly: number[];
    }
  >();
  for (const bot of visibleBots) {
    botStats.set(bot.id, {
      id: bot.id,
      name: bot.name,
      title: bot.title,
      avatarUrl: bot.avatarUrl,
      avatarHue: bot.avatarHue,
      avatarSeed: bot.avatarSeed,
      threads: 0,
      archivedThreads: 0,
      messages: 0,
      userMessages: 0,
      assistantMessages: 0,
      estimatedTokens: 0,
      weekly: zeros(weekCount),
    });
  }

  const dayBuckets = new Map<
    string,
    { messages: number; userMessages: number; assistantMessages: number; threads: number }
  >();
  const touchDay = (date: string) => {
    let bucket = dayBuckets.get(date);
    if (!bucket) {
      bucket = { messages: 0, userMessages: 0, assistantMessages: 0, threads: 0 };
      dayBuckets.set(date, bucket);
    }
    return bucket;
  };
  const hourlyActivity = zeros(24);

  const recapDaily = zeros(dayCount);
  const recapUserDaily = zeros(dayCount);
  const recapHourly = zeros(24);
  const recapDayparts: Record<OpenBotWrappedDaypart, number[]> = {
    morning: zeros(weekCount),
    afternoon: zeros(weekCount),
    evening: zeros(weekCount),
    night: zeros(weekCount),
  };
  const recapAgents = new Map<string, { turns: number; weekly: number[] }>();
  const touchRecapAgent = (agentId: string) => {
    let entry = recapAgents.get(agentId);
    if (!entry) {
      entry = { turns: 0, weekly: zeros(weekCount) };
      recapAgents.set(agentId, entry);
    }
    return entry;
  };
  const recapModels = new Map<
    string,
    { turns: number; tokens: number; outputTokens: number; weekly: number[] }
  >();
  const touchRecapModel = (modelId: string) => {
    let entry = recapModels.get(modelId);
    if (!entry) {
      entry = { turns: 0, tokens: 0, outputTokens: 0, weekly: zeros(weekCount) };
      recapModels.set(modelId, entry);
    }
    return entry;
  };
  const recapRoutines = new Map<
    string,
    { name: string; scheduledRuns: number; weekly: number[]; hourly: number[] }
  >();
  let recapTokens = 0;
  let recapOutputTokens = 0;
  let recapOtherRuns = 0;

  const modelMap = new Map<
    string,
    {
      model: string;
      provider: string;
      threads: number;
      turns: number;
      inputTokens: number;
      outputTokens: number;
      weekly: number[];
    }
  >();
  const touchModel = (providerRaw: string | null, modelRaw: string | null) => {
    const provider = (providerRaw ?? "unknown").trim() || "unknown";
    const model = (modelRaw ?? provider).trim() || provider;
    const key = `${provider}::${model}`;
    let entry = modelMap.get(key);
    if (!entry) {
      entry = {
        model,
        provider,
        threads: 0,
        turns: 0,
        inputTokens: 0,
        outputTokens: 0,
        weekly: zeros(weekCount),
      };
      modelMap.set(key, entry);
    }
    return entry;
  };

  let totalThreads = 0;
  let archivedThreads = 0;
  let totalUserMessages = 0;
  let totalAssistantMessages = 0;
  let estimatedInputTokens = 0;
  let estimatedOutputTokens = 0;
  let weekendEvents = 0;
  let totalTimedEvents = 0;
  let rangeStart: string | null = null;
  let rangeEnd: string | null = null;

  const noteDateRange = (date: string) => {
    if (rangeStart === null || date < rangeStart) rangeStart = date;
    if (rangeEnd === null || date > rangeEnd) rangeEnd = date;
  };

  const threadsWithRealTurnUsage = new Set<string>();

  if (Option.isSome(deps.sqlClientOpt)) {
    const sql = deps.sqlClientOpt.value;
    const threadRows = yield* sql<{
      readonly threadId: string;
      readonly projectId: string;
      readonly defaultProvider: string;
      readonly createdAt: string;
      readonly updatedAt: string;
      readonly archivedAt: string | null;
      readonly model: string | null;
      readonly provider: string | null;
    }>`
      SELECT
        thread_id AS threadId,
        project_id AS projectId,
        default_provider AS defaultProvider,
        created_at AS createdAt,
        updated_at AS updatedAt,
        archived_at AS archivedAt,
        json_extract(payload_json, '$.modelSelection.model') AS model,
        json_extract(payload_json, '$.modelSelection.provider') AS provider
      FROM orchestration_v2_projection_threads
      WHERE deleted_at IS NULL
        AND thread_id NOT LIKE 'openbot:%'
        AND thread_id NOT LIKE 'inbox-%'
        AND thread_id NOT LIKE 'routine-%'
        AND COALESCE(json_extract(payload_json, '$.lineage.workflowStep'), 0) != 1
    `.pipe(Effect.orElseSucceed(() => []));

    const threadMetaById = new Map<
      string,
      {
        readonly projectId: string;
        readonly provider: string;
        readonly model: string;
      }
    >();

    for (const row of threadRows) {
      if (hiddenProjectIds.has(row.projectId)) continue;
      const stamp = formatDayHour(row.createdAt) ?? formatDayHour(row.updatedAt);
      if (filterByYear && (!stamp || !stamp.date.startsWith(yearPrefix))) continue;
      totalThreads += 1;
      const isArchived = row.archivedAt !== null && row.archivedAt.trim().length > 0;
      if (isArchived) archivedThreads += 1;
      const bot = visibleBotByProjectId.get(row.projectId);
      const effectiveProvider = row.provider ?? row.defaultProvider ?? "unknown";
      const effectiveModel = row.model ?? effectiveProvider ?? "unknown";
      threadMetaById.set(row.threadId, {
        projectId: row.projectId,
        provider: effectiveProvider,
        model: effectiveModel,
      });
      touchModel(effectiveProvider, effectiveModel).threads += 1;
      if (bot) {
        const stats = botStats.get(bot.id);
        if (stats) {
          stats.threads += 1;
          if (isArchived) stats.archivedThreads += 1;
        }
      }
      if (stamp) {
        touchDay(stamp.date).threads += 1;
        noteDateRange(stamp.date);
      }
    }

    const providerTurnRows = yield* sql<{
      readonly threadId: string;
      readonly projectId: string;
      readonly defaultProvider: string;
      readonly model: string | null;
      readonly provider: string | null;
      readonly occurredAt: string | null;
      readonly payloadJson: string;
    }>`
      SELECT
        pt.thread_id AS threadId,
        t.project_id AS projectId,
        t.default_provider AS defaultProvider,
        json_extract(t.payload_json, '$.modelSelection.model') AS model,
        json_extract(t.payload_json, '$.modelSelection.provider') AS provider,
        COALESCE(pt.completed_at, pt.started_at, t.updated_at) AS occurredAt,
        pt.payload_json AS payloadJson
      FROM orchestration_v2_projection_provider_turns AS pt
      JOIN orchestration_v2_projection_threads AS t ON t.thread_id = pt.thread_id
      WHERE t.deleted_at IS NULL
        AND t.thread_id NOT LIKE 'openbot:%'
        AND t.thread_id NOT LIKE 'inbox-%'
        AND t.thread_id NOT LIKE 'routine-%'
        AND COALESCE(json_extract(t.payload_json, '$.lineage.workflowStep'), 0) != 1
    `.pipe(Effect.orElseSucceed(() => []));

    for (const row of providerTurnRows) {
      if (hiddenProjectIds.has(row.projectId)) continue;
      if (!row.occurredAt) continue;
      const stamp = formatDayHour(row.occurredAt);
      const at = placeInRecap(stamp);
      if (!at) continue;
      const meta = threadMetaById.get(row.threadId);
      const fallbackModel = meta?.model ?? row.model ?? row.provider ?? row.defaultProvider;
      const parsedUsage = parseProviderTurnUsage(row.payloadJson, fallbackModel);
      if (!parsedUsage) continue;
      const totalTokens =
        (parsedUsage.tokens.uncachedInput ?? 0) +
        (parsedUsage.tokens.cachedInput ?? 0) +
        (parsedUsage.tokens.cacheCreation ?? 0) +
        (parsedUsage.tokens.output ?? 0);
      const outTokens = parsedUsage.tokens.output ?? 0;
      if (totalTokens <= 0 && outTokens <= 0) continue;
      threadsWithRealTurnUsage.add(row.threadId);
      const modelId = parsedUsage.model || fallbackModel || "unknown";
      const recapModel = touchRecapModel(modelId);
      recapModel.tokens += totalTokens;
      recapModel.outputTokens += outTokens;
      recapTokens += totalTokens;
      recapOutputTokens += outTokens;
    }

    const messageRows = yield* sql<{
      readonly threadId: string;
      readonly projectId: string;
      readonly role: string;
      readonly createdAt: string;
      readonly textLen: number | null;
      readonly defaultProvider: string;
      readonly model: string | null;
      readonly provider: string | null;
    }>`
      SELECT
        m.thread_id AS threadId,
        t.project_id AS projectId,
        m.role AS role,
        m.created_at AS createdAt,
        LENGTH(COALESCE(json_extract(m.payload_json, '$.text'), '')) AS textLen,
        t.default_provider AS defaultProvider,
        json_extract(t.payload_json, '$.modelSelection.model') AS model,
        json_extract(t.payload_json, '$.modelSelection.provider') AS provider
      FROM orchestration_v2_projection_messages AS m
      JOIN orchestration_v2_projection_threads AS t ON t.thread_id = m.thread_id
      WHERE t.deleted_at IS NULL
        AND t.thread_id NOT LIKE 'openbot:%'
        AND t.thread_id NOT LIKE 'inbox-%'
        AND t.thread_id NOT LIKE 'routine-%'
        AND COALESCE(json_extract(t.payload_json, '$.lineage.workflowStep'), 0) != 1
        AND m.streaming = 0
        AND m.role IN ('user', 'assistant')
    `.pipe(Effect.orElseSucceed(() => []));

    for (const row of messageRows) {
      if (hiddenProjectIds.has(row.projectId)) continue;
      const stamp = formatDayHour(row.createdAt);
      if (filterByYear && (!stamp || !stamp.date.startsWith(yearPrefix))) continue;
      const isUser = row.role === "user";
      const isAssistant = row.role === "assistant";
      if (!isUser && !isAssistant) continue;
      if (isUser) totalUserMessages += 1;
      else totalAssistantMessages += 1;

      const charLen = Math.max(0, Number(row.textLen ?? 0));
      const estTokens = charLen > 0 ? Math.max(1, Math.ceil(charLen / 4)) : 0;
      if (isUser) estimatedInputTokens += estTokens;
      else estimatedOutputTokens += estTokens;

      const bot = visibleBotByProjectId.get(row.projectId);
      const meta = threadMetaById.get(row.threadId);
      const provider = meta?.provider ?? row.provider ?? row.defaultProvider ?? "unknown";
      const model = meta?.model ?? row.model ?? provider;
      const modelEntry = touchModel(provider, model);
      if (isAssistant) {
        modelEntry.turns += 1;
        modelEntry.outputTokens += estTokens;
      } else {
        modelEntry.inputTokens += estTokens;
      }

      if (bot) {
        const stats = botStats.get(bot.id);
        if (stats) {
          stats.messages += 1;
          if (isUser) stats.userMessages += 1;
          else stats.assistantMessages += 1;
          stats.estimatedTokens += estTokens;
        }
      }

      if (stamp) {
        const bucket = touchDay(stamp.date);
        bucket.messages += 1;
        if (isUser) bucket.userMessages += 1;
        else bucket.assistantMessages += 1;
        incrementAt(hourlyActivity, stamp.hour);
        totalTimedEvents += 1;
        if (stamp.dayOfWeek === 0 || stamp.dayOfWeek === 6) weekendEvents += 1;
        noteDateRange(stamp.date);

        const at = placeInRecap(stamp);
        if (at) {
          incrementAt(recapDaily, at.day);
          if (isUser) {
            incrementAt(recapUserDaily, at.day);
            incrementAt(recapHourly, at.hour);
            incrementAt(recapDayparts[daypartOf(at.hour)], at.week);
          } else {
            if (bot) {
              const agentEntry = touchRecapAgent(bot.id);
              agentEntry.turns += 1;
              incrementAt(agentEntry.weekly, at.week);
              const stats = botStats.get(bot.id);
              if (stats) incrementAt(stats.weekly, at.week);
            }
            const recapModel = touchRecapModel(model);
            recapModel.turns += 1;
            incrementAt(recapModel.weekly, at.week);
            incrementAt(modelEntry.weekly, at.week);
          }
          if (!threadsWithRealTurnUsage.has(row.threadId) && estTokens > 0) {
            const recapModel = touchRecapModel(model);
            recapModel.tokens += estTokens;
            recapTokens += estTokens;
            if (isAssistant) {
              recapModel.outputTokens += estTokens;
              recapOutputTokens += estTokens;
            }
          }
        }
      }
    }
  }

  // Include visible OpenBot channel messages in the ServerRecap arrays (matching OpenBot's server-recap.ts).
  if (deps.openbotDb && visibleChannelIds.size > 0) {
    const recapRangeStart = isoFromMs(Date.parse(`${recapStart}T00:00:00Z`) - DAY_MS);
    const recapRangeEnd = isoFromMs(Date.parse(`${recapEnd}T00:00:00Z`) + 2 * DAY_MS);
    const channelMessageRows = queryOpenBotRows(
      deps.openbotDb,
      `SELECT
        channel_id,
        json_extract(message_json, '$.author.kind') AS author_kind,
        json_extract(message_json, '$.author.id') AS author_id,
        json_extract(message_json, '$.message.createdAt') AS created_at
      FROM projection_channel_messages
      WHERE json_extract(message_json, '$.message.itemType') IS NULL
        AND json_extract(message_json, '$.message.createdAt') >= ?
        AND json_extract(message_json, '$.message.createdAt') < ?`,
      [recapRangeStart, recapRangeEnd],
    );
    for (const row of channelMessageRows) {
      const channelId = asNonEmptyString(row.channel_id);
      if (!channelId || !visibleChannelIds.has(channelId)) continue;
      const createdAt = asNonEmptyString(row.created_at);
      if (!createdAt) continue;
      const at = placeInRecap(formatDayHour(createdAt));
      if (!at) continue;
      const authorKind = asNonEmptyString(row.author_kind);
      const authorId = asNonEmptyString(row.author_id);
      if (authorKind === "member") {
        incrementAt(recapDaily, at.day);
        incrementAt(recapUserDaily, at.day);
        incrementAt(recapHourly, at.hour);
        incrementAt(recapDayparts[daypartOf(at.hour)], at.week);
      } else if (authorKind === "agent" && authorId && visibleBotById.has(authorId)) {
        incrementAt(recapDaily, at.day);
        const agentEntry = touchRecapAgent(authorId);
        agentEntry.turns += 1;
        incrementAt(agentEntry.weekly, at.week);
        const stats = botStats.get(authorId);
        if (stats) incrementAt(stats.weekly, at.week);
      }
    }
  }

  // Count routines and routine runs across visible bots & channels.
  let routineCount = 0;
  let routineRuns = 0;
  let scheduledRoutineRuns = 0;
  const recordRoutineRun = (routine: BotWrappedRoutine, run: BotWrappedRoutineRun) => {
    const stamp = formatDayHour(run.createdAt);
    if (filterByYear && (!stamp || !stamp.date.startsWith(yearPrefix))) return;
    routineRuns += 1;
    if (run.kind === "scheduled") scheduledRoutineRuns += 1;

    const isMissed = run.missed !== undefined && run.missed !== null;
    const isSucceeded = run.status === undefined || run.status === "succeeded";
    if (isMissed || !isSucceeded) return;

    const scheduled = run.kind === "scheduled";
    const recapStamp = formatDayHour(
      scheduled ? (run.scheduledFor ?? run.createdAt) : run.createdAt,
    );
    const at = placeInRecap(recapStamp);
    if (!at) return;

    if (!scheduled) {
      recapOtherRuns += 1;
      return;
    }
    let entry = recapRoutines.get(routine.id);
    if (!entry) {
      entry = {
        name: routine.name,
        scheduledRuns: 0,
        weekly: zeros(weekCount),
        hourly: zeros(24),
      };
      recapRoutines.set(routine.id, entry);
    }
    entry.scheduledRuns += 1;
    incrementAt(entry.weekly, at.week);
    incrementAt(entry.hourly, at.hour);
  };

  for (const bot of visibleBots) {
    const routines = safeSync(() => deps.listAgentRoutines(bot.id), []);
    routineCount += routines.length;
    for (const routine of routines) {
      const runs = safeSync(() => deps.listAgentRoutineRuns(bot.id, routine.id, 1_000, false), []);
      for (const run of runs) recordRoutineRun(routine, run);
    }
  }
  for (const channel of visibleChannels) {
    const routines = safeSync(() => deps.listChannelRoutines(channel.id), []);
    routineCount += routines.length;
    for (const routine of routines) {
      const runs = safeSync(
        () => deps.listChannelRoutineRuns(channel.id, routine.id, 1_000, false),
        [],
      );
      for (const run of runs) recordRoutineRun(routine, run);
    }
  }

  const activeDayKeys = [...dayBuckets.entries()]
    .filter(([, bucket]) => bucket.messages > 0 || bucket.threads > 0)
    .map(([date]) => date)
    .toSorted();

  let longestStreak = 0;
  if (activeDayKeys.length > 0) {
    longestStreak = 1;
    let current = 1;
    for (let idx = 1; idx < activeDayKeys.length; idx += 1) {
      const prev = Date.parse(`${activeDayKeys[idx - 1]}T00:00:00Z`);
      const next = Date.parse(`${activeDayKeys[idx]}T00:00:00Z`);
      if (next - prev === DAY_MS) {
        current += 1;
        if (current > longestStreak) longestStreak = current;
      } else {
        current = 1;
      }
    }
  }

  let busiestDay: string | null = null;
  let busiestDayCount = 0;
  for (const [date, bucket] of dayBuckets.entries()) {
    const count = bucket.messages > 0 ? bucket.messages : bucket.threads;
    if (count > busiestDayCount) {
      busiestDay = date;
      busiestDayCount = count;
    }
  }

  const peakHour =
    totalTimedEvents > 0
      ? hourlyActivity.reduce(
          (best, count, hour) => (count > (hourlyActivity[best] ?? 0) ? hour : best),
          0,
        )
      : 10;

  const todayUtcMs = Date.parse(`${todayKey}T00:00:00Z`);
  const calendar42Days: OpenBotWrappedHeatmapDay[] = [];
  for (let offset = 41; offset >= 0; offset -= 1) {
    const date = DateTime.formatIso(DateTime.makeUnsafe(todayUtcMs - offset * DAY_MS)).slice(0, 10);
    const bucket = dayBuckets.get(date);
    calendar42Days.push({
      date,
      messages: bucket?.messages ?? 0,
      userMessages: bucket?.userMessages ?? 0,
      assistantMessages: bucket?.assistantMessages ?? 0,
      threads: bucket?.threads ?? 0,
    });
  }

  const topBots: OpenBotWrappedBotMetric[] = [...botStats.values()]
    .toSorted(
      (left, right) =>
        right.messages - left.messages ||
        right.threads - left.threads ||
        left.name.localeCompare(right.name),
    )
    .slice(0, 10)
    .map(({ avatarSeed, ...rest }) => ({
      ...rest,
      ...(avatarSeed !== undefined ? { avatarSeed } : {}),
    }));

  const totalBotActivity = topBots.reduce(
    (sum, bot) => sum + (bot.messages > 0 ? bot.messages : bot.threads),
    0,
  );
  const leadBotActivity = topBots[0]
    ? topBots[0].messages > 0
      ? topBots[0].messages
      : topBots[0].threads
    : 0;
  const leadBotShare = totalBotActivity > 0 ? leadBotActivity / totalBotActivity : 0;

  let estimatedCostUsd = 0;
  const topModels: OpenBotWrappedModelMetric[] = [...modelMap.values()]
    .map((entry) => {
      const rates = modelRatesPerMillion(entry.model);
      const cost =
        (entry.inputTokens / 1_000_000) * rates.input +
        (entry.outputTokens / 1_000_000) * rates.output;
      estimatedCostUsd += cost;
      return {
        model: entry.model,
        provider: entry.provider,
        threads: entry.threads,
        turns: entry.turns,
        estimatedTokens: entry.inputTokens + entry.outputTokens,
        estimatedCostUsd: Math.round(cost * 10_000) / 10_000,
        weekly: entry.weekly,
      };
    })
    .toSorted(
      (left, right) =>
        right.turns - left.turns ||
        right.threads - left.threads ||
        right.estimatedTokens - left.estimatedTokens ||
        left.model.localeCompare(right.model),
    )
    .slice(0, 10);

  const weekendShare = totalTimedEvents > 0 ? weekendEvents / totalTimedEvents : 0;
  const profile: OpenBotWrappedProfileKind =
    routineRuns >= 10
      ? "automator"
      : visibleBots.length >= 4 && leadBotShare < 0.5
        ? "teamCaptain"
        : visibleBots.length >= 1 && leadBotShare >= 0.65
          ? "dynamicDuo"
          : weekendShare >= 0.35
            ? "weekendBuilder"
            : peakHour >= 22 || peakHour < 6
              ? "nightOwl"
              : peakHour >= 5 && peakHour < 10
                ? "earlyBird"
                : "regular";

  const agents: OpenBotWrappedRecapAgent[] = [...recapAgents.entries()]
    .toSorted(([, left], [, right]) => right.turns - left.turns)
    .slice(0, OPENBOT_WRAPPED_LIMITS.agents)
    .map(([id, agent]) => ({
      id: clipRecapName(id),
      name: clipRecapName(visibleBotById.get(id)?.name ?? ""),
      turns: agent.turns,
      weekly: agent.weekly,
    }));

  const models: OpenBotWrappedRecapModel[] = [...recapModels.entries()]
    .filter(([, model]) => model.turns > 0 || model.tokens > 0)
    .toSorted(([, left], [, right]) => right.turns - left.turns || right.tokens - left.tokens)
    .slice(0, OPENBOT_WRAPPED_LIMITS.models)
    .map(([id, model]) => ({
      id: clipRecapName(id),
      turns: model.turns,
      tokens: model.tokens,
      outputTokens: model.outputTokens,
      weekly: model.weekly,
    }));

  const routines: OpenBotWrappedRecapRoutine[] = [...recapRoutines.entries()]
    .toSorted(([, left], [, right]) => right.scheduledRuns - left.scheduledRuns)
    .slice(0, OPENBOT_WRAPPED_LIMITS.routines)
    .map(([id, routine]) => ({
      id: clipRecapName(id),
      name: clipRecapName(routine.name),
      scheduledRuns: routine.scheduledRuns,
      weekly: routine.weekly,
      hourly: routine.hourly,
    }));

  return {
    generatedAt,
    year: targetYear,
    timeZone,
    rangeStart,
    rangeEnd,
    totalThreads,
    archivedThreads,
    activeThreads: Math.max(0, totalThreads - archivedThreads),
    totalChannels: visibleChannels.length,
    totalBots: visibleBots.length,
    totalMessages: totalUserMessages + totalAssistantMessages,
    totalUserMessages,
    totalAssistantMessages,
    activeDays: activeDayKeys.length,
    longestStreak,
    busiestDay,
    busiestDayCount,
    peakHour,
    hourlyActivity,
    weekendShare,
    calendar42Days,
    topBots,
    topModels,
    leadBotShare,
    routineCount,
    routineRuns,
    scheduledRoutineRuns,
    estimatedInputTokens,
    estimatedOutputTokens,
    estimatedTotalTokens: estimatedInputTokens + estimatedOutputTokens,
    estimatedCostUsd: Math.round(estimatedCostUsd * 10_000) / 10_000,
    profile,
    start: recapStart,
    end: recapEnd,
    daily: recapDaily,
    userDaily: recapUserDaily,
    hourly: recapHourly,
    dayparts: recapDayparts,
    activeAgents: recapAgents.size,
    agents,
    models,
    tokens: recapTokens,
    outputTokens: recapOutputTokens,
    otherRuns: recapOtherRuns,
    routines,
  } satisfies OpenBotWrappedSummary;
});

interface MutableAnalyticsTotals {
  uncachedInput: number | null;
  cachedInput: number | null;
  cacheCreation: number | null;
  output: number | null;
  processedTokens: number;
  estimatedCostUsd: number | null;
  sessions: number;
  userMessages: number;
  assistantMessages: number;
  turns: number;
  missingUsageTurns: number;
  unpricedRecords: number;
  incompleteRecords: number;
}

interface AnalyticsBucket {
  readonly values: MutableAnalyticsTotals;
  readonly sessions: Set<string>;
  readonly turns: Set<string>;
  readonly usageTurns: Set<string>;
}

function makeAnalyticsBucket(): AnalyticsBucket {
  return {
    values: { ...emptyOpenBotAnalyticsTotals() },
    sessions: new Set(),
    turns: new Set(),
    usageTurns: new Set(),
  };
}

function finishAnalyticsBucket(item: AnalyticsBucket): OpenBotAnalyticsTotals {
  let missingUsageTurns = 0;
  for (const turn of item.turns) {
    if (!item.usageTurns.has(turn)) missingUsageTurns += 1;
  }
  return {
    ...item.values,
    sessions: item.sessions.size,
    turns: item.turns.size,
    missingUsageTurns,
  };
}

interface MutableProviderDay {
  readonly date: string;
  readonly provider: string;
  processedTokens: number;
  cachedInput: number | null;
  estimatedCostUsd: number | null;
}

/**
 * Port of OpenBot `host:get-analytics` (`readUsageReport`). Combines OpenBot's `agent_usage_*`
 * tables with T3 Code's `orchestration_v2_projection_*` provider turns and messages.
 */
export const computeHostAnalytics = Effect.fn("BotWrapped.hostAnalytics")(function* (
  deps: BotWrappedDeps,
  input: OpenBotHostAnalyticsInput,
) {
  const checked = validateOpenBotAnalyticsRange(input);
  if (!checked.ok) {
    return yield* new OpenBotChannelError({ reason: "refused", message: checked.message });
  }
  if (input.agentId !== undefined && (input.agentId.length === 0 || input.agentId.length > 256)) {
    return yield* new OpenBotChannelError({
      reason: "refused",
      message: "Invalid analytics agent filter.",
    });
  }
  if (input.agentId !== undefined && deps.hiddenAgents.has(input.agentId)) {
    return yield* new OpenBotChannelError({
      reason: "refused",
      message: "Access to this bot's analytics is restricted.",
    });
  }

  const now = deps.nowMs !== undefined ? DateTime.makeUnsafe(deps.nowMs) : DateTime.nowUnsafe();
  const generatedAt = DateTime.formatIso(now);
  const rangeStart = isoFromMs(Date.parse(checked.startDate) - DAY_MS);
  const rangeEnd = isoFromMs(Date.parse(checked.endDate) + 2 * DAY_MS);
  const dateOf = createAnalyticsDateResolver(checked.timeZone);

  const visibleBots = deps.bots.filter((bot) => !deps.hiddenAgents.has(bot.id));
  const hiddenProjectIds = new Set(
    deps.bots.filter((bot) => deps.hiddenAgents.has(bot.id)).map((bot) => bot.projectId),
  );
  const visibleBotByProjectId = new Map(visibleBots.map((bot) => [bot.projectId, bot] as const));

  const totals = makeAnalyticsBucket();
  const days = new Map<string, AnalyticsBucket>();
  for (
    let cursor = Date.parse(`${checked.startDate}T00:00:00Z`);
    cursor <= Date.parse(`${checked.endDate}T00:00:00Z`);
    cursor += DAY_MS
  ) {
    days.set(isoFromMs(cursor).slice(0, 10), makeAnalyticsBucket());
  }

  const models = new Map<string, { provider: string; model: string; bucket: AnalyticsBucket }>();
  const agents = new Map<string, AnalyticsBucket>();
  const providerDays = new Map<string, MutableProviderDay>();
  let updatedAt: string | null = null;
  let earliestObservedAt: string | null = null;

  const noteTimestamp = (ts: string) => {
    if (updatedAt === null || ts > updatedAt) updatedAt = ts;
    if (earliestObservedAt === null || ts < earliestObservedAt) earliestObservedAt = ts;
  };

  const resolveScope = (
    occurredAt: string,
    recordedAt: string,
    agentId: string,
    provider: string,
    model: string,
  ): { readonly targets: AnalyticsBucket[]; readonly cell: MutableProviderDay | null } => {
    const date = dateOf(occurredAt);
    if (!date) return { targets: [], cell: null };
    const day = days.get(date);
    if (!day) return { targets: [], cell: null };
    noteTimestamp(recordedAt);

    const modelKey = tupleKey([provider, model]);
    let modelEntry = models.get(modelKey);
    if (!modelEntry) {
      modelEntry = { provider, model, bucket: makeAnalyticsBucket() };
      models.set(modelKey, modelEntry);
    }

    let agentEntry = agents.get(agentId);
    if (!agentEntry) {
      agentEntry = makeAnalyticsBucket();
      agents.set(agentId, agentEntry);
    }

    const cellKey = tupleKey([date, provider]);
    let cell = providerDays.get(cellKey);
    if (!cell) {
      cell = { date, provider, processedTokens: 0, cachedInput: null, estimatedCostUsd: null };
      providerDays.set(cellKey, cell);
    }
    return { targets: [totals, day, modelEntry.bucket, agentEntry], cell };
  };

  const applyUsageRecord = (params: {
    readonly occurredAt: string;
    readonly recordedAt: string;
    readonly agentId: string;
    readonly provider: string;
    readonly model: string;
    readonly sessionId: string;
    readonly turnId: string;
    readonly tokens: OpenBotUsageTokens;
    readonly estimatedCostUsd: number | null;
  }) => {
    const scope = resolveScope(
      params.occurredAt,
      params.recordedAt,
      params.agentId,
      params.provider,
      params.model,
    );
    if (scope.targets.length === 0) return;

    const turnKey = tupleKey([params.agentId, params.provider, params.sessionId, params.turnId]);
    const sessionKey = tupleKey([params.agentId, params.provider, params.sessionId]);
    const reported = TOKEN_KEYS.some((key) => params.tokens[key] !== null);
    const incomplete = TOKEN_KEYS.some((key) => params.tokens[key] === null);

    for (const target of scope.targets) {
      if (reported) target.usageTurns.add(turnKey);
      target.sessions.add(sessionKey);
      for (const key of TOKEN_KEYS) {
        const count = params.tokens[key];
        if (count !== null) {
          target.values[key] = (target.values[key] ?? 0) + count;
          target.values.processedTokens += count;
        }
      }
      if (incomplete) target.values.incompleteRecords += 1;
      if (params.estimatedCostUsd !== null) {
        target.values.estimatedCostUsd =
          (target.values.estimatedCostUsd ?? 0) + params.estimatedCostUsd;
      } else {
        target.values.unpricedRecords += 1;
      }
    }

    if (scope.cell) {
      for (const key of TOKEN_KEYS) {
        const count = params.tokens[key];
        if (count !== null) scope.cell.processedTokens += count;
      }
      if (params.tokens.cachedInput !== null) {
        scope.cell.cachedInput = (scope.cell.cachedInput ?? 0) + params.tokens.cachedInput;
      }
      if (params.estimatedCostUsd !== null) {
        scope.cell.estimatedCostUsd = (scope.cell.estimatedCostUsd ?? 0) + params.estimatedCostUsd;
      }
    }
  };

  // Source A: OpenBot's agent_usage_* tables in openbot.sqlite (exact OpenBot semantics).
  const openbotRecordedTurnIds = new Set<string>();
  const readOpenBotUsageTable = (table: string) =>
    input.agentId !== undefined
      ? queryOpenBotRows(
          deps.openbotDb,
          `SELECT * FROM ${table} WHERE agent_id = ? AND occurred_at >= ? AND occurred_at < ?`,
          [input.agentId, rangeStart, rangeEnd],
        )
      : queryOpenBotRows(
          deps.openbotDb,
          `SELECT * FROM ${table} WHERE occurred_at >= ? AND occurred_at < ?`,
          [rangeStart, rangeEnd],
        );

  for (const row of readOpenBotUsageTable("agent_usage_records")) {
    const agentId = asNonEmptyString(row.agent_id);
    const provider = asNonEmptyString(row.provider);
    const model = asNonEmptyString(row.model);
    const sessionId = asNonEmptyString(row.session_id);
    const turnId = asNonEmptyString(row.turn_id);
    const occurredAt = asNonEmptyString(row.occurred_at);
    if (!agentId || !provider || !model || !sessionId || !turnId || !occurredAt) continue;
    if (deps.hiddenAgents.has(agentId)) continue;
    const tokens = parseOpenBotTokensJson(row.tokens_json);
    if (!tokens) continue;
    const recordedAt = asNonEmptyString(row.recorded_at) ?? occurredAt;
    const cost =
      asNonNegativeNumber(row.estimated_cost_usd) ?? estimateUsageTokensCostUsd(model, tokens);
    openbotRecordedTurnIds.add(turnId);
    applyUsageRecord({
      occurredAt,
      recordedAt,
      agentId,
      provider,
      model,
      sessionId,
      turnId,
      tokens,
      estimatedCostUsd: cost,
    });
  }

  for (const row of readOpenBotUsageTable("agent_usage_activity")) {
    const agentId = asNonEmptyString(row.agent_id);
    const provider = asNonEmptyString(row.provider);
    const model = asNonEmptyString(row.model);
    const sessionId = asNonEmptyString(row.session_id);
    const turnId = asNonEmptyString(row.turn_id);
    const kind = asNonEmptyString(row.kind);
    const occurredAt = asNonEmptyString(row.occurred_at);
    if (!agentId || !provider || !model || !sessionId || !turnId || !kind || !occurredAt) continue;
    if (deps.hiddenAgents.has(agentId)) continue;
    const scope = resolveScope(occurredAt, occurredAt, agentId, provider, model).targets;
    if (scope.length === 0) continue;
    if (kind === "turn") {
      openbotRecordedTurnIds.add(turnId);
      const turnKey = tupleKey([agentId, provider, sessionId, turnId]);
      const sessionKey = tupleKey([agentId, provider, sessionId]);
      for (const target of scope) {
        target.turns.add(turnKey);
        target.sessions.add(sessionKey);
      }
    } else if (kind === "user") {
      for (const target of scope) target.values.userMessages += 1;
    } else {
      for (const target of scope) target.values.assistantMessages += 1;
    }
  }

  // Source B: T3 Code's orchestration_v2_projection_* tables.
  if (Option.isSome(deps.sqlClientOpt)) {
    const sql = deps.sqlClientOpt.value;
    const resolveAgentForThread = (projectId: string, isWorkflowStep: number): string | null => {
      if (hiddenProjectIds.has(projectId)) return null;
      if (isWorkflowStep === 1) return OPENBOT_WORKFLOWS_USAGE_ID;
      const bot = visibleBotByProjectId.get(projectId);
      return bot ? bot.id : null;
    };

    const providerTurnRows = yield* sql<{
      readonly providerTurnId: string;
      readonly threadId: string;
      readonly projectId: string;
      readonly defaultProvider: string;
      readonly provider: string | null;
      readonly model: string | null;
      readonly isWorkflowStep: number;
      readonly occurredAt: string | null;
      readonly payloadJson: string;
    }>`
      SELECT
        pt.provider_turn_id AS providerTurnId,
        pt.thread_id AS threadId,
        t.project_id AS projectId,
        t.default_provider AS defaultProvider,
        json_extract(t.payload_json, '$.modelSelection.provider') AS provider,
        json_extract(t.payload_json, '$.modelSelection.model') AS model,
        COALESCE(json_extract(t.payload_json, '$.lineage.workflowStep'), 0) AS isWorkflowStep,
        COALESCE(pt.completed_at, pt.started_at, t.updated_at) AS occurredAt,
        pt.payload_json AS payloadJson
      FROM orchestration_v2_projection_provider_turns AS pt
      JOIN orchestration_v2_projection_threads AS t ON t.thread_id = pt.thread_id
      WHERE t.deleted_at IS NULL
        AND COALESCE(pt.completed_at, pt.started_at, t.updated_at) >= ${rangeStart}
        AND COALESCE(pt.completed_at, pt.started_at, t.updated_at) < ${rangeEnd}
    `.pipe(Effect.orElseSucceed(() => []));

    const threadsWithProviderTurns = new Set<string>();
    for (const row of providerTurnRows) {
      if (openbotRecordedTurnIds.has(row.providerTurnId)) continue;
      if (!row.occurredAt) continue;
      const agentId = resolveAgentForThread(row.projectId, Number(row.isWorkflowStep));
      if (!agentId) continue;
      if (input.agentId !== undefined && agentId !== input.agentId) continue;

      const provider = (row.provider ?? row.defaultProvider ?? "unknown").trim() || "unknown";
      const fallbackModel = (row.model ?? provider).trim() || provider;
      const parsedUsage = parseProviderTurnUsage(row.payloadJson, fallbackModel);
      const effectiveModel = (parsedUsage?.model ?? fallbackModel).trim() || fallbackModel;

      const scope = resolveScope(
        row.occurredAt,
        row.occurredAt,
        agentId,
        provider,
        effectiveModel,
      ).targets;
      if (scope.length === 0) continue;

      threadsWithProviderTurns.add(row.threadId);
      const turnKey = tupleKey([agentId, provider, row.threadId, row.providerTurnId]);
      const sessionKey = tupleKey([agentId, provider, row.threadId]);
      for (const target of scope) {
        target.turns.add(turnKey);
        target.sessions.add(sessionKey);
      }

      if (parsedUsage) {
        const cost = estimateUsageTokensCostUsd(effectiveModel, parsedUsage.tokens);
        applyUsageRecord({
          occurredAt: row.occurredAt,
          recordedAt: row.occurredAt,
          agentId,
          provider,
          model: effectiveModel,
          sessionId: row.threadId,
          turnId: row.providerTurnId,
          tokens: parsedUsage.tokens,
          estimatedCostUsd: cost,
        });
      }
    }

    const messageRows = yield* sql<{
      readonly messageId: string;
      readonly threadId: string;
      readonly runId: string | null;
      readonly projectId: string;
      readonly role: string;
      readonly createdAt: string;
      readonly defaultProvider: string;
      readonly provider: string | null;
      readonly model: string | null;
      readonly isWorkflowStep: number;
    }>`
      SELECT
        m.message_id AS messageId,
        m.thread_id AS threadId,
        m.run_id AS runId,
        t.project_id AS projectId,
        m.role AS role,
        m.created_at AS createdAt,
        t.default_provider AS defaultProvider,
        json_extract(t.payload_json, '$.modelSelection.provider') AS provider,
        json_extract(t.payload_json, '$.modelSelection.model') AS model,
        COALESCE(json_extract(t.payload_json, '$.lineage.workflowStep'), 0) AS isWorkflowStep
      FROM orchestration_v2_projection_messages AS m
      JOIN orchestration_v2_projection_threads AS t ON t.thread_id = m.thread_id
      WHERE t.deleted_at IS NULL
        AND m.streaming = 0
        AND m.role IN ('user', 'assistant')
        AND m.created_at >= ${rangeStart}
        AND m.created_at < ${rangeEnd}
    `.pipe(Effect.orElseSucceed(() => []));

    for (const row of messageRows) {
      const agentId = resolveAgentForThread(row.projectId, Number(row.isWorkflowStep));
      if (!agentId) continue;
      if (input.agentId !== undefined && agentId !== input.agentId) continue;
      const provider = (row.provider ?? row.defaultProvider ?? "unknown").trim() || "unknown";
      const model = (row.model ?? provider).trim() || provider;
      const scope = resolveScope(row.createdAt, row.createdAt, agentId, provider, model).targets;
      if (scope.length === 0) continue;

      const sessionKey = tupleKey([agentId, provider, row.threadId]);
      for (const target of scope) {
        target.sessions.add(sessionKey);
        if (row.role === "user") {
          target.values.userMessages += 1;
        } else {
          target.values.assistantMessages += 1;
          if (!threadsWithProviderTurns.has(row.threadId)) {
            const turnId = row.runId ?? row.messageId;
            if (!openbotRecordedTurnIds.has(turnId)) {
              target.turns.add(tupleKey([agentId, provider, row.threadId, turnId]));
            }
          }
        }
      }
    }
  }

  // Skills loaded (T3 t3_openbot_skill_loads table + legacy OpenBot agent_usage_skill_loads table).
  const skills = new Map<
    string,
    {
      skill: string;
      loads: number;
      tokens: number;
      estimatedCostUsd: number | null;
      agents: Set<string>;
    }
  >();
  let totalSkillTokens = 0;
  const seenSkillLoads = new Set<string>();
  const recordSkillLoadRow = (row: {
    readonly agentId: string | null;
    readonly skillName: string | null;
    readonly occurredAt: string | null;
    readonly turnId: string | null;
    readonly loadId: string | null;
    readonly tokens: number | null;
    readonly estimatedCostUsd: number | null;
    readonly modelName: string;
  }) => {
    const { agentId, skillName, occurredAt } = row;
    if (!agentId || !skillName || !occurredAt) return;
    if (deps.hiddenAgents.has(agentId)) return;
    const date = dateOf(occurredAt);
    if (!date || !days.has(date)) return;
    const dedupKey = row.turnId
      ? tupleKey([agentId, row.turnId, skillName])
      : row.loadId
        ? tupleKey([agentId, row.loadId])
        : null;
    if (dedupKey !== null) {
      if (seenSkillLoads.has(dedupKey)) return;
      seenSkillLoads.add(dedupKey);
    }

    let entry = skills.get(skillName);
    if (!entry) {
      entry = {
        skill: skillName,
        loads: 0,
        tokens: 0,
        estimatedCostUsd: null,
        agents: new Set(),
      };
      skills.set(skillName, entry);
    }
    entry.loads += 1;
    const tokenCount = row.tokens ?? 0;
    entry.tokens += tokenCount;
    totalSkillTokens += tokenCount;

    const cost =
      row.estimatedCostUsd ??
      (row.tokens === null
        ? null
        : estimateUsageTokensCostUsd(row.modelName, {
            uncachedInput: row.tokens,
            cachedInput: 0,
            cacheCreation: 0,
            output: 0,
          }));
    if (cost !== null) {
      entry.estimatedCostUsd = (entry.estimatedCostUsd ?? 0) + cost;
    }
    entry.agents.add(agentId);
  };

  for (const row of readOpenBotUsageTable("agent_usage_skill_loads")) {
    recordSkillLoadRow({
      agentId: asNonEmptyString(row.agent_id),
      skillName: asNonEmptyString(row.skill),
      occurredAt: asNonEmptyString(row.occurred_at),
      turnId: asNonEmptyString(row.turn_id),
      loadId: asNonEmptyString(row.load_id),
      tokens: asNonNegativeInt(row.tokens),
      estimatedCostUsd: asNonNegativeNumber(row.estimated_cost_usd),
      modelName: asNonEmptyString(row.model) ?? "",
    });
  }

  const t3SkillLoadRows =
    input.agentId !== undefined
      ? queryOpenBotRows(
          deps.openbotDb,
          `SELECT agent_id, turn_id, skill_name, skill_path, tokens, loaded_at
           FROM t3_openbot_skill_loads
           WHERE agent_id = ? AND loaded_at >= ? AND loaded_at < ?`,
          [input.agentId, rangeStart, rangeEnd],
        )
      : queryOpenBotRows(
          deps.openbotDb,
          `SELECT agent_id, turn_id, skill_name, skill_path, tokens, loaded_at
           FROM t3_openbot_skill_loads
           WHERE loaded_at >= ? AND loaded_at < ?`,
          [rangeStart, rangeEnd],
        );
  for (const row of t3SkillLoadRows) {
    recordSkillLoadRow({
      agentId: asNonEmptyString(row.agent_id),
      skillName: asNonEmptyString(row.skill_name),
      occurredAt: asNonEmptyString(row.loaded_at),
      turnId: asNonEmptyString(row.turn_id),
      loadId: asNonEmptyString(row.skill_path),
      tokens: asNonNegativeInt(row.tokens),
      estimatedCostUsd: null,
      modelName: "",
    });
  }

  const migrationRow = queryOpenBotRow(
    deps.openbotDb,
    "SELECT applied_at FROM schema_migrations WHERE version = 15",
  );
  const collectionStartedAt =
    asNonEmptyString(migrationRow?.applied_at) ?? earliestObservedAt ?? generatedAt;

  const summary = finishAnalyticsBucket(totals);
  const daily: OpenBotAnalyticsDay[] = [...days.entries()].map(([date, item]) => ({
    date,
    ...finishAnalyticsBucket(item),
  }));
  const modelRows: OpenBotAnalyticsModel[] = [...models.values()]
    .map(({ provider, model, bucket: item }) => ({
      provider,
      model,
      ...finishAnalyticsBucket(item),
      share:
        summary.processedTokens > 0 ? item.values.processedTokens / summary.processedTokens : 0,
    }))
    .toSorted(
      (left, right) =>
        right.processedTokens - left.processedTokens ||
        right.turns - left.turns ||
        left.model.localeCompare(right.model),
    );
  const agentRows: OpenBotAnalyticsAgent[] = [...agents.entries()]
    .map(([agentId, item]) => ({
      agentId,
      ...finishAnalyticsBucket(item),
      share:
        summary.processedTokens > 0 ? item.values.processedTokens / summary.processedTokens : 0,
    }))
    .toSorted(
      (left, right) =>
        right.processedTokens - left.processedTokens || left.agentId.localeCompare(right.agentId),
    );
  const providerDailyRows: OpenBotAnalyticsProviderDay[] = [...providerDays.values()]
    .toSorted(
      (left, right) =>
        left.date.localeCompare(right.date) || left.provider.localeCompare(right.provider),
    )
    .map((cell) => ({
      date: cell.date,
      provider: cell.provider,
      processedTokens: cell.processedTokens,
      cachedInput: cell.cachedInput,
      estimatedCostUsd: cell.estimatedCostUsd,
    }));
  const skillRows: OpenBotAnalyticsSkill[] = [...skills.values()]
    .map((entry) => ({
      skill: entry.skill,
      loads: entry.loads,
      tokens: entry.tokens,
      estimatedCostUsd: entry.estimatedCostUsd,
      agents: entry.agents.size,
      share: totalSkillTokens > 0 ? entry.tokens / totalSkillTokens : 0,
    }))
    .toSorted(
      (left, right) =>
        right.tokens - left.tokens ||
        right.loads - left.loads ||
        left.skill.localeCompare(right.skill),
    );

  return {
    ...(input.agentId !== undefined ? { agentId: input.agentId } : {}),
    startDate: checked.startDate,
    endDate: checked.endDate,
    timeZone: checked.timeZone,
    collectionStartedAt,
    updatedAt,
    totals: summary,
    daily,
    models: modelRows,
    agents: agentRows,
    providerDaily: providerDailyRows,
    skills: skillRows,
  } satisfies OpenBotHostAnalytics;
});

/**
 * Port of OpenBot `agent:get-analytics`. Returns per-agent analytics scoped to `input.agentId`.
 */
export const computeAgentAnalytics = Effect.fn("BotWrapped.agentAnalytics")(function* (
  deps: BotWrappedDeps,
  input: OpenBotAgentAnalyticsInput,
) {
  if (!input.agentId || input.agentId.length > 256) {
    return yield* new OpenBotChannelError({
      reason: "refused",
      message: "Invalid analytics request.",
    });
  }
  const host = yield* computeHostAnalytics(deps, {
    agentId: input.agentId,
    startDate: input.startDate,
    endDate: input.endDate,
    timeZone: input.timeZone,
  });
  return {
    agentId: input.agentId,
    startDate: host.startDate,
    endDate: host.endDate,
    timeZone: host.timeZone,
    collectionStartedAt: host.collectionStartedAt,
    updatedAt: host.updatedAt,
    totals: host.totals,
    daily: host.daily,
    models: host.models,
  } satisfies OpenBotAgentAnalytics;
});

/**
 * Port of OpenBot `agent:get-member-message-stats` (`readMemberMessageStats` / `memberMessageStats`).
 */
export const computeMemberMessageStats = Effect.fn("BotWrapped.memberMessageStats")(function* (
  deps: BotWrappedDeps,
  input?: OpenBotMemberMessageStatsInput,
) {
  const senderIds =
    input?.senderIds && input.senderIds.length > 0
      ? [...new Set(input.senderIds.filter((id) => id.trim().length > 0))]
      : [deps.viewer.id];
  if (senderIds.length === 0) {
    return { firstSentAt: null, sentCount: 0 } satisfies OpenBotMemberMessageStats;
  }

  let firstSentAt: string | null = null;
  let sentCount = 0;

  const mergeStats = (first: string | null, count: number) => {
    if (count <= 0) return;
    sentCount += count;
    if (first && (firstSentAt === null || first < firstSentAt)) {
      firstSentAt = first;
    }
  };

  if (deps.openbotDb) {
    const senderSet = new Set(senderIds);
    const threadMsgRows = queryOpenBotRows(
      deps.openbotDb,
      `SELECT json_extract(message_json, '$.senderMember.id') AS sender_id,
        MIN(created_at) AS first_sent_at, COUNT(*) AS sent_count
      FROM projection_thread_messages
      WHERE author = 'user' AND COALESCE(item_type, '') NOT IN ('routine', 'agent_welcome')
        AND thread_id NOT IN (SELECT thread_id FROM projection_channel_contexts)
        AND thread_id NOT IN (SELECT thread_id FROM projection_messaging_threads)
        AND json_type(message_json, '$.senderMember.id') = 'text'
        AND COALESCE(json_extract(message_json, '$.source'), 'user') = 'user'
      GROUP BY sender_id`,
    );
    for (const row of threadMsgRows) {
      const senderId = asNonEmptyString(row.sender_id);
      if (!senderId || !senderSet.has(senderId)) continue;
      mergeStats(asNonEmptyString(row.first_sent_at), asNonNegativeInt(row.sent_count) ?? 0);
    }

    const visibleChannelIds = new Set(visibleChannelsFor(deps).map((channel) => channel.id));
    if (visibleChannelIds.size > 0) {
      const channelMsgRows = queryOpenBotRows(
        deps.openbotDb,
        `SELECT channel_id,
          json_extract(message_json, '$.author.id') AS author_id,
          MIN(json_extract(message_json, '$.message.createdAt')) AS first_sent_at,
          COUNT(*) AS sent_count
        FROM projection_channel_messages
        WHERE json_extract(message_json, '$.author.kind') = 'member'
          AND json_extract(message_json, '$.message.itemType') IS NULL
        GROUP BY channel_id, author_id`,
      );
      for (const row of channelMsgRows) {
        const channelId = asNonEmptyString(row.channel_id);
        const authorId = asNonEmptyString(row.author_id);
        if (
          !channelId ||
          !visibleChannelIds.has(channelId) ||
          !authorId ||
          !senderSet.has(authorId)
        ) {
          continue;
        }
        mergeStats(asNonEmptyString(row.first_sent_at), asNonNegativeInt(row.sent_count) ?? 0);
      }
    }
  }

  // Local T3 DM user messages are unsigned and belong to the active viewer.
  if (Option.isSome(deps.sqlClientOpt) && senderIds.includes(deps.viewer.id)) {
    const sql = deps.sqlClientOpt.value;
    const hiddenProjectIds = new Set(
      deps.bots.filter((bot) => deps.hiddenAgents.has(bot.id)).map((bot) => bot.projectId),
    );
    const rows = yield* sql<{
      readonly projectId: string;
      readonly firstSentAt: string | null;
      readonly sentCount: number;
    }>`
      SELECT
        t.project_id AS projectId,
        MIN(m.created_at) AS firstSentAt,
        COUNT(*) AS sentCount
      FROM orchestration_v2_projection_messages AS m
      JOIN orchestration_v2_projection_threads AS t ON t.thread_id = m.thread_id
      WHERE t.deleted_at IS NULL
        AND t.thread_id NOT LIKE 'openbot:%'
        AND t.thread_id NOT LIKE 'inbox-%'
        AND t.thread_id NOT LIKE 'routine-%'
        AND COALESCE(json_extract(t.payload_json, '$.lineage.workflowStep'), 0) != 1
        AND m.streaming = 0
        AND m.role = 'user'
      GROUP BY t.project_id
    `.pipe(Effect.orElseSucceed(() => []));

    for (const row of rows) {
      if (hiddenProjectIds.has(row.projectId)) continue;
      mergeStats(row.firstSentAt, Math.max(0, Number(row.sentCount ?? 0)));
    }
  }

  return {
    firstSentAt,
    sentCount,
  } satisfies OpenBotMemberMessageStats;
});
