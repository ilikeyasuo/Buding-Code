import type { ChartX } from "./chart-types";

export type GanttScale = "day" | "week" | "month";
export type GanttTier = "month" | "week" | "day";
export type GanttRange = Readonly<{ start: number; end: number }>;
export type GanttLinkType = "FS" | "SS" | "FF" | "SF";

export type GanttDependencyInput = string | Readonly<{ id: string; type?: GanttLinkType }>;
export type GanttSegmentInput = Readonly<{
  start: ChartX;
  end?: ChartX | undefined;
  group?: string | undefined;
}>;

export type GanttTask = Readonly<{
  id: string;
  name: string;
  description?: string | undefined;
  start?: ChartX | undefined;
  end?: ChartX | undefined;
  group?: string | undefined;
  progress?: number | undefined;
  segments?: readonly GanttSegmentInput[] | undefined;
  dependencies?: readonly GanttDependencyInput[] | undefined;
}>;

export type GanttSegment = Readonly<{
  key: string;
  row: number;
  from: number;
  to: number;
  start: Date;
  end: Date;
  timed: boolean;
  group: string | undefined;
  progress: number | undefined;
}>;

export type GanttRow = Readonly<{
  id: string;
  index: number;
  name: string;
  description: string | undefined;
  group: string | undefined;
  progress: number | undefined;
  segments: readonly GanttSegment[];
  dependencies: readonly { id: string; type: GanttLinkType }[];
  from: number | null;
  to: number | null;
}>;

export type GanttLinkEnds = Readonly<{
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  type: GanttLinkType;
}>;

export type GanttLinkGeometry = Readonly<{ d: string; arrow: string; length: number }>;

export const GANTT_SCALES: readonly GanttScale[] = ["day", "week", "month"];

const DAY_MS = 86_400_000;
const MIN_TIMED_DAYS = 1 / 288;
const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/u;
const STUB = 10;
const CORNER_RADIUS = 6;
const ARROW_SIZE = 6;

export function ganttStartOfDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

export function ganttAddDays(date: Date, days: number): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
}

export function ganttDayOffset(from: Date, to: Date): number {
  const start = Date.UTC(from.getFullYear(), from.getMonth(), from.getDate());
  const end = Date.UTC(to.getFullYear(), to.getMonth(), to.getDate());
  return Math.round((end - start) / DAY_MS);
}

export function ganttDayValue(today: Date, date: Date): number {
  const seconds = date.getHours() * 3600 + date.getMinutes() * 60 + date.getSeconds();
  return ganttDayOffset(today, date) + seconds / 86_400;
}

export function ganttIsDateOnly(value: ChartX): boolean {
  return typeof value === "string" && DATE_ONLY.test(value.trim());
}

