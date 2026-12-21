import { T, useGT } from "gt-react";
import { DownloadIcon, ImageIcon, RotateCcwIcon } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";

import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import {
  downloadChartCsv,
  exportChartSvgAsPng,
  formatValue as defaultFormatValue,
  numericCell,
  titleFormat,
} from "./chart-format";
import { clamp01 } from "./chart-math";
import type { SeriesController } from "./chart-palette";
import { xCell } from "./chart-scales";
import type { ChartFrameProps, ChartRow, ChartValueFormat, RowWindow } from "./chart-types";

const TOOLTIP_OFFSET = 14;
const TOOLTIP_GAP = 8;
const FLIP_FROM = 0.6;
const SKELETON_BARS = [0.82, 0.6, 0.38, 0.2];
const SKELETON_COLUMNS = [0.45, 0.7, 0.55, 0.85, 0.62, 0.38, 0.74];
const SKELETON_TREND =
  "M0,30 C10,28 16,22 26,23 C36,24 40,14 52,15 C64,16 68,20 78,12 C86,6 92,9 100,6";

export type TooltipRow = Readonly<{
  key: string;
  label: string;
  color?: string | undefined;
  value: string;
}>;

export type TooltipPlacement = "right" | "left" | "above" | "below";

export type TooltipNote = Readonly<{
  key: string;
  label: string;
  detail?: string | undefined;
}>;

export type TooltipState = Readonly<{
  visible: boolean;
  x: number;
  y: number;
  width: number;
  placement: TooltipPlacement;
  title: string;
  rows: readonly TooltipRow[];
  notes?: readonly TooltipNote[] | undefined;
}>;

export type LegendKeyItem = Readonly<{ key: string; label: string; color: string }>;

export type LegendKeys = Readonly<{
  items: readonly LegendKeyItem[];
  isDimmed: (key: string) => boolean;
  focus: (key: string | null) => void;
}>;

export type ChartSkeletonKind = "trend" | "bars-vertical" | "bars-horizontal" | "ring" | "arc";

export function sidePlacement(x: number, width: number): TooltipPlacement {
  return x > width * FLIP_FROM ? "left" : "right";
}

export function showLegend(props: Pick<ChartFrameProps, "legend" | "series">): boolean {
  return props.legend ?? props.series.length > 1;
}

export function makeRowTitleFormatter(
  data: readonly ChartRow[],
  xKey: string,
  formatX?: ChartFrameProps["formatX"],
): (row: ChartRow) => string {
  const fallback = titleFormat(data.map((row) => xCell(row, xKey) ?? ""));
  return (row) => (formatX ?? fallback)(xCell(row, xKey) ?? "");
}

function tooltipTransform(state: TooltipState): string {
  const clampedX = Math.max(8, Math.min(Math.max(8, state.width - 8), state.x));
  switch (state.placement) {
    case "left":
      return `translate(calc(${clampedX - TOOLTIP_OFFSET}px - 100%), calc(${state.y}px - 50%))`;
    case "above":
      return `translate(calc(${clampedX}px - 50%), calc(${state.y - TOOLTIP_GAP}px - 100%))`;
    case "below":
      return `translate(calc(${clampedX}px - 50%), ${state.y + TOOLTIP_GAP}px)`;
    default:
      return `translate(${clampedX + TOOLTIP_OFFSET}px, calc(${state.y}px - 50%))`;
  }
}

