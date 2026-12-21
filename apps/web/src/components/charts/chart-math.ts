import type { ChartCurve } from "./chart-types";

const TAU = Math.PI * 2;
const FULL_TURN_EPSILON = 1e-6;
const E10 = Math.sqrt(50);
const E5 = Math.sqrt(10);
const E2 = Math.sqrt(2);

export type Point = Readonly<{ x: number; y: number }>;

export type CurvePoint = Readonly<{ x: number; y: number | null }>;

export type LinearScale = ((value: number) => number) & {
  domain: () => readonly [number, number];
  range: () => readonly [number, number];
  ticks: (count?: number) => number[];
  invert: (pixel: number) => number;
};

export type TimeScale = ((value: Date) => number) & {
  domain: () => readonly [Date, Date];
  range: () => readonly [number, number];
  ticks: (count?: number) => Date[];
};

export type ArcShape = Readonly<{
  inner: number;
  outer: number;
  start: number;
  end: number;
  corner?: number;
  pad?: number;
}>;

export type ArcBounds = Readonly<{ minX: number; maxX: number; minY: number; maxY: number }>;

export type ArcFrame = Readonly<{ radius: number; cx: number; cy: number }>;

export function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

export function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

export function degreesToRadians(degrees: number): number {
  return (degrees * Math.PI) / 180;
}

export function extentNumbers(
  values: readonly number[],
): [number, number] | [undefined, undefined] {
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  for (const value of values) {
    if (!Number.isFinite(value)) continue;
    if (value < min) min = value;
    if (value > max) max = value;
  }
  return min <= max ? [min, max] : [undefined, undefined];
}

export function extentDates(values: readonly Date[]): [Date, Date] | [undefined, undefined] {
  let min: Date | undefined;
  let max: Date | undefined;
  for (const value of values) {
    const t = value.getTime();
    if (!Number.isFinite(t)) continue;
    if (!min || t < min.getTime()) min = value;
    if (!max || t > max.getTime()) max = value;
  }
  return min && max ? [min, max] : [undefined, undefined];
}

export function tickIncrement(start: number, stop: number, count: number): number {
  const step = (stop - start) / Math.max(0, count);
  const power = Math.floor(Math.log(step) / Math.LN10);
  const error = step / 10 ** power;
  return power >= 0
    ? (error >= E10 ? 10 : error >= E5 ? 5 : error >= E2 ? 2 : 1) * 10 ** power
    : -(10 ** -power) / (error >= E10 ? 10 : error >= E5 ? 5 : error >= E2 ? 2 : 1);
}

export function tickStep(start: number, stop: number, count: number): number {
  const step0 = Math.abs(stop - start) / Math.max(0, count);
  let step1 = 10 ** Math.floor(Math.log(step0) / Math.LN10);
  const error = step0 / step1;
  if (error >= E10) step1 *= 10;
  else if (error >= E5) step1 *= 5;
  else if (error >= E2) step1 *= 2;
  return stop < start ? -step1 : step1;
}

export function niceTicks(start: number, stop: number, count: number): number[] {
  const wanted = Math.max(1, Math.round(count));
  if (start === stop) return [start];
  const reverse = stop < start;
  const lo = reverse ? stop : start;
  const hi = reverse ? start : stop;
  const step = tickIncrement(lo, hi, wanted);
  if (step === 0 || !Number.isFinite(step)) return [lo, hi];
  const result: number[] = [];
  if (step > 0) {
    const r0 = Math.round(lo / step);
    const r1 = Math.round(hi / step);
    const i0 = r0 * step < lo ? r0 + 1 : r0;
    const i1 = r1 * step > hi ? r1 - 1 : r1;
    for (let i = i0; i <= i1; i += 1) {
      result.push(Number((i * step).toPrecision(12)));
    }
  } else {
    const negStep = -step;
    const r0 = Math.round(lo * negStep);
    const r1 = Math.round(hi * negStep);
    const i0 = r0 / negStep < lo ? r0 + 1 : r0;
    const i1 = r1 / negStep > hi ? r1 - 1 : r1;
    for (let i = i0; i <= i1; i += 1) {
      result.push(Number((i / negStep).toPrecision(12)));
    }
  }
  return reverse ? result.reverse() : result;
}

