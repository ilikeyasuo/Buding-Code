import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OpenBotChannelSummary } from "@t3tools/contracts/openbotChannels";
import type { OpenBotCustomWidget } from "@t3tools/contracts/openbotWidgets";
import { describe, expect, it } from "vite-plus/test";

import {
  mergeHomeWidgetCache,
  openbotCustomWidgetEntries,
  openbotTargetsWidgetEntries,
  unsyncedHomeWidgetEdits,
} from "./homeWidgets.ts";

describe("unsyncedHomeWidgetEdits", () => {
  const elements = [{ type: "list", toggleable: true, items: [{ text: "Ship" }] }] as const;

  it("counts an unchecked tap as landed on an item without a done flag", () => {
    const edit = { rev: 1, items: { "0.0": { text: "Ship", done: false } } };

    expect(unsyncedHomeWidgetEdits(elements, edit, true).items).toEqual([]);
    expect(unsyncedHomeWidgetEdits(elements, edit, false).items).toHaveLength(1);
  });
});

describe("OpenBot Home Widgets integration", () => {
  it("maps OpenBot custom widgets and channels into HomeWidgetEntry snapshots with deep links", () => {
    const environmentId = EnvironmentId.make("env-1");
    const customWidget: OpenBotCustomWidget = {
      id: "w-1",
      agentId: "bot-7",
      name: "Daily deploys",
      accent: "green",
      body: { layout: "progress", value: 3, max: 5, caption: "Completed" },
      createdAt: "2026-01-01T00:00:00Z",
      updatedAt: "2026-01-02T00:00:00Z",
    };

    const entries = openbotCustomWidgetEntries(environmentId, "Mac", [customWidget]);
    expect(entries).toHaveLength(1);
    expect(entries[0]?.link).toBe("/settings/bots/bot/env-1/bot-7");
    expect(entries[0]?.elements[0]).toMatchObject({ type: "gauge", value: 0.6, tone: "success" });

    const merged = mergeHomeWidgetCache({}, new Set([environmentId]), [
      {
        environmentId,
        label: "Mac",
        widgets: [],
        openbotWidgets: [customWidget],
        openbotChannels: [],
        openbotBots: [],
      },
    ]);
    expect(merged[environmentId]?.map((entry) => entry.key)).toEqual(["env-1/openbot:w-1"]);

    const channel: OpenBotChannelSummary = {
      id: "ch-1",
      name: "ops",
      title: "Ops",
      instructions: "",
      members: [{ agentId: "bot-7" }],
      leadAgentId: null,
      revision: 1,
      createdAt: "2026-01-01T00:00:00Z",
      archived: false,
      activeTasks: 2,
      unreadCount: 3,
      lastMessage: {
        at: "2026-01-02T00:00:00Z",
        authorName: "Ops Bot",
        text: "Deploy complete",
      },
    };
    const targetEntries = openbotTargetsWidgetEntries(environmentId, "Mac", [channel], []);
    expect(targetEntries[0]?.elements[0]).toMatchObject({
      type: "text",
      text: "2 active · 3 unread",
    });
  });

  it("renders OpenBot custom design widgets into structured design blocks and elements", () => {
    const environmentId = EnvironmentId.make("env-2");
    const designWidget: OpenBotCustomWidget = {
      id: "w-design-1",
      agentId: "bot-9",
      name: "Steps Dashboard",
      accent: "teal",
      body: {
        layout: "design",
        design: {
          background: { gradient: ["#0F172A", "#1E293B"], angle: 135 },
          values: {
            steps: "8,420",
            goalRatio: 8420,
            trend: [3200, 5100, 6800, 8420],
            distance: "6.4 km",
          },
          families: {
            medium: {
              type: "vstack",
              children: [
                { type: "text", text: "{{steps}}", style: "largeTitle", color: "#38BDF8" },
                { type: "text", text: "Steps today", style: "caption" },
                {
                  type: "progress",
                  shape: "bar",
                  value: { bind: "goalRatio" },
                  max: 10000,
                  label: "Daily goal",
                  color: "#22C55E",
                },
                {
                  type: "hstack",
                  children: [
                    { type: "text", text: "Distance", style: "body" },
                    { type: "spacer" },
                    { type: "text", text: "{{distance}}", style: "body" },
                  ],
                },
                {
                  type: "chart",
                  kind: "bar",
                  points: { bind: "trend" },
                  labels: ["Mon", "Tue", "Wed", "Thu"],
                  color: "#38BDF8",
                },
              ],
            },
          },
        },
      },
      createdAt: "2026-01-01T00:00:00Z",
      updatedAt: "2026-01-03T00:00:00Z",
    };

    const entries = openbotCustomWidgetEntries(environmentId, "Mac", [designWidget]);
    expect(entries).toHaveLength(1);
    const entry = entries[0]!;
    expect(entry.design?.background?.colors).toEqual(["#0F172A", "#1E293B"]);
    expect(entry.design?.blocks).toEqual([
      { type: "metric", value: "8,420", label: "Steps today", color: "#38BDF8" },
      {
        type: "progress",
        label: "Daily goal",
        value: 0.842,
        valueText: "8420/10000",
        shape: "bar",
        color: "#22C55E",
      },
      { type: "rows", items: [{ label: "Distance", value: "6.4 km" }] },
      {
        type: "chart",
        kind: "bar",
        shares: [0.38004750593824227, 0.6057007125890737, 0.8076009501187649, 1],
        labels: ["Mon", "Tue", "Wed", "Thu"],
        color: "#38BDF8",
      },
    ]);
    expect(entry.elements.length).toBeGreaterThanOrEqual(4);
    expect(entry.elements[0]).toMatchObject({ type: "text", text: "8,420", style: "metric" });
  });
});
