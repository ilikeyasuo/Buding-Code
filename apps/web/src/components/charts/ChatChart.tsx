import { AreaChart } from "./AreaChart";
import { BarChart } from "./BarChart";
import { CandlestickChart } from "./CandlestickChart";
import { ComposedChart, type ComposedSeries } from "./ComposedChart";
import { FunnelChart, type FunnelStage } from "./FunnelChart";
import { GanttChart } from "./GanttChart";
import { Gauge } from "./Gauge";
import { HeatmapChart } from "./HeatmapChart";
import { LineChart } from "./LineChart";
import { PieChart } from "./PieChart";
import { RadarChart } from "./RadarChart";
import { RadialBarChart } from "./RadialBarChart";
import { RingChart, type RingEntry } from "./RingChart";
import { SankeyChart, type SankeyData } from "./SankeyChart";
import { ScatterChart } from "./ScatterChart";
import { Sparkline } from "./Sparkline";
import { SunburstChart, type SunburstNode } from "./SunburstChart";
import { formatValue as defaultFormatValue } from "./chart-format";
import { normalizeChatChartDate } from "./chart-spec";
import type {
  ChartCell,
  ChartRow,
  ChartSeries,
  ChartValueFormat,
  ChartX,
  ChatChartCell,
  ChatChartFit,
  ChatChartRow,
  ChatChartSpec,
} from "./chart-types";
import type { GanttScale, GanttTask } from "./gantt-math";

export type ExtendedChatChartPayload =
  | Readonly<{ kind: "spec"; spec: ChatChartSpec }>
  | Readonly<{
      kind: "composed";
      title: string;
      unit?: string | undefined;
      xKey: string;
      xLabel?: string | undefined;
      series: readonly ComposedSeries[];
      data: readonly ChartRow[];
    }>
  | Readonly<{
      kind: "sparkline";
      title: string;
      unit?: string | undefined;
      variant?: "line" | "area" | "bar" | undefined;
      values: readonly (number | null)[];
    }>
  | Readonly<{
      kind: "ring";
      title: string;
      unit?: string | undefined;
      entries: readonly RingEntry[];
    }>
  | Readonly<{
      kind: "radial-bar";
      title: string;
      unit?: string | undefined;
      variant?: "bars" | "rings" | undefined;
      xKey: string;
      series: readonly ChartSeries[];
      data: readonly ChartRow[];
    }>
  | Readonly<{
      kind: "sunburst";
      title: string;
      unit?: string | undefined;
      root: SunburstNode;
    }>;

export type { ChatChartFit };

export type ChatChartProps = Readonly<{
  spec: ChatChartSpec;
  title?: string | undefined;
  fit?: ChatChartFit | undefined;
  showExport?: boolean | undefined;
}>;

const DAY_MS = 86_400_000;
const LEGEND_ROOM = 40;
const NARROW_LEGEND_ROOM = 72;
const MIN_PLOT = 48;
const RADAR_LEVELS = 5;
const NICE_STEPS = [1, 2, 2.5, 5, 10];
const CURRENCY_CODES = new Set(
  typeof Intl.supportedValuesOf === "function"
    ? Intl.supportedValuesOf("currency")
    : ["USD", "EUR", "GBP", "JPY", "CNY"],
);
const PREFIX_SYMBOL = /^[$€£¥]$/u;
const PERCENT_UNIT = /^(%|percent|pct)$/iu;
const MONTH_ONLY = /^\d{4}-\d{2}$/u;
const DAY_ONLY = /^\d{4}-\d{2}-\d{2}$/u;

const columnKey = (index: number) => `c${index}`;

function suffixUnit(unit: string): string | undefined {
  if (
    unit === "" ||
    CURRENCY_CODES.has(unit) ||
    PERCENT_UNIT.test(unit) ||
    PREFIX_SYMBOL.test(unit)
  ) {
    return undefined;
  }
  return unit;
}

