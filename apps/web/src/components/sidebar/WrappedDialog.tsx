import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OpenBotBot } from "@t3tools/contracts/openbot";
import type {
  OpenBotWrappedBotMetric,
  OpenBotWrappedHeatmapDay,
  OpenBotWrappedModelMetric,
  OpenBotWrappedProfileKind,
  OpenBotWrappedRecapRoutine,
  OpenBotWrappedSummary,
} from "@t3tools/contracts/openbotWrapped";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { part, plural, T, useGT, useLocale, Var } from "gt-react";
import {
  BotIcon,
  CalendarDaysIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  Clock3Icon,
  CopyIcon,
  CpuIcon,
  DownloadIcon,
  ExternalLinkIcon,
  FlameIcon,
  PartyPopperIcon,
  PauseIcon,
  PlayIcon,
  RepeatIcon,
  RotateCcwIcon,
  Share2Icon,
  TrophyIcon,
  Volume2Icon,
  VolumeXIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { useStableCallback } from "../../hooks/useStableCallback";
import { useOpenBotPreference } from "../../lib/openbotPreferencesStore";
import { useOwnerWindow } from "../../lib/ownerWindow";
import type { OpenBotEnvironment } from "../../state/botProjects";
import { useQuietThreadShells } from "../../state/entities";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { MemberAvatar } from "../channels/ChannelAvatar";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Dialog, DialogPanel, DialogPopup } from "../ui/dialog";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { ConfettiBurst } from "./ConfettiBurst";
import { createWrappedAudio, type WrappedAudioController } from "./WrappedAudio";

export interface WrappedAgentMetric extends OpenBotWrappedBotMetric {
  readonly environmentId: EnvironmentId;
}

export interface MergedWrappedSummary {
  readonly serverLabel: string;
  readonly source: "server" | "mixed" | "client";
  readonly year: number;
  readonly rangeStart: string | null;
  readonly rangeEnd: string | null;
  readonly totalThreads: number;
  readonly archivedThreads: number;
  readonly activeThreads: number;
  readonly totalChannels: number;
  readonly totalBots: number;
  readonly totalMessages: number;
  readonly totalUserMessages: number;
  readonly totalAssistantMessages: number;
  readonly activeDays: number;
  readonly longestStreak: number;
  readonly busiestDay: string | null;
  readonly busiestDayLabel: string | null;
  readonly busiestDayCount: number;
  readonly peakHour: number;
  readonly hourlyActivity: readonly number[];
  readonly weekendShare: number;
  readonly calendar42Days: readonly OpenBotWrappedHeatmapDay[];
  readonly fullYearDaily: readonly { readonly date: string; readonly count: number }[];
  readonly daypartTotals: {
    readonly morning: number;
    readonly afternoon: number;
    readonly evening: number;
    readonly night: number;
  } | null;
  readonly topAgents: readonly WrappedAgentMetric[];
  readonly topModels: readonly OpenBotWrappedModelMetric[];
  readonly topRoutines: readonly OpenBotWrappedRecapRoutine[];
  readonly leadShare: number;
  readonly routineCount: number;
  readonly routineRuns: number;
  readonly scheduledRoutineRuns: number;
  readonly estimatedInputTokens: number;
  readonly estimatedOutputTokens: number;
  readonly estimatedTotalTokens: number;
  readonly estimatedCostUsd: number;
  readonly profile: OpenBotWrappedProfileKind;
}

export interface EnvironmentWrappedEntry {
  readonly environmentId: EnvironmentId;
  readonly summary: OpenBotWrappedSummary;
  readonly fromServer: boolean;
}

interface ShareCardLabels {
  readonly header: string;
  readonly bots: string;
  readonly conversations: string;
  readonly messages: string;
  readonly activeDays: string;
  readonly longestStreak: string;
  readonly routines: string;
  readonly peakHour: string;
  readonly estTokens: string;
  readonly topBot: string;
  readonly topModel: string;
}

