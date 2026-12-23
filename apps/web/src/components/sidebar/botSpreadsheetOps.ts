import type { OpenBotSpreadsheetCellEdit } from "@t3tools/contracts";

export interface CellCoord {
  readonly row: number;
  readonly col: number;
}

export interface CellRange {
  readonly top: number;
  readonly bottom: number;
  readonly left: number;
  readonly right: number;
}

export type CellAlign = "left" | "center" | "right";
export type CellBgToken = "none" | "yellow" | "green" | "blue" | "red" | "gray";
export type CellTextColorToken = "default" | "red" | "green" | "blue" | "muted";

export interface CellStyle {
  readonly bold?: boolean;
  readonly italic?: boolean;
  readonly align?: CellAlign;
  readonly bg?: CellBgToken;
  readonly color?: CellTextColorToken;
}

export interface FreezePanes {
  readonly rows: number;
  readonly cols: number;
}

export interface ColumnSort {
  readonly col: number;
  readonly direction: "asc" | "desc";
}

export interface WorksheetModel {
  readonly id: string;
  readonly name: string;
  readonly serverSheetName: string | null;
  readonly hydrated: boolean;
  readonly rowCount: number;
  readonly columnCount: number;
  readonly rows: readonly (readonly string[])[];
  readonly formulas: Readonly<Record<string, string>>;
  readonly baseRows: readonly (readonly string[])[];
  readonly baseFormulas: Readonly<Record<string, string>>;
  readonly styles: Readonly<Record<string, CellStyle>>;
  readonly merges: readonly CellRange[];
  readonly freeze: FreezePanes;
  readonly columnFilters: Readonly<Record<number, string>>;
  readonly sort: ColumnSort | null;
}

export interface WorkbookModel {
  readonly sheets: readonly WorksheetModel[];
  readonly activeSheetIndex: number;
}

export interface UndoEntry<T> {
  readonly state: T;
  readonly label: string;
  readonly groupKey?: string;
}

export interface UndoHistory<T> {
  readonly past: readonly UndoEntry<T>[];
  readonly present: T;
  readonly future: readonly UndoEntry<T>[];
  readonly maxDepth: number;
}

export type SheetNameValidationResult =
  | { readonly ok: true; readonly name: string }
  | { readonly ok: false; readonly reason: "empty" | "invalid_chars" | "too_long" | "duplicate" };

export interface PersistedSheetMetadata {
  readonly id: string;
  readonly name: string;
  readonly serverSheetName: string | null;
  readonly styles: Readonly<Record<string, CellStyle>>;
  readonly merges: readonly CellRange[];
  readonly freeze: FreezePanes;
  readonly localRows?: readonly (readonly string[])[];
  readonly localFormulas?: Readonly<Record<string, string>>;
}

export interface PersistedWorkbookMetadata {
  readonly version: 1;
  readonly sheets: readonly PersistedSheetMetadata[];
  readonly deletedServerSheets: readonly string[];
}

const SHEET_NAME_MAX_LENGTH = 31;
const SHEET_NAME_FORBIDDEN = /[[\]:*?/\\]/u;
const DEFAULT_NEW_SHEET_ROWS = 12;
const DEFAULT_NEW_SHEET_COLS = 6;
const MAX_FREEZE_ROWS = 25;
const MAX_FREEZE_COLS = 15;
const CELL_REF_PATTERN = /^([A-Za-z]+)(\d+)$/u;

export function columnLetters(index: number): string {
  let n = index + 1;
  let result = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    result = String.fromCharCode(65 + rem) + result;
    n = Math.floor((n - 1) / 26);
  }
  return result;
}

export function lettersToColumnIndex(letters: string): number {
  let result = 0;
  const upper = letters.toUpperCase();
  for (let i = 0; i < upper.length; i += 1) {
    result = result * 26 + (upper.charCodeAt(i) - 64);
  }
  return result - 1;
}

export function cellAddressKey(row: number, col: number): string {
  return `${columnLetters(col)}${row + 1}`;
}

export function parseCellAddressKey(key: string): CellCoord | null {
  const match = CELL_REF_PATTERN.exec(key);
  if (!match) return null;
  const col = lettersToColumnIndex(match[1]!);
  const row = Number.parseInt(match[2]!, 10) - 1;
  if (!Number.isInteger(row) || row < 0 || col < 0) return null;
  return { row, col };
}

export function editMapKey(row: number, col: number): string {
  return `${row}:${col}`;
}

export function parseEditMapKey(key: string): CellCoord | null {
  const sep = key.indexOf(":");
  if (sep <= 0) return null;
  const row = Number.parseInt(key.slice(0, sep), 10);
  const col = Number.parseInt(key.slice(sep + 1), 10);
  if (!Number.isInteger(row) || !Number.isInteger(col) || row < 0 || col < 0) return null;
  return { row, col };
}

export function normalizeCellRange(a: CellCoord, b: CellCoord): CellRange {
  return {
    top: Math.min(a.row, b.row),
    bottom: Math.max(a.row, b.row),
    left: Math.min(a.col, b.col),
    right: Math.max(a.col, b.col),
  };
}

export function isSingleCellRange(range: CellRange): boolean {
  return range.top === range.bottom && range.left === range.right;
}

export function rangeAddressLabel(range: CellRange): string {
  const start = cellAddressKey(range.top, range.left);
  if (isSingleCellRange(range)) return start;
  return `${start}:${cellAddressKey(range.bottom, range.right)}`;
}

export function rangesOverlap(a: CellRange, b: CellRange): boolean {
  return !(a.bottom < b.top || a.top > b.bottom || a.right < b.left || a.left > b.right);
}

// ── Undo / Redo Stack ──────────────────────────────────────────────────────

export function createUndoHistory<T>(initial: T, maxDepth = 100): UndoHistory<T> {
  return {
    past: [],
    present: initial,
    future: [],
    maxDepth: Math.max(1, maxDepth),
  };
}

export function pushUndoHistory<T>(
  history: UndoHistory<T>,
  next: T,
  label: string,
  groupKey?: string,
): UndoHistory<T> {
  if (Object.is(next, history.present)) return history;
  if (groupKey && history.future.length === 0 && history.past.length > 0) {
    const top = history.past[history.past.length - 1];
    if (top && top.groupKey === groupKey) {
      return {
        ...history,
        present: next,
      };
    }
  }
  const entry: UndoEntry<T> = {
    state: history.present,
    label,
    ...(groupKey !== undefined ? { groupKey } : {}),
  };
  const nextPast =
    history.past.length >= history.maxDepth
      ? [...history.past.slice(history.past.length - history.maxDepth + 1), entry]
      : [...history.past, entry];
  return {
    past: nextPast,
    present: next,
    future: [],
    maxDepth: history.maxDepth,
  };
}