export function niceDomain(low: number, high: number, count: number): readonly [number, number] {
  if (low === high) return [low - 1, high + 1];
  const step = tickIncrement(low, high, Math.max(1, count));
  if (step === 0 || !Number.isFinite(step)) return [low, high];
  if (step > 0) {
    return [Math.floor(low / step) * step, Math.ceil(high / step) * step];
  }
  const negStep = -step;
  return [Math.floor(low * negStep) / negStep, Math.ceil(high * negStep) / negStep];
}

export function createLinearScale(
  domainInput: readonly [number, number],
  rangeInput: readonly [number, number],
  options?: { niceCount?: number },
): LinearScale {
  const domain =
    options?.niceCount !== undefined
      ? niceDomain(domainInput[0], domainInput[1], options.niceCount)
      : domainInput;
  const [d0, d1] = domain;
  const [r0, r1] = rangeInput;
  const span = d1 - d0;

  const scale = ((value: number) => {
    if (span === 0) return (r0 + r1) / 2;
    return r0 + ((value - d0) / span) * (r1 - r0);
  }) as LinearScale;

  scale.domain = () => domain;
  scale.range = () => rangeInput;
  scale.ticks = (count = 5) => niceTicks(d0, d1, count);
  scale.invert = (pixel: number) => {
    const rSpan = r1 - r0;
    if (rSpan === 0) return d0;
    return d0 + ((pixel - r0) / rSpan) * span;
  };
  return scale;
}

const TIME_INTERVALS_MS = [
  1_000, // 1s
  5_000,
  15_000,
  30_000,
  60_000, // 1m
  5 * 60_000,
  15 * 60_000,
  30 * 60_000,
  3_600_000, // 1h
  3 * 3_600_000,
  6 * 3_600_000,
  12 * 3_600_000,
  86_400_000, // 1d
  2 * 86_400_000,
  7 * 86_400_000, // 1w
  14 * 86_400_000,
  30 * 86_400_000, // ~1mo
  90 * 86_400_000,
  365 * 86_400_000, // ~1y
];

export function createTimeScale(
  domain: readonly [Date, Date],
  range: readonly [number, number],
): TimeScale {
  const t0 = domain[0].getTime();
  const t1 = domain[1].getTime();
  const span = t1 - t0;
  const [r0, r1] = range;

  const scale = ((value: Date) => {
    if (span === 0) return (r0 + r1) / 2;
    return r0 + ((value.getTime() - t0) / span) * (r1 - r0);
  }) as TimeScale;

  scale.domain = () => domain;
  scale.range = () => range;
  scale.ticks = (count = 5) => {
    if (span <= 0) return [new Date(t0)];
    const targetStep = span / Math.max(1, count);
    const step =
      TIME_INTERVALS_MS.find((candidate) => candidate >= targetStep) ??
      Math.ceil(targetStep / (365 * 86_400_000)) * 365 * 86_400_000;
    const ticks: Date[] = [];
    if (step >= 30 * 86_400_000 && step < 365 * 86_400_000) {
      const monthStep = step >= 90 * 86_400_000 ? 3 : 1;
      const start = new Date(domain[0].getFullYear(), domain[0].getMonth(), 1);
      if (start.getTime() < t0) start.setMonth(start.getMonth() + monthStep);
      const cursor = new Date(start.getTime());
      while (cursor.getTime() <= t1) {
        ticks.push(new Date(cursor.getTime()));
        cursor.setMonth(cursor.getMonth() + monthStep);
      }
      return ticks.length > 0 ? ticks : [new Date(t0), new Date(t1)];
    }
    if (step >= 365 * 86_400_000) {
      const yearStep = Math.max(1, Math.round(step / (365 * 86_400_000)));
      const startYear =
        domain[0].getMonth() === 0 && domain[0].getDate() === 1
          ? domain[0].getFullYear()
          : domain[0].getFullYear() + 1;
      for (let year = startYear; new Date(year, 0, 1).getTime() <= t1; year += yearStep) {
        ticks.push(new Date(year, 0, 1));
      }
      return ticks.length > 0 ? ticks : [new Date(t0), new Date(t1)];
    }
    const first = Math.ceil(t0 / step) * step;
    for (let t = first; t <= t1; t += step) {
      ticks.push(new Date(t));
    }
    return ticks.length > 0 ? ticks : [new Date(t0), new Date(t1)];
  };
  return scale;
}

