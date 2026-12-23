import type { OpenBotGoogleApp } from "@t3tools/contracts";

export type ChartX = string | number | Date;
export type ChartCell = ChartX | null | undefined;
export type ChartRow = Readonly<Record<string, ChartCell>>;

export type ChartSeries = Readonly<{
  key: string;
  label: string;
  color?: string | undefined;
}>;

export type ComposedKind = "bar" | "line" | "area";

export type ComposedSeries = Readonly<{
  key: string;
  label: string;
  kind: ComposedKind;
  color?: string | undefined;
}>;

export type RingEntry = Readonly<{
  label: string;
  value: number;
  max: number;
  color?: string | undefined;
}>;

export type SunburstNode = Readonly<{
  id?: string | undefined;
  label: string;
  value?: number | undefined;
  color?: string | undefined;
  children?: readonly SunburstNode[] | undefined;
}>;

export const CHAT_CHART_TYPES = [
  "line",
  "area",
  "bar",
  "pie",
  "radar",
  "funnel",
  "scatter",
  "heatmap",
  "sankey",
  "gauge",
  "candlestick",
  "gantt",
] as const;

export type ChatChartType = (typeof CHAT_CHART_TYPES)[number];

export const EXTENDED_CHART_TYPES = [
  ...CHAT_CHART_TYPES,
  "composed",
  "sparkline",
  "ring",
  "radial-bar",
  "sunburst",
  "trend",
] as const;

export type ExtendedChartType = (typeof EXTENDED_CHART_TYPES)[number];

export type ChatChartCell = string | number | null;
export type ChatChartRow = readonly ChatChartCell[];

export type ChatChartSpec = Readonly<{
  type: ChatChartType;
  title: string;
  unit: string;
  stacked: boolean;
  horizontal: boolean;
  columns: readonly string[];
  rows: readonly ChatChartRow[];
}>;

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

export interface OpenBotChartCardData {
  readonly kind: "chart";
  readonly title?: string | undefined;
  readonly chartType: string;
  readonly payload: ExtendedChatChartPayload;
}

export interface BrowserSecretVaultInfo {
  readonly server: string | null;
  readonly blocked?: "role" | "version" | undefined;
}

export interface OpenBotBrowserSecretCardData {
  readonly kind: "browser-secret";
  readonly requestId: string;
  readonly agentId?: string | undefined;
  readonly tabId?: string | undefined;
  readonly method: string;
  readonly origin?: string | undefined;
  readonly digits?: number | undefined;
  readonly vaultSkip?: string | undefined;
  readonly previewUrl?: string | undefined;
  readonly vault?: BrowserSecretVaultInfo | undefined;
}

export interface OpenBotHealthRequestCardData {
  readonly kind: "health-request";
  readonly requestId?: string | undefined;
  readonly title?: string | undefined;
  readonly action: string;
  readonly types: ReadonlyArray<string>;
  readonly status?: string | undefined;
  readonly outcome?: string | undefined;
  readonly error?: string | undefined;
}

export interface OpenBotInstructionsChangeCardData {
  readonly kind: "instructions-change";
  readonly agentId?: string | undefined;
  readonly filePath?: string | undefined;
  readonly summary?: string | undefined;
  readonly before: string;
  readonly after: string;
  readonly status?: "proposed" | "applied" | "rejected" | "undone" | (string & {}) | undefined;
}

export interface MeetTranscriptLine {
  readonly id: string;
  readonly speaker: string;
  readonly text: string;
  readonly time?: string | undefined;
  readonly createdAt?: string | undefined;
  readonly isBotReply?: boolean | undefined;
}

export interface OpenBotMeetTranscriptCardData {
  readonly kind: "meet-transcript";
  readonly callId?: string | undefined;
  readonly title?: string | undefined;
  readonly phase: string;
  readonly guest?: string | undefined;
  readonly progress?: string | undefined;
  readonly notice?: string | undefined;
  readonly startedAt?: string | undefined;
  readonly notes?: string | undefined;
  readonly lines: ReadonlyArray<MeetTranscriptLine>;
}

export type TraceSpanKind = "model" | "tool" | "waiting" | "handoff" | (string & {});

export type TraceSpanIcon =
  | "agent"
  | "thinking"
  | "text"
  | "search"
  | "read"
  | "edit"
  | "command"
  | "web"
  | "tool";

export interface TraceSpan {
  readonly id: string;
  readonly parentId: string | null;
  readonly name: string;
  readonly kind: TraceSpanKind;
  readonly start: number;
  readonly end: number | null;
  readonly icon?: TraceSpanIcon | undefined;
  readonly detail?: string | undefined;
  readonly failed?: boolean | undefined;
  readonly error?: string | undefined;
  readonly tokens?: number | undefined;
  readonly cachedInput?: number | undefined;
  readonly costUsd?: number | undefined;
}

export interface OpenBotTraceWaterfallCardData {
  readonly kind: "trace-waterfall";
  readonly title?: string | undefined;
  readonly spans: ReadonlyArray<TraceSpan>;
  readonly now?: number | undefined;
}

export interface OpenBotInlineMediaCardData {
  readonly kind: "inline-media";
  readonly mediaKind: "image" | "video" | "audio";
  readonly status?: string | undefined;
  readonly src?: string | undefined;
  readonly poster?: string | undefined;
  readonly title?: string | undefined;
  readonly prompt?: string | undefined;
  readonly mimeType?: string | undefined;
  readonly resolution?: string | undefined;
  readonly aspectRatio?: string | undefined;
  readonly durationSeconds?: number | undefined;
  readonly peaks?: ReadonlyArray<number> | undefined;
  readonly error?: string | undefined;
}

export interface OpenBotSkillSuggestionCardData {
  readonly kind: "skill-suggestion";
  readonly action?: "create" | "update" | "install" | (string & {}) | undefined;
  readonly skillId?: string;
  readonly versionId?: string;
  readonly version?: number;
  readonly suggestionId?: string;
  readonly skillName: string;
  readonly question: string;
  readonly description?: string;
  readonly instructions?: string;
  readonly botId?: string;
}

export interface OpenBotMarketplaceSuggestionCardData {
  readonly kind: "marketplace-suggestion";
  readonly itemKind?: "agent" | "skill" | "plugin" | "app" | (string & {}) | undefined;
  readonly appId: string;
  readonly listingId?: string;
  readonly versionId?: string;
  readonly name: string;
  readonly description: string;
  readonly iconUrl?: string | null;
  readonly shareUrl?: string;
  readonly botId?: string;
}

export interface OpenBotRoutineCardData {
  readonly kind: "routine";
  readonly action?: "created" | "updated" | (string & {}) | undefined;
  readonly routineId: string;
  readonly routineName: string;
  readonly scheduleLabel?: string;
  readonly cron?: string;
  readonly timezone?: string;
  readonly nextRunAt?: string | null;
  readonly active?: boolean;
  readonly agentId?: string;
  readonly channelId?: string;
}

export interface OpenBotRoutineWebhookCardData {
  readonly kind: "routine-webhook";
  readonly action?: "created" | "updated" | (string & {}) | undefined;
  readonly routineId: string;
  readonly routineName: string;
  readonly url: string | null;
  readonly secret?: string | null;
  readonly urlToken?: string | null;
  readonly eventType?: string | null;
  readonly filters?: ReadonlyArray<string>;
  readonly connected?: boolean | null;
  readonly active?: boolean;
  readonly agentId?: string;
  readonly channelId?: string;
}

export interface OpenBotDashboardPageCardData {
  readonly kind: "dashboard-page";
  readonly action?: "created" | "updated" | "shown" | "published" | (string & {}) | undefined;
  readonly pageId: string;
  readonly title: string;
  readonly publicUrl?: string | null;
  readonly protected?: boolean;
  readonly agentId?: string;
}

export interface OpenBotSettingLinkCardData {
  readonly kind: "setting-link";
  readonly settingId: string;
  readonly route?: string;
  readonly title?: string;
  readonly path?: ReadonlyArray<string>;
  readonly note?: string;
  readonly agentId?: string;
  readonly agentName?: string;
}

export interface OpenBotChatVisualCardData {
  readonly kind: "chat-visual";
  readonly title?: string;
  readonly html?: string;
  readonly src?: string;
  readonly height?: number;
  readonly remoteContent?: boolean;
}

export interface OpenBotMediaApprovalModelOption {
  readonly id: string;
  readonly name: string;
  readonly maker?: string;
  readonly aspects?: ReadonlyArray<string>;
  readonly resolutions?: ReadonlyArray<string>;
  readonly durations?: ReadonlyArray<number>;
  readonly audio?: boolean;
  readonly credits?: number;
}

export interface OpenBotMediaApprovalCardData {
  readonly kind: "media-approval";
  readonly requestId?: string;
  readonly mediaKind?: "image" | "video" | "file" | (string & {}) | undefined;
  readonly prompt?: string;
  readonly fileName?: string;
  readonly mimeType?: string;
  readonly sizeBytes?: number;
  readonly destination?: string;
  readonly reason?: string;
  readonly model?: string;
  readonly aspect?: string | null;
  readonly resolution?: string | null;
  readonly duration?: number | null;
  readonly audio?: boolean;
  readonly costCredits?: number | null;
  readonly models?: ReadonlyArray<OpenBotMediaApprovalModelOption>;
  readonly agentName?: string;
}