export function ChartTooltip({ state }: { readonly state: TooltipState }) {
  if (!state.visible) return null;
  return (
    <div
      className="pointer-events-none absolute top-0 left-0 z-20 min-w-36 rounded-lg border border-border/80 bg-popover/95 text-xs text-popover-foreground shadow-md backdrop-blur-md"
      style={{ transform: tooltipTransform(state) }}
      aria-hidden="true"
    >
      {state.title ? (
        <div className="border-b border-border/60 px-2.5 py-1.5 font-medium whitespace-nowrap text-foreground">
          {state.title}
        </div>
      ) : null}
      {state.rows.length > 0 ? (
        <div className="grid grid-cols-[auto_1fr_auto] items-center gap-x-2 gap-y-1 px-2.5 py-1.5">
          {state.rows.map((row) => (
            <div key={row.key} className="contents">
              {row.color ? (
                <span
                  className="size-2 shrink-0 rounded-full"
                  style={{ backgroundColor: row.color }}
                />
              ) : (
                <span />
              )}
              <span className="whitespace-nowrap text-muted-foreground">{row.label}</span>
              <span className="pl-2 text-right font-medium tabular-nums whitespace-nowrap text-foreground">
                {row.value}
              </span>
            </div>
          ))}
        </div>
      ) : null}
      {state.notes && state.notes.length > 0 ? (
        <ul className="space-y-0.5 border-t border-border/60 px-2.5 py-1.5">
          {state.notes.map((note) => (
            <li key={note.key} className="flex flex-col">
              <span className="font-medium text-foreground">{note.label}</span>
              {note.detail ? (
                <span className="max-w-56 text-muted-foreground">{note.detail}</span>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

export function ChartHeader({
  legend,
  series,
  zoomed,
  onResetZoom,
  keys,
  exportControls,
}: {
  readonly legend: boolean;
  readonly series: SeriesController;
  readonly zoomed?: boolean | undefined;
  readonly onResetZoom?: (() => void) | undefined;
  readonly keys?: LegendKeys | undefined;
  readonly exportControls?: ReactNode;
}) {
  if (!legend && !zoomed && !exportControls) return null;
  return (
    <div className="flex min-h-6 flex-wrap items-center justify-between gap-2">
      {legend ? (
        keys ? (
          <ul className="flex flex-1 flex-wrap items-center gap-x-2 gap-y-1">
            {keys.items.map((entry) => (
              <li key={entry.key}>
                <button
                  type="button"
                  className={cn(
                    "inline-flex items-center gap-1.5 rounded-md px-1.5 py-1 text-xs font-medium text-foreground transition-opacity hover:bg-muted/60",
                    keys.isDimmed(entry.key) && "opacity-40",
                  )}
                  onPointerEnter={() => keys.focus(entry.key)}
                  onPointerLeave={() => keys.focus(null)}
                  onFocus={() => keys.focus(entry.key)}
                  onBlur={() => keys.focus(null)}
                >
                  <span
                    className="size-2.5 shrink-0 rounded-full"
                    style={{ backgroundColor: entry.color }}
                  />
                  <span>{entry.label}</span>
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <ul className="flex flex-1 flex-wrap items-center gap-x-2 gap-y-1">
            {series.all.map((entry) => {
              const hidden = series.isHidden(entry.key);
              const dimmed = series.isDimmed(entry.key);
              return (
                <li key={entry.key}>
                  <button
                    type="button"
                    aria-pressed={!hidden}
                    className={cn(
                      "inline-flex items-center gap-1.5 rounded-md px-1.5 py-1 text-xs font-medium text-foreground transition-opacity hover:bg-muted/60",
                      hidden && "text-muted-foreground line-through opacity-55",
                      dimmed && "opacity-40",
                    )}
                    onClick={() => series.toggle(entry.key)}
                    onPointerEnter={() => series.focus(entry.key)}
                    onPointerLeave={() => series.focus(null)}
                    onFocus={() => series.focus(entry.key)}
                    onBlur={() => series.focus(null)}
                  >
                    <span
                      className="size-2.5 shrink-0 rounded-full border"
                      style={{
                        backgroundColor: hidden ? "transparent" : entry.color,
                        borderColor: entry.color,
                      }}
                    />
                    <span>{entry.label}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        )
      ) : (
        <span />
      )}
      <div className="flex shrink-0 items-center gap-1">
        {zoomed && onResetZoom ? (
          <Button type="button" size="xs" variant="ghost" onClick={onResetZoom}>
            <RotateCcwIcon aria-hidden />
            <T>Reset zoom</T>
          </Button>
        ) : null}
        {exportControls}
      </div>
    </div>
  );
}

export type LegendListItem = Readonly<{
  key: string;
  label: string;
  color: string;
  value: string;
  share?: string | undefined;
  progress?: number | undefined;
}>;

export function ChartLegendList({
  items,
  active,
  onActive,
  maxHeight,
}: {
  readonly items: readonly LegendListItem[];
  readonly active: number | null;
  readonly onActive: (index: number | null) => void;
  readonly maxHeight?: number | undefined;
}) {
  const compact = maxHeight !== undefined && items.length * 44 > maxHeight;
  return (
    <ul
      className="flex min-w-44 flex-col gap-1.5 overflow-y-auto pr-1"
      style={maxHeight === undefined ? undefined : { maxHeight: `${maxHeight}px` }}
      aria-hidden="true"
    >
      {items.map((item, index) => {
        const isActive = active === index;
        const isFaded = active !== null && active !== index;
        return (
          <li
            key={item.key}
            className={cn(
              "grid grid-cols-[auto_1fr_auto] items-center gap-x-2 gap-y-1 rounded-md px-2 py-1 text-xs transition-opacity",
              isActive && "bg-muted/60",
              isFaded && "opacity-40",
            )}
            onPointerEnter={() => onActive(index)}
            onPointerLeave={() => onActive(null)}
          >
            <span
              className="size-2.5 shrink-0 rounded-full"
              style={{ backgroundColor: item.color }}
            />
            <span className="truncate font-medium text-foreground">{item.label}</span>
            <span className="flex items-baseline gap-1 font-medium tabular-nums text-foreground">
              <span>{item.value}</span>
              {item.share ? (
                <span className="text-2xs text-muted-foreground">{item.share}</span>
              ) : null}
            </span>
            {!compact && item.progress !== undefined ? (
              <span className="col-span-3 h-1 overflow-hidden rounded-full bg-muted">
                <span
                  className="block h-full rounded-full"
                  style={{
                    width: `${clamp01(item.progress) * 100}%`,
                    backgroundColor: item.color,
                  }}
                />
              </span>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

export function ChartSkeleton({ kind }: { readonly kind: ChartSkeletonKind }) {
  if (kind === "ring" || kind === "arc") {
    return (
      <div className="flex h-full w-full items-center justify-center" aria-hidden="true">
        <span
          className={cn(
            "aspect-square h-3/4 rounded-full border-8 border-muted/70",
            kind === "arc" && "border-b-transparent",
          )}
        />
      </div>
    );
  }
  if (kind === "trend") {
    return (
      <svg
        className="h-full w-full text-muted"
        viewBox="0 0 100 40"
        preserveAspectRatio="none"
        aria-hidden="true"
      >
        {[0.5, 13.5, 26.5, 39.5].map((y) => (
          <line
            key={y}
            x1="0"
            x2="100"
            y1={y}
            y2={y}
            stroke="currentColor"
            strokeWidth="0.6"
            opacity="0.45"
          />
        ))}
        <path
          d={SKELETON_TREND}
          fill="none"
          stroke="currentColor"
          strokeWidth="2.5"
          strokeLinecap="round"
        />
      </svg>
    );
  }
  if (kind === "bars-horizontal") {
    return (
      <div className="flex h-full flex-col justify-around gap-2 py-2" aria-hidden="true">
        {SKELETON_BARS.map((share) => (
          <span
            key={share}
            className="block h-4 rounded-r bg-muted/70"
            style={{ width: `${share * 100}%` }}
          />
        ))}
      </div>
    );
  }
  return (
    <div className="flex h-full items-end justify-around gap-2 px-3 pt-3" aria-hidden="true">
      {SKELETON_COLUMNS.map((share) => (
        <span
          key={share}
          className="block w-6 rounded-t bg-muted/70"
          style={{ height: `${share * 100}%` }}
        />
      ))}
    </div>
  );
}

export function ChartDataTable({
  data,
  x,
  xLabel,
  series,
  title,
  formatValue,
  formatX,
  columnFormats,
}: Pick<
  ChartFrameProps,
  "data" | "x" | "xLabel" | "series" | "title" | "formatValue" | "formatX"
> & {
  readonly columnFormats?: Readonly<Record<string, ChartValueFormat>> | undefined;
}) {
  const formatRowX = makeRowTitleFormatter(data, x, formatX);
  const formatFor = (key: string) => columnFormats?.[key] ?? formatValue ?? defaultFormatValue;

  return (
    <div className="sr-only">
      <table>
        <caption>{title}</caption>
        <thead>
          <tr>
            <th scope="col">{xLabel ?? x}</th>
            {series.map((entry) => (
              <th key={entry.key} scope="col">
                {entry.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {data.map((row) => {
            const label = formatRowX(row);
            return (
              <tr key={`${label}:${series.map((e) => String(row[e.key] ?? "")).join("|")}`}>
                <th scope="row">{label}</th>
                {series.map((entry) => {
                  const value = numericCell(row[entry.key]);
                  return (
                    <td key={entry.key}>{value === null ? "" : formatFor(entry.key)(value)}</td>
                  );
                })}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export function ChartExportControls({
  title,
  getCsv,
  containerRef,
}: {
  readonly title: string;
  readonly getCsv?: (() => string) | undefined;
  readonly containerRef: React.RefObject<HTMLDivElement | null>;
}) {
  const gt = useGT();
  return (
    <div className="flex items-center gap-1">
      {getCsv ? (
        <Button
          type="button"
          size="xs"
          variant="ghost"
          aria-label={gt`Export CSV`}
          onClick={() => downloadChartCsv(title, getCsv())}
        >
          <DownloadIcon aria-hidden />
          <T>CSV</T>
        </Button>
      ) : null}
      <Button
        type="button"
        size="xs"
        variant="ghost"
        aria-label={gt`Export PNG`}
        onClick={() => exportChartSvgAsPng(containerRef.current, title)}
      >
        <ImageIcon aria-hidden />
        <T>PNG</T>
      </Button>
    </div>
  );
}

export type BrushLine = Readonly<{ key: string; color: string; d: string }>;

export function ChartBrush({
  count,
  window: range,
  lines,
  width,
  height = 44,
  onChange,
}: {
  readonly count: number;
  readonly window: RowWindow;
  readonly lines: readonly BrushLine[];
  readonly width: number;
  readonly height?: number | undefined;
  readonly onChange: (next: RowWindow) => void;
}) {
  const gt = useGT();
  const hostRef = useRef<HTMLDivElement | null>(null);
  const [dragMode, setDragMode] = useState<"left" | "right" | "move" | null>(null);
  const dragOriginRef = useRef<{ clientX: number; start: number; end: number } | null>(null);

  if (count < 3 || width <= 0) return null;

  const span = Math.max(1, count - 1);
  const leftPx = (range.start / span) * width;
  const rightPx = (range.end / span) * width;

  const indexForClientX = (clientX: number): number => {
    const rect = hostRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return 0;
    const share = clamp01((clientX - rect.left) / rect.width);
    return Math.round(share * span);
  };

  const beginDrag = (mode: "left" | "right" | "move", event: React.PointerEvent) => {
    event.currentTarget.setPointerCapture(event.pointerId);
    setDragMode(mode);
    dragOriginRef.current = { clientX: event.clientX, start: range.start, end: range.end };
  };

  const handleMove = (event: React.PointerEvent) => {
    if (!dragMode || !dragOriginRef.current) return;
    const rect = hostRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return;
    const origin = dragOriginRef.current;
    if (dragMode === "left") {
      const nextStart = Math.max(0, Math.min(origin.end - 1, indexForClientX(event.clientX)));
      onChange({ start: nextStart, end: origin.end });
    } else if (dragMode === "right") {
      const nextEnd = Math.min(
        count - 1,
        Math.max(origin.start + 1, indexForClientX(event.clientX)),
      );
      onChange({ start: origin.start, end: nextEnd });
    } else {
      const deltaIdx = Math.round(((event.clientX - origin.clientX) / rect.width) * span);
      const len = origin.end - origin.start;
      const nextStart = Math.max(0, Math.min(count - 1 - len, origin.start + deltaIdx));
      onChange({ start: nextStart, end: nextStart + len });
    }
  };

  const endDrag = () => {
    setDragMode(null);
    dragOriginRef.current = null;
  };

  return (
    <div
      ref={hostRef}
      className="relative mt-1 w-full select-none rounded-md border border-border/60 bg-muted/20"
      style={{ height: `${height}px` }}
      onPointerMove={handleMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
    >
      <svg width={width} height={height} className="block h-full w-full">
        {lines.map((line) => (
          <path
            key={line.key}
            d={line.d}
            fill="none"
            stroke={line.color}
            strokeWidth={1.5}
            strokeLinecap="round"
            opacity={0.7}
          />
        ))}
        <rect
          x={0}
          y={0}
          width={Math.max(0, leftPx)}
          height={height}
          className="fill-background/60"
        />
        <rect
          x={rightPx}
          y={0}
          width={Math.max(0, width - rightPx)}
          height={height}
          className="fill-background/60"
        />
        <rect
          x={leftPx}
          y={0.5}
          width={Math.max(4, rightPx - leftPx)}
          height={height - 1}
          className="cursor-grab fill-primary/10 stroke-border active:cursor-grabbing"
          strokeWidth={1}
          onPointerDown={(event) => beginDrag("move", event)}
        />
      </svg>
      <button
        type="button"
        aria-label={gt`Adjust range start`}
        className="absolute top-1/2 h-5 w-1.5 -translate-x-1/2 -translate-y-1/2 cursor-ew-resize rounded-full bg-foreground shadow-xs"
        style={{ left: `${leftPx}px` }}
        onPointerDown={(event) => beginDrag("left", event)}
      />
      <button
        type="button"
        aria-label={gt`Adjust range end`}
        className="absolute top-1/2 h-5 w-1.5 -translate-x-1/2 -translate-y-1/2 cursor-ew-resize rounded-full bg-foreground shadow-xs"
        style={{ left: `${rightPx}px` }}
        onPointerDown={(event) => beginDrag("right", event)}
      />
    </div>
  );
}
