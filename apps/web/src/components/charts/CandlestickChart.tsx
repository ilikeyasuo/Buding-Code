import { useGT } from "gt-react";
import { useState } from "react";

import {
  axisValueFormat,
  chartRowsToCsv,
  formatValue as defaultFormatValue,
  numericCell,
} from "./chart-format";
import { CHART_NEGATIVE_COLOR, CHART_POSITIVE_COLOR, useChartContainerSize } from "./chart-palette";
import {
  ChartExportControls,
  ChartSkeleton,
  ChartTooltip,
  makeRowTitleFormatter,
  sidePlacement,
  type TooltipRow,
  type TooltipState,
} from "./chart-parts";
import { buildValueAxis, estimateLabelWidth } from "./chart-scales";
import type { ChartRow, ChartValueFormat, ChartXFormat } from "./chart-types";

export type CandlestickLabels = Readonly<{
  open?: string;
  high?: string;
  low?: string;
  close?: string;
  volume?: string;
  up?: string;
  down?: string;
}>;

export type CandlestickChartProps = Readonly<{
  data: readonly ChartRow[];
  x: string;
  xLabel?: string | undefined;
  open: string;
  high: string;
  low: string;
  close: string;
  volume?: string | undefined;
  title: string;
  height?: number | undefined;
  aspectRatio?: string | undefined;
  legend?: boolean | undefined;
  loading?: boolean | undefined;
  valueAxis?: boolean | undefined;
  formatValue?: ChartValueFormat | undefined;
  formatVolume?: ChartValueFormat | undefined;
  formatX?: ChartXFormat | undefined;
  labels?: CandlestickLabels | undefined;
  showExport?: boolean | undefined;
}>;

