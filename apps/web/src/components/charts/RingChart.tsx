import { useState } from "react";

import { chartRowsToCsv, formatValue as defaultFormatValue } from "./chart-format";
import { circlePath, clamp01 } from "./chart-math";
import { paletteColor, useChartContainerSize } from "./chart-palette";
import {
  ChartExportControls,
  ChartLegendList,
  ChartSkeleton,
  type LegendListItem,
} from "./chart-parts";
import type { ChartValueFormat } from "./chart-types";

export type RingEntry = Readonly<{
  key?: string | undefined;
  label: string;
  value: number;
  max: number;
  color?: string | undefined;
}>;

export type RingChartProps = Readonly<{
  data: readonly RingEntry[];
  title: string;
  height?: number | undefined;
  legend?: boolean | undefined;
  loading?: boolean | undefined;
  formatValue?: ChartValueFormat | undefined;
  showExport?: boolean | undefined;
}>;

const TAU = Math.PI * 2;

export function RingChart(props: RingChartProps) {
  const {
    data,
    title,
    height = 240,
    legend = true,
    loading = false,
    formatValue = defaultFormatValue,
    showExport = false,
  } = props;

  const { containerRef, size } = useChartContainerSize(480, height);
  const [active, setActive] = useState<number | null>(null);

  const rings = data.map((entry, idx) => {
    const max = entry.max > 0 ? entry.max : Math.max(1, entry.value);
    const ratio = clamp01(entry.value / max);
    return {
      key: entry.key ?? `${idx}-${entry.label}`,
      label: entry.label,
      value: entry.value,
      max,
      ratio,
      color: entry.color ?? paletteColor(idx),
    };
  });

  const isNarrow = size.width < 360;
  const diameter = Math.max(
    110,
    Math.min(height, legend && !isNarrow ? size.width * 0.52 : size.width),
  );
  const cx = diameter / 2;
  const cy = diameter / 2;
  const outerR = diameter / 2 - 14;
  const strokeWidth = Math.max(6, Math.min(16, (outerR * 0.65) / Math.max(1, rings.length) - 4));
  const gap = strokeWidth + 5;

  const activeRing = active !== null ? rings[active] : rings[0];

  const legendItems: LegendListItem[] = rings.map((ring) => ({
    key: ring.key,
    label: ring.label,
    color: ring.color,
    value: `${formatValue(ring.value)} / ${formatValue(ring.max)}`,
    share: `${Math.round(ring.ratio * 100)}%`,
    progress: ring.ratio,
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
                ["Label", "Value", "Max", "Percent"],
                rings.map((ring) => [
                  ring.label,
                  ring.value,
                  ring.max,
                  `${Math.round(ring.ratio * 100)}%`,
                ]),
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
                  {rings.map((ring, idx) => {
                    const radius = Math.max(12, outerR - idx * gap);
                    const isFaded = active !== null && active !== idx;
                    const progressEnd = Math.max(0.001, ring.ratio * TAU);
                    return (
                      <g
                        key={ring.key}
                        opacity={isFaded ? 0.3 : 1}
                        className="cursor-pointer transition-opacity duration-150"
                        onPointerEnter={() => setActive(idx)}
                        onPointerLeave={() => setActive(null)}
                      >
                        <circle
                          cx={0}
                          cy={0}
                          r={radius}
                          fill="none"
                          stroke={ring.color}
                          strokeOpacity={0.16}
                          strokeWidth={strokeWidth}
                        />
                        {ring.ratio > 0 ? (
                          <path
                            d={circlePath(radius, 0, progressEnd)}
                            fill="none"
                            stroke={ring.color}
                            strokeWidth={strokeWidth}
                            strokeLinecap="round"
                          />
                        ) : null}
                      </g>
                    );
                  })}
                </g>
              </svg>

              {activeRing ? (
                <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center px-8 text-center">
                  <span className="text-sm font-semibold tabular-nums text-foreground">
                    {Math.round(activeRing.ratio * 100)}%
                  </span>
                  <span className="max-w-full truncate text-2xs text-muted-foreground">
                    {activeRing.label}
                  </span>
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
    </figure>
  );
}
