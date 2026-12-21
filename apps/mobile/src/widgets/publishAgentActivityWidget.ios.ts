import { requireOptionalNativeModule } from "expo";
import { getMessages } from "gt-react-native";

import type { MessageResolver } from "../i18n/messages";
import { getActiveOpenBotLiveActivityItems } from "../features/agent-awareness/openbotLiveActivity";
import {
  agentActivityWidgetTimeline,
  type AgentActivityWidgetSource,
} from "./agentActivityWidgetTimeline";
import { collectOpenBotWidgetSnapshot, toAgentActivityOpenBotEntries } from "./openbotWidgetBridge";

let last: { readonly source: AgentActivityWidgetSource; readonly publishedAt: number } | null =
  null;

export async function publishAgentActivityWidget(
  source: AgentActivityWidgetSource,
  resolve?: MessageResolver,
) {
  const publishedAt = Date.now();
  last = { source, publishedAt };
  await updateTimeline(source, publishedAt, resolve);
}

/** Re-renders the last published state for a UI language switch, keeping its stale deadline. */
export async function republishAgentActivityWidget(resolve: MessageResolver) {
  if (last !== null) await updateTimeline(last.source, last.publishedAt, resolve);
}

async function updateTimeline(
  source: AgentActivityWidgetSource,
  publishedAt: number,
  resolve: MessageResolver | undefined,
) {
  if (!requireOptionalNativeModule("ExpoWidgets")) return;
  const { default: widget } = await import("./AgentActivityWidget");
  const m = resolve ?? (await getMessages());
  const openbotSnapshot = collectOpenBotWidgetSnapshot(m);
  const openbotEntries = toAgentActivityOpenBotEntries(openbotSnapshot.entries, m);
  const openbotActivities = [
    ...getActiveOpenBotLiveActivityItems(),
    ...openbotSnapshot.activeActivities,
  ];
  const mergedSource: AgentActivityWidgetSource =
    source.kind === "snapshot" && openbotActivities.length > 0
      ? {
          kind: "snapshot",
          aggregate: source.aggregate
            ? {
                ...source.aggregate,
                activeCount: source.aggregate.activeCount + openbotActivities.length,
                activities: [
                  ...source.aggregate.activities,
                  ...openbotActivities.filter(
                    (row) =>
                      !source.aggregate!.activities.some(
                        (existing) => existing.threadId === row.threadId,
                      ),
                  ),
                ],
              }
            : {
                title: "Bud Code",
                subtitle: openbotActivities[0]!.status,
                activeCount: openbotActivities.length,
                updatedAt: new Date(publishedAt).toISOString(),
                activities: openbotActivities,
              },
        }
      : source;
  widget.updateTimeline(agentActivityWidgetTimeline(mergedSource, publishedAt, m, openbotEntries));
}
