import { useState } from "react";

import { chartRowsToCsv, formatValue as defaultFormatValue, numericCell } from "./chart-format";
import { arcPath, polar } from "./chart-math";
import { paletteColor, useChartContainerSize } from "./chart-palette";
import {
  ChartExportControls,
  ChartLegendList,
  ChartSkeleton,
  type LegendListItem,
} from "./chart-parts";
import type { ChartRow, ChartValueFormat } from "./chart-types";

export type PieHoverEffect = "translate" | "grow" | "none";
export type PieCenterValue = "value" | "percent";

export type PieChartProps = Readonly<{
  data: readonly ChartRow[];
  label: string;
  value: string;
  labelHeader?: string | undefined;
  valueLabel?: string | undefined;
  title: string;
  innerRadius?: number | undefined;
  height?: number | undefined;
  legend?: boolean | undefined;
  loading?: boolean | undefined;
  hoverEffect?: PieHoverEffect | undefined;
  centerValue?: PieCenterValue | undefined;
  centerUnit?: string | undefined;
  formatValue?: ChartValueFormat | undefined;
  showExport?: boolean | undefined;
}>;

const TAU = Math.PI * 2;

function buildPieSlices(
  slicesRaw: readonly { key: string; label: string; value: number; color: string }[],
  total: number,
) {
  let angleCursor = 0;
  return slicesRaw.map((slice) => {
    const share = total > 0 ? slice.value / total : 0;
    const start = angleCursor;
    const end = start + share * TAU;
    angleCursor = end;
    return { ...slice, share, start, end, mid: (start + end) / 2 };
  });
}

export function PieChart(props: PieChartProps) {
  const {
    data,
    label,
    value,
    labelHeader,
    valueLabel,
    title,
    innerRadius = 0.62,
    height = 240,
    legend = true,
    loading = false,
    hoverEffect = "grow",
    centerValue = "value",
    centerUnit,
    formatValue = defaultFormatValue,
    showExport = false,
  } = props;

  const { containerRef, size } = useChartContainerSize(480, height);
  const [active, setActive] = useState<number | null>(null);

  const slicesRaw = data.flatMap((row, idx) => {
    const num = numericCell(row[value]);
    if (num === null || num <= 0) return [];
    const name = row[label] === null || row[label] === undefined ? "" : String(row[label]);
    const color = typeof row.color === "string" ? row.color : paletteColor(idx);
    return [{ key: `${idx}-${name}`, label: name, value: num, color }];
  });

  const total = slicesRaw.reduce((acc, slice) => acc + slice.value, 0);
  const slices = buildPieSlices(slicesRaw, total);

  const isNarrow = size.width < 360;
  const diameter = Math.max(
    100,
    Math.min(height, legend && !isNarrow ? size.width * 0.52 : size.width),
  );
  const cx = diameter / 2;
  const cy = diameter / 2;
  const outerR = Math.max(30, diameter / 2 - 14);
  const innerR = Math.max(0, Math.min(outerR - 6, outerR * innerRadius));

  const activeSlice = active !== null ? slices[active] : undefined;
  const centerTitle = activeSlice ? activeSlice.label : "Total";
  const centerPrimary = activeSlice
    ? centerValue === "percent"
      ? `${Math.round(activeSlice.share * 100)}%`
      : formatValue(activeSlice.value)
    : formatValue(total);
  const centerSecondary = activeSlice ? `${Math.round(activeSlice.share * 100)}%` : centerUnit;

  const legendItems: LegendListItem[] = slices.map((slice) => ({
    key: slice.key,
    label: slice.label,
    color: slice.color,
    value: formatValue(slice.value),
    share: `${Math.round(slice.share * 100)}%`,
    progress: slice.share,
  }));

  return (
    <figure className="m-0 flex min-w-0 flex-col gap-2 text-foreground" aria-label={title}>
      {showExport ? (
        <div className="flex justify-end">
          <ChartExportControls
            title={title}
            containerRef={containerRef}
            getCsv={() =>
              chartRowsToCsv(
                [labelHeader ?? label, valueLabel ?? value],
                slices.map((slice) => [slice.label, slice.value]),
              )
            }
          />
        </div>
      ) : null}

      <div
        ref={containerRef}
        className="flex min-w-0 flex-wrap items-center justify-center gap-4"
        style={{ minHeight: `${height}px` }}
      >
        {loading ? (
          <div className="h-56 w-56">
            <ChartSkeleton kind="ring" />
          </div>
        ) : (
          <>
            <div
              role="img"
              aria-label={title}
              className="relative shrink-0"
              style={{ width: `${diameter}px`, height: `${diameter}px` }}
            >
              <svg width={diameter} height={diameter} className="block overflow-visible">
                <g transform={`translate(${cx},${cy})`}>
                  {slices.map((slice, index) => {
                    const isActive = active === index;
                    const isFaded = active !== null && !isActive;
                    const radius = isActive && hoverEffect === "grow" ? outerR + 6 : outerR;
                    const offset =
                      isActive && hoverEffect === "translate"
                        ? polar(slice.mid, 6)
                        : { x: 0, y: 0 };
                    const d = arcPath({
                      inner: innerR,
                      outer: radius,
                      start: slice.start,
                      end: slice.end,
                      pad: slices.length > 1 ? 0.02 : 0,
                    });
                    return (
                      <path
                        key={slice.key}
                        d={d}
                        fill={slice.color}
                        transform={`translate(${offset.x},${offset.y})`}
                        opacity={isFaded ? 0.32 : 1}
                        className="cursor-pointer transition-opacity duration-150"
                        onPointerEnter={() => setActive(index)}
                        onPointerLeave={() => setActive(null)}
                      />
                    );
                  })}
                </g>
              </svg>

              {innerR > 24 ? (
                <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center px-6 text-center">
                  <span className="max-w-full truncate text-xs font-semibold tabular-nums text-foreground">
                    {centerPrimary}
                  </span>
                  <span className="max-w-full truncate text-2xs text-muted-foreground">
                    {centerTitle}
                  </span>
                  {centerSecondary ? (
                    <span className="text-3xs text-muted-foreground">{centerSecondary}</span>
                  ) : null}
                </div>
              ) : null}
            </div>

            {legend && legendItems.length > 0 ? (
              <div className="min-w-44 flex-1">
                <ChartLegendList
                  items={legendItems}
                  active={active}
                  onActive={setActive}
                  maxHeight={height}
                />
              </div>
            ) : null}
          </>
        )}
      </div>

      <div className="sr-only">
        <table>
          <caption>{title}</caption>
          <thead>
            <tr>
              <th scope="col">{labelHeader ?? label}</th>
              <th scope="col">{valueLabel ?? value}</th>
            </tr>
          </thead>
          <tbody>
            {slices.map((slice) => (
              <tr key={slice.key}>
                <th scope="row">{slice.label}</th>
                <td>{formatValue(slice.value)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </figure>
  );
}