export function undoHistory<T>(history: UndoHistory<T>): UndoHistory<T> {
  if (history.past.length === 0) return history;
  const previous = history.past[history.past.length - 1]!;
  return {
    past: history.past.slice(0, -1),
    present: previous.state,
    future: [{ state: history.present, label: previous.label }, ...history.future],
    maxDepth: history.maxDepth,
  };
}

export function redoHistory<T>(history: UndoHistory<T>): UndoHistory<T> {
  if (history.future.length === 0) return history;
  const [nextEntry, ...restFuture] = history.future;
  if (!nextEntry) return history;
  return {
    past: [...history.past, { state: history.present, label: nextEntry.label }],
    present: nextEntry.state,
    future: restFuture,
    maxDepth: history.maxDepth,
  };
}

export function replaceUndoPresent<T>(history: UndoHistory<T>, next: T): UndoHistory<T> {
  return {
    ...history,
    present: next,
  };
}

export function canUndo<T>(history: UndoHistory<T>): boolean {
  return history.past.length > 0;
}

export function canRedo<T>(history: UndoHistory<T>): boolean {
  return history.future.length > 0;
}

// ── CSV Parse & Serialize (RFC 4180) ───────────────────────────────────────

export function parseCsv(rawText: string): string[][] {
  const text = rawText.startsWith("\uFEFF") ? rawText.slice(1) : rawText;
  if (text.length === 0) return [];

  const rows: string[][] = [];
  let currentRow: string[] = [];
  let field = "";
  let inQuotes = false;
  let i = 0;

  while (i < text.length) {
    const ch = text[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 2;
        } else {
          inQuotes = false;
          i += 1;
        }
      } else {
        field += ch;
        i += 1;
      }
      continue;
    }

    if (ch === '"' && field.length === 0) {
      inQuotes = true;
      i += 1;
    } else if (ch === ",") {
      currentRow.push(field);
      field = "";
      i += 1;
    } else if (ch === "\r" || ch === "\n") {
      currentRow.push(field);
      rows.push(currentRow);
      currentRow = [];
      field = "";
      if (ch === "\r" && text[i + 1] === "\n") {
        i += 2;
      } else {
        i += 1;
      }
    } else {
      field += ch;
      i += 1;
    }
  }

  // Avoid creating a phantom trailing row when the file ends with a newline.
  if (inQuotes || field.length > 0 || currentRow.length > 0) {
    currentRow.push(field);
    rows.push(currentRow);
  }

  let maxCols = 0;
  for (const row of rows) {
    if (row.length > maxCols) maxCols = row.length;
  }
  if (maxCols === 0) return [];
  return rows.map((row) =>
    row.length < maxCols
      ? [...row, ...Array.from({ length: maxCols - row.length }, () => "")]
      : row,
  );
}

export function serializeCsv(rows: readonly (readonly string[])[]): string {
  return rows
    .map((row) =>
      row
        .map((cell) => {
          const value = cell ?? "";
          if (
            value.includes(",") ||
            value.includes('"') ||
            value.includes("\n") ||
            value.includes("\r")
          ) {
            return `"${value.replaceAll('"', '""')}"`;
          }
          return value;
        })
        .join(","),
    )
    .join("\r\n");
}

// ── Grid & Sheet Helpers ───────────────────────────────────────────────────

function normalizeGrid(
  rows: readonly (readonly string[])[],
  minCols = 0,
): { readonly rows: string[][]; readonly rowCount: number; readonly columnCount: number } {
  let maxCols = minCols;
  for (const row of rows) {
    if (row.length > maxCols) maxCols = row.length;
  }
  const normalized = rows.map((row) => {
    if (row.length === maxCols) return [...row];
    return [...row, ...Array.from({ length: maxCols - row.length }, () => "")];
  });
  return {
    rows: normalized,
    rowCount: normalized.length,
    columnCount: maxCols,
  };
}

function makeEmptyGrid(rowCount: number, colCount: number): string[][] {
  return Array.from({ length: rowCount }, () => Array.from({ length: colCount }, () => ""));
}

function makeSheetId(prefix: string, index: number): string {
  return `${prefix}:${index}:${Math.random().toString(36).slice(2, 8)}`;
}

export function getSheetCellRawInput(sheet: WorksheetModel, row: number, col: number): string {
  const addr = cellAddressKey(row, col);
  const formula = sheet.formulas[addr];
  if (formula !== undefined && formula.length > 0) {
    return formula.startsWith("=") ? formula : `=${formula}`;
  }
  return sheet.rows[row]?.[col] ?? "";
}

export function getSheetCellDisplayValue(sheet: WorksheetModel, row: number, col: number): string {
  return sheet.rows[row]?.[col] ?? "";
}

function getBaseCellRawInput(sheet: WorksheetModel, row: number, col: number): string {
  const addr = cellAddressKey(row, col);
  const formula = sheet.baseFormulas[addr];
  if (formula !== undefined && formula.length > 0) {
    return formula.startsWith("=") ? formula : `=${formula}`;
  }
  return sheet.baseRows[row]?.[col] ?? "";
}

export function isCellDirty(sheet: WorksheetModel, row: number, col: number): boolean {
  if (!sheet.hydrated) return false;
  return getSheetCellRawInput(sheet, row, col) !== getBaseCellRawInput(sheet, row, col);
}

export function computeSheetPendingEdits(
  sheet: WorksheetModel,
): readonly OpenBotSpreadsheetCellEdit[] {
  if (!sheet.hydrated) return [];
  const maxRows = Math.max(sheet.rows.length, sheet.baseRows.length);
  let maxCols = Math.max(
    sheet.columnCount,
    sheet.rows[0]?.length ?? 0,
    sheet.baseRows[0]?.length ?? 0,
  );
  for (const row of sheet.rows) {
    if (row.length > maxCols) maxCols = row.length;
  }
  for (const row of sheet.baseRows) {
    if (row.length > maxCols) maxCols = row.length;
  }
  const edits: OpenBotSpreadsheetCellEdit[] = [];
  for (let r = 0; r < maxRows; r += 1) {
    for (let c = 0; c < maxCols; c += 1) {
      const current = getSheetCellRawInput(sheet, r, c);
      const base = getBaseCellRawInput(sheet, r, c);
      if (current !== base) {
        edits.push({ row: r, column: c, input: current });
      }
    }
  }
  return edits;
}