export interface OpenBotServerInstallCardData {
  readonly kind: "server-install";
  readonly name: string | null;
  readonly command?: string;
  readonly url?: string;
  readonly step?: "waiting" | "starting" | "connected" | "offline" | "expired" | (string & {});
  readonly expiresAt?: number;
  readonly safetyNotice?: string;
}

export interface OpenBotGoogleAppsStopCardData {
  readonly kind: "google-apps-stop";
  readonly stop: "limit" | "credits";
  readonly app: OpenBotGoogleApp;
  readonly message?: string;
  readonly resetsAt?: number;
  readonly limitCredits?: number | null;
  readonly callsUsed?: number;
  readonly allowance?: number;
}

export type OpenBotNearPaymentRecordState =
  | "sending"
  | "paid"
  | "rejected"
  | "failed"
  | "uncertain";

export interface OpenBotNearPaymentRecordCardData {
  readonly kind: "near-payment-record";
  readonly state: OpenBotNearPaymentRecordState;
  readonly amount: string;
  readonly symbol: string;
  readonly domain: string;
  readonly reason: string;
  readonly automatic?: boolean | undefined;
  readonly transactionHash?: string | null | undefined;
  readonly detail?: string | null | undefined;
}

export interface OpenBotMcpSignInCardData {
  readonly kind: "mcp-sign-in";
  readonly mcpServerId: string;
  readonly name: string;
  readonly url?: string | undefined;
  readonly signedIn?: boolean | undefined;
  readonly signInUrl?: string | undefined;
  readonly note?: string | undefined;
}

export interface OpenBotCreditsHoldCardData {
  readonly kind: "credits-hold";
  readonly reason: "balance" | "agentsOff";
  readonly cost: number;
  readonly balance?: number | null | undefined;
  readonly own?: number | null | undefined;
  readonly images?: number | undefined;
  readonly videos?: number | undefined;
  readonly canEnable?: boolean | undefined;
  readonly message?: string | undefined;
}

export type OpenBotChatCardPayload =
  | OpenBotSkillSuggestionCardData
  | OpenBotMarketplaceSuggestionCardData
  | OpenBotRoutineCardData
  | OpenBotRoutineWebhookCardData
  | OpenBotDashboardPageCardData
  | OpenBotSettingLinkCardData
  | OpenBotChatVisualCardData
  | OpenBotMediaApprovalCardData
  | OpenBotServerInstallCardData
  | OpenBotGoogleAppsStopCardData
  | OpenBotNearPaymentRecordCardData
  | OpenBotMcpSignInCardData
  | OpenBotCreditsHoldCardData
  | OpenBotChartCardData
  | OpenBotBrowserSecretCardData
  | OpenBotHealthRequestCardData
  | OpenBotInstructionsChangeCardData
  | OpenBotMeetTranscriptCardData
  | OpenBotTraceWaterfallCardData
  | OpenBotInlineMediaCardData;

export interface ParsedOpenBotMessageCards {
  readonly text: string;
  readonly cards: ReadonlyArray<OpenBotChatCardPayload>;
}

const CHAT_CHART_MAX_SOURCE = 200_000;
const CHAT_CHART_MAX_ROWS = 5_000;
const CHAT_CHART_MAX_SERIES = 8;
const CHAT_CHART_MAX_DAYS = 3_660;
const DAY_MS = 86_400_000;

type ColumnKind = "label" | "number" | "optionalNumber" | "date";
type ColumnRule = Readonly<{
  required: readonly ColumnKind[];
  optional?: readonly ColumnKind[];
  repeat?: ColumnKind;
}>;

const SERIES_RULE: ColumnRule = {
  required: ["label", "optionalNumber"],
  repeat: "optionalNumber",
};

const COLUMN_RULES: Readonly<Record<ChatChartType, ColumnRule>> = {
  line: SERIES_RULE,
  area: SERIES_RULE,
  bar: SERIES_RULE,
  radar: SERIES_RULE,
  pie: { required: ["label", "number"] },
  funnel: { required: ["label", "number"] },
  scatter: { required: ["number", "number"], optional: ["label"] },
  heatmap: { required: ["date", "number"] },
  sankey: { required: ["label", "label", "number"] },
  gauge: { required: ["number"], optional: ["number"] },
  candlestick: {
    required: ["label", "number", "number", "number", "number"],
    optional: ["number"],
  },
  gantt: { required: ["label", "date", "date"], optional: ["label"] },
};

const MIN_ROWS: Readonly<Partial<Record<ChatChartType, number>>> = { radar: 3 };
const DATE_COLUMNS: Readonly<Partial<Record<ChatChartType, readonly number[]>>> = {
  heatmap: [0],
  gantt: [1, 2],
};
const HEADERLESS_TYPES: ReadonlySet<ChatChartType> = new Set([
  "scatter",
  "heatmap",
  "sankey",
  "candlestick",
  "gantt",
]);

const OPTION_LINE = /^(type|title|unit|stacked|horizontal)\s*:\s*(.*)$/iu;
const UNKNOWN_OPTION_LINE = /^[a-z][\w -]*:[^,]*$/iu;
const TRUE_VALUE = /^(true|yes|1)$/iu;
const DATE_TEXT = /^\d{4}-\d{2}(-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})?)?)?$/u;
const DATE_TIME_SPACE = /^(\d{4}-\d{2}-\d{2}) (?=\d)/u;
const NUMBER_SPACING = /[\s_]/gu;
const CURRENCY_PREFIX = /^([-+]?)[$€£¥]/u;
const PERCENT_SUFFIX = /%$/u;
const GROUPED_NUMBER = /^[-+]?\d{1,3}(,\d{3})+(\.\d+)?$/u;
const MISSING_VALUE = /^(-|—|n\/?a|null|none)$/iu;

const CHAT_CHART_TYPE_ALIASES: ReadonlyMap<string, ChatChartType> = new Map([
  ["donut", "pie"],
  ["doughnut", "pie"],
]);

const EXTENDED_TYPE_ALIASES: ReadonlyMap<string, ExtendedChartType> = new Map([
  ["donut", "pie"],
  ["doughnut", "pie"],
  ["radialbar", "radial-bar"],
  ["radial_bar", "radial-bar"],
]);

export function isChatChartType(value: string): value is ChatChartType {
  return CHAT_CHART_TYPES.some((type) => type === value);
}

function isExtendedChartType(value: string): value is ExtendedChartType {
  return EXTENDED_CHART_TYPES.some((type) => type === value);
}

export function resolveExtendedChartType(name: string): ExtendedChartType | undefined {
  const word = name.trim().toLowerCase();
  if (isExtendedChartType(word)) return word;
  return EXTENDED_TYPE_ALIASES.get(word);
}

function chatChartTypeNamed(name: string): ChatChartType | undefined {
  const word = name.toLowerCase();
  return isChatChartType(word) ? word : CHAT_CHART_TYPE_ALIASES.get(word);
}

function fenceWord(language: string | undefined): string {
  return language?.trim().split(/\s+/u)[0]?.toLowerCase() ?? "";
}

function splitCsvLine(line: string): string[] | null {
  const cells: string[] = [];
  let cell = "";
  let quoted = false;
  let wasQuoted = false;
  for (let index = 0; index < line.length; index += 1) {
    const char = line.charAt(index);
    if (quoted) {
      if (char === '"' && line[index + 1] === '"') {
        cell += '"';
        index += 1;
      } else if (char === '"') {
        quoted = false;
      } else {
        cell += char;
      }
    } else if (char === '"' && cell.trim() === "" && !wasQuoted) {
      quoted = true;
      wasQuoted = true;
      cell = "";
    } else if (char === ",") {
      cells.push(wasQuoted ? cell : cell.trim());
      cell = "";
      wasQuoted = false;
    } else if (!wasQuoted) {
      cell += char;
    } else if (char.trim() !== "") {
      return null;
    }
  }
  if (quoted) return null;
  cells.push(wasQuoted ? cell : cell.trim());
  return cells;
}

function normalizeChatChartDate(text: string): string | undefined {
  const date = text.replace(DATE_TIME_SPACE, "$1T");
  return DATE_TEXT.test(date) && Number.isFinite(Date.parse(date)) ? date : undefined;
}

function parseNumber(text: string): number | null | undefined {
  if (text === "" || MISSING_VALUE.test(text)) return null;
  const plain = text
    .replace(NUMBER_SPACING, "")
    .replace(CURRENCY_PREFIX, "$1")
    .replace(PERCENT_SUFFIX, "");
  const normalized = plain.includes(",")
    ? GROUPED_NUMBER.test(plain)
      ? plain.replaceAll(",", "")
      : undefined
    : plain;
  if (normalized === undefined || normalized === "") return undefined;
  const value = Number(normalized);
  return Number.isFinite(value) ? value : undefined;
}

function daySpan(rows: readonly ChatChartRow[], columns: readonly number[]): number {
  const times = rows.flatMap((row) => columns.map((index) => Date.parse(String(row[index]))));
  return (Math.max(...times) - Math.min(...times)) / DAY_MS;
}