function splitDefinedSegments(points: readonly CurvePoint[]): Point[][] {
  const segments: Point[][] = [];
  let current: Point[] = [];
  for (const point of points) {
    if (point.y === null || !Number.isFinite(point.x) || !Number.isFinite(point.y)) {
      if (current.length > 0) {
        segments.push(current);
        current = [];
      }
    } else {
      current.push({ x: point.x, y: point.y });
    }
  }
  if (current.length > 0) segments.push(current);
  return segments;
}

function monotoneSegmentPath(points: readonly Point[], move: boolean): string {
  const n = points.length;
  if (n === 0) return "";
  const first = points[0]!;
  let d = move
    ? `M${round2(first.x)},${round2(first.y)}`
    : `L${round2(first.x)},${round2(first.y)}`;
  if (n === 1) return d;
  if (n === 2) {
    const second = points[1]!;
    return `${d}L${round2(second.x)},${round2(second.y)}`;
  }

  // Fritsch-Carlson monotone cubic Hermite interpolation (matches d3.curveMonotoneX).
  const slopes: number[] = [];
  const dxs: number[] = [];
  for (let i = 0; i < n - 1; i += 1) {
    const p0 = points[i]!;
    const p1 = points[i + 1]!;
    const dx = p1.x - p0.x;
    dxs.push(dx);
    slopes.push(dx === 0 ? 0 : (p1.y - p0.y) / dx);
  }

  const tangents: number[] = new Array<number>(n).fill(0);
  tangents[0] = slopes[0] ?? 0;
  tangents[n - 1] = slopes[n - 2] ?? 0;
  for (let i = 1; i < n - 1; i += 1) {
    const s0 = slopes[i - 1]!;
    const s1 = slopes[i]!;
    if (s0 * s1 <= 0) {
      tangents[i] = 0;
    } else {
      const dx0 = dxs[i - 1]!;
      const dx1 = dxs[i]!;
      const common = dx0 + dx1;
      tangents[i] = common === 0 ? 0 : (3 * common) / ((common + dx1) / s0 + (common + dx0) / s1);
    }
  }

  for (let i = 0; i < n - 1; i += 1) {
    const p0 = points[i]!;
    const p1 = points[i + 1]!;
    const dx = (p1.x - p0.x) / 3;
    const c1x = p0.x + dx;
    const c1y = p0.y + dx * tangents[i]!;
    const c2x = p1.x - dx;
    const c2y = p1.y - dx * tangents[i + 1]!;
    d += `C${round2(c1x)},${round2(c1y)} ${round2(c2x)},${round2(c2y)} ${round2(p1.x)},${round2(p1.y)}`;
  }
  return d;
}

function segmentPath(points: readonly Point[], curve: ChartCurve, move: boolean): string {
  if (points.length === 0) return "";
  if (curve === "monotone") return monotoneSegmentPath(points, move);
  const first = points[0]!;
  let d = move
    ? `M${round2(first.x)},${round2(first.y)}`
    : `L${round2(first.x)},${round2(first.y)}`;
  if (curve === "step") {
    for (let i = 1; i < points.length; i += 1) {
      const prev = points[i - 1]!;
      const curr = points[i]!;
      d += `H${round2(curr.x)}V${round2(curr.y)}`;
      if (prev.y === curr.y) {
        // Already horizontal.
      }
    }
    return d;
  }
  for (let i = 1; i < points.length; i += 1) {
    const curr = points[i]!;
    d += `L${round2(curr.x)},${round2(curr.y)}`;
  }
  return d;
}

