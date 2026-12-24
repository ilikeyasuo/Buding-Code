import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OpenBotAvatarHue } from "@t3tools/contracts/openbot";
import type {
  OpenBotHostAnalytics,
  OpenBotMemberMessageStats,
} from "@t3tools/contracts/openbotAnalytics";
import type { OpenBotWrappedSummary } from "@t3tools/contracts/openbotWrapped";
import type { UsageProviderKind } from "@t3tools/contracts/usage";
import type { MergedUsage } from "@t3tools/shared/usageMerge";

import { PROVIDER_PRESENTATION } from "./usageProviders";

const DAY_MS = 86_400_000;

export interface ProfileDay {
  readonly date: string;
  readonly weekday: number;
  readonly tokens: number;
  readonly messages: number;
}

export interface ProfileAgentSummary {
  readonly id: string;
  readonly name: string;
  readonly environmentId?: EnvironmentId;
  readonly avatarUrl?: string | null;
  readonly avatarHue?: OpenBotAvatarHue | null;
  readonly avatarSeed?: string;
}

export interface ProfileStats<Agent extends { readonly id: string } = ProfileAgentSummary> {
  readonly days: readonly ProfileDay[];
  readonly tokens: number;
  readonly messages: number;
  readonly cost: number | null;
  readonly activeDays: number;
  readonly peak: ProfileDay | null;
  readonly currentStreak: number;
  readonly currentStreakStart: string | null;
  readonly longestStreak: number;
  readonly longestStreakDates: { readonly start: string; readonly end: string } | null;
  readonly busiestWeekday: number | null;
  readonly providers: readonly {
    readonly provider: string;
    readonly tokens: number;
    readonly share: number;
  }[];
  readonly models: readonly {
    readonly provider: string;
    readonly model: string;
    readonly share: number;
  }[];
  readonly teammates: readonly {
    readonly agent: Agent;
    readonly tokens: number;
  }[];
}

export type HeatLevel = 0 | 1 | 2 | 3 | 4;

function isActiveDay(day: ProfileDay): boolean {
  return day.tokens > 0 || day.messages > 0;
}

export function heatLevel(day: ProfileDay, maxTokens: number, maxMessages = 0): HeatLevel {
  if (maxTokens > 0 && day.tokens > 0) {
    const ratio = day.tokens / maxTokens;
    if (ratio <= 0.15) return 1;
    if (ratio <= 0.35) return 2;
    if (ratio <= 0.6) return 3;
    return 4;
  }
  if (day.messages > 0) {
    if (maxMessages <= 0) return 1;
    const ratio = day.messages / maxMessages;
    if (ratio <= 0.15) return 1;
    if (ratio <= 0.35) return 2;
    if (ratio <= 0.6) return 3;
    return 4;
  }
  return 0;
}

export function heatmapWeeks(
  days: readonly ProfileDay[],
): ReadonlyArray<ReadonlyArray<ProfileDay | null>> {
  const leading = days[0]?.weekday ?? 0;
  const slots: Array<ProfileDay | null> = [...Array.from({ length: leading }, () => null), ...days];
  while (slots.length % 7 !== 0) slots.push(null);
  const weeks: Array<Array<ProfileDay | null>> = [];
  for (let index = 0; index < slots.length; index += 7) {
    weeks.push(slots.slice(index, index + 7));
  }
  return weeks;
}

export function heatmapMonths(
  weeks: ReadonlyArray<ReadonlyArray<ProfileDay | null>>,
): ReadonlyArray<{ readonly week: number; readonly date: string }> {
  const months: Array<{ week: number; date: string }> = [];
  let previous = "";
  weeks.forEach((week, index) => {
    const first = week.find((day) => day !== null);
    if (!first) return;
    const month = first.date.slice(0, 7);
    if (month === previous) return;
    previous = month;
    if (index === 0 && Number(first.date.slice(8)) > 7) return;
    months.push({ week: index, date: first.date });
  });
  return months;
}

export function isKnownUsageProvider(value: string): value is UsageProviderKind {
  return Object.hasOwn(PROVIDER_PRESENTATION, value);
}

