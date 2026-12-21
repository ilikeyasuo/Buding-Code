import type { ChartCell, ChartRow, ChartSeries, ChartX } from "./chart-types";

const COMPACT_FROM = 10_000;
const DAY_MS = 86_400_000;

const fullNumber = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });
const compactNumber = new Intl.NumberFormat(undefined, {
  notation: "compact",
  maximumFractionDigits: 1,
});
const dayAndMonth = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
const monthOnly = new Intl.DateTimeFormat(undefined, { month: "short" });
const monthAndYear = new Intl.DateTimeFormat(undefined, { month: "short", year: "numeric" });
const yearOnly = new Intl.DateTimeFormat(undefined, { year: "numeric" });
const hourAndMinute = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const dateAndTime = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});
const fullDate = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  year: "numeric",
});

export function formatValue(value: number): string {
  return fullNumber.format(value);
}

export function axisValueFormat(ticks: readonly number[]): (value: number) => string {
  const largest = Math.max(0, ...ticks.map((tick) => Math.abs(tick)));
  return largest >= COMPACT_FROM ? (value) => compactNumber.format(value) : formatValue;
}

export function formatX(value: ChartX): string {
  if (value instanceof Date) return fullDate.format(value);
  if (typeof value === "number") return formatValue(value);
  return value;
}

export function timeTickFormat(spanMs: number): (value: Date) => string {
  if (spanMs <= 2 * DAY_MS) {
    return (value) => (isMidnight(value) ? dayAndMonth : hourAndMinute).format(value);
  }
  if (spanMs <= 120 * DAY_MS) return (value) => dayAndMonth.format(value);
  if (spanMs <= 730 * DAY_MS) {
    return (value) => (value.getMonth() === 0 ? monthAndYear : monthOnly).format(value);
  }
  return (value) => yearOnly.format(value);
}

export function numericCell(cell: ChartCell): number | null {
  return typeof cell === "number" && Number.isFinite(cell) ? cell : null;
}

export function titleFormat(values: readonly ChartX[]): (value: ChartX) => string {
  const times = values.flatMap((value) => (value instanceof Date ? [value.getTime()] : []));
  if (times.length !== values.length || times.length === 0) return formatX;
  const span = Math.max(...times) - Math.min(...times);
  if (span > 2 * DAY_MS) return formatX;
  return (value) => (value instanceof Date ? dateAndTime.format(value) : formatX(value));
}

export function isMidnight(value: Date): boolean {
  return value.getHours() === 0 && value.getMinutes() === 0;
}

function escapeCsvCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  const raw = value instanceof Date ? value.toISOString() : String(value);
  if (/[",\n\r]/u.test(raw)) {
    return `"${raw.replaceAll('"', '""')}"`;
  }
  return raw;
}

export function chartRowsToCsv(
  columns: readonly string[],
  rows: readonly (readonly unknown[])[],
): string {
  const header = columns.map(escapeCsvCell).join(",");
  const body = rows.map((row) => row.map(escapeCsvCell).join(","));
  return [header, ...body].join("\n");
}

export function chartFrameToCsv(
  data: readonly ChartRow[],
  xKey: string,
  xLabel: string,
  series: readonly ChartSeries[],
): string {
  const columns = [xLabel || xKey, ...series.map((entry) => entry.label)];
  const rows = data.map((row) => [row[xKey], ...series.map((entry) => row[entry.key])]);
  return chartRowsToCsv(columns, rows);
}

function slugFilename(title: string, extension: string): string {
  const clean = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 64);
  return `${clean || "chart"}.${extension}`;
}

export function downloadChartCsv(title: string, csv: string): void {
  if (typeof document === "undefined") return;
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = slugFilename(title, "csv");
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1_000);
}

export function exportChartSvgAsPng(
  container: HTMLElement | null,
  title: string,
  background?: string,
): void {
  if (!container || typeof document === "undefined") return;
  const svg = container.querySelector("svg");
  if (!svg) return;
  const rect = svg.getBoundingClientRect();
  const width = Math.max(1, Math.round(rect.width || Number(svg.getAttribute("width")) || 640));
  const height = Math.max(1, Math.round(rect.height || Number(svg.getAttribute("height")) || 320));
  const clone = svg.cloneNode(true) as SVGSVGElement;
  clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  clone.setAttribute("width", String(width));
  clone.setAttribute("height", String(height));
  if (!clone.getAttribute("viewBox")) {
    clone.setAttribute("viewBox", `0 0 ${width} ${height}`);
  }
  const serialized = new XMLSerializer().serializeToString(clone);
  const svgBlob = new Blob([serialized], { type: "image/svg+xml;charset=utf-8" });
  const svgUrl = URL.createObjectURL(svgBlob);
  const image = new Image();
  image.onload = () => {
    const scale = Math.min(2, window.devicePixelRatio || 2);
    const canvas = document.createElement("canvas");
    canvas.width = width * scale;
    canvas.height = height * scale;
    const ctx = canvas.getContext("2d");
    if (ctx) {
      ctx.scale(scale, scale);
      ctx.fillStyle = background ?? (getComputedStyle(container).backgroundColor || "#ffffff");
      ctx.fillRect(0, 0, width, height);
      ctx.drawImage(image, 0, 0, width, height);
      const pngUrl = canvas.toDataURL("image/png");
      const link = document.createElement("a");
      link.href = pngUrl;
      link.download = slugFilename(title, "png");
      link.click();
    }
    URL.revokeObjectURL(svgUrl);
  };
  image.onerror = () => URL.revokeObjectURL(svgUrl);
  image.src = svgUrl;
}
