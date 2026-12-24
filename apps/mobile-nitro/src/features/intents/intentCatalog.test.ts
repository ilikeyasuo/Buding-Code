import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import { buildIntentCatalog } from "./intentCatalog.ts";

const environmentId = EnvironmentId.make("env-1");

describe("buildIntentCatalog", () => {
  it("offers only unarchived projects to Start Chat", () => {
    const catalog = buildIntentCatalog(
      {
        labels: new Map([[environmentId, "Laptop"]]),
        threads: [],
        projects: [
          { environmentId, id: "active", title: "Active", archivedAt: null },
          { environmentId, id: "archived", title: "Archived", archivedAt: "2026-01-01T00:00:00Z" },
          { environmentId, id: "legacy", title: "Legacy" },
        ],
        scheduledTasks: [],
      },
      new Date("2026-01-02T00:00:00Z"),
    );

    expect(catalog.projects.map((project) => project.projectId)).toEqual(["active", "legacy"]);
  });

  it("includes visible OpenBot bots and unarchived channels in the intent catalog", () => {
    const catalog = buildIntentCatalog(
      {
        labels: new Map([[environmentId, "Laptop"]]),
        threads: [],
        projects: [],
        scheduledTasks: [],
        openbotBots: [
          { environmentId, id: "bot-1", name: "Planner", hidden: false },
          { environmentId, id: "bot-2", name: "Hidden", hidden: true },
        ],
        openbotChannels: [
          { environmentId, id: "ch-1", name: "ops", title: "Ops", archived: false },
          { environmentId, id: "ch-2", name: "old", title: "Old", archived: true },
        ],
      },
      new Date("2026-01-02T00:00:00Z"),
    );

    expect(catalog.openbotBots.map((bot) => bot.botId)).toEqual(["bot-1"]);
    expect(catalog.openbotChannels.map((ch) => ch.channelId)).toEqual(["ch-1"]);
  });
});