export function countWorkbookPendingEdits(workbook: WorkbookModel): number {
  let total = 0;
  for (const sheet of workbook.sheets) {
    total += computeSheetPendingEdits(sheet).length;
  }
  return total;
}

export function markWorkbookBaselineSaved(
  workbook: WorkbookModel,
  savedSheetIds: ReadonlySet<string>,
): WorkbookModel {
  return {
    ...workbook,
    sheets: workbook.sheets.map((sheet) => {
      if (!savedSheetIds.has(sheet.id)) return sheet;
      return {
        ...sheet,
        baseRows: sheet.rows.map((row) => [...row]),
        baseFormulas: { ...sheet.formulas },
      };
    }),
  };
}

export function createWorkbookFromServerSheet(params: {
  readonly sheetNames: readonly string[];
  readonly activeSheetName: string;
  readonly rowCount: number;
  readonly columnCount: number;
  readonly rows: readonly (readonly string[])[];
  readonly formulas: Readonly<Record<string, string>>;
  readonly metadata?: PersistedWorkbookMetadata | null;
}): WorkbookModel {
  const deletedSet = new Set(params.metadata?.deletedServerSheets ?? []);
  const metaByServerName = new Map<string, PersistedSheetMetadata>();
  for (const entry of params.metadata?.sheets ?? []) {
    if (entry.serverSheetName) {
      metaByServerName.set(entry.serverSheetName, entry);
    }
  }

  const normalized = normalizeGrid(params.rows, params.columnCount);
  const sheets: WorksheetModel[] = [];
  for (const [idx, serverName] of params.sheetNames.entries()) {
    if (deletedSet.has(serverName) && serverName !== params.activeSheetName) continue;
    const meta = metaByServerName.get(serverName);
    const isActive = serverName === params.activeSheetName;
    sheets.push({
      id: meta?.id ?? `server:${serverName}:${idx}`,
      name: meta?.name ?? serverName,
      serverSheetName: serverName,
      hydrated: isActive,
      rowCount: isActive ? Math.max(params.rowCount, normalized.rowCount) : 0,
      columnCount: isActive ? Math.max(params.columnCount, normalized.columnCount) : 0,
      rows: isActive ? normalized.rows : [],
      formulas: isActive ? { ...params.formulas } : {},
      baseRows: isActive ? normalized.rows.map((r) => [...r]) : [],
      baseFormulas: isActive ? { ...params.formulas } : {},
      styles: meta?.styles ? { ...meta.styles } : {},
      merges: meta?.merges ? [...meta.merges] : [],
      freeze: meta?.freeze ? { ...meta.freeze } : { rows: 0, cols: 0 },
      columnFilters: {},
      sort: null,
    });
  }

  for (const entry of params.metadata?.sheets ?? []) {
    if (entry.serverSheetName !== null) continue;
    const localRows = entry.localRows
      ? normalizeGrid(entry.localRows, 1)
      : {
          rows: makeEmptyGrid(DEFAULT_NEW_SHEET_ROWS, DEFAULT_NEW_SHEET_COLS),
          rowCount: DEFAULT_NEW_SHEET_ROWS,
          columnCount: DEFAULT_NEW_SHEET_COLS,
        };
    sheets.push({
      id: entry.id,
      name: entry.name,
      serverSheetName: null,
      hydrated: true,
      rowCount: localRows.rowCount,
      columnCount: localRows.columnCount,
      rows: localRows.rows,
      formulas: entry.localFormulas ? { ...entry.localFormulas } : {},
      baseRows: localRows.rows.map((r) => [...r]),
      baseFormulas: entry.localFormulas ? { ...entry.localFormulas } : {},
      styles: { ...entry.styles },
      merges: [...entry.merges],
      freeze: { ...entry.freeze },
      columnFilters: {},
      sort: null,
    });
  }

  const activeIdx = Math.max(
    0,
    sheets.findIndex((s) => s.serverSheetName === params.activeSheetName),
  );
  return {
    sheets,
    activeSheetIndex: activeIdx,
  };
}

export function hydrateServerSheetInWorkbook(
  workbook: WorkbookModel,
  sheetIndex: number,
  serverData: {
    readonly rowCount: number;
    readonly columnCount: number;
    readonly rows: readonly (readonly string[])[];
    readonly formulas: Readonly<Record<string, string>>;
  },
): WorkbookModel {
  const target = workbook.sheets[sheetIndex];
  if (!target) return workbook;
  const normalized = normalizeGrid(serverData.rows, serverData.columnCount);
  const updated: WorksheetModel = {
    ...target,
    hydrated: true,
    rowCount: Math.max(serverData.rowCount, normalized.rowCount),
    columnCount: Math.max(serverData.columnCount, normalized.columnCount),
    rows: normalized.rows,
    formulas: { ...serverData.formulas },
    baseRows: normalized.rows.map((r) => [...r]),
    baseFormulas: { ...serverData.formulas },
  };
  return {
    ...workbook,
    sheets: workbook.sheets.map((s, idx) => (idx === sheetIndex ? updated : s)),
  };
}

export function createWorkbookFromCsv(
  rawSheetName: string,
  csvRows: readonly (readonly string[])[],
): WorkbookModel {
  const safeName = sanitizeSheetName(rawSheetName) || "Sheet1";
  const normalized =
    csvRows.length > 0
      ? normalizeGrid(csvRows, 1)
      : {
          rows: makeEmptyGrid(DEFAULT_NEW_SHEET_ROWS, DEFAULT_NEW_SHEET_COLS),
          rowCount: DEFAULT_NEW_SHEET_ROWS,
          columnCount: DEFAULT_NEW_SHEET_COLS,
        };
  const formulas: Record<string, string> = {};
  for (let r = 0; r < normalized.rows.length; r += 1) {
    const row = normalized.rows[r]!;
    for (let c = 0; c < row.length; c += 1) {
      const value = row[c] ?? "";
      if (value.startsWith("=")) {
        formulas[cellAddressKey(r, c)] = value;
      }
    }
  }
  const sheet: WorksheetModel = {
    id: makeSheetId("csv", 0),
    name: safeName,
    serverSheetName: null,
    hydrated: true,
    rowCount: normalized.rowCount,
    columnCount: normalized.columnCount,
    rows: normalized.rows,
    formulas,
    baseRows: normalized.rows.map((r) => [...r]),
    baseFormulas: { ...formulas },
    styles: {},
    merges: [],
    freeze: { rows: 0, cols: 0 },
    columnFilters: {},
    sort: null,
  };
  return {
    sheets: [sheet],
    activeSheetIndex: 0,
  };
}

