import {
  EnvironmentId,
  HomeWidgetElement,
  HomeWidgetId,
  ThreadId,
  type HomeWidget,
  type HomeWidgetTone,
  type OpenBotBot,
  type OpenBotChannelSummary,
  type OpenBotCustomWidget,
  type OpenBotCustomWidgetAccent,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";

import { msg } from "gt-i18n";

import { m, type MessageResolver } from "../i18n/messages.ts";

/** What the native Home Screen widget reads; see ios/ReactNitroWidgets/HomeWidget.swift. */
export const HomeWidgetEntry = Schema.Struct({
  key: Schema.String,
  // Optional so caches written before interactive widgets still decode.
  widgetId: Schema.optionalKey(HomeWidgetId),
  environmentId: Schema.optionalKey(EnvironmentId),
  threadId: Schema.optionalKey(ThreadId),
  title: Schema.String,
  environmentLabel: Schema.String,
  elements: Schema.Array(HomeWidgetElement),
  link: Schema.optionalKey(Schema.String),
  updatedAt: Schema.String,
});
export type HomeWidgetEntry = typeof HomeWidgetEntry.Type;

/** Last known widgets per environment, so an offline machine's widgets stay on the Home Screen. */
export const HomeWidgetCache = Schema.Record(Schema.String, Schema.Array(HomeWidgetEntry));
export type HomeWidgetCache = typeof HomeWidgetCache.Type;

export interface EnvironmentHomeWidgets {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  /** `null` while unknown (connecting, or the stream dropped): keep what the cache has. */
  readonly widgets: ReadonlyArray<HomeWidget> | null;
  readonly openbotWidgets?: ReadonlyArray<OpenBotCustomWidget> | null;
  readonly openbotChannels?: ReadonlyArray<OpenBotChannelSummary> | null;
  readonly openbotBots?: ReadonlyArray<OpenBotBot> | null;
}

function clipWidgetText(value: string, fallback = "-"): string {
  const trimmed = value.trim();
  return (trimmed.length > 0 ? trimmed : fallback).slice(0, 200);
}

function openbotAccentToTone(accent: OpenBotCustomWidgetAccent): HomeWidgetTone {
  switch (accent) {
    case "green":
      return "success";
    case "orange":
      return "warning";
    case "red":
      return "danger";
    case "gray":
      return "secondary";
    case "blue":
    case "purple":
    case "pink":
    case "teal":
      return "accent";
  }
}

export function openbotCustomWidgetToElements(
  widget: OpenBotCustomWidget,
): ReadonlyArray<HomeWidgetElement> {
  const tone = openbotAccentToTone(widget.accent);
  switch (widget.body.layout) {
    case "number":
      return [
        { type: "text", text: clipWidgetText(widget.body.value), style: "metric", tone },
        ...(widget.body.caption
          ? [
              {
                type: "text" as const,
                text: clipWidgetText(widget.body.caption),
                style: "caption" as const,
              },
            ]
          : []),
      ];
    case "progress": {
      const ratio =
        widget.body.max > 0 ? Math.min(1, Math.max(0, widget.body.value / widget.body.max)) : 0;
      return [
        {
          type: "gauge",
          label: clipWidgetText(widget.body.caption ?? widget.name),
          value: ratio,
          valueText: clipWidgetText(`${widget.body.value}/${widget.body.max}`),
          tone,
        },
      ];
    }
    case "list": {
      const items = widget.body.items.slice(0, 8).map((item) => ({
        text: clipWidgetText(item.label || item.value),
        ...(item.label && item.value ? { detail: clipWidgetText(item.value) } : {}),
      }));
      return items.length > 0
        ? [{ type: "list", items }]
        : [{ type: "text", text: clipWidgetText(widget.name), style: "caption" }];
    }
    case "text":
      return [{ type: "text", text: clipWidgetText(widget.body.text), style: "body" }];
    case "design":
      return [{ type: "text", text: clipWidgetText(widget.name), style: "title", tone }];
  }
}

export function openbotCustomWidgetEntries(
  environmentId: EnvironmentId,
  label: string,
  widgets: ReadonlyArray<OpenBotCustomWidget>,
): ReadonlyArray<HomeWidgetEntry> {
  return widgets.map((widget) => ({
    key: homeWidgetKey(environmentId, `openbot:${widget.id}`),
    environmentId,
    title: clipWidgetText(widget.name),
    environmentLabel: label,
    elements: [...openbotCustomWidgetToElements(widget)],
    link: `/settings/bots/bot/${encodeURIComponent(environmentId)}/${encodeURIComponent(widget.agentId)}`,
    updatedAt: widget.updatedAt,
  }));
}

export function openbotTargetsWidgetEntries(
  environmentId: EnvironmentId,
  label: string,
  channels: ReadonlyArray<OpenBotChannelSummary>,
  bots: ReadonlyArray<OpenBotBot>,
  resolve: MessageResolver = m,
): ReadonlyArray<HomeWidgetEntry> {
  const activeChannels = channels.filter((channel) => !channel.archived);
  const visibleBots = bots.filter((bot) => bot.hiddenAt == null);
  const entries: HomeWidgetEntry[] = [];

  for (const channel of activeChannels.slice(0, 6)) {
    const preview = channel.lastMessage?.text.trim() ?? "";
    const statusParts = [
      channel.activeTasks > 0 ? resolve(msg`${{ count: channel.activeTasks }} active`) : null,
      channel.unreadCount > 0 ? resolve(msg`${{ count: channel.unreadCount }} unread`) : null,
    ].filter(Boolean);
    entries.push({
      key: homeWidgetKey(environmentId, `openbot-channel:${channel.id}`),
      environmentId,
      title: clipWidgetText(`#${channel.name}`),
      environmentLabel: label,
      elements: [
        ...(statusParts.length > 0
          ? [
              {
                type: "text" as const,
                text: clipWidgetText(statusParts.join(" · ")),
                style: "caption" as const,
                tone: "accent" as const,
              },
            ]
          : []),
        {
          type: "text",
          text: clipWidgetText(preview || channel.title || `#${channel.name}`),
          style: "body",
        },
      ],
      link: `/settings/bots/channel/${encodeURIComponent(environmentId)}/${encodeURIComponent(channel.id)}`,
      updatedAt: channel.lastMessage?.at ?? channel.createdAt,
    });
  }

  for (const bot of visibleBots.slice(0, 6)) {
    entries.push({
      key: homeWidgetKey(environmentId, `openbot-bot:${bot.id}`),
      environmentId,
      title: clipWidgetText(bot.name),
      environmentLabel: label,
      elements: [
        {
          type: "text",
          text: clipWidgetText(bot.title || bot.name),
          style: "body",
        },
      ],
      link: `/settings/bots/bot/${encodeURIComponent(environmentId)}/${encodeURIComponent(bot.id)}`,
      updatedAt: new Date(0).toISOString(),
    });
  }

  return entries;
}

export function homeWidgetKey(environmentId: EnvironmentId, widgetId: string): string {
  return `${environmentId}/${widgetId}`;
}

export function homeWidgetEntries(
  environmentId: EnvironmentId,
  label: string,
  widgets: ReadonlyArray<HomeWidget>,
): ReadonlyArray<HomeWidgetEntry> {
  return widgets.map((widget) => ({
    key: homeWidgetKey(environmentId, widget.id),
    widgetId: widget.id,
    environmentId,
    ...(widget.threadId === undefined ? {} : { threadId: widget.threadId }),
    title: widget.title,
    environmentLabel: label,
    elements: widget.elements,
    ...(widget.threadId === undefined
      ? {}
      : {
          link: `/threads/${encodeURIComponent(environmentId)}/${encodeURIComponent(widget.threadId)}`,
        }),
    updatedAt: widget.updatedAt,
  }));
}

/** Environments that left the catalog drop out; unknown ones keep their cached widgets. */
export function mergeHomeWidgetCache(
  cache: HomeWidgetCache,
  catalog: ReadonlySet<EnvironmentId>,
  environments: ReadonlyArray<EnvironmentHomeWidgets>,
  resolve: MessageResolver = m,
): HomeWidgetCache {
  const next: Record<string, ReadonlyArray<HomeWidgetEntry>> = {};
  for (const [environmentId, entries] of Object.entries(cache)) {
    if (catalog.has(environmentId as EnvironmentId)) next[environmentId] = entries;
  }
  for (const {
    environmentId,
    label,
    widgets,
    openbotWidgets,
    openbotChannels,
    openbotBots,
  } of environments) {
    const hasAnyUpdate =
      widgets !== null ||
      (openbotWidgets !== undefined && openbotWidgets !== null) ||
      (openbotChannels !== undefined && openbotChannels !== null) ||
      (openbotBots !== undefined && openbotBots !== null);
    if (!hasAnyUpdate) continue;
    const baseEntries = widgets !== null ? homeWidgetEntries(environmentId, label, widgets) : [];
    const customEntries = openbotWidgets
      ? openbotCustomWidgetEntries(environmentId, label, openbotWidgets)
      : [];
    const targetEntries = openbotTargetsWidgetEntries(
      environmentId,
      label,
      openbotChannels ?? [],
      openbotBots ?? [],
      resolve,
    );
    next[environmentId] = [...baseEntries, ...customEntries, ...targetEntries];
  }
  return next;
}

export function homeWidgetText(resolve: MessageResolver) {
  return {
    empty: resolve(msg("Ask an agent in Bud Code to make a widget")),
    deleted: resolve(msg("This widget was deleted")),
    updated: resolve(msg("Updated {time}")),
    chooseWidget: resolve(msg("Choose a widget")),
  };
}

export function homeWidgetPayloadWidgets(cache: HomeWidgetCache): ReadonlyArray<HomeWidgetEntry> {
  return Object.values(cache)
    .flat()
    .toSorted((left, right) => right.updatedAt.localeCompare(left.updatedAt));
}

/** Taps on interactive widgets the server has not seen, keyed by entry key (see the native spec). */
export const HomeWidgetEdits = Schema.Record(
  Schema.String,
  Schema.Struct({
    /** Bumped on every tap, so removal can skip an entry tapped again since it was read. */
    rev: Schema.Number,
    items: Schema.optionalKey(
      Schema.Record(Schema.String, Schema.Struct({ text: Schema.String, done: Schema.Boolean })),
    ),
    counters: Schema.optionalKey(
      Schema.Record(Schema.String, Schema.Struct({ label: Schema.String, value: Schema.Number })),
    ),
  }),
);
export type HomeWidgetEdits = typeof HomeWidgetEdits.Type;

export function homeWidgetEditInput(edit: HomeWidgetEdits[string]) {
  const items = Object.entries(edit.items ?? {}).flatMap(([path, { text, done }]) => {
    const [element, item] = path.split(".").map(Number);
    return Number.isInteger(element) && Number.isInteger(item)
      ? [{ element: element!, item: item!, text, done }]
      : [];
  });
  const counters = Object.entries(edit.counters ?? {}).flatMap(([path, { label, value }]) => {
    const element = Number(path);
    return Number.isInteger(element) && Number.isInteger(value) ? [{ element, label, value }] : [];
  });
  return { items, counters };
}

/**
 * The taps the server would still apply. A tap on an element an agent moved or renamed is gone,
 * as the server would skip it. With `exceptShown`, one the snapshot already shows has landed.
 */
export function unsyncedHomeWidgetEdits(
  elements: ReadonlyArray<HomeWidgetElement>,
  edit: HomeWidgetEdits[string],
  exceptShown: boolean,
) {
  const { items, counters } = homeWidgetEditInput(edit);
  return {
    items: items.filter(({ element, item, text, done }) => {
      const list = elements[element];
      const shown =
        list?.type === "list" && list.toggleable === true ? list.items[item] : undefined;
      return shown?.text === text && !(exceptShown && (shown.done ?? false) === done);
    }),
    counters: counters.filter(({ element, label, value }) => {
      const counter = elements[element];
      return (
        counter?.type === "counter" &&
        counter.label === label &&
        !(exceptShown && counter.value === value)
      );
    }),
  };
}
