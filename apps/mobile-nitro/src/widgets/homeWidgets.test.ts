import {
  EnvironmentId,
  type OpenBotChannelSummary,
  type OpenBotCustomWidget,
} from "@t3tools/contracts";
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
});
