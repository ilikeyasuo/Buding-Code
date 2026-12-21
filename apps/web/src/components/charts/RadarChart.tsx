import { useState } from "react";

import { chartFrameToCsv, formatValue as defaultFormatValue, numericCell } from "./chart-format";
import { polar } from "./chart-math";
import { useChartContainerSize, useSeriesController } from "./chart-palette";
import {
  ChartDataTable,
  ChartExportControls,
  ChartHeader,
  ChartSkeleton,
  ChartTooltip,
  makeRowTitleFormatter,
  showLegend,
  type TooltipRow,
  type TooltipState,
} from "./chart-parts";
import { seriesValues } from "./chart-scales";
import type { ChartFrameProps } from "./chart-types";

export type RadarChartProps = ChartFrameProps &
  Readonly<{
    max?: number | undefined;
    levels?: number | undefined;
    showExport?: boolean | undefined;
  }>;

const TAU = Math.PI * 2;

export function RadarChart(props: RadarChartProps) {
  const {
    data,
    x,
    xLabel,
    series: seriesInput,
    title,
    height = 260,
    legend,
    loading = false,
    formatValue = defaultFormatValue,
    formatX,
    max,
    levels = 5,
    showExport = false,
  } = props;

  const series = useSeriesController(seriesInput);
  const { containerRef, size } = useChartContainerSize(480, height);
  const [activeAxis, setActiveAxis] = useState<number | null>(null);

  const count = data.length;
  const rowTitle = makeRowTitleFormatter(data, x, formatX);
  const labels = data.map(rowTitle);
  const rawMax = Math.max(0, ...seriesValues(data, series.visible));
  const domainMax = max ?? (rawMax > 0 ? rawMax : 100);

  const cx = size.width / 2;
  const cy = height / 2;
  const radius = Math.max(36, Math.min(size.width, height) / 2 - 36);

  const angleFor = (idx: number) => (count > 0 ? (idx / count) * TAU : 0);

  const levelPolygons = Array.from({ length: levels }, (_, lvlIdx) => {
    const share = (lvlIdx + 1) / levels;
    const r = radius * share;
    const pts = Array.from({ length: count }, (_, axisIdx) => {
      const pt = polar(angleFor(axisIdx), r);
      return `${pt.x},${pt.y}`;
    }).join(" ");
    return { share, r, pts };
  });

  const activeRow = activeAxis !== null ? data[activeAxis] : undefined;
  const tooltipRows: TooltipRow[] =
    activeRow !== undefined
      ? series.visible.flatMap((entry) => {
          const val = numericCell(activeRow[entry.key]);
          if (val === null) return [];
          return [
            { key: entry.key, label: entry.label, color: entry.color, value: formatValue(val) },
          ];
        })
      : [];

  const activePos =
    activeAxis !== null ? polar(angleFor(activeAxis), radius * 0.7) : { x: 0, y: 0 };
  const tooltipState: TooltipState = {
    visible: activeAxis !== null && tooltipRows.length > 0,
    x: cx + activePos.x,
    y: cy + activePos.y,
    width: size.width,
    placement: activePos.x >= 0 ? "right" : "left",
    title: activeAxis !== null ? (labels[activeAxis] ?? "") : "",
    rows: tooltipRows,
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
              getCsv={() => chartFrameToCsv(data, x, xLabel ?? x, seriesInput)}
            />
          ) : undefined
        }
      />

      <div
        ref={containerRef}
        role="img"
        aria-label={title}
        className="relative w-full min-w-0 select-none"
        style={{ height: `${height}px` }}
      >
        {loading ? (
          <ChartSkeleton kind="ring" />
        ) : (
          <>
            <svg width={size.width} height={height} className="block overflow-visible">
              <g transform={`translate(${cx},${cy})`}>
                {levelPolygons.map((lvl) => (
                  <polygon
                    key={lvl.share}
                    points={lvl.pts}
                    fill="none"
                    className="stroke-border/60"
                    strokeWidth={1}
                  />
                ))}

                {labels.map((label, idx) => {
                  const end = polar(angleFor(idx), radius);
                  const lbl = polar(angleFor(idx), radius + 16);
                  const anchor = Math.abs(lbl.x) < 6 ? "middle" : lbl.x > 0 ? "start" : "end";
                  return (
                    <g key={`axis-${label}-${angleFor(idx)}`}>
                      <line
                        x1={0}
                        y1={0}
                        x2={end.x}
                        y2={end.y}
                        className={activeAxis === idx ? "stroke-foreground/60" : "stroke-border/60"}
                        strokeWidth={1}
                      />
                      <text
                        x={lbl.x}
                        y={lbl.y + 3.5}
                        textAnchor={anchor}
                        className="cursor-pointer fill-muted-foreground text-2xs"
                        onPointerEnter={() => setActiveAxis(idx)}
                        onPointerLeave={() => setActiveAxis(null)}
                      >
                        {label}
                      </text>
                    </g>
                  );
                })}

                {series.visible.map((entry) => {
                  const pts = data.map((row, idx) => {
                    const val = numericCell(row[entry.key]) ?? 0;
                    const r = Math.min(1, Math.max(0, val / domainMax)) * radius;
                    return polar(angleFor(idx), r);
                  });
                  const poly = pts.map((pt) => `${pt.x},${pt.y}`).join(" ");
                  const dimmed = series.isDimmed(entry.key);
                  return (
                    <g
                      key={entry.key}
                      opacity={dimmed ? 0.2 : 1}
                      className="transition-opacity duration-150"
                    >
                      <polygon
                        points={poly}
                        fill={entry.color}
                        fillOpacity={0.18}
                        stroke={entry.color}
                        strokeWidth={2}
                      />
                      {pts.map((pt, idx) => (
                        <circle
                          key={`pt-${entry.key}-${labels[idx] ?? ""}-${pt.x}`}
                          cx={pt.x}
                          cy={pt.y}
                          r={activeAxis === idx ? 4.5 : 3}
                          fill={entry.color}
                          className="cursor-pointer stroke-background"
                          strokeWidth={1.5}
                          onPointerEnter={() => setActiveAxis(idx)}
                          onPointerLeave={() => setActiveAxis(null)}
                        />
                      ))}
                    </g>
                  );
                })}
              </g>
            </svg>
            <ChartTooltip state={tooltipState} />
          </>
        )}
      </div>

      <ChartDataTable
        data={data}
        x={x}
        xLabel={xLabel}
        series={seriesInput}
        title={title}
        formatValue={formatValue}
        formatX={formatX}
      />
    </figure>
  );
}
