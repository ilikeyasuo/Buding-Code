import { useGT } from "gt-react";
import { useId, useState } from "react";

import { formatValue as defaultFormatValue, numericCell } from "./chart-format";
import { buildAreaPath, buildLinePath, sparklineBarSegment, type CurvePoint } from "./chart-math";
import { CHART_PALETTE, useChartContainerSize } from "./chart-palette";
import type { ChartCurve, ChartRow, ChartValueFormat } from "./chart-types";

export type SparklineVariant = "line" | "area" | "bar";
export type SparklineCrosshair = "dashed" | "solid" | "gradient" | "none";

export type SparklineProps = Readonly<{
  data: readonly ChartRow[] | readonly (number | null)[];
  valueKey?: string | undefined;
  title?: string | undefined;
  variant?: SparklineVariant | undefined;
  curve?: ChartCurve | undefined;
  color?: string | undefined;
  height?: number | undefined;
  min?: number | undefined;
  max?: number | undefined;
  includeZero?: boolean | undefined;
  crosshair?: SparklineCrosshair | undefined;
  showEndDot?: boolean | undefined;
  formatValue?: ChartValueFormat | undefined;
  onHover?: ((index: number | null, value: number | null) => void) | undefined;
}>;

export function Sparkline(props: SparklineProps) {
  const gt = useGT();
  const {
    data,
    valueKey = "value",
    title: titleProp,
    variant = "line",
    curve = "monotone",
    color = CHART_PALETTE[0],
    height = 44,
    min,
    max,
    includeZero: includeZeroProp,
    crosshair = "dashed",
    showEndDot: showEndDotProp,
    formatValue = defaultFormatValue,
    onHover,
  } = props;
  const title = titleProp ?? gt`Sparkline`;
  const includeZero = includeZeroProp ?? variant === "bar";
  const showEndDot = showEndDotProp ?? variant !== "bar";

  const gradId = useId();
  const { containerRef, size } = useChartContainerSize(180, height);
  const [activeIdx, setActiveIdx] = useState<number | null>(null);

  const values: (number | null)[] = data.map((item) => {
    if (typeof item === "number") return Number.isFinite(item) ? item : null;
    if (item === null) return null;
    return numericCell(item[valueKey]);
  });

  const finite = values.filter((val): val is number => val !== null);
  let low = finite.length === 0 ? 0 : Math.min(...finite);
  let high = finite.length === 0 ? 0 : Math.max(...finite);
  if (includeZero) {
    low = Math.min(low, 0);
    high = Math.max(high, 0);
  }
  low = min ?? low;
  high = max ?? high;
  const domain: readonly [number, number] = low === high ? [low - 1, high + 1] : [low, high];

  const pad = 4;
  const innerW = Math.max(1, size.width - pad * 2);
  const innerH = Math.max(1, height - pad * 2);
  const count = values.length;
  const yOf = (val: number) =>
    pad + innerH - ((val - domain[0]) / (domain[1] - domain[0])) * innerH;
  const baselineY = yOf(Math.min(Math.max(0, domain[0]), domain[1]));
  const band = variant === "bar" && count > 0 ? innerW / count : 0;
  const step = count > 1 ? innerW / (count - 1) : 0;

  const points: CurvePoint[] = values.map((val, index) => ({
    x:
      variant === "bar"
        ? pad + band * (index + 0.5)
        : pad + (count > 1 ? step * index : innerW / 2),
    y: val === null ? null : yOf(val),
  }));

  const lineD = variant !== "bar" ? buildLinePath(points, curve) : "";
  const areaD = variant === "area" ? buildAreaPath(points, baselineY, curve) : "";
  const barWidth = Math.max(1.5, band - 2);
  const lastDefined = points.findLast((pt) => pt.y !== null);
  const activePt = activeIdx !== null ? points[activeIdx] : undefined;
  const activeVal = activeIdx !== null ? (values[activeIdx] ?? null) : null;

  const handleMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (count === 0) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const share = (event.clientX - rect.left - pad) / Math.max(1, innerW);
    const raw = variant === "bar" ? Math.floor(share * count) : Math.round(share * (count - 1));
    const idx = Math.min(count - 1, Math.max(0, raw));
    setActiveIdx(idx);
    onHover?.(idx, values[idx] ?? null);
  };

  return (
    <div
      ref={containerRef}
      role="img"
      aria-label={title}
      className="relative w-full min-w-0 select-none"
      style={{ height: `${height}px` }}
      onPointerMove={handleMove}
      onPointerLeave={() => {
        setActiveIdx(null);
        onHover?.(null, null);
      }}
    >
      <svg width={size.width} height={height} className="block overflow-visible">
        <defs>
          <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={color} stopOpacity={0.28} />
            <stop offset="100%" stopColor={color} stopOpacity={0.02} />
          </linearGradient>
        </defs>

        {variant === "bar" ? (
          points.map((pt, idx) =>
            pt.y !== null ? (
              <path
                key={`sp-${pt.x}-${pt.y}`}
                d={sparklineBarSegment(pt.x, barWidth, pt.y, baselineY, 2)}
                fill={color}
                opacity={activeIdx !== null && activeIdx !== idx ? 0.35 : 0.9}
              />
            ) : null,
          )
        ) : (
          <>
            {areaD ? <path d={areaD} fill={`url(#${gradId})`} /> : null}
            {lineD ? (
              <path
                d={lineD}
                fill="none"
                stroke={color}
                strokeWidth={1.75}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            ) : null}
          </>
        )}

        {activePt && activePt.y !== null && crosshair !== "none" ? (
          <g>
            <line
              x1={activePt.x}
              x2={activePt.x}
              y1={pad}
              y2={height - pad}
              className="stroke-muted-foreground/60"
              strokeWidth={1}
              strokeDasharray={crosshair === "dashed" ? "3 3" : undefined}
            />
            {variant !== "bar" ? (
              <circle
                cx={activePt.x}
                cy={activePt.y}
                r={3}
                fill={color}
                className="stroke-background"
                strokeWidth={1.5}
              />
            ) : null}
          </g>
        ) : showEndDot && lastDefined && lastDefined.y !== null ? (
          <circle
            cx={lastDefined.x}
            cy={lastDefined.y}
            r={2.5}
            fill={color}
            className="stroke-background"
            strokeWidth={1.5}
          />
        ) : null}
      </svg>

      {activeVal !== null ? (
        <span className="pointer-events-none absolute top-0 right-1 rounded bg-popover/90 px-1 py-0.5 text-3xs font-medium tabular-nums text-foreground shadow-xs">
          {formatValue(activeVal)}
        </span>
      ) : null}
    </div>
  );
}
