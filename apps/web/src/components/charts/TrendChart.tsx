import { useId, useState } from "react";

import {
  axisValueFormat,
  chartFrameToCsv,
  formatValue as defaultFormatValue,
  numericCell,
} from "./chart-format";
import { buildAreaPath, buildLinePath, type CurvePoint } from "./chart-math";
import { useChartContainerSize, useChartSync, useSeriesController } from "./chart-palette";
import {
  ChartBrush,
  ChartDataTable,
  ChartExportControls,
  ChartHeader,
  ChartSkeleton,
  ChartTooltip,
  makeRowTitleFormatter,
  showLegend,
  sidePlacement,
  type TooltipNote,
  type TooltipRow,
  type TooltipState,
} from "./chart-parts";
import {
  buildValueAxis,
  buildXAxis,
  estimateLabelWidth,
  linearFit,
  nearestIndex,
  nearestRow,
  referenceValues,
  seriesValues,
  xCell,
  xPosition,
} from "./chart-scales";
import type {
  ChartCurve,
  ChartEndMarker,
  ChartForecast,
  ChartFrameProps,
  ChartMarker,
  ChartReferenceArea,
  ChartReferenceLine,
  ChartTrendLine,
  RowWindow,
} from "./chart-types";

export type TrendChartProps = ChartFrameProps &
  Readonly<{
    curve?: ChartCurve | undefined;
    includeZero?: boolean | undefined;
    endMarker?: ChartEndMarker | undefined;
    brush?: boolean | undefined;
    referenceLines?: readonly ChartReferenceLine[] | undefined;
    referenceAreas?: readonly ChartReferenceArea[] | undefined;
    markers?: readonly ChartMarker[] | undefined;
    forecast?: ChartForecast | undefined;
    trendLine?: ChartTrendLine | undefined;
    showExport?: boolean | undefined;
  }>;