export function ganttDate(value: ChartX | undefined): Date | null {
  if (value === undefined) return null;
  if (typeof value === "string") {
    const match = DATE_ONLY.exec(value.trim());
    if (match) return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  }
  const date = value instanceof Date ? new Date(value.getTime()) : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function ganttIsWeekend(date: Date): boolean {
  const day = date.getDay();
  return day === 0 || day === 6;
}

export function ganttTierTicks(tier: GanttTier, start: Date, end: Date, weekStartsOn = 1): Date[] {
  const ticks: Date[] = [];
  const last = ganttStartOfDay(end).getTime();
  let day = ganttStartOfDay(start);
  if (tier === "month") {
    if (day.getDate() !== 1) day = new Date(day.getFullYear(), day.getMonth() + 1, 1);
    while (day.getTime() <= last) {
      ticks.push(day);
      day = new Date(day.getFullYear(), day.getMonth() + 1, 1);
    }
    return ticks;
  }
  if (tier === "week") day = ganttAddDays(day, (weekStartsOn - day.getDay() + 7) % 7);
  const step = tier === "week" ? 7 : 1;
  while (day.getTime() <= last) {
    ticks.push(day);
    day = ganttAddDays(day, step);
  }
  return ticks;
}

function clampProgress(value: number | undefined): number | undefined {
  if (value === undefined || !Number.isFinite(value)) return undefined;
  return Math.min(1, Math.max(0, value));
}

function endValue(
  today: Date,
  start: number,
  startInput: ChartX,
  endInput: ChartX | undefined,
): number {
  const timed = !ganttIsDateOnly(startInput);
  if (endInput === undefined) return start + (timed ? MIN_TIMED_DAYS : 1);
  const end = ganttDate(endInput);
  if (!end) return start + (timed ? MIN_TIMED_DAYS : 1);
  const value = ganttIsDateOnly(endInput)
    ? ganttDayValue(today, end) + 1
    : ganttDayValue(today, end);
  return Math.max(value, start + MIN_TIMED_DAYS);
}

export function ganttRows(tasks: readonly GanttTask[], today: Date): GanttRow[] {
  return tasks.map((task, index) => {
    const inputs: GanttSegmentInput[] =
      task.segments && task.segments.length > 0
        ? [...task.segments]
        : task.start === undefined
          ? []
          : [{ start: task.start, end: task.end, group: task.group }];

    const rawSegments = inputs.flatMap((input, segIndex) => {
      const start = ganttDate(input.start);
      if (!start) return [];
      const from = ganttDayValue(today, start);
      const to = endValue(today, from, input.start, input.end);
      const timed = !ganttIsDateOnly(input.start);
      const end = timed ? new Date(today.getTime() + to * DAY_MS) : (ganttDate(input.end) ?? start);
      return [
        {
          key: `${task.id}:${segIndex}`,
          row: index,
          from,
          to,
          start,
          end,
          timed,
          group: input.group ?? task.group,
        },
      ];
    });

    const from = rawSegments.length > 0 ? Math.min(...rawSegments.map((s) => s.from)) : null;
    const to = rawSegments.length > 0 ? Math.max(...rawSegments.map((s) => s.to)) : null;
    const progress = clampProgress(task.progress);
    const edge =
      progress === undefined || from === null || to === null ? null : from + progress * (to - from);

    return {
      id: task.id,
      index,
      name: task.name,
      description: task.description,
      group: task.group,
      progress,
      segments: rawSegments.map((segment) => ({
        ...segment,
        progress:
          edge === null
            ? undefined
            : Math.min(
                1,
                Math.max(
                  0,
                  (edge - segment.from) / Math.max(segment.to - segment.from, MIN_TIMED_DAYS),
                ),
              ),
      })),
      dependencies: (task.dependencies ?? []).map((dep) =>
        typeof dep === "string"
          ? { id: dep, type: "FS" as const }
          : { id: dep.id, type: dep.type ?? "FS" },
      ),
      from,
      to,
    };
  });
}

export function ganttExtent(
  rows: readonly GanttRow[],
  extra: readonly number[],
): GanttRange | null {
  const values = [
    ...rows.flatMap((row) => (row.from === null || row.to === null ? [] : [row.from, row.to])),
    ...extra,
  ];
  if (values.length === 0) return null;
  return { start: Math.min(...values), end: Math.max(...values) };
}

type GanttPoint = readonly [number, number];

function ganttExitDirection(type: GanttLinkType): 1 | -1 {
  return type.startsWith("F") ? 1 : -1;
}

function ganttEntryDirection(type: GanttLinkType): 1 | -1 {
  return type.endsWith("S") ? 1 : -1;
}

function verticalRun(out: 1 | -1, into: 1 | -1, s0: number, s1: number): number | null {
  if (out === 1 && into === 1) return s0 <= s1 ? s0 : null;
  if (out === -1 && into === 1) return Math.min(s0, s1);
  if (out === 1 && into === -1) return Math.max(s0, s1);
  return s0 >= s1 ? s0 : null;
}

function round(value: number): number {
  return Math.round(value * 100) / 100;
}

function simplify(points: readonly GanttPoint[]): GanttPoint[] {
  const result: GanttPoint[] = [];
  for (const point of points) {
    const previous = result.at(-1);
    if (previous && previous[0] === point[0] && previous[1] === point[1]) continue;
    const before = result.at(-2);
    if (
      previous &&
      before &&
      ((before[0] === previous[0] && previous[0] === point[0]) ||
        (before[1] === previous[1] && previous[1] === point[1]))
    ) {
      result[result.length - 1] = point;
      continue;
    }
    result.push(point);
  }
  return result;
}

export function ganttLinkGeometry(
  ends: GanttLinkEnds,
  rowHeight: number,
  dropInto: number,
): GanttLinkGeometry {
  const { x0, y0, x1, y1, type } = ends;
  const out = ganttExitDirection(type);
  const into = ganttEntryDirection(type);
  const s0 = x0 + out * STUB;
  const s1 = x1 - into * STUB;
  const run = verticalRun(out, into, s0, s1);
  let rawPoints: GanttPoint[];
  if (run === null && out === 1 && into === 1 && x1 >= x0 - STUB && y1 !== y0) {
    const x = Math.max(s0, x1 + STUB);
    const yEnd = y1 > y0 ? y1 - dropInto : y1 + dropInto;
    rawPoints = [
      [x0, y0],
      [x, y0],
      [x, yEnd],
    ];
  } else if (run !== null) {
    rawPoints = [
      [x0, y0],
      [run, y0],
      [run, y1],
      [x1, y1],
    ];
  } else {
    const middle = y1 >= y0 ? y0 + rowHeight / 2 : y0 - rowHeight / 2;
    rawPoints = [
      [x0, y0],
      [s0, y0],
      [s0, middle],
      [s1, middle],
      [s1, y1],
      [x1, y1],
    ];
  }

  const route = simplify(rawPoints);
  const last = route.at(-1) ?? [x1, y1];
  const before = route.at(-2) ?? [x0, y0];
  const dxRaw = last[0] - before[0];
  const dyRaw = last[1] - before[1];
  const len = Math.hypot(dxRaw, dyRaw) || 1;
  const dx = dxRaw / len;
  const dy = dyRaw / len;

  const trimmed: GanttPoint[] =
    route.length > 0
      ? [...route.slice(0, -1), [last[0] - dx * ARROW_SIZE * 0.8, last[1] - dy * ARROW_SIZE * 0.8]]
      : [];

  let d = "";
  if (trimmed.length > 0) {
    d = `M${round(trimmed[0]![0])},${round(trimmed[0]![1])}`;
    for (let i = 1; i < trimmed.length; i += 1) {
      const prev = trimmed[i - 1]!;
      const curr = trimmed[i]!;
      const next = trimmed[i + 1];
      if (!next) {
        d += `L${round(curr[0])},${round(curr[1])}`;
        continue;
      }
      const inLen = Math.hypot(curr[0] - prev[0], curr[1] - prev[1]);
      const outLen = Math.hypot(next[0] - curr[0], next[1] - curr[1]);
      const radius = Math.min(CORNER_RADIUS, inLen / 2, outLen / 2);
      if (radius <= 0) {
        d += `L${round(curr[0])},${round(curr[1])}`;
        continue;
      }
      const ax = curr[0] - ((curr[0] - prev[0]) / inLen) * radius;
      const ay = curr[1] - ((curr[1] - prev[1]) / inLen) * radius;
      const bx = curr[0] + ((next[0] - curr[0]) / outLen) * radius;
      const by = curr[1] + ((next[1] - curr[1]) / outLen) * radius;
      d += `L${round(ax)},${round(ay)}Q${round(curr[0])},${round(curr[1])} ${round(bx)},${round(by)}`;
    }
  }

  const half = ARROW_SIZE * 0.6;
  const bx = last[0] - dx * ARROW_SIZE;
  const by = last[1] - dy * ARROW_SIZE;
  const arrow = `M${round(last[0])},${round(last[1])}L${round(bx - dy * half)},${round(by + dx * half)}L${round(bx + dy * half)},${round(by - dx * half)}Z`;

  let total = 0;
  for (let i = 1; i < trimmed.length; i += 1) {
    const prev = trimmed[i - 1]!;
    const curr = trimmed[i]!;
    total += Math.hypot(curr[0] - prev[0], curr[1] - prev[1]);
  }

  return { d, arrow, length: total };
}
