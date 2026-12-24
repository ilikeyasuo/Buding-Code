import {
  OPENBOT_WRAPPED_DAYPARTS,
  type OpenBotWrappedDaypart,
  type OpenBotWrappedProfileKind,
  type OpenBotWrappedSummary,
} from "@t3tools/contracts/openbotWrapped";
import { msg, type Msg } from "gt-react-native";

export interface WrappedDaypartStat {
  readonly kind: OpenBotWrappedDaypart;
  readonly total: number;
  readonly share: number;
  readonly weekly: ReadonlyArray<number>;
}

export interface WrappedHeatmapCell {
  readonly index: number;
  readonly count: number;
  readonly level: 0 | 1 | 2 | 3 | 4;
}

export function resolveWrappedTimeZone(): string {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return tz && tz.trim().length > 0 ? tz : "UTC";
  } catch {
    return "UTC";
  }
}

export function formatWrappedTokens(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return "0";
  if (tokens >= 1_000_000_000) return `${(tokens / 1_000_000_000).toFixed(1)}B`;
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(1)}K`;
  return String(Math.round(tokens));
}

export function formatWrappedCostUsd(costUsd: number): string {
  if (!Number.isFinite(costUsd) || costUsd <= 0) return "$0.00";
  if (costUsd < 0.01) return "< $0.01";
  return `$${costUsd.toFixed(2)}`;
}

export function formatWrappedHour(hour: number): string {
  const normalized = ((Math.floor(hour) % 24) + 24) % 24;
  const suffix = normalized >= 12 ? "PM" : "AM";
  const h12 = normalized % 12 === 0 ? 12 : normalized % 12;
  return `${h12} ${suffix}`;
}

export function summarizeWrappedDayparts(
  summary: OpenBotWrappedSummary,
): ReadonlyArray<WrappedDaypartStat> {
  if (summary.dayparts) {
    const totals = OPENBOT_WRAPPED_DAYPARTS.map((kind) => ({
      kind,
      weekly: summary.dayparts![kind],
      total: summary.dayparts![kind].reduce((sum, v) => sum + v, 0),
    }));
    const grandTotal = totals.reduce((sum, item) => sum + item.total, 0);
    return totals.map((item) => ({
      kind: item.kind,
      total: item.total,
      share: grandTotal > 0 ? item.total / grandTotal : 0,
      weekly: item.weekly,
    }));
  }

  // Fallback for older servers that only populate hourlyActivity (24 buckets).
  const hours = summary.hourly ?? summary.hourlyActivity;
  const bucketTotals: Record<OpenBotWrappedDaypart, number> = {
    morning: 0,
    afternoon: 0,
    evening: 0,
    night: 0,
  };
  for (let hour = 0; hour < 24; hour += 1) {
    const value = hours[hour] ?? 0;
    if (hour >= 6 && hour < 12) bucketTotals.morning += value;
    else if (hour >= 12 && hour < 18) bucketTotals.afternoon += value;
    else if (hour >= 18 && hour < 22) bucketTotals.evening += value;
    else bucketTotals.night += value;
  }
  const grandTotal = Object.values(bucketTotals).reduce((sum, v) => sum + v, 0);
  return OPENBOT_WRAPPED_DAYPARTS.map((kind) => ({
    kind,
    total: bucketTotals[kind],
    share: grandTotal > 0 ? bucketTotals[kind] / grandTotal : 0,
    weekly: [],
  }));
}

export function buildWrappedActivityCells(
  summary: OpenBotWrappedSummary,
): ReadonlyArray<WrappedHeatmapCell> {
  const counts: ReadonlyArray<number> =
    summary.daily && summary.daily.length > 0
      ? summary.daily
      : summary.calendar42Days.map((day) => (day.messages > 0 ? day.messages : day.threads));

  const maxCount = counts.reduce((max, value) => (value > max ? value : max), 0);
  return counts.map((count, index) => {
    let level: 0 | 1 | 2 | 3 | 4 = 0;
    if (count > 0 && maxCount > 0) {
      const ratio = count / maxCount;
      if (ratio >= 0.75) level = 4;
      else if (ratio >= 0.5) level = 3;
      else if (ratio >= 0.25) level = 2;
      else level = 1;
    }
    return { index, count, level };
  });
}

export function wrappedProfileTitleMsg(profile: OpenBotWrappedProfileKind): string | Msg {
  switch (profile) {
    case "automator":
      return msg("The Automator");
    case "dynamicDuo":
      return msg("Dynamic Duo");
    case "teamCaptain":
      return msg("Team Captain");
    case "nightOwl":
      return msg("Night Owl");
    case "earlyBird":
      return msg("Early Bird");
    case "weekendBuilder":
      return msg("Weekend Builder");
    case "regular":
      return msg("Steady Builder");
  }
}

export function buildWrappedShareText(
  summary: OpenBotWrappedSummary,
  profileLabel: string,
): string {
  const topBot = summary.agents?.[0]?.name ?? summary.topBots[0]?.name ?? "N/A";
  const topModel = summary.models?.[0]?.id ?? summary.topModels[0]?.model ?? "N/A";
  const totalTokens = summary.tokens ?? summary.estimatedTotalTokens;
  const lines = [
    `OpenBot Wrapped ${summary.year} · ${profileLabel}`,
    `Messages: ${summary.totalMessages.toLocaleString()} · Threads: ${summary.totalThreads.toLocaleString()} · Bots: ${summary.totalBots}`,
    `Active days: ${summary.activeDays} · Longest streak: ${summary.longestStreak}d · Peak hour: ${formatWrappedHour(summary.peakHour)}`,
    `Routines run: ${summary.scheduledRoutineRuns || summary.routineRuns} · Tokens: ${formatWrappedTokens(totalTokens)}`,
    `Top bot: ${topBot} · Top model: ${topModel}`,
  ];
  return lines.join("\n");
}