export function TrendChart(props: TrendChartProps & Readonly<{ variant: "line" | "area" }>) {
  const {
    data,
    x,
    xLabel,
    series: seriesInput,
    title,
    variant,
    height,
    aspectRatio = "2 / 1",
    legend,
    loading = false,
    valueAxis = true,
    syncId,
    formatValue = defaultFormatValue,
    formatX,
    curve = "monotone",
    includeZero: includeZeroProp,
    endMarker,
    brush = false,
    referenceLines,
    referenceAreas,
    markers,
    forecast,
    trendLine,
    showExport = false,
  } = props;
  const includeZero = includeZeroProp ?? variant === "area";

  const clipId = useId();
  const series = useSeriesController(seriesInput);
  const { containerRef, size } = useChartContainerSize(520, height ?? 240);
  const { syncedIndex, publishIndex } = useChartSync(syncId);
  const [windowRange, setWindowRange] = useState<RowWindow | null>(null);

  const count = data.length;
  const effectiveWindow: RowWindow =
    windowRange && count > 1
      ? {
          start: Math.max(0, Math.min(count - 2, windowRange.start)),
          end: Math.max(1, Math.min(count - 1, windowRange.end)),
        }
      : { start: 0, end: Math.max(0, count - 1) };
  const isZoomed =
    windowRange !== null && (effectiveWindow.start > 0 || effectiveWindow.end < count - 1);

  const visibleRows = data.slice(effectiveWindow.start, effectiveWindow.end + 1);
  const allValues = [
    ...seriesValues(visibleRows, series.visible),
    ...referenceValues(referenceLines, referenceAreas),
  ];

  const topPad = markers && markers.length > 0 ? 28 : 14;
  const bottomPad = 26;
  const rightPad = endMarker === "value" ? 56 : 14;
  const preliminaryAxis = buildValueAxis(
    allValues,
    [Math.max(40, size.height - topPad - bottomPad), 0],
    includeZero,
  );
  const yTickFormat = props.formatValue ?? axisValueFormat(preliminaryAxis.ticks);
  const leftPad = valueAxis
    ? Math.max(36, estimateLabelWidth(preliminaryAxis.ticks.map(yTickFormat)) + 14)
    : 12;

  const plotWidth = Math.max(1, size.width - leftPad - rightPad);
  const plotHeight = Math.max(1, size.height - topPad - bottomPad);

  const xAxis = buildXAxis(data, x, plotWidth, formatX, effectiveWindow);
  const yAxis = buildValueAxis(allValues, [plotHeight, 0], includeZero);
  const baselineY = Math.min(plotHeight, Math.max(0, yAxis.scale(0)));
  const xValues = data.map((row) => xCell(row, x));
  const rowTitle = makeRowTitleFormatter(data, x, formatX);

  const forecastIdx = forecast ? nearestRow(xValues, forecast.from) : null;

  const seriesPaths = series.visible.map((entry) => {
    const points: CurvePoint[] = data.map((row, idx) => {
      const value = numericCell(row[entry.key]);
      return {
        x: xAxis.positions[idx] ?? 0,
        y: value === null ? null : yAxis.scale(value),
      };
    });
    const actualPoints =
      forecastIdx !== null && forecastIdx > 0 ? points.slice(0, forecastIdx + 1) : points;
    const forecastPoints =
      forecastIdx !== null && forecastIdx < points.length - 1 ? points.slice(forecastIdx) : [];
    const lastDefinedIdx = points.findLastIndex((pt) => pt.y !== null);
    const lastValue = lastDefinedIdx >= 0 ? numericCell(data[lastDefinedIdx]?.[entry.key]) : null;
    const lastPoint = lastDefinedIdx >= 0 ? points[lastDefinedIdx] : undefined;

    const showTrend =
      trendLine === true || (Array.isArray(trendLine) && trendLine.includes(entry.key));
    const fitPoints = showTrend
      ? points.flatMap((pt) => (pt.y === null ? [] : [{ x: pt.x, y: pt.y }]))
      : [];
    const fit = fitPoints.length >= 2 ? linearFit(fitPoints) : null;

    return {
      entry,
      points,
      lineD: buildLinePath(actualPoints, curve),
      areaD: variant === "area" ? buildAreaPath(actualPoints, baselineY, curve) : "",
      forecastLineD: forecastPoints.length > 1 ? buildLinePath(forecastPoints, curve) : "",
      forecastAreaD:
        variant === "area" && forecastPoints.length > 1
          ? buildAreaPath(forecastPoints, baselineY, curve)
          : "",
      lastPoint,
      lastValue,
      trend: fit
        ? {
            x1: fitPoints[0]!.x,
            y1: fit.slope * fitPoints[0]!.x + fit.intercept,
            x2: fitPoints.at(-1)!.x,
            y2: fit.slope * fitPoints.at(-1)!.x + fit.intercept,
          }
        : null,
    };
  });

  const resolvedMarkers = (markers ?? []).flatMap((marker, idx) => {
    const pos = xPosition(xValues, xAxis.positions, marker.x);
    if (pos === null) return [];
    const rowIdx = nearestRow(xValues, marker.x);
    return [{ key: `m-${idx}`, x: pos, rowIdx, label: marker.label, detail: marker.detail }];
  });

  const activeIdx =
    syncedIndex !== null && syncedIndex >= 0 && syncedIndex < count ? syncedIndex : null;
  const activeRow = activeIdx !== null ? data[activeIdx] : undefined;
  const activeX = activeIdx !== null ? (xAxis.positions[activeIdx] ?? null) : null;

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

  const tooltipNotes: TooltipNote[] =
    activeIdx !== null
      ? resolvedMarkers
          .filter((marker) => marker.rowIdx === activeIdx)
          .map((marker) => ({ key: marker.key, label: marker.label, detail: marker.detail }))
      : [];

  const avgActiveY =
    activeIdx !== null && seriesPaths.length > 0
      ? seriesPaths
          .map((s) => s.points[activeIdx]?.y)
          .filter((y): y is number => y !== null && y !== undefined)
      : [];
  const tooltipY =
    avgActiveY.length > 0
      ? topPad + avgActiveY.reduce((a, b) => a + b, 0) / avgActiveY.length
      : topPad + plotHeight / 2;

  const tooltipState: TooltipState = {
    visible: activeIdx !== null && activeX !== null && tooltipRows.length > 0,
    x: leftPad + (activeX ?? 0),
    y: tooltipY,
    width: size.width,
    placement: sidePlacement(leftPad + (activeX ?? 0), size.width),
    title: activeRow ? rowTitle(activeRow) : "",
    rows: tooltipRows,
    notes: tooltipNotes,
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (count === 0) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const localX = event.clientX - rect.left - leftPad;
    const visiblePositions = xAxis.positions.slice(effectiveWindow.start, effectiveWindow.end + 1);
    const offset = nearestIndex(visiblePositions, localX);
    publishIndex(offset === null ? null : effectiveWindow.start + offset);
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (count === 0) return;
    if (event.key === "ArrowRight") {
      event.preventDefault();
      publishIndex(
        activeIdx === null ? effectiveWindow.start : Math.min(effectiveWindow.end, activeIdx + 1),
      );
    } else if (event.key === "ArrowLeft") {
      event.preventDefault();
      publishIndex(
        activeIdx === null ? effectiveWindow.end : Math.max(effectiveWindow.start, activeIdx - 1),
      );
    } else if (event.key === "Escape") {
      publishIndex(null);
    }
  };

  const brushLines = brush
    ? series.visible.map((entry) => {
        const fullX = buildXAxis(data, x, plotWidth, formatX);
        const fullY = buildValueAxis(seriesValues(data, series.visible), [38, 4], includeZero);
        const pts: CurvePoint[] = data.map((row, idx) => {
          const val = numericCell(row[entry.key]);
          return { x: fullX.positions[idx] ?? 0, y: val === null ? null : fullY.scale(val) };
        });
        return { key: entry.key, color: entry.color, d: buildLinePath(pts, curve) };
      })
    : [];

  return (
    <figure className="m-0 flex min-w-0 flex-col gap-2.5 text-foreground" aria-label={title}>
      <ChartHeader
        legend={showLegend({ legend, series: seriesInput })}
        series={series}
        zoomed={isZoomed}
        onResetZoom={() => setWindowRange(null)}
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
        onKeyDown={handleKeyDown}
      >
        {loading ? (
          <ChartSkeleton kind="trend" />
        ) : (
          <>
            <svg width={size.width} height={size.height} className="block overflow-visible">
              <defs>
                <clipPath id={clipId}>
                  <rect x={0} y={-8} width={plotWidth} height={plotHeight + 16} />
                </clipPath>
                {seriesPaths.map(({ entry }) => (
                  <linearGradient
                    key={entry.key}
                    id={`${clipId}-grad-${entry.index}`}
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
                  const isZero = tick === 0;
                  return (
                    <line
                      key={tick}
                      x1={0}
                      x2={plotWidth}
                      y1={yPos}
                      y2={yPos}
                      className={isZero ? "stroke-border" : "stroke-border/55"}
                      strokeWidth={1}
                      strokeDasharray={isZero ? undefined : "4 4"}
                    />
                  );
                })}

                <g clipPath={`url(#${clipId})`}>
                  {(referenceAreas ?? []).map((area) => {
                    if (area.axis === "value") {
                      const y1 = yAxis.scale(area.from);
                      const y2 = yAxis.scale(area.to);
                      return (
                        <rect
                          key={`ra-v-${area.from}-${area.to}`}
                          x={0}
                          y={Math.min(y1, y2)}
                          width={plotWidth}
                          height={Math.abs(y2 - y1)}
                          className="fill-foreground/5"
                        />
                      );
                    }
                    const x1 = xPosition(xValues, xAxis.positions, area.from);
                    const x2 = xPosition(xValues, xAxis.positions, area.to);
                    if (x1 === null || x2 === null) return null;
                    return (
                      <rect
                        key={`ra-x-${String(area.from)}-${String(area.to)}`}
                        x={Math.min(x1, x2)}
                        y={0}
                        width={Math.abs(x2 - x1)}
                        height={plotHeight}
                        className="fill-foreground/5"
                      />
                    );
                  })}

                  {(referenceLines ?? []).map((line) => {
                    if (line.axis === "value") {
                      const yPos = yAxis.scale(line.at);
                      return (
                        <g key={`rl-v-${line.at}-${line.label ?? ""}`}>
                          <line
                            x1={0}
                            x2={plotWidth}
                            y1={yPos}
                            y2={yPos}
                            className="stroke-muted-foreground/70"
                            strokeWidth={1}
                            strokeDasharray="4 4"
                          />
                          {line.label ? (
                            <text
                              x={plotWidth - 4}
                              y={yPos - 4}
                              textAnchor="end"
                              className="fill-muted-foreground text-2xs"
                            >
                              {line.label}
                            </text>
                          ) : null}
                        </g>
                      );
                    }
                    const xPos = xPosition(xValues, xAxis.positions, line.at);
                    if (xPos === null) return null;
                    return (
                      <g key={`rl-x-${String(line.at)}-${line.label ?? ""}`}>
                        <line
                          x1={xPos}
                          x2={xPos}
                          y1={0}
                          y2={plotHeight}
                          className="stroke-muted-foreground/70"
                          strokeWidth={1}
                          strokeDasharray="4 4"
                        />
                        {line.label ? (
                          <text x={xPos + 4} y={10} className="fill-muted-foreground text-2xs">
                            {line.label}
                          </text>
                        ) : null}
                      </g>
                    );
                  })}

                  {seriesPaths.map((item) => {
                    const dimmed = series.isDimmed(item.entry.key);
                    return (
                      <g
                        key={item.entry.key}
                        style={{ opacity: dimmed ? 0.25 : 1, transition: "opacity 200ms" }}
                      >
                        {item.areaD ? (
                          <path d={item.areaD} fill={`url(#${clipId}-grad-${item.entry.index})`} />
                        ) : null}
                        {item.forecastAreaD ? (
                          <path
                            d={item.forecastAreaD}
                            fill={`url(#${clipId}-grad-${item.entry.index})`}
                            opacity={0.45}
                          />
                        ) : null}
                        {item.lineD ? (
                          <path
                            d={item.lineD}
                            fill="none"
                            stroke={item.entry.color}
                            strokeWidth={2}
                            strokeLinecap="round"
                            strokeLinejoin="round"
                          />
                        ) : null}
                        {item.forecastLineD ? (
                          <path
                            d={item.forecastLineD}
                            fill="none"
                            stroke={item.entry.color}
                            strokeWidth={2}
                            strokeDasharray="6 4"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                          />
                        ) : null}
                        {item.trend ? (
                          <line
                            x1={item.trend.x1}
                            y1={item.trend.y1}
                            x2={item.trend.x2}
                            y2={item.trend.y2}
                            stroke={item.entry.color}
                            strokeWidth={1.5}
                            strokeDasharray="5 4"
                            opacity={0.75}
                          />
                        ) : null}
                      </g>
                    );
                  })}

                  {resolvedMarkers.map((marker) => (
                    <g key={marker.key}>
                      <line
                        x1={marker.x}
                        x2={marker.x}
                        y1={0}
                        y2={plotHeight}
                        className="stroke-muted-foreground/50"
                        strokeDasharray="3 3"
                      />
                      <circle
                        cx={marker.x}
                        cy={0}
                        r={3.5}
                        className="fill-foreground stroke-background"
                        strokeWidth={1.5}
                      />
                    </g>
                  ))}

                  {activeX !== null ? (
                    <g>
                      <line
                        x1={activeX}
                        x2={activeX}
                        y1={0}
                        y2={plotHeight}
                        className="stroke-muted-foreground/60"
                        strokeWidth={1}
                      />
                      {seriesPaths.map((item) => {
                        const pt = activeIdx !== null ? item.points[activeIdx] : undefined;
                        if (!pt || pt.y === null) return null;
                        return (
                          <g key={`dot-${item.entry.key}`}>
                            <circle
                              cx={pt.x}
                              cy={pt.y}
                              r={7}
                              fill={item.entry.color}
                              opacity={0.22}
                            />
                            <circle
                              cx={pt.x}
                              cy={pt.y}
                              r={3.5}
                              fill={item.entry.color}
                              className="stroke-background"
                              strokeWidth={2}
                            />
                          </g>
                        );
                      })}
                    </g>
                  ) : null}
                </g>

                {endMarker
                  ? seriesPaths.map((item) => {
                      if (!item.lastPoint || item.lastPoint.y === null || item.lastValue === null) {
                        return null;
                      }
                      return (
                        <g key={`end-${item.entry.key}`}>
                          <circle
                            cx={item.lastPoint.x}
                            cy={item.lastPoint.y}
                            r={3}
                            fill={item.entry.color}
                            className="stroke-background"
                            strokeWidth={1.5}
                          />
                          {endMarker === "value" ? (
                            <text
                              x={item.lastPoint.x + 6}
                              y={item.lastPoint.y + 3.5}
                              className="fill-foreground text-2xs font-medium tabular-nums"
                            >
                              {formatValue(item.lastValue)}
                            </text>
                          ) : null}
                        </g>
                      );
                    })
                  : null}

                {valueAxis
                  ? yAxis.ticks.map((tick) => (
                      <text
                        key={`yl-${tick}`}
                        x={-8}
                        y={yAxis.scale(tick) + 3.5}
                        textAnchor="end"
                        className="fill-muted-foreground text-2xs tabular-nums"
                      >
                        {yTickFormat(tick)}
                      </text>
                    ))
                  : null}

                {xAxis.ticks.map((tick, idx) => (
                  <text
                    key={`xl-${tick.position}-${tick.label}`}
                    x={tick.position}
                    y={plotHeight + 18}
                    textAnchor={
                      idx === 0 ? "start" : idx === xAxis.ticks.length - 1 ? "end" : "middle"
                    }
                    className="fill-muted-foreground text-2xs tabular-nums"
                  >
                    {tick.label}
                  </text>
                ))}
              </g>
            </svg>

            <ChartTooltip state={tooltipState} />
          </>
        )}
      </div>

      {brush && count > 2 ? (
        <div style={{ paddingLeft: `${leftPad}px`, paddingRight: `${rightPad}px` }}>
          <ChartBrush
            count={count}
            window={effectiveWindow}
            lines={brushLines}
            width={plotWidth}
            onChange={(next) => setWindowRange(next)}
          />
        </div>
      ) : null}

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
