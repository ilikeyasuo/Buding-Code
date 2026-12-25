// oxlint-disable effecttsgo/global-date -- resolveUsageWindow accepts Date values for deterministic timezone and DST boundary tests.
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { SandboxId } from "@t3tools/contracts/sandbox";
import {
  USAGE_CONTRACT_VERSION,
  UsageDay,
  type UsageSharedLinkEntry,
  type UsageSummary,
} from "@t3tools/contracts/usage";
import { describe, expect, it } from "vite-plus/test";

import { mergeSharedLinkUsage } from "./sharedLinkUsage.ts";
import {
  USAGE_WINDOW_PRESETS,
  decodeUsageWindowPreset,
  resolveUsageWindow,
  windowDaysToPreset,
} from "./usageWindowPresets.ts";

function localParts(iso: string, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    fractionalSecondDigits: 3,
    hourCycle: "h23",
  }).formatToParts(new Date(iso));
  const get = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? "";
  return {
    day: `${get("year")}-${get("month")}-${get("day")}`,
    time: `${get("hour")}:${get("minute")}:${get("second")}.${get("fractionalSecond")}`,
  };
}

describe("usageWindowPresets", () => {
  it("lists Today and Yesterday at the front of presets", () => {
    expect(USAGE_WINDOW_PRESETS).toEqual(["today", "yesterday", "24h", "7d", "30d", "90d"]);
  });

  // Review Focus #4: today/yesterday boundaries across Asia/Shanghai, UTC, and America/Los_Angeles
  // including DST spring-forward (2026-03-08) and fall-back (2026-11-01).
  it.each([
    {
      label: "Asia/Shanghai mid-day",
      timeZone: "Asia/Shanghai",
      now: new Date("2026-05-10T03:15:42.500Z"), // 2026-05-10 11:15:42.500 CST (+08)
      localToday: "2026-05-10",
      localYesterday: "2026-05-09",
      expectedTodayStartUtc: "2026-05-09T16:00:00.000Z",
      expectedYesterdayStartUtc: "2026-05-08T16:00:00.000Z",
      expectedYesterdayEndUtc: "2026-05-09T15:59:59.999Z",
    },
    {
      label: "Asia/Shanghai shortly after UTC midnight crossover",
      timeZone: "Asia/Shanghai",
      now: new Date("2026-05-09T17:00:00.000Z"), // 2026-05-10 01:00:00.000 CST (+08)
      localToday: "2026-05-10",
      localYesterday: "2026-05-09",
      expectedTodayStartUtc: "2026-05-09T16:00:00.000Z",
      expectedYesterdayStartUtc: "2026-05-08T16:00:00.000Z",
      expectedYesterdayEndUtc: "2026-05-09T15:59:59.999Z",
    },
    {
      label: "UTC regular day",
      timeZone: "UTC",
      now: new Date("2026-05-10T14:22:05.000Z"),
      localToday: "2026-05-10",
      localYesterday: "2026-05-09",
      expectedTodayStartUtc: "2026-05-10T00:00:00.000Z",
      expectedYesterdayStartUtc: "2026-05-09T00:00:00.000Z",
      expectedYesterdayEndUtc: "2026-05-09T23:59:59.999Z",
    },
    {
      label: "America/Los_Angeles DST spring-forward day (2026-03-08)",
      timeZone: "America/Los_Angeles",
      now: new Date("2026-03-08T18:30:00.000Z"), // 2026-03-08 11:30:00.000 PDT (-07)
      localToday: "2026-03-08",
      localYesterday: "2026-03-07",
      expectedTodayStartUtc: "2026-03-08T08:00:00.000Z", // 00:00 PST (-08)
      expectedYesterdayStartUtc: "2026-03-07T08:00:00.000Z",
      expectedYesterdayEndUtc: "2026-03-08T07:59:59.999Z",
    },
    {
      label: "America/Los_Angeles day after DST spring-forward (yesterday = 23h day)",
      timeZone: "America/Los_Angeles",
      now: new Date("2026-03-09T17:00:00.000Z"), // 2026-03-09 10:00:00.000 PDT (-07)
      localToday: "2026-03-09",
      localYesterday: "2026-03-08",
      expectedTodayStartUtc: "2026-03-09T07:00:00.000Z", // 00:00 PDT (-07)
      expectedYesterdayStartUtc: "2026-03-08T08:00:00.000Z", // 00:00 PST (-08)
      expectedYesterdayEndUtc: "2026-03-09T06:59:59.999Z", // 23:59:59.999 PDT (-07)
    },
    {
      label: "America/Los_Angeles DST fall-back day (2026-11-01)",
      timeZone: "America/Los_Angeles",
      now: new Date("2026-11-01T18:30:00.000Z"), // 2026-11-01 10:30:00.000 PST (-08)
      localToday: "2026-11-01",
      localYesterday: "2026-10-31",
      expectedTodayStartUtc: "2026-11-01T07:00:00.000Z", // 00:00 PDT (-07)
      expectedYesterdayStartUtc: "2026-10-31T07:00:00.000Z",
      expectedYesterdayEndUtc: "2026-11-01T06:59:59.999Z",
    },
    {
      label: "America/Los_Angeles day after DST fall-back (yesterday = 25h day)",
      timeZone: "America/Los_Angeles",
      now: new Date("2026-11-02T17:00:00.000Z"), // 2026-11-02 09:00:00.000 PST (-08)
      localToday: "2026-11-02",
      localYesterday: "2026-11-01",
      expectedTodayStartUtc: "2026-11-02T08:00:00.000Z", // 00:00 PST (-08)
      expectedYesterdayStartUtc: "2026-11-01T07:00:00.000Z", // 00:00 PDT (-07)
      expectedYesterdayEndUtc: "2026-11-02T07:59:59.999Z", // 23:59:59.999 PST (-08)
    },
  ])(
    "resolves today and yesterday accurately for $label",
    ({
      timeZone,
      now,
      localToday,
      localYesterday,
      expectedTodayStartUtc,
      expectedYesterdayStartUtc,
      expectedYesterdayEndUtc,
    }) => {
      const today = resolveUsageWindow("today", now, timeZone);
      expect(today).toEqual({
        sinceDay: UsageDay.make(localToday),
        untilDay: UsageDay.make(localToday),
        sinceTime: expectedTodayStartUtc,
        untilTime: now.toISOString(),
        resolution: "hour",
        timeZone,
      });
      expect(localParts(today.sinceTime!, timeZone)).toEqual({
        day: localToday,
        time: "00:00:00.000",
      });

      const yesterday = resolveUsageWindow("yesterday", now, timeZone);
      expect(yesterday).toEqual({
        sinceDay: UsageDay.make(localYesterday),
        untilDay: UsageDay.make(localYesterday),
        sinceTime: expectedYesterdayStartUtc,
        untilTime: expectedYesterdayEndUtc,
        resolution: "hour",
        timeZone,
      });
      expect(localParts(yesterday.sinceTime!, timeZone)).toEqual({
        day: localYesterday,
        time: "00:00:00.000",
      });
      expect(localParts(yesterday.untilTime!, timeZone)).toEqual({
        day: localYesterday,
        time: "23:59:59.999",
      });
    },
  );

  it("keeps start of day on the local date when DST springs forward at midnight (America/Havana)", () => {
    const now = new Date("2026-03-08T15:00:00.000Z"); // 2026-03-08 11:00:00 CDT (-04)
    const today = resolveUsageWindow("today", now, "America/Havana");
    expect(today).toEqual({
      sinceDay: UsageDay.make("2026-03-08"),
      untilDay: UsageDay.make("2026-03-08"),
      sinceTime: "2026-03-08T05:00:00.000Z", // 2026-03-08 01:00:00 CDT (first valid instant)
      untilTime: now.toISOString(),
      resolution: "hour",
      timeZone: "America/Havana",
    });
    expect(localParts(today.sinceTime!, "America/Havana")).toEqual({
      day: "2026-03-08",
      time: "01:00:00.000",
    });

    const yesterday = resolveUsageWindow("yesterday", now, "America/Havana");
    expect(yesterday).toEqual({
      sinceDay: UsageDay.make("2026-03-07"),
      untilDay: UsageDay.make("2026-03-07"),
      sinceTime: "2026-03-07T05:00:00.000Z",
      untilTime: "2026-03-08T04:59:59.999Z",
      resolution: "hour",
      timeZone: "America/Havana",
    });
    expect(localParts(yesterday.untilTime!, "America/Havana")).toEqual({
      day: "2026-03-07",
      time: "23:59:59.999",
    });
  });

  it("resolves 24h, 7d, 30d, and 90d in the given timezone", () => {
    const now = new Date("2026-05-10T03:15:42.500Z"); // 2026-05-10 in Asia/Shanghai
    const past24h = resolveUsageWindow("24h", now, "Asia/Shanghai");
    expect(past24h).toEqual({
      sinceDay: UsageDay.make("2026-05-09"),
      untilDay: UsageDay.make("2026-05-10"),
      sinceTime: "2026-05-09T03:15:00.000Z",
      untilTime: "2026-05-10T03:15:00.000Z",
      resolution: "hour",
      timeZone: "Asia/Shanghai",
    });

    expect(resolveUsageWindow("7d", now, "Asia/Shanghai")).toEqual({
      sinceDay: UsageDay.make("2026-05-04"),
      untilDay: UsageDay.make("2026-05-10"),
      resolution: "day",
      timeZone: "Asia/Shanghai",
    });
    expect(resolveUsageWindow("30d", now, "Asia/Shanghai")).toEqual({
      sinceDay: UsageDay.make("2026-04-11"),
      untilDay: UsageDay.make("2026-05-10"),
      resolution: "day",
      timeZone: "Asia/Shanghai",
    });
    expect(resolveUsageWindow("90d", now, "Asia/Shanghai")).toEqual({
      sinceDay: UsageDay.make("2026-02-10"),
      untilDay: UsageDay.make("2026-05-10"),
      resolution: "day",
      timeZone: "Asia/Shanghai",
    });
  });

  it("migrates legacy windowDays preferences cleanly to presets", () => {
    expect(windowDaysToPreset(1)).toBe("24h");
    expect(windowDaysToPreset(7)).toBe("7d");
    expect(windowDaysToPreset(30)).toBe("30d");
    expect(windowDaysToPreset(90)).toBe("90d");

    expect(decodeUsageWindowPreset({ metric: "cost", windowDays: 30 })).toBe("30d");
    expect(decodeUsageWindowPreset({ metric: "tokens", windowDays: 1 })).toBe("24h");
    expect(decodeUsageWindowPreset({ metric: "limits", windowPreset: "today" })).toBe("today");
    expect(
      decodeUsageWindowPreset({ metric: "limits", windowPreset: "yesterday", windowDays: 30 }),
    ).toBe("yesterday");
    expect(decodeUsageWindowPreset({ metric: "cost", windowDays: 14 })).toBe("30d");
    expect(decodeUsageWindowPreset({})).toBe("30d");
  });
});

