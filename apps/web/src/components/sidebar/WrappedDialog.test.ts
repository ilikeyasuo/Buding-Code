import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OpenBotBot } from "@t3tools/contracts/openbot";
import type { OpenBotWrappedSummary } from "@t3tools/contracts/openbotWrapped";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { describe, expect, it } from "vite-plus/test";

import type { OpenBotEnvironment } from "../../state/botProjects";
import { makeThreadFixture } from "../../test-fixtures";
import {
  buildClientFallbackSummary,
  formatCompactTokens,
  formatEstimatedCostUsd,
  mergeWrappedSummaries,
} from "./WrappedDialog";

const envA = EnvironmentId.make("env-a");
const envB = EnvironmentId.make("env-b");

function makeServerSummary(overrides: Partial<OpenBotWrappedSummary> = {}): OpenBotWrappedSummary {
  const hourly = Array.from({ length: 24 }, (_, hour) => (hour === 14 ? 8 : 0));
  return {
    generatedAt: "2026-12-20T12:00:00.000Z",
    year: 2026,
    timeZone: "UTC",
    rangeStart: "2026-11-10",
    rangeEnd: "2026-12-20",
    totalThreads: 12,
    archivedThreads: 4,
    activeThreads: 8,
    totalChannels: 3,
    totalBots: 2,
    totalMessages: 80,
    totalUserMessages: 35,
    totalAssistantMessages: 45,
    activeDays: 10,
    longestStreak: 5,
    busiestDay: "2026-12-18",
    busiestDayCount: 20,
    peakHour: 14,
    hourlyActivity: hourly,
    weekendShare: 0.25,
    calendar42Days: [
      {
        date: "2026-12-18",
        messages: 20,
        userMessages: 9,
        assistantMessages: 11,
        threads: 3,
      },
      {
        date: "2026-12-19",
        messages: 6,
        userMessages: 3,
        assistantMessages: 3,
        threads: 1,
      },
    ],
    topBots: [
      {
        id: "bot-alpha",
        name: "Alpha",
        title: "Researcher",
        avatarUrl: null,
        avatarHue: null,
        threads: 9,
        archivedThreads: 3,
        messages: 60,
        userMessages: 26,
        assistantMessages: 34,
        estimatedTokens: 18_000,
      },
    ],
    topModels: [
      {
        model: "claude-sonnet-4-5",
        provider: "anthropic",
        threads: 10,
        turns: 40,
        estimatedTokens: 20_000,
        estimatedCostUsd: 0.18,
      },
    ],
    leadBotShare: 0.75,
    routineCount: 2,
    routineRuns: 6,
    scheduledRoutineRuns: 5,
    estimatedInputTokens: 8_000,
    estimatedOutputTokens: 12_000,
    estimatedTotalTokens: 20_000,
    estimatedCostUsd: 0.18,
    profile: "dynamicDuo",
    ...overrides,
  };
}

