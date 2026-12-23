import type { CrmPrivateField } from "./crmHelpers";

export interface SheetSort {
  readonly column: string;
  readonly descending: boolean;
}

export interface SheetRange {
  readonly min: number | null;
  readonly max: number | null;
}

export interface SheetState {
  readonly sort: SheetSort | null;
  readonly hidden: readonly string[];
  readonly order: readonly string[];
  readonly widths: Readonly<Record<string, number>>;
  readonly find: Readonly<Record<string, string>>;
  readonly range: Readonly<Record<string, SheetRange>>;
}

export type SheetSortKind = "text" | "date" | "number";
export type SheetSortValue = string | number | null;

export interface SheetColumn<R> {
  readonly id: string;
  readonly label: string;
  readonly width: number;
  readonly numeric?: boolean;
  readonly field?: CrmPrivateField;
  readonly sort?: {
    readonly kind: SheetSortKind;
    readonly value: (row: R) => SheetSortValue;
  };
  readonly text: (row: R) => string;
  readonly total?: (rows: readonly R[]) => {
    readonly label: string;
    readonly lines: readonly string[];
  } | null;
  readonly filter?: "text" | "none" | { readonly range: (row: R) => number | null };
}

export const COLUMN_MIN_WIDTH = 72;
export const COLUMN_MAX_WIDTH = 560;

export const DEFAULT_HIDDEN_SHEET_COLUMNS: readonly string[] = [
  "phone",
  "billingEmail",
  "taxId",
  "address",
  "stripeCustomerId",
  "notes",
];

const SHEET_STATE_STORAGE_KEY = "t3code:crm-customers-sheet:v1";

export function defaultCustomerSheetState(): SheetState {
  return {
    sort: { column: "name", descending: false },
    hidden: [...DEFAULT_HIDDEN_SHEET_COLUMNS],
    order: [],
    widths: {},
    find: {},
    range: {},
  };
}