export function applyCsvImportToSheet(
  sheet: WorksheetModel,
  csvRows: readonly (readonly string[])[],
): WorksheetModel {
  const normalized = normalizeGrid(csvRows, 1);
  const formulas: Record<string, string> = {};
  for (let r = 0; r < normalized.rows.length; r += 1) {
    const row = normalized.rows[r]!;
    for (let c = 0; c < row.length; c += 1) {
      const value = row[c] ?? "";
      if (value.startsWith("=")) {
        formulas[cellAddressKey(r, c)] = value;
      }
    }
  }
  return {
    ...sheet,
    hydrated: true,
    rowCount: normalized.rowCount,
    columnCount: normalized.columnCount,
    rows: normalized.rows,
    formulas,
    styles: {},
    merges: [],
    freeze: {
      rows: Math.min(sheet.freeze.rows, normalized.rowCount),
      cols: Math.min(sheet.freeze.cols, normalized.columnCount),
    },
    columnFilters: {},
    sort: null,
  };
}

export function getActiveSheet(workbook: WorkbookModel): WorksheetModel | null {
  return workbook.sheets[workbook.activeSheetIndex] ?? workbook.sheets[0] ?? null;
}

export function updateActiveSheet(
  workbook: WorkbookModel,
  updater: (sheet: WorksheetModel) => WorksheetModel,
): WorkbookModel {
  const active = workbook.sheets[workbook.activeSheetIndex];
  if (!active) return workbook;
  const nextSheet = updater(active);
  if (nextSheet === active) return workbook;
  return {
    ...workbook,
    sheets: workbook.sheets.map((s, idx) => (idx === workbook.activeSheetIndex ? nextSheet : s)),
  };
}

// ── Worksheet Add / Delete / Rename ────────────────────────────────────────

export function sanitizeSheetName(raw: string): string {
  return raw
    .trim()
    .replace(/[[\]:*?/\\]/gu, "")
    .slice(0, SHEET_NAME_MAX_LENGTH)
    .trim();
}

export function validateSheetName(
  workbook: WorkbookModel,
  rawName: string,
  excludeIndex?: number,
): SheetNameValidationResult {
  const trimmed = rawName.trim();
  if (trimmed.length === 0) return { ok: false, reason: "empty" };
  if (SHEET_NAME_FORBIDDEN.test(trimmed)) return { ok: false, reason: "invalid_chars" };
  if (trimmed.length > SHEET_NAME_MAX_LENGTH) return { ok: false, reason: "too_long" };
  const lower = trimmed.toLowerCase();
  const duplicate = workbook.sheets.some(
    (sheet, idx) => idx !== excludeIndex && sheet.name.toLowerCase() === lower,
  );
  if (duplicate) return { ok: false, reason: "duplicate" };
  return { ok: true, name: trimmed };
}

export function nextDefaultSheetName(workbook: WorkbookModel): string {
  const existing = new Set(workbook.sheets.map((s) => s.name.toLowerCase()));
  let index = workbook.sheets.length + 1;
  while (existing.has(`sheet${index}`)) {
    index += 1;
  }
  // oxlint-disable-next-line t3code/no-untranslated-copy -- Standard spreadsheet worksheet identifier (Sheet1, Sheet2, ...).
  return `Sheet${index}`;
}

export function addWorksheet(workbook: WorkbookModel, requestedName?: string): WorkbookModel {
  let finalName = nextDefaultSheetName(workbook);
  if (requestedName !== undefined) {
    const validated = validateSheetName(workbook, requestedName);
    if (!validated.ok) return workbook;
    finalName = validated.name;
  }
  const emptyRows = makeEmptyGrid(DEFAULT_NEW_SHEET_ROWS, DEFAULT_NEW_SHEET_COLS);
  const newSheet: WorksheetModel = {
    id: makeSheetId("local", workbook.sheets.length),
    name: finalName,
    serverSheetName: null,
    hydrated: true,
    rowCount: DEFAULT_NEW_SHEET_ROWS,
    columnCount: DEFAULT_NEW_SHEET_COLS,
    rows: emptyRows,
    formulas: {},
    baseRows: emptyRows.map((r) => [...r]),
    baseFormulas: {},
    styles: {},
    merges: [],
    freeze: { rows: 0, cols: 0 },
    columnFilters: {},
    sort: null,
  };
  return {
    sheets: [...workbook.sheets, newSheet],
    activeSheetIndex: workbook.sheets.length,
  };
}

export function deleteWorksheet(workbook: WorkbookModel, index: number): WorkbookModel {
  if (workbook.sheets.length <= 1) return workbook;
  if (index < 0 || index >= workbook.sheets.length) return workbook;
  const nextSheets = workbook.sheets.filter((_, idx) => idx !== index);
  const nextActive =
    workbook.activeSheetIndex === index
      ? Math.min(index, nextSheets.length - 1)
      : workbook.activeSheetIndex > index
        ? workbook.activeSheetIndex - 1
        : workbook.activeSheetIndex;
  return {
    sheets: nextSheets,
    activeSheetIndex: Math.max(0, nextActive),
  };
}

export function renameWorksheet(
  workbook: WorkbookModel,
  index: number,
  rawName: string,
): WorkbookModel {
  const target = workbook.sheets[index];
  if (!target) return workbook;
  const validated = validateSheetName(workbook, rawName, index);
  if (!validated.ok) return workbook;
  if (validated.name === target.name) return workbook;
  return {
    ...workbook,
    sheets: workbook.sheets.map((s, idx) => (idx === index ? { ...s, name: validated.name } : s)),
  };
}

// ── Cell Value & Style Edits ───────────────────────────────────────────────