export function buildLinePath(
  points: readonly CurvePoint[],
  curve: ChartCurve = "monotone",
): string {
  return splitDefinedSegments(points)
    .map((segment) => segmentPath(segment, curve, true))
    .join("");
}

export function buildAreaPath(
  points: readonly CurvePoint[],
  baselineY: number,
  curve: ChartCurve = "monotone",
): string {
  const base = round2(baselineY);
  return splitDefinedSegments(points)
    .map((segment) => {
      if (segment.length === 0) return "";
      const top = segmentPath(segment, curve, true);
      const last = segment.at(-1)!;
      const first = segment[0]!;
      return `${top}L${round2(last.x)},${base}L${round2(first.x)},${base}Z`;
    })
    .join("");
}

export function polar(angle: number, radius: number): Point {
  return { x: Math.sin(angle) * radius, y: -Math.cos(angle) * radius };
}

export function pointerAngle(dx: number, dy: number): number {
  const angle = Math.atan2(dx, -dy);
  return angle < 0 ? angle + TAU : angle;
}

export function angleFraction(angle: number, start: number, end: number): number | null {
  const span = end - start;
  if (span === 0) return null;
  const direction = Math.sign(span);
  const offset = ((((angle - start) * direction) % TAU) + TAU) % TAU;
  const length = Math.abs(span);
  if (length >= TAU - FULL_TURN_EPSILON) return offset / TAU;
  return offset <= length ? offset / length : null;
}

export function isFullTurn(start: number, end: number): boolean {
  return Math.abs(end - start) >= TAU - FULL_TURN_EPSILON;
}

export function circlePath(radius: number, start: number, end: number): string {
  if (radius <= 0) return "";
  const from = polar(start, radius);
  if (isFullTurn(start, end)) {
    const half = polar(start + Math.PI, radius);
    return `M${round2(from.x)},${round2(from.y)}A${round2(radius)},${round2(radius)} 0 1 1 ${round2(half.x)},${round2(half.y)}A${round2(radius)},${round2(radius)} 0 1 1 ${round2(from.x)},${round2(from.y)}`;
  }
  const to = polar(end, radius);
  const large = Math.abs(end - start) > Math.PI ? 1 : 0;
  const sweep = end > start ? 1 : 0;
  return `M${round2(from.x)},${round2(from.y)}A${round2(radius)},${round2(radius)} 0 ${large} ${sweep} ${round2(to.x)},${round2(to.y)}`;
}

export function arcPath(shape: ArcShape): string {
  const inner = Math.max(0, shape.inner);
  const outer = Math.max(0, shape.outer);
  if (outer <= 0 || outer <= inner) return "";
  const pad = Math.max(0, shape.pad ?? 0);
  const rawSpan = shape.end - shape.start;
  if (Math.abs(rawSpan) <= 1e-6) return "";

  if (Math.abs(rawSpan) >= TAU - FULL_TURN_EPSILON) {
    const outerCircle = circlePath(outer, 0, TAU);
    if (inner <= 0) return `${outerCircle}Z`;
    const innerStart = polar(0, inner);
    const innerHalf = polar(Math.PI, inner);
    return `${outerCircle}M${round2(innerStart.x)},${round2(innerStart.y)}A${round2(inner)},${round2(inner)} 0 1 0 ${round2(innerHalf.x)},${round2(innerHalf.y)}A${round2(inner)},${round2(inner)} 0 1 0 ${round2(innerStart.x)},${round2(innerStart.y)}Z`;
  }

  const direction = Math.sign(rawSpan);
  const halfPad = Math.min(pad / 2, Math.abs(rawSpan) * 0.4);
  const start = shape.start + direction * halfPad;
  const end = shape.end - direction * halfPad;
  const sweep = end > start ? 1 : 0;
  const large = Math.abs(end - start) > Math.PI ? 1 : 0;

  const p0 = polar(start, outer);
  const p1 = polar(end, outer);
  if (inner <= 0) {
    return `M${round2(p0.x)},${round2(p0.y)}A${round2(outer)},${round2(outer)} 0 ${large} ${sweep} ${round2(p1.x)},${round2(p1.y)}L0,0Z`;
  }
  const p2 = polar(end, inner);
  const p3 = polar(start, inner);
  return [
    `M${round2(p0.x)},${round2(p0.y)}`,
    `A${round2(outer)},${round2(outer)} 0 ${large} ${sweep} ${round2(p1.x)},${round2(p1.y)}`,
    `L${round2(p2.x)},${round2(p2.y)}`,
    `A${round2(inner)},${round2(inner)} 0 ${large} ${1 - sweep} ${round2(p3.x)},${round2(p3.y)}`,
    "Z",
  ].join("");
}

