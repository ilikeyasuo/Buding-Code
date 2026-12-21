import { useGT } from "gt-react";
import { useState } from "react";

import { chartRowsToCsv, formatValue as defaultFormatValue } from "./chart-format";
import { round2 } from "./chart-math";
import { paletteColor, useChartContainerSize } from "./chart-palette";
import {
  ChartExportControls,
  ChartSkeleton,
  ChartTooltip,
  sidePlacement,
  type TooltipState,
} from "./chart-parts";
import type { ChartValueFormat } from "./chart-types";

export type FunnelStage = Readonly<{
  label: string;
  value: number;
  color?: string | undefined;
}>;

export type FunnelOrientation = "horizontal" | "vertical";
export type FunnelEdges = "curved" | "straight";
export type FunnelLabelLayout = "spread" | "grouped";
export type FunnelConversion = "first" | "previous";

export type FunnelChartProps = Readonly<{
  data: readonly FunnelStage[];
  title: string;
  valueLabel?: string | undefined;
  orientation?: FunnelOrientation | undefined;
  edges?: FunnelEdges | undefined;
  labelLayout?: FunnelLabelLayout | undefined;
  conversion?: FunnelConversion | undefined;
  height?: number | undefined;
  loading?: boolean | undefined;
  formatValue?: ChartValueFormat | undefined;
  showExport?: boolean | undefined;
}>;

