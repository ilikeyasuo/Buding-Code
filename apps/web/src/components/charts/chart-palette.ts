import { useEffect, useRef, useState } from "react";
import { observeResize } from "../../lib/observeResize";
import type { ChartSeries, ChartSize } from "./chart-types";

export const CHART_PALETTE = [
  "#3987e5",
  "#d95926",
  "#199e70",
  "#9085e9",
  "#d6adf2",
  "#6bc7d9",
  "#e6a23c",
  "#e06c9f",
] as const;

export const CHART_OTHER_COLOR = "#8b92a1";
export const CHART_POSITIVE_COLOR = "var(--success, #10b981)";
export const CHART_NEGATIVE_COLOR = "var(--destructive, #ef4444)";
export const CHART_WARNING_COLOR = "var(--warning, #f59e0b)";

export function paletteColor(index: number): string {
  return index >= 0 && index < CHART_PALETTE.length
    ? CHART_PALETTE[index]!
    : CHART_PALETTE[Math.abs(index) % CHART_PALETTE.length]!;
}

export function seriesColor(series: Pick<ChartSeries, "color">, index: number): string {
  if (series.color) return series.color;
  return index < CHART_PALETTE.length ? CHART_PALETTE[index]! : CHART_OTHER_COLOR;
}

export interface ShownSeries {
  readonly key: string;
  readonly label: string;
  readonly color: string;
  readonly index: number;
}

export interface SeriesController {
  readonly all: readonly ShownSeries[];
  readonly visible: readonly ShownSeries[];
  readonly hidden: readonly string[];
  readonly focused: string | null;
  readonly isHidden: (key: string) => boolean;
  readonly isDimmed: (key: string) => boolean;
  readonly toggle: (key: string) => void;
  readonly focus: (key: string | null) => void;
}

export function useSeriesController(series: readonly ChartSeries[]): SeriesController {
  const [hidden, setHidden] = useState<readonly string[]>([]);
  const [focused, setFocused] = useState<string | null>(null);

  const all: ShownSeries[] = series.map((entry, index) => ({
    key: entry.key,
    label: entry.label,
    color: seriesColor(entry, index),
    index,
  }));
  const visible = all.filter((entry) => !hidden.includes(entry.key));
  const isHidden = (key: string) => hidden.includes(key);
  const isDimmed = (key: string) => focused !== null && focused !== key && !isHidden(focused);

  const toggle = (key: string) => {
    setHidden((current) => {
      if (current.includes(key)) {
        return current.filter((item) => item !== key);
      }
      const remaining = all.filter((entry) => !current.includes(entry.key));
      if (remaining.length <= 1) return current;
      return [...current, key];
    });
  };

  return {
    all,
    visible,
    hidden,
    focused,
    isHidden,
    isDimmed,
    toggle,
    focus: setFocused,
  };
}

export function useChartContainerSize(defaultWidth = 480, defaultHeight = 240) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [size, setSize] = useState<ChartSize>({ width: defaultWidth, height: defaultHeight });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keep chart SVG dimensions synced with the DOM container via observeResize.
  useEffect(() => {
    const element = containerRef.current;
    if (!element) return;

    const update = () => {
      const rect = element.getBoundingClientRect();
      const width = Math.round(rect.width);
      const height = Math.round(rect.height);
      if (width > 0 && height > 0) {
        setSize((prev) =>
          prev.width === width && prev.height === height ? prev : { width, height },
        );
      }
    };

    update();
    return observeResize(element, update);
  }, []);

  return { containerRef, size };
}

type SyncListener = (index: number | null) => void;
const syncChannels = new Map<string, Set<SyncListener>>();

export function useChartSync(syncId: string | undefined) {
  const [syncedIndex, setSyncedIndex] = useState<number | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Subscribe to the module-level hover sync channel for charts sharing a syncId.
  useEffect(() => {
    if (!syncId) return;
    let listeners = syncChannels.get(syncId);
    if (!listeners) {
      listeners = new Set();
      syncChannels.set(syncId, listeners);
    }
    const listener: SyncListener = (index) => setSyncedIndex(index);
    listeners.add(listener);
    return () => {
      listeners?.delete(listener);
      if (listeners && listeners.size === 0) syncChannels.delete(syncId);
    };
  }, [syncId]);

  const publishIndex = (index: number | null) => {
    setSyncedIndex(index);
    if (!syncId) return;
    const listeners = syncChannels.get(syncId);
    if (!listeners) return;
    for (const listener of listeners) {
      listener(index);
    }
  };

  return { syncedIndex, publishIndex };
}
