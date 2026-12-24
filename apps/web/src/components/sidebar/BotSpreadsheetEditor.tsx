import {
  type DisplayList,
  type GridMeta,
  initWasm,
  isWasmAvailable,
  openWorkbook,
  paintDisplayList,
  type SheetInfo,
  type WorkbookHandle,
} from "@betteroffice/xlsx";
import {
  type CellAddr as CanvasCellAddr,
  type CellRange,
  cellAtPoint,
  cellRect,
  extendTo,
  hyperlinkAtCell,
  normalizeRange,
  parseHyperlinkLocation,
  rangeRect,
  type Selection as CanvasSelection,
  safeExternalHyperlink,
  selectionAt,
  selectionKeyReducer,
} from "@betteroffice/xlsx/headless";
import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { OPENBOT_LIBRARY_LIMITS } from "@t3tools/contracts/openbotLibrary";
import type {
  OpenBotSpreadsheetCellEdit,
  OpenBotSpreadsheetFile,
} from "@t3tools/contracts/openbotSpreadsheet";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  ArrowDownIcon,
  ArrowUpDownIcon,
  ArrowUpIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ExternalLinkIcon,
  FileSpreadsheetIcon,
  FolderOpenIcon,
  FunctionSquareIcon,
  PlusIcon,
  Trash2Icon,
  UploadIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { requestConfirmDialog } from "../../confirmDialog";
import { observeResize } from "../../lib/observeResize";
import { useOwnerWindow } from "../../lib/ownerWindow";
import type { OpenBotEnvironment } from "../../state/botProjects";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { toastManager } from "../ui/toast";
import {
  addWorksheet,
  applyCsvImportToSheet,
  applyStyleToRange,
  buildPersistedWorkbookMetadata,
  canRedo,
  canUndo,
  cellAddressKey,
  clearAllColumnFilters,
  clearCellRange,
  columnLetters,
  computeSheetPendingEdits,
  computeVisibleRowIndices,
  countWorkbookPendingEdits,
  createUndoHistory,
  createWorkbookFromCsv,
  createWorkbookFromServerSheet,
  deleteColumnInSheet,
  deleteRowInSheet,
  deleteWorksheet,
  editMapKey,
  findMergeAtCell,
  getActiveSheet,
  getSheetCellDisplayValue,
  getSheetCellRawInput,
  hasActiveColumnFilters,
  hasOverlappingMerge,
  hydrateServerSheetInWorkbook,
  insertColumnInSheet,
  insertRowInSheet,
  isCellDirty,
  markWorkbookBaselineSaved,
  mergeCells,
  parseCsv,
  pushUndoHistory,
  rangeAddressLabel,
  readPersistedWorkbookMetadata,
  redoHistory,
  renameWorksheet,
  replaceUndoPresent,
  serializeCsv,
  setCellInput,
  setColumnFilter,
  setFreezePanes,
  sortSheetByColumn,
  spreadsheetMetaStorageKey,
  type CellCoord,
  type CellStyle,
  type FreezePanes,
  type UndoHistory,
  type WorkbookModel,
  undoHistory,
  unmergeCells,
  updateActiveSheet,
  validateSheetName,
  writePersistedWorkbookMetadata,
} from "./botSpreadsheetOps";
import {
  BotSpreadsheetSheetTabs,
  BotSpreadsheetToolbar,
  CELL_ALIGN_CLASS,
  CELL_BG_CLASS,
  CELL_TEXT_COLOR_CLASS,
} from "./botSpreadsheetToolbar";

type SpreadsheetSession =
  | {
      readonly kind: "server";
      readonly file: OpenBotSpreadsheetFile;
      readonly originalServerSheetNames: readonly string[];
      readonly loadedMaxRows: number;
      readonly loadedMaxColumns: number;
    }
  | {
      readonly kind: "csv";
      readonly fileName: string;
    };

const HEADER_ROW_HEIGHT_PX = 28;
const FILTER_ROW_HEIGHT_PX = 32;
const DATA_ROW_HEIGHT_PX = 28;
const ROW_NUM_COL_WIDTH_PX = 40;
const DATA_COL_WIDTH_PX = 112;

function spreadsheetFileKey(file: OpenBotSpreadsheetFile): string {
  const normalized = file.path.replaceAll("\\", "/").replace(/^\/+/u, "");
  return file.kind === "workspace"
    ? `workspace:${file.agentId}:${normalized}`
    : `shared:${normalized}`;
}

function fileStemName(fileName: string): string {
  const base = fileName.replace(/^.*[/\\]/u, "");
  // oxlint-disable-next-line t3code/no-untranslated-copy -- Standard spreadsheet worksheet identifier fallback.
  return base.replace(/\.[^.]+$/u, "") || "Sheet1";
}

async function readFileTextSafe(file: File): Promise<string | null> {
  try {
    return await file.text();
  } catch {
    return null;
  }
}

function triggerCsvDownload(ownerWindow: Window, fileName: string, csvText: string): boolean {
  try {
    const blob = new Blob([csvText], { type: "text/csv;charset=utf-8;" });
    const url = globalThis.URL.createObjectURL(blob);
    const link = ownerWindow.document.createElement("a");
    link.href = url;
    link.download = fileName;
    ownerWindow.document.body.appendChild(link);
    link.click();
    link.remove();
    globalThis.URL.revokeObjectURL(url);
    return true;
  } catch {
    return false;
  }
}

function readWindowStorage(ownerWindow: Window): Storage | null {
  try {
    return ownerWindow.localStorage;
  } catch {
    return null;
  }
}

const DEFAULT_LOAD_ROWS = 500;
const DEFAULT_LOAD_COLS = 50;
const MAX_CONTRACT_ROWS = 2_000;
const MAX_CONTRACT_COLS = 200;
const PAGE_ROWS = 50;
const PAGE_COLS = 20;
const MAX_EDITS_PER_BATCH = 500;
const COL_HEADER_HEIGHT = 26;
const MIN_ROW_HEADER_WIDTH = 46;
const EXTRA_SCROLL_PADDING = 240;
const HEADER_BG = "#f8f9fa";
const HEADER_ACTIVE_BG = "#d3e3fd";
const HEADER_BORDER = "#e1e3e6";
const HEADER_TEXT = "#5f6368";
const HEADER_ACTIVE_TEXT = "#0b57d0";
const ACCENT_BLUE = "#1a73e8";
const SELECTION_TINT = "rgba(26, 115, 232, 0.1)";
const DEFAULT_GRIDLINE_RAW = "#d4d4d4";
const SOFT_GRIDLINE = "#e6e8ec";
const HEADER_FONT =
  '500 12px -apple-system, BlinkMacSystemFont, "Inter Variable", "Segoe UI", sans-serif';
const HEADER_ACTIVE_FONT =
  '600 12px -apple-system, BlinkMacSystemFont, "Inter Variable", "Segoe UI", sans-serif';

function decodeBase64ToBytes(base64: string): Uint8Array | null {
  try {
    const binary = globalThis.atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

async function openStyledWorkbookHandle(bytes: Uint8Array): Promise<WorkbookHandle | null> {
  if (!isWasmAvailable()) return null;
  try {
    await initWasm();
    return openWorkbook(bytes);
  } catch {
    return null;
  }
}

function renderWorkbookFrameSafe(
  handle: WorkbookHandle,
  sheetIndex: number,
  viewport: {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  },
): { readonly sheetInfo: SheetInfo; readonly displayList: DisplayList } | null {
  try {
    handle.setActiveSheet(sheetIndex);
    const sheetInfo = handle.sheetInfo();
    const displayList = handle.displayList(viewport);
    return { sheetInfo, displayList };
  } catch {
    return null;
  }
}

function readWorkbookMediaSafe(handle: WorkbookHandle, assetId: string): Uint8Array | null {
  try {
    return handle.mediaBytes(assetId);
  } catch {
    return null;
  }
}

function disposeWorkbookHandleSafe(handle: WorkbookHandle | null): void {
  if (!handle) return;
  try {
    const disposable = handle as WorkbookHandle & { free?: () => void; dispose?: () => void };
    if (typeof disposable.dispose === "function") disposable.dispose();
    else if (typeof disposable.free === "function") disposable.free();
  } catch {
    // Ignore disposal errors on already-freed WASM handles.
  }
}

function softenGridlines(frame: DisplayList): DisplayList {
  let changed = false;
  const commands = frame.commands.map((command) => {
    if (
      command.op === "line" &&
      command.width === 1 &&
      command.color.toLowerCase() === DEFAULT_GRIDLINE_RAW
    ) {
      changed = true;
      return { ...command, color: SOFT_GRIDLINE };
    }
    return command;
  });
  return changed ? { ...frame, commands } : frame;
}

function rowHeaderWidthFor(grid: GridMeta | undefined): number {
  if (!grid || grid.rowOffsets.length <= 1) return MIN_ROW_HEADER_WIDTH;
  const count = grid.rowOffsets.length - 1;
  const maxRow = (grid.rowIndices ? grid.rowIndices[count - 1] : grid.startRow + count - 1) ?? 0;
  const digits = String(maxRow + 1).length;
  return Math.max(MIN_ROW_HEADER_WIDTH, digits * 8 + 18);
}

function cellTextFromDisplayList(
  displayList: DisplayList | null,
  row: number,
  col: number,
): string {
  const grid = displayList?.grid;
  if (!displayList || !grid) return "";
  const rect = cellRect(grid, row, col);
  if (!rect) return "";
  const parts: string[] = [];
  for (const command of displayList.commands) {
    if (command.op !== "text" || command.ghost || command.chart) continue;
    const clip = command.clip;
    if (clip) {
      if (Math.abs(clip.x - rect.x) <= 2 && Math.abs(clip.y - rect.y) <= 2) {
        parts.push(command.text);
      }
    } else if (
      command.x >= rect.x - 1 &&
      command.x <= rect.x + rect.w + 1 &&
      command.y >= rect.y - 1 &&
      command.y <= rect.y + rect.h + 1
    ) {
      parts.push(command.text);
    }
  }
  return parts.join("");
}

function selectionTsvFromDisplayList(displayList: DisplayList | null, range: CellRange): string {
  if (!displayList) return "";
  const rows: string[] = [];
  const maxRows = Math.min(range.bottom, range.top + 200);
  const maxCols = Math.min(range.right, range.left + 100);
  for (let row = range.top; row <= maxRows; row += 1) {
    const cells: string[] = [];
    for (let col = range.left; col <= maxCols; col += 1) {
      cells.push(cellTextFromDisplayList(displayList, row, col));
    }
    rows.push(cells.join("\t"));
  }
  return rows.join("\n");
}

function paintCanvasHeadersAndSelection(
  ctx: CanvasRenderingContext2D,
  displayList: DisplayList,
  selection: CanvasSelection,
  headerW: number,
  headerH: number,
  stageW: number,
  stageH: number,
  dpr: number,
): void {
  const grid = displayList.grid;
  const range = normalizeRange(selection);
  const cellW = Math.max(0, stageW - headerW);
  const cellH = Math.max(0, stageH - headerH);

  ctx.save();
  ctx.scale(dpr, dpr);

  if (grid && cellW > 0 && cellH > 0) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(headerW, headerH, cellW, cellH);
    ctx.clip();

    const multi = range.top !== range.bottom || range.left !== range.right;
    const selectedRect = rangeRect(grid, range);
    if (selectedRect) {
      if (multi) {
        ctx.fillStyle = SELECTION_TINT;
        ctx.fillRect(
          headerW + selectedRect.x,
          headerH + selectedRect.y,
          selectedRect.w,
          selectedRect.h,
        );
      }
      ctx.strokeStyle = ACCENT_BLUE;
      ctx.lineWidth = multi ? 1.5 : 2;
      const inset = multi ? 0.75 : 1;
      ctx.strokeRect(
        headerW + selectedRect.x + inset,
        headerH + selectedRect.y + inset,
        Math.max(1, selectedRect.w - inset * 2),
        Math.max(1, selectedRect.h - inset * 2),
      );
    }
    if (multi) {
      const focusRect = cellRect(grid, selection.focus.row, selection.focus.col);
      if (focusRect) {
        ctx.strokeStyle = ACCENT_BLUE;
        ctx.lineWidth = 2;
        ctx.strokeRect(
          headerW + focusRect.x + 1,
          headerH + focusRect.y + 1,
          Math.max(1, focusRect.w - 2),
          Math.max(1, focusRect.h - 2),
        );
      }
    }
    ctx.restore();
  }

  ctx.fillStyle = HEADER_BG;
  ctx.fillRect(headerW, 0, cellW, headerH);
  ctx.fillRect(0, headerH, headerW, cellH);

  if (grid) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(headerW, 0, cellW, headerH);
    ctx.clip();
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const colCount = grid.colOffsets.length - 1;
    for (let index = 0; index < colCount; index += 1) {
      const left = headerW + (grid.colOffsets[index] ?? 0);
      const right = headerW + (grid.colOffsets[index + 1] ?? 0);
      const width = right - left;
      if (width <= 0) continue;
      const col = grid.colIndices?.[index] ?? grid.startCol + index;
      const active = col >= range.left && col <= range.right;
      if (active) {
        ctx.fillStyle = HEADER_ACTIVE_BG;
        ctx.fillRect(left, 0, width, headerH);
      }
      ctx.strokeStyle = HEADER_BORDER;
      ctx.lineWidth = 1;
      const lineX = Math.floor(right) + 0.5;
      ctx.beginPath();
      ctx.moveTo(lineX, 0);
      ctx.lineTo(lineX, headerH);
      ctx.stroke();
      if (width >= 14) {
        ctx.fillStyle = active ? HEADER_ACTIVE_TEXT : HEADER_TEXT;
        ctx.font = active ? HEADER_ACTIVE_FONT : HEADER_FONT;
        ctx.fillText(
          columnLetters(col),
          left + width / 2,
          headerH / 2 + 0.5,
          Math.max(4, width - 4),
        );
      }
    }
    ctx.restore();

    ctx.save();
    ctx.beginPath();
    ctx.rect(0, headerH, headerW, cellH);
    ctx.clip();
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const rowCount = grid.rowOffsets.length - 1;
    for (let index = 0; index < rowCount; index += 1) {
      const top = headerH + (grid.rowOffsets[index] ?? 0);
      const bottom = headerH + (grid.rowOffsets[index + 1] ?? 0);
      const height = bottom - top;
      if (height <= 0) continue;
      const row = grid.rowIndices?.[index] ?? grid.startRow + index;
      const active = row >= range.top && row <= range.bottom;
      if (active) {
        ctx.fillStyle = HEADER_ACTIVE_BG;
        ctx.fillRect(0, top, headerW, height);
      }
      ctx.strokeStyle = HEADER_BORDER;
      ctx.lineWidth = 1;
      const lineY = Math.floor(bottom) + 0.5;
      ctx.beginPath();
      ctx.moveTo(0, lineY);
      ctx.lineTo(headerW, lineY);
      ctx.stroke();
      if (height >= 12) {
        ctx.fillStyle = active ? HEADER_ACTIVE_TEXT : HEADER_TEXT;
        ctx.font = active ? HEADER_ACTIVE_FONT : HEADER_FONT;
        ctx.fillText(
          String(row + 1),
          headerW / 2,
          top + height / 2 + 0.5,
          Math.max(4, headerW - 6),
        );
      }
    }
    ctx.restore();
  }

  ctx.strokeStyle = HEADER_BORDER;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(headerW, headerH - 0.5);
  ctx.lineTo(stageW, headerH - 0.5);
  ctx.moveTo(headerW - 0.5, headerH);
  ctx.lineTo(headerW - 0.5, stageH);
  ctx.stroke();

  ctx.fillStyle = HEADER_BG;
  ctx.fillRect(0, 0, headerW, headerH);
  ctx.strokeStyle = HEADER_BORDER;
  ctx.beginPath();
  ctx.moveTo(0, headerH - 0.5);
  ctx.lineTo(headerW, headerH - 0.5);
  ctx.moveTo(headerW - 0.5, 0);
  ctx.lineTo(headerW - 0.5, headerH);
  ctx.stroke();

  ctx.restore();
}

