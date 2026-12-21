import { T, useGT } from "gt-react";
import { useState } from "react";

import {
  chartRowsToCsv,
  formatValue as defaultFormatValue,
  formatX as defaultFormatX,
  numericCell,
} from "./chart-format";
import { CHART_PALETTE, useChartContainerSize } from "./chart-palette";
import {
  ChartExportControls,
  ChartSkeleton,
  ChartTooltip,
  sidePlacement,
  type TooltipState,
} from "./chart-parts";
import { xCell } from "./chart-scales";
import type { ChartRow, ChartValueFormat, ChartXFormat } from "./chart-types";

export type HeatmapLegend = "swatches" | "gradient" | "none";
export type HeatmapWeekdays = "alternate" | "all" | "none";

export type HeatmapChartProps = Readonly<{
  data: readonly ChartRow[];
  x: string;
  xLabel?: string | undefined;
  value: string;
  valueLabel?: string | undefined;
  title: string;
  color?: string | undefined;
  legend?: HeatmapLegend | undefined;
  weekdays?: HeatmapWeekdays | undefined;
  loading?: boolean | undefined;
  formatValue?: ChartValueFormat | undefined;
  formatX?: ChartXFormat | undefined;
  showExport?: boolean | undefined;
}>;

const DAY_MS = 86_400_000;
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
const MONTH_FMT = new Intl.DateTimeFormat(undefined, { month: "short" });
const OPACITY_STEPS = [0.08, 0.25, 0.45, 0.7, 0.95] as const;

