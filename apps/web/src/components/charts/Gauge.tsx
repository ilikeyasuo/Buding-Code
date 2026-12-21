import { chartRowsToCsv, formatValue as defaultFormatValue } from "./chart-format";
import { arcBounds, arcPath, clamp01, degreesToRadians, fitArc, polar } from "./chart-math";
import {
  CHART_NEGATIVE_COLOR,
  CHART_PALETTE,
  CHART_POSITIVE_COLOR,
  CHART_WARNING_COLOR,
  useChartContainerSize,
} from "./chart-palette";
import { ChartExportControls, ChartSkeleton } from "./chart-parts";
import type { ChartValueFormat } from "./chart-types";

export type GaugeTone = "success" | "warning" | "danger";
export type GaugeThreshold = Readonly<{ value: number; tone: GaugeTone; label?: string }>;
export type GaugeThresholdDisplay = "band" | "fill" | "both";
export type GaugeArcStyle = "notches" | "solid";

export type GaugeProps = Readonly<{
  title: string;
  label?: string | undefined;
  value: number;
  min?: number | undefined;
  max?: number | undefined;
  height?: number | undefined;
  loading?: boolean | undefined;
  startDegrees?: number | undefined;
  endDegrees?: number | undefined;
  arcStyle?: GaugeArcStyle | undefined;
  thresholds?: readonly GaugeThreshold[] | undefined;
  thresholdDisplay?: GaugeThresholdDisplay | undefined;
  formatValue?: ChartValueFormat | undefined;
  showExport?: boolean | undefined;
}>;

function toneColor(tone: GaugeTone): string {
  switch (tone) {
    case "success":
      return CHART_POSITIVE_COLOR;
    case "warning":
      return CHART_WARNING_COLOR;
    case "danger":
      return CHART_NEGATIVE_COLOR;
  }
}

export function Gauge(props: GaugeProps) {
  const {
    title,
    label,
    value,
    min = 0,
    max = 100,
    height = 200,
    loading = false,
    startDegrees = -125,
    endDegrees = 125,
    arcStyle = "solid",
    thresholds,
    thresholdDisplay = "both",
    formatValue = defaultFormatValue,
    showExport = false,
  } = props;

  const { containerRef, size } = useChartContainerSize(320, height);
  const startRad = degreesToRadians(startDegrees);
  const endRad = degreesToRadians(endDegrees);
  const span = max > min ? max - min : 1;
  const fraction = clamp01((value - min) / span);
  const valueAngle = startRad + fraction * (endRad - startRad);

  const bounds = arcBounds(startRad, endRad, 0.35);
  const frame = fitArc(Math.max(120, size.width - 24), Math.max(100, height - 24), bounds, 1.05);
  const cx = frame.cx + 12;
  const cy = frame.cy + 12;
  const outerR = Math.max(36, frame.radius);
  const thickness = Math.max(10, Math.min(20, outerR * 0.22));
  const innerR = outerR - thickness;

  const sortedThresholds = [...(thresholds ?? [])].sort((a, b) => a.value - b.value);
  let fillColor: string = CHART_PALETTE[0];
  if (sortedThresholds.length > 0 && (thresholdDisplay === "fill" || thresholdDisplay === "both")) {
    const matched =
      sortedThresholds.find((threshold) => value <= threshold.value) ?? sortedThresholds.at(-1);
    if (matched) fillColor = toneColor(matched.tone);
  }

  const notchCount = 32;
  const notches =
    arcStyle === "notches"
      ? Array.from({ length: notchCount }, (_, idx) => {
          const t = idx / (notchCount - 1);
          const angle = startRad + t * (endRad - startRad);
          const p0 = polar(angle, innerR);
          const p1 = polar(angle, outerR);
          return { idx, x1: p0.x, y1: p0.y, x2: p1.x, y2: p1.y, active: t <= fraction };
        })
      : [];

  const minLabelPos = polar(startRad, outerR + 12);
  const maxLabelPos = polar(endRad, outerR + 12);

  return (
    <figure className="m-0 flex min-w-0 flex-col gap-2 text-foreground" aria-label={title}>
      {showExport ? (
        <div className="flex justify-end">
          <ChartExportControls
            title={title}
            containerRef={containerRef}
            getCsv={() =>
              chartRowsToCsv(["Label", "Value", "Min", "Max"], [[label || title, value, min, max]])
            }
          />
        </div>
      ) : null}

      <div
        ref={containerRef}
        role="img"
        aria-label={`${title}: ${formatValue(value)}`}
        className="relative w-full min-w-0"
        style={{ height: `${height}px` }}
      >
        {loading ? (
          <ChartSkeleton kind="arc" />
        ) : (
          <svg width={size.width} height={height} className="block overflow-visible">
            <g transform={`translate(${cx},${cy})`}>
              {arcStyle === "notches" ? (
                notches.map((notch) => (
                  <line
                    key={notch.idx}
                    x1={notch.x1}
                    y1={notch.y1}
                    x2={notch.x2}
                    y2={notch.y2}
                    stroke={notch.active ? fillColor : "currentColor"}
                    strokeOpacity={notch.active ? 1 : 0.16}
                    strokeWidth={3}
                    strokeLinecap="round"
                  />
                ))
              ) : (
                <>
                  <path
                    d={arcPath({ inner: innerR, outer: outerR, start: startRad, end: endRad })}
                    className="fill-muted"
                  />
                  {sortedThresholds.length > 0 &&
                  (thresholdDisplay === "band" || thresholdDisplay === "both")
                    ? sortedThresholds.map((threshold, idx) => {
                        const prevVal = idx === 0 ? min : sortedThresholds[idx - 1]!.value;
                        const a0 = startRad + clamp01((prevVal - min) / span) * (endRad - startRad);
                        const a1 =
                          startRad + clamp01((threshold.value - min) / span) * (endRad - startRad);
                        return (
                          <path
                            key={`th-${threshold.tone}-${threshold.value}`}
                            d={arcPath({
                              inner: outerR + 3,
                              outer: outerR + 6,
                              start: a0,
                              end: a1,
                            })}
                            fill={toneColor(threshold.tone)}
                            opacity={0.75}
                          />
                        );
                      })
                    : null}
                  {fraction > 0 ? (
                    <path
                      d={arcPath({
                        inner: innerR,
                        outer: outerR,
                        start: startRad,
                        end: valueAngle,
                      })}
                      fill={fillColor}
                    />
                  ) : null}
                </>
              )}

              <text
                x={0}
                y={4}
                textAnchor="middle"
                className="fill-foreground text-xl font-semibold tabular-nums"
              >
                {formatValue(value)}
              </text>
              {label ? (
                <text x={0} y={22} textAnchor="middle" className="fill-muted-foreground text-xs">
                  {label}
                </text>
              ) : null}

              <text
                x={minLabelPos.x}
                y={minLabelPos.y + 8}
                textAnchor="middle"
                className="fill-muted-foreground text-2xs tabular-nums"
              >
                {formatValue(min)}
              </text>
              <text
                x={maxLabelPos.x}
                y={maxLabelPos.y + 8}
                textAnchor="middle"
                className="fill-muted-foreground text-2xs tabular-nums"
              >
                {formatValue(max)}
              </text>
            </g>
          </svg>
        )}
      </div>
    </figure>
  );
}