type CellAddr = CellCoord;

interface CellSelection {
  readonly anchor: CellAddr;
  readonly focus: CellAddr;
}

interface NormalizedRange {
  readonly top: number;
  readonly bottom: number;
  readonly left: number;
  readonly right: number;
}

interface ParsedHyperlink {
  readonly url: string;
  readonly label: string;
}

function normalizeSelection(selection: CellSelection): NormalizedRange {
  return {
    top: Math.min(selection.anchor.row, selection.focus.row),
    bottom: Math.max(selection.anchor.row, selection.focus.row),
    left: Math.min(selection.anchor.col, selection.focus.col),
    right: Math.max(selection.anchor.col, selection.focus.col),
  };
}

function selectionAddressLabel(selection: CellSelection): string {
  const range = normalizeSelection(selection);
  const start = cellAddressKey(range.top, range.left);
  if (range.top === range.bottom && range.left === range.right) return start;
  return `${start}:${cellAddressKey(range.bottom, range.right)}`;
}

function sanitizeSafeUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (
      parsed.protocol === "http:" ||
      parsed.protocol === "https:" ||
      parsed.protocol === "mailto:"
    ) {
      return parsed.href;
    }
    return null;
  } catch {
    return null;
  }
}

const HYPERLINK_FORMULA_PATTERN = /^=\s*HYPERLINK\(\s*"([^"]+)"\s*(?:,\s*"([^"]*)"\s*)?\)$/iu;

function parseCellHyperlink(displayValue: string, rawInput: string): ParsedHyperlink | null {
  const formulaMatch = HYPERLINK_FORMULA_PATTERN.exec(rawInput.trim());
  if (formulaMatch?.[1]) {
    const safe = sanitizeSafeUrl(formulaMatch[1]);
    if (safe) {
      const label = formulaMatch[2]?.trim() || displayValue.trim() || safe;
      return { url: safe, label };
    }
  }
  const direct = sanitizeSafeUrl(displayValue);
  if (direct) {
    return { url: direct, label: displayValue.trim() };
  }
  return null;
}

async function copyRangeToClipboard(text: string): Promise<boolean> {
  if (!navigator.clipboard?.writeText) return false;
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

function BetterOfficeStyledCanvas({
  bytes,
  activeSheetName,
  selection,
  onSelect,
  onSwitchSheet,
  onEditCell,
  onCopyRange,
  onFallback,
  canEdit,
}: {
  readonly bytes: Uint8Array;
  readonly activeSheetName: string;
  readonly selection: CellSelection | null;
  readonly onSelect: (next: CellSelection) => void;
  readonly onSwitchSheet: (sheetName: string) => void;
  readonly onEditCell: (addr: CellAddr) => void;
  readonly onCopyRange: (tsv: string, rangeLabel: string) => void;
  readonly onFallback: () => void;
  readonly canEdit: boolean;
}) {
  const ownerWindow = useOwnerWindow();
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const handleRef = useRef<WorkbookHandle | null>(null);
  const imageCacheRef = useRef(new Map<string, ImageBitmap | "loading" | null>());
  const draggingRef = useRef(false);
  const [sheetInfo, setSheetInfo] = useState<SheetInfo | null>(null);
  const [frame, setFrame] = useState<DisplayList | null>(null);
  const [stageSize, setStageSize] = useState({ width: 720, height: 384 });
  const [scrollPos, setScrollPos] = useState({ x: 0, y: 0 });
  const [hoverLink, setHoverLink] = useState(false);
  const [loadedImageCount, setLoadedImageCount] = useState(0);
  const rowHeaderWidthRef = useRef(MIN_ROW_HEADER_WIDTH);

  const canvasSelection: CanvasSelection = selection
    ? {
        anchor: { row: selection.anchor.row, col: selection.anchor.col },
        focus: { row: selection.focus.row, col: selection.focus.col },
      }
    : selectionAt({ row: 0, col: 0 });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Open the raw XLSX workbook in the @betteroffice/xlsx WASM engine and dispose the handle on change or unmount.
  useEffect(() => {
    let cancelled = false;
    void openStyledWorkbookHandle(bytes).then((opened) => {
      if (cancelled) {
        disposeWorkbookHandleSafe(opened);
        return;
      }
      if (!opened) {
        onFallback();
        return;
      }
      disposeWorkbookHandleSafe(handleRef.current);
      for (const entry of imageCacheRef.current.values()) {
        if (entry && entry !== "loading") entry.close();
      }
      imageCacheRef.current.clear();
      handleRef.current = opened;
      const info = opened.sheetInfo();
      setSheetInfo(info);
      setScrollPos({ x: info.initialScrollX, y: info.initialScrollY });
      if (scrollerRef.current) {
        scrollerRef.current.scrollLeft = info.initialScrollX;
        scrollerRef.current.scrollTop = info.initialScrollY;
      }
    });
    return () => {
      cancelled = true;
      for (const entry of imageCacheRef.current.values()) {
        if (entry && entry !== "loading") entry.close();
      }
      imageCacheRef.current.clear();
      disposeWorkbookHandleSafe(handleRef.current);
      handleRef.current = null;
    };
  }, [bytes, onFallback]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Observe viewport container dimensions for HiDPI Canvas2D sizing.
  useEffect(() => {
    const element = scrollerRef.current;
    if (!element) return;
    const measure = () => {
      const rect = element.getBoundingClientRect();
      const width = Math.max(240, Math.floor(element.clientWidth || rect.width));
      const height = Math.max(240, Math.floor(element.clientHeight || rect.height));
      setStageSize((prev) =>
        prev.width === width && prev.height === height ? prev : { width, height },
      );
    };
    measure();
    return observeResize(element, measure);
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Render the visible viewport DisplayList from the @betteroffice/xlsx engine whenever sheet, size, or scroll changes.
  useEffect(() => {
    const handle = handleRef.current;
    if (!handle || !sheetInfo) return;
    const sheetIndex = Math.max(0, sheetInfo.sheetNames.indexOf(activeSheetName));
    const headerW = rowHeaderWidthRef.current;
    const cellW = Math.max(1, Math.ceil(stageSize.width - headerW));
    const cellH = Math.max(1, Math.ceil(stageSize.height - COL_HEADER_HEIGHT));
    const rendered = renderWorkbookFrameSafe(handle, sheetIndex, {
      x: Math.max(0, Math.round(scrollPos.x)),
      y: Math.max(0, Math.round(scrollPos.y)),
      width: cellW,
      height: cellH,
    });
    if (!rendered) {
      onFallback();
      return;
    }
    rowHeaderWidthRef.current = rowHeaderWidthFor(rendered.displayList.grid);
    setFrame(rendered.displayList);
  }, [
    activeSheetName,
    sheetInfo,
    stageSize.width,
    stageSize.height,
    scrollPos.x,
    scrollPos.y,
    onFallback,
  ]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Paint the DisplayList and styled headers/selection onto the Canvas2D backing store.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !frame || loadedImageCount < 0) return;
    const { width, height } = stageSize;
    if (width <= 0 || height <= 0) return;
    const dpr = Math.max(1, ownerWindow.devicePixelRatio || 1);
    const backingW = Math.max(1, Math.round(width * dpr));
    const backingH = Math.max(1, Math.round(height * dpr));
    if (canvas.width !== backingW || canvas.height !== backingH) {
      canvas.width = backingW;
      canvas.height = backingH;
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const headerW = rowHeaderWidthFor(frame.grid);
    const headerH = COL_HEADER_HEIGHT;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, backingW, backingH);

    ctx.save();
    ctx.beginPath();
    ctx.rect(Math.round(headerW * dpr), Math.round(headerH * dpr), backingW, backingH);
    ctx.clip();
    paintDisplayList(
      ctx,
      softenGridlines(frame),
      dpr,
      { x: Math.round(headerW * dpr), y: Math.round(headerH * dpr) },
      {
        resolveImage: (assetId) => {
          const cached = imageCacheRef.current.get(assetId);
          if (cached && cached !== "loading") return cached;
          if (cached === undefined && handleRef.current) {
            const handle = handleRef.current;
            imageCacheRef.current.set(assetId, "loading");
            const media = readWorkbookMediaSafe(handle, assetId);
            if (!media) {
              imageCacheRef.current.set(assetId, null);
              return null;
            }
            const copy = new Uint8Array(media.byteLength);
            copy.set(media);
            void createImageBitmap(new Blob([copy])).then(
              (bitmap) => {
                if (handleRef.current !== handle) {
                  bitmap.close();
                  return;
                }
                imageCacheRef.current.set(assetId, bitmap);
                setLoadedImageCount((count) => count + 1);
              },
              () => {
                if (handleRef.current === handle) {
                  imageCacheRef.current.set(assetId, null);
                }
              },
            );
          }
          return null;
        },
      },
    );
    ctx.restore();

    paintCanvasHeadersAndSelection(
      ctx,
      frame,
      canvasSelection,
      headerW,
      headerH,
      width,
      height,
      dpr,
    );
  }, [frame, canvasSelection, stageSize, ownerWindow, loadedImageCount]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Release pointer drag selection when pointer lifts anywhere in ownerWindow.
  useEffect(() => {
    const stopDrag = () => {
      draggingRef.current = false;
    };
    ownerWindow.addEventListener("pointerup", stopDrag);
    ownerWindow.addEventListener("pointercancel", stopDrag);
    return () => {
      ownerWindow.removeEventListener("pointerup", stopDrag);
      ownerWindow.removeEventListener("pointercancel", stopDrag);
    };
  }, [ownerWindow]);

  const pointerToCell = (
    event: React.PointerEvent<HTMLCanvasElement> | React.MouseEvent<HTMLCanvasElement>,
  ): CanvasCellAddr | null => {
    const canvas = canvasRef.current;
    const grid = frame?.grid;
    if (!canvas || !grid) return null;
    const rect = canvas.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    const headerW = rowHeaderWidthFor(grid);
    if (x < headerW || y < COL_HEADER_HEIGHT) return null;
    return cellAtPoint(grid, x - headerW, y - COL_HEADER_HEIGHT);
  };

  const openCanvasHyperlink = (addr: CanvasCellAddr): boolean => {
    if (!frame) return false;
    const link = hyperlinkAtCell(frame, addr.row, addr.col);
    if (!link) return false;
    const external = safeExternalHyperlink(link);
    if (external) {
      ownerWindow.open(external, "_blank", "noopener,noreferrer");
      return true;
    }
    if (link.location) {
      const target = parseHyperlinkLocation(link.location, activeSheetName);
      if (!target) return false;
      if (target.sheetName !== activeSheetName) {
        onSwitchSheet(target.sheetName);
      }
      onSelect({
        anchor: { row: target.row, col: target.col },
        focus: { row: target.row, col: target.col },
      });
      return true;
    }
    return false;
  };

  const totalWidth = Math.max(
    stageSize.width,
    (sheetInfo?.contentWidth ?? stageSize.width) +
      rowHeaderWidthFor(frame?.grid) +
      EXTRA_SCROLL_PADDING,
  );
  const totalHeight = Math.max(
    stageSize.height,
    (sheetInfo?.contentHeight ?? stageSize.height) + COL_HEADER_HEIGHT + EXTRA_SCROLL_PADDING,
  );

  return (
    <div
      ref={scrollerRef}
      tabIndex={0}
      role="grid"
      aria-label={activeSheetName}
      className="relative h-96 overflow-auto rounded-lg border bg-white outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      onScroll={(event) => {
        setScrollPos({
          x: event.currentTarget.scrollLeft,
          y: event.currentTarget.scrollTop,
        });
      }}
      onKeyDown={(event) => {
        if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "c") {
          event.preventDefault();
          const range = normalizeRange(canvasSelection);
          const tsv = selectionTsvFromDisplayList(frame, range);
          onCopyRange(tsv, selectionAddressLabel(canvasSelection));
          return;
        }
        if (event.key === "Enter" || event.key === "F2") {
          event.preventDefault();
          const focus = canvasSelection.focus;
          if (!openCanvasHyperlink(focus) && canEdit) {
            onEditCell({ row: focus.row, col: focus.col });
          }
          return;
        }
        const rowsPerPage = Math.max(1, Math.floor((stageSize.height - COL_HEADER_HEIGHT) / 20));
        const reduced = selectionKeyReducer(
          canvasSelection,
          {
            key: event.key,
            shiftKey: event.shiftKey,
            ctrlKey: event.ctrlKey,
            metaKey: event.metaKey,
            altKey: event.altKey,
          },
          { rows: 1_048_576, cols: 16_384, rowsPerPage },
        );
        if (reduced.type === "move") {
          event.preventDefault();
          onSelect({
            anchor: { row: reduced.selection.anchor.row, col: reduced.selection.anchor.col },
            focus: { row: reduced.selection.focus.row, col: reduced.selection.focus.col },
          });
        } else if (reduced.type === "startEdit" && canEdit) {
          event.preventDefault();
          onEditCell({ row: canvasSelection.focus.row, col: canvasSelection.focus.col });
        }
      }}
    >
      <div className="relative" style={{ width: totalWidth, height: totalHeight }}>
        <canvas
          ref={canvasRef}
          className={
            hoverLink ? "sticky top-0 left-0 block cursor-pointer" : "sticky top-0 left-0 block"
          }
          style={{ width: stageSize.width, height: stageSize.height }}
          onPointerDown={(event) => {
            if (event.button !== 0) return;
            const hit = pointerToCell(event);
            if (!hit) return;
            scrollerRef.current?.focus({ preventScroll: true });
            if (event.shiftKey) {
              const extended = extendTo(canvasSelection, hit);
              onSelect({
                anchor: { row: extended.anchor.row, col: extended.anchor.col },
                focus: { row: extended.focus.row, col: extended.focus.col },
              });
            } else {
              onSelect({
                anchor: { row: hit.row, col: hit.col },
                focus: { row: hit.row, col: hit.col },
              });
              draggingRef.current = true;
            }
          }}
          onPointerMove={(event) => {
            const hit = pointerToCell(event);
            if (draggingRef.current && hit) {
              const extended = extendTo(canvasSelection, hit);
              onSelect({
                anchor: { row: extended.anchor.row, col: extended.anchor.col },
                focus: { row: extended.focus.row, col: extended.focus.col },
              });
              return;
            }
            const hasLink =
              hit && frame ? hyperlinkAtCell(frame, hit.row, hit.col) !== null : false;
            if (hasLink !== hoverLink) setHoverLink(hasLink);
          }}
          onClick={(event) => {
            const hit = pointerToCell(event);
            if (hit && (event.metaKey || event.ctrlKey)) {
              openCanvasHyperlink(hit);
            }
          }}
          onDoubleClick={(event) => {
            const hit = pointerToCell(event);
            if (!hit) return;
            if (!openCanvasHyperlink(hit) && canEdit) {
              onEditCell({ row: hit.row, col: hit.col });
            }
          }}
        />
      </div>
    </div>
  );
}