export function arcBounds(start: number, end: number, centerRoom: number): ArcBounds {
  const low = Math.min(start, end);
  const high = Math.max(start, end);
  const points: Point[] = [
    { x: -centerRoom, y: -centerRoom },
    { x: centerRoom, y: centerRoom },
    polar(low, 1),
    polar(high, 1),
  ];
  for (
    let quarter = Math.ceil(low / (Math.PI / 2));
    quarter * (Math.PI / 2) <= high;
    quarter += 1
  ) {
    points.push(polar(quarter * (Math.PI / 2), 1));
  }
  return {
    minX: Math.min(...points.map((point) => point.x)),
    maxX: Math.max(...points.map((point) => point.x)),
    minY: Math.min(...points.map((point) => point.y)),
    maxY: Math.max(...points.map((point) => point.y)),
  };
}

export function fitArc(width: number, height: number, bounds: ArcBounds, reach: number): ArcFrame {
  const spanX = bounds.maxX - bounds.minX;
  const spanY = bounds.maxY - bounds.minY;
  const scale = Math.max(0, Math.min(width / spanX, height / spanY));
  const radius = scale / reach;
  return {
    radius,
    cx: width / 2 - ((bounds.minX + bounds.maxX) / 2) * scale,
    cy: height / 2 - ((bounds.minY + bounds.maxY) / 2) * scale,
  };
}

export interface SankeyLayoutNode {
  readonly id: string;
  readonly label: string;
  readonly color?: string | undefined;
  readonly index: number;
  readonly column: number;
  readonly value: number;
  readonly x0: number;
  readonly x1: number;
  readonly y0: number;
  readonly y1: number;
}

export interface SankeyLayoutLink {
  readonly index: number;
  readonly source: string;
  readonly target: string;
  readonly value: number;
  readonly width: number;
  readonly y0: number;
  readonly y1: number;
  readonly d: string;
}