export function setCellInput(
  sheet: WorksheetModel,
  row: number,
  col: number,
  input: string,
): WorksheetModel {
  if (row < 0 || col < 0) return sheet;
  const currentRaw = getSheetCellRawInput(sheet, row, col);
  if (currentRaw === input && row < sheet.rows.length && col < sheet.columnCount) {
    return sheet;
  }
  const targetRows = Math.max(sheet.rows.length, row + 1);
  const targetCols = Math.max(sheet.columnCount, col + 1, 1);
  const nextRows: string[][] = Array.from({ length: targetRows }, (_, r) => {
    const source = sheet.rows[r];
    if (!source) return Array.from({ length: targetCols }, () => "");
    if (source.length >= targetCols) return [...source];
    return [...source, ...Array.from({ length: targetCols - source.length }, () => "")];
  });
  nextRows[row]![col] = input;

  const addr = cellAddressKey(row, col);
  const nextFormulas = { ...sheet.formulas };
  if (input.startsWith("=")) {
    nextFormulas[addr] = input;
  } else {
    delete nextFormulas[addr];
  }

  return {
    ...sheet,
    rowCount: Math.max(sheet.rowCount, targetRows),
    columnCount: Math.max(sheet.columnCount, targetCols),
    rows: nextRows,
    formulas: nextFormulas,
  };
}

export function clearCellRange(sheet: WorksheetModel, range: CellRange): WorksheetModel {
  const maxRow = Math.min(range.bottom, sheet.rows.length - 1);
  const maxCol = Math.min(range.right, Math.max(sheet.columnCount, 1) - 1);
  if (maxRow < range.top || maxCol < range.left) return sheet;

  let changed = false;
  const nextRows = sheet.rows.map((row) => [...row]);
  const nextFormulas = { ...sheet.formulas };

  for (let r = range.top; r <= maxRow; r += 1) {
    const row = nextRows[r];
    if (!row) continue;
    for (let c = range.left; c <= maxCol; c += 1) {
      const addr = cellAddressKey(r, c);
      if ((row[c] ?? "") !== "" || addr in nextFormulas) {
        changed = true;
        row[c] = "";
        delete nextFormulas[addr];
      }
    }
  }
  if (!changed) return sheet;
  return {
    ...sheet,
    rows: nextRows,
    formulas: nextFormulas,
  };
}

function normalizeStyle(style: CellStyle): CellStyle | null {
  const clean: {
    bold?: boolean;
    italic?: boolean;
    align?: CellAlign;
    bg?: CellBgToken;
    color?: CellTextColorToken;
  } = {};
  if (style.bold) clean.bold = true;
  if (style.italic) clean.italic = true;
  if (style.align && style.align !== "left") clean.align = style.align;
  if (style.bg && style.bg !== "none") clean.bg = style.bg;
  if (style.color && style.color !== "default") clean.color = style.color;
  return Object.keys(clean).length > 0 ? clean : null;
}

export function applyStyleToRange(
  sheet: WorksheetModel,
  range: CellRange,
  patch: Partial<CellStyle>,
): WorksheetModel {
  const nextStyles: Record<string, CellStyle> = { ...sheet.styles };
  let changed = false;
  for (let r = range.top; r <= range.bottom; r += 1) {
    for (let c = range.left; c <= range.right; c += 1) {
      const key = editMapKey(r, c);
      const prev = nextStyles[key] ?? {};
      const merged = normalizeStyle({ ...prev, ...patch });
      if (merged === null) {
        if (key in nextStyles) {
          delete nextStyles[key];
          changed = true;
        }
      } else {
        const prevNorm = normalizeStyle(prev);
        if (
          prevNorm?.bold !== merged.bold ||
          prevNorm?.italic !== merged.italic ||
          prevNorm?.align !== merged.align ||
          prevNorm?.bg !== merged.bg ||
          prevNorm?.color !== merged.color
        ) {
          nextStyles[key] = merged;
          changed = true;
        }
      }
    }
  }
  if (!changed) return sheet;
  return {
    ...sheet,
    styles: nextStyles,
  };
}

// ── Merge / Unmerge Cells ──────────────────────────────────────────────────

export function findMergeAtCell(
  merges: readonly CellRange[],
  row: number,
  col: number,
): CellRange | null {
  for (const merge of merges) {
    if (row >= merge.top && row <= merge.bottom && col >= merge.left && col <= merge.right) {
      return merge;
    }
  }
  return null;
}

export function hasOverlappingMerge(merges: readonly CellRange[], range: CellRange): boolean {
  return merges.some((merge) => rangesOverlap(merge, range));
}

export function mergeCells(sheet: WorksheetModel, rawRange: CellRange): WorksheetModel {
  const range = normalizeCellRange(
    { row: rawRange.top, col: rawRange.left },
    { row: rawRange.bottom, col: rawRange.right },
  );
  if (isSingleCellRange(range)) return sheet;

  // Promote the top-left value if non-empty, otherwise the first non-empty cell in row-major order.
  let anchorInput = getSheetCellRawInput(sheet, range.top, range.left);
  if (anchorInput === "") {
    outer: for (let r = range.top; r <= range.bottom; r += 1) {
      for (let c = range.left; c <= range.right; c += 1) {
        const candidate = getSheetCellRawInput(sheet, r, c);
        if (candidate !== "") {
          anchorInput = candidate;
          break outer;
        }
      }
    }
  }

  let next = clearCellRange(sheet, range);
  if (anchorInput !== "") {
    next = setCellInput(next, range.top, range.left, anchorInput);
  }
  const keptMerges = next.merges.filter((existing) => !rangesOverlap(existing, range));
  return {
    ...next,
    merges: [...keptMerges, range],
  };
}

export function unmergeCells(sheet: WorksheetModel, range: CellRange): WorksheetModel {
  const kept = sheet.merges.filter((existing) => !rangesOverlap(existing, range));
  if (kept.length === sheet.merges.length) return sheet;
  return {
    ...sheet,
    merges: kept,
  };
}

export function shiftMergesForRowInsert(
  merges: readonly CellRange[],
  atRow: number,
): readonly CellRange[] {
  return merges.map((m) => {
    if (m.bottom < atRow) return m;
    if (m.top >= atRow) {
      return { ...m, top: m.top + 1, bottom: m.bottom + 1 };
    }
    return { ...m, bottom: m.bottom + 1 };
  });
}