function columnKinds(rule: ColumnRule, count: number): ColumnKind[] | null {
  const required = rule.required.length;
  const optional = rule.optional?.length ?? 0;
  if (count < required) return null;
  if (rule.repeat) {
    if (count - 1 > CHAT_CHART_MAX_SERIES) return null;
    return Array.from(
      { length: count },
      (_, index) => rule.required[index] ?? rule.repeat ?? "label",
    );
  }
  if (count > required + optional) return null;
  return [...rule.required, ...(rule.optional ?? [])].slice(0, count);
}

function parseCell(text: string, kind: ColumnKind): ChatChartCell | undefined {
  switch (kind) {
    case "label":
      return text === "" ? undefined : text;
    case "date":
      return normalizeChatChartDate(text);
    case "number": {
      const value = parseNumber(text);
      return value === null ? undefined : value;
    }
    case "optionalNumber":
      return parseNumber(text);
  }
}

type ChartOptions = {
  type: ChatChartType | undefined;
  title: string;
  unit: string;
  stacked: boolean;
  horizontal: boolean;
};

function withoutGaugeLabel(
  table: readonly (readonly string[])[],
  options: ChartOptions,
): readonly (readonly string[])[] {
  const row = table[1];
  if (table.length !== 2 || !row || row.length < 2 || parseNumber(row[0] ?? "") !== undefined) {
    return table;
  }
  const label = row[0] ?? "";
  if (options.title === "") options.title = label;
  const [header = [], ...body] = table.map((cells) => cells.slice(1));
  return [[label, ...header.slice(1)], ...body];
}

function isDataRow(cells: readonly string[], kinds: readonly ColumnKind[]): boolean {
  return kinds.every((kind, index) => parseCell(cells[index] ?? "", kind) !== undefined);
}

function splitHeader(
  table: readonly (readonly string[])[],
  type: ChatChartType,
): { header: readonly string[]; body: readonly (readonly string[])[] } | null {
  const first = table[0];
  if (!first) return null;
  const kinds = columnKinds(COLUMN_RULES[type], first.length);
  if (kinds && HEADERLESS_TYPES.has(type) && isDataRow(first, kinds)) {
    return { header: first.map(() => ""), body: table };
  }
  if (first.some((name) => name === "")) return null;
  return { header: first, body: table.slice(1) };
}

export function parseChatChart(source: string, language?: string): ChatChartSpec | null {
  if (source.length > CHAT_CHART_MAX_SOURCE) return null;
  const lines = source
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line !== "");
  const options: ChartOptions = {
    type: chatChartTypeNamed(fenceWord(language)),
    title: "",
    unit: "",
    stacked: false,
    horizontal: false,
  };
  let start = 0;
  for (; start < lines.length; start += 1) {
    const line = lines[start] ?? "";
    const match = OPTION_LINE.exec(line);
    if (!match) {
      if (UNKNOWN_OPTION_LINE.test(line)) continue;
      break;
    }
    const key = match[1]?.toLowerCase();
    const value = match[2]?.trim() ?? "";
    if (key === "type") {
      const type = chatChartTypeNamed(value);
      if (!type) return null;
      options.type = type;
    } else if (key === "title") options.title = value;
    else if (key === "unit") options.unit = value;
    else if (key === "stacked") options.stacked = TRUE_VALUE.test(value);
    else if (key === "horizontal") options.horizontal = TRUE_VALUE.test(value);
  }
  const type = options.type;
  if (!type) return null;
  if (lines.length - start - 1 > CHAT_CHART_MAX_ROWS) return null;
  const parsedLines: (readonly string[])[] = [];
  for (const line of lines.slice(start)) {
    const cells = splitCsvLine(line);
    if (!cells) return null;
    parsedLines.push(cells);
  }
  const table = type === "gauge" ? withoutGaugeLabel(parsedLines, options) : parsedLines;
  const split = splitHeader(table, type);
  if (!split) return null;
  const { header, body } = split;
  const kinds = columnKinds(COLUMN_RULES[type], header.length);
  if (!kinds) return null;
  if (body.length === 0 || body.length > CHAT_CHART_MAX_ROWS) return null;
  if (body.length < (MIN_ROWS[type] ?? 1)) return null;
  if (type === "gauge" && body.length !== 1) return null;
  const rows: ChatChartRow[] = [];
  for (const cells of body) {
    if (cells.length !== header.length) return null;
    const row: ChatChartCell[] = [];
    for (const [index, kind] of kinds.entries()) {
      const cell = parseCell(cells[index] ?? "", kind);
      if (cell === undefined) return null;
      row.push(cell);
    }
    rows.push(row);
  }
  const dateColumns = DATE_COLUMNS[type];
  if (dateColumns && daySpan(rows, dateColumns) > CHAT_CHART_MAX_DAYS) return null;
  return {
    type,
    title: options.title,
    unit: options.unit,
    stacked: options.stacked,
    horizontal: options.horizontal,
    columns: header,
    rows,
  };
}

const CHART_FENCE_LANGS = new Set([
  "openbot-chart",
  "chart",
  "line",
  "area",
  "bar",
  "pie",
  "donut",
  "doughnut",
  "radar",
  "funnel",
  "scatter",
  "heatmap",
  "sankey",
  "gauge",
  "candlestick",
  "gantt",
]);

const CARD_FENCE_RE =
  /```(openbot-card|openbot-action|openbot-visual|openbot-chart|chart|line|area|bar|pie|donut|doughnut|radar|funnel|scatter|heatmap|sankey|gauge|candlestick|gantt|html-preview|html_preview|html-render|html_render|chat-visual)\s*\n([\s\S]*?)```/giu;
const CARD_COMMENT_RE = /<!--\s*openbot(?:-|:)card\s*:\s*(\{[\s\S]*?\})\s*-->/giu;

const TRACE_SPAN_ICONS = new Set<TraceSpanIcon>([
  "agent",
  "thinking",
  "text",
  "search",
  "read",
  "edit",
  "command",
  "web",
  "tool",
]);

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function asStringArray(value: unknown): ReadonlyArray<string> | undefined {
  if (!Array.isArray(value)) return undefined;
  const items = value
    .map((entry) => (typeof entry === "string" ? entry.trim() : ""))
    .filter((entry) => entry.length > 0);
  return items.length > 0 ? items : undefined;
}

function asFiniteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function asBoolean(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

function asChartCell(value: unknown): ChartCell {
  if (typeof value === "string" || (typeof value === "number" && Number.isFinite(value))) {
    return value;
  }
  return null;
}

function asChatChartCell(value: unknown): ChatChartCell {
  if (typeof value === "string" || (typeof value === "number" && Number.isFinite(value))) {
    return value;
  }
  return null;
}

function parseChartRowsFromObjects(value: unknown): ChartRow[] | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  const rows: ChartRow[] = [];
  for (const item of value) {
    const rec = asRecord(item);
    if (!rec) return null;
    const row: Record<string, ChartCell> = {};
    for (const [k, v] of Object.entries(rec)) {
      row[k] = asChartCell(v);
    }
    rows.push(row);
  }
  return rows;
}

function parseSeriesList(value: unknown): ChartSeries[] | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  const result: ChartSeries[] = [];
  for (const item of value) {
    if (typeof item === "string" && item.trim()) {
      result.push({ key: item.trim(), label: item.trim() });
      continue;
    }
    const rec = asRecord(item);
    if (!rec) continue;
    const key = asNonEmptyString(rec.key);
    const label = asNonEmptyString(rec.label) ?? key;
    if (!key || !label) continue;
    const color = asNonEmptyString(rec.color);
    result.push({ key, label, ...(color ? { color } : {}) });
  }
  return result.length > 0 ? result : null;
}

function parseSunburstNode(raw: unknown): SunburstNode | null {
  const rec = asRecord(raw);
  if (!rec) return null;
  const label = asNonEmptyString(rec.label ?? rec.name);
  if (!label) return null;
  const id = asNonEmptyString(rec.id);
  const value = asFiniteNumber(rec.value);
  const color = asNonEmptyString(rec.color);
  const rawChildren = Array.isArray(rec.children) ? rec.children : undefined;
  const children = rawChildren
    ? rawChildren.map(parseSunburstNode).filter((node): node is SunburstNode => node !== null)
    : undefined;
  return {
    ...(id ? { id } : {}),
    label,
    ...(value !== undefined ? { value } : {}),
    ...(color ? { color } : {}),
    ...(children && children.length > 0 ? { children } : {}),
  };
}

