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

export const HomeWidgetDesignBackground = Schema.Struct({
  colors: Schema.Array(Schema.String),
  darkColors: Schema.optionalKey(Schema.Array(Schema.String)),
  angle: Schema.optionalKey(Schema.Number),
});
export type HomeWidgetDesignBackground = typeof HomeWidgetDesignBackground.Type;

export const HomeWidgetDesignBlock = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("hero"),
    title: Schema.String,
    subtitle: Schema.optionalKey(Schema.String),
    badge: Schema.optionalKey(Schema.String),
    color: Schema.optionalKey(Schema.String),
  }),
  Schema.Struct({
    type: Schema.Literal("metric"),
    value: Schema.String,
    label: Schema.optionalKey(Schema.String),
    detail: Schema.optionalKey(Schema.String),
    color: Schema.optionalKey(Schema.String),
  }),
  Schema.Struct({
    type: Schema.Literal("rows"),
    items: Schema.Array(
      Schema.Struct({
        label: Schema.String,
        value: Schema.optionalKey(Schema.String),
        color: Schema.optionalKey(Schema.String),
      }),
    ),
  }),
  Schema.Struct({
    type: Schema.Literal("progress"),
    label: Schema.optionalKey(Schema.String),
    value: Schema.Number,
    valueText: Schema.optionalKey(Schema.String),
    shape: Schema.optionalKey(Schema.Literals(["bar", "ring"])),
    color: Schema.optionalKey(Schema.String),
  }),
  Schema.Struct({
    type: Schema.Literal("badges"),
    items: Schema.Array(
      Schema.Struct({
        text: Schema.String,
        color: Schema.optionalKey(Schema.String),
        background: Schema.optionalKey(Schema.String),
      }),
    ),
  }),
  Schema.Struct({
    type: Schema.Literal("chart"),
    kind: Schema.Literals(["bar", "line", "area"]),
    shares: Schema.Array(Schema.Number),
    labels: Schema.optionalKey(Schema.Array(Schema.String)),
    color: Schema.optionalKey(Schema.String),
  }),
  Schema.Struct({
    type: Schema.Literal("text"),
    text: Schema.String,
    style: Schema.optionalKey(Schema.Literals(["title", "headline", "body", "caption", "metric"])),
    color: Schema.optionalKey(Schema.String),
  }),
]);
export type HomeWidgetDesignBlock = typeof HomeWidgetDesignBlock.Type;

export const HomeWidgetDesignSpec = Schema.Struct({
  background: Schema.optionalKey(HomeWidgetDesignBackground),
  accentColor: Schema.optionalKey(Schema.String),
  blocks: Schema.Array(HomeWidgetDesignBlock),
});
export type HomeWidgetDesignSpec = typeof HomeWidgetDesignSpec.Type;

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
  design: Schema.optionalKey(HomeWidgetDesignSpec),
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

