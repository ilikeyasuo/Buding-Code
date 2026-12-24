import { ThreadId, type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OpenBotBot } from "@t3tools/contracts/openbot";
import type { OpenBotChannelSummary } from "@t3tools/contracts/openbotChannels";
import type { OpenBotCustomWidget } from "@t3tools/contracts/openbotWidgets";
import type { RelayAgentActivityAggregateState } from "@t3tools/contracts/relay";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg, type M } from "gt-react-native";

import { environmentPresentations } from "../state/presentation";
import { appAtomRegistry } from "../state/atom-registry";
import { serverEnvironment } from "../state/server";

import type { AgentActivityOpenBotEntryProps } from "./AgentActivity";
import {
  openbotCustomWidgetEntries,
  openbotCustomWidgetToElements,
  openbotTargetsWidgetEntries,
  type HomeWidgetEntry,
} from "./homeWidgets";

export { openbotCustomWidgetEntries, openbotCustomWidgetToElements, openbotTargetsWidgetEntries };

const MAX_WIDGET_OPENBOT_ENTRIES = 8;

const OPENBOT_ENTRY_KIND_ORDER: Readonly<Record<OpenBotWidgetSnapshotEntry["kind"], number>> = {
  custom: 0,
  channel: 1,
  bot: 2,
};

const OPENBOT_WIDGET_NAMED_ACCENTS = new Set([
  "blue",
  "green",
  "orange",
  "amber",
  "red",
  "purple",
  "indigo",
  "pink",
  "teal",
  "gray",
]);

function normalizeOpenBotWidgetAccent(accent: string | undefined): string | undefined {
  if (!accent) return undefined;
  const trimmed = accent.trim();
  if (/^#[0-9a-fA-F]{6}$/u.test(trimmed)) return trimmed;
  const lower = trimmed.toLowerCase();
  return OPENBOT_WIDGET_NAMED_ACCENTS.has(lower) ? lower : undefined;
}

/** Converts OpenBot snapshot entries into serializable widget props prioritized by custom widgets, channels, then bots. */
export function toAgentActivityOpenBotEntries(
  entries: ReadonlyArray<OpenBotWidgetSnapshotEntry>,
  m: M,
  limit = MAX_WIDGET_OPENBOT_ENTRIES,
): ReadonlyArray<AgentActivityOpenBotEntryProps> {
  return [...entries]
    .sort((left, right) => {
      const kindDiff = OPENBOT_ENTRY_KIND_ORDER[left.kind] - OPENBOT_ENTRY_KIND_ORDER[right.kind];
      if (kindDiff !== 0) return kindDiff;
      return right.updatedAt.localeCompare(left.updatedAt);
    })
    .slice(0, limit)
    .map((entry) => {
      const accent = normalizeOpenBotWidgetAccent(entry.accent);
      return {
        key: entry.key,
        kind: entry.kind,
        kindLabel:
          entry.kind === "custom"
            ? m(msg("Widget"))
            : entry.kind === "channel"
              ? m(msg("Channel"))
              : m(msg("Bot")),
        environmentLabel: entry.environmentLabel,
        title: entry.title,
        subtitle: entry.subtitle,
        ...(accent ? { accent } : {}),
        deepLink: entry.deepLink,
        updatedAt: entry.updatedAt,
      };
    });
}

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
    const accent = normalizeOpenBotWidgetAccent(widget.accent);
    entries.push({
      key: `${input.environmentId}/openbot:${widget.id}`,
      kind: "custom",
      environmentId: input.environmentId,
      environmentLabel: input.environmentLabel,
      title: widget.name,
      subtitle: summarizeCustomWidget(widget),
      ...(accent ? { accent } : {}),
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
      subtitle: preview || channel.title || "",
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
      subtitle: bot.title || "",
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

/** Collects Home Screen custom widget entries across all connected environments. */
export function collectOpenBotHomeWidgetEntries(m: M): ReadonlyArray<HomeWidgetEntry> {
  const presentations = appAtomRegistry.get(environmentPresentations.presentationsAtom);
  const entries: HomeWidgetEntry[] = [];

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
      ...openbotCustomWidgetEntries(environmentId, environmentLabel, customWidgets),
      ...openbotTargetsWidgetEntries(environmentId, environmentLabel, channels, bots, m),
    );
  }

  return entries;
}
