import type { UsageWindowPreset } from "@t3tools/client-runtime/usage/usage-window-presets";
import { msg } from "gt-react";
import type { KeybindingCommand, ResolvedKeybindingsConfig } from "@t3tools/contracts/keybindings";
import type { UsageChartMetric } from "./UsageProviderChart";
import { resolveShortcutCommand, type ShortcutEventLike } from "../../keybindings";

export type UsageMetric = UsageChartMetric | "limits";
export const METRIC_OPTIONS = [
  { value: "cost", label: msg("Cost"), command: "usage.cost" },
  { value: "tokens", label: msg("Tokens"), command: "usage.tokens" },
  { value: "limits", label: msg("Limits"), command: "usage.limits" },
] as const satisfies readonly { value: UsageMetric; label: string; command: KeybindingCommand }[];

export const WINDOW_OPTIONS = [
  { preset: "24h", days: 1, label: msg("Past 24h"), command: "usage.period.day" },
  { preset: "7d", days: 7, label: msg("7 days"), command: "usage.period.week" },
  { preset: "30d", days: 30, label: msg("30 days"), command: "usage.period.month" },
  { preset: "90d", days: 90, label: msg("90 days"), command: "usage.period.quarter" },
] as const;

export const WINDOW_PRESET_OPTIONS = [
  { preset: "today", label: msg("Today"), command: null },
  { preset: "yesterday", label: msg("Yesterday"), command: null },
  ...WINDOW_OPTIONS,
] as const satisfies readonly {
  readonly preset: UsageWindowPreset;
  readonly label: string;
  readonly command: KeybindingCommand | null;
}[];

export function resolveUsageShortcut(
  event: ShortcutEventLike & { target: EventTarget | null },
  keybindings: ResolvedKeybindingsConfig,
) {
  const target = event.target;
  if (
    target instanceof HTMLElement &&
    (target.tagName === "INPUT" ||
      target.tagName === "TEXTAREA" ||
      target.tagName === "SELECT" ||
      target.isContentEditable ||
      target.closest(
        '[role="dialog"]:not([data-app-modal]), [aria-modal="true"]:not([data-app-modal]), [data-slot$="popup"]:not([data-app-modal])',
      ))
  ) {
    return null;
  }

  return resolveShortcutCommand(event, keybindings, {
    context: { usagePageOpen: true },
  });
}
