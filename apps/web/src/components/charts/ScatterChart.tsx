import { useGT } from "gt-react";
import { useState } from "react";

import {
  axisValueFormat,
  chartRowsToCsv,
  formatValue as defaultFormatValue,
  numericCell,
} from "./chart-format";
import { useChartContainerSize, useSeriesController } from "./chart-palette";
import {
  ChartExportControls,
  ChartHeader,
  ChartSkeleton,
  ChartTooltip,
  showLegend,
  sidePlacement,
  type TooltipState,
} from "./chart-parts";
import { buildValueAxis, estimateLabelWidth, linearFit } from "./chart-scales";
import type { ChartRow, ChartSeries, ChartValueFormat } from "./chart-types";

export type ScatterInactive = "opacity" | "blur";

export type ScatterChartProps = Readonly<{
  data: readonly ChartRow[];
  x: string;
  y: string;
  xLabel?: string | undefined;
  yLabel?: string | undefined;
  group?: string | undefined;
  sizeKey?: string | undefined;
  series: readonly ChartSeries[];
  title: string;
  height?: number | undefined;
  aspectRatio?: string | undefined;
  legend?: boolean | undefined;
  loading?: boolean | undefined;
  trendLine?: boolean | undefined;
  inactive?: ScatterInactive | undefined;
  formatValue?: ChartValueFormat | undefined;
  formatX?: ChartValueFormat | undefined;
  showExport?: boolean | undefined;
}>;

