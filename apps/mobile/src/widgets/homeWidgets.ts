import { EnvironmentId, HomeWidgetId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  HomeWidgetElement,
  type HomeWidget,
  type HomeWidgetTone,
} from "@t3tools/contracts/homeWidget";
import type { OpenBotBot } from "@t3tools/contracts/openbot";
import type { OpenBotChannelSummary } from "@t3tools/contracts/openbotChannels";
import type {
  OpenBotCustomWidget,
  OpenBotCustomWidgetAccent,
} from "@t3tools/contracts/openbotWidgets";
import * as Schema from "effect/Schema";
import { msg } from "gt-react-native";

import type { MessageResolver } from "../i18n/messages";
import type { WidgetTheme } from "./widgetTheme";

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
    shape: Schema.optionalKey(Schema.String),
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
    kind: Schema.optionalKey(Schema.String),
    shares: Schema.Array(Schema.Number),
    labels: Schema.optionalKey(Schema.Array(Schema.String)),
    color: Schema.optionalKey(Schema.String),
  }),
  Schema.Struct({
    type: Schema.Literal("text"),
    text: Schema.String,
    style: Schema.optionalKey(Schema.String),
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

export const HomeWidgetEntry = Schema.Struct({
  key: Schema.String,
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

export const HomeWidgetCache = Schema.Record(Schema.String, Schema.Array(HomeWidgetEntry));
export type HomeWidgetCache = typeof HomeWidgetCache.Type;

export interface EnvironmentHomeWidgets {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly widgets: ReadonlyArray<HomeWidget> | null;
  readonly openbotWidgets?: ReadonlyArray<OpenBotCustomWidget> | null;
  readonly openbotChannels?: ReadonlyArray<OpenBotChannelSummary> | null;
  readonly openbotBots?: ReadonlyArray<OpenBotBot> | null;
}

export interface HomeWidgetSnapshotProps {
  readonly theme?: WidgetTheme;
  readonly selectedWidgetId?: string;
  readonly text: {
    readonly empty: string;
    readonly deleted: string;
    readonly updated: string;
    readonly chooseWidget: string;
  };
  readonly widgets: ReadonlyArray<HomeWidgetEntry>;
}

function clipWidgetText(value: string): string {
  return value.trim().slice(0, 200);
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

function mapWidgetTextStyle(rawStyle: unknown): string | undefined {
  if (typeof rawStyle !== "string") return undefined;
  const trimmed = rawStyle.trim();
  if (trimmed.length === 0) return undefined;
  switch (trimmed) {
    case "largeTitle":
    case "metric":
      return "metric";
    case "title":
    case "title2":
    case "title3":
      return "title";
    case "headline":
    case "subheadline":
      return "headline";
    case "caption":
    case "caption2":
    case "footnote":
      return "caption";
    case "body":
      return "body";
    default:
      return trimmed;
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
        title: clipWidgetText(title || subtitle),
        ...(subtitle && title ? { subtitle: clipWidgetText(subtitle) } : {}),
        ...(badge ? { badge: clipWidgetText(badge) } : {}),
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
        value: clipWidgetText(value || label),
        ...(label && value ? { label: clipWidgetText(label) } : {}),
        ...(detail ? { detail: clipWidgetText(detail) } : {}),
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
          label: clipWidgetText(label || value),
          ...(value && label ? { value: clipWidgetText(value) } : {}),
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
          return text ? { text: clipWidgetText(text) } : null;
        }
        if (!isRecord(item)) return null;
        const text = resolveTextValue(item.text ?? item.label, values);
        if (!text) return null;
        const color = resolveColorHex(item.color);
        const background = resolveColorHex(item.background);
        return {
          text: clipWidgetText(text),
          ...(color ? { color } : {}),
          ...(background ? { background } : {}),
        };
      })
      .filter((item): item is NonNullable<typeof item> => item !== null);
    if (items.length > 0) out.push({ type: "badges", items });
    return;
  }

  if (type === "progress") {
    const currentVal = toFiniteNumber(resolveBoundValue(node.value, values));
    const maxVal = toFiniteNumber(resolveBoundValue(node.max, values));
    if (currentVal === undefined || maxVal === undefined || maxVal <= 0) return;
    const share = Math.min(1, Math.max(0, currentVal / maxVal));
    const label = resolveTextValue(node.label, values);
    const valueText =
      resolveTextValue(node.valueText, values) ||
      (maxVal !== 1 ? `${currentVal}/${maxVal}` : `${Math.round(share * 100)}%`);
    const shape =
      typeof node.shape === "string" && node.shape.trim().length > 0
        ? node.shape.trim()
        : undefined;
    const color = resolveColorHex(node.color);
    out.push({
      type: "progress",
      ...(label ? { label: clipWidgetText(label) } : {}),
      value: share,
      ...(valueText ? { valueText: clipWidgetText(valueText) } : {}),
      ...(shape ? { shape } : {}),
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
            .map((l) => clipWidgetText(fillTemplateText(l, values)))
        : undefined;
      const kind =
        typeof node.kind === "string" && node.kind.trim().length > 0 ? node.kind.trim() : undefined;
      const color = resolveColorHex(node.color);
      out.push({
        type: "chart",
        ...(kind ? { kind } : {}),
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
        value: clipWidgetText(text),
        ...(color ? { color } : {}),
      });
    } else {
      out.push({
        type: "text",
        text: clipWidgetText(text),
        ...(style ? { style } : {}),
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
    const style = mapWidgetTextStyle(node.style);
    const color = resolveColorHex(node.color);
    out.push({
      type: "text",
      text: clipWidgetText(formatted),
      ...(style ? { style } : {}),
      ...(color ? { color } : {}),
    });
    return;
  }

  if (type === "hstack" && Array.isArray(node.children)) {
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
          label: clipWidgetText(left || right),
          ...(left && right ? { value: clipWidgetText(right) } : {}),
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
    const fallbackTitle = clipWidgetText(widget.name);
    if (fallbackTitle) {
      compacted.push({
        type: "hero",
        title: fallbackTitle,
        color: OPENBOT_ACCENT_HEX[widget.accent],
      });
    }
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
      case "hero": {
        const title = clipWidgetText(block.title);
        if (title) elements.push({ type: "text", text: title, style: "title", tone });
        const subtitle = block.subtitle ? clipWidgetText(block.subtitle) : "";
        if (subtitle && elements.length < 12) {
          elements.push({ type: "text", text: subtitle, style: "caption" });
        }
        break;
      }
      case "metric": {
        const value = clipWidgetText(block.value);
        if (value) elements.push({ type: "text", text: value, style: "metric", tone });
        const label = block.label ? clipWidgetText(block.label) : "";
        if (label && elements.length < 12) {
          elements.push({ type: "text", text: label, style: "caption" });
        }
        break;
      }
      case "rows": {
        const items = block.items
          .slice(0, 8)
          .map((item) => {
            const text = clipWidgetText(item.label);
            const detail = item.value ? clipWidgetText(item.value) : "";
            return text ? { text, ...(detail ? { detail } : {}) } : null;
          })
          .filter((item): item is NonNullable<typeof item> => item !== null);
        if (items.length > 0) elements.push({ type: "list", items });
        break;
      }
      case "progress": {
        const label = block.label ? clipWidgetText(block.label) : "";
        const valueText = block.valueText ? clipWidgetText(block.valueText) : "";
        if (label) {
          elements.push({
            type: "gauge",
            label,
            value: Math.min(1, Math.max(0, block.value)),
            ...(valueText ? { valueText } : {}),
            tone,
          });
        } else if (valueText) {
          elements.push({ type: "text", text: valueText, style: "caption", tone });
        }
        break;
      }
      case "badges": {
        const joined = clipWidgetText(block.items.map((item) => item.text).join(" · "));
        if (joined) elements.push({ type: "text", text: joined, style: "caption", tone });
        break;
      }
      case "chart": {
        const spark = clipWidgetText(
          block.shares
            .map((share) => {
              const ticks = ["▁", "▂", "▃", "▄", "▅", "▆", "▇", "█"];
              return ticks[Math.min(ticks.length - 1, Math.floor(share * ticks.length))] ?? "▁";
            })
            .join(""),
        );
        if (spark) elements.push({ type: "text", text: spark, style: "body", tone });
        break;
      }
      case "text": {
        const text = clipWidgetText(block.text);
        if (!text) break;
        const elementStyle =
          block.style === "headline"
            ? ("title" as const)
            : block.style === "title" ||
                block.style === "body" ||
                block.style === "caption" ||
                block.style === "metric"
              ? block.style
              : undefined;
        elements.push({
          type: "text",
          text,
          ...(elementStyle !== undefined ? { style: elementStyle } : {}),
          ...(block.style === "title" || block.style === "metric" ? { tone } : {}),
        });
        break;
      }
    }
  }
  return elements;
}

export function openbotCustomWidgetToElements(
  widget: OpenBotCustomWidget,
): ReadonlyArray<HomeWidgetElement> {
  const tone = openbotAccentToTone(widget.accent);
  switch (widget.body.layout) {
    case "number": {
      const value = clipWidgetText(widget.body.value);
      const caption = widget.body.caption ? clipWidgetText(widget.body.caption) : "";
      return [
        ...(value ? [{ type: "text" as const, text: value, style: "metric" as const, tone }] : []),
        ...(caption ? [{ type: "text" as const, text: caption, style: "caption" as const }] : []),
      ];
    }
    case "progress": {
      const ratio =
        widget.body.max > 0 ? Math.min(1, Math.max(0, widget.body.value / widget.body.max)) : 0;
      const label = clipWidgetText(widget.body.caption ?? widget.name);
      if (!label) return [];
      return [
        {
          type: "gauge",
          label,
          value: ratio,
          valueText: clipWidgetText(`${widget.body.value}/${widget.body.max}`),
          tone,
        },
      ];
    }
    case "list": {
      const items = widget.body.items
        .slice(0, 8)
        .map((item) => {
          const text = clipWidgetText(item.label || item.value);
          const detail = item.label && item.value ? clipWidgetText(item.value) : "";
          return text ? { text, ...(detail ? { detail } : {}) } : null;
        })
        .filter((item): item is NonNullable<typeof item> => item !== null);
      if (items.length > 0) return [{ type: "list", items }];
      const fallback = clipWidgetText(widget.name);
      return fallback ? [{ type: "text", text: fallback, style: "caption" }] : [];
    }
    case "text": {
      const text = clipWidgetText(widget.body.text);
      return text ? [{ type: "text", text, style: "body" }] : [];
    }
    case "design": {
      const spec = resolveOpenBotCustomWidgetDesign(widget);
      if (spec) return designBlocksToHomeWidgetElements(spec.blocks, tone);
      const fallback = clipWidgetText(widget.name);
      return fallback ? [{ type: "text", text: fallback, style: "title", tone }] : [];
    }
  }
}

export function homeWidgetKey(environmentId: EnvironmentId, widgetId: string): string {
  return `${environmentId}/${widgetId}`;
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
  resolve: MessageResolver,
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

export function mergeHomeWidgetCache(
  cache: HomeWidgetCache,
  catalog: ReadonlySet<EnvironmentId>,
  environments: ReadonlyArray<EnvironmentHomeWidgets>,
  resolve: MessageResolver,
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
    .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
}

export const HomeWidgetEdits = Schema.Record(
  Schema.String,
  Schema.Struct({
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

/** Applies pending local checklist/counter edits onto widget elements for immediate display. */
export function applyLocalHomeWidgetEdits(
  entry: HomeWidgetEntry,
  edit: HomeWidgetEdits[string] | undefined,
): HomeWidgetEntry {
  if (!edit) return entry;
  const elements = entry.elements.map((element, index): HomeWidgetElement => {
    if (element.type === "list" && element.toggleable === true && edit.items) {
      let changed = false;
      const items = element.items.map((item, itemIndex) => {
        const pending = edit.items?.[`${index}.${itemIndex}`];
        if (!pending || pending.text !== item.text || (item.done ?? false) === pending.done) {
          return item;
        }
        changed = true;
        return { ...item, done: pending.done };
      });
      return changed ? { ...element, items } : element;
    }
    if (element.type === "counter" && edit.counters) {
      const pending = edit.counters[String(index)];
      if (pending && pending.label === element.label && pending.value !== element.value) {
        return { ...element, value: pending.value };
      }
    }
    return element;
  });
  return { ...entry, elements };
}
