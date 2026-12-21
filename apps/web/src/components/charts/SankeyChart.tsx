import { useGT } from "gt-react";
import { useState } from "react";

import { chartRowsToCsv, formatValue as defaultFormatValue } from "./chart-format";
import { computeSankeyLayout } from "./chart-math";
import { paletteColor, useChartContainerSize } from "./chart-palette";
import {
  ChartExportControls,
  ChartSkeleton,
  ChartTooltip,
  sidePlacement,
  type TooltipState,
} from "./chart-parts";
import type { ChartValueFormat } from "./chart-types";

export type SankeyNodeData = Readonly<{
  id: string;
  label: string;
  color?: string | undefined;
}>;

export type SankeyLinkData = Readonly<{
  source: string;
  target: string;
  value: number;
}>;

export type SankeyData = Readonly<{
  nodes: readonly SankeyNodeData[];
  links: readonly SankeyLinkData[];
}>;

export type SankeyAlign = "center" | "justify" | "left" | "right";

export type SankeyChartProps = Readonly<{
  data: SankeyData;
  title: string;
  valueLabel?: string | undefined;
  align?: SankeyAlign | undefined;
  height?: number | undefined;
  loading?: boolean | undefined;
  formatValue?: ChartValueFormat | undefined;
  showExport?: boolean | undefined;
}>;

export function SankeyChart(props: SankeyChartProps) {
  const gt = useGT();
  const {
    data,
    title,
    valueLabel: valueLabelProp,
    align = "justify",
    height = 260,
    loading = false,
    formatValue = defaultFormatValue,
    showExport = false,
  } = props;
  const valueLabel = valueLabelProp ?? gt`Flow`;

  const { containerRef, size } = useChartContainerSize(540, height);
  const [hoveredNode, setHoveredNode] = useState<string | null>(null);
  const [hoveredLink, setHoveredLink] = useState<number | null>(null);

  const padX = 12;
  const padY = 12;
  const plotW = Math.max(40, size.width - padX * 2);
  const plotH = Math.max(40, height - padY * 2);

  const layout = computeSankeyLayout({
    nodes: data.nodes,
    links: data.links,
    width: plotW,
    height: plotH,
    align,
  });

  const nodeColorById = new Map(
    layout.nodes.map((node, idx) => [node.id, node.color ?? paletteColor(idx)]),
  );
  const nodeLabelById = new Map(layout.nodes.map((node) => [node.id, node.label]));

  const isLinkHighlighted = (linkIdx: number, source: string, target: string) => {
    if (hoveredLink !== null) return hoveredLink === linkIdx;
    if (hoveredNode !== null) return source === hoveredNode || target === hoveredNode;
    return false;
  };

  const isNodeDimmed = (nodeId: string) => {
    if (hoveredLink !== null) {
      const link = layout.links[hoveredLink];
      return link ? link.source !== nodeId && link.target !== nodeId : false;
    }
    if (hoveredNode !== null) {
      if (nodeId === hoveredNode) return false;
      return !layout.links.some(
        (link) =>
          (link.source === hoveredNode && link.target === nodeId) ||
          (link.target === hoveredNode && link.source === nodeId),
      );
    }
    return false;
  };

  const activeLink = hoveredLink !== null ? layout.links[hoveredLink] : undefined;
  const activeNode =
    hoveredNode !== null ? layout.nodes.find((node) => node.id === hoveredNode) : undefined;

  const tooltipX = activeLink
    ? padX + plotW / 2
    : activeNode
      ? padX + (activeNode.x0 + activeNode.x1) / 2
      : 0;
  const tooltipY = activeLink
    ? padY + (activeLink.y0 + activeLink.y1) / 2
    : activeNode
      ? padY + (activeNode.y0 + activeNode.y1) / 2
      : 0;

  const tooltipState: TooltipState = {
    visible: Boolean(activeLink || activeNode),
    x: tooltipX,
    y: tooltipY,
    width: size.width,
    placement: sidePlacement(tooltipX, size.width),
    title: activeLink
      ? `${nodeLabelById.get(activeLink.source) ?? activeLink.source} → ${nodeLabelById.get(activeLink.target) ?? activeLink.target}`
      : (activeNode?.label ?? ""),
    rows: activeLink
      ? [
          {
            key: "flow",
            label: valueLabel,
            color: nodeColorById.get(activeLink.source),
            value: formatValue(activeLink.value),
          },
        ]
      : activeNode
        ? [
            {
              key: "total",
              label: valueLabel,
              color: nodeColorById.get(activeNode.id),
              value: formatValue(activeNode.value),
            },
          ]
        : [],
  };

  const maxCol = Math.max(0, ...layout.nodes.map((node) => node.column));

  return (
    <figure className="m-0 flex min-w-0 flex-col gap-2 text-foreground" aria-label={title}>
      {showExport ? (
        <div className="flex justify-end">
          <ChartExportControls
            title={title}
            containerRef={containerRef}
            getCsv={() =>
              chartRowsToCsv(
                ["Source", "Target", valueLabel],
                data.links.map((link) => [
                  nodeLabelById.get(link.source) ?? link.source,
                  nodeLabelById.get(link.target) ?? link.target,
                  link.value,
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
          <ChartSkeleton kind="bars-horizontal" />
        ) : (
          <>
            <svg width={size.width} height={height} className="block overflow-visible">
              <g transform={`translate(${padX},${padY})`}>
                {layout.links.map((link) => {
                  const highlighted = isLinkHighlighted(link.index, link.source, link.target);
                  const dimmed = (hoveredNode !== null || hoveredLink !== null) && !highlighted;
                  const strokeColor = nodeColorById.get(link.source) ?? paletteColor(0);
                  return (
                    <path
                      key={link.index}
                      d={link.d}
                      fill="none"
                      stroke={strokeColor}
                      strokeWidth={link.width}
                      strokeOpacity={highlighted ? 0.55 : dimmed ? 0.08 : 0.28}
                      className="cursor-pointer transition-opacity duration-150"
                      onPointerEnter={() => setHoveredLink(link.index)}
                      onPointerLeave={() => setHoveredLink(null)}
                    />
                  );
                })}

                {layout.nodes.map((node) => {
                  const color = nodeColorById.get(node.id) ?? paletteColor(node.index);
                  const dimmed = isNodeDimmed(node.id);
                  const labelRight = node.column < maxCol;
                  return (
                    <g
                      key={node.id}
                      opacity={dimmed ? 0.3 : 1}
                      className="cursor-pointer transition-opacity duration-150"
                      onPointerEnter={() => setHoveredNode(node.id)}
                      onPointerLeave={() => setHoveredNode(null)}
                    >
                      <rect
                        x={node.x0}
                        y={node.y0}
                        width={Math.max(4, node.x1 - node.x0)}
                        height={Math.max(4, node.y1 - node.y0)}
                        rx={3}
                        fill={color}
                      />
                      <text
                        x={labelRight ? node.x1 + 6 : node.x0 - 6}
                        y={(node.y0 + node.y1) / 2 + 3.5}
                        textAnchor={labelRight ? "start" : "end"}
                        className="fill-foreground text-2xs font-medium"
                      >
                        {node.label}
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
