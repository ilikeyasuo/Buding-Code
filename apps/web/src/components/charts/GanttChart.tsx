import { useGT } from "gt-react";
import { useState } from "react";

import { chartRowsToCsv, formatX } from "./chart-format";
import { paletteColor, useChartContainerSize, useSeriesController } from "./chart-palette";
import {
  ChartExportControls,
  ChartHeader,
  ChartSkeleton,
  ChartTooltip,
  sidePlacement,
  type TooltipState,
} from "./chart-parts";
import type { ChartSeries, ChartX } from "./chart-types";
import {
  GANTT_SCALES,
  ganttAddDays,
  ganttDate,
  ganttDayValue,
  ganttExtent,
  ganttIsWeekend,
  ganttLinkGeometry,
  ganttRows,
  ganttStartOfDay,
  ganttTierTicks,
  type GanttScale,
  type GanttTask,
} from "./gantt-math";

export type { GanttDependencyInput, GanttScale, GanttSegmentInput, GanttTask } from "./gantt-math";

export type GanttLinkStyle = "solid" | "dashed" | "none";

export type GanttDeadline = Readonly<{ date: ChartX; label?: string }>;

export type GanttChartProps = Readonly<{
  tasks: readonly GanttTask[];
  groups?: readonly ChartSeries[] | undefined;
  title: string;
  labelTitle?: string | undefined;
  scale?: GanttScale | undefined;
  focus?: Date | undefined;
  deadlines?: readonly GanttDeadline[] | undefined;
  linkStyle?: GanttLinkStyle | undefined;
  legend?: boolean | undefined;
  loading?: boolean | undefined;
  showExport?: boolean | undefined;
}>;

const ROW_HEIGHT = 32;
const HEADER_HEIGHT = 34;
const BAR_HEIGHT = 18;
const DAY_FMT = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
const MONTH_FMT = new Intl.DateTimeFormat(undefined, { month: "short", year: "2-digit" });