export function parseOpenBotChartPayload(raw: unknown): OpenBotChartCardData | null {
  const rec = asRecord(raw);
  if (!rec) return null;

  const nestedSpec = asRecord(rec.spec);
  if (nestedSpec) {
    const inner = parseOpenBotChartPayload({
      ...nestedSpec,
      title: rec.title ?? nestedSpec.title,
    });
    if (inner) return inner;
  }

  const source = asNonEmptyString(rec.source);
  if (source) {
    const parsedSpec = parseChatChart(source, asNonEmptyString(rec.chartType ?? rec.type));
    if (parsedSpec) {
      const title = asNonEmptyString(rec.title) ?? (parsedSpec.title || undefined);
      return {
        kind: "chart",
        ...(title ? { title } : {}),
        chartType: parsedSpec.type,
        payload: { kind: "spec", spec: parsedSpec },
      };
    }
  }

  const rawType = asNonEmptyString(rec.chartType ?? (rec.kind === "chart" ? rec.type : rec.type));
  if (!rawType) return null;
  const resolved = resolveExtendedChartType(rawType);
  if (!resolved) return null;

  const title = asNonEmptyString(rec.title);
  const unit = asNonEmptyString(rec.unit) ?? "";

  if (resolved === "composed") {
    const data = parseChartRowsFromObjects(rec.data);
    const xKey = asNonEmptyString(rec.x ?? rec.xKey);
    const rawSeries = Array.isArray(rec.series) ? rec.series : [];
    const series: ComposedSeries[] = [];
    for (const item of rawSeries) {
      const itemRec = asRecord(item);
      if (!itemRec) continue;
      const key = asNonEmptyString(itemRec.key);
      const label = asNonEmptyString(itemRec.label) ?? key;
      const rawKind = asNonEmptyString(itemRec.kind)?.toLowerCase();
      if (!key || !label || (rawKind !== "bar" && rawKind !== "line" && rawKind !== "area")) {
        continue;
      }
      const color = asNonEmptyString(itemRec.color);
      series.push({ key, label, kind: rawKind as ComposedKind, ...(color ? { color } : {}) });
    }
    if (!data || !xKey || series.length === 0) return null;
    const xLabel = asNonEmptyString(rec.xLabel);
    const payload: ExtendedChatChartPayload = {
      kind: "composed",
      title: title ?? "",
      ...(unit ? { unit } : {}),
      xKey,
      ...(xLabel ? { xLabel } : {}),
      series,
      data,
    };
    return { kind: "chart", ...(title ? { title } : {}), chartType: resolved, payload };
  }

  if (resolved === "sparkline") {
    const rawValues = Array.isArray(rec.values)
      ? rec.values
      : Array.isArray(rec.data)
        ? rec.data
        : null;
    if (!rawValues || rawValues.length === 0) return null;
    const values: (number | null)[] = rawValues.map((item) => {
      if (typeof item === "number" && Number.isFinite(item)) return item;
      const obj = asRecord(item);
      if (obj) return asFiniteNumber(obj.value ?? obj.y) ?? null;
      return null;
    });
    if (!values.some((v) => v !== null)) return null;
    const rawVariant = asNonEmptyString(rec.variant)?.toLowerCase();
    const variant =
      rawVariant === "line" || rawVariant === "area" || rawVariant === "bar"
        ? rawVariant
        : undefined;
    return {
      kind: "chart",
      ...(title ? { title } : {}),
      chartType: resolved,
      payload: {
        kind: "sparkline",
        title: title ?? "",
        ...(unit ? { unit } : {}),
        ...(variant ? { variant } : {}),
        values,
      },
    };
  }

  if (resolved === "ring") {
    const rawItems = Array.isArray(rec.entries)
      ? rec.entries
      : Array.isArray(rec.data)
        ? rec.data
        : null;
    if (!rawItems) return null;
    const entries: RingEntry[] = [];
    for (const item of rawItems) {
      const obj = asRecord(item);
      if (!obj) continue;
      const label = asNonEmptyString(obj.label ?? obj.name);
      const val = asFiniteNumber(obj.value);
      const max = asFiniteNumber(obj.max);
      if (!label || val === undefined || max === undefined) continue;
      const color = asNonEmptyString(obj.color);
      entries.push({ label, value: val, max, ...(color ? { color } : {}) });
    }
    if (entries.length === 0) return null;
    return {
      kind: "chart",
      ...(title ? { title } : {}),
      chartType: resolved,
      payload: {
        kind: "ring",
        title: title ?? "",
        ...(unit ? { unit } : {}),
        entries,
      },
    };
  }

  if (resolved === "radial-bar") {
    const data = parseChartRowsFromObjects(rec.data);
    const xKey = asNonEmptyString(rec.x ?? rec.xKey);
    const series = parseSeriesList(rec.series);
    if (!data || !xKey || !series) return null;
    const rawVariant = asNonEmptyString(rec.variant)?.toLowerCase();
    const variant = rawVariant === "bars" || rawVariant === "rings" ? rawVariant : undefined;
    return {
      kind: "chart",
      ...(title ? { title } : {}),
      chartType: resolved,
      payload: {
        kind: "radial-bar",
        title: title ?? "",
        ...(unit ? { unit } : {}),
        ...(variant ? { variant } : {}),
        xKey,
        series,
        data,
      },
    };
  }

  if (resolved === "sunburst") {
    const root = parseSunburstNode(rec.root ?? rec.data);
    if (!root) return null;
    return {
      kind: "chart",
      ...(title ? { title } : {}),
      chartType: resolved,
      payload: {
        kind: "sunburst",
        title: title ?? "",
        ...(unit ? { unit } : {}),
        root,
      },
    };
  }

  const specType = resolved === "trend" ? "line" : resolved;
  if (!isChatChartType(specType)) return null;

  if (Array.isArray(rec.columns) && Array.isArray(rec.rows) && rec.rows.length > 0) {
    const columns = rec.columns.map((c) => (typeof c === "string" ? c : String(c ?? "")));
    const rows: ChatChartRow[] = [];
    for (const rawRow of rec.rows) {
      if (!Array.isArray(rawRow)) return null;
      rows.push(rawRow.map(asChatChartCell));
    }
    const spec: ChatChartSpec = {
      type: specType,
      title: title ?? "",
      unit,
      stacked: rec.stacked === true,
      horizontal: rec.horizontal === true,
      columns,
      rows,
    };
    return {
      kind: "chart",
      ...(title ? { title } : {}),
      chartType: spec.type,
      payload: { kind: "spec", spec },
    };
  }

  if (specType === "gauge") {
    const value = asFiniteNumber(rec.value);
    if (value === undefined) return null;
    const max = asFiniteNumber(rec.max);
    const label = asNonEmptyString(rec.label) ?? title ?? "";
    const spec: ChatChartSpec = {
      type: "gauge",
      title: title ?? "",
      unit,
      stacked: false,
      horizontal: false,
      columns: max !== undefined ? [label, "Max"] : [label],
      rows: [max !== undefined ? [value, max] : [value]],
    };
    return {
      kind: "chart",
      ...(title ? { title } : {}),
      chartType: "gauge",
      payload: { kind: "spec", spec },
    };
  }

  if (specType === "sankey" && Array.isArray(rec.links) && rec.links.length > 0) {
    const rows: ChatChartRow[] = [];
    for (const rawLink of rec.links) {
      const link = asRecord(rawLink);
      if (!link) continue;
      const sourceId = asNonEmptyString(link.source);
      const targetId = asNonEmptyString(link.target);
      const value = asFiniteNumber(link.value);
      if (sourceId && targetId && value !== undefined) {
        rows.push([sourceId, targetId, value]);
      }
    }
    if (rows.length === 0) return null;
    const spec: ChatChartSpec = {
      type: "sankey",
      title: title ?? "",
      unit,
      stacked: false,
      horizontal: false,
      columns: ["Source", "Target", asNonEmptyString(rec.valueLabel) ?? ""],
      rows,
    };
    return {
      kind: "chart",
      ...(title ? { title } : {}),
      chartType: "sankey",
      payload: { kind: "spec", spec },
    };
  }

  if (specType === "gantt" && Array.isArray(rec.tasks) && rec.tasks.length > 0) {
    const hasGroups = rec.tasks.some((item) => Boolean(asNonEmptyString(asRecord(item)?.group)));
    const rows: ChatChartRow[] = [];
    for (const rawTask of rec.tasks) {
      const task = asRecord(rawTask);
      if (!task) continue;
      const name = asNonEmptyString(task.name ?? task.label);
      const start = asNonEmptyString(task.start);
      const end = asNonEmptyString(task.end);
      if (!name || !start || !end) continue;
      const group = asNonEmptyString(task.group);
      rows.push(hasGroups ? [name, start, end, group ?? ""] : [name, start, end]);
    }
    if (rows.length === 0) return null;
    const spec: ChatChartSpec = {
      type: "gantt",
      title: title ?? "",
      unit,
      stacked: false,
      horizontal: false,
      columns: hasGroups ? ["Task", "Start", "End", "Group"] : ["Task", "Start", "End"],
      rows,
    };
    return {
      kind: "chart",
      ...(title ? { title } : {}),
      chartType: "gantt",
      payload: { kind: "spec", spec },
    };
  }

  const objRows = parseChartRowsFromObjects(rec.data);
  if (objRows && objRows.length > 0) {
    const xKey = asNonEmptyString(rec.x ?? rec.label ?? rec.xKey) ?? Object.keys(objRows[0]!)[0];
    if (!xKey) return null;
    const explicitSeries = parseSeriesList(rec.series);
    const seriesKeys =
      explicitSeries ??
      Object.keys(objRows[0]!)
        .filter((k) => k !== xKey)
        .map((k) => ({ key: k, label: k }));
    if (seriesKeys.length === 0) return null;

    const columns = [asNonEmptyString(rec.xLabel) ?? xKey, ...seriesKeys.map((s) => s.label)];
    const rows: ChatChartRow[] = objRows.map((row) => [
      asChatChartCell(row[xKey]),
      ...seriesKeys.map((s) => asChatChartCell(row[s.key])),
    ]);
    const spec: ChatChartSpec = {
      type: specType,
      title: title ?? "",
      unit,
      stacked: rec.stacked === true,
      horizontal: rec.horizontal === true,
      columns,
      rows,
    };
    return {
      kind: "chart",
      ...(title ? { title } : {}),
      chartType: spec.type,
      payload: { kind: "spec", spec },
    };
  }

  return null;
}