describe("WrappedDialog aggregation & fallback helpers", () => {
  it("merges server-backed openbotWrappedSummary metrics across multiple environments", () => {
    const summaryA = makeServerSummary();
    const summaryB = makeServerSummary({
      totalThreads: 8,
      archivedThreads: 2,
      activeThreads: 6,
      totalChannels: 1,
      totalBots: 3,
      totalMessages: 50,
      totalUserMessages: 20,
      totalAssistantMessages: 30,
      activeDays: 7,
      longestStreak: 4,
      busiestDay: "2026-12-18",
      busiestDayCount: 15,
      peakHour: 22,
      hourlyActivity: Array.from({ length: 24 }, (_, hour) => (hour === 22 ? 12 : 0)),
      weekendShare: 0.5,
      calendar42Days: [
        {
          date: "2026-12-18",
          messages: 15,
          userMessages: 6,
          assistantMessages: 9,
          threads: 2,
        },
        {
          date: "2026-12-20",
          messages: 10,
          userMessages: 4,
          assistantMessages: 6,
          threads: 2,
        },
      ],
      topBots: [
        {
          id: "bot-beta",
          name: "Beta",
          title: "Ops",
          avatarUrl: null,
          avatarHue: null,
          threads: 7,
          archivedThreads: 1,
          messages: 50,
          userMessages: 20,
          assistantMessages: 30,
          estimatedTokens: 15_000,
        },
      ],
      topModels: [
        {
          model: "claude-sonnet-4-5",
          provider: "anthropic",
          threads: 5,
          turns: 25,
          estimatedTokens: 12_000,
          estimatedCostUsd: 0.12,
        },
        {
          model: "gpt-5",
          provider: "openai",
          threads: 3,
          turns: 5,
          estimatedTokens: 3_000,
          estimatedCostUsd: 0.04,
        },
      ],
      routineCount: 3,
      routineRuns: 8,
      scheduledRoutineRuns: 6,
      estimatedInputTokens: 6_000,
      estimatedOutputTokens: 9_000,
      estimatedTotalTokens: 15_000,
      estimatedCostUsd: 0.16,
    });

    const merged = mergeWrappedSummaries({
      entries: [
        { environmentId: envA, summary: summaryA, fromServer: true },
        { environmentId: envB, summary: summaryB, fromServer: true },
      ],
      serverLabel: "2 workspaces",
      locale: "en-US",
    });

    expect(merged.source).toBe("server");
    expect(merged.totalThreads).toBe(20);
    expect(merged.archivedThreads).toBe(6);
    expect(merged.activeThreads).toBe(14);
    expect(merged.totalMessages).toBe(130);
    expect(merged.totalUserMessages).toBe(55);
    expect(merged.totalAssistantMessages).toBe(75);
    expect(merged.busiestDay).toBe("2026-12-18");
    expect(merged.busiestDayCount).toBe(35);
    expect(merged.peakHour).toBe(22);
    expect(merged.hourlyActivity[14]).toBe(8);
    expect(merged.hourlyActivity[22]).toBe(12);
    expect(merged.calendar42Days.map((day) => [day.date, day.messages])).toEqual([
      ["2026-12-18", 35],
      ["2026-12-19", 6],
      ["2026-12-20", 10],
    ]);
    expect(
      merged.topAgents.map((agent) => [agent.environmentId, agent.name, agent.messages]),
    ).toEqual([
      [envA, "Alpha", 60],
      [envB, "Beta", 50],
    ]);
    expect(merged.topModels[0]).toMatchObject({
      model: "claude-sonnet-4-5",
      provider: "anthropic",
      threads: 15,
      turns: 65,
      estimatedTokens: 32_000,
      estimatedCostUsd: 0.3,
    });
    expect(merged.routineCount).toBe(5);
    expect(merged.routineRuns).toBe(14);
    expect(merged.scheduledRoutineRuns).toBe(11);
    expect(merged.estimatedTotalTokens).toBe(35_000);
    expect(merged.estimatedCostUsd).toBe(0.34);
    expect(merged.profile).toBe("automator");
  });

  it("falls back cleanly to client thread shells when an older server lacks openbotWrappedSummary", () => {
    const projectId = ProjectId.make("proj-dana");
    const bot: OpenBotBot = {
      id: "dana",
      name: "Dana",
      title: "Designer",
      projectId,
      workspacePath: "/bots/dana",
      modelSelection: null,
      runtimeMode: "full-access",
      backupModels: null,
      avatarUrl: null,
      avatarHue: null,
    };
    const env: OpenBotEnvironment = {
      environmentId: envA,
      label: "Laptop",
      unreadMarkers: [],
      layout: { revision: 0, sections: [], order: [], agentAssignments: {}, agentOrder: [] },
      canEditLayout: true,
      bots: AsyncResult.success({ bots: [bot], removed: [] }),
      channels: AsyncResult.success({ channels: [] }),
    };
    const threads = [
      makeThreadFixture({
        environmentId: envA,
        id: ThreadId.make("t-1"),
        projectId,
        title: "First",
        updatedAt: "2026-12-18T10:00:00.000Z",
      }),
      makeThreadFixture({
        environmentId: envA,
        id: ThreadId.make("t-2"),
        projectId,
        title: "Second",
        updatedAt: "2026-12-19T10:00:00.000Z",
        archivedAt: "2026-12-19T12:00:00.000Z",
      }),
    ];

    const fallback = buildClientFallbackSummary({
      environment: env,
      threads,
      routineCount: 1,
      routineRuns: 3,
      timeZone: "UTC",
      nowMs: Date.parse("2026-12-20T12:00:00.000Z"),
    });
    const merged = mergeWrappedSummaries({
      entries: [{ environmentId: envA, summary: fallback, fromServer: false }],
      serverLabel: "Laptop",
      locale: "en-US",
    });

    expect(merged.source).toBe("client");
    expect(merged.totalThreads).toBe(2);
    expect(merged.archivedThreads).toBe(1);
    expect(merged.activeDays).toBe(2);
    expect(merged.longestStreak).toBe(2);
    expect(merged.calendar42Days).toHaveLength(42);
    expect(merged.topAgents[0]?.name).toBe("Dana");
    expect(merged.routineCount).toBe(1);
    expect(merged.routineRuns).toBe(3);
  });

  it("formats compact token counts and USD costs predictably", () => {
    expect(formatCompactTokens(0, "en-US")).toBe("0");
    expect(formatCompactTokens(12_500, "en-US")).toBe("12.5K");
    expect(formatEstimatedCostUsd(0, "en-US")).toBe("$0.00");
    expect(formatEstimatedCostUsd(0.004, "en-US")).toBe("< $0.01");
    expect(formatEstimatedCostUsd(1.234, "en-US")).toBe("$1.23");
  });
});