export function CandlestickChart(props: CandlestickChartProps) {
  const {
    data,
    x,
    xLabel,
    open,
    high,
    low,
    close,
    volume,
    title,
    height,
    aspectRatio = "2 / 1",
    legend = true,
    loading = false,
    valueAxis = true,
    formatValue = defaultFormatValue,
    formatVolume = defaultFormatValue,
    formatX,
    labels,
    showExport = false,
  } = props;

  const gt = useGT();
  const { containerRef, size } = useChartContainerSize(520, height ?? 260);
  const [activeIdx, setActiveIdx] = useState<number | null>(null);

  const candles = data.map((row) => {
    const o = numericCell(row[open]);
    const h = numericCell(row[high]);
    const l = numericCell(row[low]);
    const c = numericCell(row[close]);
    const v = volume ? numericCell(row[volume]) : null;
    return { row, o, h, l, c, v, up: o !== null && c !== null ? c >= o : true };
  });

  const priceValues = candles.flatMap((item) =>
    [item.o, item.h, item.l, item.c].filter((val): val is number => val !== null),
  );
  const volumeValues = candles.flatMap((item) => (item.v !== null ? [item.v] : []));
  const hasVolume = Boolean(volume && volumeValues.length > 0);

  const topPad = 14;
  const bottomPad = 26;
  const rightPad = 14;
  const prelim = buildValueAxis(priceValues, [100, 0], false);
  const tickFmt = props.formatValue ?? axisValueFormat(prelim.ticks);
  const leftPad = valueAxis ? Math.max(40, estimateLabelWidth(prelim.ticks.map(tickFmt)) + 14) : 12;

  const plotWidth = Math.max(1, size.width - leftPad - rightPad);
  const totalPlotHeight = Math.max(1, size.height - topPad - bottomPad);
  const volumeHeight = hasVolume ? Math.max(28, Math.round(totalPlotHeight * 0.22)) : 0;
  const volumeGap = hasVolume ? 10 : 0;
  const priceHeight = Math.max(20, totalPlotHeight - volumeHeight - volumeGap);

  const priceAxis = buildValueAxis(priceValues, [priceHeight, 0], false);
  const volumeAxis = hasVolume ? buildValueAxis(volumeValues, [volumeHeight, 0], true) : null;

  const count = candles.length;
  const bandSpan = count > 0 ? plotWidth / count : 0;
  const bodyWidth = Math.max(2, Math.min(20, bandSpan * 0.62));
  const rowTitle = makeRowTitleFormatter(data, x, formatX);
  const xLabels = data.map(rowTitle);
  const labelStride = Math.max(
    1,
    Math.ceil((estimateLabelWidth(xLabels) + 18) / Math.max(20, bandSpan)),
  );

  const activeCandle = activeIdx !== null ? candles[activeIdx] : undefined;
  const tooltipRows: TooltipRow[] =
    activeCandle &&
    activeCandle.o !== null &&
    activeCandle.h !== null &&
    activeCandle.l !== null &&
    activeCandle.c !== null
      ? [
          { key: "open", label: labels?.open ?? gt`Open`, value: formatValue(activeCandle.o) },
          { key: "high", label: labels?.high ?? gt`High`, value: formatValue(activeCandle.h) },
          { key: "low", label: labels?.low ?? gt`Low`, value: formatValue(activeCandle.l) },
          {
            key: "close",
            label: labels?.close ?? gt`Close`,
            color: activeCandle.up ? CHART_POSITIVE_COLOR : CHART_NEGATIVE_COLOR,
            value: formatValue(activeCandle.c),
          },
          ...(activeCandle.v !== null
            ? [
                {
                  key: "volume",
                  label: labels?.volume ?? gt`Volume`,
                  value: formatVolume(activeCandle.v),
                },
              ]
            : []),
        ]
      : [];

  const anchorX = activeIdx !== null ? leftPad + (activeIdx + 0.5) * bandSpan : 0;
  const tooltipState: TooltipState = {
    visible: activeIdx !== null && tooltipRows.length > 0,
    x: anchorX,
    y: topPad + priceHeight * 0.35,
    width: size.width,
    placement: sidePlacement(anchorX, size.width),
    title: activeIdx !== null ? (xLabels[activeIdx] ?? "") : "",
    rows: tooltipRows,
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (count === 0) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const localX = event.clientX - rect.left - leftPad;
    if (localX < 0 || localX > plotWidth) {
      setActiveIdx(null);
      return;
    }
    setActiveIdx(Math.min(count - 1, Math.max(0, Math.floor(localX / Math.max(1, bandSpan)))));
  };

  return (
    <figure className="m-0 flex min-w-0 flex-col gap-2 text-foreground" aria-label={title}>
      {legend || showExport ? (
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          {legend ? (
            <div className="flex items-center gap-3 text-muted-foreground">
              <span className="inline-flex items-center gap-1.5">
                <span
                  className="size-2.5 rounded-full"
                  style={{ backgroundColor: CHART_POSITIVE_COLOR }}
                />
                {labels?.up ?? "Up"}
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span
                  className="size-2.5 rounded-full"
                  style={{ backgroundColor: CHART_NEGATIVE_COLOR }}
                />
                {labels?.down ?? "Down"}
              </span>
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
                  [
                    xLabel ?? x,
                    labels?.open ?? open,
                    labels?.high ?? high,
                    labels?.low ?? low,
                    labels?.close ?? close,
                    ...(volume ? [labels?.volume ?? volume] : []),
                  ],
                  data.map((row) => [
                    row[x],
                    row[open],
                    row[high],
                    row[low],
                    row[close],
                    ...(volume ? [row[volume]] : []),
                  ]),
                )
              }
            />
          ) : null}
        </div>
      ) : null}

      <div
        ref={containerRef}
        role="img"
        aria-label={title}
        className="relative w-full min-w-0 cursor-crosshair select-none rounded-md"
        style={height !== undefined ? { height: `${height}px` } : { aspectRatio }}
        onPointerMove={handlePointerMove}
        onPointerLeave={() => setActiveIdx(null)}
      >
        {loading ? (
          <ChartSkeleton kind="bars-vertical" />
        ) : (
          <>
            <svg width={size.width} height={size.height} className="block overflow-visible">
              <g transform={`translate(${leftPad},${topPad})`}>
                {priceAxis.ticks.map((tick) => {
                  const yPos = priceAxis.scale(tick);
                  return (
                    <line
                      key={tick}
                      x1={0}
                      x2={plotWidth}
                      y1={yPos}
                      y2={yPos}
                      className="stroke-border/55"
                      strokeDasharray="4 4"
                    />
                  );
                })}

                {activeIdx !== null ? (
                  <line
                    x1={(activeIdx + 0.5) * bandSpan}
                    x2={(activeIdx + 0.5) * bandSpan}
                    y1={0}
                    y2={totalPlotHeight}
                    className="stroke-muted-foreground/60"
                    strokeWidth={1}
                  />
                ) : null}

                {candles.map((item, idx) => {
                  if (item.o === null || item.h === null || item.l === null || item.c === null) {
                    return null;
                  }
                  const cx = (idx + 0.5) * bandSpan;
                  const yH = priceAxis.scale(item.h);
                  const yL = priceAxis.scale(item.l);
                  const yO = priceAxis.scale(item.o);
                  const yC = priceAxis.scale(item.c);
                  const color = item.up ? CHART_POSITIVE_COLOR : CHART_NEGATIVE_COLOR;
                  const bodyTop = Math.min(yO, yC);
                  const bodyHeight = Math.max(1.5, Math.abs(yC - yO));

                  return (
                    <g key={`c-${cx}-${item.o}-${item.c}`}>
                      <line x1={cx} x2={cx} y1={yH} y2={yL} stroke={color} strokeWidth={1.5} />
                      <rect
                        x={cx - bodyWidth / 2}
                        y={bodyTop}
                        width={bodyWidth}
                        height={bodyHeight}
                        rx={1.5}
                        fill={color}
                      />
                      {hasVolume && volumeAxis && item.v !== null ? (
                        <rect
                          x={cx - bodyWidth / 2}
                          y={priceHeight + volumeGap + volumeAxis.scale(item.v)}
                          width={bodyWidth}
                          height={Math.max(1, volumeHeight - volumeAxis.scale(item.v))}
                          rx={1}
                          fill={color}
                          opacity={0.35}
                        />
                      ) : null}
                    </g>
                  );
                })}

                {valueAxis
                  ? priceAxis.ticks.map((tick) => (
                      <text
                        key={`pl-${tick}`}
                        x={-8}
                        y={priceAxis.scale(tick) + 3.5}
                        textAnchor="end"
                        className="fill-muted-foreground text-2xs tabular-nums"
                      >
                        {tickFmt(tick)}
                      </text>
                    ))
                  : null}

                {xLabels.map((label, idx) =>
                  idx % labelStride === 0 ? (
                    <text
                      key={`xl-${label}-${(idx + 0.5) * bandSpan}`}
                      x={(idx + 0.5) * bandSpan}
                      y={totalPlotHeight + 18}
                      textAnchor="middle"
                      className="fill-muted-foreground text-2xs tabular-nums"
                    >
                      {label}
                    </text>
                  ) : null,
                )}
              </g>
            </svg>
            <ChartTooltip state={tooltipState} />
          </>
        )}
      </div>
    </figure>
  );
}
