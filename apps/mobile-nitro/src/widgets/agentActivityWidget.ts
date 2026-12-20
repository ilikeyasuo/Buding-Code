import type { RelayAgentActivityAggregateState } from "@t3tools/contracts/relay";
import { getActiveOpenBotLiveActivityRows } from "../features/notifications/openbotLiveActivity.ts";
import { m, type MessageResolver } from "../i18n/messages.ts";
import { t3Platform } from "../platform/native.ts";
import {
  buildAgentActivityWidgetPayload,
  type AgentActivityWidgetSource,
} from "./agentActivityWidgetTimeline.ts";

export {
  AGENT_ACTIVITY_WIDGET_STALE_AFTER_MS,
  agentActivityText,
  type AgentActivityWidgetSource,
} from "./agentActivityWidgetTimeline.ts";

let lastPublished: {
  readonly source: AgentActivityWidgetSource;
  readonly publishedAt: number;
} | null = null;

export function publishAgentActivityWidget(
  source: AgentActivityWidgetSource,
  resolve: MessageResolver = m,
): void {
  const now = Date.now();
  lastPublished = { source, publishedAt: now };
  writeAgentActivityWidget(source, now, resolve);
}

export function republishAgentActivityWidget(resolve: MessageResolver = m): void {
  if (lastPublished === null) return;
  writeAgentActivityWidget(lastPublished.source, lastPublished.publishedAt, resolve);
}

function writeAgentActivityWidget(
  source: AgentActivityWidgetSource,
  now: number,
  resolve: MessageResolver,
): void {
  try {
    const openbotRows = getActiveOpenBotLiveActivityRows().filter(
      (row): row is RelayAgentActivityAggregateState["activities"][number] => row.phase !== "stale",
    );
    const mergedSource: AgentActivityWidgetSource =
      source.kind === "snapshot" && openbotRows.length > 0
        ? {
            kind: "snapshot",
            aggregate: source.aggregate
              ? {
                  ...source.aggregate,
                  activeCount: source.aggregate.activeCount + openbotRows.length,
                  activities: [
                    ...source.aggregate.activities,
                    ...openbotRows.filter(
                      (row) =>
                        !source.aggregate!.activities.some(
                          (existing) => existing.threadId === row.threadId,
                        ),
                    ),
                  ],
                }
              : {
                  title: "Bud Code",
                  subtitle: openbotRows[0]!.status,
                  activeCount: openbotRows.length,
                  updatedAt: new Date(now).toISOString(),
                  activities: openbotRows,
                },
          }
        : source;
    const { props, expiries } = buildAgentActivityWidgetPayload(mergedSource, now, resolve);
    t3Platform().setWidgetSnapshot("AgentActivity", JSON.stringify(props), expiries);
  } catch {
    // Non-fatal in test/headless environments without native widget host.
  }
}