export function parseNumber(text: string): number | null {
  const plain = text.replace(/[\s\u00a0\u202f'_]/gu, "");
  const at = Math.max(plain.lastIndexOf(","), plain.lastIndexOf("."));
  let digits = plain;
  if (at !== -1) {
    const mark = plain.charAt(at);
    const other = mark === "," ? "." : ",";
    const grouping =
      !plain.includes(other) && (plain.indexOf(mark) !== at || plain.length - at - 1 === 3);
    digits = grouping
      ? plain.replaceAll(mark, "")
      : `${plain.slice(0, at).replaceAll(other, "").replaceAll(mark, "")}.${plain.slice(at + 1)}`;
  }
  if (!/^-?(\d+(\.\d*)?|\.\d+)$/u.test(digits)) return null;
  return Number(digits);
}

const fractionCache = new Map<string, number>();

export function majorUnits(minor: number, currency: string): number {
  const code = currency || "USD";
  let digits = fractionCache.get(code);
  if (digits === undefined) {
    try {
      digits =
        new Intl.NumberFormat("en", { style: "currency", currency: code }).resolvedOptions()
          .maximumFractionDigits ?? 2;
    } catch {
      digits = 2;
    }
    fractionCache.set(code, digits);
  }
  return minor / 10 ** digits;
}

export function sortRows<R>(
  rows: readonly R[],
  columns: readonly SheetColumn<R>[],
  sort: SheetSort | null,
): readonly R[] {
  const value = sort ? columns.find((column) => column.id === sort.column)?.sort?.value : undefined;
  if (!sort || !value) return rows;
  const sign = sort.descending ? -1 : 1;
  return [...rows].toSorted((a, b) => {
    const x = value(a);
    const y = value(b);
    if (x === null || y === null) {
      if (x === y) return 0;
      return x === null ? 1 : -1;
    }
    if (typeof x === "number" && typeof y === "number") return sign * (x - y);
    return sign * String(x).localeCompare(String(y));
  });
}

function columnTest<R>(
  column: SheetColumn<R>,
  find: Readonly<Record<string, string>>,
  range: Readonly<Record<string, SheetRange>>,
): ((row: R) => boolean) | null {
  const filter = column.filter ?? "text";
  if (filter === "none") return null;
  if (filter === "text") {
    const needle = find[column.id]?.trim().toLowerCase() ?? "";
    return needle === "" ? null : (row) => column.text(row).toLowerCase().includes(needle);
  }
  const bounds = range[column.id];
  if (!bounds || (bounds.min === null && bounds.max === null)) return null;
  const { min, max } = bounds;
  return (row) => {
    const value = filter.range(row);
    return value !== null && (min === null || value >= min) && (max === null || value <= max);
  };
}

export function filterCount<R>(
  columns: readonly SheetColumn<R>[],
  find: Readonly<Record<string, string>>,
  range: Readonly<Record<string, SheetRange>>,
): number {
  return columns.filter((column) => columnTest(column, find, range) !== null).length;
}

export function filterRows<R>(
  rows: readonly R[],
  columns: readonly SheetColumn<R>[],
  find: Readonly<Record<string, string>>,
  range: Readonly<Record<string, SheetRange>>,
): readonly R[] {
  const tests = columns.flatMap((column) => {
    const test = columnTest(column, find, range);
    return test ? [test] : [];
  });
  return tests.length === 0 ? rows : rows.filter((row) => tests.every((test) => test(row)));
}

export function visibleColumns<R>(
  columns: readonly SheetColumn<R>[],
  hidden: readonly string[],
): SheetColumn<R>[] {
  return columns.filter((column, index) => index === 0 || !hidden.includes(column.id));
}

export function orderColumns<C extends { readonly id: string }>(
  columns: readonly C[],
  order: readonly string[],
): C[] {
  if (order.length === 0) return [...columns];
  const rank = (column: C) => {
    const at = order.indexOf(column.id);
    return at === -1 ? order.length + columns.indexOf(column) : at;
  };
  return [...columns].toSorted((a, b) => rank(a) - rank(b));
}

export function moveColumn(
  all: readonly string[],
  shown: readonly string[],
  id: string,
  step: -1 | 1,
): string[] {
  const at = shown.indexOf(id);
  const target = shown[at + step];
  if (at < 1 || at + step < 1 || target === undefined) return [...all];
  const next = all.filter((item) => item !== id);
  const place = next.indexOf(target);
  next.splice(step === 1 ? place + 1 : place, 0, id);
  return next;
}

export function placeColumn(
  all: readonly string[],
  id: string,
  target: string,
  after: boolean,
): string[] {
  const next = all.filter((item) => item !== id);
  const at = next.indexOf(target);
  if (at === -1 || (at === 0 && !after)) return [...all];
  next.splice(after ? at + 1 : at, 0, id);
  return next;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readStringArray(value: unknown, max: number): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is string => typeof item === "string" && item.length <= 200)
    .slice(0, max);
}

export function readCustomerSheetState(): SheetState {
  const fallback = defaultCustomerSheetState();
  try {
    const raw = globalThis.localStorage?.getItem(SHEET_STATE_STORAGE_KEY);
    if (!raw) return fallback;
    const parsed: unknown = JSON.parse(raw);
    if (!isPlainRecord(parsed)) return fallback;
    const sortObj = isPlainRecord(parsed.sort) ? parsed.sort : null;
    const widthsObj = isPlainRecord(parsed.widths) ? parsed.widths : {};
    const findObj = isPlainRecord(parsed.find) ? parsed.find : {};
    const rangeObj = isPlainRecord(parsed.range) ? parsed.range : {};
    return {
      sort:
        sortObj && typeof sortObj.column === "string" && typeof sortObj.descending === "boolean"
          ? { column: sortObj.column, descending: sortObj.descending }
          : parsed.sort === null
            ? null
            : fallback.sort,
      hidden: Array.isArray(parsed.hidden) ? readStringArray(parsed.hidden, 50) : fallback.hidden,
      order: readStringArray(parsed.order, 50),
      widths: Object.fromEntries(
        Object.entries(widthsObj)
          .filter(
            (entry): entry is [string, number] =>
              typeof entry[1] === "number" && Number.isFinite(entry[1]),
          )
          .map(([id, width]) => [
            id,
            Math.min(COLUMN_MAX_WIDTH, Math.max(COLUMN_MIN_WIDTH, Math.round(width))),
          ]),
      ),
      find: Object.fromEntries(
        Object.entries(findObj)
          .filter(
            (entry): entry is [string, string] =>
              typeof entry[1] === "string" && entry[1].trim() !== "",
          )
          .map(([id, text]) => [id, text.slice(0, 200)])
          .slice(0, 50),
      ),
      range: Object.fromEntries(
        Object.entries(rangeObj)
          .map(([id, item]): [string, SheetRange] => {
            const bounds = isPlainRecord(item) ? item : null;
            const min =
              typeof bounds?.min === "number" && Number.isFinite(bounds.min) ? bounds.min : null;
            const max =
              typeof bounds?.max === "number" && Number.isFinite(bounds.max) ? bounds.max : null;
            return [id, { min, max }];
          })
          .filter(([, item]) => item.min !== null || item.max !== null)
          .slice(0, 50),
      ),
    };
  } catch {
    return fallback;
  }
}

export function saveCustomerSheetState(state: SheetState): void {
  try {
    globalThis.localStorage?.setItem(SHEET_STATE_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage quota or private-mode errors
  }
}