export function computeSankeyLayout(input: {
  nodes: readonly { id: string; label: string; color?: string | undefined }[];
  links: readonly { source: string; target: string; value: number }[];
  width: number;
  height: number;
  nodeWidth?: number;
  nodePadding?: number;
  align?: "left" | "right" | "center" | "justify";
}): { nodes: SankeyLayoutNode[]; links: SankeyLayoutLink[] } {
  const nodeWidth = input.nodeWidth ?? 14;
  const nodePadding = input.nodePadding ?? 12;
  const align = input.align ?? "justify";
  if (input.nodes.length === 0 || input.width <= 0 || input.height <= 0) {
    return { nodes: [], links: [] };
  }

  const nodeById = new Map<string, number>();
  input.nodes.forEach((node, index) => nodeById.set(node.id, index));

  const validLinks = input.links.filter(
    (link) =>
      link.value > 0 &&
      nodeById.has(link.source) &&
      nodeById.has(link.target) &&
      link.source !== link.target,
  );

  const inLinks = new Map<number, typeof validLinks>();
  const outLinks = new Map<number, typeof validLinks>();
  for (const link of validLinks) {
    const s = nodeById.get(link.source)!;
    const t = nodeById.get(link.target)!;
    outLinks.set(s, [...(outLinks.get(s) ?? []), link]);
    inLinks.set(t, [...(inLinks.get(t) ?? []), link]);
  }

  // Assign topological column depths with cycle guard.
  const depth = new Array<number>(input.nodes.length).fill(0);
  for (let pass = 0; pass < input.nodes.length; pass += 1) {
    let changed = false;
    for (const link of validLinks) {
      const s = nodeById.get(link.source)!;
      const t = nodeById.get(link.target)!;
      if (depth[t]! < depth[s]! + 1) {
        depth[t] = depth[s]! + 1;
        changed = true;
      }
    }
    if (!changed) break;
  }
  const maxDepth = Math.max(0, ...depth);

  // Align columns.
  const columns = depth.map((d, index) => {
    const hasOut = (outLinks.get(index)?.length ?? 0) > 0;
    const hasIn = (inLinks.get(index)?.length ?? 0) > 0;
    if (align === "justify" && !hasOut && maxDepth > 0) return maxDepth;
    if (align === "right" && !hasOut) return maxDepth;
    if (align === "center" && !hasIn && hasOut) return 0;
    return d;
  });

  const values = input.nodes.map((_, index) => {
    const sumIn = (inLinks.get(index) ?? []).reduce((acc, item) => acc + item.value, 0);
    const sumOut = (outLinks.get(index) ?? []).reduce((acc, item) => acc + item.value, 0);
    return Math.max(sumIn, sumOut, 1);
  });

  const colGroups = new Map<number, number[]>();
  columns.forEach((col, index) => {
    colGroups.set(col, [...(colGroups.get(col) ?? []), index]);
  });

  const colCount = Math.max(1, maxDepth + 1);
  const xStep = colCount > 1 ? (input.width - nodeWidth) / (colCount - 1) : 0;

  let ky = Number.POSITIVE_INFINITY;
  for (const group of colGroups.values()) {
    const totalVal = group.reduce((acc, index) => acc + values[index]!, 0);
    const available = Math.max(1, input.height - Math.max(0, group.length - 1) * nodePadding);
    if (totalVal > 0) ky = Math.min(ky, available / totalVal);
  }
  if (!Number.isFinite(ky) || ky <= 0) ky = 1;

  const y0s = new Array<number>(input.nodes.length).fill(0);
  const y1s = new Array<number>(input.nodes.length).fill(0);

  for (const group of colGroups.values()) {
    const totalHeight =
      group.reduce((acc, idx) => acc + values[idx]! * ky, 0) +
      Math.max(0, group.length - 1) * nodePadding;
    let cursor = Math.max(0, (input.height - totalHeight) / 2);
    for (const idx of group) {
      const h = Math.max(4, values[idx]! * ky);
      y0s[idx] = cursor;
      y1s[idx] = cursor + h;
      cursor += h + nodePadding;
    }
  }

  const nodes: SankeyLayoutNode[] = input.nodes.map((node, index) => {
    const col = columns[index]!;
    const x0 = colCount === 1 ? (input.width - nodeWidth) / 2 : col * xStep;
    return {
      id: node.id,
      label: node.label,
      color: node.color,
      index,
      column: col,
      value: values[index]!,
      x0,
      x1: x0 + nodeWidth,
      y0: y0s[index]!,
      y1: y1s[index]!,
    };
  });

  const sourceOffset = new Array<number>(input.nodes.length).fill(0);
  const targetOffset = new Array<number>(input.nodes.length).fill(0);

  const links: SankeyLayoutLink[] = validLinks.map((link, index) => {
    const sIdx = nodeById.get(link.source)!;
    const tIdx = nodeById.get(link.target)!;
    const sNode = nodes[sIdx]!;
    const tNode = nodes[tIdx]!;
    const w = Math.max(1.5, link.value * ky);
    const sy = sNode.y0 + sourceOffset[sIdx]! + w / 2;
    const ty = tNode.y0 + targetOffset[tIdx]! + w / 2;
    sourceOffset[sIdx] = sourceOffset[sIdx]! + w;
    targetOffset[tIdx] = targetOffset[tIdx]! + w;

    const x0 = sNode.x1;
    const x1 = tNode.x0;
    const mx = (x0 + x1) / 2;
    const d = `M${round2(x0)},${round2(sy)}C${round2(mx)},${round2(sy)} ${round2(mx)},${round2(ty)} ${round2(x1)},${round2(ty)}`;
    return {
      index,
      source: link.source,
      target: link.target,
      value: link.value,
      width: w,
      y0: sy,
      y1: ty,
      d,
    };
  });

  return { nodes, links };
}