function parseMediaModels(
  value: unknown,
): ReadonlyArray<OpenBotMediaApprovalModelOption> | undefined {
  if (!Array.isArray(value)) return undefined;
  const models: OpenBotMediaApprovalModelOption[] = [];
  for (const raw of value) {
    const record = asRecord(raw);
    if (!record) continue;
    const id = asNonEmptyString(record.id);
    const name = asNonEmptyString(record.name);
    if (!id || !name) continue;
    const durations = Array.isArray(record.durations)
      ? record.durations.filter(
          (entry): entry is number => typeof entry === "number" && Number.isFinite(entry),
        )
      : undefined;
    const maker = asNonEmptyString(record.maker);
    const aspects = asStringArray(record.aspects);
    const resolutions = asStringArray(record.resolutions);
    const audio = asBoolean(record.audio);
    const credits = asFiniteNumber(record.credits);
    models.push({
      id,
      name,
      ...(maker !== undefined ? { maker } : {}),
      ...(aspects !== undefined ? { aspects } : {}),
      ...(resolutions !== undefined && resolutions.length > 0 ? { resolutions } : {}),
      ...(durations !== undefined && durations.length > 0 ? { durations } : {}),
      ...(audio !== undefined ? { audio } : {}),
      ...(credits !== undefined ? { credits } : {}),
    });
  }
  return models.length > 0 ? models : undefined;
}

function parseTraceSpans(raw: unknown): ReadonlyArray<TraceSpan> | undefined {
  if (!Array.isArray(raw)) return undefined;
  const spans: TraceSpan[] = [];
  for (const item of raw) {
    const rec = asRecord(item);
    if (!rec) continue;
    const id = asNonEmptyString(rec.id);
    const name = asNonEmptyString(rec.name);
    const kind = asNonEmptyString(rec.kind);
    const start = asFiniteNumber(rec.start);
    if (!id || !name || !kind || start === undefined) continue;
    const parentId = rec.parentId === null ? null : (asNonEmptyString(rec.parentId) ?? null);
    const end = rec.end === null ? null : (asFiniteNumber(rec.end) ?? null);
    const rawIcon = asNonEmptyString(rec.icon) as TraceSpanIcon | undefined;
    const icon = rawIcon && TRACE_SPAN_ICONS.has(rawIcon) ? rawIcon : undefined;
    const detail = asNonEmptyString(rec.detail);
    const failed = asBoolean(rec.failed);
    const error = asNonEmptyString(rec.error);
    const tokens = asFiniteNumber(rec.tokens);
    const cachedInput = asFiniteNumber(rec.cachedInput);
    const costUsd = asFiniteNumber(rec.costUsd);
    spans.push({
      id,
      parentId,
      name,
      kind,
      start,
      end,
      ...(icon ? { icon } : {}),
      ...(detail ? { detail } : {}),
      ...(failed !== undefined ? { failed } : {}),
      ...(error ? { error } : {}),
      ...(tokens !== undefined ? { tokens } : {}),
      ...(cachedInput !== undefined ? { cachedInput } : {}),
      ...(costUsd !== undefined ? { costUsd } : {}),
    });
  }
  return spans.length > 0 ? spans : undefined;
}

function parseMeetLines(raw: unknown): ReadonlyArray<MeetTranscriptLine> {
  if (!Array.isArray(raw)) return [];
  const lines: MeetTranscriptLine[] = [];
  for (const [idx, item] of raw.entries()) {
    const rec = asRecord(item);
    if (!rec) continue;
    const text = asNonEmptyString(rec.text ?? rec.body);
    if (!text) continue;
    const id = asNonEmptyString(rec.id) ?? `line-${idx}`;
    const speaker = asNonEmptyString(rec.speaker) ?? "";
    const time = asNonEmptyString(rec.time);
    const createdAt = asNonEmptyString(rec.createdAt);
    const isBotReply = asBoolean(rec.isBotReply ?? rec.reply);
    lines.push({
      id,
      speaker,
      text,
      ...(time ? { time } : {}),
      ...(createdAt ? { createdAt } : {}),
      ...(isBotReply !== undefined ? { isBotReply } : {}),
    });
  }
  return lines;
}

