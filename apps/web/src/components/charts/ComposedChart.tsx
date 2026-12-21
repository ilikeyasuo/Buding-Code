import { useId } from "react";

import {
  axisValueFormat,
  chartFrameToCsv,
  formatValue as defaultFormatValue,
  numericCell,
} from "./chart-format";
import { buildAreaPath, buildLinePath, type CurvePoint } from "./chart-math";
import { useChartContainerSize, useChartSync, useSeriesController } from "./chart-palette";
import {
  ChartDataTable,
  ChartExportControls,
  ChartHeader,
  ChartSkeleton,
  ChartTooltip,
  makeRowTitleFormatter,
  showLegend,
  sidePlacement,
  type TooltipRow,
  type TooltipState,
} from "./chart-parts";
import { buildValueAxis, estimateLabelWidth, seriesValues } from "./chart-scales";
import type { ChartCurve, ChartFrameProps, ChartSeries } from "./chart-types";

export type ComposedKind = "bar" | "line" | "area";

export type ComposedSeries = ChartSeries & Readonly<{ kind: ComposedKind }>;

export type ComposedChartProps = Omit<ChartFrameProps, "series"> &
  Readonly<{
    series: readonly ComposedSeries[];
    curve?: ChartCurve | undefined;
    showExport?: boolean | undefined;
  }>;