function enumerateDateSpan(startDate: string, endDate: string): string[] {
  const startMs = Date.parse(`${startDate}T00:00:00Z`);
  const endMs = Date.parse(`${endDate}T00:00:00Z`);
  if (Number.isNaN(startMs) || Number.isNaN(endMs) || endMs < startMs) return [];
  const dates: string[] = [];
  for (let time = startMs; time <= endMs; time += DAY_MS) {
    dates.push(new Date(time).toISOString().slice(0, 10));
  }
  return dates;
}

export interface ProfileStatsBuildInput {
  readonly merged: MergedUsage;
  readonly windowDays: readonly string[];
  readonly wrappedSummaries: readonly {
    readonly environmentId: EnvironmentId;
    readonly summary: OpenBotWrappedSummary;
  }[];
  readonly hostAnalytics?: readonly {
    readonly environmentId: EnvironmentId;
    readonly analytics: OpenBotHostAnalytics;
  }[];
  readonly memberMessageStats?: readonly OpenBotMemberMessageStats[];
  readonly liveAgents?: ReadonlyMap<string, ProfileAgentSummary>;
}

/**
 * Combines T3 Code's MergedUsage (exact per-day tokens, cost, providers, models, bots)
 * with server-backed openbotWrappedSummary (full-year daily/dayparts/weekly arrays)
 * and openbot.analytics.* (host analytics & member message stats) into OpenBot's ProfileStats shape.
 */