export function normalizeOpenBotCardPayload(raw: unknown): OpenBotChatCardPayload | null {
  const record = asRecord(raw);
  if (!record) return null;
  const kind = asNonEmptyString(record.kind ?? record.type)?.toLowerCase();
  if (!kind) return null;

  if (kind === "chart" || kind === "openbot-chart" || kind === "openbot_chart") {
    return parseOpenBotChartPayload(record);
  }

  if (kind === "browser-secret" || kind === "browser_secret") {
    const requestId = asNonEmptyString(record.requestId ?? record.id);
    const secretObj = asRecord(record.secret);
    const method = asNonEmptyString(record.method ?? secretObj?.method);
    if (!requestId || !method) return null;
    const agentId = asNonEmptyString(record.agentId ?? record.botId);
    const tabId = asNonEmptyString(record.tabId);
    const origin = asNonEmptyString(record.origin ?? secretObj?.origin);
    const digits = asFiniteNumber(record.digits ?? secretObj?.digits);
    const vaultSkip = asNonEmptyString(record.vaultSkip);
    const previewUrl = asNonEmptyString(record.previewUrl);
    const vaultRec = asRecord(record.vault);
    const blockedRaw = asNonEmptyString(vaultRec?.blocked);
    const blocked = blockedRaw === "role" || blockedRaw === "version" ? blockedRaw : undefined;
    const vault = vaultRec
      ? {
          server: vaultRec.server === null ? null : (asNonEmptyString(vaultRec.server) ?? null),
          ...(blocked ? { blocked } : {}),
        }
      : undefined;
    return {
      kind: "browser-secret",
      requestId,
      method,
      ...(agentId ? { agentId } : {}),
      ...(tabId ? { tabId } : {}),
      ...(origin ? { origin } : {}),
      ...(digits !== undefined ? { digits } : {}),
      ...(vaultSkip ? { vaultSkip } : {}),
      ...(previewUrl ? { previewUrl } : {}),
      ...(vault ? { vault } : {}),
    };
  }

  if (kind === "health-request" || kind === "health_request") {
    const reqObj = asRecord(record.request);
    const action = asNonEmptyString(record.action ?? reqObj?.action);
    const rawTypes = record.types ?? reqObj?.types ?? (reqObj?.type ? [reqObj.type] : undefined);
    const types = asStringArray(rawTypes);
    if (!action || !types) return null;
    const requestId = asNonEmptyString(record.requestId ?? record.id);
    const title = asNonEmptyString(record.title);
    const status = asNonEmptyString(record.status);
    const outcome = asNonEmptyString(record.outcome);
    const error = asNonEmptyString(record.error);
    return {
      kind: "health-request",
      action,
      types,
      ...(requestId ? { requestId } : {}),
      ...(title ? { title } : {}),
      ...(status ? { status } : {}),
      ...(outcome ? { outcome } : {}),
      ...(error ? { error } : {}),
    };
  }

  if (kind === "instructions-change" || kind === "instructions_change") {
    const changeObj = asRecord(record.change);
    const before =
      typeof (record.before ?? changeObj?.before) === "string"
        ? String(record.before ?? changeObj?.before)
        : undefined;
    const after =
      typeof (record.after ?? changeObj?.after) === "string"
        ? String(record.after ?? changeObj?.after)
        : undefined;
    if (before === undefined || after === undefined) return null;
    const agentId = asNonEmptyString(record.agentId ?? record.botId);
    const filePath = asNonEmptyString(record.filePath ?? record.path);
    const summary = asNonEmptyString(record.summary);
    const status = asNonEmptyString(record.status);
    return {
      kind: "instructions-change",
      before,
      after,
      ...(agentId ? { agentId } : {}),
      ...(filePath ? { filePath } : {}),
      ...(summary ? { summary } : {}),
      ...(status ? { status } : {}),
    };
  }

  if (kind === "meet-transcript" || kind === "meet_transcript") {
    const callObj = asRecord(record.call);
    const phase = asNonEmptyString(record.phase ?? callObj?.phase);
    if (!phase) return null;
    const callId = asNonEmptyString(record.callId ?? record.id ?? callObj?.id);
    const title = asNonEmptyString(record.title);
    const guest = asNonEmptyString(record.guest ?? callObj?.guest);
    const progress = asNonEmptyString(record.progress ?? callObj?.progress);
    const notice = asNonEmptyString(record.notice ?? callObj?.notice);
    const startedAt = asNonEmptyString(record.startedAt ?? record.time);
    const notes = asNonEmptyString(record.notes);
    const lines = parseMeetLines(record.lines ?? callObj?.lines);
    return {
      kind: "meet-transcript",
      phase,
      lines,
      ...(callId ? { callId } : {}),
      ...(title ? { title } : {}),
      ...(guest ? { guest } : {}),
      ...(progress ? { progress } : {}),
      ...(notice ? { notice } : {}),
      ...(startedAt ? { startedAt } : {}),
      ...(notes ? { notes } : {}),
    };
  }

  if (kind === "trace-waterfall" || kind === "trace_waterfall" || kind === "trace") {
    const spans = parseTraceSpans(record.spans);
    if (!spans) return null;
    const title = asNonEmptyString(record.title);
    const now = asFiniteNumber(record.now);
    return {
      kind: "trace-waterfall",
      spans,
      ...(title ? { title } : {}),
      ...(now !== undefined ? { now } : {}),
    };
  }

  if (
    kind === "inline-media" ||
    kind === "inline_media" ||
    kind === "image-generation" ||
    kind === "video-generation" ||
    kind === "voice-player"
  ) {
    const rawMediaKind =
      kind === "image-generation"
        ? "image"
        : kind === "video-generation"
          ? "video"
          : kind === "voice-player"
            ? "audio"
            : asNonEmptyString(record.mediaKind ?? record.mediaType)?.toLowerCase();
    if (rawMediaKind !== "image" && rawMediaKind !== "video" && rawMediaKind !== "audio") {
      return null;
    }
    const src = asNonEmptyString(record.src ?? record.url ?? record.previewUrl);
    const status = asNonEmptyString(record.status);
    if (!src && !status) return null;
    const poster = asNonEmptyString(record.poster);
    const title = asNonEmptyString(record.title ?? record.name);
    const prompt = asNonEmptyString(record.prompt);
    const mimeType = asNonEmptyString(record.mimeType);
    const resolution = asNonEmptyString(record.resolution);
    const aspectRatio = asNonEmptyString(record.aspectRatio);
    const durationSeconds = asFiniteNumber(record.durationSeconds ?? record.duration);
    const peaks = Array.isArray(record.peaks)
      ? record.peaks.filter(
          (entry): entry is number => typeof entry === "number" && Number.isFinite(entry),
        )
      : undefined;
    const error = asNonEmptyString(record.error);
    return {
      kind: "inline-media",
      mediaKind: rawMediaKind,
      ...(status ? { status } : {}),
      ...(src ? { src } : {}),
      ...(poster ? { poster } : {}),
      ...(title ? { title } : {}),
      ...(prompt ? { prompt } : {}),
      ...(mimeType ? { mimeType } : {}),
      ...(resolution ? { resolution } : {}),
      ...(aspectRatio ? { aspectRatio } : {}),
      ...(durationSeconds !== undefined ? { durationSeconds } : {}),
      ...(peaks && peaks.length > 0 ? { peaks } : {}),
      ...(error ? { error } : {}),
    };
  }

  if (kind === "skill-suggestion" || kind === "skill_suggestion") {
    const skillName = asNonEmptyString(record.skillName ?? record.name);
    if (!skillName) return null;
    const rawAction = asNonEmptyString(record.action);
    const normalizedAction = rawAction?.toLowerCase();
    const action =
      normalizedAction === "create" ||
      normalizedAction === "update" ||
      normalizedAction === "install"
        ? normalizedAction
        : rawAction;
    const question = asNonEmptyString(record.question ?? record.description) ?? "";
    const skillId = asNonEmptyString(record.skillId);
    const versionId = asNonEmptyString(record.versionId);
    const version = asFiniteNumber(record.version);
    const suggestionId = asNonEmptyString(record.suggestionId);
    const description = asNonEmptyString(record.description);
    const instructions = asNonEmptyString(record.instructions);
    const botId = asNonEmptyString(record.botId ?? record.agentId);
    return {
      kind: "skill-suggestion",
      ...(action !== undefined ? { action } : {}),
      skillName,
      question,
      ...(skillId !== undefined ? { skillId } : {}),
      ...(versionId !== undefined ? { versionId } : {}),
      ...(version !== undefined ? { version } : {}),
      ...(suggestionId !== undefined ? { suggestionId } : {}),
      ...(description !== undefined ? { description } : {}),
      ...(instructions !== undefined ? { instructions } : {}),
      ...(botId !== undefined ? { botId } : {}),
    };
  }

  if (kind === "marketplace-suggestion" || kind === "marketplace_suggestion") {
    const appId = asNonEmptyString(record.appId ?? record.slug ?? record.listingId ?? record.id);
    const name = asNonEmptyString(record.name ?? record.title) ?? appId;
    if (!appId || !name) return null;
    const rawItemKind = asNonEmptyString(record.itemKind ?? record.category);
    const normalizedItemKind = rawItemKind?.toLowerCase();
    const itemKind =
      normalizedItemKind === "agent" ||
      normalizedItemKind === "skill" ||
      normalizedItemKind === "plugin" ||
      normalizedItemKind === "app"
        ? normalizedItemKind
        : rawItemKind;
    const listingId = asNonEmptyString(record.listingId);
    const versionId = asNonEmptyString(record.versionId);
    const shareUrl = asNonEmptyString(record.shareUrl ?? record.url);
    const botId = asNonEmptyString(record.botId ?? record.agentId);
    const iconUrl =
      record.iconUrl === null ? null : (asNonEmptyString(record.iconUrl) ?? undefined);
    return {
      kind: "marketplace-suggestion",
      ...(itemKind !== undefined ? { itemKind } : {}),
      appId,
      name,
      description: asNonEmptyString(record.description ?? record.tagline) ?? "",
      ...(listingId !== undefined ? { listingId } : {}),
      ...(versionId !== undefined ? { versionId } : {}),
      ...(iconUrl !== undefined ? { iconUrl } : {}),
      ...(shareUrl !== undefined ? { shareUrl } : {}),
      ...(botId !== undefined ? { botId } : {}),
    };
  }

  if (kind === "routine" || kind === "routine-schedule" || kind === "routine_schedule") {
    const routineId = asNonEmptyString(record.routineId ?? record.id);
    const routineName = asNonEmptyString(record.routineName ?? record.name);
    if (!routineId || !routineName) return null;
    const rawAction = asNonEmptyString(record.action);
    const normalizedAction = rawAction?.toLowerCase();
    const action =
      normalizedAction === "created" || normalizedAction === "updated"
        ? normalizedAction
        : rawAction;
    const scheduleLabel = asNonEmptyString(record.scheduleLabel ?? record.schedule);
    const cron = asNonEmptyString(record.cron);
    const timezone = asNonEmptyString(record.timezone);
    const nextRunAt =
      record.nextRunAt === null ? null : (asNonEmptyString(record.nextRunAt) ?? undefined);
    const active = asBoolean(record.active);
    const agentId = asNonEmptyString(record.agentId ?? record.botId);
    const channelId = asNonEmptyString(record.channelId);
    return {
      kind: "routine",
      ...(action !== undefined ? { action } : {}),
      routineId,
      routineName,
      ...(scheduleLabel !== undefined ? { scheduleLabel } : {}),
      ...(cron !== undefined ? { cron } : {}),
      ...(timezone !== undefined ? { timezone } : {}),
      ...(nextRunAt !== undefined ? { nextRunAt } : {}),
      ...(active !== undefined ? { active } : {}),
      ...(agentId !== undefined ? { agentId } : {}),
      ...(channelId !== undefined ? { channelId } : {}),
    };
  }

  if (kind === "routine-webhook" || kind === "routine_webhook") {
    const routineId = asNonEmptyString(record.routineId ?? record.id);
    const routineName = asNonEmptyString(record.routineName ?? record.name);
    if (!routineId || !routineName) return null;
    const rawAction = asNonEmptyString(record.action);
    const normalizedAction = rawAction?.toLowerCase();
    const action =
      normalizedAction === "created" || normalizedAction === "updated"
        ? normalizedAction
        : rawAction;
    const url = asNonEmptyString(record.url ?? record.webhookUrl) ?? null;
    const secret = record.secret === null ? null : (asNonEmptyString(record.secret) ?? undefined);
    const urlToken =
      record.urlToken === null ? null : (asNonEmptyString(record.urlToken) ?? undefined);
    const eventType =
      record.eventType === null ? null : (asNonEmptyString(record.eventType) ?? undefined);
    const filters = asStringArray(record.filters);
    const connected = record.connected === null ? null : (asBoolean(record.connected) ?? undefined);
    const active = asBoolean(record.active);
    const agentId = asNonEmptyString(record.agentId ?? record.botId);
    const channelId = asNonEmptyString(record.channelId);
    return {
      kind: "routine-webhook",
      ...(action !== undefined ? { action } : {}),
      routineId,
      routineName,
      url,
      ...(secret !== undefined ? { secret } : {}),
      ...(urlToken !== undefined ? { urlToken } : {}),
      ...(eventType !== undefined ? { eventType } : {}),
      ...(filters !== undefined ? { filters } : {}),
      ...(connected !== undefined ? { connected } : {}),
      ...(active !== undefined ? { active } : {}),
      ...(agentId !== undefined ? { agentId } : {}),
      ...(channelId !== undefined ? { channelId } : {}),
    };
  }

  if (kind === "dashboard-page" || kind === "dashboard_page") {
    const pageId = asNonEmptyString(record.pageId ?? record.id);
    const title = asNonEmptyString(record.title ?? record.name);
    if (!pageId || !title) return null;
    const rawAction = asNonEmptyString(record.action);
    const normalizedAction = rawAction?.toLowerCase();
    const action =
      normalizedAction === "created" ||
      normalizedAction === "updated" ||
      normalizedAction === "shown" ||
      normalizedAction === "published"
        ? normalizedAction
        : rawAction;
    const publicUrl =
      record.publicUrl === null
        ? null
        : (asNonEmptyString(record.publicUrl ?? record.url) ?? undefined);
    const isProtected = asBoolean(record.protected);
    const agentId = asNonEmptyString(record.agentId ?? record.botId);
    return {
      kind: "dashboard-page",
      ...(action !== undefined ? { action } : {}),
      pageId,
      title,
      ...(publicUrl !== undefined ? { publicUrl } : {}),
      ...(isProtected !== undefined ? { protected: isProtected } : {}),
      ...(agentId !== undefined ? { agentId } : {}),
    };
  }

  if (kind === "setting-link" || kind === "setting_link") {
    const settingId = asNonEmptyString(record.settingId ?? record.id);
    if (!settingId) return null;
    const route = asNonEmptyString(record.route);
    const title = asNonEmptyString(record.title);
    const path = asStringArray(record.path);
    const note = asNonEmptyString(record.note);
    const agentId = asNonEmptyString(record.agentId ?? record.botId);
    const agentName = asNonEmptyString(record.agentName);
    return {
      kind: "setting-link",
      settingId,
      ...(route !== undefined ? { route } : {}),
      ...(title !== undefined ? { title } : {}),
      ...(path !== undefined ? { path } : {}),
      ...(note !== undefined ? { note } : {}),
      ...(agentId !== undefined ? { agentId } : {}),
      ...(agentName !== undefined ? { agentName } : {}),
    };
  }

  if (
    kind === "chat-visual" ||
    kind === "chat_visual" ||
    kind === "html-preview" ||
    kind === "html_preview" ||
    kind === "html-render" ||
    kind === "html_render"
  ) {
    const html = asNonEmptyString(record.html ?? record.content);
    const src = asNonEmptyString(record.src ?? record.url);
    if (!html && !src) return null;
    const title = asNonEmptyString(record.title);
    const height = asFiniteNumber(record.height);
    const remoteContent = asBoolean(record.remoteContent);
    return {
      kind: "chat-visual",
      ...(title !== undefined ? { title } : {}),
      ...(html !== undefined ? { html } : {}),
      ...(src !== undefined ? { src } : {}),
      ...(height !== undefined ? { height } : {}),
      ...(remoteContent !== undefined ? { remoteContent } : {}),
    };
  }

  if (kind === "media-approval" || kind === "media_approval") {
    const rawMediaKind = asNonEmptyString(record.mediaKind ?? record.mediaType);
    const normalizedMediaKind = rawMediaKind?.toLowerCase();
    const mediaKind =
      normalizedMediaKind === "image" ||
      normalizedMediaKind === "video" ||
      normalizedMediaKind === "file"
        ? normalizedMediaKind
        : rawMediaKind;
    const prompt = asNonEmptyString(record.prompt);
    const fileName = asNonEmptyString(record.fileName ?? record.name);
    if (!prompt && !fileName) return null;
    const requestId = asNonEmptyString(record.requestId ?? record.id);
    const mimeType = asNonEmptyString(record.mimeType);
    const sizeBytes = asFiniteNumber(record.sizeBytes);
    const destination = asNonEmptyString(record.destination);
    const reason = asNonEmptyString(record.reason);
    const model = asNonEmptyString(record.model);
    const aspect = record.aspect === null ? null : (asNonEmptyString(record.aspect) ?? undefined);
    const resolution =
      record.resolution === null ? null : (asNonEmptyString(record.resolution) ?? undefined);
    const duration =
      record.duration === null ? null : (asFiniteNumber(record.duration) ?? undefined);
    const audio = asBoolean(record.audio);
    const costCredits =
      record.costCredits === null ? null : (asFiniteNumber(record.costCredits) ?? undefined);
    const models = parseMediaModels(record.models);
    const agentName = asNonEmptyString(record.agentName);
    return {
      kind: "media-approval",
      ...(mediaKind !== undefined ? { mediaKind } : {}),
      ...(requestId !== undefined ? { requestId } : {}),
      ...(prompt !== undefined ? { prompt } : {}),
      ...(fileName !== undefined ? { fileName } : {}),
      ...(mimeType !== undefined ? { mimeType } : {}),
      ...(sizeBytes !== undefined ? { sizeBytes } : {}),
      ...(destination !== undefined ? { destination } : {}),
      ...(reason !== undefined ? { reason } : {}),
      ...(model !== undefined ? { model } : {}),
      ...(aspect !== undefined ? { aspect } : {}),
      ...(resolution !== undefined ? { resolution } : {}),
      ...(duration !== undefined ? { duration } : {}),
      ...(audio !== undefined ? { audio } : {}),
      ...(costCredits !== undefined ? { costCredits } : {}),
      ...(models !== undefined ? { models } : {}),
      ...(agentName !== undefined ? { agentName } : {}),
    };
  }

  if (kind === "server-install" || kind === "server_install") {
    const command = asNonEmptyString(record.command);
    const name = asNonEmptyString(record.name) ?? null;
    const rawStep = asNonEmptyString(record.step);
    const normalizedStep = rawStep?.toLowerCase();
    const step =
      normalizedStep === "waiting" ||
      normalizedStep === "starting" ||
      normalizedStep === "connected" ||
      normalizedStep === "offline" ||
      normalizedStep === "expired"
        ? normalizedStep
        : rawStep;
    if (!command && !name && !step) return null;
    const url = asNonEmptyString(record.url);
    const expiresAt = asFiniteNumber(record.expiresAt);
    const safetyNotice = asNonEmptyString(record.safetyNotice);
    return {
      kind: "server-install",
      name,
      ...(command !== undefined ? { command } : {}),
      ...(url !== undefined ? { url } : {}),
      ...(step !== undefined ? { step } : {}),
      ...(expiresAt !== undefined ? { expiresAt } : {}),
      ...(safetyNotice !== undefined ? { safetyNotice } : {}),
    };
  }

  if (
    kind === "google-apps-stop" ||
    kind === "google_apps_stop" ||
    kind === "google-apps-stop-card" ||
    kind === "google_apps_stop_card"
  ) {
    const rawStop = asNonEmptyString(record.stop)?.toLowerCase();
    const stop = rawStop === "credits" ? "credits" : rawStop === "limit" ? "limit" : null;
    const rawApp = asNonEmptyString(record.app)?.toLowerCase();
    const app: OpenBotGoogleApp | null =
      rawApp === "gmail" ||
      rawApp === "calendar" ||
      rawApp === "drive" ||
      rawApp === "docs" ||
      rawApp === "sheets" ||
      rawApp === "slides"
        ? rawApp
        : null;
    if (!stop || !app) return null;
    const message = asNonEmptyString(record.message);
    const resetsAt = asFiniteNumber(record.resetsAt);
    const limitCredits =
      record.limitCredits === null ? null : (asFiniteNumber(record.limitCredits) ?? undefined);
    const callsUsed = asFiniteNumber(record.callsUsed);
    const allowance = asFiniteNumber(record.allowance);
    return {
      kind: "google-apps-stop",
      stop,
      app,
      ...(message !== undefined ? { message } : {}),
      ...(resetsAt !== undefined ? { resetsAt } : {}),
      ...(limitCredits !== undefined ? { limitCredits } : {}),
      ...(callsUsed !== undefined ? { callsUsed } : {}),
      ...(allowance !== undefined ? { allowance } : {}),
    };
  }

  if (
    kind === "near-payment-record" ||
    kind === "near_payment_record" ||
    kind === "near-payment" ||
    kind === "near_payment"
  ) {
    const rawState = asNonEmptyString(record.state ?? record.status)?.toLowerCase();
    const state: OpenBotNearPaymentRecordState | null =
      rawState === "sending" ||
      rawState === "paid" ||
      rawState === "rejected" ||
      rawState === "failed" ||
      rawState === "uncertain"
        ? rawState
        : null;
    const amount =
      asNonEmptyString(record.amount) ??
      (typeof record.amount === "number" && Number.isFinite(record.amount)
        ? String(record.amount)
        : null);
    const symbol = asNonEmptyString(record.symbol) ?? "NEAR";
    const domain = asNonEmptyString(record.domain ?? record.receiverId ?? record.recipient) ?? "";
    const reason = asNonEmptyString(record.reason) ?? "";
    if (!state || !amount) return null;
    const automatic = asBoolean(record.automatic);
    const transactionHash =
      record.transactionHash === null
        ? null
        : (asNonEmptyString(record.transactionHash ?? record.txHash) ?? undefined);
    const detail =
      record.detail === null
        ? null
        : (asNonEmptyString(record.detail ?? record.error) ?? undefined);
    return {
      kind: "near-payment-record",
      state,
      amount,
      symbol,
      domain,
      reason,
      ...(automatic !== undefined ? { automatic } : {}),
      ...(transactionHash !== undefined ? { transactionHash } : {}),
      ...(detail !== undefined ? { detail } : {}),
    };
  }

  if (kind === "mcp-sign-in" || kind === "mcp_sign_in") {
    const mcpServerId = asNonEmptyString(record.mcpServerId ?? record.serverId ?? record.id);
    const name = asNonEmptyString(record.name ?? record.serverName) ?? mcpServerId;
    if (!mcpServerId || !name) return null;
    const url = asNonEmptyString(record.url ?? record.serverUrl);
    const signedIn = asBoolean(record.signedIn);
    const signInUrl = asNonEmptyString(record.signInUrl ?? record.authUrl);
    const note = asNonEmptyString(record.note ?? record.message);
    return {
      kind: "mcp-sign-in",
      mcpServerId,
      name,
      ...(url !== undefined ? { url } : {}),
      ...(signedIn !== undefined ? { signedIn } : {}),
      ...(signInUrl !== undefined ? { signInUrl } : {}),
      ...(note !== undefined ? { note } : {}),
    };
  }

  if (kind === "credits-hold" || kind === "credits_hold") {
    const rawReason = asNonEmptyString(record.reason)?.toLowerCase();
    const reason: "balance" | "agentsOff" | null =
      rawReason === "agentsoff" || rawReason === "agents_off" || rawReason === "agents-off"
        ? "agentsOff"
        : rawReason === "balance" || rawReason === "insufficient_balance"
          ? "balance"
          : null;
    const cost = asFiniteNumber(record.cost ?? record.costCredits);
    if (!reason || cost === undefined) return null;
    const balance = record.balance === null ? null : (asFiniteNumber(record.balance) ?? undefined);
    const own = record.own === null ? null : (asFiniteNumber(record.own) ?? undefined);
    const images = asFiniteNumber(record.images);
    const videos = asFiniteNumber(record.videos);
    const canEnable = asBoolean(record.canEnable);
    const message = asNonEmptyString(record.message);
    return {
      kind: "credits-hold",
      reason,
      cost,
      ...(balance !== undefined ? { balance } : {}),
      ...(own !== undefined ? { own } : {}),
      ...(images !== undefined ? { images } : {}),
      ...(videos !== undefined ? { videos } : {}),
      ...(canEnable !== undefined ? { canEnable } : {}),
      ...(message !== undefined ? { message } : {}),
    };
  }

  if (resolveExtendedChartType(kind)) {
    return parseOpenBotChartPayload(record);
  }

  return null;
}