export function ComposedChart(props: ComposedChartProps) {
  const {
    data,
    x,
    xLabel,
    series: seriesInput,
    title,
    height,
    aspectRatio = "2 / 1",
    legend,
    loading = false,
    valueAxis = true,
    syncId,
    formatValue = defaultFormatValue,
    formatX,
    curve = "monotone",
    showExport = false,
  } = props;

  const gradPrefix = useId();
  const series = useSeriesController(seriesInput);
  const { containerRef, size } = useChartContainerSize(520, height ?? 240);
  const { syncedIndex, publishIndex } = useChartSync(syncId);

  const kindByKey = new Map(seriesInput.map((entry) => [entry.key, entry.kind]));
  const barSeries = series.visible.filter((entry) => kindByKey.get(entry.key) === "bar");
  const trendSeries = series.visible.filter((entry) => kindByKey.get(entry.key) !== "bar");

  const count = data.length;
  const rowTitle = makeRowTitleFormatter(data, x, formatX);
  const labels = data.map(rowTitle);
  const allValues = seriesValues(data, series.visible);

  const topPad = 14;
  const bottomPad = 28;
  const rightPad = 14;
  const prelim = buildValueAxis(allValues, [100, 0], true);
  const tickFmt = props.formatValue ?? axisValueFormat(prelim.ticks);
  const leftPad = valueAxis ? Math.max(36, estimateLabelWidth(prelim.ticks.map(tickFmt)) + 14) : 12;

  const plotWidth = Math.max(1, size.width - leftPad - rightPad);
  const plotHeight = Math.max(1, size.height - topPad - bottomPad);
  const yAxis = buildValueAxis(allValues, [plotHeight, 0], true);
  const zeroY = Math.min(plotHeight, Math.max(0, yAxis.scale(0)));

  const bandSpan = count > 0 ? plotWidth / count : 0;
  const centers = data.map((_, idx) => (idx + 0.5) * bandSpan);
  const groupInset = Math.min(10, bandSpan * 0.2);
  const barWidth =
    barSeries.length > 0
      ? Math.max(
          3,
          (bandSpan - groupInset * 2 - Math.max(0, barSeries.length - 1) * 3) / barSeries.length,
        )
      : 0;

  const activeIdx =
    syncedIndex !== null && syncedIndex >= 0 && syncedIndex < count ? syncedIndex : null;
  const activeRow = activeIdx !== null ? data[activeIdx] : undefined;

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

  const anchorX = activeIdx !== null ? leftPad + (centers[activeIdx] ?? 0) : 0;
  const tooltipState: TooltipState = {
    visible: activeIdx !== null && tooltipRows.length > 0,
    x: anchorX,
    y: topPad + plotHeight * 0.35,
    width: size.width,
    placement: sidePlacement(anchorX, size.width),
    title: activeIdx !== null ? (labels[activeIdx] ?? "") : "",
    rows: tooltipRows,
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (count === 0) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const localX = event.clientX - rect.left - leftPad;
    if (localX < 0 || localX > plotWidth) {
      publishIndex(null);
      return;
    }
    publishIndex(Math.min(count - 1, Math.max(0, Math.floor(localX / Math.max(1, bandSpan)))));
  };

  const labelStride = Math.max(
    1,
    Math.ceil((estimateLabelWidth(labels) + 16) / Math.max(24, bandSpan)),
  );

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
        tabIndex={0}
        role="img"
        aria-label={title}
        className="relative w-full min-w-0 cursor-crosshair select-none rounded-md outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
        style={height !== undefined ? { height: `${height}px` } : { aspectRatio }}
        onPointerMove={handlePointerMove}
        onPointerLeave={() => publishIndex(null)}
      >
        {loading ? (
          <ChartSkeleton kind="trend" />
        ) : (
          <>
            <svg width={size.width} height={size.height} className="block overflow-visible">
              <defs>
                {trendSeries.map((entry) => (
                  <linearGradient
                    key={entry.key}
                    id={`${gradPrefix}-${entry.index}`}
                    x1="0"
                    y1="0"
                    x2="0"
                    y2="1"
                  >
                    <stop offset="0%" stopColor={entry.color} stopOpacity={0.28} />
                    <stop offset="100%" stopColor={entry.color} stopOpacity={0.02} />
                  </linearGradient>
                ))}
              </defs>

              <g transform={`translate(${leftPad},${topPad})`}>
                {yAxis.ticks.map((tick) => {
                  const yPos = yAxis.scale(tick);
                  return (
                    <line
                      key={tick}
                      x1={0}
                      x2={plotWidth}
                      y1={yPos}
                      y2={yPos}
                      className={tick === 0 ? "stroke-border" : "stroke-border/55"}
                      strokeDasharray={tick === 0 ? undefined : "4 4"}
                    />
                  );
                })}

                {activeIdx !== null ? (
                  <rect
                    x={activeIdx * bandSpan}
                    y={0}
                    width={bandSpan}
                    height={plotHeight}
                    className="fill-foreground/5"
                  />
                ) : null}

                {data.map((row, rowIdx) =>
                  barSeries.map((entry, sIdx) => {
                    const val = numericCell(row[entry.key]);
                    if (val === null) return null;
                    const y1 = yAxis.scale(val);
                    const rx = rowIdx * bandSpan + groupInset + sIdx * (barWidth + 3);
                    const ry = Math.min(zeroY, y1);
                    const rh = Math.max(1, Math.abs(zeroY - y1));
                    return (
                      <rect
                        key={`${rowIdx}-${entry.key}`}
                        x={rx}
                        y={ry}
                        width={barWidth}
                        height={rh}
                        rx={Math.min(4, barWidth / 2)}
                        fill={entry.color}
                        opacity={series.isDimmed(entry.key) ? 0.25 : 0.88}
                      />
                    );
                  }),
                )}

                {trendSeries.map((entry) => {
                  const kind = kindByKey.get(entry.key);
                  const pts: CurvePoint[] = data.map((row, idx) => {
                    const val = numericCell(row[entry.key]);
                    return { x: centers[idx] ?? 0, y: val === null ? null : yAxis.scale(val) };
                  });
                  const lineD = buildLinePath(pts, curve);
                  const areaD = kind === "area" ? buildAreaPath(pts, zeroY, curve) : "";
                  const activePt = activeIdx !== null ? pts[activeIdx] : undefined;
                  return (
                    <g key={entry.key} opacity={series.isDimmed(entry.key) ? 0.25 : 1}>
                      {areaD ? (
                        <path d={areaD} fill={`url(#${gradPrefix}-${entry.index})`} />
                      ) : null}
                      {lineD ? (
                        <path
                          d={lineD}
                          fill="none"
                          stroke={entry.color}
                          strokeWidth={2}
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                      ) : null}
                      {activePt && activePt.y !== null ? (
                        <circle
                          cx={activePt.x}
                          cy={activePt.y}
                          r={3.5}
                          fill={entry.color}
                          className="stroke-background"
                          strokeWidth={2}
                        />
                      ) : null}
                    </g>
                  );
                })}

                {valueAxis
                  ? yAxis.ticks.map((tick) => (
                      <text
                        key={`yl-${tick}`}
                        x={-8}
                        y={yAxis.scale(tick) + 3.5}
                        textAnchor="end"
                        className="fill-muted-foreground text-2xs tabular-nums"
                      >
                        {tickFmt(tick)}
                      </text>
                    ))
                  : null}

                {labels.map((label, idx) =>
                  idx % labelStride === 0 ? (
                    <text
                      key={`xl-${label}-${centers[idx] ?? 0}`}
                      x={centers[idx] ?? 0}
                      y={plotHeight + 18}
                      textAnchor="middle"
                      className="fill-muted-foreground text-2xs"
                    >
                      {label.length > 14 ? `${label.slice(0, 13)}…` : label}
                    </text>
                  ) : null,
                )}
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
