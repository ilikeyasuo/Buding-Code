import { useState } from "react";

import { chartRowsToCsv, formatValue as defaultFormatValue } from "./chart-format";
import { arcPath, computeSunburstLayout, type SunburstNodeInput } from "./chart-math";
import { paletteColor, useChartContainerSize } from "./chart-palette";
import { ChartExportControls, ChartSkeleton } from "./chart-parts";
import type { ChartValueFormat } from "./chart-types";

export type SunburstNode = SunburstNodeInput;

export type SunburstChartProps = Readonly<{
  data: SunburstNode;
  title: string;
  height?: number | undefined;
  loading?: boolean | undefined;
  formatValue?: ChartValueFormat | undefined;
  showExport?: boolean | undefined;
}>;

function findSubtree(root: SunburstNode, targetPath: readonly string[]): SunburstNode {
  if (targetPath.length <= 1) return root;
  let current: SunburstNode = root;
  for (let i = 1; i < targetPath.length; i += 1) {
    const label = targetPath[i];
    const next = current.children?.find((child) => child.label === label);
    if (!next) break;
    current = next;
  }
  return current;
}

export function SunburstChart(props: SunburstChartProps) {
  const {
    data,
    title,
    height = 280,
    loading = false,
    formatValue = defaultFormatValue,
    showExport = false,
  } = props;

  const { containerRef, size } = useChartContainerSize(420, height);
  const [focusPath, setFocusPath] = useState<readonly string[]>([]);
  const [hoveredId, setHoveredId] = useState<string | null>(null);

  const focusedNode = focusPath.length > 0 ? findSubtree(data, focusPath) : data;
  const layout = computeSunburstLayout(focusedNode);

  const diameter = Math.max(140, Math.min(height, size.width));
  const cx = size.width / 2;
  const cy = height / 2;
  const outerR = Math.max(40, diameter / 2 - 12);
  const innerHole = outerR * 0.28;
  const ringDepth = Math.max(1, layout.maxDepth);
  const ringStep = (outerR - innerHole) / ringDepth;

  const hoveredArc = hoveredId ? layout.arcs.find((arc) => arc.id === hoveredId) : undefined;
  const centerLabel = hoveredArc ? hoveredArc.label : focusedNode.label;
  const centerValue = hoveredArc ? hoveredArc.value : layout.total;
  const centerShare =
    hoveredArc && layout.total > 0
      ? `${Math.round((hoveredArc.value / layout.total) * 100)}%`
      : undefined;

  return (
    <figure className="m-0 flex min-w-0 flex-col gap-2 text-foreground" aria-label={title}>
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex flex-wrap items-center gap-1 text-muted-foreground">
          {focusPath.length > 0 ? (
            <>
              <button
                type="button"
                className="rounded px-1.5 py-0.5 hover:bg-muted/60 hover:text-foreground"
                onClick={() => setFocusPath([])}
              >
                {data.label}
              </button>
              {focusPath.slice(1).map((segment, idx) => (
                <span
                  key={focusPath.slice(0, idx + 2).join("/")}
                  className="inline-flex items-center gap-1"
                >
                  <span>/</span>
                  <button
                    type="button"
                    className="rounded px-1.5 py-0.5 hover:bg-muted/60 hover:text-foreground"
                    onClick={() => setFocusPath(focusPath.slice(0, idx + 2))}
                  >
                    {segment}
                  </button>
                </span>
              ))}
            </>
          ) : (
            <span className="text-2xs">{data.label}</span>
          )}
        </div>
        {showExport ? (
          <ChartExportControls
            title={title}
            containerRef={containerRef}
            getCsv={() =>
              chartRowsToCsv(
                ["Path", "Value"],
                layout.arcs.map((arc) => [arc.path.join(" / "), arc.value]),
              )
            }
          />
        ) : null}
      </div>

      <div
        ref={containerRef}
        role="img"
        aria-label={title}
        className="relative w-full min-w-0 select-none"
        style={{ height: `${height}px` }}
      >
        {loading ? (
          <ChartSkeleton kind="ring" />
        ) : (
          <>
            <svg width={size.width} height={height} className="block overflow-visible">
              <g transform={`translate(${cx},${cy})`}>
                {layout.arcs.map((arc) => {
                  const rIn = innerHole + (arc.depth - 1) * ringStep;
                  const rOut = innerHole + arc.depth * ringStep - 1.5;
                  const color = arc.color ?? paletteColor(arc.rootIndex);
                  const isHovered = hoveredId === arc.id;
                  const isDimmed = hoveredId !== null && !isHovered;
                  const depthOpacity = Math.max(0.45, 1 - (arc.depth - 1) * 0.16);
                  return (
                    <path
                      key={arc.id}
                      d={arcPath({
                        inner: rIn,
                        outer: rOut,
                        start: arc.x0,
                        end: arc.x1,
                        pad: 0.015,
                      })}
                      fill={color}
                      fillOpacity={isDimmed ? 0.25 : depthOpacity}
                      className="cursor-pointer transition-opacity duration-150"
                      onPointerEnter={() => setHoveredId(arc.id)}
                      onPointerLeave={() => setHoveredId(null)}
                      onClick={() => {
                        if (arc.hasChildren) {
                          const basePrefix = focusPath.length > 0 ? focusPath.slice(0, -1) : [];
                          setFocusPath([...basePrefix, ...arc.path]);
                          setHoveredId(null);
                        }
                      }}
                    />
                  );
                })}

                {focusPath.length > 0 ? (
                  <circle
                    cx={0}
                    cy={0}
                    r={innerHole - 2}
                    className="cursor-pointer fill-transparent"
                    onClick={() => setFocusPath((prev) => prev.slice(0, -1))}
                  />
                ) : null}
              </g>
            </svg>

            <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center">
              <span className="max-w-28 truncate text-xs font-semibold tabular-nums text-foreground">
                {formatValue(centerValue)}
              </span>
              <span className="max-w-28 truncate text-2xs text-muted-foreground">
                {centerLabel}
              </span>
              {centerShare ? (
                <span className="text-3xs text-muted-foreground">{centerShare}</span>
              ) : null}
            </div>
          </>
        )}
      </div>
    </figure>
  );
}