export function shiftMergesForRowDelete(
  merges: readonly CellRange[],
  rowIndex: number,
): readonly CellRange[] {
  const next: CellRange[] = [];
  for (const m of merges) {
    if (m.bottom < rowIndex) {
      next.push(m);
    } else if (m.top > rowIndex) {
      next.push({ ...m, top: m.top - 1, bottom: m.bottom - 1 });
    } else {
      const nextBottom = m.bottom - 1;
      if (nextBottom >= m.top && !isSingleCellRange({ ...m, bottom: nextBottom })) {
        next.push({ ...m, bottom: nextBottom });
      }
    }
  }
  return next;
}

export function shiftMergesForColInsert(
  merges: readonly CellRange[],
  atCol: number,
): readonly CellRange[] {
  return merges.map((m) => {
    if (m.right < atCol) return m;
    if (m.left >= atCol) {
      return { ...m, left: m.left + 1, right: m.right + 1 };
    }
    return { ...m, right: m.right + 1 };
  });
}

export function shiftMergesForColDelete(
  merges: readonly CellRange[],
  colIndex: number,
): readonly CellRange[] {
  const next: CellRange[] = [];
  for (const m of merges) {
    if (m.right < colIndex) {
      next.push(m);
    } else if (m.left > colIndex) {
      next.push({ ...m, left: m.left - 1, right: m.right - 1 });
    } else {
      const nextRight = m.right - 1;
      if (nextRight >= m.left && !isSingleCellRange({ ...m, right: nextRight })) {
        next.push({ ...m, right: nextRight });
      }
    }
  }
  return next;
}

// ── Row & Column Structural Ops ────────────────────────────────────────────

function shiftFormulasMap(
  formulas: Readonly<Record<string, string>>,
  axis: "row" | "col",
  atIndex: number,
  delta: 1 | -1,
): Record<string, string> {
  const next: Record<string, string> = {};
  for (const [key, value] of Object.entries(formulas)) {
    const coord = parseCellAddressKey(key);
    if (!coord) continue;
    if (axis === "row") {
      if (delta === -1 && coord.row === atIndex) continue;
      const nextRow = coord.row >= atIndex ? coord.row + delta : coord.row;
      if (nextRow >= 0) next[cellAddressKey(nextRow, coord.col)] = value;
    } else {
      if (delta === -1 && coord.col === atIndex) continue;
      const nextCol = coord.col >= atIndex ? coord.col + delta : coord.col;
      if (nextCol >= 0) next[cellAddressKey(coord.row, nextCol)] = value;
    }
  }
  return next;
}

function shiftStylesMap(
  styles: Readonly<Record<string, CellStyle>>,
  axis: "row" | "col",
  atIndex: number,
  delta: 1 | -1,
): Record<string, CellStyle> {
  const next: Record<string, CellStyle> = {};
  for (const [key, value] of Object.entries(styles)) {
    const coord = parseEditMapKey(key);
    if (!coord) continue;
    if (axis === "row") {
      if (delta === -1 && coord.row === atIndex) continue;
      const nextRow = coord.row >= atIndex ? coord.row + delta : coord.row;
      if (nextRow >= 0) next[editMapKey(nextRow, coord.col)] = value;
    } else {
      if (delta === -1 && coord.col === atIndex) continue;
      const nextCol = coord.col >= atIndex ? coord.col + delta : coord.col;
      if (nextCol >= 0) next[editMapKey(coord.row, nextCol)] = value;
    }
  }
  return next;
}

export function insertRowInSheet(sheet: WorksheetModel, atRow?: number): WorksheetModel {
  const insertAt =
    atRow !== undefined ? Math.max(0, Math.min(sheet.rows.length, atRow)) : sheet.rows.length;
  const cols = Math.max(1, sheet.columnCount);
  const emptyRow = Array.from({ length: cols }, () => "");
  const nextRows = [
    ...sheet.rows.slice(0, insertAt).map((r) => [...r]),
    emptyRow,
    ...sheet.rows.slice(insertAt).map((r) => [...r]),
  ];
  return {
    ...sheet,
    rowCount: Math.max(sheet.rowCount + 1, nextRows.length),
    columnCount: cols,
    rows: nextRows,
    formulas: shiftFormulasMap(sheet.formulas, "row", insertAt, 1),
    styles: shiftStylesMap(sheet.styles, "row", insertAt, 1),
    merges: shiftMergesForRowInsert(sheet.merges, insertAt),
    freeze: {
      rows:
        insertAt < sheet.freeze.rows
          ? Math.min(MAX_FREEZE_ROWS, sheet.freeze.rows + 1)
          : sheet.freeze.rows,
      cols: sheet.freeze.cols,
    },
  };
}

export function deleteRowInSheet(sheet: WorksheetModel, rowIndex: number): WorksheetModel {
  if (rowIndex < 0 || rowIndex >= sheet.rows.length) return sheet;
  const nextRows = sheet.rows.filter((_, idx) => idx !== rowIndex).map((r) => [...r]);
  return {
    ...sheet,
    rowCount: Math.max(0, nextRows.length),
    rows: nextRows,
    formulas: shiftFormulasMap(sheet.formulas, "row", rowIndex, -1),
    styles: shiftStylesMap(sheet.styles, "row", rowIndex, -1),
    merges: shiftMergesForRowDelete(sheet.merges, rowIndex),
    freeze: {
      rows:
        rowIndex < sheet.freeze.rows
          ? Math.max(0, sheet.freeze.rows - 1)
          : Math.min(sheet.freeze.rows, nextRows.length),
      cols: sheet.freeze.cols,
    },
  };
}