export function unitFormat(unit: string): ChartValueFormat {
  if (unit === "") return defaultFormatValue;
  if (CURRENCY_CODES.has(unit)) {
    const whole = new Intl.NumberFormat(undefined, {
      style: "currency",
      currency: unit,
      minimumFractionDigits: 0,
      maximumFractionDigits: 0,
    });
    const cents = new Intl.NumberFormat(undefined, {
      style: "currency",
      currency: unit,
      maximumFractionDigits: 2,
    });
    return (value) => (Number.isInteger(value) ? whole : cents).format(value);
  }
  if (PERCENT_UNIT.test(unit)) return (value) => `${defaultFormatValue(value)}%`;
  if (PREFIX_SYMBOL.test(unit)) return (value) => `${unit}${defaultFormatValue(value)}`;
  return (value) => `${defaultFormatValue(value)} ${unit}`;
}

function isDateColumn(rows: readonly ChatChartRow[], index: number): boolean {
  return (
    rows.length > 0 &&
    rows.every((row) => {
      const cell = row[index];
      return typeof cell === "string" && normalizeChatChartDate(cell) !== undefined;
    })
  );
}

function chartDate(text: string): Date {
  const value = normalizeChatChartDate(text) ?? text;
  if (MONTH_ONLY.test(value)) return new Date(`${value}-01T00:00`);
  if (DAY_ONLY.test(value)) return new Date(`${value}T00:00`);
  return new Date(value);
}

function chartCell(cell: ChatChartCell, asDate: boolean): ChartCell {
  return asDate && typeof cell === "string" ? chartDate(cell) : cell;
}

function chartRows(spec: ChatChartSpec, datesInFirstColumn: boolean): ChartRow[] {
  const firstIsDate = datesInFirstColumn && isDateColumn(spec.rows, 0);
  return spec.rows.map((row) =>
    Object.fromEntries(
      row.map((cell, index) => [columnKey(index), chartCell(cell, index === 0 && firstIsDate)]),
    ),
  );
}

function valueSeries(spec: ChatChartSpec): ChartSeries[] {
  return spec.columns.slice(1).map((label, index) => ({ key: columnKey(index + 1), label }));
}

function text(cell: ChatChartCell | undefined): string {
  return cell === null || cell === undefined ? "" : String(cell);
}

function amount(cell: ChatChartCell | undefined): number {
  return typeof cell === "number" ? cell : 0;
}

function funnelStages(spec: ChatChartSpec): FunnelStage[] {
  return spec.rows.map((row) => ({ label: text(row[0]), value: amount(row[1]) }));
}

function sankeyData(spec: ChatChartSpec): SankeyData {
  const names = [...new Set(spec.rows.flatMap((row) => [text(row[0]), text(row[1])]))];
  return {
    nodes: names.map((name) => ({ id: name, label: name })),
    links: spec.rows.map((row) => ({
      source: text(row[0]),
      target: text(row[1]),
      value: amount(row[2]),
    })),
  };
}

function distinctGroups(spec: ChatChartSpec, index: number): ChartSeries[] {
  const names = [
    ...new Set(spec.rows.map((row) => text(row[index])).filter((name) => name !== "")),
  ];
  return names.map((name) => ({ key: name, label: name }));
}

function ganttInput(value: string): ChartX {
  return DAY_ONLY.test(value) ? value : chartDate(value);
}

function ganttTasks(spec: ChatChartSpec): GanttTask[] {
  return spec.rows.map((row, index) => {
    const group = text(row[3]);
    return {
      id: `task-${index}`,
      name: text(row[0]),
      start: ganttInput(text(row[1])),
      end: ganttInput(text(row[2])),
      ...(group === "" ? {} : { group }),
    };
  });
}

function ganttTimes(spec: ChatChartSpec): number[] {
  return spec.rows.flatMap((row) => [
    chartDate(text(row[1])).getTime(),
    chartDate(text(row[2])).getTime(),
  ]);
}

function ganttScale(spec: ChatChartSpec): GanttScale {
  const times = ganttTimes(spec);
  if (times.length === 0) return "week";
  const days = (Math.max(...times) - Math.min(...times)) / DAY_MS;
  if (days <= 21) return "day";
  return days <= 120 ? "week" : "month";
}