function parseJsonCards(rawJson: string): ReadonlyArray<OpenBotChatCardPayload> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return [];
  }
  const list = Array.isArray(parsed) ? parsed : [parsed];
  const cards: OpenBotChatCardPayload[] = [];
  for (const item of list) {
    const normalized = normalizeOpenBotCardPayload(item);
    if (normalized) cards.push(normalized);
  }
  return cards;
}

function parseChartFence(lang: string, body: string): OpenBotChartCardData | null {
  if (body.startsWith("{")) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(body);
    } catch {
      parsed = null;
    }
    if (parsed !== null) {
      const rec = asRecord(parsed);
      const withFenceType =
        rec && !rec.type && !rec.chartType && lang !== "chart" && lang !== "openbot-chart"
          ? { ...rec, chartType: lang }
          : parsed;
      const chartCard = parseOpenBotChartPayload(withFenceType);
      if (chartCard) return chartCard;
    }
  }

  const dslSpec = parseChatChart(body, lang === "openbot-chart" ? "chart" : lang);
  if (!dslSpec) return null;
  return {
    kind: "chart",
    ...(dslSpec.title ? { title: dslSpec.title } : {}),
    chartType: dslSpec.type,
    payload: { kind: "spec", spec: dslSpec },
  };
}

export function parseOpenBotMessageCards(rawText: string): ParsedOpenBotMessageCards {
  if (
    !rawText.includes("```") &&
    !rawText.includes("openbot-card") &&
    !rawText.includes("openbot:card")
  ) {
    return { text: rawText, cards: [] };
  }

  const cards: OpenBotChatCardPayload[] = [];

  let stripped = rawText.replace(CARD_FENCE_RE, (fullMatch, rawLang: string, rawBody: string) => {
    const lang = rawLang.toLowerCase();
    const body = rawBody.trim();
    if (!body) return fullMatch;

    if (CHART_FENCE_LANGS.has(lang)) {
      const chartCard = parseChartFence(lang, body);
      if (!chartCard) return fullMatch;
      cards.push(chartCard);
      return "";
    }

    if (
      lang === "html-preview" ||
      lang === "html_preview" ||
      lang === "html-render" ||
      lang === "html_render" ||
      lang === "chat-visual" ||
      lang === "openbot-visual"
    ) {
      if (body.startsWith("{")) {
        const jsonCards = parseJsonCards(body);
        if (jsonCards.length > 0) {
          cards.push(...jsonCards);
          return "";
        }
      }
      const titleMatch = /<title>([^<]{1,120})<\/title>/iu.exec(body);
      const extractedTitle = titleMatch?.[1]?.trim();
      cards.push({
        kind: "chat-visual",
        ...(extractedTitle ? { title: extractedTitle } : {}),
        html: body,
      });
      return "";
    }

    const parsed = parseJsonCards(body);
    if (parsed.length === 0) return fullMatch;
    cards.push(...parsed);
    return "";
  });

  stripped = stripped.replace(CARD_COMMENT_RE, (fullMatch, rawJson: string) => {
    const parsed = parseJsonCards(rawJson);
    if (parsed.length === 0) return fullMatch;
    cards.push(...parsed);
    return "";
  });

  if (cards.length === 0) {
    return { text: rawText, cards: [] };
  }

  return {
    text: stripped.replace(/\n{3,}/g, "\n\n").trim(),
    cards,
  };
}