function prefersReducedMotion(ownerWindow: Window): boolean {
  return ownerWindow.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function resolveLocalTimeZone(): string {
  const candidate = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return candidate && candidate.trim().length > 0 ? candidate : "UTC";
}

function computeLongestStreak(dayKeys: ReadonlySet<string>): number {
  if (dayKeys.size === 0) return 0;
  const sorted = [...dayKeys].toSorted();
  let best = 1;
  let current = 1;
  for (let index = 1; index < sorted.length; index += 1) {
    const prev = Date.parse(`${sorted[index - 1]}T00:00:00Z`);
    const next = Date.parse(`${sorted[index]}T00:00:00Z`);
    if (next - prev === 86_400_000) {
      current += 1;
      if (current > best) best = current;
    } else {
      current = 1;
    }
  }
  return best;
}

function resolveWrappedProfile(input: {
  readonly routineRuns: number;
  readonly totalBots: number;
  readonly leadShare: number;
  readonly peakHour: number;
  readonly weekendShare: number;
}): OpenBotWrappedProfileKind {
  if (input.routineRuns >= 10) return "automator";
  if (input.totalBots >= 4 && input.leadShare < 0.5) return "teamCaptain";
  if (input.totalBots >= 1 && input.leadShare >= 0.65) return "dynamicDuo";
  if (input.weekendShare >= 0.35) return "weekendBuilder";
  if (input.peakHour >= 22 || input.peakHour < 6) return "nightOwl";
  if (input.peakHour >= 5 && input.peakHour < 10) return "earlyBird";
  return "regular";
}

export function formatCompactTokens(tokens: number, locale: string): string {
  if (tokens <= 0) return "0";
  return new Intl.NumberFormat(locale, {
    notation: tokens >= 1_000 ? "compact" : "standard",
    maximumFractionDigits: tokens >= 1_000 ? 1 : 0,
  }).format(tokens);
}

export function formatEstimatedCostUsd(costUsd: number, locale: string): string {
  if (costUsd <= 0) {
    return new Intl.NumberFormat(locale, {
      style: "currency",
      currency: "USD",
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(0);
  }
  if (costUsd < 0.01) {
    return `< ${new Intl.NumberFormat(locale, {
      style: "currency",
      currency: "USD",
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(0.01)}`;
  }
  return new Intl.NumberFormat(locale, {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(costUsd);
}

function build42DayCalendarFromCounts(
  dayCounts: ReadonlyMap<string, number>,
  nowMs: number,
): OpenBotWrappedHeatmapDay[] {
  const todayIso = new Date(nowMs).toISOString().slice(0, 10);
  const todayUtcMs = Date.parse(`${todayIso}T00:00:00Z`);
  const days: OpenBotWrappedHeatmapDay[] = [];
  for (let offset = 41; offset >= 0; offset -= 1) {
    const date = new Date(todayUtcMs - offset * 86_400_000).toISOString().slice(0, 10);
    const threads = dayCounts.get(date) ?? 0;
    days.push({
      date,
      messages: 0,
      userMessages: 0,
      assistantMessages: 0,
      threads,
    });
  }
  return days;
}

export function buildClientFallbackSummary(input: {
  readonly environment: OpenBotEnvironment;
  readonly threads: ReturnType<typeof useQuietThreadShells>;
  readonly routineCount: number;
  readonly routineRuns: number;
  readonly timeZone: string;
  readonly nowMs?: number;
}): OpenBotWrappedSummary {
  const nowMs = input.nowMs ?? Date.now();
  const generatedAt = new Date(nowMs).toISOString();
  const year = new Date(nowMs).getFullYear();
  const env = input.environment;
  const bots = AsyncResult.getOrElse(env.bots, () => null)?.bots ?? [];
  const channels = (AsyncResult.getOrElse(env.channels, () => null)?.channels ?? []).filter(
    (ch) => !ch.archived,
  );
  const botByProject = new Map<
    string,
    {
      readonly id: string;
      readonly name: string;
      readonly title: string;
      readonly avatarUrl: string | null;
      readonly avatarHue: OpenBotBot["avatarHue"];
      readonly avatarSeed?: string | undefined;
      threads: number;
      archivedThreads: number;
    }
  >();
  for (const bot of bots) {
    botByProject.set(bot.projectId, {
      id: bot.id,
      name: bot.name,
      title: bot.title,
      avatarUrl: bot.avatarUrl,
      avatarHue: bot.avatarHue,
      avatarSeed: bot.avatarSeed,
      threads: 0,
      archivedThreads: 0,
    });
  }

  const dayCounts = new Map<string, number>();
  const hourlyActivity = Array.from({ length: 24 }, () => 0);
  let weekendEvents = 0;
  let totalThreads = 0;
  let archivedThreads = 0;
  let rangeStart: string | null = null;
  let rangeEnd: string | null = null;

  for (const thread of input.threads) {
    if (thread.environmentId !== env.environmentId) continue;
    const bot = botByProject.get(thread.projectId);
    if (!bot) continue;
    totalThreads += 1;
    bot.threads += 1;
    if (thread.archivedAt) {
      archivedThreads += 1;
      bot.archivedThreads += 1;
    }
    const parsed = new Date(thread.updatedAt);
    if (!Number.isNaN(parsed.getTime())) {
      const dayKey = parsed.toISOString().slice(0, 10);
      dayCounts.set(dayKey, (dayCounts.get(dayKey) ?? 0) + 1);
      if (rangeStart === null || dayKey < rangeStart) rangeStart = dayKey;
      if (rangeEnd === null || dayKey > rangeEnd) rangeEnd = dayKey;
      const hour = parsed.getHours();
      hourlyActivity[hour] = (hourlyActivity[hour] ?? 0) + 1;
      const dow = parsed.getDay();
      if (dow === 0 || dow === 6) weekendEvents += 1;
    }
  }

  const topBots: OpenBotWrappedBotMetric[] = [...botByProject.values()]
    .toSorted((left, right) => right.threads - left.threads || left.name.localeCompare(right.name))
    .slice(0, 10)
    .map(({ avatarSeed, ...rest }) => ({
      ...rest,
      ...(avatarSeed !== undefined ? { avatarSeed } : {}),
      messages: 0,
      userMessages: 0,
      assistantMessages: 0,
      estimatedTokens: 0,
    }));

  let busiestDay: string | null = null;
  let busiestDayCount = 0;
  for (const [key, count] of dayCounts.entries()) {
    if (count > busiestDayCount) {
      busiestDay = key;
      busiestDayCount = count;
    }
  }

  const peakHour =
    totalThreads > 0
      ? hourlyActivity.reduce(
          (best, count, hour) => (count > (hourlyActivity[best] ?? 0) ? hour : best),
          0,
        )
      : 10;
  const totalBotThreads = topBots.reduce((sum, entry) => sum + entry.threads, 0);
  const leadBotShare = totalBotThreads > 0 && topBots[0] ? topBots[0].threads / totalBotThreads : 0;
  const weekendShare = totalThreads > 0 ? weekendEvents / totalThreads : 0;

  return {
    generatedAt,
    year,
    timeZone: input.timeZone,
    rangeStart,
    rangeEnd,
    totalThreads,
    archivedThreads,
    activeThreads: Math.max(0, totalThreads - archivedThreads),
    totalChannels: channels.length,
    totalBots: bots.length,
    totalMessages: 0,
    totalUserMessages: 0,
    totalAssistantMessages: 0,
    activeDays: dayCounts.size,
    longestStreak: computeLongestStreak(new Set(dayCounts.keys())),
    busiestDay,
    busiestDayCount,
    peakHour,
    hourlyActivity,
    weekendShare,
    calendar42Days: build42DayCalendarFromCounts(dayCounts, nowMs),
    topBots,
    topModels: [],
    leadBotShare,
    routineCount: input.routineCount,
    routineRuns: input.routineRuns,
    scheduledRoutineRuns: 0,
    estimatedInputTokens: 0,
    estimatedOutputTokens: 0,
    estimatedTotalTokens: 0,
    estimatedCostUsd: 0,
    profile: resolveWrappedProfile({
      routineRuns: input.routineRuns,
      totalBots: bots.length,
      leadShare: leadBotShare,
      peakHour,
      weekendShare,
    }),
  };
}

export function mergeWrappedSummaries(input: {
  readonly entries: readonly EnvironmentWrappedEntry[];
  readonly serverLabel: string;
  readonly locale: string;
}): MergedWrappedSummary {
  const { entries, serverLabel, locale } = input;
  const serverCount = entries.filter((entry) => entry.fromServer).length;
  const source: MergedWrappedSummary["source"] =
    entries.length > 0 && serverCount === entries.length
      ? "server"
      : serverCount > 0
        ? "mixed"
        : "client";

  let year = new Date().getFullYear();
  let rangeStart: string | null = null;
  let rangeEnd: string | null = null;
  let totalThreads = 0;
  let archivedThreads = 0;
  let activeThreads = 0;
  let totalChannels = 0;
  let totalBots = 0;
  let totalMessages = 0;
  let totalUserMessages = 0;
  let totalAssistantMessages = 0;
  let routineCount = 0;
  let routineRuns = 0;
  let scheduledRoutineRuns = 0;
  let estimatedInputTokens = 0;
  let estimatedOutputTokens = 0;
  let estimatedTotalTokens = 0;
  let estimatedCostUsd = 0;
  let weekendWeightedNumerator = 0;
  let weekendWeightTotal = 0;

  const hourlyActivity = Array.from({ length: 24 }, () => 0);
  const calendarMap = new Map<
    string,
    {
      date: string;
      messages: number;
      userMessages: number;
      assistantMessages: number;
      threads: number;
    }
  >();
  const busiestDayTotals = new Map<string, number>();
  const fullYearDailyMap = new Map<string, number>();
  const daypartTotals = { morning: 0, afternoon: 0, evening: 0, night: 0 };
  let hasDayparts = false;
  const routineMap = new Map<
    string,
    {
      id: string;
      name: string;
      scheduledRuns: number;
      weekly: number[];
      hourly: number[];
    }
  >();
  const botEntries: WrappedAgentMetric[] = [];
  const modelMap = new Map<
    string,
    {
      model: string;
      provider: string;
      threads: number;
      turns: number;
      estimatedTokens: number;
      estimatedCostUsd: number;
      weekly: number[];
    }
  >();

  for (const entry of entries) {
    const s = entry.summary;
    if (s.year > year) year = s.year;
    if (s.rangeStart && (rangeStart === null || s.rangeStart < rangeStart)) {
      rangeStart = s.rangeStart;
    }
    if (s.rangeEnd && (rangeEnd === null || s.rangeEnd > rangeEnd)) {
      rangeEnd = s.rangeEnd;
    }
    totalThreads += s.totalThreads;
    archivedThreads += s.archivedThreads;
    activeThreads += s.activeThreads;
    totalChannels += s.totalChannels;
    totalBots += s.totalBots;
    totalMessages += s.totalMessages;
    totalUserMessages += s.totalUserMessages;
    totalAssistantMessages += s.totalAssistantMessages;
    routineCount += s.routineCount;
    routineRuns += s.routineRuns;
    scheduledRoutineRuns += s.scheduledRoutineRuns;
    estimatedInputTokens += s.estimatedInputTokens;
    estimatedOutputTokens += s.estimatedOutputTokens;
    estimatedTotalTokens += s.estimatedTotalTokens;
    estimatedCostUsd += s.estimatedCostUsd;

    const weight = s.totalMessages > 0 ? s.totalMessages : s.totalThreads;
    if (weight > 0) {
      weekendWeightedNumerator += s.weekendShare * weight;
      weekendWeightTotal += weight;
    }

    for (let hour = 0; hour < 24; hour += 1) {
      hourlyActivity[hour] = (hourlyActivity[hour] ?? 0) + (s.hourlyActivity[hour] ?? 0);
    }

    for (const day of s.calendar42Days) {
      const existing = calendarMap.get(day.date);
      if (existing) {
        existing.messages += day.messages;
        existing.userMessages += day.userMessages;
        existing.assistantMessages += day.assistantMessages;
        existing.threads += day.threads;
      } else {
        calendarMap.set(day.date, {
          date: day.date,
          messages: day.messages,
          userMessages: day.userMessages,
          assistantMessages: day.assistantMessages,
          threads: day.threads,
        });
      }
    }

    if (s.start && s.daily && s.daily.length > 0) {
      const startMs = Date.parse(`${s.start}T00:00:00Z`);
      if (!Number.isNaN(startMs)) {
        for (let index = 0; index < s.daily.length; index += 1) {
          const date = new Date(startMs + index * 86_400_000).toISOString().slice(0, 10);
          fullYearDailyMap.set(date, (fullYearDailyMap.get(date) ?? 0) + (s.daily[index] ?? 0));
        }
      }
    }

    if (s.dayparts) {
      hasDayparts = true;
      const sumPart = (arr: readonly number[]) => arr.reduce((acc, value) => acc + value, 0);
      daypartTotals.morning += sumPart(s.dayparts.morning);
      daypartTotals.afternoon += sumPart(s.dayparts.afternoon);
      daypartTotals.evening += sumPart(s.dayparts.evening);
      daypartTotals.night += sumPart(s.dayparts.night);
    }

    if (s.routines) {
      for (const routine of s.routines) {
        const existing = routineMap.get(routine.id);
        if (existing) {
          existing.scheduledRuns += routine.scheduledRuns;
          for (let index = 0; index < routine.weekly.length; index += 1) {
            existing.weekly[index] = (existing.weekly[index] ?? 0) + (routine.weekly[index] ?? 0);
          }
          for (let index = 0; index < routine.hourly.length; index += 1) {
            existing.hourly[index] = (existing.hourly[index] ?? 0) + (routine.hourly[index] ?? 0);
          }
        } else {
          routineMap.set(routine.id, {
            id: routine.id,
            name: routine.name,
            scheduledRuns: routine.scheduledRuns,
            weekly: [...routine.weekly],
            hourly: [...routine.hourly],
          });
        }
      }
    }

    if (s.busiestDay && s.busiestDayCount > 0) {
      busiestDayTotals.set(
        s.busiestDay,
        (busiestDayTotals.get(s.busiestDay) ?? 0) + s.busiestDayCount,
      );
    }

    const recapAgentWeeklyById = new Map<string, readonly number[]>(
      (s.agents ?? []).map((agent) => [agent.id, agent.weekly]),
    );
    for (const bot of s.topBots) {
      const weekly = bot.weekly ?? recapAgentWeeklyById.get(bot.id);
      botEntries.push({
        ...bot,
        ...(weekly !== undefined ? { weekly } : {}),
        environmentId: entry.environmentId,
      });
    }

    const recapModelWeeklyById = new Map<string, readonly number[]>(
      (s.models ?? []).map((model) => [model.id, model.weekly]),
    );
    for (const model of s.topModels) {
      const key = `${model.provider}::${model.model}`;
      const incomingWeekly = model.weekly ?? recapModelWeeklyById.get(model.model) ?? [];
      const existing = modelMap.get(key);
      if (existing) {
        existing.threads += model.threads;
        existing.turns += model.turns;
        existing.estimatedTokens += model.estimatedTokens;
        existing.estimatedCostUsd += model.estimatedCostUsd;
        for (let index = 0; index < incomingWeekly.length; index += 1) {
          existing.weekly[index] = (existing.weekly[index] ?? 0) + (incomingWeekly[index] ?? 0);
        }
      } else {
        modelMap.set(key, {
          model: model.model,
          provider: model.provider,
          threads: model.threads,
          turns: model.turns,
          estimatedTokens: model.estimatedTokens,
          estimatedCostUsd: model.estimatedCostUsd,
          weekly: [...incomingWeekly],
        });
      }
    }
  }

  const calendar42Days = [...calendarMap.values()]
    .toSorted((left, right) => left.date.localeCompare(right.date))
    .slice(-42);

  const mergedCalendarActiveDates = new Set(
    calendar42Days.filter((day) => day.messages > 0 || day.threads > 0).map((day) => day.date),
  );

  const activeDays =
    entries.length === 1
      ? (entries[0]?.summary.activeDays ?? 0)
      : Math.max(
          mergedCalendarActiveDates.size,
          ...entries.map((entry) => entry.summary.activeDays),
        );

  const longestStreak =
    entries.length === 1
      ? (entries[0]?.summary.longestStreak ?? 0)
      : Math.max(
          computeLongestStreak(mergedCalendarActiveDates),
          ...entries.map((entry) => entry.summary.longestStreak),
        );

  let busiestDay: string | null = null;
  let busiestDayCount = 0;
  for (const day of calendar42Days) {
    const score = day.messages > 0 ? day.messages : day.threads;
    if (score > busiestDayCount) {
      busiestDay = day.date;
      busiestDayCount = score;
    }
  }
  for (const [date, count] of busiestDayTotals.entries()) {
    if (count > busiestDayCount) {
      busiestDay = date;
      busiestDayCount = count;
    }
  }

  const hourlyTotal = hourlyActivity.reduce((sum, count) => sum + count, 0);
  const peakHour =
    hourlyTotal > 0
      ? hourlyActivity.reduce(
          (best, count, hour) => (count > (hourlyActivity[best] ?? 0) ? hour : best),
          0,
        )
      : (entries[0]?.summary.peakHour ?? 10);

  const topAgents = botEntries
    .toSorted(
      (left, right) =>
        right.messages - left.messages ||
        right.threads - left.threads ||
        left.name.localeCompare(right.name),
    )
    .slice(0, 6);

  const totalBotActivity = botEntries.reduce(
    (sum, bot) => sum + (bot.messages > 0 ? bot.messages : bot.threads),
    0,
  );
  const leadBotActivity = topAgents[0]
    ? topAgents[0].messages > 0
      ? topAgents[0].messages
      : topAgents[0].threads
    : 0;
  const leadShare =
    entries.length === 1
      ? (entries[0]?.summary.leadBotShare ?? 0)
      : totalBotActivity > 0
        ? leadBotActivity / totalBotActivity
        : 0;

  const fullYearDaily = [...fullYearDailyMap.entries()]
    .toSorted(([left], [right]) => left.localeCompare(right))
    .map(([date, count]) => ({ date, count }));

  const topRoutines: OpenBotWrappedRecapRoutine[] = [...routineMap.values()]
    .toSorted(
      (left, right) =>
        right.scheduledRuns - left.scheduledRuns || left.name.localeCompare(right.name),
    )
    .slice(0, 5);

  const topModels: OpenBotWrappedModelMetric[] = [...modelMap.values()]
    .map((model) => ({
      model: model.model,
      provider: model.provider,
      threads: model.threads,
      turns: model.turns,
      estimatedTokens: model.estimatedTokens,
      estimatedCostUsd: Math.round(model.estimatedCostUsd * 10_000) / 10_000,
      ...(model.weekly.length > 0 ? { weekly: model.weekly } : {}),
    }))
    .toSorted(
      (left, right) =>
        right.turns - left.turns ||
        right.threads - left.threads ||
        right.estimatedTokens - left.estimatedTokens ||
        left.model.localeCompare(right.model),
    )
    .slice(0, 6);

  const weekendShare = weekendWeightTotal > 0 ? weekendWeightedNumerator / weekendWeightTotal : 0;

  const busiestDayLabel = busiestDay
    ? new Intl.DateTimeFormat(locale, { month: "short", day: "numeric" }).format(
        new Date(`${busiestDay}T12:00:00Z`),
      )
    : null;

  const profile =
    entries.length === 1 && entries[0]
      ? entries[0].summary.profile
      : resolveWrappedProfile({
          routineRuns,
          totalBots,
          leadShare,
          peakHour,
          weekendShare,
        });

  return {
    serverLabel,
    source,
    year,
    rangeStart,
    rangeEnd,
    totalThreads,
    archivedThreads,
    activeThreads,
    totalChannels,
    totalBots,
    totalMessages,
    totalUserMessages,
    totalAssistantMessages,
    activeDays,
    longestStreak,
    busiestDay,
    busiestDayLabel,
    busiestDayCount,
    peakHour,
    hourlyActivity,
    weekendShare,
    calendar42Days,
    fullYearDaily,
    daypartTotals: hasDayparts ? daypartTotals : null,
    topAgents,
    topModels,
    topRoutines,
    leadShare,
    routineCount,
    routineRuns,
    scheduledRoutineRuns,
    estimatedInputTokens,
    estimatedOutputTokens,
    estimatedTotalTokens,
    estimatedCostUsd: Math.round(estimatedCostUsd * 10_000) / 10_000,
    profile,
  };
}

function useFallbackRoutineTotals(environments: readonly OpenBotEnvironment[]) {
  const [range] = useState(() => {
    const to = new Date();
    // Server enforces INPUT_LIMITS.routineCalendarDays = 44; stay within window.
    const from = new Date(to.getTime() - 42 * 86_400_000);
    return { from: from.toISOString(), to: to.toISOString() };
  });
  const totalsAtom = Atom.make((get) => {
    const byEnvironment = new Map<
      EnvironmentId,
      { readonly routineCount: number; readonly routineRuns: number }
    >();
    for (const env of environments) {
      const calendarResult = get(
        serverEnvironment.openbotRoutineCalendar({
          environmentId: env.environmentId,
          input: range,
        }),
      );
      const data = AsyncResult.getOrElse(calendarResult, () => null);
      if (data) {
        byEnvironment.set(env.environmentId, {
          routineCount: data.routines.length,
          routineRuns: data.runs.length,
        });
      }
    }
    return byEnvironment;
  });
  return useAtomValue(totalsAtom);
}

function heatmapCellTone(count: number, maxCount: number): string {
  if (count <= 0 || maxCount <= 0) return "bg-muted/60";
  const ratio = count / maxCount;
  if (ratio >= 0.75) return "bg-primary";
  if (ratio >= 0.45) return "bg-primary/75";
  if (ratio >= 0.2) return "bg-primary/45";
  return "bg-primary/25";
}

function WrappedWeeklySparkline({ values }: { readonly values: readonly number[] }) {
  const max = values.reduce((best, value) => Math.max(best, value), 0);
  if (max <= 0) return null;
  const slice = values.slice(-24);
  const startWeek = Math.max(0, values.length - slice.length);
  return (
    <div className="mt-1 flex h-3 items-end gap-px" aria-hidden>
      {slice.map((value, offset) => {
        const weekKey = `w-${startWeek + offset}`;
        const pct = value > 0 ? Math.max(20, Math.round((value / max) * 100)) : 8;
        return (
          <span
            key={weekKey}
            style={{ height: `${pct}%` }}
            className={
              value > 0
                ? "flex-1 rounded-xs bg-primary/65"
                : "flex-1 rounded-xs bg-muted-foreground/20"
            }
          />
        );
      })}
    </div>
  );
}

function downloadShareCardPng(
  summary: MergedWrappedSummary,
  profileTitle: string,
  peakHourText: string,
  locale: string,
  labels: ShareCardLabels,
  ownerWindow: Window,
) {
  const canvas = ownerWindow.document.createElement("canvas");
  canvas.width = 1080;
  canvas.height = 1350;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  const grad = ctx.createLinearGradient(0, 0, 1080, 1350);
  grad.addColorStop(0, "#111827");
  grad.addColorStop(0.55, "#1e1b4b");
  grad.addColorStop(1, "#0f172a");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 1080, 1350);

  ctx.fillStyle = "rgba(255,255,255,0.08)";
  ctx.beginPath();
  ctx.roundRect(64, 64, 952, 1222, 40);
  ctx.fill();

  ctx.fillStyle = "#a5b4fc";
  ctx.font = "600 30px system-ui, -apple-system, sans-serif";
  ctx.fillText(labels.header.toUpperCase(), 120, 148);

  ctx.fillStyle = "#ffffff";
  ctx.font = "700 66px system-ui, -apple-system, sans-serif";
  ctx.fillText(profileTitle, 120, 240);

  ctx.fillStyle = "#cbd5e1";
  ctx.font = "400 30px system-ui, -apple-system, sans-serif";
  ctx.fillText(summary.serverLabel, 120, 296);

  const stats: ReadonlyArray<readonly [string, string]> = [
    [labels.conversations.toUpperCase(), String(summary.totalThreads)],
    [
      summary.totalMessages > 0 ? labels.messages.toUpperCase() : labels.bots.toUpperCase(),
      summary.totalMessages > 0
        ? new Intl.NumberFormat(locale).format(summary.totalMessages)
        : String(summary.totalBots),
    ],
    [labels.activeDays.toUpperCase(), String(summary.activeDays)],
    [labels.longestStreak.toUpperCase(), `${summary.longestStreak}d`],
    [
      summary.estimatedTotalTokens > 0
        ? labels.estTokens.toUpperCase()
        : labels.routines.toUpperCase(),
      summary.estimatedTotalTokens > 0
        ? `${formatCompactTokens(summary.estimatedTotalTokens, locale)} · ${formatEstimatedCostUsd(summary.estimatedCostUsd, locale)}`
        : String(summary.routineCount),
    ],
    [labels.peakHour.toUpperCase(), peakHourText],
  ];
  stats.forEach(([label, value], index) => {
    const col = index % 2;
    const row = Math.floor(index / 2);
    const x = 120 + col * 430;
    const y = 370 + row * 185;
    ctx.fillStyle = "rgba(255,255,255,0.07)";
    ctx.beginPath();
    ctx.roundRect(x, y, 390, 148, 24);
    ctx.fill();
    ctx.fillStyle = "#94a3b8";
    ctx.font = "600 20px system-ui, -apple-system, sans-serif";
    ctx.fillText(label, x + 26, y + 46);
    ctx.fillStyle = "#ffffff";
    ctx.font = "700 44px system-ui, -apple-system, sans-serif";
    ctx.fillText(value, x + 26, y + 112);
  });

  if (summary.topAgents[0]) {
    ctx.fillStyle = "#94a3b8";
    ctx.font = "600 22px system-ui, -apple-system, sans-serif";
    ctx.fillText(labels.topBot.toUpperCase(), 120, 995);
    ctx.fillStyle = "#ffffff";
    ctx.font = "700 44px system-ui, -apple-system, sans-serif";
    ctx.fillText(summary.topAgents[0].name, 120, 1052);
  }

  if (summary.topModels[0]) {
    ctx.fillStyle = "#94a3b8";
    ctx.font = "600 22px system-ui, -apple-system, sans-serif";
    ctx.fillText(labels.topModel.toUpperCase(), 120, 1135);
    ctx.fillStyle = "#e2e8f0";
    ctx.font = "600 36px system-ui, -apple-system, sans-serif";
    ctx.fillText(summary.topModels[0].model, 120, 1188);
  }

  canvas.toBlob((blob) => {
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    const anchor = ownerWindow.document.createElement("a");
    anchor.href = url;
    anchor.download = "openbot-wrapped.png";
    anchor.click();
    ownerWindow.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }, "image/png");
}

const HOUR_SLOTS = Array.from({ length: 24 }, (_, hour) => ({
  hour,
  key: `hour-${String(hour).padStart(2, "0")}`,
}));

const SLIDE_IDS = [
  "intro",
  "activity",
  "roster",
  "models",
  "automation",
  "rhythm",
  "reveal",
] as const;
const SLIDE_DURATION_MS = 6500;
const NAMED_PROFILES: ReadonlySet<OpenBotWrappedProfileKind> = new Set(["dynamicDuo", "automator"]);

function easeOutExpo(progress: number): number {
  return progress >= 1 ? 1 : 1 - 2 ** (-10 * progress);
}

function isInteractiveTarget(target: EventTarget | null): boolean {
  return (
    target instanceof Element &&
    target.closest(
      'button,a,label,input,textarea,select,[role="button"],[role="switch"],[data-slot="switch"],[contenteditable="true"]',
    ) !== null
  );
}

function WrappedCountUp({
  value,
  locale,
  duration = 1_100,
}: {
  readonly value: number;
  readonly locale: string;
  readonly duration?: number;
}) {
  const ownerWindow = useOwnerWindow();
  const iconAnimations = useOpenBotPreference("iconAnimations");
  const outputRef = useRef<HTMLSpanElement>(null);
  const formattedTarget = new Intl.NumberFormat(locale).format(Math.round(value));
  const animate = iconAnimations && !prefersReducedMotion(ownerWindow);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Run a one-shot eased count-up animation via requestAnimationFrame when the slide value mounts.
  useEffect(() => {
    const element = outputRef.current;
    if (!element) return;
    const formatter = new Intl.NumberFormat(locale);
    if (!animate || value <= 0) {
      element.textContent = formatter.format(Math.round(value));
      return;
    }
    const start = ownerWindow.performance.now();
    let frame = 0;
    const tick = (now: number) => {
      const progress = Math.min(Math.max((now - start) / duration, 0), 1);
      element.textContent = formatter.format(Math.round(value * easeOutExpo(progress)));
      if (progress < 1) {
        frame = ownerWindow.requestAnimationFrame(tick);
      }
    };
    frame = ownerWindow.requestAnimationFrame(tick);
    return () => ownerWindow.cancelAnimationFrame(frame);
  }, [animate, duration, locale, ownerWindow, value]);

  return (
    <>
      <span className="sr-only">{formattedTarget}</span>
      <span ref={outputRef} aria-hidden="true">
        {animate && value > 0 ? "0" : formattedTarget}
      </span>
    </>
  );
}

export default function WrappedDialog({
  environments,
  close,
}: {
  readonly environments: readonly OpenBotEnvironment[];
  readonly close: () => void;
}) {
  const gt = useGT();
  const locale = useLocale();
  const ownerWindow = useOwnerWindow();
  const threads = useQuietThreadShells();
  const [timeZone] = useState(resolveLocalTimeZone);
  const [serverSummaries, setServerSummaries] = useState<
    ReadonlyMap<EnvironmentId, OpenBotWrappedSummary>
  >(() => new Map());
  const [loadedEnvIdsKey, setLoadedEnvIdsKey] = useState<string | null>(null);
  const runWrappedSummary = useAtomCommand(serverEnvironment.openbotWrappedSummary, {
    reportFailure: false,
    reportDefect: false,
  });
  const fetchWrappedSummary = useStableCallback(runWrappedSummary);
  const envIdsKey = environments.map((env) => env.environmentId).join("\0");
  const loadingServer = environments.length > 0 && loadedEnvIdsKey !== envIdsKey;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Query server-side openbotWrappedSummary across all connected environments on open or environment changes, falling back per environment if unsupported.
  useEffect(() => {
    if (!envIdsKey) return;
    const targetIds = envIdsKey.split("\0") as EnvironmentId[];
    const controller = new AbortController();
    let active = true;

    const loadAll = async () => {
      const results = await Promise.all(
        targetIds.map(async (environmentId) => {
          const result = await fetchWrappedSummary(
            { environmentId, input: { timeZone } },
            { signal: controller.signal },
          );
          return {
            environmentId,
            summary: result._tag === "Success" ? result.value : null,
          };
        }),
      );
      if (!active || controller.signal.aborted) return;
      const next = new Map<EnvironmentId, OpenBotWrappedSummary>();
      for (const entry of results) {
        if (entry.summary) {
          next.set(entry.environmentId, entry.summary);
        }
      }
      setServerSummaries(next);
      setLoadedEnvIdsKey(envIdsKey);
    };
    void loadAll();

    return () => {
      active = false;
      controller.abort();
    };
  }, [envIdsKey, fetchWrappedSummary, timeZone]);

  const fallbackEnvironments = environments.filter(
    (env) => !serverSummaries.has(env.environmentId),
  );
  const fallbackRoutineTotals = useFallbackRoutineTotals(fallbackEnvironments);

  const fallbackWorkspaceLabel = gt`Workspace`;
  const multiWorkspaceLabel = gt`${{ count: environments.length }} workspaces`;
  const serverLabel =
    environments.length === 1
      ? (environments[0]?.label ?? fallbackWorkspaceLabel)
      : multiWorkspaceLabel;

  const entries: EnvironmentWrappedEntry[] = environments.map((env) => {
    const serverSummary = serverSummaries.get(env.environmentId);
    if (serverSummary) {
      return {
        environmentId: env.environmentId,
        summary: serverSummary,
        fromServer: true,
      };
    }
    const routineTotals = fallbackRoutineTotals.get(env.environmentId);
    return {
      environmentId: env.environmentId,
      summary: buildClientFallbackSummary({
        environment: env,
        threads,
        routineCount: routineTotals?.routineCount ?? 0,
        routineRuns: routineTotals?.routineRuns ?? 0,
        timeZone,
      }),
      fromServer: false,
    };
  });

  const summary = mergeWrappedSummaries({ entries, serverLabel, locale });
  const iconAnimations = useOpenBotPreference("iconAnimations");
  const motionAllowed = iconAnimations && !prefersReducedMotion(ownerWindow);
  const [slideIndex, setSlideIndex] = useState(0);
  const [playing, setPlaying] = useState(() => !prefersReducedMotion(ownerWindow));
  const [held, setHeld] = useState(false);
  const [soundEnabled, setSoundEnabled] = useState(false);
  const [includeNames, setIncludeNames] = useState(true);
  const [confettiBurstKey, setConfettiBurstKey] = useState(0);
  const [revealAnchorEl, setRevealAnchorEl] = useState<HTMLDivElement | null>(null);
  const [cardTilt, setCardTilt] = useState({ x: 0, y: 0, gx: 50, gy: 50 });
  const audioRef = useRef<WrappedAudioController | null>(null);
  const holdTimerRef = useRef<number | null>(null);
  const prevSlideRef = useRef(0);
  const activeProgressBarRef = useRef<HTMLSpanElement | null>(null);
  const progressAnimRef = useRef<Animation | null>(null);

  const totalSlides = SLIDE_IDS.length;
  const activeSlide = SLIDE_IDS[slideIndex] ?? "intro";
  const effectivePlaying = playing && !held;

  const goPrev = () => setSlideIndex((current) => Math.max(0, current - 1));
  const goNext = () => setSlideIndex((current) => Math.min(totalSlides - 1, current + 1));
  const replay = () => {
    setSlideIndex(0);
    setPlaying(!prefersReducedMotion(ownerWindow));
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Manage Web Audio controller lifecycle for optional Wrapped sound cues and ambient soundtrack.
  useEffect(() => {
    const controller = createWrappedAudio(ownerWindow);
    audioRef.current = controller;
    return () => {
      controller.dispose();
      audioRef.current = null;
    };
  }, [ownerWindow]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Sync Wrapped audio mute/playback state with the Web Audio controller.
  useEffect(() => {
    const controller = audioRef.current;
    if (!controller) return;
    controller.setEnabled(soundEnabled);
    controller.setPlaying(effectivePlaying && slideIndex < totalSlides - 1);
  }, [effectivePlaying, slideIndex, soundEnabled, totalSlides]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Trigger one-shot confetti burst and audio cues when entering slides.
  useEffect(() => {
    const previous = prevSlideRef.current;
    prevSlideRef.current = slideIndex;
    if (activeSlide === "reveal") {
      const timer = ownerWindow.setTimeout(() => {
        setConfettiBurstKey((current) => current + 1);
        audioRef.current?.playRevealFanfare();
      }, 280);
      return () => ownerWindow.clearTimeout(timer);
    }
    if (previous !== slideIndex) {
      audioRef.current?.playSlideCue(slideIndex);
    }
    return undefined;
  }, [activeSlide, ownerWindow, slideIndex]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Animate the active slide progress bar once per slide and pause/resume cleanly with playback state.
  useEffect(() => {
    progressAnimRef.current?.cancel();
    progressAnimRef.current = null;
    const bar = activeProgressBarRef.current;
    if (!bar || slideIndex >= totalSlides - 1) return;
    if (!motionAllowed || typeof bar.animate !== "function") {
      bar.style.transform = "scaleX(1)";
      return;
    }
    const anim = bar.animate([{ transform: "scaleX(0)" }, { transform: "scaleX(1)" }], {
      duration: SLIDE_DURATION_MS,
      easing: "linear",
      fill: "forwards",
    });
    if (!effectivePlaying) anim.pause();
    progressAnimRef.current = anim;
    return () => {
      anim.cancel();
      if (progressAnimRef.current === anim) progressAnimRef.current = null;
    };
  }, [effectivePlaying, motionAllowed, slideIndex, totalSlides]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Clear any pending press-and-hold timer on unmount.
  useEffect(
    () => () => {
      if (holdTimerRef.current !== null) {
        ownerWindow.clearTimeout(holdTimerRef.current);
        holdTimerRef.current = null;
      }
    },
    [ownerWindow],
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Auto-advance Wrapped story slides while playing and support Left/Right arrow navigation.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "ArrowLeft") {
        event.preventDefault();
        setSlideIndex((current) => Math.max(0, current - 1));
      } else if (event.key === "ArrowRight") {
        event.preventDefault();
        setSlideIndex((current) => Math.min(totalSlides - 1, current + 1));
      } else if (event.key === " ") {
        if (
          event.target instanceof Element &&
          event.target.closest(
            'button,a,input,textarea,select,[role="button"],[contenteditable="true"]',
          )
        ) {
          return;
        }
        event.preventDefault();
        setPlaying((current) => !current);
      }
    };
    ownerWindow.addEventListener("keydown", onKeyDown);
    return () => ownerWindow.removeEventListener("keydown", onKeyDown);
  }, [ownerWindow, totalSlides]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Advance Wrapped story timer when playback is active and not on the final share slide.
  useEffect(() => {
    if (!effectivePlaying || slideIndex >= totalSlides - 1) return;
    const timer = ownerWindow.setTimeout(() => {
      setSlideIndex((current) => Math.min(totalSlides - 1, current + 1));
    }, SLIDE_DURATION_MS);
    return () => ownerWindow.clearTimeout(timer);
  }, [effectivePlaying, ownerWindow, slideIndex, totalSlides]);

  const peakHourText = new Intl.DateTimeFormat(locale, {
    hour: "numeric",
    minute: "2-digit",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(2026, 0, 1, summary.peakHour)));

  const profileTitle = (() => {
    switch (summary.profile) {
      case "automator":
        return gt`The Automator`;
      case "dynamicDuo":
        return gt`Dynamic Duo`;
      case "teamCaptain":
        return gt`Team Captain`;
      case "nightOwl":
        return gt`Night Owl`;
      case "earlyBird":
        return gt`Early Bird`;
      case "weekendBuilder":
        return gt`Weekend Builder`;
      case "regular":
        return gt`Steady Builder`;
    }
  })();

  const profileLine = (() => {
    switch (summary.profile) {
      case "automator":
        return gt`Your routines keep work moving even when you step away.`;
      case "dynamicDuo":
        return gt`You found a go-to bot and built real momentum together.`;
      case "teamCaptain":
        return gt`You coordinate a whole roster of bots across channels and tasks.`;
      case "nightOwl":
        return gt`Your sharpest sessions kick in after everyone else signs off.`;
      case "earlyBird":
        return gt`You start early and ship before the day heats up.`;
      case "weekendBuilder":
        return gt`Weekends are when your best ideas come to life.`;
      case "regular":
        return gt`Consistent daily sessions keep your workspace moving forward.`;
    }
  })();

  const shareCardLabels: ShareCardLabels = {
    header: gt`OpenBot Wrapped`,
    bots: gt`Bots`,
    conversations: gt`Conversations`,
    messages: gt`Messages`,
    activeDays: gt`Active days`,
    longestStreak: gt`Longest streak`,
    routines: gt`Routines`,
    peakHour: gt`Peak hour`,
    estTokens: gt`Est. usage`,
    topBot: gt`Top bot`,
    topModel: gt`Top model`,
  };

  const formattedTokens = formatCompactTokens(summary.estimatedTotalTokens, locale);
  const formattedInputTokens = formatCompactTokens(summary.estimatedInputTokens, locale);
  const formattedOutputTokens = formatCompactTokens(summary.estimatedOutputTokens, locale);
  const formattedCost = formatEstimatedCostUsd(summary.estimatedCostUsd, locale);
  const numberFormatter = new Intl.NumberFormat(locale);
  const dayDateFormatter = new Intl.DateTimeFormat(locale, { month: "short", day: "numeric" });

  const fullYearMax = summary.fullYearDaily.reduce((best, day) => Math.max(best, day.count), 0);
  const heatmapMax = summary.calendar42Days.reduce(
    (best, day) => Math.max(best, day.messages > 0 ? day.messages : day.threads),
    0,
  );
  const daypartSum = summary.daypartTotals
    ? summary.daypartTotals.morning +
      summary.daypartTotals.afternoon +
      summary.daypartTotals.evening +
      summary.daypartTotals.night
    : 0;
  const hourlyMax = summary.hourlyActivity.reduce((best, count) => Math.max(best, count), 0);

  const shareSummary =
    includeNames || !NAMED_PROFILES.has(summary.profile) ? summary : { ...summary, topAgents: [] };

  const sharePostUrl = `https://x.com/intent/post?text=${encodeURIComponent(
    [
      gt`OpenBot Wrapped ${{ year: summary.year }}`,
      profileTitle,
      summary.totalMessages > 0
        ? gt`${{ count: numberFormatter.format(summary.totalMessages) }} messages`
        : gt`${{ count: numberFormatter.format(summary.totalThreads) }} conversations`,
      gt`${{ count: summary.activeDays }} active days`,
    ].join(" · "),
  )}`;

  const copySummary = async () => {
    const lines = [
      gt`OpenBot Wrapped: ${{ label: summary.serverLabel }}`,
      `${profileTitle}: ${profileLine}`,
      `${gt`Bots`}: ${summary.totalBots} · ${gt`Channels`}: ${summary.totalChannels} · ${gt`Conversations`}: ${summary.totalThreads}${summary.archivedThreads > 0 ? ` (${gt`${{ count: summary.archivedThreads }} archived`})` : ""}`,
      summary.totalMessages > 0
        ? `${gt`Messages`}: ${numberFormatter.format(summary.totalMessages)} (${gt`${{ user: numberFormatter.format(summary.totalUserMessages) }} sent`} / ${gt`${{ assistant: numberFormatter.format(summary.totalAssistantMessages) }} received`})`
        : "",
      `${gt`Active days`}: ${summary.activeDays} · ${gt`Longest streak`}: ${summary.longestStreak}d · ${gt`Peak hour`}: ${peakHourText}`,
      summary.estimatedTotalTokens > 0
        ? `${gt`Est. tokens`}: ${formattedTokens} · ${gt`Est. cost`}: ${formattedCost}`
        : "",
      shareSummary.topAgents[0] ? `${gt`Top bot`}: ${shareSummary.topAgents[0].name}` : "",
      summary.topModels[0] ? `${gt`Top model`}: ${summary.topModels[0].model}` : "",
    ].filter(Boolean);
    const clipboard = ownerWindow.navigator?.clipboard ?? navigator.clipboard;
    await clipboard.writeText(lines.join("\n")).catch(() => undefined);
    toastManager.add({ type: "success", title: gt`Recap summary copied` });
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogPopup className="sm:max-w-xl" showCloseButton={false}>
        <DialogPanel>
          <div className="relative flex min-h-[30rem] flex-col justify-between gap-4 overflow-hidden rounded-xl border border-border bg-card p-5 text-card-foreground">
            {confettiBurstKey > 0 ? (
              <ConfettiBurst origin={revealAnchorEl} burstKey={confettiBurstKey} />
            ) : null}
            <div className="relative z-1 space-y-4">
              <div
                className="flex items-center gap-1.5"
                role="tablist"
                aria-label={gt`Recap slides`}
              >
                {SLIDE_IDS.map((id, index) => (
                  <button
                    key={id}
                    type="button"
                    role="tab"
                    aria-selected={index === slideIndex}
                    aria-label={gt`Slide ${{ number: index + 1 }}`}
                    onClick={() => setSlideIndex(index)}
                    className="h-1 flex-1 overflow-hidden rounded-full bg-muted transition-colors hover:bg-muted-foreground/40"
                  >
                    <span
                      ref={index === slideIndex ? activeProgressBarRef : null}
                      className={
                        index < slideIndex ||
                        (index === slideIndex && slideIndex >= totalSlides - 1)
                          ? "block h-full w-full origin-left rounded-full bg-primary"
                          : index === slideIndex
                            ? "block h-full w-full origin-left rounded-full bg-primary"
                            : "block h-full w-0 rounded-full bg-primary"
                      }
                    />
                  </button>
                ))}
              </div>

              <div className="flex items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2 text-xs font-medium text-muted-foreground">
                  <TrophyIcon className="size-3.5 shrink-0 text-primary" aria-hidden />
                  <span className="shrink-0 text-foreground">
                    <T>Wrapped Recap</T>
                  </span>
                  <span aria-hidden>·</span>
                  <span className="truncate">{summary.serverLabel}</span>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <Button
                    type="button"
                    size="icon-xs"
                    variant="ghost"
                    aria-pressed={soundEnabled}
                    aria-label={soundEnabled ? gt`Mute recap sound` : gt`Unmute recap sound`}
                    onClick={() => setSoundEnabled((current) => !current)}
                  >
                    {soundEnabled ? <Volume2Icon aria-hidden /> : <VolumeXIcon aria-hidden />}
                  </Button>
                  <Button
                    type="button"
                    size="icon-xs"
                    variant="ghost"
                    aria-label={playing ? gt`Pause recap` : gt`Play recap`}
                    onClick={() => setPlaying((current) => !current)}
                  >
                    {playing ? <PauseIcon aria-hidden /> : <PlayIcon aria-hidden />}
                  </Button>
                  <Button
                    type="button"
                    size="icon-xs"
                    variant="ghost"
                    aria-label={gt`Close recap`}
                    onClick={close}
                  >
                    <XIcon aria-hidden />
                  </Button>
                </div>
              </div>
            </div>

            <div
              className="relative z-1 my-3 flex flex-1 flex-col justify-center gap-4 select-none"
              onPointerDown={(event) => {
                if (event.button !== 0 || isInteractiveTarget(event.target)) return;
                if (holdTimerRef.current !== null) ownerWindow.clearTimeout(holdTimerRef.current);
                holdTimerRef.current = ownerWindow.setTimeout(() => {
                  setHeld(true);
                }, 220);
              }}
              onPointerUp={(event) => {
                if (event.button !== 0 || isInteractiveTarget(event.target)) return;
                if (holdTimerRef.current !== null) {
                  ownerWindow.clearTimeout(holdTimerRef.current);
                  holdTimerRef.current = null;
                }
                if (held) {
                  setHeld(false);
                  return;
                }
                if (activeSlide === "reveal") return;
                const rect = event.currentTarget.getBoundingClientRect();
                const ratio = rect.width > 0 ? (event.clientX - rect.left) / rect.width : 0.5;
                if (ratio < 0.3) goPrev();
                else goNext();
              }}
              onPointerCancel={() => {
                if (holdTimerRef.current !== null) {
                  ownerWindow.clearTimeout(holdTimerRef.current);
                  holdTimerRef.current = null;
                }
                setHeld(false);
              }}
            >
              {activeSlide === "intro" ? (
                <div className="space-y-4">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant="secondary">
                      <T>Workspace highlights</T>
                    </Badge>
                    {loadingServer ? (
                      <Badge variant="outline" size="sm">
                        <T>Syncing full history…</T>
                      </Badge>
                    ) : summary.source === "client" ? (
                      <Badge variant="outline" size="sm">
                        <T>Local snapshot</T>
                      </Badge>
                    ) : null}
                  </div>
                  <h2 className="text-3xl font-bold tracking-tight">
                    <T>Your OpenBot Wrapped is ready.</T>
                  </h2>
                  <p className="text-sm text-muted-foreground">
                    <T>
                      A snapshot of how you and your bots worked together across{" "}
                      <Var>{summary.totalBots}</Var> bots, <Var>{summary.totalChannels}</Var>{" "}
                      channels, and <Var>{summary.totalThreads}</Var> conversations.
                    </T>
                  </p>
                  <div className="grid grid-cols-2 gap-3 pt-1">
                    <div className="rounded-xl border border-border bg-muted/40 p-3.5">
                      <div className="text-2xl font-bold tabular-nums">
                        <WrappedCountUp value={summary.totalThreads} locale={locale} />
                      </div>
                      <div className="mt-0.5 text-xs text-muted-foreground">
                        {summary.archivedThreads > 0 ? (
                          <T>
                            Conversations (<Var>{summary.archivedThreads}</Var> archived)
                          </T>
                        ) : (
                          <T>Total conversations</T>
                        )}
                      </div>
                    </div>
                    <div className="rounded-xl border border-border bg-muted/40 p-3.5">
                      <div className="text-2xl font-bold tabular-nums">
                        <WrappedCountUp
                          value={
                            summary.totalMessages > 0 ? summary.totalMessages : summary.totalBots
                          }
                          locale={locale}
                        />
                      </div>
                      <div className="mt-0.5 text-xs text-muted-foreground">
                        {summary.totalMessages > 0 ? (
                          <T>
                            <Var>{numberFormatter.format(summary.totalUserMessages)}</Var> sent ·{" "}
                            <Var>{numberFormatter.format(summary.totalAssistantMessages)}</Var>{" "}
                            replies
                          </T>
                        ) : (
                          <T>Active bots</T>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              ) : activeSlide === "activity" ? (
                <div className="space-y-4">
                  <div className="flex items-center gap-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
                    <FlameIcon className="size-4 text-primary" aria-hidden />
                    <T>Momentum & streak</T>
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div className="rounded-xl border border-border bg-muted/40 p-3.5">
                      <div className="text-3xl font-bold tabular-nums">
                        <WrappedCountUp value={summary.activeDays} locale={locale} />
                      </div>
                      <div className="mt-1 text-xs text-muted-foreground">
                        <T>Active days</T>
                      </div>
                    </div>
                    <div className="rounded-xl border border-border bg-muted/40 p-3.5">
                      <div className="text-3xl font-bold tabular-nums">
                        {gt`${{ days: summary.longestStreak }}d`}
                      </div>
                      <div className="mt-1 text-xs text-muted-foreground">
                        <T>Longest streak</T>
                      </div>
                    </div>
                  </div>
                  {summary.fullYearDaily.length > 42 ? (
                    <div className="space-y-1.5 rounded-xl border border-border bg-muted/30 p-3">
                      <div className="flex items-center justify-between text-2xs font-medium text-muted-foreground">
                        <T>
                          Full-year activity (<Var>{summary.year}</Var>)
                        </T>
                        {summary.busiestDayLabel ? (
                          <span>
                            <T>
                              Peak: <Var>{summary.busiestDayLabel}</Var>
                            </T>
                          </span>
                        ) : null}
                      </div>
                      <div
                        className="grid grid-flow-col grid-rows-7 gap-0.5 overflow-x-auto pb-0.5"
                        role="img"
                        aria-label={gt`Full-year activity calendar heatmap`}
                      >
                        {summary.fullYearDaily.map((day) => {
                          const labelDate = dayDateFormatter.format(
                            new Date(`${day.date}T12:00:00Z`),
                          );
                          const cellTitle = gt`${{ date: labelDate }}: ${{ count: day.count }} events`;
                          return (
                            <div
                              key={day.date}
                              aria-label={cellTitle}
                              className={`size-2 rounded-xs ${heatmapCellTone(day.count, fullYearMax)}`}
                            />
                          );
                        })}
                      </div>
                    </div>
                  ) : summary.calendar42Days.length > 0 ? (
                    <div className="space-y-1.5 rounded-xl border border-border bg-muted/30 p-3">
                      <div className="flex items-center justify-between text-2xs font-medium text-muted-foreground">
                        <T>Last 42 days activity</T>
                        {summary.busiestDayLabel ? (
                          <span>
                            <T>
                              Peak: <Var>{summary.busiestDayLabel}</Var>
                            </T>
                          </span>
                        ) : null}
                      </div>
                      <div
                        className="grid grid-cols-14 gap-1"
                        role="img"
                        aria-label={gt`42-day activity calendar heatmap`}
                      >
                        {summary.calendar42Days.map((day) => {
                          const count = day.messages > 0 ? day.messages : day.threads;
                          const labelDate = dayDateFormatter.format(
                            new Date(`${day.date}T12:00:00Z`),
                          );
                          const cellTitle =
                            day.messages > 0
                              ? gt`${{ date: labelDate }}: ${{ count: day.messages }} messages`
                              : gt`${{ date: labelDate }}: ${{ count: day.threads }} conversations`;
                          return (
                            <div
                              key={day.date}
                              aria-label={cellTitle}
                              className={`aspect-square rounded-sm ${heatmapCellTone(count, heatmapMax)}`}
                            />
                          );
                        })}
                      </div>
                    </div>
                  ) : null}
                  {summary.busiestDayLabel ? (
                    <p className="text-sm text-muted-foreground">
                      {summary.totalMessages > 0 ? (
                        <T>
                          Your busiest day was <Var>{summary.busiestDayLabel}</Var> with{" "}
                          <Var>{numberFormatter.format(summary.busiestDayCount)}</Var> messages.
                        </T>
                      ) : (
                        <T>
                          Your busiest day was <Var>{summary.busiestDayLabel}</Var> with{" "}
                          <Var>{summary.busiestDayCount}</Var> active conversations.
                        </T>
                      )}
                    </p>
                  ) : null}
                </div>
              ) : activeSlide === "roster" ? (
                <div className="space-y-4">
                  <div className="flex items-center gap-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
                    <BotIcon className="size-4 text-primary" aria-hidden />
                    <T>Top bots</T>
                  </div>
                  {summary.topAgents.length === 0 ? (
                    <p className="text-sm text-muted-foreground">
                      <T>Start chatting with a bot to build your roster highlights.</T>
                    </p>
                  ) : (
                    <ul className="space-y-2">
                      {summary.topAgents.slice(0, 5).map((agent, index) => (
                        <li
                          key={`${agent.environmentId}:${agent.id}`}
                          className="flex items-center gap-3 rounded-xl border border-border bg-muted/40 px-3 py-2"
                        >
                          <span className="w-5 text-xs font-semibold text-muted-foreground tabular-nums">
                            #{index + 1}
                          </span>
                          <MemberAvatar
                            id={agent.id}
                            name={agent.name}
                            environmentId={agent.environmentId}
                            avatarUrl={agent.avatarUrl}
                            avatarHue={agent.avatarHue}
                            avatarSeed={agent.avatarSeed}
                            className="size-8 rounded-lg text-xs"
                          />
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-sm font-semibold">{agent.name}</div>
                            {agent.title ? (
                              <div className="truncate text-xs text-muted-foreground">
                                {agent.title}
                              </div>
                            ) : null}
                            {agent.weekly && agent.weekly.length > 0 ? (
                              <WrappedWeeklySparkline values={agent.weekly} />
                            ) : null}
                          </div>
                          <div className="text-end text-xs font-medium text-muted-foreground tabular-nums">
                            {agent.messages > 0 ? (
                              <div>
                                {gt`${plural(
                                  { count: agent.messages },
                                  {
                                    one: part`${{ count: agent.messages }} msg`,
                                    other: part`${{ count: agent.messages }} msgs`,
                                  },
                                )}`}
                              </div>
                            ) : null}
                            <div className={agent.messages > 0 ? "text-2xs" : undefined}>
                              {gt`${plural(
                                { count: agent.threads },
                                {
                                  one: part`${{ count: agent.threads }} chat`,
                                  other: part`${{ count: agent.threads }} chats`,
                                },
                              )}`}
                            </div>
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              ) : activeSlide === "models" ? (
                <div className="space-y-4">
                  <div className="flex items-center gap-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
                    <CpuIcon className="size-4 text-primary" aria-hidden />
                    <T>Top models & usage</T>
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div className="rounded-xl border border-border bg-muted/40 p-3.5">
                      <div className="text-2xl font-bold tabular-nums">{formattedTokens}</div>
                      <div className="mt-0.5 text-xs text-muted-foreground">
                        {summary.estimatedTotalTokens > 0 ? (
                          <T>
                            Est. tokens (<Var>{formattedInputTokens}</Var> in ·{" "}
                            <Var>{formattedOutputTokens}</Var> out)
                          </T>
                        ) : (
                          <T>Estimated tokens</T>
                        )}
                      </div>
                    </div>
                    <div className="rounded-xl border border-border bg-muted/40 p-3.5">
                      <div className="text-2xl font-bold tabular-nums">{formattedCost}</div>
                      <div className="mt-0.5 text-xs text-muted-foreground">
                        <T>Estimated API equivalent</T>
                      </div>
                    </div>
                  </div>
                  {summary.topModels.length === 0 ? (
                    <p className="text-sm text-muted-foreground">
                      <T>Model breakdown appears once your server records completed turns.</T>
                    </p>
                  ) : (
                    <ul className="space-y-1.5">
                      {summary.topModels.slice(0, 4).map((entry, index) => (
                        <li
                          key={`${entry.provider}:${entry.model}`}
                          className="flex items-center gap-3 rounded-xl border border-border bg-muted/40 px-3 py-2"
                        >
                          <span className="w-5 text-xs font-semibold text-muted-foreground tabular-nums">
                            #{index + 1}
                          </span>
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-sm font-semibold">{entry.model}</div>
                            <div className="truncate text-xs text-muted-foreground">
                              {entry.provider} ·{" "}
                              {gt`${plural(
                                { count: entry.turns },
                                {
                                  one: part`${{ count: entry.turns }} turn`,
                                  other: part`${{ count: entry.turns }} turns`,
                                },
                              )}`}
                            </div>
                            {entry.weekly && entry.weekly.length > 0 ? (
                              <WrappedWeeklySparkline values={entry.weekly} />
                            ) : null}
                          </div>
                          <div className="text-end text-xs font-medium text-muted-foreground tabular-nums">
                            <div>{formatCompactTokens(entry.estimatedTokens, locale)}</div>
                            <div className="text-2xs">
                              {formatEstimatedCostUsd(entry.estimatedCostUsd, locale)}
                            </div>
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              ) : activeSlide === "automation" ? (
                <div className="space-y-4">
                  <div className="flex items-center gap-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
                    <RepeatIcon className="size-4 text-primary" aria-hidden />
                    <T>Routines & automation</T>
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div className="rounded-xl border border-border bg-muted/40 p-4">
                      <div className="text-3xl font-bold tabular-nums">
                        <WrappedCountUp value={summary.routineCount} locale={locale} />
                      </div>
                      <div className="mt-1 text-xs text-muted-foreground">
                        <T>Scheduled routines</T>
                      </div>
                    </div>
                    <div className="rounded-xl border border-border bg-muted/40 p-4">
                      <div className="text-3xl font-bold tabular-nums">
                        <WrappedCountUp value={summary.routineRuns} locale={locale} />
                      </div>
                      <div className="mt-1 text-xs text-muted-foreground">
                        {summary.scheduledRoutineRuns > 0 ? (
                          <T>
                            Total runs (<Var>{summary.scheduledRoutineRuns}</Var> scheduled)
                          </T>
                        ) : (
                          <T>Total routine runs</T>
                        )}
                      </div>
                    </div>
                  </div>
                  {summary.topRoutines.length > 0 ? (
                    <ul className="space-y-1.5">
                      {summary.topRoutines.slice(0, 4).map((routine) => (
                        <li
                          key={routine.id}
                          className="flex items-center justify-between gap-3 rounded-xl border border-border bg-muted/40 px-3 py-2"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-xs font-semibold">{routine.name}</div>
                            {routine.weekly.length > 0 ? (
                              <WrappedWeeklySparkline values={routine.weekly} />
                            ) : null}
                          </div>
                          <span className="shrink-0 text-xs font-medium text-muted-foreground tabular-nums">
                            {gt`${plural(
                              { count: routine.scheduledRuns },
                              {
                                one: part`${{ count: routine.scheduledRuns }} run`,
                                other: part`${{ count: routine.scheduledRuns }} runs`,
                              },
                            )}`}
                          </span>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="text-sm text-muted-foreground">
                      {summary.routineRuns > 0 ? (
                        <T>Your scheduled routines handled recurring work automatically.</T>
                      ) : (
                        <T>Schedule a bot routine to automate recurring briefs and checks.</T>
                      )}
                    </p>
                  )}
                </div>
              ) : activeSlide === "rhythm" ? (
                <div className="space-y-4">
                  <div className="flex items-center gap-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
                    <Clock3Icon className="size-4 text-primary" aria-hidden />
                    <T>Daily rhythm</T>
                  </div>
                  <div className="rounded-xl border border-border bg-muted/40 p-4">
                    <div className="flex items-baseline justify-between gap-2">
                      <div>
                        <div className="text-xs text-muted-foreground">
                          <T>Peak hour</T>
                        </div>
                        <div className="mt-0.5 text-3xl font-bold tabular-nums">{peakHourText}</div>
                      </div>
                      <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                        <CalendarDaysIcon className="size-3.5 shrink-0" aria-hidden />
                        <T>
                          <Var>{Math.round(summary.weekendShare * 100)}</Var>% weekend
                        </T>
                      </div>
                    </div>
                    <div className="mt-4 space-y-1.5">
                      <div
                        className="flex h-20 items-end gap-1"
                        role="img"
                        aria-label={gt`24-hour activity distribution`}
                      >
                        {HOUR_SLOTS.map(({ hour, key }) => {
                          const count = summary.hourlyActivity[hour] ?? 0;
                          const pct =
                            hourlyMax > 0
                              ? Math.max(count > 0 ? 12 : 4, Math.round((count / hourlyMax) * 100))
                              : 4;
                          const isPeak = hourlyMax > 0 && hour === summary.peakHour;
                          const hourLabel = new Intl.DateTimeFormat(locale, {
                            hour: "numeric",
                            timeZone: "UTC",
                          }).format(new Date(Date.UTC(2026, 0, 1, hour)));
                          const barLabel = gt`${{ hour: hourLabel }}: ${{ count }} events`;
                          return (
                            <div
                              key={key}
                              aria-label={barLabel}
                              style={{ height: `${pct}%` }}
                              className={
                                isPeak
                                  ? "flex-1 rounded-t-sm bg-primary"
                                  : count > 0
                                    ? "flex-1 rounded-t-sm bg-primary/45"
                                    : "flex-1 rounded-t-sm bg-muted-foreground/20"
                              }
                            />
                          );
                        })}
                      </div>
                      <div className="flex justify-between text-2xs text-muted-foreground tabular-nums">
                        <span>00:00</span>
                        <span>06:00</span>
                        <span>12:00</span>
                        <span>18:00</span>
                        <span>23:00</span>
                      </div>
                    </div>
                    {summary.daypartTotals && daypartSum > 0 ? (
                      <div className="mt-3 grid grid-cols-4 gap-2 border-t border-border/60 pt-3 text-center text-2xs">
                        {(
                          [
                            ["morning", gt`Morning`, summary.daypartTotals.morning],
                            ["afternoon", gt`Afternoon`, summary.daypartTotals.afternoon],
                            ["evening", gt`Evening`, summary.daypartTotals.evening],
                            ["night", gt`Night`, summary.daypartTotals.night],
                          ] as const
                        ).map(([key, label, value]) => (
                          <div key={key} className="rounded-md bg-muted/50 px-1.5 py-1">
                            <div className="font-semibold text-foreground tabular-nums">
                              {Math.round((value / daypartSum) * 100)}%
                            </div>
                            <div className="text-muted-foreground">{label}</div>
                          </div>
                        ))}
                      </div>
                    ) : null}
                  </div>
                </div>
              ) : (
                <div className="space-y-4">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
                      <Share2Icon className="size-4 text-primary" aria-hidden />
                      <T>Your builder profile</T>
                    </div>
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      onClick={() => {
                        setConfettiBurstKey((current) => current + 1);
                        audioRef.current?.playRevealFanfare();
                      }}
                    >
                      <PartyPopperIcon aria-hidden />
                      <T>Celebrate</T>
                    </Button>
                  </div>
                  <div
                    ref={setRevealAnchorEl}
                    className="perspective-[900px]"
                    onPointerMove={(event) => {
                      if (!motionAllowed) return;
                      const box = event.currentTarget.getBoundingClientRect();
                      const px = (event.clientX - box.left) / Math.max(1, box.width);
                      const py = (event.clientY - box.top) / Math.max(1, box.height);
                      setCardTilt({
                        x: (0.5 - py) * 10,
                        y: (px - 0.5) * 14,
                        gx: px * 100,
                        gy: py * 100,
                      });
                    }}
                    onPointerLeave={() => setCardTilt({ x: 0, y: 0, gx: 50, gy: 50 })}
                  >
                    <div
                      className="relative overflow-hidden rounded-2xl border border-primary/25 bg-gradient-to-br from-primary/15 via-muted/40 to-card p-4 shadow-sm transition-transform duration-150"
                      style={
                        motionAllowed
                          ? {
                              transform: `rotateX(${cardTilt.x}deg) rotateY(${cardTilt.y}deg)`,
                            }
                          : undefined
                      }
                    >
                      {motionAllowed ? (
                        <span
                          aria-hidden="true"
                          className="pointer-events-none absolute inset-0 opacity-60"
                          style={{
                            background: `radial-gradient(circle at ${cardTilt.gx}% ${cardTilt.gy}%, rgba(255,255,255,0.16), transparent 60%)`,
                          }}
                        />
                      ) : null}
                      <div className="relative space-y-2.5">
                        <div className="text-2xs font-semibold uppercase tracking-wider text-primary">
                          <T>
                            OpenBot Wrapped <Var>{summary.year}</Var>
                          </T>
                        </div>
                        <h2 className="text-3xl font-bold tracking-tight">{profileTitle}</h2>
                        <p className="text-sm text-muted-foreground">{profileLine}</p>
                        <div className="flex flex-wrap gap-1.5 pt-1">
                          {summary.totalMessages > 0 ? (
                            <Badge variant="secondary" size="sm">
                              <T>
                                <Var>{numberFormatter.format(summary.totalMessages)}</Var> messages
                              </T>
                            </Badge>
                          ) : null}
                          {summary.estimatedTotalTokens > 0 ? (
                            <Badge variant="secondary" size="sm">
                              <T>
                                <Var>{formattedTokens}</Var> tokens · <Var>{formattedCost}</Var>
                              </T>
                            </Badge>
                          ) : null}
                          {shareSummary.topAgents[0] ? (
                            <Badge variant="outline" size="sm">
                              {shareSummary.topAgents[0].name}
                            </Badge>
                          ) : null}
                          {summary.topModels[0] ? (
                            <Badge variant="outline" size="sm">
                              {summary.topModels[0].model}
                            </Badge>
                          ) : null}
                        </div>
                      </div>
                    </div>
                  </div>
                  {NAMED_PROFILES.has(summary.profile) && summary.topAgents.length > 0 ? (
                    <label className="flex items-center justify-between gap-2 rounded-lg border border-border/70 bg-muted/25 px-3 py-2 text-xs">
                      <span className="text-muted-foreground">
                        <T>Include bot names on share card</T>
                      </span>
                      <Switch checked={includeNames} onCheckedChange={setIncludeNames} />
                    </label>
                  ) : null}
                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <Button
                      type="button"
                      size="sm"
                      variant="default"
                      onClick={() =>
                        downloadShareCardPng(
                          shareSummary,
                          profileTitle,
                          peakHourText,
                          locale,
                          shareCardLabels,
                          ownerWindow,
                        )
                      }
                    >
                      <DownloadIcon aria-hidden />
                      <T>Download card (PNG)</T>
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => void copySummary()}
                    >
                      <CopyIcon aria-hidden />
                      <T>Copy summary</T>
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        if (ownerWindow.desktopBridge?.openExternal) {
                          void ownerWindow.desktopBridge.openExternal(sharePostUrl);
                        } else {
                          ownerWindow.open(sharePostUrl, "_blank", "noopener,noreferrer");
                        }
                      }}
                    >
                      <ExternalLinkIcon aria-hidden />
                      <T>Share post</T>
                    </Button>
                    <Button type="button" size="sm" variant="ghost" onClick={replay}>
                      <RotateCcwIcon aria-hidden />
                      <T>Replay</T>
                    </Button>
                  </div>
                </div>
              )}
            </div>

            <div className="relative z-1 flex items-center justify-between border-t border-border pt-3">
              <Button
                type="button"
                size="xs"
                variant="ghost"
                disabled={slideIndex === 0}
                onClick={goPrev}
              >
                <ChevronLeftIcon aria-hidden />
                <T>Previous</T>
              </Button>
              <span className="text-xs text-muted-foreground tabular-nums">
                {slideIndex + 1} / {totalSlides}
              </span>
              <Button
                type="button"
                size="xs"
                variant="ghost"
                disabled={slideIndex >= totalSlides - 1}
                onClick={goNext}
              >
                <T>Next</T>
                <ChevronRightIcon aria-hidden />
              </Button>
            </div>
          </div>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
