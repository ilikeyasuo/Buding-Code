import type { OpenBotWrappedSummary } from "@t3tools/contracts/openbotWrapped";
import { describe, expect, it } from "vite-plus/test";

import {
  buildWrappedActivityCells,
  buildWrappedShareText,
  formatWrappedCostUsd,
  formatWrappedHour,
  formatWrappedTokens,
  summarizeWrappedDayparts,
} from "./openbotWrappedLogic.ts";

function makeSummary(overrides: Partial<OpenBotWrappedSummary> = {}): OpenBotWrappedSummary {
  return {
    generatedAt: "2026-12-23T00:00:00.000Z",
    year: 2026,
    timeZone: "America/Los_Angeles",
    rangeStart: "2026-01-01",
    rangeEnd: "2026-12-23",
    totalThreads: 42,
    archivedThreads: 10,
    activeThreads: 32,
    totalChannels: 5,
    totalBots: 4,
    totalMessages: 320,
    totalUserMessages: 140,
    totalAssistantMessages: 180,
    activeDays: 120,
    longestStreak: 19,
    busiestDay: "2026-09-14",
    busiestDayCount: 28,
    peakHour: 22,
    hourlyActivity: Array.from({ length: 24 }, (_, hour) => (hour === 22 ? 40 : 2)),
    weekendShare: 0.25,
    calendar42Days: [
      { date: "2026-12-22", messages: 4, userMessages: 2, assistantMessages: 2, threads: 1 },
      { date: "2026-12-23", messages: 12, userMessages: 5, assistantMessages: 7, threads: 2 },
    ],
    topBots: [],
    topModels: [],
    leadBotShare: 0.4,
    routineCount: 3,
    routineRuns: 24,
    scheduledRoutineRuns: 20,
    estimatedInputTokens: 500_000,
    estimatedOutputTokens: 150_000,
    estimatedTotalTokens: 650_000,
    estimatedCostUsd: 4.25,
    profile: "automator",
    start: "2026-01-01",
    end: "2026-12-23",
    daily: [0, 2, 5, 10, 20],
    dayparts: {
      morning: [1, 2],
      afternoon: [3, 4],
      evening: [5, 5],
      night: [10, 10],
    },
    agents: [{ id: "bot-1", name: "Ada", turns: 90, weekly: [4, 6, 8] }],
    models: [
      {
        id: "claude-sonnet-4-6",
        turns: 85,
        tokens: 650_000,
        outputTokens: 150_000,
        weekly: [5, 7],
      },
    ],
    tokens: 650_000,
    outputTokens: 150_000,
    ...overrides,
  };
}

describe("openbotWrappedLogic (mobile-nitro)", () => {
  it("uses full-year daily and dayparts fields when supplied by server", () => {
    const summary = makeSummary();
    const dayparts = summarizeWrappedDayparts(summary);
    expect(dayparts.map((d) => [d.kind, d.total])).toEqual([
      ["morning", 3],
      ["afternoon", 7],
      ["evening", 10],
      ["night", 20],
    ]);
    expect(dayparts[3]?.share).toBeCloseTo(0.5);

    const cells = buildWrappedActivityCells(summary);
    expect(cells.map((c) => c.level)).toEqual([0, 1, 2, 3, 4]);
  });

  it("falls back cleanly to hourlyActivity and calendar42Days when full-year fields are absent", () => {
    const base = makeSummary();
    const { daily: _daily, dayparts: _dayparts, ...legacy } = base;
    const dayparts = summarizeWrappedDayparts(legacy);
    expect(dayparts.find((d) => d.kind === "night")?.total).toBeGreaterThan(
      dayparts.find((d) => d.kind === "morning")?.total ?? 0,
    );
    const cells = buildWrappedActivityCells(legacy);
    expect(cells).toHaveLength(2);
    expect(cells[1]?.level).toBe(4);
  });

  it("formats compact tokens, cost, hours, and share summary text", () => {
    expect(formatWrappedTokens(1_500_000)).toBe("1.5M");
    expect(formatWrappedCostUsd(0.004)).toBe("< $0.01");
    expect(formatWrappedHour(0)).toBe("12 AM");
    expect(formatWrappedHour(22)).toBe("10 PM");
    const share = buildWrappedShareText(makeSummary(), "The Automator");
    expect(share).toContain("OpenBot Wrapped 2026 · The Automator");
    expect(share).toContain("Top bot: Ada");
    expect(share).toContain("Top model: claude-sonnet-4-6");
  });
});
