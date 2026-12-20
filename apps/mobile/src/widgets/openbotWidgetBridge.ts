import {
  ThreadId,
  type EnvironmentId,
  type OpenBotBot,
  type OpenBotChannelSummary,
  type OpenBotCustomWidget,
} from "@t3tools/contracts";
import type { RelayAgentActivityAggregateState } from "@t3tools/contracts/relay";
import { AsyncResult } from "effect/reactivity";
import { msg, type M } from "gt-react-native";

import { environmentPresentations } from "../state/presentation";
import { appAtomRegistry } from "../state/atom-registry";
import { serverEnvironment } from "../state/server";

type ActivityItem = RelayAgentActivityAggregateState["activities"][number];

export interface OpenBotWidgetSnapshotEntry {
  readonly key: string;
  readonly kind: "custom" | "channel" | "bot";
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly title: string;
  readonly subtitle: string;
  readonly accent?: string;
  readonly deepLink: string;
  readonly updatedAt: string;
}

export function openbotChannelDeepLink(environmentId: string, channelId: string): string {
  return `/settings/bots/channel/${encodeURIComponent(environmentId)}/${encodeURIComponent(channelId)}`;
}

export function openbotBotDeepLink(environmentId: string, botId: string): string {
  return `/settings/bots/bot/${encodeURIComponent(environmentId)}/${encodeURIComponent(botId)}`;
}

function summarizeCustomWidget(widget: OpenBotCustomWidget): string {
  switch (widget.body.layout) {
    case "number":
      return [widget.body.value, widget.body.caption].filter(Boolean).join(" · ");
    case "progress":
      return [`${widget.body.value}/${widget.body.max}`, widget.body.caption]
        .filter(Boolean)
        .join(" · ");
    case "list":
      return widget.body.items
        .slice(0, 3)
        .map((item) => (item.value ? `${item.label}: ${item.value}` : item.label))
        .join(" · ");
    case "text":
      return widget.body.text;
    case "design":
      return widget.name;
  }
}

export function buildOpenBotWidgetEntries(input: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly customWidgets: ReadonlyArray<OpenBotCustomWidget>;
  readonly channels: ReadonlyArray<OpenBotChannelSummary>;
  readonly bots: ReadonlyArray<OpenBotBot>;
}): ReadonlyArray<OpenBotWidgetSnapshotEntry> {
  const entries: OpenBotWidgetSnapshotEntry[] = [];

  for (const widget of input.customWidgets) {
    entries.push({
      key: `${input.environmentId}/openbot:${widget.id}`,
      kind: "custom",
      environmentId: input.environmentId,
      environmentLabel: input.environmentLabel,
      title: widget.name,
      subtitle: summarizeCustomWidget(widget),
      accent: widget.accent,
      deepLink: openbotBotDeepLink(input.environmentId, widget.agentId),
      updatedAt: widget.updatedAt,
    });
  }

  for (const channel of input.channels.filter((item) => !item.archived).slice(0, 6)) {
    const preview = channel.lastMessage?.text.trim() ?? "";
    entries.push({
      key: `${input.environmentId}/openbot-channel:${channel.id}`,
      kind: "channel",
      environmentId: input.environmentId,
      environmentLabel: input.environmentLabel,
      title: `#${channel.name}`,
      subtitle: preview || channel.title || `#${channel.name}`,
      deepLink: openbotChannelDeepLink(input.environmentId, channel.id),
      updatedAt: channel.lastMessage?.at ?? channel.createdAt,
    });
  }

  for (const bot of input.bots.filter((item) => item.hiddenAt == null).slice(0, 6)) {
    entries.push({
      key: `${input.environmentId}/openbot-bot:${bot.id}`,
      kind: "bot",
      environmentId: input.environmentId,
      environmentLabel: input.environmentLabel,
      title: bot.name,
      subtitle: bot.title || bot.name,
      deepLink: openbotBotDeepLink(input.environmentId, bot.id),
      updatedAt: new Date(0).toISOString(),
    });
  }

  return entries;
}

export function buildOpenBotChannelActivityRows(
  environmentId: EnvironmentId,
  environmentLabel: string,
  channels: ReadonlyArray<OpenBotChannelSummary>,
  m: M,
): ReadonlyArray<ActivityItem> {
  const rows: ActivityItem[] = [];
  for (const channel of channels) {
    if (channel.archived || channel.activeTasks <= 0) continue;
    rows.push({
      environmentId,
      threadId: ThreadId.make(`openbot-channel:${channel.id}`),
      projectTitle: environmentLabel,
      threadTitle: `#${channel.name}`,
      modelTitle: "OpenBot",
      phase: "running",
      status:
        channel.activeTasks === 1
          ? m(msg("Working in channel"))
          : m(msg`${{ count: channel.activeTasks }} active tasks`),
      updatedAt: channel.lastMessage?.at ?? new Date().toISOString(),
      deepLink: openbotChannelDeepLink(environmentId, channel.id),
    });
  }
  return rows;
}

export function collectOpenBotWidgetSnapshot(m: M): {
  readonly entries: ReadonlyArray<OpenBotWidgetSnapshotEntry>;
  readonly activeActivities: ReadonlyArray<ActivityItem>;
} {
  const presentations = appAtomRegistry.get(environmentPresentations.presentationsAtom);
  const entries: OpenBotWidgetSnapshotEntry[] = [];
  const activeActivities: ActivityItem[] = [];

  for (const [environmentId, presentation] of presentations) {
    if (presentation.connection.phase !== "connected") continue;
    const environmentLabel = presentation.entry.target.label;

    const customWidgetsResult = appAtomRegistry.get(
      serverEnvironment.openbotWidgets({ environmentId, input: {} }),
    );
    const customWidgets = AsyncResult.isSuccess(customWidgetsResult)
      ? customWidgetsResult.value.widgets
      : [];

    const channelsResult = appAtomRegistry.get(
      serverEnvironment.openbotChannelsLive({ environmentId, input: {} }),
    );
    const channels = AsyncResult.isSuccess(channelsResult) ? channelsResult.value.channels : [];

    const botsResult = appAtomRegistry.get(
      serverEnvironment.openbotBotsLive({ environmentId, input: {} }),
    );
    const bots = AsyncResult.isSuccess(botsResult) ? botsResult.value.bots : [];

    entries.push(
      ...buildOpenBotWidgetEntries({
        environmentId,
        environmentLabel,
        customWidgets,
        channels,
        bots,
      }),
    );
    activeActivities.push(
      ...buildOpenBotChannelActivityRows(environmentId, environmentLabel, channels, m),
    );
  }

  entries.sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
  return { entries, activeActivities };
}