export function FunnelChart(props: FunnelChartProps) {
  const gt = useGT();
  const {
    data,
    title,
    valueLabel: valueLabelProp,
    orientation = "horizontal",
    edges = "curved",
    conversion = "first",
    height = 240,
    loading = false,
    formatValue = defaultFormatValue,
    showExport = false,
  } = props;
  const valueLabel = valueLabelProp ?? gt`Count`;

  const { containerRef, size } = useChartContainerSize(520, height);
  const [active, setActive] = useState<number | null>(null);

  const stages = data.map((stage, idx) => {
    const firstVal = data[0]?.value ?? 0;
    const prevVal = idx > 0 ? (data[idx - 1]?.value ?? 0) : stage.value;
    const denom = conversion === "first" ? firstVal : prevVal;
    const rate = denom > 0 ? stage.value / denom : 0;
    return {
      ...stage,
      color: stage.color ?? paletteColor(idx),
      rate,
    };
  });

  const maxVal = Math.max(1, ...stages.map((stage) => stage.value));
  const vertical = orientation === "vertical";
  const count = stages.length;

  const padX = 12;
  const padTop = vertical ? 12 : 34;
  const padBottom = vertical ? 12 : 28;
  const plotW = Math.max(1, size.width - padX * 2);
  const plotH = Math.max(1, height - padTop - padBottom);

  const activeStage = active !== null ? stages[active] : undefined;
  const activeX =
    active !== null && count > 0
      ? vertical
        ? size.width * 0.55
        : padX + ((active + 0.5) / count) * plotW
      : 0;
  const activeY =
    active !== null && count > 0
      ? vertical
        ? padTop + ((active + 0.5) / count) * plotH
        : padTop + plotH / 2
      : 0;

  const tooltipState: TooltipState = {
    visible: activeStage !== undefined,
    x: activeX,
    y: activeY,
    width: size.width,
    placement: sidePlacement(activeX, size.width),
    title: activeStage?.label ?? "",
    rows: activeStage
      ? [
          {
            key: "val",
            label: valueLabel,
            color: activeStage.color,
            value: formatValue(activeStage.value),
          },
          { key: "rate", label: gt`Conversion`, value: `${Math.round(activeStage.rate * 100)}%` },
        ]
      : [],
  };

  return (
    <figure className="m-0 flex min-w-0 flex-col gap-2 text-foreground" aria-label={title}>
      {showExport ? (
        <div className="flex justify-end">
          <ChartExportControls
            title={title}
            containerRef={containerRef}
            getCsv={() =>
              chartRowsToCsv(
                ["Stage", valueLabel, "Conversion"],
                stages.map((stage) => [
                  stage.label,
                  stage.value,
                  `${Math.round(stage.rate * 100)}%`,
                ]),
              )
            }
          />
        </div>
      ) : null}

      <div
        ref={containerRef}
        role="img"
        aria-label={title}
        className="relative w-full min-w-0 select-none"
        style={{ height: `${height}px` }}
      >
        {loading ? (
          <ChartSkeleton kind={vertical ? "bars-horizontal" : "bars-vertical"} />
        ) : (
          <>
            <svg width={size.width} height={height} className="block overflow-visible">
              <g transform={`translate(${padX},${padTop})`}>
                {vertical
                  ? stages.map((stage, idx) => {
                      const rowH = plotH / Math.max(1, count);
                      const y0 = idx * rowH + 2;
                      const y1 = (idx + 1) * rowH - 2;
                      const w0 = (stage.value / maxVal) * plotW;
                      const nextStage = stages[idx + 1];
                      const w1 = nextStage ? (nextStage.value / maxVal) * plotW : w0 * 0.85;
                      const cx = plotW / 2;
                      const x0L = cx - w0 / 2;
                      const x0R = cx + w0 / 2;
                      const x1L = cx - w1 / 2;
                      const x1R = cx + w1 / 2;
                      const ym = (y0 + y1) / 2;
                      const d =
                        edges === "curved"
                          ? `M${round2(x0L)},${round2(y0)}H${round2(x0R)}C${round2(x0R)},${round2(ym)} ${round2(x1R)},${round2(ym)} ${round2(x1R)},${round2(y1)}H${round2(x1L)}C${round2(x1L)},${round2(ym)} ${round2(x0L)},${round2(ym)} ${round2(x0L)},${round2(y0)}Z`
                          : `M${round2(x0L)},${round2(y0)}H${round2(x0R)}L${round2(x1R)},${round2(y1)}H${round2(x1L)}Z`;
                      return (
                        <g
                          key={`fv-${stage.label}-${stage.value}`}
                          opacity={active !== null && active !== idx ? 0.35 : 0.92}
                          className="cursor-pointer transition-opacity duration-150"
                          onPointerEnter={() => setActive(idx)}
                          onPointerLeave={() => setActive(null)}
                        >
                          <path d={d} fill={stage.color} />
                          <text
                            x={cx}
                            y={ym + 3.5}
                            textAnchor="middle"
                            className="fill-background text-2xs font-medium"
                          >
                            {stage.label} · {formatValue(stage.value)} (
                            {Math.round(stage.rate * 100)}
                            %)
                          </text>
                        </g>
                      );
                    })
                  : stages.map((stage, idx) => {
                      const colW = plotW / Math.max(1, count);
                      const x0 = idx * colW + 2;
                      const x1 = (idx + 1) * colW - 2;
                      const h0 = Math.max(8, (stage.value / maxVal) * plotH);
                      const nextStage = stages[idx + 1];
                      const h1 = nextStage
                        ? Math.max(8, (nextStage.value / maxVal) * plotH)
                        : Math.max(8, h0 * 0.88);
                      const cy = plotH / 2;
                      const y0T = cy - h0 / 2;
                      const y0B = cy + h0 / 2;
                      const y1T = cy - h1 / 2;
                      const y1B = cy + h1 / 2;
                      const xm = (x0 + x1) / 2;
                      const d =
                        edges === "curved"
                          ? `M${round2(x0)},${round2(y0T)}C${round2(xm)},${round2(y0T)} ${round2(xm)},${round2(y1T)} ${round2(x1)},${round2(y1T)}V${round2(y1B)}C${round2(xm)},${round2(y1B)} ${round2(xm)},${round2(y0B)} ${round2(x0)},${round2(y0B)}Z`
                          : `M${round2(x0)},${round2(y0T)}L${round2(x1)},${round2(y1T)}V${round2(y1B)}L${round2(x0)},${round2(y0B)}Z`;
                      return (
                        <g
                          key={`fh-${stage.label}-${stage.value}`}
                          opacity={active !== null && active !== idx ? 0.35 : 0.92}
                          className="cursor-pointer transition-opacity duration-150"
                          onPointerEnter={() => setActive(idx)}
                          onPointerLeave={() => setActive(null)}
                        >
                          <path d={d} fill={stage.color} />
                          <text
                            x={xm}
                            y={-14}
                            textAnchor="middle"
                            className="fill-foreground text-2xs font-medium tabular-nums"
                          >
                            {formatValue(stage.value)}
                          </text>
                          <text
                            x={xm}
                            y={-2}
                            textAnchor="middle"
                            className="fill-muted-foreground text-3xs tabular-nums"
                          >
                            {Math.round(stage.rate * 100)}%
                          </text>
                          <text
                            x={xm}
                            y={plotH + 16}
                            textAnchor="middle"
                            className="fill-muted-foreground text-2xs"
                          >
                            {stage.label.length > 14 ? `${stage.label.slice(0, 13)}…` : stage.label}
                          </text>
                        </g>
                      );
                    })}
              </g>
            </svg>
            <ChartTooltip state={tooltipState} />
          </>
        )}
      </div>
    </figure>
  );
}