function ganttFocus(spec: ChatChartSpec): Date | undefined {
  const times = ganttTimes(spec);
  if (times.length === 0) return undefined;
  const first = Math.min(...times);
  const now = Date.now();
  if (now >= first && now <= Math.max(...times) + DAY_MS) return undefined;
  return new Date(first);
}

function radarMax(spec: ChatChartSpec): number {
  const high = Math.max(0, ...spec.rows.flatMap((row) => row.slice(1).map(amount)));
  if (high === 0) return RADAR_LEVELS;
  const raw = high / RADAR_LEVELS;
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const step =
    NICE_STEPS.map((factor) => factor * magnitude).find((candidate) => candidate >= raw) ?? raw;
  return step * RADAR_LEVELS;
}

function plotSize(
  fit: ChatChartFit | undefined,
  legend: boolean,
): { height?: number; legend?: boolean } {
  if (!fit) return {};
  const shown = fit.legend && legend;
  const room = fit.narrow ? NARROW_LEGEND_ROOM : LEGEND_ROOM;
  return { height: Math.max(MIN_PLOT, fit.height - (shown ? room : 0)), legend: shown };
}

function fullSize(fit: ChatChartFit | undefined): { height?: number } {
  return fit ? { height: Math.max(MIN_PLOT, fit.height) } : {};
}

function sideLegendSize(fit: ChatChartFit | undefined): { height?: number; legend?: boolean } {
  return fit ? { height: Math.max(MIN_PLOT, fit.height), legend: fit.legend && !fit.narrow } : {};
}

function gaugeMax(spec: ChatChartSpec): number {
  const max = spec.rows[0]?.[1];
  if (typeof max === "number") return max;
  return Math.max(100, amount(spec.rows[0]?.[0]));
}

export function ChatChart({ spec, title: titleProp, fit, showExport = false }: ChatChartProps) {
  const title = titleProp ?? spec.title;
  const format = unitFormat(spec.unit);
  const datedRows = chartRows(spec, true);
  const rows = chartRows(spec, false);
  const series = valueSeries(spec);
  const column = (index: number) => spec.columns[index] ?? "";
  const xLabel = column(0);
  const seriesSize = plotSize(fit, series.length > 1);

  switch (spec.type) {
    case "line":
      return (
        <LineChart
          title={title}
          data={datedRows}
          x={columnKey(0)}
          xLabel={xLabel}
          series={series}
          {...seriesSize}
          formatValue={format}
          showExport={showExport}
        />
      );
    case "area":
      return (
        <AreaChart
          title={title}
          data={datedRows}
          x={columnKey(0)}
          xLabel={xLabel}
          series={series}
          {...seriesSize}
          formatValue={format}
          showExport={showExport}
        />
      );
    case "bar":
      return (
        <BarChart
          title={title}
          data={rows}
          x={columnKey(0)}
          xLabel={xLabel}
          series={series}
          stacked={spec.stacked}
          orientation={spec.horizontal ? "horizontal" : "vertical"}
          {...seriesSize}
          formatValue={format}
          showExport={showExport}
        />
      );
    case "radar":
      return (
        <RadarChart
          title={title}
          max={radarMax(spec)}
          levels={RADAR_LEVELS}
          data={rows}
          x={columnKey(0)}
          xLabel={xLabel}
          series={series}
          {...seriesSize}
          formatValue={format}
          showExport={showExport}
        />
      );
    case "pie":
      return (
        <PieChart
          title={title}
          data={rows}
          label={columnKey(0)}
          value={columnKey(1)}
          labelHeader={xLabel}
          valueLabel={column(1)}
          innerRadius={0.62}
          {...sideLegendSize(fit)}
          formatValue={format}
          centerUnit={suffixUnit(spec.unit)}
          showExport={showExport}
        />
      );
    case "funnel":
      return (
        <FunnelChart
          title={title}
          data={funnelStages(spec)}
          valueLabel={column(1)}
          {...fullSize(fit)}
          formatValue={format}
          showExport={showExport}
        />
      );
    case "scatter": {
      const scatterSeries =
        spec.columns.length > 2
          ? distinctGroups(spec, 2)
          : [{ key: columnKey(1), label: column(1) }];
      return (
        <ScatterChart
          title={title}
          data={rows}
          x={columnKey(0)}
          y={columnKey(1)}
          xLabel={xLabel}
          yLabel={column(1)}
          series={scatterSeries}
          {...(spec.columns.length > 2 ? { group: columnKey(2) } : {})}
          {...plotSize(fit, spec.columns.length > 2)}
          formatValue={format}
          showExport={showExport}
        />
      );
    }
    case "heatmap":
      return (
        <HeatmapChart
          title={title}
          data={datedRows}
          x={columnKey(0)}
          xLabel={xLabel}
          value={columnKey(1)}
          valueLabel={column(1)}
          formatValue={format}
          showExport={showExport}
        />
      );
    case "sankey":
      return (
        <SankeyChart
          title={title}
          data={sankeyData(spec)}
          valueLabel={column(2)}
          {...fullSize(fit)}
          formatValue={format}
          showExport={showExport}
        />
      );
    case "gauge":
      return (
        <Gauge
          title={title}
          label={xLabel}
          value={amount(spec.rows[0]?.[0])}
          min={0}
          max={gaugeMax(spec)}
          {...fullSize(fit)}
          formatValue={format}
          showExport={showExport}
        />
      );
    case "candlestick":
      return (
        <CandlestickChart
          title={title}
          data={datedRows}
          x={columnKey(0)}
          xLabel={xLabel}
          open={columnKey(1)}
          high={columnKey(2)}
          low={columnKey(3)}
          close={columnKey(4)}
          {...(spec.columns.length > 5 ? { volume: columnKey(5) } : {})}
          {...(fit ? { ...fullSize(fit), legend: false } : {})}
          formatValue={format}
          showExport={showExport}
        />
      );
    case "gantt":
      return (
        <GanttChart
          title={title}
          tasks={ganttTasks(spec)}
          groups={distinctGroups(spec, 3)}
          labelTitle={xLabel}
          scale={ganttScale(spec)}
          focus={ganttFocus(spec)}
          {...(fit ? { legend: fit.legend && !fit.narrow } : {})}
          showExport={showExport}
        />
      );
  }
}