export interface SunburstNodeInput {
  readonly id?: string | undefined;
  readonly label: string;
  readonly value?: number | undefined;
  readonly color?: string | undefined;
  readonly children?: readonly SunburstNodeInput[] | undefined;
}

export interface SunburstArcNode {
  readonly id: string;
  readonly label: string;
  readonly color?: string | undefined;
  readonly value: number;
  readonly depth: number;
  readonly rootIndex: number;
  readonly x0: number;
  readonly x1: number;
  readonly path: readonly string[];
  readonly hasChildren: boolean;
}

function subtreeValue(node: SunburstNodeInput): number {
  if (!node.children || node.children.length === 0) {
    return typeof node.value === "number" && Number.isFinite(node.value) && node.value > 0
      ? node.value
      : 0;
  }
  const childSum = node.children.reduce((acc, child) => acc + subtreeValue(child), 0);
  if (childSum > 0) return childSum;
  return typeof node.value === "number" && Number.isFinite(node.value) && node.value > 0
    ? node.value
    : 0;
}

export function computeSunburstLayout(root: SunburstNodeInput): {
  total: number;
  maxDepth: number;
  arcs: SunburstArcNode[];
} {
  const total = subtreeValue(root);
  if (total <= 0) return { total: 0, maxDepth: 0, arcs: [] };
  const arcs: SunburstArcNode[] = [];
  let maxDepth = 0;

  const walk = (
    node: SunburstNodeInput,
    depth: number,
    startAngle: number,
    endAngle: number,
    rootIndex: number,
    parentPath: readonly string[],
    siblingIndex: number,
  ) => {
    const id = node.id ?? `${parentPath.join("/")}/${node.label}-${siblingIndex}`;
    const value = subtreeValue(node);
    if (value <= 0) return;
    const path = [...parentPath, node.label];
    if (depth > 0) {
      maxDepth = Math.max(maxDepth, depth);
      arcs.push({
        id,
        label: node.label,
        color: node.color,
        value,
        depth,
        rootIndex,
        x0: startAngle,
        x1: endAngle,
        path,
        hasChildren: Boolean(node.children && node.children.length > 0),
      });
    }
    if (!node.children || node.children.length === 0) return;
    let cursor = startAngle;
    const span = endAngle - startAngle;
    node.children.forEach((child, idx) => {
      const childValue = subtreeValue(child);
      if (childValue <= 0) return;
      const nextAngle = cursor + (childValue / value) * span;
      walk(child, depth + 1, cursor, nextAngle, depth === 0 ? idx : rootIndex, path, idx);
      cursor = nextAngle;
    });
  };

  walk(root, 0, 0, TAU, 0, [], 0);
  return { total, maxDepth, arcs };
}

export function sparklineBarSegment(
  center: number,
  barWidth: number,
  y: number,
  baselineY: number,
  radius: number,
): string {
  const height = Math.abs(baselineY - y);
  if (height === 0 || barWidth <= 0) return "";
  const left = round2(center - barWidth / 2);
  const right = round2(center + barWidth / 2);
  const corner = Math.min(radius, barWidth / 2, height);
  const tip = round2(y);
  const base = round2(baselineY);
  if (corner <= 0) return `M${left},${base}V${tip}H${right}V${base}Z`;
  const direction = y < baselineY ? 1 : -1;
  const sweep = y < baselineY ? 1 : 0;
  const rounded = round2(corner);
  const shoulder = round2(tip + direction * corner);
  return [
    `M${left},${base}V${shoulder}`,
    `A${rounded},${rounded} 0 0 ${sweep} ${round2(left + corner)},${tip}`,
    `H${round2(right - corner)}`,
    `A${rounded},${rounded} 0 0 ${sweep} ${right},${shoulder}`,
    `V${base}Z`,
  ].join("");
}