const OPENBOT_ACCENT_HEX: Readonly<Record<OpenBotCustomWidgetAccent, string>> = {
  blue: "#0284C7",
  green: "#059669",
  orange: "#D97706",
  purple: "#7C3AED",
  pink: "#DB2777",
  teal: "#0D9488",
  red: "#DC2626",
  gray: "#6B7280",
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isHexColor(value: unknown): value is string {
  return typeof value === "string" && /^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/.test(value.trim());
}

function resolveColorHex(value: unknown): string | undefined {
  if (isHexColor(value)) return value.trim();
  if (isRecord(value)) {
    if (isHexColor(value.light)) return value.light.trim();
    if (isHexColor(value.dark)) return value.dark.trim();
  }
  return undefined;
}

function resolveDesignBackground(raw: unknown): HomeWidgetDesignBackground | undefined {
  if (isHexColor(raw)) return { colors: [raw.trim()] };
  if (!isRecord(raw)) return undefined;
  if (Array.isArray(raw.gradient)) {
    const colors = raw.gradient.filter(isHexColor).map((c) => c.trim());
    const darkColors = Array.isArray(raw.darkGradient)
      ? raw.darkGradient.filter(isHexColor).map((c) => c.trim())
      : undefined;
    if (colors.length > 0) {
      return {
        colors,
        ...(darkColors && darkColors.length > 0 ? { darkColors } : {}),
        ...(typeof raw.angle === "number" && Number.isFinite(raw.angle)
          ? { angle: raw.angle }
          : {}),
      };
    }
  }
  if (isHexColor(raw.light) || isHexColor(raw.dark)) {
    const light = isHexColor(raw.light) ? raw.light.trim() : undefined;
    const dark = isHexColor(raw.dark) ? raw.dark.trim() : undefined;
    return {
      colors: [light ?? dark!],
      ...(dark ? { darkColors: [dark] } : {}),
    };
  }
  return undefined;
}

function resolveBoundValue(raw: unknown, values: Readonly<Record<string, unknown>>): unknown {
  if (isRecord(raw) && typeof raw.bind === "string") {
    return raw.bind in values ? values[raw.bind] : undefined;
  }
  return raw;
}

function fillTemplateText(template: string, values: Readonly<Record<string, unknown>>): string {
  return template.replace(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g, (_match, key: string) => {
    const val = values[key];
    if (val === undefined || val === null) return "";
    if (typeof val === "string" || typeof val === "number" || typeof val === "boolean") {
      return String(val);
    }
    return "";
  });
}

function toFiniteNumber(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

function resolveTextValue(raw: unknown, values: Readonly<Record<string, unknown>>): string {
  const bound = resolveBoundValue(raw, values);
  if (typeof bound === "string") return fillTemplateText(bound, values).trim();
  if (typeof bound === "number" || typeof bound === "boolean") return String(bound);
  return "";
}

function mapWidgetTextStyle(
  rawStyle: unknown,
): "title" | "headline" | "body" | "caption" | "metric" {
  switch (rawStyle) {
    case "largeTitle":
    case "title":
    case "title2":
    case "title3":
    case "metric":
      return rawStyle === "metric" || rawStyle === "largeTitle" ? "metric" : "title";
    case "headline":
    case "subheadline":
      return "headline";
    case "caption":
    case "caption2":
    case "footnote":
      return "caption";
    default:
      return "body";
  }
}

function collectDesignBlocks(
  node: unknown,
  values: Readonly<Record<string, unknown>>,
  out: HomeWidgetDesignBlock[],
  depth = 0,
): void {
  if (depth > 8 || out.length >= 10 || !isRecord(node)) return;
  const type = typeof node.type === "string" ? node.type : "";

  if (type === "hero") {
    const title = resolveTextValue(node.title, values);
    const subtitle = resolveTextValue(node.subtitle, values);
    const badge = resolveTextValue(node.badge, values);
    const color = resolveColorHex(node.color);
    if (title || subtitle) {
      out.push({
        type: "hero",
        title: clipWidgetText(title || subtitle, ""),
        ...(subtitle && title ? { subtitle: clipWidgetText(subtitle, "") } : {}),
        ...(badge ? { badge: clipWidgetText(badge, "") } : {}),
        ...(color ? { color } : {}),
      });
    }
    return;
  }

  if (type === "metric") {
    const value = resolveTextValue(node.value, values);
    const label = resolveTextValue(node.label, values);
    const detail = resolveTextValue(node.detail, values);
    const color = resolveColorHex(node.color);
    if (value || label) {
      out.push({
        type: "metric",
        value: clipWidgetText(value || label, ""),
        ...(label && value ? { label: clipWidgetText(label, "") } : {}),
        ...(detail ? { detail: clipWidgetText(detail, "") } : {}),
        ...(color ? { color } : {}),
      });
    }
    return;
  }

  if (type === "rows" && Array.isArray(node.items)) {
    const items = node.items
      .slice(0, 8)
      .filter(isRecord)
      .map((item) => {
        const label = resolveTextValue(item.label ?? item.text, values);
        const value = resolveTextValue(item.value ?? item.detail, values);
        const color = resolveColorHex(item.color);
        return {
          label: clipWidgetText(label || value, ""),
          ...(value && label ? { value: clipWidgetText(value, "") } : {}),
          ...(color ? { color } : {}),
        };
      })
      .filter((item) => item.label.length > 0);
    if (items.length > 0) out.push({ type: "rows", items });
    return;
  }

  if (type === "badges" && Array.isArray(node.items)) {
    const items = node.items
      .slice(0, 6)
      .map((item) => {
        if (typeof item === "string") {
          const text = fillTemplateText(item, values).trim();
          return text ? { text: clipWidgetText(text, "") } : null;
        }
        if (!isRecord(item)) return null;
        const text = resolveTextValue(item.text ?? item.label, values);
        if (!text) return null;
        const color = resolveColorHex(item.color);
        const background = resolveColorHex(item.background);
        return {
          text: clipWidgetText(text, ""),
          ...(color ? { color } : {}),
          ...(background ? { background } : {}),
        };
      })
      .filter((item): item is NonNullable<typeof item> => item !== null);
    if (items.length > 0) out.push({ type: "badges", items });
    return;
  }

  if (type === "progress") {
    const currentVal = toFiniteNumber(resolveBoundValue(node.value, values)) ?? 0;
    const maxVal = toFiniteNumber(resolveBoundValue(node.max, values)) ?? 1;
    const share = maxVal > 0 ? Math.min(1, Math.max(0, currentVal / maxVal)) : 0;
    const label = resolveTextValue(node.label, values);
    const valueText =
      resolveTextValue(node.valueText, values) ||
      (maxVal !== 1 ? `${currentVal}/${maxVal}` : `${Math.round(share * 100)}%`);
    const shape = node.shape === "ring" ? "ring" : "bar";
    const color = resolveColorHex(node.color);
    out.push({
      type: "progress",
      ...(label ? { label: clipWidgetText(label, "") } : {}),
      value: share,
      valueText: clipWidgetText(valueText, ""),
      shape,
      ...(color ? { color } : {}),
    });
    return;
  }

  if (type === "chart") {
    const rawPoints = resolveBoundValue(node.points, values);
    const points = Array.isArray(rawPoints)
      ? rawPoints.map(toFiniteNumber).filter((n): n is number => n !== undefined)
      : [];
    if (points.length >= 2) {
      const low = Math.min(0, ...points);
      const span = Math.max(...points) - low || 1;
      const shares = points.slice(0, 14).map((p) => Math.min(1, Math.max(0, (p - low) / span)));
      const rawLabels = resolveBoundValue(node.labels, values);
      const labels = Array.isArray(rawLabels)
        ? rawLabels
            .filter((item): item is string => typeof item === "string")
            .slice(0, 14)
            .map((l) => clipWidgetText(fillTemplateText(l, values), ""))
        : undefined;
      const kind =
        node.kind === "line" || node.kind === "area" || node.kind === "bar" ? node.kind : "bar";
      const color = resolveColorHex(node.color);
      out.push({
        type: "chart",
        kind,
        shares,
        ...(labels && labels.length > 0 ? { labels } : {}),
        ...(color ? { color } : {}),
      });
    }
    return;
  }

  if (type === "text") {
    const text = resolveTextValue(node.text, values);
    if (!text) return;
    const style = mapWidgetTextStyle(node.style);
    const color = resolveColorHex(node.color);
    if (style === "metric") {
      out.push({
        type: "metric",
        value: clipWidgetText(text, ""),
        ...(color ? { color } : {}),
      });
    } else {
      out.push({
        type: "text",
        text: clipWidgetText(text, ""),
        style,
        ...(color ? { color } : {}),
      });
    }
    return;
  }

  if (type === "date") {
    const rawDate = resolveTextValue(node.date, values);
    if (!rawDate) return;
    const parsed = Date.parse(rawDate);
    const formatted = Number.isFinite(parsed)
      ? node.display === "time"
        ? new Date(parsed).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
        : new Date(parsed).toLocaleDateString([], { month: "short", day: "numeric" })
      : rawDate;
    const color = resolveColorHex(node.color);
    out.push({
      type: "text",
      text: clipWidgetText(formatted, ""),
      style: mapWidgetTextStyle(node.style),
      ...(color ? { color } : {}),
    });
    return;
  }

  if (type === "hstack" && Array.isArray(node.children)) {
    // Detect key/value row or badge strip inside hstack
    const textChildren = node.children.filter(
      (child): child is Record<string, unknown> => isRecord(child) && child.type === "text",
    );
    const badgeChildren = node.children.filter(
      (child): child is Record<string, unknown> =>
        isRecord(child) &&
        (child.type === "vstack" || child.type === "hstack" || child.type === "zstack") &&
        child.background !== undefined,
    );
    if (badgeChildren.length >= 2 && badgeChildren.length === node.children.length) {
      const badges = badgeChildren
        .map((pill) => {
          const innerTexts: HomeWidgetDesignBlock[] = [];
          collectDesignBlocks(pill, values, innerTexts, depth + 1);
          const first = innerTexts[0];
          const text =
            first?.type === "text"
              ? first.text
              : first?.type === "metric"
                ? first.value
                : first?.type === "hero"
                  ? first.title
                  : "";
          if (!text) return null;
          const bg = resolveDesignBackground(pill.background)?.colors[0];
          const fg =
            first && "color" in first && typeof first.color === "string" ? first.color : undefined;
          return {
            text,
            ...(fg ? { color: fg } : {}),
            ...(bg ? { background: bg } : {}),
          };
        })
        .filter((b): b is NonNullable<typeof b> => b !== null);
      if (badges.length > 0) {
        out.push({ type: "badges", items: badges });
        return;
      }
    }
    if (
      textChildren.length === 2 &&
      node.children.every(
        (child) => isRecord(child) && (child.type === "text" || child.type === "spacer"),
      )
    ) {
      const left = resolveTextValue(textChildren[0]!.text, values);
      const right = resolveTextValue(textChildren[1]!.text, values);
      const color = resolveColorHex(textChildren[1]!.color ?? textChildren[0]!.color);
      if (left || right) {
        const prev = out.at(-1);
        const rowItem = {
          label: clipWidgetText(left || right, ""),
          ...(left && right ? { value: clipWidgetText(right, "") } : {}),
          ...(color ? { color } : {}),
        };
        if (prev?.type === "rows" && prev.items.length < 8) {
          out[out.length - 1] = { type: "rows", items: [...prev.items, rowItem] };
        } else {
          out.push({ type: "rows", items: [rowItem] });
        }
        return;
      }
    }
    for (const child of node.children) {
      collectDesignBlocks(child, values, out, depth + 1);
    }
    return;
  }

  if ((type === "vstack" || type === "zstack") && Array.isArray(node.children)) {
    for (const child of node.children) {
      collectDesignBlocks(child, values, out, depth + 1);
    }
    return;
  }

  if (Array.isArray(node.blocks)) {
    for (const child of node.blocks) {
      collectDesignBlocks(child, values, out, depth + 1);
    }
  }
}

export function resolveOpenBotCustomWidgetDesign(
  widget: OpenBotCustomWidget,
): HomeWidgetDesignSpec | undefined {
  if (widget.body.layout !== "design") return undefined;
  const design = widget.body.design;
  const values = isRecord(design.values) ? design.values : {};
  const background = resolveDesignBackground(design.background);
  const families = isRecord(design.families) ? design.families : {};
  const rootNode =
    families.medium ??
    families.systemMedium ??
    families.small ??
    families.systemSmall ??
    families.large ??
    families.systemLarge ??
    Object.values(families)[0];

  const blocks: HomeWidgetDesignBlock[] = [];
  if (rootNode !== undefined) {
    collectDesignBlocks(rootNode, values, blocks);
  }
  // Merge an adjacent metric + caption into a labeled metric for cleaner rendering
  const compacted: HomeWidgetDesignBlock[] = [];
  for (const block of blocks) {
    const prev = compacted.at(-1);
    if (
      prev?.type === "metric" &&
      prev.label === undefined &&
      block.type === "text" &&
      (block.style === "caption" || block.style === "body")
    ) {
      compacted[compacted.length - 1] = { ...prev, label: block.text };
      continue;
    }
    if (
      prev?.type === "text" &&
      (prev.style === "title" || prev.style === "headline") &&
      block.type === "text" &&
      block.style === "caption" &&
      compacted.length === 1
    ) {
      compacted[compacted.length - 1] = {
        type: "hero",
        title: prev.text,
        subtitle: block.text,
        ...(prev.color ? { color: prev.color } : {}),
      };
      continue;
    }
    compacted.push(block);
  }

  if (compacted.length === 0) {
    compacted.push({
      type: "hero",
      title: clipWidgetText(widget.name),
      color: OPENBOT_ACCENT_HEX[widget.accent],
    });
  }

  return {
    ...(background ? { background } : {}),
    accentColor: OPENBOT_ACCENT_HEX[widget.accent],
    blocks: compacted,
  };
}

function designBlocksToHomeWidgetElements(
  blocks: ReadonlyArray<HomeWidgetDesignBlock>,
  tone: HomeWidgetTone,
): ReadonlyArray<HomeWidgetElement> {
  const elements: HomeWidgetElement[] = [];
  for (const block of blocks) {
    if (elements.length >= 12) break;
    switch (block.type) {
      case "hero":
        elements.push({ type: "text", text: clipWidgetText(block.title), style: "title", tone });
        if (block.subtitle && elements.length < 12) {
          elements.push({
            type: "text",
            text: clipWidgetText(block.subtitle),
            style: "caption",
          });
        }
        break;
      case "metric":
        elements.push({ type: "text", text: clipWidgetText(block.value), style: "metric", tone });
        if (block.label && elements.length < 12) {
          elements.push({ type: "text", text: clipWidgetText(block.label), style: "caption" });
        }
        break;
      case "rows":
        elements.push({
          type: "list",
          items: block.items.slice(0, 8).map((item) => ({
            text: clipWidgetText(item.label),
            ...(item.value ? { detail: clipWidgetText(item.value) } : {}),
          })),
        });
        break;
      case "progress":
        elements.push({
          type: "gauge",
          label: clipWidgetText(block.label ?? ""),
          value: Math.min(1, Math.max(0, block.value)),
          ...(block.valueText ? { valueText: clipWidgetText(block.valueText) } : {}),
          tone,
        });
        break;
      case "badges":
        elements.push({
          type: "text",
          text: clipWidgetText(block.items.map((item) => item.text).join(" · ")),
          style: "caption",
          tone,
        });
        break;
      case "chart": {
        const spark = block.shares
          .map((share) => {
            const ticks = ["▁", "▂", "▃", "▄", "▅", "▆", "▇", "█"];
            return ticks[Math.min(ticks.length - 1, Math.floor(share * ticks.length))] ?? "▁";
          })
          .join("");
        elements.push({ type: "text", text: clipWidgetText(spark), style: "body", tone });
        break;
      }
      case "text":
        elements.push({
          type: "text",
          text: clipWidgetText(block.text),
          style: block.style === "headline" ? "title" : (block.style ?? "body"),
          ...(block.style === "title" || block.style === "metric" ? { tone } : {}),
        });
        break;
    }
  }
  return elements;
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
    case "design": {
      const spec = resolveOpenBotCustomWidgetDesign(widget);
      return spec
        ? designBlocksToHomeWidgetElements(spec.blocks, tone)
        : [{ type: "text", text: clipWidgetText(widget.name), style: "title", tone }];
    }
  }
}

export function openbotCustomWidgetEntries(
  environmentId: EnvironmentId,
  label: string,
  widgets: ReadonlyArray<OpenBotCustomWidget>,
): ReadonlyArray<HomeWidgetEntry> {
  return widgets.map((widget) => {
    const design = resolveOpenBotCustomWidgetDesign(widget);
    return {
      key: homeWidgetKey(environmentId, `openbot:${widget.id}`),
      environmentId,
      title: clipWidgetText(widget.name),
      environmentLabel: label,
      elements: [...openbotCustomWidgetToElements(widget)],
      ...(design ? { design } : {}),
      link: `/settings/bots/bot/${encodeURIComponent(environmentId)}/${encodeURIComponent(widget.agentId)}`,
      updatedAt: widget.updatedAt,
    };
  });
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