export function insertColumnInSheet(sheet: WorksheetModel, atCol?: number): WorksheetModel {
  const cols = Math.max(1, sheet.columnCount);
  const insertAt = atCol !== undefined ? Math.max(0, Math.min(cols, atCol)) : cols;
  const nextRows = sheet.rows.map((row) => {
    const padded =
      row.length < cols
        ? [...row, ...Array.from({ length: cols - row.length }, () => "")]
        : [...row];
    return [...padded.slice(0, insertAt), "", ...padded.slice(insertAt)];
  });
  const nextFilters: Record<number, string> = {};
  for (const [k, v] of Object.entries(sheet.columnFilters)) {
    const c = Number(k);
    if (!Number.isInteger(c)) continue;
    nextFilters[c >= insertAt ? c + 1 : c] = v;
  }
  const nextSort =
    sheet.sort === null
      ? null
      : {
          ...sheet.sort,
          col: sheet.sort.col >= insertAt ? sheet.sort.col + 1 : sheet.sort.col,
        };
  return {
    ...sheet,
    columnCount: cols + 1,
    rows: nextRows,
    formulas: shiftFormulasMap(sheet.formulas, "col", insertAt, 1),
    styles: shiftStylesMap(sheet.styles, "col", insertAt, 1),
    merges: shiftMergesForColInsert(sheet.merges, insertAt),
    columnFilters: nextFilters,
    sort: nextSort,
    freeze: {
      rows: sheet.freeze.rows,
      cols:
        insertAt < sheet.freeze.cols
          ? Math.min(MAX_FREEZE_COLS, sheet.freeze.cols + 1)
          : sheet.freeze.cols,
    },
  };
}

export function deleteColumnInSheet(sheet: WorksheetModel, colIndex: number): WorksheetModel {
  if (sheet.columnCount <= 1 || colIndex < 0 || colIndex >= sheet.columnCount) return sheet;
  const nextRows = sheet.rows.map((row) => row.filter((_, idx) => idx !== colIndex));
  const nextFilters: Record<number, string> = {};
  for (const [k, v] of Object.entries(sheet.columnFilters)) {
    const c = Number(k);
    if (!Number.isInteger(c) || c === colIndex) continue;
    nextFilters[c > colIndex ? c - 1 : c] = v;
  }
  const nextSort =
    sheet.sort === null || sheet.sort.col === colIndex
      ? null
      : {
          ...sheet.sort,
          col: sheet.sort.col > colIndex ? sheet.sort.col - 1 : sheet.sort.col,
        };
  const nextColCount = Math.max(1, sheet.columnCount - 1);
  return {
    ...sheet,
    columnCount: nextColCount,
    rows: nextRows,
    formulas: shiftFormulasMap(sheet.formulas, "col", colIndex, -1),
    styles: shiftStylesMap(sheet.styles, "col", colIndex, -1),
    merges: shiftMergesForColDelete(sheet.merges, colIndex),
    columnFilters: nextFilters,
    sort: nextSort,
    freeze: {
      rows: sheet.freeze.rows,
      cols:
        colIndex < sheet.freeze.cols
          ? Math.max(0, sheet.freeze.cols - 1)
          : Math.min(sheet.freeze.cols, nextColCount),
    },
  };
}

// ── Column Sort & Filter ───────────────────────────────────────────────────

function parseSortableNumber(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  const cleaned = trimmed
    .replace(/^[+$€£¥]/u, "")
    .replaceAll(",", "")
    .replace(/%$/u, "");
  if (cleaned.length === 0 || !/^[+-]?(?:\d+\.?\d*|\.\d+)$/u.test(cleaned)) return null;
  const parsed = Number(cleaned);
  return Number.isFinite(parsed) ? parsed : null;
}

function compareCellValues(aRaw: string, bRaw: string, direction: "asc" | "desc"): number {
  const aTrim = aRaw.trim();
  const bTrim = bRaw.trim();
  const aEmpty = aTrim.length === 0;
  const bEmpty = bTrim.length === 0;
  // Empty cells always sink to the bottom in both asc and desc sorts.
  if (aEmpty && bEmpty) return 0;
  if (aEmpty) return 1;
  if (bEmpty) return -1;

  const aNum = parseSortableNumber(aTrim);
  const bNum = parseSortableNumber(bTrim);
  let cmp: number;
  if (aNum !== null && bNum !== null) {
    cmp = aNum - bNum;
  } else if (aNum !== null) {
    cmp = -1;
  } else if (bNum !== null) {
    cmp = 1;
  } else {
    cmp = aTrim.localeCompare(bTrim, undefined, { numeric: true, sensitivity: "base" });
  }
  return direction === "asc" ? cmp : -cmp;
}

export function sortSheetByColumn(
  sheet: WorksheetModel,
  col: number,
  direction: "asc" | "desc",
  headerRows = sheet.freeze.rows,
): WorksheetModel {
  if (col < 0 || col >= Math.max(1, sheet.columnCount)) return sheet;
  const pinnedCount = Math.max(0, Math.min(headerRows, sheet.rows.length));
  if (sheet.rows.length - pinnedCount <= 1) {
    return { ...sheet, sort: { col, direction } };
  }

  const sortableIndices = Array.from(
    { length: sheet.rows.length - pinnedCount },
    (_, offset) => pinnedCount + offset,
  );
  sortableIndices.sort((rowA, rowB) => {
    const valA = sheet.rows[rowA]?.[col] ?? "";
    const valB = sheet.rows[rowB]?.[col] ?? "";
    const cmp = compareCellValues(valA, valB, direction);
    return cmp !== 0 ? cmp : rowA - rowB;
  });

  const rowMapping = new Map<number, number>();
  const nextRows: string[][] = [];
  for (let r = 0; r < pinnedCount; r += 1) {
    rowMapping.set(r, r);
    nextRows.push([...(sheet.rows[r] ?? [])]);
  }
  for (const [offset, originalRow] of sortableIndices.entries()) {
    const targetRow = pinnedCount + offset;
    rowMapping.set(originalRow, targetRow);
    nextRows.push([...(sheet.rows[originalRow] ?? [])]);
  }

  const nextFormulas: Record<string, string> = {};
  for (const [key, formula] of Object.entries(sheet.formulas)) {
    const coord = parseCellAddressKey(key);
    if (!coord) continue;
    const mappedRow = rowMapping.get(coord.row) ?? coord.row;
    nextFormulas[cellAddressKey(mappedRow, coord.col)] = formula;
  }

  const nextStyles: Record<string, CellStyle> = {};
  for (const [key, style] of Object.entries(sheet.styles)) {
    const coord = parseEditMapKey(key);
    if (!coord) continue;
    const mappedRow = rowMapping.get(coord.row) ?? coord.row;
    nextStyles[editMapKey(mappedRow, coord.col)] = style;
  }

  // Keep only merges that stay entirely within the pinned header region or single-row merges.
  const nextMerges: CellRange[] = [];
  for (const merge of sheet.merges) {
    if (merge.bottom < pinnedCount) {
      nextMerges.push(merge);
    } else if (merge.top === merge.bottom) {
      const mappedRow = rowMapping.get(merge.top) ?? merge.top;
      nextMerges.push({ ...merge, top: mappedRow, bottom: mappedRow });
    }
  }

  return {
    ...sheet,
    rows: nextRows,
    formulas: nextFormulas,
    styles: nextStyles,
    merges: nextMerges,
    sort: { col, direction },
  };
}