export function ScatterChart(props: ScatterChartProps) {
  const {
    data,
    x,
    y,
    xLabel,
    yLabel,
    group,
    sizeKey,
    series: seriesInput,
    title,
    height,
    aspectRatio = "2 / 1",
    legend,
    loading = false,
    trendLine = false,
    inactive = "opacity",
    formatValue = defaultFormatValue,
    formatX = formatValue,
    showExport = false,
  } = props;

  const gt = useGT();
  const series = useSeriesController(seriesInput);
  const { containerRef, size } = useChartContainerSize(520, height ?? 240);
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  const visibleKeys = new Set(series.visible.map((entry) => entry.key));
  const colorByKey = new Map(series.all.map((entry) => [entry.key, entry.color]));
  const labelByKey = new Map(series.all.map((entry) => [entry.key, entry.label]));
  const fallbackKey = series.all[0]?.key ?? y;

  const points = data.flatMap((row, idx) => {
    const xv = numericCell(row[x]);
    const yv = numericCell(row[y]);
    if (xv === null || yv === null) return [];
    const groupKey =
      group && row[group] !== null && row[group] !== undefined ? String(row[group]) : fallbackKey;
    if (!visibleKeys.has(groupKey)) return [];
    const sv = sizeKey ? numericCell(row[sizeKey]) : null;
    return [
      {
        idx,
        x: xv,
        y: yv,
        size: sv,
        groupKey,
        color: colorByKey.get(groupKey) ?? series.all[0]?.color ?? "#3987e5",
        label: labelByKey.get(groupKey) ?? groupKey,
      },
    ];
  });

  const xValues = points.map((pt) => pt.x);
  const yValues = points.map((pt) => pt.y);
  const sizeValues = points.flatMap((pt) => (pt.size !== null ? [pt.size] : []));
  const maxSize = sizeValues.length > 0 ? Math.max(...sizeValues) : 1;
  const minSize = sizeValues.length > 0 ? Math.min(...sizeValues) : 0;

  const topPad = 14;
  const bottomPad = 28;
  const rightPad = 16;
  const prelimY = buildValueAxis(yValues, [100, 0], false);
  const yTickFmt = props.formatValue ?? axisValueFormat(prelimY.ticks);
  const leftPad = Math.max(38, estimateLabelWidth(prelimY.ticks.map(yTickFmt)) + 14);

  const plotW = Math.max(1, size.width - leftPad - rightPad);
  const plotH = Math.max(1, size.height - topPad - bottomPad);

  const xAxis = buildValueAxis(xValues, [0, plotW], false);
  const yAxis = buildValueAxis(yValues, [plotH, 0], false);
  const xTickFmt = props.formatX ?? axisValueFormat(xAxis.ticks);

  const fit = trendLine ? linearFit(points.map((pt) => ({ x: pt.x, y: pt.y }))) : null;
  const [xDomMin, xDomMax] = xAxis.scale.domain();

  const radiusFor = (sv: number | null): number => {
    if (sv === null || maxSize === minSize) return 4.5;
    return 3.5 + ((sv - minSize) / (maxSize - minSize)) * 8.5;
  };

  const activePoint = hoveredIdx !== null ? points.find((pt) => pt.idx === hoveredIdx) : undefined;
  const activePxX = activePoint ? leftPad + xAxis.scale(activePoint.x) : 0;
  const activePxY = activePoint ? topPad + yAxis.scale(activePoint.y) : 0;

  const tooltipState: TooltipState = {
    visible: activePoint !== undefined,
    x: activePxX,
    y: activePxY,
    width: size.width,
    placement: sidePlacement(activePxX, size.width),
    title: group && activePoint ? activePoint.label : title,
    rows: activePoint
      ? [
          { key: "x", label: xLabel ?? x, color: activePoint.color, value: formatX(activePoint.x) },
          { key: "y", label: yLabel ?? y, value: formatValue(activePoint.y) },
          ...(activePoint.size !== null
            ? [{ key: "size", label: sizeKey ?? gt`Size`, value: formatValue(activePoint.size) }]
            : []),
        ]
      : [],
  };

  return (
    <figure className="m-0 flex min-w-0 flex-col gap-2.5 text-foreground" aria-label={title}>
      <ChartHeader
        legend={showLegend({ legend, series: seriesInput })}
        series={series}
        exportControls={
          showExport ? (
            <ChartExportControls
              title={title}
              containerRef={containerRef}
              getCsv={() =>
                chartRowsToCsv(
                  [xLabel ?? x, yLabel ?? y, ...(group ? [group] : [])],
                  data.map((row) => [row[x], row[y], ...(group ? [row[group]] : [])]),
                )
              }
            />
          ) : undefined
        }
      />

      <div
        ref={containerRef}
        role="img"
        aria-label={title}
        className="relative w-full min-w-0 select-none"
        style={height !== undefined ? { height: `${height}px` } : { aspectRatio }}
      >
        {loading ? (
          <ChartSkeleton kind="trend" />
        ) : (
          <>
            <svg width={size.width} height={size.height} className="block overflow-visible">
              <g transform={`translate(${leftPad},${topPad})`}>
                {yAxis.ticks.map((tick) => {
                  const yPos = yAxis.scale(tick);
                  return (
                    <line
                      key={`yg-${tick}`}
                      x1={0}
                      x2={plotW}
                      y1={yPos}
                      y2={yPos}
                      className="stroke-border/55"
                      strokeDasharray="4 4"
                    />
                  );
                })}
                {xAxis.ticks.map((tick) => {
                  const xPos = xAxis.scale(tick);
                  return (
                    <line
                      key={`xg-${tick}`}
                      x1={xPos}
                      x2={xPos}
                      y1={0}
                      y2={plotH}
                      className="stroke-border/40"
                      strokeDasharray="4 4"
                    />
                  );
                })}

                {fit ? (
                  <line
                    x1={xAxis.scale(xDomMin)}
                    y1={yAxis.scale(fit.slope * xDomMin + fit.intercept)}
                    x2={xAxis.scale(xDomMax)}
                    y2={yAxis.scale(fit.slope * xDomMax + fit.intercept)}
                    className="stroke-muted-foreground"
                    strokeWidth={1.5}
                    strokeDasharray="6 4"
                  />
                ) : null}

                {points.map((pt) => {
                  const cx = xAxis.scale(pt.x);
                  const cy = yAxis.scale(pt.y);
                  const isActive = hoveredIdx === pt.idx;
                  const dimmed = series.isDimmed(pt.groupKey) || (hoveredIdx !== null && !isActive);
                  return (
                    <circle
                      key={pt.idx}
                      cx={cx}
                      cy={cy}
                      r={isActive ? radiusFor(pt.size) + 2 : radiusFor(pt.size)}
                      fill={pt.color}
                      fillOpacity={dimmed ? 0.2 : 0.85}
                      className="cursor-pointer stroke-background transition-all duration-150"
                      style={dimmed && inactive === "blur" ? { filter: "blur(1.5px)" } : undefined}
                      strokeWidth={1.5}
                      onPointerEnter={() => setHoveredIdx(pt.idx)}
                      onPointerLeave={() => setHoveredIdx(null)}
                    />
                  );
                })}

                {yAxis.ticks.map((tick) => (
                  <text
                    key={`yl-${tick}`}
                    x={-8}
                    y={yAxis.scale(tick) + 3.5}
                    textAnchor="end"
                    className="fill-muted-foreground text-2xs tabular-nums"
                  >
                    {yTickFmt(tick)}
                  </text>
                ))}
                {xAxis.ticks.map((tick) => (
                  <text
                    key={`xl-${tick}`}
                    x={xAxis.scale(tick)}
                    y={plotH + 18}
                    textAnchor="middle"
                    className="fill-muted-foreground text-2xs tabular-nums"
                  >
                    {xTickFmt(tick)}
                  </text>
                ))}
              </g>
            </svg>
            <ChartTooltip state={tooltipState} />
          </>
        )}
      </div>
    </figure>
  );
}