function makeSummary(bySharedLink: readonly UsageSharedLinkEntry[]): UsageSummary {
  return {
    contractVersion: USAGE_CONTRACT_VERSION,
    readAt: "2026-05-10T10:00:00.000Z",
    timeZone: "UTC",
    sinceDay: UsageDay.make("2026-05-10"),
    untilDay: UsageDay.make("2026-05-10"),
    buckets: [],
    sources: [],
    pricing: { status: "fresh", source: "test", fetchedAt: null, knownModels: 1 },
    scanDurationMs: 1,
    bySharedLink,
  };
}

describe("mergeSharedLinkUsage", () => {
  it("merges shared links across environments and filters hidden providers", () => {
    const link1EnvA: UsageSharedLinkEntry = {
      pairingLinkId: "link-1",
      label: "Alex review",
      sandboxId: SandboxId.make("sbx-1"),
      sandboxName: "api-sandbox",
      status: "active",
      totals: {
        uncachedInputTokens: 1000,
        cachedInputTokens: 500,
        cacheCreationTokens: 0,
        outputTokens: 200,
        reasoningTokens: 50,
      },
      costUsd: 0.4,
      turns: 2,
      models: [
        {
          provider: "antigravity",
          model: "gemini-2.5-pro",
          totals: {
            uncachedInputTokens: 1000,
            cachedInputTokens: 500,
            cacheCreationTokens: 0,
            outputTokens: 200,
            reasoningTokens: 50,
          },
          costUsd: 0.4,
          turns: 2,
        },
      ],
      lastActiveAt: "2026-05-10T09:00:00.000Z",
    };
    const link1EnvB: UsageSharedLinkEntry = {
      ...link1EnvA,
      status: "revoked",
      totals: {
        uncachedInputTokens: 500,
        cachedInputTokens: 250,
        cacheCreationTokens: 0,
        outputTokens: 100,
        reasoningTokens: 20,
      },
      costUsd: 0.2,
      turns: 1,
      models: [
        {
          provider: "claude",
          model: "claude-sonnet-4",
          totals: {
            uncachedInputTokens: 500,
            cachedInputTokens: 250,
            cacheCreationTokens: 0,
            outputTokens: 100,
            reasoningTokens: 20,
          },
          costUsd: 0.2,
          turns: 1,
        },
      ],
      lastActiveAt: "2026-05-10T10:00:00.000Z",
    };

    const merged = mergeSharedLinkUsage(
      [
        { environmentId: EnvironmentId.make("env-a"), summary: makeSummary([link1EnvA]) },
        { environmentId: EnvironmentId.make("env-b"), summary: makeSummary([link1EnvB]) },
      ],
      { overallCostUsd: 1.2, overallTotalTokens: 5100 },
    );

    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({
      pairingLinkId: "link-1",
      label: "Alex review",
      sandboxName: "api-sandbox",
      status: "revoked",
      totalTokens: 2550,
      turns: 3,
      lastActiveAt: "2026-05-10T10:00:00.000Z",
      tokenShare: 0.5,
    });
    expect(merged[0]?.costUsd).toBeCloseTo(0.6);
    expect(merged[0]?.costShare).toBeCloseTo(0.5);
    expect(merged[0]?.models).toHaveLength(2);

    const filtered = mergeSharedLinkUsage(
      [
        { environmentId: EnvironmentId.make("env-a"), summary: makeSummary([link1EnvA]) },
        { environmentId: EnvironmentId.make("env-b"), summary: makeSummary([link1EnvB]) },
      ],
      { hiddenProviders: new Set(["claude"]) },
    );
    expect(filtered[0]?.totalTokens).toBe(1700);
    expect(filtered[0]?.costUsd).toBe(0.4);
    expect(filtered[0]?.turns).toBe(2);
    expect(filtered[0]?.models.map((model) => model.provider)).toEqual(["antigravity"]);
  });

  it("keeps revoked status terminal even when an active copy has a newer timestamp", () => {
    const revokedOlder: UsageSharedLinkEntry = {
      pairingLinkId: "link-clock-skew",
      label: "Skewed link",
      status: "revoked",
      totals: {
        uncachedInputTokens: 100,
        cachedInputTokens: 0,
        cacheCreationTokens: 0,
        outputTokens: 50,
        reasoningTokens: 0,
      },
      costUsd: 0.1,
      turns: 1,
      models: [],
      lastActiveAt: "2026-05-10T09:00:00.000Z",
    };
    const activeNewer: UsageSharedLinkEntry = {
      ...revokedOlder,
      status: "active",
      lastActiveAt: "2026-05-10T10:00:00.000Z",
    };
    const merged = mergeSharedLinkUsage([
      { environmentId: EnvironmentId.make("env-a"), summary: makeSummary([revokedOlder]) },
      { environmentId: EnvironmentId.make("env-b"), summary: makeSummary([activeNewer]) },
    ]);
    expect(merged[0]?.status).toBe("revoked");
  });
});