export function buildProfileStats({
  merged,
  windowDays,
  wrappedSummaries,
  hostAnalytics = [],
  memberMessageStats = [],
  liveAgents,
}: ProfileStatsBuildInput): ProfileStats<ProfileAgentSummary> {
  const tokensByDate = new Map<string, number>();
  for (const row of merged.daily) {
    tokensByDate.set(row.day, (tokensByDate.get(row.day) ?? 0) + row.totalTokens);
  }
  for (const { analytics } of hostAnalytics) {
    for (const day of analytics.daily) {
      if (day.processedTokens > 0) {
        const existing = tokensByDate.get(day.date) ?? 0;
        if (existing === 0) {
          tokensByDate.set(day.date, day.processedTokens);
        }
      }
    }
  }

  const messagesByDate = new Map<string, number>();
  for (const { summary } of wrappedSummaries) {
    if (summary.start && summary.daily && summary.daily.length > 0) {
      const startMs = Date.parse(`${summary.start}T00:00:00Z`);
      if (!Number.isNaN(startMs)) {
        for (let index = 0; index < summary.daily.length; index += 1) {
          const count = summary.daily[index] ?? 0;
          if (count <= 0) continue;
          const date = new Date(startMs + index * DAY_MS).toISOString().slice(0, 10);
          messagesByDate.set(date, (messagesByDate.get(date) ?? 0) + count);
        }
        continue;
      }
    }
    for (const day of summary.calendar42Days) {
      messagesByDate.set(day.date, (messagesByDate.get(day.date) ?? 0) + day.messages);
    }
  }
  for (const { analytics } of hostAnalytics) {
    for (const day of analytics.daily) {
      const dayMessages = day.userMessages + day.assistantMessages;
      if (dayMessages > 0 && !messagesByDate.has(day.date)) {
        messagesByDate.set(day.date, dayMessages);
      }
    }
  }

  const allDateKeys = [...windowDays, ...tokensByDate.keys(), ...messagesByDate.keys()].toSorted();
  const startDate = allDateKeys[0];
  const endDate = allDateKeys.at(-1);
  const span =
    startDate !== undefined && endDate !== undefined ? enumerateDateSpan(startDate, endDate) : [];

  const days: ProfileDay[] = span.map((date) => ({
    date,
    weekday: new Date(`${date}T00:00:00Z`).getUTCDay(),
    tokens: tokensByDate.get(date) ?? 0,
    messages: messagesByDate.get(date) ?? 0,
  }));

  let longestStreak = 0;
  let longestStreakDates: { start: string; end: string } | null = null;
  let run = 0;
  days.forEach((day, index) => {
    run = isActiveDay(day) ? run + 1 : 0;
    if (run <= longestStreak) return;
    longestStreak = run;
    longestStreakDates = {
      start: days[index - run + 1]?.date ?? day.date,
      end: day.date,
    };
  });

  const today = days.at(-1);
  const counted = today && !isActiveDay(today) ? days.slice(0, -1) : days;
  let currentStreak = 0;
  for (let index = counted.length - 1; index >= 0; index -= 1) {
    const day = counted[index];
    if (!day || !isActiveDay(day)) break;
    currentStreak += 1;
  }

  const wrappedLongestStreak = wrappedSummaries.reduce(
    (best, entry) => Math.max(best, entry.summary.longestStreak),
    0,
  );
  if (wrappedLongestStreak > longestStreak) {
    longestStreak = wrappedLongestStreak;
    longestStreakDates = null;
  }

  const weekdayWeights = Array.from({ length: 7 }, () => 0);
  const hasAnyTokens = days.some((day) => day.tokens > 0);
  for (const day of days) {
    const weight = hasAnyTokens ? day.tokens : day.messages;
    weekdayWeights[day.weekday] = (weekdayWeights[day.weekday] ?? 0) + weight;
  }
  const busiestWeight = Math.max(...weekdayWeights);
  const busiestWeekday = busiestWeight > 0 ? weekdayWeights.indexOf(busiestWeight) : null;

  const wrappedMessages = wrappedSummaries.reduce(
    (sum, entry) => sum + entry.summary.totalMessages,
    0,
  );
  const analyticsMessages = hostAnalytics.reduce(
    (sum, entry) =>
      sum + entry.analytics.totals.userMessages + entry.analytics.totals.assistantMessages,
    0,
  );
  const memberSentMessages = memberMessageStats.reduce((sum, entry) => sum + entry.sentCount, 0);
  const wrappedTokens = wrappedSummaries.reduce(
    (sum, entry) => sum + (entry.summary.tokens ?? entry.summary.estimatedTotalTokens),
    0,
  );
  const analyticsTokens = hostAnalytics.reduce(
    (sum, entry) => sum + entry.analytics.totals.processedTokens,
    0,
  );
  const wrappedCost = wrappedSummaries.reduce(
    (sum, entry) => sum + entry.summary.estimatedCostUsd,
    0,
  );
  const analyticsCost = hostAnalytics.reduce(
    (sum, entry) => sum + (entry.analytics.totals.estimatedCostUsd ?? 0),
    0,
  );

  const tokens =
    merged.totalTokens > 0
      ? merged.totalTokens
      : analyticsTokens > 0
        ? analyticsTokens
        : wrappedTokens;
  const messages = Math.max(
    wrappedMessages,
    analyticsMessages,
    memberSentMessages,
    days.reduce((sum, day) => sum + day.messages, 0),
  );
  const cost =
    merged.costUsd > 0
      ? merged.costUsd
      : analyticsCost > 0
        ? analyticsCost
        : wrappedCost > 0
          ? wrappedCost
          : null;

  const dayActiveCount = days.filter(isActiveDay).length;
  const wrappedActiveDays = wrappedSummaries.reduce(
    (best, entry) => Math.max(best, entry.summary.activeDays),
    0,
  );
  const activeDays = Math.max(dayActiveCount, wrappedActiveDays);

  const peak = days.reduce<ProfileDay | null>((best, day) => {
    const score = hasAnyTokens ? day.tokens : day.messages;
    const bestScore = best === null ? 0 : hasAnyTokens ? best.tokens : best.messages;
    return score > bestScore ? day : best;
  }, null);

  const providers =
    merged.providers.length > 0
      ? merged.providers
          .filter((row) => row.totalTokens > 0)
          .map((row) => ({
            provider: row.provider,
            tokens: row.totalTokens,
            share: tokens > 0 ? row.totalTokens / tokens : row.tokenShare,
          }))
          .toSorted((left, right) => right.tokens - left.tokens)
      : (() => {
          const map = new Map<string, number>();
          for (const { summary } of wrappedSummaries) {
            for (const model of summary.topModels) {
              map.set(model.provider, (map.get(model.provider) ?? 0) + model.estimatedTokens);
            }
          }
          const sum = [...map.values()].reduce((acc, value) => acc + value, 0);
          return [...map.entries()]
            .map(([provider, providerTokens]) => ({
              provider,
              tokens: providerTokens,
              share: sum > 0 ? providerTokens / sum : 0,
            }))
            .toSorted((left, right) => right.tokens - left.tokens);
        })();

  const models =
    merged.models.length > 0
      ? merged.models
          .filter((row) => row.totalTokens > 0)
          .toSorted((left, right) => right.totalTokens - left.totalTokens)
          .map((row) => ({
            provider: row.provider,
            model: row.model,
            share: tokens > 0 ? row.totalTokens / tokens : row.tokenShare,
          }))
      : (() => {
          const map = new Map<string, { provider: string; model: string; tokens: number }>();
          for (const { summary } of wrappedSummaries) {
            for (const model of summary.topModels) {
              const key = `${model.provider}/${model.model}`;
              const existing = map.get(key);
              if (existing) {
                existing.tokens += model.estimatedTokens;
              } else {
                map.set(key, {
                  provider: model.provider,
                  model: model.model,
                  tokens: model.estimatedTokens,
                });
              }
            }
          }
          const sum = [...map.values()].reduce((acc, row) => acc + row.tokens, 0);
          return [...map.values()]
            .toSorted((left, right) => right.tokens - left.tokens)
            .map((row) => ({
              provider: row.provider,
              model: row.model,
              share: sum > 0 ? row.tokens / sum : 0,
            }));
        })();

  const teammateMap = new Map<string, { agent: ProfileAgentSummary; tokens: number }>();
  for (const bot of merged.byBot) {
    if (bot.totalTokens <= 0) continue;
    const live = liveAgents?.get(bot.botId);
    teammateMap.set(bot.botId, {
      agent: live ?? {
        id: bot.botId,
        name: bot.botName,
        ...(bot.environmentIds[0] !== undefined ? { environmentId: bot.environmentIds[0] } : {}),
        avatarHue: bot.avatarHue as OpenBotAvatarHue | null,
      },
      tokens: bot.totalTokens,
    });
  }
  if (teammateMap.size === 0) {
    for (const { environmentId, analytics } of hostAnalytics) {
      for (const agent of analytics.agents) {
        const value =
          agent.processedTokens > 0
            ? agent.processedTokens
            : agent.userMessages + agent.assistantMessages;
        if (value <= 0) continue;
        const existing = teammateMap.get(agent.agentId);
        if (existing) {
          existing.tokens += value;
        } else {
          const live = liveAgents?.get(agent.agentId);
          teammateMap.set(agent.agentId, {
            agent: live ?? {
              id: agent.agentId,
              name: agent.agentId,
              environmentId,
            },
            tokens: value,
          });
        }
      }
    }
  }
  if (teammateMap.size === 0) {
    for (const { environmentId, summary } of wrappedSummaries) {
      for (const bot of summary.topBots) {
        const value = bot.estimatedTokens > 0 ? bot.estimatedTokens : bot.messages;
        if (value <= 0) continue;
        const existing = teammateMap.get(bot.id);
        if (existing) {
          existing.tokens += value;
        } else {
          const live = liveAgents?.get(bot.id);
          teammateMap.set(bot.id, {
            agent: live ?? {
              id: bot.id,
              name: bot.name,
              environmentId,
              avatarUrl: bot.avatarUrl,
              avatarHue: bot.avatarHue,
              ...(bot.avatarSeed !== undefined ? { avatarSeed: bot.avatarSeed } : {}),
            },
            tokens: value,
          });
        }
      }
    }
  }

  const teammates = [...teammateMap.values()].toSorted(
    (left, right) => right.tokens - left.tokens || left.agent.name.localeCompare(right.agent.name),
  );

  return {
    days,
    tokens,
    messages,
    cost,
    activeDays,
    peak,
    currentStreak,
    currentStreakStart: currentStreak > 0 ? (counted.at(-currentStreak)?.date ?? null) : null,
    longestStreak,
    longestStreakDates,
    busiestWeekday,
    providers,
    models,
    teammates,
  };
}