function parseOpenBotToolResultCardsInner(
  toolResult: unknown,
  depth: number,
): ReadonlyArray<OpenBotChatCardPayload> {
  if (depth > 4 || toolResult === null || toolResult === undefined) return [];

  if (typeof toolResult === "string") {
    const trimmed = toolResult.trim();
    if (!trimmed) return [];
    if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        const nested = parseOpenBotToolResultCardsInner(parsed, depth + 1);
        if (nested.length > 0) return nested;
      } catch {
        // Fall through to markdown card fence parsing.
      }
    }
    return parseOpenBotMessageCards(trimmed).cards;
  }

  if (Array.isArray(toolResult)) {
    return toolResult.flatMap((entry) => parseOpenBotToolResultCardsInner(entry, depth + 1));
  }

  const record = asRecord(toolResult);
  if (!record) return [];

  const direct = normalizeOpenBotCardPayload(record);
  if (direct) return [direct];

  if (record.type === "text" || (record.text !== undefined && record.kind === undefined)) {
    const textPayload =
      typeof record.text === "string"
        ? record.text
        : typeof asRecord(record.text)?.text === "string"
          ? String(asRecord(record.text)?.text)
          : undefined;
    if (textPayload !== undefined) {
      return parseOpenBotToolResultCardsInner(textPayload, depth + 1);
    }
  }

  const cards: OpenBotChatCardPayload[] = [];
  if (record.structuredContent !== undefined) {
    cards.push(...parseOpenBotToolResultCardsInner(record.structuredContent, depth + 1));
  }
  if (record.content !== undefined && cards.length === 0) {
    cards.push(...parseOpenBotToolResultCardsInner(record.content, depth + 1));
  }
  if (record.card !== undefined) {
    const card = normalizeOpenBotCardPayload(record.card);
    if (card) cards.push(card);
  }
  if (Array.isArray(record.cards)) {
    for (const item of record.cards) {
      const card = normalizeOpenBotCardPayload(item);
      if (card) cards.push(card);
    }
  }
  if (record.chart !== undefined) {
    const chartCard = parseOpenBotChartPayload(record.chart);
    if (chartCard) cards.push(chartCard);
  }
  if (record.visual !== undefined) {
    const vis = asRecord(record.visual);
    const card = vis ? normalizeOpenBotCardPayload({ kind: "chat-visual", ...vis }) : null;
    if (card) cards.push(card);
  }
  if (record.trace !== undefined) {
    const trace = asRecord(record.trace);
    const card = trace ? normalizeOpenBotCardPayload({ kind: "trace-waterfall", ...trace }) : null;
    if (card) cards.push(card);
  }
  if (record.meet !== undefined) {
    const meet = asRecord(record.meet);
    const card = meet ? normalizeOpenBotCardPayload({ kind: "meet-transcript", ...meet }) : null;
    if (card) cards.push(card);
  }
  if (record.media !== undefined) {
    const media = asRecord(record.media);
    const card = media ? normalizeOpenBotCardPayload({ kind: "inline-media", ...media }) : null;
    if (card) cards.push(card);
  }
  if (record.secretRequest !== undefined) {
    const secret = asRecord(record.secretRequest);
    const card = secret ? normalizeOpenBotCardPayload({ kind: "browser-secret", ...secret }) : null;
    if (card) cards.push(card);
  }
  if (record.healthRequest !== undefined) {
    const health = asRecord(record.healthRequest);
    const card = health ? normalizeOpenBotCardPayload({ kind: "health-request", ...health }) : null;
    if (card) cards.push(card);
  }
  if (record.instructionsChange !== undefined) {
    const change = asRecord(record.instructionsChange);
    const card = change
      ? normalizeOpenBotCardPayload({ kind: "instructions-change", ...change })
      : null;
    if (card) cards.push(card);
  }

  return cards;
}

export function parseOpenBotToolResultCards(
  toolResult: unknown,
): ReadonlyArray<OpenBotChatCardPayload> {
  return parseOpenBotToolResultCardsInner(toolResult, 0);
}

export function extractOpenBotCardsFromToolResults(
  results: ReadonlyArray<unknown>,
): ReadonlyArray<OpenBotChatCardPayload> {
  return results.flatMap((result) => parseOpenBotToolResultCards(result));
}