export function BotSpreadsheetEditorPanel({
  environmentId,
  initialFile = null,
  label = null,
  onDirtyCountChange,
}: {
  readonly environmentId: EnvironmentId;
  readonly initialFile?: OpenBotSpreadsheetFile | null;
  readonly label?: string | null;
  readonly onDirtyCountChange?: (count: number) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const botsResult = useAtomValue(serverEnvironment.openbotBotsLive({ environmentId, input: {} }));
  const libraryResult = useAtomValue(
    serverEnvironment.openbotLibrary({ environmentId, input: {} }),
  );
  const canManage = useAtomValue(
    serverEnvironment.openbotSpreadsheetAction.permissionAtom(environmentId),
  );
  const runAction = useAtomCommand(serverEnvironment.openbotSpreadsheetAction, {
    reportFailure: false,
  });
  const runLibraryAction = useAtomCommand(serverEnvironment.openbotLibraryAction, {
    reportFailure: false,
  });

  const bots = AsyncResult.getOrElse(botsResult, () => null)?.bots ?? [];
  const libraryEntries = AsyncResult.getOrElse(libraryResult, () => null)?.entries ?? [];

  const [sourceKind, setSourceKind] = useState<"shared" | "workspace">(
    initialFile?.kind ?? "shared",
  );
  const [selectedAgentId, setSelectedAgentId] = useState<string>(
    initialFile?.kind === "workspace" ? initialFile.agentId : "",
  );
  const [filePath, setFilePath] = useState<string>(initialFile?.path ?? "");
  const [session, setSession] = useState<SpreadsheetSession | null>(null);
  const [history, setHistory] = useState<UndoHistory<WorkbookModel> | null>(null);
  const [metaDirty, setMetaDirty] = useState(false);
  const [styledBytes, setStyledBytes] = useState<Uint8Array | null>(null);
  const [viewMode, setViewMode] = useState<"styled" | "grid">("styled");
  const [styledFailed, setStyledFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [selection, setSelection] = useState<CellSelection | null>(null);
  const [editingCell, setEditingCell] = useState<CellAddr | null>(null);
  const [inlineDraft, setInlineDraft] = useState<string>("");
  const [filterRowOpen, setFilterRowOpen] = useState(false);
  const [rowPage, setRowPage] = useState(0);
  const [colPage, setColPage] = useState(0);
  const gridContainerRef = useRef<HTMLDivElement>(null);
  const csvFileInputRef = useRef<HTMLInputElement>(null);
  const draggingSelectionRef = useRef(false);
  const ownerWindow = useOwnerWindow();

  const workbook = history?.present ?? null;
  const activeSheet = workbook ? getActiveSheet(workbook) : null;
  const effectiveAgentId = selectedAgentId || bots[0]?.id || "";
  const isServerBacked = session?.kind === "server";
  const dirtyCellCount = workbook ? countWorkbookPendingEdits(workbook) : 0;
  const hasUnsavedChanges = dirtyCellCount > 0 || (isServerBacked && metaDirty);
  const dirtyReportCount =
    dirtyCellCount + (isServerBacked && metaDirty && dirtyCellCount === 0 ? 1 : 0);
  const selectedCell = selection?.focus ?? null;
  const selectedRange = selection ? normalizeSelection(selection) : null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Notify parent modal of unsaved edit count so closing the dialog prompts before discarding.
  useEffect(() => {
    onDirtyCountChange?.(dirtyReportCount);
  }, [dirtyReportCount, onDirtyCountChange]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Release pointer drag range selection when the mouse button is released anywhere in the window.
  useEffect(() => {
    const onPointerUp = () => {
      draggingSelectionRef.current = false;
    };
    ownerWindow.addEventListener("pointerup", onPointerUp);
    ownerWindow.addEventListener("pointercancel", onPointerUp);
    return () => {
      ownerWindow.removeEventListener("pointerup", onPointerUp);
      ownerWindow.removeEventListener("pointercancel", onPointerUp);
    };
  }, [ownerWindow]);

  const confirmDiscardDirty = async (): Promise<boolean> => {
    if (!hasUnsavedChanges) return true;
    return Boolean(
      await requestConfirmDialog(
        gt`You have unsaved spreadsheet changes. Discard unsaved changes?`,
        { variant: "destructive" },
      ),
    );
  };

  const loadStyledWorkbookBytes = async (file: OpenBotSpreadsheetFile) => {
    const targetOwner = file.kind === "workspace" ? file.agentId : "shared";
    const normalizedPath = file.path.replaceAll("\\", "/").replace(/^\/+/u, "");
    const matched = libraryEntries.find(
      (entry) =>
        entry.ownerId === targetOwner &&
        entry.relativePath.replaceAll("\\", "/").replace(/^\/+/u, "") === normalizedPath,
    );
    if (!matched) {
      setStyledBytes(null);
      return;
    }
    const previewRes = await runLibraryAction({
      environmentId,
      input: {
        _tag: "preview",
        fileId: matched.id,
        maxBytes: OPENBOT_LIBRARY_LIMITS.maxPreviewBytes,
      },
    });
    if (
      previewRes._tag === "Success" &&
      previewRes.value._tag === "preview" &&
      previewRes.value.preview.encoding === "base64" &&
      !previewRes.value.preview.truncated
    ) {
      const bytes = decodeBase64ToBytes(previewRes.value.preview.content);
      setStyledBytes(bytes);
      setStyledFailed(bytes === null);
      return;
    }
    setStyledBytes(null);
  };

  const loadServerWorkbook = async (
    file: OpenBotSpreadsheetFile,
    sheet?: string,
    limits?: { readonly maxRows: number; readonly maxColumns: number },
  ) => {
    const prevMaxRows = session?.kind === "server" ? session.loadedMaxRows : DEFAULT_LOAD_ROWS;
    const prevMaxCols = session?.kind === "server" ? session.loadedMaxColumns : DEFAULT_LOAD_COLS;
    const maxRows = Math.min(
      MAX_CONTRACT_ROWS,
      Math.max(DEFAULT_LOAD_ROWS, limits?.maxRows ?? prevMaxRows),
    );
    const maxColumns = Math.min(
      MAX_CONTRACT_COLS,
      Math.max(DEFAULT_LOAD_COLS, limits?.maxColumns ?? prevMaxCols),
    );
    setBusy(true);
    setErrorMessage(null);
    const result = await runAction({
      environmentId,
      input: {
        _tag: "readSheet",
        file,
        ...(sheet ? { sheet } : {}),
        maxRows,
        maxColumns,
      },
    });
    setBusy(false);
    if (result._tag === "Success" && result.value._tag === "sheet") {
      const metaKey = spreadsheetMetaStorageKey(environmentId, spreadsheetFileKey(file));
      const metadata = readPersistedWorkbookMetadata(readWindowStorage(ownerWindow), metaKey);
      const nextWorkbook = createWorkbookFromServerSheet({
        sheetNames: result.value.sheetNames,
        activeSheetName: result.value.sheet,
        rowCount: result.value.rowCount,
        columnCount: result.value.columnCount,
        rows: result.value.rows,
        formulas: result.value.formulas,
        metadata,
      });
      setSession({
        kind: "server",
        file,
        originalServerSheetNames: result.value.sheetNames,
        loadedMaxRows: maxRows,
        loadedMaxColumns: maxColumns,
      });
      setHistory(createUndoHistory(nextWorkbook));
      setMetaDirty(false);
      setEditingCell(null);
      setInlineDraft("");
      setRowPage(0);
      setColPage(0);
      setSelection({ anchor: { row: 0, col: 0 }, focus: { row: 0, col: 0 } });
      void loadStyledWorkbookBytes(file);
      return;
    }
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      setErrorMessage(
        error instanceof Error
          ? (thrownErrorMessage(error, messages) ?? error.message)
          : gt`Could not open spreadsheet.`,
      );
    }
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Automatically load the initial .xlsx file from the server when launched from the File Library or workspace link.
  useEffect(() => {
    if (!initialFile) return;
    let cancelled = false;
    void runAction({
      environmentId,
      input: {
        _tag: "readSheet",
        file: initialFile,
        maxRows: DEFAULT_LOAD_ROWS,
        maxColumns: DEFAULT_LOAD_COLS,
      },
    }).then((result) => {
      if (cancelled) return;
      if (result._tag === "Success" && result.value._tag === "sheet") {
        const metaKey = spreadsheetMetaStorageKey(environmentId, spreadsheetFileKey(initialFile));
        const metadata = readPersistedWorkbookMetadata(readWindowStorage(ownerWindow), metaKey);
        const nextWorkbook = createWorkbookFromServerSheet({
          sheetNames: result.value.sheetNames,
          activeSheetName: result.value.sheet,
          rowCount: result.value.rowCount,
          columnCount: result.value.columnCount,
          rows: result.value.rows,
          formulas: result.value.formulas,
          metadata,
        });
        setSession({
          kind: "server",
          file: initialFile,
          originalServerSheetNames: result.value.sheetNames,
          loadedMaxRows: DEFAULT_LOAD_ROWS,
          loadedMaxColumns: DEFAULT_LOAD_COLS,
        });
        setHistory(createUndoHistory(nextWorkbook));
        setMetaDirty(false);
        setEditingCell(null);
        setInlineDraft("");
        setRowPage(0);
        setColPage(0);
        setSelection({ anchor: { row: 0, col: 0 }, focus: { row: 0, col: 0 } });
        setErrorMessage(null);
      } else if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        setErrorMessage(
          error instanceof Error
            ? (thrownErrorMessage(error, messages) ?? error.message)
            : gt`Could not open spreadsheet.`,
        );
      }
    });
    return () => {
      cancelled = true;
    };
  }, [environmentId, gt, initialFile, messages, ownerWindow, runAction]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Fetch raw XLSX bytes for @betteroffice/xlsx styled canvas rendering when a workbook is open and indexed in the File Library.
  useEffect(() => {
    if (session?.kind !== "server" || styledBytes !== null) return;
    const targetOwner = session.file.kind === "workspace" ? session.file.agentId : "shared";
    const normalizedPath = session.file.path.replaceAll("\\", "/").replace(/^\/+/u, "");
    const matched = libraryEntries.find(
      (entry) =>
        entry.ownerId === targetOwner &&
        entry.relativePath.replaceAll("\\", "/").replace(/^\/+/u, "") === normalizedPath,
    );
    if (!matched) return;
    let cancelled = false;
    void runLibraryAction({
      environmentId,
      input: {
        _tag: "preview",
        fileId: matched.id,
        maxBytes: OPENBOT_LIBRARY_LIMITS.maxPreviewBytes,
      },
    }).then((previewRes) => {
      if (cancelled) return;
      if (
        previewRes._tag === "Success" &&
        previewRes.value._tag === "preview" &&
        previewRes.value.preview.encoding === "base64" &&
        !previewRes.value.preview.truncated
      ) {
        const bytes = decodeBase64ToBytes(previewRes.value.preview.content);
        if (bytes) {
          setStyledBytes(bytes);
          setStyledFailed(false);
        }
      }
    });
    return () => {
      cancelled = true;
    };
  }, [environmentId, libraryEntries, runLibraryAction, session, styledBytes]);

  const hasLocalSheetCustomizations =
    activeSheet !== null &&
    (Object.keys(activeSheet.styles).length > 0 ||
      activeSheet.merges.length > 0 ||
      activeSheet.freeze.rows > 0 ||
      activeSheet.freeze.cols > 0 ||
      hasActiveColumnFilters(activeSheet) ||
      activeSheet.serverSheetName === null);

  const canRenderStyledCanvas =
    isServerBacked &&
    styledBytes !== null &&
    !styledFailed &&
    activeSheet?.serverSheetName !== null;
  const showingStyledCanvas =
    canRenderStyledCanvas &&
    viewMode === "styled" &&
    !hasUnsavedChanges &&
    !hasLocalSheetCustomizations &&
    !filterRowOpen;

  const commitWorkbookMutation = (
    updater: (wb: WorkbookModel) => WorkbookModel,
    mutationLabel: string,
    options?: {
      readonly groupKey?: string;
      readonly marksMeta?: boolean;
      readonly switchToGrid?: boolean;
    },
  ) => {
    setHistory((prev) => {
      if (!prev) return prev;
      const next = updater(prev.present);
      if (next === prev.present) return prev;
      return pushUndoHistory(prev, next, mutationLabel, options?.groupKey);
    });
    if (options?.marksMeta) setMetaDirty(true);
    if (options?.switchToGrid !== false && viewMode === "styled") {
      setViewMode("grid");
    }
  };

  const handleUndo = () => {
    if (!history || !canUndo(history) || busy) return;
    setEditingCell(null);
    setInlineDraft("");
    setHistory((prev) => (prev ? undoHistory(prev) : prev));
    if (viewMode === "styled") setViewMode("grid");
  };

  const handleRedo = () => {
    if (!history || !canRedo(history) || busy) return;
    setEditingCell(null);
    setInlineDraft("");
    setHistory((prev) => (prev ? redoHistory(prev) : prev));
    if (viewMode === "styled") setViewMode("grid");
  };

  const handleOpenPath = async () => {
    const trimmed = filePath.trim();
    if (!trimmed) return;
    if (sourceKind === "workspace" && !effectiveAgentId) return;
    if (!(await confirmDiscardDirty())) return;
    setStyledBytes(null);
    setStyledFailed(false);
    setFilterRowOpen(false);
    if (sourceKind === "workspace") {
      await loadServerWorkbook({ kind: "workspace", agentId: effectiveAgentId, path: trimmed });
      return;
    }
    await loadServerWorkbook({ kind: "shared", path: trimmed });
  };

  const handleSelectSheet = async (index: number) => {
    if (!workbook || index < 0 || index >= workbook.sheets.length || busy) return;
    if (index === workbook.activeSheetIndex) return;
    setEditingCell(null);
    setInlineDraft("");
    setRowPage(0);
    setColPage(0);
    setSelection({ anchor: { row: 0, col: 0 }, focus: { row: 0, col: 0 } });
    setHistory((prev) =>
      prev ? replaceUndoPresent(prev, { ...prev.present, activeSheetIndex: index }) : prev,
    );

    const target = workbook.sheets[index];
    if (target && !target.hydrated && target.serverSheetName && session?.kind === "server") {
      setBusy(true);
      const result = await runAction({
        environmentId,
        input: {
          _tag: "readSheet",
          file: session.file,
          sheet: target.serverSheetName,
          maxRows: session.loadedMaxRows,
          maxColumns: session.loadedMaxColumns,
        },
      });
      setBusy(false);
      if (result._tag === "Success" && result.value._tag === "sheet") {
        const sheetData = result.value;
        setHistory((prev) =>
          prev
            ? replaceUndoPresent(
                prev,
                hydrateServerSheetInWorkbook(prev.present, index, {
                  rowCount: sheetData.rowCount,
                  columnCount: sheetData.columnCount,
                  rows: sheetData.rows,
                  formulas: sheetData.formulas,
                }),
              )
            : prev,
        );
      } else if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add({
          type: "error",
          title: gt`Could not load worksheet`,
          description:
            error instanceof Error
              ? (thrownErrorMessage(error, messages) ?? error.message)
              : undefined,
        });
      }
    }
  };

  const handleAddSheet = () => {
    if (!canManage || !workbook || busy) return;
    setEditingCell(null);
    setInlineDraft("");
    commitWorkbookMutation((wb) => addWorksheet(wb), "Add worksheet", { marksMeta: true });
    setRowPage(0);
    setColPage(0);
    setSelection({ anchor: { row: 0, col: 0 }, focus: { row: 0, col: 0 } });
  };

  const handleRenameSheet = (index: number, nextName: string): boolean => {
    if (!canManage || !workbook || busy) return false;
    const validation = validateSheetName(workbook, nextName, index);
    if (!validation.ok) {
      const description =
        validation.reason === "empty"
          ? gt`Worksheet name cannot be empty.`
          : validation.reason === "invalid_chars"
            ? gt`Worksheet names cannot contain [ ] : * ? / or \\.`
            : validation.reason === "too_long"
              ? gt`Worksheet names must be 31 characters or fewer.`
              : gt`A worksheet with that name already exists.`;
      toastManager.add({
        type: "error",
        title: gt`Invalid worksheet name`,
        description,
      });
      return false;
    }
    commitWorkbookMutation(
      (wb) => renameWorksheet(wb, index, validation.name),
      "Rename worksheet",
      {
        marksMeta: true,
      },
    );
    return true;
  };

  const handleDeleteSheet = async (index: number) => {
    if (!canManage || !workbook || busy || workbook.sheets.length <= 1) return;
    const target = workbook.sheets[index];
    if (!target) return;
    const confirmed = await requestConfirmDialog(
      gt`Delete worksheet "${{ sheet: target.name }}"?`,
      { variant: "destructive" },
    );
    if (!confirmed) return;
    setEditingCell(null);
    setInlineDraft("");
    commitWorkbookMutation((wb) => deleteWorksheet(wb, index), "Delete worksheet", {
      marksMeta: true,
    });
    setRowPage(0);
    setColPage(0);
    setSelection({ anchor: { row: 0, col: 0 }, focus: { row: 0, col: 0 } });
  };

  const handleReloadSheet = async () => {
    if (session?.kind !== "server" || !activeSheet || busy) return;
    if (!(await confirmDiscardDirty())) return;
    await loadServerWorkbook(session.file, activeSheet.serverSheetName ?? undefined);
  };

  const handleLoadMoreSheet = async () => {
    if (session?.kind !== "server" || !activeSheet || busy) return;
    if (!(await confirmDiscardDirty())) return;
    await loadServerWorkbook(session.file, activeSheet.serverSheetName ?? undefined, {
      maxRows: Math.min(MAX_CONTRACT_ROWS, session.loadedMaxRows + 500),
      maxColumns: Math.min(MAX_CONTRACT_COLS, session.loadedMaxColumns + 50),
    });
  };

  const handleCsvFileSelected = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    const text = await readFileTextSafe(file);
    if (text === null) {
      toastManager.add({
        type: "error",
        title: gt`Could not read CSV file`,
      });
      return;
    }
    const parsedRows = parseCsv(text);
    if (!workbook || !activeSheet) {
      const csvWorkbook = createWorkbookFromCsv(fileStemName(file.name), parsedRows);
      setSession({ kind: "csv", fileName: file.name });
      setHistory(createUndoHistory(csvWorkbook));
      setMetaDirty(false);
      setStyledBytes(null);
      setStyledFailed(false);
      setViewMode("grid");
      setErrorMessage(null);
      setRowPage(0);
      setColPage(0);
      setSelection({ anchor: { row: 0, col: 0 }, focus: { row: 0, col: 0 } });
      toastManager.add({
        type: "success",
        title: gt`Opened CSV "${{ name: file.name }}" (${{ rows: parsedRows.length }} rows)`,
      });
      return;
    }
    if (!canManage) return;
    setEditingCell(null);
    setInlineDraft("");
    commitWorkbookMutation(
      (wb) => updateActiveSheet(wb, (sheet) => applyCsvImportToSheet(sheet, parsedRows)),
      "Import CSV",
      { marksMeta: true },
    );
    setRowPage(0);
    setColPage(0);
    setSelection({ anchor: { row: 0, col: 0 }, focus: { row: 0, col: 0 } });
    toastManager.add({
      type: "success",
      title: gt`Imported ${{ rows: parsedRows.length }} rows from "${{ name: file.name }}"`,
    });
  };

  const handleExportCsv = () => {
    if (!activeSheet) return;
    const visible = computeVisibleRowIndices(activeSheet);
    const rowsToExport = hasActiveColumnFilters(activeSheet)
      ? visible.map((r) => activeSheet.rows[r] ?? [])
      : activeSheet.rows;
    const csv = serializeCsv(rowsToExport);
    const baseName =
      session?.kind === "server"
        ? fileStemName(session.file.path)
        : session?.kind === "csv"
          ? fileStemName(session.fileName)
          : "spreadsheet";
    const downloadName = `${baseName}-${activeSheet.name}.csv`;
    const ok = triggerCsvDownload(ownerWindow, downloadName, csv);
    if (ok) {
      toastManager.add({
        type: "info",
        title: gt`Exported "${{ name: downloadName }}"`,
      });
    } else {
      toastManager.add({
        type: "error",
        title: gt`Could not export CSV`,
      });
    }
  };

  const commitBatchedEdits = async (
    file: OpenBotSpreadsheetFile,
    sheet: string,
    edits: readonly OpenBotSpreadsheetCellEdit[],
  ): Promise<boolean> => {
    for (let offset = 0; offset < edits.length; offset += MAX_EDITS_PER_BATCH) {
      const batch = edits.slice(offset, offset + MAX_EDITS_PER_BATCH);
      const result = await runAction({
        environmentId,
        input: {
          _tag: "updateCells",
          file,
          sheet,
          edits: batch,
        },
      });
      if (result._tag === "Failure") {
        if (!isAtomCommandInterrupted(result)) {
          const error = squashAtomCommandFailure(result);
          toastManager.add({
            type: "error",
            title: gt`Could not save spreadsheet edits`,
            description:
              error instanceof Error
                ? (thrownErrorMessage(error, messages) ?? error.message)
                : undefined,
          });
        }
        return false;
      }
    }
    return true;
  };

  const handleSaveWorkbook = async () => {
    if (!workbook || session?.kind !== "server" || !hasUnsavedChanges || busy) return;
    setBusy(true);
    let totalSavedCells = 0;
    const savedSheetIds = new Set<string>();
    for (const sheet of workbook.sheets) {
      if (!sheet.hydrated || sheet.serverSheetName === null) continue;
      const edits = computeSheetPendingEdits(sheet);
      if (edits.length === 0) continue;
      const ok = await commitBatchedEdits(session.file, sheet.serverSheetName, edits);
      if (!ok) {
        setBusy(false);
        return;
      }
      totalSavedCells += edits.length;
      savedSheetIds.add(sheet.id);
    }

    const metaKey = spreadsheetMetaStorageKey(environmentId, spreadsheetFileKey(session.file));
    writePersistedWorkbookMetadata(
      readWindowStorage(ownerWindow),
      metaKey,
      buildPersistedWorkbookMetadata(workbook, session.originalServerSheetNames),
    );
    setBusy(false);

    if (savedSheetIds.size > 0) {
      setHistory((prev) =>
        prev
          ? replaceUndoPresent(prev, markWorkbookBaselineSaved(prev.present, savedSheetIds))
          : prev,
      );
      void loadStyledWorkbookBytes(session.file);
    }
    setMetaDirty(false);
    toastManager.add({
      type: "success",
      title:
        totalSavedCells > 0
          ? gt`Saved ${{ count: totalSavedCells }} cells`
          : gt`Saved spreadsheet layout and worksheets`,
    });
  };

  const handleDiscardChanges = async () => {
    if (session?.kind !== "server" || !activeSheet || busy) return;
    await loadServerWorkbook(session.file, activeSheet.serverSheetName ?? undefined);
  };

  const handleAddRow = (atRow?: number) => {
    if (!canManage || !activeSheet || busy) return;
    commitWorkbookMutation(
      (wb) => updateActiveSheet(wb, (sheet) => insertRowInSheet(sheet, atRow)),
      "Insert row",
    );
  };

  const handleDeleteRow = (rowIndex: number) => {
    if (!canManage || !activeSheet || busy) return;
    commitWorkbookMutation(
      (wb) => updateActiveSheet(wb, (sheet) => deleteRowInSheet(sheet, rowIndex)),
      "Delete row",
    );
  };

  const handleInsertColumn = (atCol: number) => {
    if (!canManage || !activeSheet || busy) return;
    commitWorkbookMutation(
      (wb) => updateActiveSheet(wb, (sheet) => insertColumnInSheet(sheet, atCol)),
      "Insert column",
    );
  };

  const handleDeleteColumn = (colIndex: number) => {
    if (!canManage || !activeSheet || busy || activeSheet.columnCount <= 1) return;
    commitWorkbookMutation(
      (wb) => updateActiveSheet(wb, (sheet) => deleteColumnInSheet(sheet, colIndex)),
      "Delete column",
    );
  };

  const handleStylePatch = (patch: Partial<CellStyle>) => {
    if (!canManage || !selectedRange || busy) return;
    commitWorkbookMutation(
      (wb) => updateActiveSheet(wb, (sheet) => applyStyleToRange(sheet, selectedRange, patch)),
      "Style cells",
      { marksMeta: true },
    );
  };

  const handleMergeToggle = () => {
    if (!canManage || !activeSheet || !selectedRange || busy) return;
    const overlapping = hasOverlappingMerge(activeSheet.merges, selectedRange);
    commitWorkbookMutation(
      (wb) =>
        updateActiveSheet(wb, (sheet) =>
          overlapping ? unmergeCells(sheet, selectedRange) : mergeCells(sheet, selectedRange),
        ),
      overlapping ? "Unmerge cells" : "Merge cells",
      { marksMeta: true },
    );
  };

  const handleSetFreeze = (nextFreeze: FreezePanes) => {
    if (!activeSheet || busy) return;
    commitWorkbookMutation(
      (wb) => updateActiveSheet(wb, (sheet) => setFreezePanes(sheet, nextFreeze)),
      "Freeze panes",
      { marksMeta: true },
    );
  };

  const handleSortColumn = (col: number, direction: "asc" | "desc") => {
    if (!canManage || !activeSheet || busy) return;
    commitWorkbookMutation(
      (wb) =>
        updateActiveSheet(wb, (sheet) =>
          sortSheetByColumn(sheet, col, direction, sheet.freeze.rows),
        ),
      "Sort column",
    );
  };

  const handleFilterChange = (col: number, query: string) => {
    if (!activeSheet) return;
    setRowPage(0);
    setHistory((prev) =>
      prev
        ? replaceUndoPresent(
            prev,
            updateActiveSheet(prev.present, (sheet) => setColumnFilter(sheet, col, query)),
          )
        : prev,
    );
    if (viewMode === "styled") setViewMode("grid");
  };

  const handleClearFilters = () => {
    if (!activeSheet) return;
    setRowPage(0);
    setHistory((prev) =>
      prev
        ? replaceUndoPresent(
            prev,
            updateActiveSheet(prev.present, (sheet) => clearAllColumnFilters(sheet)),
          )
        : prev,
    );
  };

  const loadedRowCount = activeSheet?.rows.length ?? 0;
  const loadedColumnCount = Math.max(1, activeSheet?.columnCount ?? 0);
  const freezeRows = activeSheet?.freeze.rows ?? 0;
  const freezeCols = activeSheet?.freeze.cols ?? 0;
  const filtersActive = activeSheet ? hasActiveColumnFilters(activeSheet) : false;
  const activeFilterCount = activeSheet
    ? Object.values(activeSheet.columnFilters).filter((q) => q.trim().length > 0).length
    : 0;

  const visibleRowIndices = activeSheet ? computeVisibleRowIndices(activeSheet) : [];
  const pinnedRowIndices = visibleRowIndices.filter((r) => r < freezeRows);
  const scrollableRowIndices = visibleRowIndices.filter((r) => r >= freezeRows);

  const totalRowPages = Math.max(1, Math.ceil(scrollableRowIndices.length / PAGE_ROWS));
  const safeRowPage = Math.min(rowPage, totalRowPages - 1);
  const scrollRowStart = safeRowPage * PAGE_ROWS;
  const scrollRowEnd = Math.min(scrollableRowIndices.length, scrollRowStart + PAGE_ROWS);
  const renderedRowIndices = [
    ...pinnedRowIndices,
    ...scrollableRowIndices.slice(scrollRowStart, scrollRowEnd),
  ];

  const pinnedColIndices = Array.from(
    { length: Math.min(freezeCols, loadedColumnCount) },
    (_, i) => i,
  );
  const scrollableColCount = Math.max(0, loadedColumnCount - pinnedColIndices.length);
  const totalColPages = Math.max(1, Math.ceil(scrollableColCount / PAGE_COLS));
  const safeColPage = Math.min(colPage, totalColPages - 1);
  const scrollColStart = pinnedColIndices.length + safeColPage * PAGE_COLS;
  const scrollColEnd = Math.min(loadedColumnCount, scrollColStart + PAGE_COLS);
  const renderedColIndices = [
    ...pinnedColIndices,
    ...Array.from(
      { length: Math.max(0, scrollColEnd - scrollColStart) },
      (_, i) => scrollColStart + i,
    ),
  ];

  const columnDescriptors = renderedColIndices.map((index) => ({
    index,
    letter: columnLetters(index),
  }));
  const rowDescriptors = renderedRowIndices.map((index) => ({
    index,
    rowKey: `${activeSheet?.id ?? "sheet"}:row:${index + 1}`,
  }));

  const hasMoreRowsOnServer =
    session?.kind === "server" &&
    activeSheet !== null &&
    activeSheet.rowCount > activeSheet.rows.length &&
    session.loadedMaxRows < MAX_CONTRACT_ROWS;
  const hasMoreColsOnServer =
    session?.kind === "server" &&
    activeSheet !== null &&
    activeSheet.columnCount > session.loadedMaxColumns &&
    session.loadedMaxColumns < MAX_CONTRACT_COLS;

  const selectedAddress = selectedCell ? cellAddressKey(selectedCell.row, selectedCell.col) : null;
  const selectedRangeLabel = selection ? selectionAddressLabel(selection) : null;
  const selectedFormula =
    selectedAddress && activeSheet ? (activeSheet.formulas[selectedAddress] ?? null) : null;
  const selectedEvaluatedValue =
    selectedCell && activeSheet
      ? getSheetCellDisplayValue(activeSheet, selectedCell.row, selectedCell.col)
      : "";
  const selectedRawInput =
    selectedCell && activeSheet
      ? getSheetCellRawInput(activeSheet, selectedCell.row, selectedCell.col)
      : "";
  const selectedStyle: CellStyle =
    selectedCell && activeSheet
      ? (activeSheet.styles[editMapKey(selectedCell.row, selectedCell.col)] ?? {})
      : {};
  const selectionHasMerge =
    activeSheet !== null &&
    selectedRange !== null &&
    hasOverlappingMerge(activeSheet.merges, selectedRange);
  const activeCellMerge =
    activeSheet && selectedCell
      ? findMergeAtCell(activeSheet.merges, selectedCell.row, selectedCell.col)
      : null;
  const selectedHyperlink =
    selectedCell && activeSheet
      ? parseCellHyperlink(selectedEvaluatedValue, selectedRawInput)
      : null;

  const ensureCellOnVisiblePage = (addr: CellAddr) => {
    if (addr.row >= freezeRows) {
      const pos = scrollableRowIndices.indexOf(addr.row);
      if (pos >= 0) {
        const nextRowPage = Math.floor(pos / PAGE_ROWS);
        if (nextRowPage !== safeRowPage) setRowPage(nextRowPage);
      }
    }
    if (addr.col >= pinnedColIndices.length) {
      const nextColPage = Math.floor((addr.col - pinnedColIndices.length) / PAGE_COLS);
      if (nextColPage !== safeColPage) setColPage(nextColPage);
    }
  };

  const selectSingleCell = (addr: CellAddr) => {
    setSelection({ anchor: addr, focus: addr });
    ensureCellOnVisiblePage(addr);
  };

  const moveFocusBy = (rowDelta: number, colDelta: number, extendRange = false) => {
    if (loadedRowCount === 0 || loadedColumnCount === 0) return;
    const currentFocus = selectedCell ?? { row: renderedRowIndices[0] ?? 0, col: 0 };
    const nextFocus: CellAddr = {
      row: Math.max(0, Math.min(loadedRowCount - 1, currentFocus.row + rowDelta)),
      col: Math.max(0, Math.min(loadedColumnCount - 1, currentFocus.col + colDelta)),
    };
    setSelection((prev) =>
      extendRange && prev
        ? { anchor: prev.anchor, focus: nextFocus }
        : { anchor: nextFocus, focus: nextFocus },
    );
    ensureCellOnVisiblePage(nextFocus);
  };

  const beginInlineEdit = (addr: CellAddr, initialChar?: string) => {
    if (!canManage || busy || !activeSheet) return;
    setEditingCell(addr);
    selectSingleCell(addr);
    setInlineDraft(
      initialChar !== undefined
        ? initialChar
        : getSheetCellRawInput(activeSheet, addr.row, addr.col),
    );
  };

  const cancelInlineEdit = () => {
    setEditingCell(null);
    setInlineDraft("");
    gridContainerRef.current?.focus({ preventScroll: true });
  };

  const commitInlineEdit = (move?: { readonly rowDelta: number; readonly colDelta: number }) => {
    if (editingCell && activeSheet) {
      const target = editingCell;
      const draftValue = inlineDraft;
      commitWorkbookMutation(
        (wb) =>
          updateActiveSheet(wb, (sheet) => setCellInput(sheet, target.row, target.col, draftValue)),
        "Edit cell",
      );
    }
    setEditingCell(null);
    setInlineDraft("");
    if (move) {
      moveFocusBy(move.rowDelta, move.colDelta, false);
    }
    gridContainerRef.current?.focus({ preventScroll: true });
  };

  const copySelectedRangeTsv = async () => {
    if (!activeSheet || !selectedRange || !selectedRangeLabel) return;
    const rows: string[] = [];
    const maxRow = Math.min(selectedRange.bottom, selectedRange.top + 500, loadedRowCount - 1);
    const maxCol = Math.min(selectedRange.right, selectedRange.left + 200, loadedColumnCount - 1);
    for (let r = selectedRange.top; r <= maxRow; r += 1) {
      const values: string[] = [];
      for (let c = selectedRange.left; c <= maxCol; c += 1) {
        values.push(getSheetCellDisplayValue(activeSheet, r, c));
      }
      rows.push(values.join("\t"));
    }
    const ok = await copyRangeToClipboard(rows.join("\n"));
    if (ok) {
      toastManager.add({
        type: "info",
        title: gt`Copied ${{ range: selectedRangeLabel }}`,
      });
    }
  };

  const clearSelectedRange = () => {
    if (!canManage || busy || !selectedRange) return;
    commitWorkbookMutation(
      (wb) => updateActiveSheet(wb, (sheet) => clearCellRange(sheet, selectedRange)),
      "Clear cells",
    );
  };

  const frozenTopOffset = HEADER_ROW_HEIGHT_PX + (filterRowOpen ? FILTER_ROW_HEIGHT_PX : 0);

  return (
    <div
      className="space-y-3 text-xs"
      onKeyDown={(event) => {
        if (event.target instanceof HTMLElement && event.target.closest("input,textarea")) {
          return;
        }
        if ((event.metaKey || event.ctrlKey) && !event.altKey) {
          const lower = event.key.toLowerCase();
          if (lower === "z" && !event.shiftKey && canManage) {
            event.preventDefault();
            handleUndo();
            return;
          }
          if (((lower === "z" && event.shiftKey) || lower === "y") && canManage) {
            event.preventDefault();
            handleRedo();
            return;
          }
          if (lower === "s" && hasUnsavedChanges && isServerBacked && canManage && !busy) {
            event.preventDefault();
            void handleSaveWorkbook();
          }
        }
      }}
    >
      <input
        ref={csvFileInputRef}
        type="file"
        accept=".csv,text/csv"
        className="hidden"
        onChange={(event) => void handleCsvFileSelected(event)}
      />

      {label ? <h3 className="text-sm font-semibold">{label}</h3> : null}

      <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border/70 p-2.5">
        <div className="flex items-center gap-1">
          <Button
            size="xs"
            variant={sourceKind === "shared" ? "secondary" : "outline"}
            onClick={() => setSourceKind("shared")}
          >
            <T>Shared files</T>
          </Button>
          <Button
            size="xs"
            variant={sourceKind === "workspace" ? "secondary" : "outline"}
            disabled={bots.length === 0}
            onClick={() => setSourceKind("workspace")}
          >
            <T>Bot workspace</T>
          </Button>
        </div>

        {sourceKind === "workspace" && bots.length > 0 ? (
          <div className="w-40">
            <Select
              value={effectiveAgentId}
              onValueChange={(value) => {
                if (typeof value === "string") setSelectedAgentId(value);
              }}
            >
              <SelectTrigger size="xs" aria-label={gt`Bot workspace`}>
                <SelectValue>
                  {(value: string) => bots.find((bot) => bot.id === value)?.name ?? value}
                </SelectValue>
              </SelectTrigger>
              <SelectPopup>
                {bots.map((bot) => (
                  <SelectItem key={bot.id} value={bot.id}>
                    {bot.name}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </div>
        ) : null}

        <div className="min-w-48 flex-1">
          <Input
            size="sm"
            value={filePath}
            placeholder={gt`Relative path to .xlsx file (e.g. reports/budget.xlsx)`}
            onChange={(event) => setFilePath(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                void handleOpenPath();
              }
            }}
          />
        </div>

        <Button
          size="xs"
          disabled={busy || !filePath.trim() || (sourceKind === "workspace" && !effectiveAgentId)}
          onClick={() => void handleOpenPath()}
        >
          <FolderOpenIcon className="size-3" aria-hidden />
          <T>Open</T>
        </Button>

        {canManage ? (
          <Button
            size="xs"
            variant="outline"
            disabled={busy}
            onClick={() => csvFileInputRef.current?.click()}
          >
            <UploadIcon className="size-3" aria-hidden />
            <T>Import CSV</T>
          </Button>
        ) : null}
      </div>

      {errorMessage ? (
        <p
          role="alert"
          className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-destructive"
        >
          {errorMessage}
        </p>
      ) : null}

      {!workbook || !activeSheet ? (
        <div className="flex flex-col items-center justify-center gap-2 rounded-lg border border-dashed p-8 text-center text-muted-foreground">
          <FileSpreadsheetIcon className="size-6 opacity-60" aria-hidden />
          <p>
            <T>
              Enter the relative path to an .xlsx workbook in shared storage or a bot workspace,
              import a local .csv file, or open one directly from the File Library.
            </T>
          </p>
        </div>
      ) : (
        <div className="space-y-2.5">
          <BotSpreadsheetSheetTabs
            sheets={workbook.sheets}
            activeSheetIndex={workbook.activeSheetIndex}
            rowCount={activeSheet.rowCount}
            columnCount={activeSheet.columnCount}
            canManage={canManage}
            busy={busy}
            onSelectSheet={(idx) => void handleSelectSheet(idx)}
            onAddSheet={handleAddSheet}
            onRenameSheet={handleRenameSheet}
            onDeleteSheet={(idx) => void handleDeleteSheet(idx)}
          />

          <BotSpreadsheetToolbar
            canManage={canManage}
            busy={busy}
            isServerBacked={isServerBacked}
            canRenderStyledCanvas={canRenderStyledCanvas}
            showingStyledCanvas={showingStyledCanvas}
            canUndoAction={history !== null && canUndo(history)}
            canRedoAction={history !== null && canRedo(history)}
            dirtyCount={dirtyCellCount}
            hasUnsavedChanges={hasUnsavedChanges}
            selectedCell={selectedCell}
            selectedRange={selectedRange}
            activeStyle={selectedStyle}
            selectionHasMerge={selectionHasMerge}
            freeze={activeSheet.freeze}
            filterRowOpen={filterRowOpen}
            activeFilterCount={activeFilterCount}
            onSetViewMode={(mode) => setViewMode(mode)}
            onUndo={handleUndo}
            onRedo={handleRedo}
            onStylePatch={handleStylePatch}
            onMergeToggle={handleMergeToggle}
            onSetFreeze={handleSetFreeze}
            onSortActiveColumn={(direction) => {
              if (selectedCell) handleSortColumn(selectedCell.col, direction);
            }}
            onToggleFilterRow={() => {
              setFilterRowOpen((open) => !open);
              if (viewMode === "styled") setViewMode("grid");
            }}
            onClearFilters={handleClearFilters}
            onAddRow={() => handleAddRow()}
            onInsertRowAbove={() => {
              if (selectedCell) handleAddRow(selectedCell.row);
            }}
            onInsertColumn={() =>
              handleInsertColumn(
                selectedCell
                  ? Math.min(selectedCell.col + 1, activeSheet.columnCount)
                  : activeSheet.columnCount,
              )
            }
            onCopyRange={() => void copySelectedRangeTsv()}
            onReload={() => void handleReloadSheet()}
            onImportCsvClick={() => csvFileInputRef.current?.click()}
            onExportCsv={handleExportCsv}
            onDiscard={() => void handleDiscardChanges()}
            onSave={() => void handleSaveWorkbook()}
          />

          {selectedCell && selectedAddress ? (
            <div className="flex flex-wrap items-center gap-2 rounded-md border border-border/70 bg-muted/20 px-2.5 py-1.5">
              <span className="inline-flex min-w-14 shrink-0 items-center gap-1 font-mono font-semibold text-foreground">
                <FunctionSquareIcon className="size-3.5 text-muted-foreground" aria-hidden />
                {selectedRangeLabel ?? selectedAddress}
              </span>
              <div className="min-w-44 flex-1">
                <Input
                  size="sm"
                  disabled={!canManage || busy}
                  aria-label={gt`Formula or value for cell ${{ cell: selectedAddress }}`}
                  value={selectedRawInput}
                  placeholder={gt`Enter value or formula (=SUM(A1:A5))`}
                  onChange={(event) => {
                    const nextValue = event.target.value;
                    commitWorkbookMutation(
                      (wb) =>
                        updateActiveSheet(wb, (sheet) =>
                          setCellInput(sheet, selectedCell.row, selectedCell.col, nextValue),
                        ),
                      "Edit cell",
                      {
                        groupKey: `formula:${activeSheet.id}:${selectedCell.row}:${selectedCell.col}`,
                      },
                    );
                  }}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && hasUnsavedChanges && isServerBacked) {
                      event.preventDefault();
                      void handleSaveWorkbook();
                    }
                  }}
                />
              </div>
              {activeCellMerge ? (
                <Badge size="sm" variant="outline">
                  <T>
                    Merged <Var>{rangeAddressLabel(activeCellMerge)}</Var>
                  </T>
                </Badge>
              ) : null}
              {selectedHyperlink ? (
                <a
                  href={selectedHyperlink.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 rounded-md border px-2 py-1 text-2xs font-medium text-primary hover:bg-accent"
                >
                  <ExternalLinkIcon className="size-3" aria-hidden />
                  <T>Open link</T>
                </a>
              ) : null}
              {selectedFormula ? (
                <Badge size="sm" variant="info" title={selectedFormula}>
                  <T>
                    Result: <Var>{selectedEvaluatedValue}</Var>
                  </T>
                </Badge>
              ) : null}
            </div>
          ) : null}

          {showingStyledCanvas && styledBytes ? (
            <BetterOfficeStyledCanvas
              bytes={styledBytes}
              activeSheetName={activeSheet.serverSheetName ?? activeSheet.name}
              selection={selection}
              onSelect={(next) => {
                setSelection(next);
                ensureCellOnVisiblePage(next.focus);
              }}
              onSwitchSheet={(sheetName) => {
                const idx = workbook.sheets.findIndex(
                  (s) => s.serverSheetName === sheetName || s.name === sheetName,
                );
                if (idx >= 0) void handleSelectSheet(idx);
              }}
              onEditCell={(addr) => {
                setViewMode("grid");
                beginInlineEdit(addr);
              }}
              onCopyRange={(tsv, rangeLabel) => {
                void copyRangeToClipboard(tsv).then((ok) => {
                  if (ok) {
                    toastManager.add({
                      type: "info",
                      title: gt`Copied ${{ range: rangeLabel }}`,
                    });
                  }
                });
              }}
              onFallback={() => {
                setStyledFailed(true);
                setViewMode("grid");
              }}
              canEdit={canManage && !busy}
            />
          ) : (
            <div
              ref={gridContainerRef}
              tabIndex={0}
              role="grid"
              aria-label={activeSheet.name}
              className="max-h-96 overflow-auto rounded-lg border outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              onKeyDown={(event) => {
                if (editingCell) return;
                if (
                  event.target instanceof HTMLElement &&
                  event.target.closest("input,textarea,button")
                ) {
                  return;
                }
                if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "c") {
                  event.preventDefault();
                  void copySelectedRangeTsv();
                  return;
                }
                if (event.key === "ArrowUp") {
                  event.preventDefault();
                  moveFocusBy(-1, 0, event.shiftKey);
                  return;
                }
                if (event.key === "ArrowDown") {
                  event.preventDefault();
                  moveFocusBy(1, 0, event.shiftKey);
                  return;
                }
                if (event.key === "ArrowLeft") {
                  event.preventDefault();
                  moveFocusBy(0, -1, event.shiftKey);
                  return;
                }
                if (event.key === "ArrowRight") {
                  event.preventDefault();
                  moveFocusBy(0, 1, event.shiftKey);
                  return;
                }
                if (event.key === "Tab") {
                  event.preventDefault();
                  moveFocusBy(0, event.shiftKey ? -1 : 1, false);
                  return;
                }
                if (event.key === "Home") {
                  event.preventDefault();
                  if (selectedCell) {
                    moveFocusBy(0, -selectedCell.col, event.shiftKey);
                  }
                  return;
                }
                if (event.key === "End") {
                  event.preventDefault();
                  if (selectedCell) {
                    moveFocusBy(0, loadedColumnCount - 1 - selectedCell.col, event.shiftKey);
                  }
                  return;
                }
                if (event.key === "PageUp") {
                  event.preventDefault();
                  moveFocusBy(-PAGE_ROWS, 0, event.shiftKey);
                  return;
                }
                if (event.key === "PageDown") {
                  event.preventDefault();
                  moveFocusBy(PAGE_ROWS, 0, event.shiftKey);
                  return;
                }
                if (event.key === "Enter" || event.key === "F2") {
                  event.preventDefault();
                  if (selectedCell) {
                    if (canManage) {
                      beginInlineEdit(selectedCell);
                    } else if (selectedHyperlink) {
                      ownerWindow.open(selectedHyperlink.url, "_blank", "noopener,noreferrer");
                    }
                  }
                  return;
                }
                if (event.key === "Escape") {
                  if (selectedCell) {
                    setSelection({ anchor: selectedCell, focus: selectedCell });
                  }
                  return;
                }
                if ((event.key === "Delete" || event.key === "Backspace") && canManage && !busy) {
                  event.preventDefault();
                  clearSelectedRange();
                  return;
                }
                if (
                  canManage &&
                  !busy &&
                  selectedCell &&
                  !event.ctrlKey &&
                  !event.metaKey &&
                  !event.altKey &&
                  event.key.length === 1
                ) {
                  event.preventDefault();
                  beginInlineEdit(selectedCell, event.key);
                }
              }}
            >
              <table className="w-full border-collapse text-xs select-none">
                <thead className="sticky top-0 z-20 bg-muted">
                  <tr className="h-7">
                    <th className="sticky left-0 z-30 w-10 min-w-10 border-e border-b border-border bg-muted p-0 text-center font-mono text-2xs text-muted-foreground">
                      <button
                        type="button"
                        aria-label={gt`Select all cells`}
                        onClick={() => {
                          if (loadedRowCount > 0 && loadedColumnCount > 0) {
                            setEditingCell(null);
                            setSelection({
                              anchor: { row: 0, col: 0 },
                              focus: { row: loadedRowCount - 1, col: loadedColumnCount - 1 },
                            });
                            gridContainerRef.current?.focus({ preventScroll: true });
                          }
                        }}
                        className="block size-full px-2 py-1 hover:bg-accent"
                      >
                        #
                      </button>
                    </th>
                    {columnDescriptors.map((col, colRenderIdx) => {
                      const colInRange =
                        selectedRange !== null &&
                        col.index >= selectedRange.left &&
                        col.index <= selectedRange.right;
                      const isFrozenCol = col.index < freezeCols;
                      const isLastFrozenCol = isFrozenCol && col.index === freezeCols - 1;
                      const activeSortDir =
                        activeSheet.sort?.col === col.index ? activeSheet.sort.direction : null;
                      const nextSortDir: "asc" | "desc" = activeSortDir === "asc" ? "desc" : "asc";
                      return (
                        <th
                          key={col.letter}
                          style={
                            isFrozenCol
                              ? { left: ROW_NUM_COL_WIDTH_PX + colRenderIdx * DATA_COL_WIDTH_PX }
                              : undefined
                          }
                          className={`w-28 min-w-28 border-e border-b border-border px-1.5 py-1 text-start font-mono text-2xs ${
                            isFrozenCol ? "sticky z-20 bg-muted" : ""
                          } ${isLastFrozenCol ? "border-e-2 border-e-primary/50" : ""} ${
                            colInRange ? "bg-primary/15 text-foreground" : "text-muted-foreground"
                          }`}
                        >
                          <div className="flex items-center justify-between gap-0.5">
                            <button
                              type="button"
                              aria-label={gt`Select column ${{ col: col.letter }}`}
                              onClick={() => {
                                if (loadedRowCount > 0) {
                                  setEditingCell(null);
                                  setSelection({
                                    anchor: { row: 0, col: col.index },
                                    focus: { row: loadedRowCount - 1, col: col.index },
                                  });
                                  gridContainerRef.current?.focus({ preventScroll: true });
                                }
                              }}
                              className="min-w-0 flex-1 truncate text-left font-mono hover:underline"
                            >
                              {col.letter}
                            </button>
                            <div className="flex shrink-0 items-center gap-0.5">
                              {canManage ? (
                                <Button
                                  size="icon-micro"
                                  variant={activeSortDir ? "secondary" : "ghost"}
                                  disabled={busy}
                                  aria-label={gt`Sort column ${{ col: col.letter }}`}
                                  onClick={() => handleSortColumn(col.index, nextSortDir)}
                                >
                                  {activeSortDir === "asc" ? (
                                    <ArrowUpIcon className="size-2.5" aria-hidden />
                                  ) : activeSortDir === "desc" ? (
                                    <ArrowDownIcon className="size-2.5" aria-hidden />
                                  ) : (
                                    <ArrowUpDownIcon className="size-2.5" aria-hidden />
                                  )}
                                </Button>
                              ) : null}
                              {canManage ? (
                                <>
                                  <Button
                                    size="icon-micro"
                                    variant="ghost"
                                    disabled={busy}
                                    aria-label={gt`Insert column before ${{ col: col.letter }}`}
                                    onClick={() => handleInsertColumn(col.index)}
                                  >
                                    <PlusIcon className="size-2.5" aria-hidden />
                                  </Button>
                                  {activeSheet.columnCount > 1 ? (
                                    <Button
                                      size="icon-micro"
                                      variant="ghost"
                                      disabled={busy}
                                      aria-label={gt`Delete column ${{ col: col.letter }}`}
                                      onClick={() => handleDeleteColumn(col.index)}
                                    >
                                      <Trash2Icon className="size-2.5" aria-hidden />
                                    </Button>
                                  ) : null}
                                </>
                              ) : null}
                            </div>
                          </div>
                        </th>
                      );
                    })}
                    {canManage ? (
                      <th className="w-10 border-b border-border bg-muted px-1 py-1 text-center text-2xs text-muted-foreground" />
                    ) : null}
                  </tr>
                  {filterRowOpen ? (
                    <tr className="h-8 bg-muted/90">
                      <th className="sticky left-0 z-30 w-10 min-w-10 border-e border-b border-border bg-muted px-1 text-center text-2xs text-muted-foreground" />
                      {columnDescriptors.map((col, colRenderIdx) => {
                        const isFrozenCol = col.index < freezeCols;
                        const isLastFrozenCol = isFrozenCol && col.index === freezeCols - 1;
                        return (
                          <th
                            key={`filter:${col.letter}`}
                            style={
                              isFrozenCol
                                ? { left: ROW_NUM_COL_WIDTH_PX + colRenderIdx * DATA_COL_WIDTH_PX }
                                : undefined
                            }
                            className={`border-e border-b border-border px-1 py-0.5 ${
                              isFrozenCol ? "sticky z-20 bg-muted" : ""
                            } ${isLastFrozenCol ? "border-e-2 border-e-primary/50" : ""}`}
                          >
                            <Input
                              size="sm"
                              aria-label={gt`Filter column ${{ col: col.letter }}`}
                              placeholder={gt`Filter…`}
                              value={activeSheet.columnFilters[col.index] ?? ""}
                              onChange={(event) =>
                                handleFilterChange(col.index, event.target.value)
                              }
                            />
                          </th>
                        );
                      })}
                      {canManage ? <th className="border-b border-border bg-muted" /> : null}
                    </tr>
                  ) : null}
                </thead>
                <tbody>
                  {rowDescriptors.length === 0 ? (
                    <tr>
                      <td
                        colSpan={columnDescriptors.length + (canManage ? 2 : 1)}
                        className="p-4 text-center text-muted-foreground"
                      >
                        {filtersActive ? (
                          <T>No rows match the active column filters.</T>
                        ) : (
                          <T>This sheet is empty. Click Add row to insert data.</T>
                        )}
                      </td>
                    </tr>
                  ) : (
                    rowDescriptors.map(({ index: rowIndex, rowKey }, rowRenderIdx) => {
                      const rowInRange =
                        selectedRange !== null &&
                        rowIndex >= selectedRange.top &&
                        rowIndex <= selectedRange.bottom;
                      const isFrozenRow = rowIndex < freezeRows;
                      const isLastFrozenRow = isFrozenRow && rowIndex === freezeRows - 1;
                      const frozenRowTop = isFrozenRow
                        ? frozenTopOffset + rowRenderIdx * DATA_ROW_HEIGHT_PX
                        : undefined;
                      return (
                        <tr key={rowKey} className="h-7 hover:bg-muted/20">
                          <td
                            style={isFrozenRow ? { top: frozenRowTop } : undefined}
                            className={`sticky left-0 w-10 min-w-10 border-e border-b border-border p-0 text-center font-mono text-2xs ${
                              isFrozenRow ? "z-20" : "z-10"
                            } ${isLastFrozenRow ? "border-b-2 border-b-primary/50" : ""} ${
                              rowInRange
                                ? "bg-primary/15 text-foreground"
                                : "bg-muted text-muted-foreground"
                            }`}
                          >
                            <button
                              type="button"
                              aria-label={gt`Select row ${{ row: rowIndex + 1 }}`}
                              onClick={() => {
                                setEditingCell(null);
                                setSelection({
                                  anchor: { row: rowIndex, col: 0 },
                                  focus: {
                                    row: rowIndex,
                                    col: Math.max(0, loadedColumnCount - 1),
                                  },
                                });
                                gridContainerRef.current?.focus({ preventScroll: true });
                              }}
                              className="block size-full px-2 py-1 hover:bg-accent"
                            >
                              {rowIndex + 1}
                            </button>
                          </td>
                          {columnDescriptors.map(({ index: colIndex, letter }, colRenderIdx) => {
                            let rowSpan: number | undefined;
                            let colSpan: number | undefined;
                            if (!filtersActive && activeSheet.merges.length > 0) {
                              const merge = findMergeAtCell(activeSheet.merges, rowIndex, colIndex);
                              if (merge) {
                                const visibleTop = renderedRowIndices.find(
                                  (r) => r >= merge.top && r <= merge.bottom,
                                );
                                const visibleLeft = renderedColIndices.find(
                                  (c) => c >= merge.left && c <= merge.right,
                                );
                                if (rowIndex !== visibleTop || colIndex !== visibleLeft) {
                                  return null;
                                }
                                let rSpan = 0;
                                for (const r of renderedRowIndices) {
                                  if (r >= merge.top && r <= merge.bottom) rSpan += 1;
                                }
                                let cSpan = 0;
                                for (const c of renderedColIndices) {
                                  if (c >= merge.left && c <= merge.right) cSpan += 1;
                                }
                                if (rSpan > 1) rowSpan = rSpan;
                                if (cSpan > 1) colSpan = cSpan;
                              }
                            }

                            const isFocused =
                              selectedCell?.row === rowIndex && selectedCell?.col === colIndex;
                            const isInRange =
                              selectedRange !== null &&
                              rowIndex >= selectedRange.top &&
                              rowIndex <= selectedRange.bottom &&
                              colIndex >= selectedRange.left &&
                              colIndex <= selectedRange.right;
                            const isEditing =
                              editingCell?.row === rowIndex && editingCell?.col === colIndex;
                            const isDirty = isCellDirty(activeSheet, rowIndex, colIndex);
                            const hasFormula =
                              activeSheet.formulas[cellAddressKey(rowIndex, colIndex)] !==
                              undefined;
                            const cellText = getSheetCellDisplayValue(
                              activeSheet,
                              rowIndex,
                              colIndex,
                            );
                            const cellRawInput = getSheetCellRawInput(
                              activeSheet,
                              rowIndex,
                              colIndex,
                            );
                            const cellLink = !isEditing
                              ? parseCellHyperlink(cellText, cellRawInput)
                              : null;
                            const style = activeSheet.styles[editMapKey(rowIndex, colIndex)] ?? {};
                            const isFrozenCol = colIndex < freezeCols;
                            const isLastFrozenCol = isFrozenCol && colIndex === freezeCols - 1;
                            const stickyLeft = isFrozenCol
                              ? ROW_NUM_COL_WIDTH_PX + colRenderIdx * DATA_COL_WIDTH_PX
                              : undefined;
                            const stickyStyle =
                              isFrozenRow || isFrozenCol
                                ? {
                                    ...(frozenRowTop !== undefined ? { top: frozenRowTop } : {}),
                                    ...(stickyLeft !== undefined ? { left: stickyLeft } : {}),
                                  }
                                : undefined;
                            const bgTokenClass = style.bg ? CELL_BG_CLASS[style.bg] : "";
                            const textColorClass = CELL_TEXT_COLOR_CLASS[style.color ?? "default"];
                            const alignClass = CELL_ALIGN_CLASS[style.align ?? "left"];

                            return (
                              <td
                                key={`${rowKey}:${letter}`}
                                role="gridcell"
                                aria-selected={isInRange}
                                rowSpan={rowSpan}
                                colSpan={colSpan}
                                style={stickyStyle}
                                onPointerDown={(event) => {
                                  if (event.button !== 0 || isEditing) return;
                                  if (editingCell) {
                                    commitInlineEdit();
                                  }
                                  const addr: CellAddr = { row: rowIndex, col: colIndex };
                                  if (event.shiftKey && selection) {
                                    setSelection({ anchor: selection.anchor, focus: addr });
                                  } else {
                                    setSelection({ anchor: addr, focus: addr });
                                    draggingSelectionRef.current = true;
                                  }
                                  gridContainerRef.current?.focus({ preventScroll: true });
                                }}
                                onPointerEnter={() => {
                                  if (!draggingSelectionRef.current) return;
                                  setSelection((prev) =>
                                    prev
                                      ? {
                                          anchor: prev.anchor,
                                          focus: { row: rowIndex, col: colIndex },
                                        }
                                      : {
                                          anchor: { row: rowIndex, col: colIndex },
                                          focus: { row: rowIndex, col: colIndex },
                                        },
                                  );
                                }}
                                onDoubleClick={() => {
                                  if (canManage && !busy) {
                                    beginInlineEdit({ row: rowIndex, col: colIndex });
                                  } else if (cellLink) {
                                    ownerWindow.open(cellLink.url, "_blank", "noopener,noreferrer");
                                  }
                                }}
                                className={`w-28 min-w-28 border-e border-b border-border p-0 ${
                                  isFrozenRow && isFrozenCol
                                    ? "sticky z-20 bg-background"
                                    : isFrozenRow || isFrozenCol
                                      ? "sticky z-10 bg-background"
                                      : ""
                                } ${isLastFrozenRow ? "border-b-2 border-b-primary/50" : ""} ${
                                  isLastFrozenCol ? "border-e-2 border-e-primary/50" : ""
                                } ${
                                  isFocused
                                    ? "ring-2 ring-inset ring-primary"
                                    : isInRange
                                      ? "bg-primary/10"
                                      : bgTokenClass
                                } ${isDirty ? "bg-warning/10" : hasFormula && !isInRange && !bgTokenClass ? "bg-info/5" : ""}`}
                              >
                                {isEditing ? (
                                  <input
                                    type="text"
                                    autoFocus
                                    readOnly={!canManage || busy}
                                    aria-label={gt`Cell ${{ cell: cellAddressKey(rowIndex, colIndex) }}`}
                                    value={inlineDraft}
                                    onChange={(event) => setInlineDraft(event.target.value)}
                                    onBlur={() => commitInlineEdit()}
                                    onKeyDown={(event) => {
                                      if (event.key === "Enter") {
                                        event.preventDefault();
                                        commitInlineEdit({
                                          rowDelta: event.shiftKey ? -1 : 1,
                                          colDelta: 0,
                                        });
                                      } else if (event.key === "Tab") {
                                        event.preventDefault();
                                        commitInlineEdit({
                                          rowDelta: 0,
                                          colDelta: event.shiftKey ? -1 : 1,
                                        });
                                      } else if (event.key === "Escape") {
                                        event.preventDefault();
                                        event.stopPropagation();
                                        cancelInlineEdit();
                                      }
                                    }}
                                    className="w-full bg-background px-2 py-1 text-xs text-foreground outline-none select-text"
                                  />
                                ) : cellLink ? (
                                  <div
                                    className={`flex min-h-6 items-center gap-1 px-2 py-1 text-xs ${alignClass} ${
                                      style.bold ? "font-semibold" : ""
                                    } ${style.italic ? "italic" : ""}`}
                                  >
                                    <a
                                      href={cellLink.url}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      onClick={(event) => event.stopPropagation()}
                                      onPointerDown={(event) => event.stopPropagation()}
                                      className="min-w-0 truncate text-primary underline decoration-primary/50 hover:decoration-primary"
                                    >
                                      {cellLink.label}
                                    </a>
                                    <ExternalLinkIcon
                                      className="size-2.5 shrink-0 text-primary/70"
                                      aria-hidden
                                    />
                                  </div>
                                ) : (
                                  <div
                                    className={`min-h-6 truncate px-2 py-1 text-xs ${textColorClass} ${alignClass} ${
                                      style.bold ? "font-semibold" : ""
                                    } ${style.italic ? "italic" : ""}`}
                                  >
                                    {cellText}
                                  </div>
                                )}
                              </td>
                            );
                          })}
                          {canManage ? (
                            <td
                              style={isFrozenRow ? { top: frozenRowTop } : undefined}
                              className={`border-b border-border px-1 py-0.5 text-center ${
                                isFrozenRow ? "sticky z-10 bg-background" : ""
                              } ${isLastFrozenRow ? "border-b-2 border-b-primary/50" : ""}`}
                            >
                              <Button
                                size="icon-xs"
                                variant="ghost"
                                disabled={busy}
                                aria-label={gt`Delete row ${{ row: rowIndex + 1 }}`}
                                onClick={() => handleDeleteRow(rowIndex)}
                              >
                                <Trash2Icon className="size-3" />
                              </Button>
                            </td>
                          ) : null}
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 text-2xs text-muted-foreground">
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center gap-1">
                <Button
                  size="icon-xs"
                  variant="outline"
                  disabled={safeRowPage <= 0}
                  aria-label={gt`Previous row page`}
                  onClick={() => setRowPage((page) => Math.max(0, page - 1))}
                >
                  <ChevronLeftIcon className="size-3" aria-hidden />
                </Button>
                <span className="tabular-nums">
                  {filtersActive ? (
                    <T>
                      Showing <Var>{visibleRowIndices.length}</Var> of <Var>{loadedRowCount}</Var>{" "}
                      rows (filtered)
                    </T>
                  ) : (
                    <T>
                      Rows <Var>{loadedRowCount === 0 ? 0 : scrollRowStart + 1}</Var>–
                      <Var>{pinnedRowIndices.length + scrollRowEnd}</Var> of{" "}
                      <Var>{loadedRowCount}</Var>
                    </T>
                  )}
                </span>
                <Button
                  size="icon-xs"
                  variant="outline"
                  disabled={safeRowPage >= totalRowPages - 1}
                  aria-label={gt`Next row page`}
                  onClick={() => setRowPage((page) => Math.min(totalRowPages - 1, page + 1))}
                >
                  <ChevronRightIcon className="size-3" aria-hidden />
                </Button>
              </div>

              {totalColPages > 1 ? (
                <div className="flex items-center gap-1">
                  <Button
                    size="icon-xs"
                    variant="outline"
                    disabled={safeColPage <= 0}
                    aria-label={gt`Previous column page`}
                    onClick={() => setColPage((page) => Math.max(0, page - 1))}
                  >
                    <ChevronLeftIcon className="size-3" aria-hidden />
                  </Button>
                  <span className="font-mono tabular-nums">
                    {columnLetters(scrollColStart)}–
                    {columnLetters(Math.max(scrollColStart, scrollColEnd - 1))}
                  </span>
                  <Button
                    size="icon-xs"
                    variant="outline"
                    disabled={safeColPage >= totalColPages - 1}
                    aria-label={gt`Next column page`}
                    onClick={() => setColPage((page) => Math.min(totalColPages - 1, page + 1))}
                  >
                    <ChevronRightIcon className="size-3" aria-hidden />
                  </Button>
                </div>
              ) : null}
            </div>

            {hasMoreRowsOnServer || hasMoreColsOnServer ? (
              <Button
                size="xs"
                variant="outline"
                disabled={busy}
                onClick={() => void handleLoadMoreSheet()}
              >
                <T>
                  Load more (up to <Var>{MAX_CONTRACT_ROWS}</Var>×<Var>{MAX_CONTRACT_COLS}</Var>)
                </T>
              </Button>
            ) : null}
          </div>
        </div>
      )}
    </div>
  );
}

export default function BotSpreadsheetEditor({
  environments,
  close,
  initialFile = null,
  initialEnvironmentId = null,
}: {
  readonly environments: readonly OpenBotEnvironment[];
  readonly close: () => void;
  readonly initialFile?: OpenBotSpreadsheetFile | null;
  readonly initialEnvironmentId?: EnvironmentId | null;
}) {
  const gt = useGT();
  const [dirtyCounts, setDirtyCounts] = useState<Readonly<Record<string, number>>>({});
  const totalDirtyCount = Object.values(dirtyCounts).reduce((sum, count) => sum + count, 0);

  const handleRequestClose = async () => {
    if (totalDirtyCount > 0) {
      const confirmed = await requestConfirmDialog(
        gt`You have ${{ count: totalDirtyCount }} unsaved spreadsheet edits. Discard unsaved changes and close?`,
        { variant: "destructive" },
      );
      if (!confirmed) return;
    }
    close();
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) void handleRequestClose();
      }}
    >
      <DialogPopup className="sm:max-w-5xl">
        <DialogHeader>
          <DialogTitle>
            <T>Spreadsheet Editor</T>
          </DialogTitle>
          <DialogDescription>
            <T>
              View and edit Excel (.xlsx) and CSV workbooks with formulas, undo/redo, worksheet
              tabs, sorting, filtering, frozen panes, and merged cells.
            </T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="space-y-6">
            {environments.map((environment) => (
              <BotSpreadsheetEditorPanel
                key={environment.environmentId}
                environmentId={environment.environmentId}
                initialFile={
                  initialEnvironmentId === null ||
                  environment.environmentId === initialEnvironmentId
                    ? initialFile
                    : null
                }
                label={environments.length > 1 ? environment.label : null}
                onDirtyCountChange={(count) =>
                  setDirtyCounts((prev) =>
                    prev[environment.environmentId] === count
                      ? prev
                      : { ...prev, [environment.environmentId]: count },
                  )
                }
              />
            ))}
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" onClick={() => void handleRequestClose()}>
            <T>Close</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