export function GanttChart(props: GanttChartProps) {
  const gt = useGT();
  const {
    tasks,
    groups = [],
    title,
    labelTitle: labelTitleProp,
    scale: initialScale = "week",
    focus,
    deadlines = [],
    linkStyle = "solid",
    legend,
    loading = false,
    showExport = false,
  } = props;
  const labelTitle = labelTitleProp ?? gt`Task`;

  const [scale, setScale] = useState<GanttScale>(initialScale);
  const [hoveredTaskId, setHoveredTaskId] = useState<string | null>(null);
  const [mountNow] = useState(() => new Date());
  const series = useSeriesController(groups);
  const { containerRef, size } = useChartContainerSize(560, 260);

  const today = ganttStartOfDay(focus ?? mountNow);
  const rows = ganttRows(tasks, today);

  const deadlineDays = deadlines.flatMap((dl) => {
    const parsed = ganttDate(dl.date);
    return parsed ? [{ day: ganttDayValue(today, parsed), label: dl.label, date: parsed }] : [];
  });

  const extent = ganttExtent(
    rows,
    deadlineDays.map((dl) => dl.day),
  );
  const padDays = scale === "day" ? 1 : scale === "week" ? 2 : 5;
  const rangeStart = (extent?.start ?? 0) - padDays;
  const rangeEnd = Math.max(
    rangeStart + (scale === "day" ? 7 : scale === "week" ? 14 : 30),
    (extent?.end ?? 7) + padDays,
  );
  const totalDays = Math.max(1, rangeEnd - rangeStart);

  const labelColWidth = Math.min(180, Math.max(110, Math.round(size.width * 0.28)));
  const timelineWidth = Math.max(180, size.width - labelColWidth);
  const svgHeight = HEADER_HEIGHT + Math.max(1, rows.length) * ROW_HEIGHT + 8;

  const xOfDay = (day: number) => ((day - rangeStart) / totalDays) * timelineWidth;
  const startDate = ganttAddDays(today, Math.floor(rangeStart));
  const endDate = ganttAddDays(today, Math.ceil(rangeEnd));
  const ticks = ganttTierTicks(scale, startDate, endDate);
  const dayTicks = scale === "day" ? ganttTierTicks("day", startDate, endDate) : [];

  const colorByGroup = new Map(series.all.map((entry) => [entry.key, entry.color]));
  const rowById = new Map(rows.map((row) => [row.id, row]));

  const todayOffset = ganttDayValue(today, mountNow);
  const showToday = todayOffset >= rangeStart && todayOffset <= rangeEnd;

  const activeRow = hoveredTaskId ? rowById.get(hoveredTaskId) : undefined;
  const tooltipX =
    activeRow && activeRow.from !== null && activeRow.to !== null
      ? labelColWidth + xOfDay((activeRow.from + activeRow.to) / 2)
      : labelColWidth + 40;
  const tooltipY = activeRow ? HEADER_HEIGHT + (activeRow.index + 0.5) * ROW_HEIGHT : HEADER_HEIGHT;

  const tooltipState: TooltipState = {
    visible: activeRow !== undefined,
    x: tooltipX,
    y: tooltipY,
    width: size.width,
    placement: sidePlacement(tooltipX, size.width),
    title: activeRow?.name ?? "",
    rows: activeRow
      ? [
          ...(activeRow.segments[0]
            ? [
                {
                  key: "dates",
                  label: gt`Dates`,
                  value: `${formatX(activeRow.segments[0].start)} – ${formatX(activeRow.segments.at(-1)!.end)}`,
                },
              ]
            : []),
          ...(activeRow.group ? [{ key: "group", label: gt`Group`, value: activeRow.group }] : []),
          ...(activeRow.progress !== undefined
            ? [
                {
                  key: "progress",
                  label: gt`Progress`,
                  value: `${Math.round(activeRow.progress * 100)}%`,
                },
              ]
            : []),
        ]
      : [],
  };

  return (
    <figure className="m-0 flex min-w-0 flex-col gap-2 text-foreground" aria-label={title}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <ChartHeader legend={legend ?? groups.length > 0} series={series} />
        <div className="flex items-center gap-1">
          <div className="inline-flex rounded-md border border-border/70 bg-muted/30 p-0.5 text-2xs">
            {GANTT_SCALES.map((option) => (
              <button
                key={option}
                type="button"
                aria-pressed={scale === option}
                className={
                  scale === option
                    ? "rounded px-2 py-0.5 font-medium capitalize text-foreground bg-background shadow-2xs"
                    : "rounded px-2 py-0.5 capitalize text-muted-foreground hover:text-foreground"
                }
                onClick={() => setScale(option)}
              >
                {option}
              </button>
            ))}
          </div>
          {showExport ? (
            <ChartExportControls
              title={title}
              containerRef={containerRef}
              getCsv={() =>
                chartRowsToCsv(
                  [labelTitle, "Start", "End", "Group", "Progress"],
                  rows.map((row) => [
                    row.name,
                    row.segments[0]?.start.toISOString().slice(0, 10) ?? "",
                    row.segments.at(-1)?.end.toISOString().slice(0, 10) ?? "",
                    row.group ?? "",
                    row.progress !== undefined ? `${Math.round(row.progress * 100)}%` : "",
                  ]),
                )
              }
            />
          ) : null}
        </div>
      </div>

      <div
        ref={containerRef}
        role="img"
        aria-label={title}
        className="relative w-full min-w-0 overflow-x-auto rounded-lg border border-border/60 bg-background/50 select-none"
      >
        {loading ? (
          <div className="h-44 p-3">
            <ChartSkeleton kind="bars-horizontal" />
          </div>
        ) : (
          <>
            <svg width={labelColWidth + timelineWidth} height={svgHeight} className="block">
              <rect
                x={0}
                y={0}
                width={labelColWidth + timelineWidth}
                height={HEADER_HEIGHT}
                className="fill-muted/35"
              />
              <line
                x1={0}
                x2={labelColWidth + timelineWidth}
                y1={HEADER_HEIGHT}
                y2={HEADER_HEIGHT}
                className="stroke-border/70"
              />
              <line
                x1={labelColWidth}
                x2={labelColWidth}
                y1={0}
                y2={svgHeight}
                className="stroke-border/70"
              />
              <text
                x={10}
                y={HEADER_HEIGHT / 2 + 4}
                className="fill-muted-foreground text-2xs font-medium"
              >
                {labelTitle}
              </text>

              <g transform={`translate(${labelColWidth},0)`}>
                {dayTicks.map((day) => {
                  if (!ganttIsWeekend(day)) return null;
                  const dVal = ganttDayValue(today, day);
                  return (
                    <rect
                      key={`wknd-${day.getTime()}`}
                      x={xOfDay(dVal)}
                      y={HEADER_HEIGHT}
                      width={Math.max(1, xOfDay(dVal + 1) - xOfDay(dVal))}
                      height={svgHeight - HEADER_HEIGHT}
                      className="fill-muted/25"
                    />
                  );
                })}

                {ticks.map((tick) => {
                  const xPos = xOfDay(ganttDayValue(today, tick));
                  return (
                    <g key={`tick-${tick.getTime()}`}>
                      <line
                        x1={xPos}
                        x2={xPos}
                        y1={HEADER_HEIGHT}
                        y2={svgHeight}
                        className="stroke-border/45"
                        strokeDasharray="3 3"
                      />
                      <text
                        x={xPos + 4}
                        y={HEADER_HEIGHT / 2 + 4}
                        className="fill-muted-foreground text-3xs tabular-nums"
                      >
                        {scale === "month" ? MONTH_FMT.format(tick) : DAY_FMT.format(tick)}
                      </text>
                    </g>
                  );
                })}

                {showToday ? (
                  <line
                    x1={xOfDay(todayOffset)}
                    x2={xOfDay(todayOffset)}
                    y1={HEADER_HEIGHT}
                    y2={svgHeight}
                    className="stroke-primary"
                    strokeWidth={1.5}
                  />
                ) : null}

                {deadlineDays.map((dl) => {
                  const xPos = xOfDay(dl.day);
                  return (
                    <g key={`dl-${dl.date.getTime()}-${dl.label ?? ""}`}>
                      <line
                        x1={xPos}
                        x2={xPos}
                        y1={HEADER_HEIGHT}
                        y2={svgHeight}
                        className="stroke-destructive/80"
                        strokeDasharray="4 3"
                      />
                      {dl.label ? (
                        <text
                          x={xPos + 3}
                          y={HEADER_HEIGHT + 11}
                          className="fill-destructive text-3xs font-medium"
                        >
                          {dl.label}
                        </text>
                      ) : null}
                    </g>
                  );
                })}

                {linkStyle !== "none"
                  ? rows.flatMap((row) =>
                      row.dependencies.flatMap((dep) => {
                        const target = rowById.get(dep.id);
                        if (
                          !target ||
                          target.to === null ||
                          row.from === null ||
                          target.from === null ||
                          row.to === null
                        ) {
                          return [];
                        }
                        const x0 = xOfDay(dep.type.startsWith("F") ? target.to : target.from);
                        const y0 = HEADER_HEIGHT + (target.index + 0.5) * ROW_HEIGHT;
                        const x1 = xOfDay(dep.type.endsWith("S") ? row.from : row.to);
                        const y1 = HEADER_HEIGHT + (row.index + 0.5) * ROW_HEIGHT;
                        const geom = ganttLinkGeometry(
                          { x0, y0, x1, y1, type: dep.type },
                          ROW_HEIGHT,
                          BAR_HEIGHT / 2,
                        );
                        return (
                          <g key={`${target.id}-${row.id}`}>
                            <path
                              d={geom.d}
                              fill="none"
                              className="stroke-muted-foreground/70"
                              strokeWidth={1.25}
                              strokeDasharray={linkStyle === "dashed" ? "4 3" : undefined}
                            />
                            <path d={geom.arrow} className="fill-muted-foreground/70" />
                          </g>
                        );
                      }),
                    )
                  : null}
              </g>

              {rows.map((row) => {
                const rowTop = HEADER_HEIGHT + row.index * ROW_HEIGHT;
                const barY = rowTop + (ROW_HEIGHT - BAR_HEIGHT) / 2;
                const hidden = row.group ? series.isHidden(row.group) : false;
                const dimmed = row.group ? series.isDimmed(row.group) : false;
                const fill =
                  (row.group ? colorByGroup.get(row.group) : undefined) ?? paletteColor(row.index);
                return (
                  <g
                    key={row.id}
                    opacity={hidden ? 0.15 : dimmed ? 0.35 : 1}
                    className="cursor-pointer transition-opacity duration-150"
                    onPointerEnter={() => setHoveredTaskId(row.id)}
                    onPointerLeave={() => setHoveredTaskId(null)}
                  >
                    <line
                      x1={0}
                      x2={labelColWidth + timelineWidth}
                      y1={rowTop + ROW_HEIGHT}
                      y2={rowTop + ROW_HEIGHT}
                      className="stroke-border/40"
                    />
                    <text
                      x={10}
                      y={rowTop + ROW_HEIGHT / 2 + 4}
                      className="fill-foreground text-xs"
                    >
                      {row.name.length > 22 ? `${row.name.slice(0, 21)}…` : row.name}
                    </text>

                    <g transform={`translate(${labelColWidth},0)`}>
                      {row.segments.map((segment) => {
                        const segX = xOfDay(segment.from);
                        const segW = Math.max(6, xOfDay(segment.to) - segX);
                        const segColor =
                          (segment.group ? colorByGroup.get(segment.group) : undefined) ?? fill;
                        return (
                          <g key={segment.key}>
                            <rect
                              x={segX}
                              y={barY}
                              width={segW}
                              height={BAR_HEIGHT}
                              rx={4}
                              fill={segColor}
                              fillOpacity={segment.progress !== undefined ? 0.35 : 0.88}
                            />
                            {segment.progress !== undefined && segment.progress > 0 ? (
                              <rect
                                x={segX}
                                y={barY}
                                width={Math.max(4, segW * segment.progress)}
                                height={BAR_HEIGHT}
                                rx={4}
                                fill={segColor}
                              />
                            ) : null}
                          </g>
                        );
                      })}
                    </g>
                  </g>
                );
              })}
            </svg>
            <ChartTooltip state={tooltipState} />
          </>
        )}
      </div>
    </figure>
  );
}
