import type { WorkflowPoint, WorkflowStroke } from "@t3tools/shared/openbotWorkflows";
import type { PointerEvent } from "react";

export interface CanvasBox {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface MinimapNodeBox extends CanvasBox {
  readonly id: string;
  readonly selected: boolean;
}

const MINIMAP_WIDTH = 176;
const MINIMAP_HEIGHT = 112;
const MINIMAP_MARGIN = 8;

function roundCoord(value: number): number {
  return Math.round(value * 10) / 10;
}

export function buildSmoothInkPath(points: readonly WorkflowPoint[]): string {
  const first = points[0];
  const last = points.at(-1);
  if (!first || !last) return "";
  if (points.length < 3) {
    return `M${roundCoord(first.x)} ${roundCoord(first.y)}L${roundCoord(last.x) + 0.1} ${roundCoord(last.y)}`;
  }
  let d = `M${roundCoord(first.x)} ${roundCoord(first.y)}`;
  for (let i = 1; i < points.length - 1; i += 1) {
    const pt = points[i];
    const next = points[i + 1];
    if (!pt || !next) continue;
    d += `Q${roundCoord(pt.x)} ${roundCoord(pt.y)} ${roundCoord((pt.x + next.x) / 2)} ${roundCoord((pt.y + next.y) / 2)}`;
  }
  return `${d}L${roundCoord(last.x)} ${roundCoord(last.y)}`;
}

function strokeBounds(stroke: WorkflowStroke): CanvasBox | null {
  if (stroke.points.length === 0) return null;
  const half = stroke.width / 2;
  const xs = stroke.points.map((pt) => pt.x);
  const ys = stroke.points.map((pt) => pt.y);
  const left = Math.min(...xs) - half;
  const top = Math.min(...ys) - half;
  return {
    x: left,
    y: top,
    width: Math.max(1, Math.max(...xs) + half - left),
    height: Math.max(1, Math.max(...ys) + half - top),
  };
}

export function WorkflowMinimap({
  boxes,
  strokes,
  viewport,
  onPanToWorld,
}: {
  readonly boxes: readonly MinimapNodeBox[];
  readonly strokes: readonly WorkflowStroke[];
  readonly viewport: CanvasBox;
  readonly onPanToWorld: (worldPoint: WorkflowPoint) => void;
}) {
  if (boxes.length === 0 && strokes.length === 0) return null;

  const strokeRects = strokes.flatMap((stroke) => {
    const rect = strokeBounds(stroke);
    return rect ? [rect] : [];
  });
  const all: CanvasBox[] = [...boxes, ...strokeRects, viewport];
  const left = Math.min(...all.map((box) => box.x));
  const top = Math.min(...all.map((box) => box.y));
  const right = Math.max(...all.map((box) => box.x + box.width));
  const bottom = Math.max(...all.map((box) => box.y + box.height));
  const worldW = Math.max(1, right - left);
  const worldH = Math.max(1, bottom - top);
  const roomW = MINIMAP_WIDTH - MINIMAP_MARGIN * 2;
  const roomH = MINIMAP_HEIGHT - MINIMAP_MARGIN * 2;
  const scale = Math.min(roomW / worldW, roomH / worldH);
  const offsetX = MINIMAP_MARGIN + (roomW - worldW * scale) / 2;
  const offsetY = MINIMAP_MARGIN + (roomH - worldH * scale) / 2;

  const projectBox = (box: CanvasBox): CanvasBox => ({
    x: offsetX + (box.x - left) * scale,
    y: offsetY + (box.y - top) * scale,
    width: Math.max(2, box.width * scale),
    height: Math.max(2, box.height * scale),
  });

  const projectPoint = (pt: WorkflowPoint): WorkflowPoint => ({
    x: offsetX + (pt.x - left) * scale,
    y: offsetY + (pt.y - top) * scale,
  });

  const panFromPointer = (event: PointerEvent<SVGSVGElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const localX = event.clientX - rect.left;
    const localY = event.clientY - rect.top;
    onPanToWorld({
      x: left + (localX - offsetX) / scale,
      y: top + (localY - offsetY) / scale,
    });
  };

  const viewRect = projectBox(viewport);

  return (
    <div
      aria-hidden="true"
      className="absolute right-3 bottom-3 overflow-hidden rounded-lg border border-border/80 bg-background/90 shadow-sm backdrop-blur-xs"
    >
      <svg
        width={MINIMAP_WIDTH}
        height={MINIMAP_HEIGHT}
        viewBox={`0 0 ${MINIMAP_WIDTH} ${MINIMAP_HEIGHT}`}
        className="block cursor-pointer"
        onPointerDown={(event) => {
          event.stopPropagation();
          event.currentTarget.setPointerCapture(event.pointerId);
          panFromPointer(event);
        }}
        onPointerMove={(event) => {
          if (event.buttons === 1) {
            event.stopPropagation();
            panFromPointer(event);
          }
        }}
      >
        {strokes.map((stroke) => {
          if (stroke.points.length === 0) return null;
          const color = /^#[a-f0-9]{6}$/iu.test(stroke.color) ? stroke.color : "currentColor";
          return (
            <path
              key={stroke.id}
              d={buildSmoothInkPath(stroke.points.map(projectPoint))}
              fill="none"
              stroke={color}
              strokeWidth={stroke.brush === "marker" ? 3 : 1.2}
              strokeOpacity={stroke.brush === "marker" ? 0.38 : 0.85}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          );
        })}
        {boxes.map((box) => {
          const rect = projectBox(box);
          return (
            <rect
              key={box.id}
              x={rect.x}
              y={rect.y}
              width={rect.width}
              height={rect.height}
              rx={2}
              className={box.selected ? "fill-primary" : "fill-muted-foreground/45"}
            />
          );
        })}
        <rect
          x={viewRect.x}
          y={viewRect.y}
          width={viewRect.width}
          height={viewRect.height}
          rx={3}
          className="fill-primary/10 stroke-primary"
          strokeWidth={1.25}
        />
      </svg>
    </div>
  );
}
