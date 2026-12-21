import { useGT } from "gt-react";
import { useState } from "react";

import { chartFrameToCsv, formatValue as defaultFormatValue, numericCell } from "./chart-format";
import { arcPath } from "./chart-math";
import { paletteColor, useChartContainerSize, useSeriesController } from "./chart-palette";
import {
  ChartDataTable,
  ChartExportControls,
  ChartHeader,
  ChartSkeleton,
  ChartTooltip,
  makeRowTitleFormatter,
  showLegend,
  type TooltipState,
} from "./chart-parts";
import type { ChartFrameProps } from "./chart-types";

export type RadialBarVariant = "bars" | "rings";

export type RadialBarChartProps = Omit<ChartFrameProps, "aspectRatio" | "syncId"> &
  Readonly<{
    variant?: RadialBarVariant | undefined;
    max?: number | undefined;
    startAngle?: number | undefined;
    endAngle?: number | undefined;
    showExport?: boolean | undefined;
  }>;

export function RadialBarChart(props: RadialBarChartProps) {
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
    variant = "bars",
    max,
    startAngle = 0,
    endAngle: endAngleProp,
    showExport = false,
  } = props;
  const endAngle = endAngleProp ?? (variant === "rings" ? Math.PI * 1.5 : Math.PI * 2);

  const gt = useGT();
  const series = useSeriesController(seriesInput);
  const { containerRef, size } = useChartContainerSize(480, height);
  const [activeIdx, setActiveIdx] = useState<number | null>(null);

  const primarySeries = series.visible[0] ?? series.all[0];
  const rowTitle = makeRowTitleFormatter(data, x, formatX);

  const items = data.flatMap((row, idx) => {
    const val = primarySeries ? numericCell(row[primarySeries.key]) : null;
    if (val === null) return [];
    return [
      {
        index: idx,
        label: rowTitle(row),
        value: val,
        color: typeof row.color === "string" ? row.color : paletteColor(idx),
      },
    ];
  });

  const maxVal = max ?? Math.max(1, ...items.map((item) => item.value));
  const diameter = Math.max(120, Math.min(height, size.width));
  const cx = size.width / 2;
  const cy = height / 2;
  const outerR = Math.max(36, diameter / 2 - 18);
  const innerR = outerR * 0.28;

  const activeItem = activeIdx !== null ? items[activeIdx] : undefined;
  const tooltipState: TooltipState = {
    visible: activeItem !== undefined,
    x: cx,
    y: 28,
    width: size.width,
    placement: "below",
    title: activeItem?.label ?? "",
    rows: activeItem
      ? [
          {
            key: "val",
            label: primarySeries?.label ?? gt`Value`,
            color: activeItem.color,
            value: formatValue(activeItem.value),
          },
        ]
      : [],
  };

  return (
    <figure className="m-0 flex min-w-0 flex-col gap-2 text-foreground" aria-label={title}>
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
        className="relative w-full min-w-0"
        style={{ height: `${height}px` }}
      >
        {loading ? (
          <ChartSkeleton kind="ring" />
        ) : (
          <>
            <svg width={size.width} height={height} className="block overflow-visible">
              <g transform={`translate(${cx},${cy})`}>
                {[0.25, 0.5, 0.75, 1].map((level) => (
                  <circle
                    key={level}
                    cx={0}
                    cy={0}
                    r={innerR + (outerR - innerR) * level}
                    fill="none"
                    className="stroke-border/50"
                    strokeDasharray="3 3"
                  />
                ))}

                {variant === "rings"
                  ? items.map((item, idx) => {
                      const band = (outerR - innerR) / Math.max(1, items.length);
                      const rOut = outerR - idx * band - 2;
                      const rIn = Math.max(innerR, rOut - Math.max(4, band - 4));
                      const ratio = Math.min(1, Math.max(0, item.value / maxVal));
                      const end = startAngle + ratio * (endAngle - startAngle);
                      return (
                        <g
                          key={item.index}
                          opacity={activeIdx !== null && activeIdx !== idx ? 0.3 : 1}
                          className="cursor-pointer"
                          onPointerEnter={() => setActiveIdx(idx)}
                          onPointerLeave={() => setActiveIdx(null)}
                        >
                          <path
                            d={arcPath({
                              inner: rIn,
                              outer: rOut,
                              start: startAngle,
                              end: endAngle,
                            })}
                            fill={item.color}
                            opacity={0.14}
                          />
                          <path
                            d={arcPath({ inner: rIn, outer: rOut, start: startAngle, end })}
                            fill={item.color}
                          />
                        </g>
                      );
                    })
                  : items.map((item, idx) => {
                      const step = (endAngle - startAngle) / Math.max(1, items.length);
                      const a0 = startAngle + idx * step;
                      const a1 = a0 + step;
                      const ratio = Math.min(1, Math.max(0, item.value / maxVal));
                      const rOut = innerR + ratio * (outerR - innerR);
                      return (
                        <path
                          key={item.index}
                          d={arcPath({
                            inner: innerR,
                            outer: Math.max(innerR + 2, rOut),
                            start: a0,
                            end: a1,
                            pad: 0.04,
                          })}
                          fill={item.color}
                          opacity={activeIdx !== null && activeIdx !== idx ? 0.3 : 0.9}
                          className="cursor-pointer transition-opacity duration-150"
                          onPointerEnter={() => setActiveIdx(idx)}
                          onPointerLeave={() => setActiveIdx(null)}
                        />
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
