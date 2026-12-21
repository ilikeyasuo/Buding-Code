import {
  axisValueFormat,
  chartFrameToCsv,
  formatValue as defaultFormatValue,
  numericCell,
} from "./chart-format";
import {
  CHART_NEGATIVE_COLOR,
  CHART_POSITIVE_COLOR,
  useChartContainerSize,
  useChartSync,
  useSeriesController,
} from "./chart-palette";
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
import { buildValueAxis, estimateLabelWidth, referenceValues } from "./chart-scales";
import type {
  ChartBarVariant,
  ChartFrameProps,
  ChartProfitLoss,
  ChartReferenceArea,
  ChartReferenceLine,
} from "./chart-types";

export type BarOrientation = "vertical" | "horizontal";

export type BarChartProps = ChartFrameProps &
  Readonly<{
    orientation?: BarOrientation | undefined;
    stacked?: boolean | undefined;
    variant?: ChartBarVariant | undefined;
    profitLoss?: ChartProfitLoss | undefined;
    valueLabels?: boolean | undefined;
    referenceLines?: readonly ChartReferenceLine[] | undefined;
    referenceAreas?: readonly ChartReferenceArea[] | undefined;
    showExport?: boolean | undefined;
  }>;

export function BarChart(props: BarChartProps) {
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
    orientation = "vertical",
    stacked = false,
    variant = "bar",
    profitLoss = false,
    valueLabels = false,
    referenceLines,
    referenceAreas,
    showExport = false,
  } = props;

  const series = useSeriesController(seriesInput);
  const { containerRef, size } = useChartContainerSize(520, height ?? 240);
  const { syncedIndex, publishIndex } = useChartSync(syncId);

  const count = data.length;
  const rowTitle = makeRowTitleFormatter(data, x, formatX);
  const labels = data.map(rowTitle);
  const horizontal = orientation === "horizontal";

  const valueExtents: number[] = [...referenceValues(referenceLines, referenceAreas)];
  for (const row of data) {
    if (stacked) {
      let pos = 0;
      let neg = 0;
      for (const entry of series.visible) {
        const val = numericCell(row[entry.key]);
        if (val === null) continue;
        if (val >= 0) pos += val;
        else neg += val;
      }
      valueExtents.push(pos, neg);
    } else {
      for (const entry of series.visible) {
        const val = numericCell(row[entry.key]);
        if (val !== null) valueExtents.push(val);
      }
    }
  }

  const topPad = 14;
  const bottomPad = horizontal ? (valueAxis ? 26 : 12) : 28;
  const rightPad = horizontal && valueLabels ? 52 : 14;
  const prelimAxis = buildValueAxis(valueExtents, [0, 100], true);
  const tickFmt = props.formatValue ?? axisValueFormat(prelimAxis.ticks);
  const leftPad = horizontal
    ? Math.min(160, Math.max(48, estimateLabelWidth(labels) + 14))
    : valueAxis
      ? Math.max(36, estimateLabelWidth(prelimAxis.ticks.map(tickFmt)) + 14)
      : 12;

  const plotWidth = Math.max(1, size.width - leftPad - rightPad);
  const plotHeight = Math.max(1, size.height - topPad - bottomPad);

  const axis = buildValueAxis(valueExtents, horizontal ? [0, plotWidth] : [plotHeight, 0], true);
  const zeroPos = axis.scale(0);

  const bandSpan = count > 0 ? (horizontal ? plotHeight : plotWidth) / count : 0;
  const groupInset = Math.min(12, bandSpan * 0.18);
  const usableBand = Math.max(4, bandSpan - groupInset * 2);
  const subCount = stacked ? 1 : Math.max(1, series.visible.length);
  const subGap = subCount > 1 ? Math.min(4, usableBand * 0.08) : 0;
  const barThickness = Math.max(2, (usableBand - subGap * (subCount - 1)) / subCount);

  const colorFor = (val: number, fallback: string) => {
    if (!profitLoss) return fallback;
    return val >= 0 ? CHART_POSITIVE_COLOR : CHART_NEGATIVE_COLOR;
  };

  const activeIdx =
    syncedIndex !== null && syncedIndex >= 0 && syncedIndex < count ? syncedIndex : null;
  const activeRow = activeIdx !== null ? data[activeIdx] : undefined;

  const tooltipRows: TooltipRow[] =
    activeRow !== undefined
      ? series.visible.flatMap((entry) => {
          const val = numericCell(activeRow[entry.key]);
          if (val === null) return [];
          return [
            {
              key: entry.key,
              label: entry.label,
              color: colorFor(val, entry.color),
              value: formatValue(val),
            },
          ];
        })
      : [];

  const activeAnchorX =
    activeIdx === null
      ? 0
      : horizontal
        ? leftPad + plotWidth * 0.55
        : leftPad + (activeIdx + 0.5) * bandSpan;
  const activeAnchorY =
    activeIdx === null
      ? 0
      : horizontal
        ? topPad + (activeIdx + 0.5) * bandSpan
        : topPad + plotHeight * 0.35;

  const tooltipState: TooltipState = {
    visible: activeIdx !== null && tooltipRows.length > 0,
    x: activeAnchorX,
    y: activeAnchorY,
    width: size.width,
    placement: sidePlacement(activeAnchorX, size.width),
    title: activeIdx !== null ? (labels[activeIdx] ?? "") : "",
    rows: tooltipRows,
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (count === 0) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const coord = horizontal
      ? event.clientY - rect.top - topPad
      : event.clientX - rect.left - leftPad;
    if (coord < 0 || coord > (horizontal ? plotHeight : plotWidth)) {
      publishIndex(null);
      return;
    }
    const idx = Math.min(count - 1, Math.max(0, Math.floor(coord / Math.max(1, bandSpan))));
    publishIndex(idx);
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (count === 0) return;
    const nextKey = horizontal ? "ArrowDown" : "ArrowRight";
    const prevKey = horizontal ? "ArrowUp" : "ArrowLeft";
    if (event.key === nextKey) {
      event.preventDefault();
      publishIndex(activeIdx === null ? 0 : Math.min(count - 1, activeIdx + 1));
    } else if (event.key === prevKey) {
      event.preventDefault();
      publishIndex(activeIdx === null ? count - 1 : Math.max(0, activeIdx - 1));
    } else if (event.key === "Escape") {
      publishIndex(null);
    }
  };

  const labelStride = horizontal
    ? 1
    : Math.max(1, Math.ceil((estimateLabelWidth(labels) + 16) / Math.max(24, bandSpan)));

  return (
    <figure className="m-0 flex min-w-0 flex-col gap-2.5 text-foreground" aria-label={title}>
      <ChartHeader
        legend={showLegend({ legend, series: seriesInput }) && !profitLoss}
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
        onKeyDown={handleKeyDown}
      >
        {loading ? (
          <ChartSkeleton kind={horizontal ? "bars-horizontal" : "bars-vertical"} />
        ) : (
          <>
            <svg width={size.width} height={size.height} className="block overflow-visible">
              <g transform={`translate(${leftPad},${topPad})`}>
                {axis.ticks.map((tick) => {
                  const pos = axis.scale(tick);
                  const isZero = tick === 0;
                  return horizontal ? (
                    <line
                      key={tick}
                      x1={pos}
                      x2={pos}
                      y1={0}
                      y2={plotHeight}
                      className={isZero ? "stroke-border" : "stroke-border/55"}
                      strokeDasharray={isZero ? undefined : "4 4"}
                    />
                  ) : (
                    <line
                      key={tick}
                      x1={0}
                      x2={plotWidth}
                      y1={pos}
                      y2={pos}
                      className={isZero ? "stroke-border" : "stroke-border/55"}
                      strokeDasharray={isZero ? undefined : "4 4"}
                    />
                  );
                })}

                {activeIdx !== null ? (
                  horizontal ? (
                    <rect
                      x={0}
                      y={activeIdx * bandSpan}
                      width={plotWidth}
                      height={bandSpan}
                      className="fill-foreground/5"
                    />
                  ) : (
                    <rect
                      x={activeIdx * bandSpan}
                      y={0}
                      width={bandSpan}
                      height={plotHeight}
                      className="fill-foreground/5"
                    />
                  )
                ) : null}

                {data.map((row, rowIndex) => {
                  let posAcc = 0;
                  let negAcc = 0;
                  const bandStart = rowIndex * bandSpan + groupInset;
                  const rowKey = `${labels[rowIndex] ?? ""}:${String(bandStart)}`;

                  return (
                    <g key={rowKey}>
                      {series.visible.map((entry, sIdx) => {
                        const val = numericCell(row[entry.key]);
                        if (val === null) return null;
                        const fill = colorFor(val, entry.color);
                        const dimmed = series.isDimmed(entry.key);
                        const fromVal = stacked ? (val >= 0 ? posAcc : negAcc) : 0;
                        const toVal = stacked ? fromVal + val : val;
                        if (stacked) {
                          if (val >= 0) posAcc = toVal;
                          else negAcc = toVal;
                        }

                        const p0 = axis.scale(fromVal);
                        const p1 = axis.scale(toVal);
                        const offset = stacked ? 0 : sIdx * (barThickness + subGap);

                        if (variant === "lollipop" && !stacked) {
                          const mid = bandStart + offset + barThickness / 2;
                          return horizontal ? (
                            <g key={entry.key} opacity={dimmed ? 0.25 : 1}>
                              <line
                                x1={zeroPos}
                                x2={p1}
                                y1={mid}
                                y2={mid}
                                stroke={fill}
                                strokeWidth={2}
                                strokeDasharray="4 3"
                              />
                              <circle
                                cx={p1}
                                cy={mid}
                                r={activeIdx === rowIndex ? 5.5 : 4.5}
                                fill={fill}
                                className="stroke-background"
                                strokeWidth={1.5}
                              />
                            </g>
                          ) : (
                            <g key={entry.key} opacity={dimmed ? 0.25 : 1}>
                              <line
                                x1={mid}
                                x2={mid}
                                y1={zeroPos}
                                y2={p1}
                                stroke={fill}
                                strokeWidth={2}
                                strokeDasharray="4 3"
                              />
                              <circle
                                cx={mid}
                                cy={p1}
                                r={activeIdx === rowIndex ? 5.5 : 4.5}
                                fill={fill}
                                className="stroke-background"
                                strokeWidth={1.5}
                              />
                            </g>
                          );
                        }

                        if (horizontal) {
                          const rx = Math.min(p0, p1);
                          const rw = Math.max(1, Math.abs(p1 - p0));
                          const ry = bandStart + offset;
                          return (
                            <g key={entry.key} opacity={dimmed ? 0.25 : 1}>
                              <rect
                                x={rx}
                                y={ry}
                                width={rw}
                                height={barThickness}
                                rx={Math.min(4, barThickness / 2)}
                                fill={fill}
                              />
                              {valueLabels && !stacked ? (
                                <text
                                  x={rx + rw + 6}
                                  y={ry + barThickness / 2 + 3.5}
                                  className="fill-foreground text-2xs font-medium tabular-nums"
                                >
                                  {formatValue(val)}
                                </text>
                              ) : null}
                            </g>
                          );
                        }

                        const ry = Math.min(p0, p1);
                        const rh = Math.max(1, Math.abs(p1 - p0));
                        const rx = bandStart + offset;
                        return (
                          <g key={entry.key} opacity={dimmed ? 0.25 : 1}>
                            <rect
                              x={rx}
                              y={ry}
                              width={barThickness}
                              height={rh}
                              rx={Math.min(4, barThickness / 2)}
                              fill={fill}
                            />
                            {valueLabels && !stacked ? (
                              <text
                                x={rx + barThickness / 2}
                                y={ry - 4}
                                textAnchor="middle"
                                className="fill-foreground text-2xs font-medium tabular-nums"
                              >
                                {formatValue(val)}
                              </text>
                            ) : null}
                          </g>
                        );
                      })}
                    </g>
                  );
                })}

                {(referenceLines ?? []).map((line) => {
                  if (line.axis !== "value") return null;
                  const pos = axis.scale(line.at);
                  return horizontal ? (
                    <line
                      key={`rl-h-${line.at}-${line.label ?? ""}`}
                      x1={pos}
                      x2={pos}
                      y1={0}
                      y2={plotHeight}
                      className="stroke-muted-foreground/70"
                      strokeDasharray="4 4"
                    />
                  ) : (
                    <line
                      key={`rl-v-${line.at}-${line.label ?? ""}`}
                      x1={0}
                      x2={plotWidth}
                      y1={pos}
                      y2={pos}
                      className="stroke-muted-foreground/70"
                      strokeDasharray="4 4"
                    />
                  );
                })}

                {horizontal ? (
                  <>
                    {labels.map((label, idx) => (
                      <text
                        key={`cat-h-${label}-${(idx + 0.5) * bandSpan}`}
                        x={-8}
                        y={(idx + 0.5) * bandSpan + 3.5}
                        textAnchor="end"
                        className="fill-muted-foreground text-2xs"
                      >
                        {label.length > 20 ? `${label.slice(0, 19)}…` : label}
                      </text>
                    ))}
                    {valueAxis
                      ? axis.ticks.map((tick) => (
                          <text
                            key={`vt-${tick}`}
                            x={axis.scale(tick)}
                            y={plotHeight + 18}
                            textAnchor="middle"
                            className="fill-muted-foreground text-2xs tabular-nums"
                          >
                            {tickFmt(tick)}
                          </text>
                        ))
                      : null}
                  </>
                ) : (
                  <>
                    {valueAxis
                      ? axis.ticks.map((tick) => (
                          <text
                            key={`vt-${tick}`}
                            x={-8}
                            y={axis.scale(tick) + 3.5}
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
                          key={`cat-v-${label}-${(idx + 0.5) * bandSpan}`}
                          x={(idx + 0.5) * bandSpan}
                          y={plotHeight + 18}
                          textAnchor="middle"
                          className="fill-muted-foreground text-2xs"
                        >
                          {label.length > 14 ? `${label.slice(0, 13)}…` : label}
                        </text>
                      ) : null,
                    )}
                  </>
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
