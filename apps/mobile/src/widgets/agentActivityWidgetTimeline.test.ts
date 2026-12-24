import { describe, expect, it } from "vite-plus/test";

import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { RelayAgentActivityAggregateState } from "@t3tools/contracts/relay";

import {
  AGENT_ACTIVITY_WIDGET_STALE_AFTER_MS,
  agentActivityWidgetTimeline,
} from "./agentActivityWidgetTimeline";

const now = Date.parse("2026-10-18T10:00:00.000Z");

type Row = RelayAgentActivityAggregateState["activities"][number];

function row(phase: Row["phase"], status: string): Row {
  return {
    environmentId: "env-1" as EnvironmentId,
    threadId: `thread-${phase}` as ThreadId,
    projectTitle: "t3code",
    threadTitle: `Thread ${phase}`,
    modelTitle: "GPT-5.5",
    phase,
    status,
    updatedAt: "2026-10-18T09:59:00.000Z",
    deepLink: `/threads/env-1/thread-${phase}`,
  };
}

function aggregate(activities: ReadonlyArray<Row>): RelayAgentActivityAggregateState {
  return {
    title: "Bud Code",
    subtitle: "Agent work in progress",
    activeCount: activities.length,
    updatedAt: "2026-10-18T09:59:00.000Z",
    activities,
  };
}

describe("agentActivityWidgetTimeline", () => {
  it("marks unfinished rows out of date once the widget can no longer vouch for them", () => {
    const timeline = agentActivityWidgetTimeline(
      {
        kind: "snapshot",
        aggregate: aggregate([row("running", "Working"), row("completed", "Done")]),
      },
      now,
    );

    expect(timeline.map((entry) => entry.date.getTime())).toEqual([
      now,
      now + AGENT_ACTIVITY_WIDGET_STALE_AFTER_MS,
    ]);
    expect(timeline[0]?.props.activities.map((entry) => entry.phase)).toEqual([
      "running",
      "completed",
    ]);
    expect(timeline[1]?.props.activities.map((entry) => [entry.phase, entry.status])).toEqual([
      ["stale", "Out of date"],
      ["completed", "Done"],
    ]);
  });

  it("publishes OpenBot custom widgets, channels, and bots in widget timeline entries", () => {
    const openbotEntries = [
      {
        key: "env-1/openbot:w1",
        kind: "custom" as const,
        kindLabel: "Widget",
        environmentLabel: "Home Mac",
        title: "Daily Steps",
        subtitle: "8,420 · goal 10k",
        accent: "#4f46e5",
        deepLink: "/settings/bots/bot/env-1/bot-1",
        updatedAt: "2026-10-18T09:59:00.000Z",
      },
      {
        key: "env-1/openbot-channel:c1",
        kind: "channel" as const,
        kindLabel: "Channel",
        environmentLabel: "Home Mac",
        title: "#ops",
        subtitle: "All checks green",
        deepLink: "/settings/bots/channel/env-1/c1",
        updatedAt: "2026-10-18T09:58:00.000Z",
      },
    ];

    const idleTimeline = agentActivityWidgetTimeline(
      { kind: "snapshot", aggregate: null },
      now,
      undefined,
      openbotEntries,
    );
    expect(idleTimeline[0]?.props.openbotEntries).toEqual(openbotEntries);

    const activeTimeline = agentActivityWidgetTimeline(
      { kind: "snapshot", aggregate: aggregate([row("running", "Working")]) },
      now,
      undefined,
      openbotEntries,
    );
    expect(activeTimeline[0]?.props.openbotEntries).toEqual(openbotEntries);
    expect(activeTimeline[1]?.props.openbotEntries).toEqual(openbotEntries);
  });
});