function dayKey(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function parseCellDate(raw: unknown): Date | null {
  if (raw instanceof Date && Number.isFinite(raw.getTime())) {
    return new Date(raw.getFullYear(), raw.getMonth(), raw.getDate());
  }
  if (typeof raw === "string") {
    const parsed = new Date(raw.length === 10 ? `${raw}T00:00` : raw);
    if (Number.isFinite(parsed.getTime())) {
      return new Date(parsed.getFullYear(), parsed.getMonth(), parsed.getDate());
    }
  }
  return null;
}

function buildHeatmapGrid(
  data: readonly ChartRow[],
  x: string,
  value: string,
): {
  cells: Array<{
    key: string;
    date: Date;
    week: number;
    day: number;
    value: number | null;
    level: number;
  }>;
  weeks: number;
  maxVal: number;
} {
  const byDay = new Map<string, { date: Date; value: number }>();
  for (const row of data) {
    const date = parseCellDate(xCell(row, x));
    const val = numericCell(row[value]);
    if (!date || val === null) continue;
    byDay.set(dayKey(date), { date, value: val });
  }

  const dates = [...byDay.values()].map((item) => item.date);
  const minTime = dates.length > 0 ? Math.min(...dates.map((d) => d.getTime())) : 0;
  const maxTime = dates.length > 0 ? Math.max(...dates.map((d) => d.getTime())) : minTime;
  const startDay = new Date(minTime);
  startDay.setDate(startDay.getDate() - startDay.getDay());
  const endDay = new Date(maxTime);
  endDay.setDate(endDay.getDate() + (6 - endDay.getDay()));

  const totalDays = Math.min(
    371,
    Math.max(7, Math.round((endDay.getTime() - startDay.getTime()) / DAY_MS) + 1),
  );
  const weeks = Math.ceil(totalDays / 7);
  const values = [...byDay.values()].map((item) => item.value);
  const maxVal = Math.max(1, ...values);

  const cells: Array<{
    key: string;
    date: Date;
    week: number;
    day: number;
    value: number | null;
    level: number;
  }> = [];

  for (let i = 0; i < weeks * 7; i += 1) {
    const date = new Date(startDay.getFullYear(), startDay.getMonth(), startDay.getDate() + i);
    const key = dayKey(date);
    const hit = byDay.get(key);
    const val = hit ? hit.value : null;
    const level =
      val === null || val <= 0 ? 0 : Math.min(4, Math.max(1, Math.ceil((val / maxVal) * 4)));
    cells.push({
      key,
      date,
      week: Math.floor(i / 7),
      day: i % 7,
      value: val,
      level,
    });
  }

  return { cells, weeks, maxVal };
}

export function HeatmapChart(props: HeatmapChartProps) {
  const gt = useGT();
  const {
    data,
    x,
    xLabel,
    value,
    valueLabel: valueLabelProp,
    title,
    color = CHART_PALETTE[2],
    legend = "swatches",
    weekdays = "alternate",
    loading = false,
    formatValue = defaultFormatValue,
    formatX = defaultFormatX,
    showExport = false,
  } = props;
  const valueLabel = valueLabelProp ?? gt`Value`;

  const { containerRef, size } = useChartContainerSize(520, 148);
  const [activeKey, setActiveKey] = useState<string | null>(null);

  const { cells, weeks, maxVal } = buildHeatmapGrid(data, x, value);

  const leftPad = weekdays === "none" ? 4 : 28;
  const topPad = 18;
  const gap = 3;
  const cellSize = Math.max(
    8,
    Math.min(16, Math.floor((size.width - leftPad - 8) / Math.max(1, weeks)) - gap),
  );
  const step = cellSize + gap;
  const svgWidth = leftPad + weeks * step + 4;
  const svgHeight = topPad + 7 * step + 4;

  const monthMarkers: Array<{ week: number; label: string }> = [];
  let lastMonth = -1;
  for (let week = 0; week < weeks; week += 1) {
    const cell = cells[week * 7];
    if (!cell) continue;
    const month = cell.date.getMonth();
    if (month !== lastMonth) {
      monthMarkers.push({ week, label: MONTH_FMT.format(cell.date) });
      lastMonth = month;
    }
  }

  const activeCell = activeKey ? cells.find((cell) => cell.key === activeKey) : undefined;
  const activeX = activeCell ? leftPad + activeCell.week * step + cellSize / 2 : 0;
  const activeY = activeCell ? topPad + activeCell.day * step + cellSize / 2 : 0;

  const tooltipState: TooltipState = {
    visible: activeCell !== undefined,
    x: activeX,
    y: activeY,
    width: Math.max(size.width, svgWidth),
    placement: sidePlacement(activeX, Math.max(size.width, svgWidth)),
    title: activeCell ? formatX(activeCell.date) : "",
    rows: activeCell
      ? [
          {
            key: "val",
            label: valueLabel,
            color,
            value: activeCell.value === null ? "0" : formatValue(activeCell.value),
          },
        ]
      : [],
  };

  return (
    <figure className="m-0 flex min-w-0 flex-col gap-2 text-foreground" aria-label={title}>
      <div
        ref={containerRef}
        role="img"
        aria-label={title}
        className="relative w-full min-w-0 overflow-x-auto select-none"
      >
        {loading ? (
          <div className="h-32">
            <ChartSkeleton kind="bars-horizontal" />
          </div>
        ) : (
          <>
            <svg width={svgWidth} height={svgHeight} className="block">
              {monthMarkers.map((marker) => (
                <text
                  key={`${marker.week}-${marker.label}`}
                  x={leftPad + marker.week * step}
                  y={12}
                  className="fill-muted-foreground text-3xs"
                >
                  {marker.label}
                </text>
              ))}

              {weekdays !== "none"
                ? WEEKDAYS.map((dayName, idx) =>
                    weekdays === "all" || idx % 2 === 1 ? (
                      <text
                        key={dayName}
                        x={leftPad - 6}
                        y={topPad + idx * step + cellSize * 0.78}
                        textAnchor="end"
                        className="fill-muted-foreground text-3xs"
                      >
                        {dayName}
                      </text>
                    ) : null,
                  )
                : null}

              {cells.map((cell) => (
                <rect
                  key={cell.key}
                  x={leftPad + cell.week * step}
                  y={topPad + cell.day * step}
                  width={cellSize}
                  height={cellSize}
                  rx={2.5}
                  fill={cell.level === 0 ? "currentColor" : color}
                  fillOpacity={OPACITY_STEPS[cell.level]}
                  className={
                    activeKey === cell.key
                      ? "cursor-pointer stroke-foreground"
                      : "cursor-pointer stroke-transparent"
                  }
                  strokeWidth={1}
                  onPointerEnter={() => setActiveKey(cell.key)}
                  onPointerLeave={() => setActiveKey(null)}
                />
              ))}
            </svg>
            <ChartTooltip state={tooltipState} />
          </>
        )}
      </div>

      {legend !== "none" || showExport ? (
        <div className="flex flex-wrap items-center justify-between gap-2 text-2xs text-muted-foreground">
          {legend === "swatches" ? (
            <div className="flex items-center gap-1.5">
              <span>
                <T>Less</T>
              </span>
              {OPACITY_STEPS.map((opacity) => (
                <span
                  key={opacity}
                  className="size-2.5 rounded-xs"
                  style={{
                    backgroundColor: opacity === OPACITY_STEPS[0] ? "currentColor" : color,
                    opacity,
                  }}
                />
              ))}
              <span>
                <T>More</T>
              </span>
            </div>
          ) : legend === "gradient" ? (
            <div className="flex items-center gap-2">
              <span>0</span>
              <span
                className="h-2 w-24 rounded-full"
                style={{
                  background: `linear-gradient(90deg, transparent, ${color})`,
                }}
              />
              <span>{formatValue(maxVal)}</span>
            </div>
          ) : (
            <span />
          )}
          {showExport ? (
            <ChartExportControls
              title={title}
              containerRef={containerRef}
              getCsv={() =>
                chartRowsToCsv(
                  [xLabel ?? x, valueLabel],
                  data.map((row) => [row[x], row[value]]),
                )
              }
            />
          ) : null}
        </div>
      ) : null}
    </figure>
  );
}