export function matchesColumnFilter(cellValue: string, rawQuery: string): boolean {
  const query = rawQuery.trim();
  if (query.length === 0) return true;
  const trimmedCell = cellValue.trim();

  if (query.startsWith("!=")) {
    return trimmedCell.toLowerCase() !== query.slice(2).trim().toLowerCase();
  }
  if (query.startsWith("=")) {
    return trimmedCell.toLowerCase() === query.slice(1).trim().toLowerCase();
  }
  if (query.startsWith(">=")) {
    const threshold = parseSortableNumber(query.slice(2));
    const num = parseSortableNumber(trimmedCell);
    return threshold !== null && num !== null && num >= threshold;
  }
  if (query.startsWith("<=")) {
    const threshold = parseSortableNumber(query.slice(2));
    const num = parseSortableNumber(trimmedCell);
    return threshold !== null && num !== null && num <= threshold;
  }
  if (query.startsWith(">")) {
    const threshold = parseSortableNumber(query.slice(1));
    const num = parseSortableNumber(trimmedCell);
    return threshold !== null && num !== null && num > threshold;
  }
  if (query.startsWith("<")) {
    const threshold = parseSortableNumber(query.slice(1));
    const num = parseSortableNumber(trimmedCell);
    return threshold !== null && num !== null && num < threshold;
  }
  if (query.startsWith("!") && query.length > 1) {
    return !trimmedCell.toLowerCase().includes(query.slice(1).trim().toLowerCase());
  }
  return trimmedCell.toLowerCase().includes(query.toLowerCase());
}

export function setColumnFilter(sheet: WorksheetModel, col: number, query: string): WorksheetModel {
  const trimmed = query.trim();
  const next = { ...sheet.columnFilters };
  if (trimmed.length === 0) {
    if (!(col in next)) return sheet;
    delete next[col];
  } else {
    if (next[col] === query) return sheet;
    next[col] = query;
  }
  return {
    ...sheet,
    columnFilters: next,
  };
}

export function clearAllColumnFilters(sheet: WorksheetModel): WorksheetModel {
  if (Object.keys(sheet.columnFilters).length === 0) return sheet;
  return {
    ...sheet,
    columnFilters: {},
  };
}

export function hasActiveColumnFilters(sheet: WorksheetModel): boolean {
  return Object.values(sheet.columnFilters).some((q) => q.trim().length > 0);
}

export function computeVisibleRowIndices(
  sheet: WorksheetModel,
  headerRows = sheet.freeze.rows,
): readonly number[] {
  const activeFilters = Object.entries(sheet.columnFilters)
    .map(([colStr, query]) => ({ col: Number(colStr), query: query.trim() }))
    .filter((entry) => Number.isInteger(entry.col) && entry.query.length > 0);

  if (activeFilters.length === 0) {
    return Array.from({ length: sheet.rows.length }, (_, idx) => idx);
  }

  const pinnedCount = Math.max(0, Math.min(headerRows, sheet.rows.length));
  const indices: number[] = [];
  for (let r = 0; r < sheet.rows.length; r += 1) {
    if (r < pinnedCount) {
      indices.push(r);
      continue;
    }
    const row = sheet.rows[r];
    let matched = true;
    for (const filter of activeFilters) {
      if (!matchesColumnFilter(row?.[filter.col] ?? "", filter.query)) {
        matched = false;
        break;
      }
    }
    if (matched) indices.push(r);
  }
  return indices;
}

// ── Freeze Panes ───────────────────────────────────────────────────────────

export function setFreezePanes(sheet: WorksheetModel, freeze: FreezePanes): WorksheetModel {
  const nextRows = Math.max(0, Math.min(MAX_FREEZE_ROWS, Math.min(freeze.rows, sheet.rows.length)));
  const nextCols = Math.max(
    0,
    Math.min(MAX_FREEZE_COLS, Math.min(freeze.cols, Math.max(1, sheet.columnCount))),
  );
  if (nextRows === sheet.freeze.rows && nextCols === sheet.freeze.cols) return sheet;
  return {
    ...sheet,
    freeze: { rows: nextRows, cols: nextCols },
  };
}

// ── Metadata Persistence ───────────────────────────────────────────────────

const STORAGE_PREFIX = "t3code:openbot-spreadsheet-meta:v1:";

export function spreadsheetMetaStorageKey(environmentId: string, fileKey: string): string {
  return `${STORAGE_PREFIX}${environmentId}:${fileKey}`;
}

export function buildPersistedWorkbookMetadata(
  workbook: WorkbookModel,
  originalServerSheetNames: readonly string[],
): PersistedWorkbookMetadata {
  const keptServerNames = new Set(
    workbook.sheets.map((s) => s.serverSheetName).filter((name): name is string => name !== null),
  );
  const deletedServerSheets = originalServerSheetNames.filter((name) => !keptServerNames.has(name));
  return {
    version: 1,
    sheets: workbook.sheets.map((sheet) => ({
      id: sheet.id,
      name: sheet.name,
      serverSheetName: sheet.serverSheetName,
      styles: sheet.styles,
      merges: sheet.merges,
      freeze: sheet.freeze,
      ...(sheet.serverSheetName === null
        ? { localRows: sheet.rows, localFormulas: sheet.formulas }
        : {}),
    })),
    deletedServerSheets,
  };
}

export function readPersistedWorkbookMetadata(
  storage: Storage | null | undefined,
  key: string,
): PersistedWorkbookMetadata | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(key);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      (parsed as { version?: unknown }).version !== 1 ||
      !Array.isArray((parsed as { sheets?: unknown }).sheets)
    ) {
      return null;
    }
    return parsed as PersistedWorkbookMetadata;
  } catch {
    return null;
  }
}

export function writePersistedWorkbookMetadata(
  storage: Storage | null | undefined,
  key: string,
  metadata: PersistedWorkbookMetadata,
): boolean {
  if (!storage) return false;
  try {
    storage.setItem(key, JSON.stringify(metadata));
    return true;
  } catch {
    return false;
  }
}