export function ExtendedChatChart({
  payload,
  fit,
  showExport = false,
}: {
  readonly payload: ExtendedChatChartPayload;
  readonly fit?: ChatChartFit | undefined;
  readonly showExport?: boolean | undefined;
}) {
  switch (payload.kind) {
    case "spec":
      return <ChatChart spec={payload.spec} fit={fit} showExport={showExport} />;
    case "composed":
      return (
        <ComposedChart
          title={payload.title}
          data={payload.data}
          x={payload.xKey}
          xLabel={payload.xLabel}
          series={payload.series}
          formatValue={unitFormat(payload.unit ?? "")}
          {...plotSize(fit, payload.series.length > 1)}
          showExport={showExport}
        />
      );
    case "sparkline":
      return (
        <Sparkline
          title={payload.title}
          data={payload.values}
          variant={payload.variant}
          formatValue={unitFormat(payload.unit ?? "")}
          height={fit ? Math.min(84, fit.height) : 64}
        />
      );
    case "ring":
      return (
        <RingChart
          title={payload.title}
          data={payload.entries}
          formatValue={unitFormat(payload.unit ?? "")}
          {...sideLegendSize(fit)}
          showExport={showExport}
        />
      );
    case "radial-bar":
      return (
        <RadialBarChart
          title={payload.title}
          data={payload.data}
          x={payload.xKey}
          series={payload.series}
          variant={payload.variant}
          formatValue={unitFormat(payload.unit ?? "")}
          {...plotSize(fit, payload.series.length > 1)}
          showExport={showExport}
        />
      );
    case "sunburst":
      return (
        <SunburstChart
          title={payload.title}
          data={payload.root}
          formatValue={unitFormat(payload.unit ?? "")}
          {...fullSize(fit)}
          showExport={showExport}
        />
      );
  }
}
