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
import {
  OPENBOT_LIBRARY_LIMITS,
  type EnvironmentId,
  type OpenBotSpreadsheetCellEdit,
  type OpenBotSpreadsheetFile,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  Columns3Icon,
  CopyIcon,
  ExternalLinkIcon,
  FileSpreadsheetIcon,
  FolderOpenIcon,
  FunctionSquareIcon,
  Grid3X3Icon,
  PlusIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  Rows3Icon,
  SaveIcon,
  Table2Icon,
  Trash2Icon,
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
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { toastManager } from "../ui/toast";

interface LoadedSheetState {
  readonly file: OpenBotSpreadsheetFile;
  readonly sheetNames: readonly string[];
  readonly sheet: string;
  readonly rowCount: number;
  readonly columnCount: number;
  readonly rows: readonly (readonly string[])[];
  readonly formulas: Readonly<Record<string, string>>;
  readonly loadedMaxRows: number;
  readonly loadedMaxColumns: number;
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

function columnLetters(index: number): string {
  let n = index + 1;
  let result = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    result = String.fromCharCode(65 + rem) + result;
    n = Math.floor((n - 1) / 26);
  }
  return result;
}

function cellAddressKey(row: number, col: number): string {
  return `${columnLetters(col)}${row + 1}`;
}

function editMapKey(row: number, col: number): string {
  return `${row}:${col}`;
}

interface CellAddr {
  readonly row: number;
  readonly col: number;
}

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
  const [loaded, setLoaded] = useState<LoadedSheetState | null>(null);
  const [styledBytes, setStyledBytes] = useState<Uint8Array | null>(null);
  const [viewMode, setViewMode] = useState<"styled" | "grid">("styled");
  const [styledFailed, setStyledFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [selection, setSelection] = useState<CellSelection | null>(null);
  const [editingCell, setEditingCell] = useState<CellAddr | null>(null);
  const [editRestore, setEditRestore] = useState<{
    readonly key: string;
    readonly previous: OpenBotSpreadsheetCellEdit | undefined;
  } | null>(null);
  const [dirtyEdits, setDirtyEdits] = useState<
    Readonly<Record<string, OpenBotSpreadsheetCellEdit>>
  >({});
  const [rowPage, setRowPage] = useState(0);
  const [colPage, setColPage] = useState(0);
  const gridContainerRef = useRef<HTMLDivElement>(null);
  const draggingSelectionRef = useRef(false);
  const ownerWindow = useOwnerWindow();

  const effectiveAgentId = selectedAgentId || bots[0]?.id || "";
  const dirtyList = Object.values(dirtyEdits);
  const dirtyCount = dirtyList.length;
  const selectedCell = selection?.focus ?? null;
  const selectedRange = selection ? normalizeSelection(selection) : null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Notify parent modal of unsaved edit count so closing the dialog prompts before discarding.
  useEffect(() => {
    onDirtyCountChange?.(dirtyCount);
  }, [dirtyCount, onDirtyCountChange]);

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
    if (dirtyCount === 0) return true;
    return Boolean(
      await requestConfirmDialog(
        gt`You have ${{ count: dirtyCount }} unsaved spreadsheet edits. Discard unsaved changes?`,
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

  const loadSheet = async (
    file: OpenBotSpreadsheetFile,
    sheet?: string,
    limits?: { readonly maxRows: number; readonly maxColumns: number },
  ) => {
    const maxRows = Math.min(
      MAX_CONTRACT_ROWS,
      Math.max(DEFAULT_LOAD_ROWS, limits?.maxRows ?? loaded?.loadedMaxRows ?? DEFAULT_LOAD_ROWS),
    );
    const maxColumns = Math.min(
      MAX_CONTRACT_COLS,
      Math.max(
        DEFAULT_LOAD_COLS,
        limits?.maxColumns ?? loaded?.loadedMaxColumns ?? DEFAULT_LOAD_COLS,
      ),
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
      setLoaded({
        file,
        sheetNames: result.value.sheetNames,
        sheet: result.value.sheet,
        rowCount: result.value.rowCount,
        columnCount: result.value.columnCount,
        rows: result.value.rows,
        formulas: result.value.formulas,
        loadedMaxRows: maxRows,
        loadedMaxColumns: maxColumns,
      });
      setDirtyEdits({});
      setEditingCell(null);
      setEditRestore(null);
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
        setLoaded({
          file: initialFile,
          sheetNames: result.value.sheetNames,
          sheet: result.value.sheet,
          rowCount: result.value.rowCount,
          columnCount: result.value.columnCount,
          rows: result.value.rows,
          formulas: result.value.formulas,
          loadedMaxRows: DEFAULT_LOAD_ROWS,
          loadedMaxColumns: DEFAULT_LOAD_COLS,
        });
        setDirtyEdits({});
        setEditingCell(null);
        setEditRestore(null);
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
  }, [environmentId, gt, initialFile, messages, runAction]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Fetch raw XLSX bytes for @betteroffice/xlsx styled canvas rendering when a workbook is open and indexed in the File Library.
  useEffect(() => {
    if (!loaded || styledBytes !== null) return;
    const targetOwner = loaded.file.kind === "workspace" ? loaded.file.agentId : "shared";
    const normalizedPath = loaded.file.path.replaceAll("\\", "/").replace(/^\/+/u, "");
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
  }, [environmentId, libraryEntries, loaded, runLibraryAction, styledBytes]);

  const canRenderStyledCanvas = styledBytes !== null && !styledFailed;
  const showingStyledCanvas = canRenderStyledCanvas && viewMode === "styled" && dirtyCount === 0;
  const handleOpenPath = async () => {
    const trimmed = filePath.trim();
    if (!trimmed) return;
    if (sourceKind === "workspace" && !effectiveAgentId) return;
    if (!(await confirmDiscardDirty())) return;
    setStyledBytes(null);
    setStyledFailed(false);
    if (sourceKind === "workspace") {
      await loadSheet({ kind: "workspace", agentId: effectiveAgentId, path: trimmed });
      return;
    }
    await loadSheet({ kind: "shared", path: trimmed });
  };

  const handleSwitchSheet = async (sheetName: string) => {
    if (!loaded || loaded.sheet === sheetName || busy) return;
    if (!(await confirmDiscardDirty())) return;
    await loadSheet(loaded.file, sheetName);
  };

  const handleReloadSheet = async () => {
    if (!loaded || busy) return;
    if (!(await confirmDiscardDirty())) return;
    await loadSheet(loaded.file, loaded.sheet);
  };

  const handleLoadMoreSheet = async () => {
    if (!loaded || busy) return;
    if (!(await confirmDiscardDirty())) return;
    await loadSheet(loaded.file, loaded.sheet, {
      maxRows: Math.min(MAX_CONTRACT_ROWS, loaded.loadedMaxRows + 500),
      maxColumns: Math.min(MAX_CONTRACT_COLS, loaded.loadedMaxColumns + 50),
    });
  };

  const rawCellInput = (row: number, col: number): string => {
    if (!loaded) return "";
    const addr = cellAddressKey(row, col);
    const formula = loaded.formulas[addr];
    if (formula) return formula.startsWith("=") ? formula : `=${formula}`;
    return loaded.rows[row]?.[col] ?? "";
  };

  const displayCellInput = (row: number, col: number): string => {
    const dirty = dirtyEdits[editMapKey(row, col)];
    if (dirty !== undefined) return dirty.input;
    return rawCellInput(row, col);
  };

  const displayCellValue = (row: number, col: number): string => {
    const dirty = dirtyEdits[editMapKey(row, col)];
    if (dirty !== undefined) return dirty.input;
    return loaded?.rows[row]?.[col] ?? "";
  };

  const setCellDraft = (row: number, col: number, input: string) => {
    setDirtyEdits((prev) => ({
      ...prev,
      [editMapKey(row, col)]: { row, column: col, input },
    }));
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

  const handleSaveCells = async () => {
    if (!loaded || dirtyList.length === 0) return;
    setBusy(true);
    const ok = await commitBatchedEdits(loaded.file, loaded.sheet, dirtyList);
    setBusy(false);
    if (ok) {
      toastManager.add({
        type: "success",
        title: gt`Saved ${{ count: dirtyList.length }} cells`,
      });
      await loadSheet(loaded.file, loaded.sheet);
    }
  };

  const handleAddRow = async (atRow?: number) => {
    if (!loaded) return;
    if (!(await confirmDiscardDirty())) return;
    const cols = Math.max(1, loaded.columnCount);
    setBusy(true);
    const result = await runAction({
      environmentId,
      input: {
        _tag: "addRow",
        file: loaded.file,
        sheet: loaded.sheet,
        values: Array.from({ length: cols }, () => ""),
        ...(atRow !== undefined ? { atRow } : {}),
      },
    });
    setBusy(false);
    if (result._tag === "Success") {
      toastManager.add({ type: "success", title: gt`Row inserted` });
      await loadSheet(
        loaded.file,
        loaded.sheet,
        result.value._tag === "updated"
          ? {
              maxRows: Math.max(loaded.loadedMaxRows, result.value.rowCount),
              maxColumns: Math.max(loaded.loadedMaxColumns, result.value.columnCount),
            }
          : undefined,
      );
      return;
    }
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: gt`Could not insert row`,
        description:
          error instanceof Error
            ? (thrownErrorMessage(error, messages) ?? error.message)
            : undefined,
      });
    }
  };

  const handleDeleteRow = async (rowIndex: number) => {
    if (!loaded) return;
    if (!(await confirmDiscardDirty())) return;
    const confirmed = await Promise.resolve(
      requestConfirmDialog(
        gt`Delete row ${{ row: rowIndex + 1 }} from "${{ sheet: loaded.sheet }}"?`,
        {
          variant: "destructive",
        },
      ),
    );
    if (!confirmed) return;
    setBusy(true);
    const result = await runAction({
      environmentId,
      input: {
        _tag: "deleteRow",
        file: loaded.file,
        sheet: loaded.sheet,
        row: rowIndex,
      },
    });
    setBusy(false);
    if (result._tag === "Success") {
      toastManager.add({ type: "info", title: gt`Row deleted` });
      await loadSheet(loaded.file, loaded.sheet);
      return;
    }
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: gt`Could not delete row`,
        description:
          error instanceof Error
            ? (thrownErrorMessage(error, messages) ?? error.message)
            : undefined,
      });
    }
  };

  const handleInsertColumn = async (atCol: number) => {
    if (!loaded) return;
    if (!(await confirmDiscardDirty())) return;
    setBusy(true);
    const result = await runAction({
      environmentId,
      input: {
        _tag: "addColumn",
        file: loaded.file,
        sheet: loaded.sheet,
        values: [],
        atColumn: atCol,
      },
    });
    setBusy(false);
    if (result._tag === "Success") {
      toastManager.add({
        type: "success",
        title: gt`Inserted column ${{ col: columnLetters(atCol) }}`,
      });
      await loadSheet(
        loaded.file,
        loaded.sheet,
        result.value._tag === "updated"
          ? {
              maxRows: Math.max(loaded.loadedMaxRows, result.value.rowCount),
              maxColumns: Math.max(loaded.loadedMaxColumns, result.value.columnCount),
            }
          : undefined,
      );
      return;
    }
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: gt`Could not insert column`,
        description:
          error instanceof Error
            ? (thrownErrorMessage(error, messages) ?? error.message)
            : undefined,
      });
    }
  };

  const handleDeleteColumn = async (colIndex: number) => {
    if (!loaded) return;
    if (!(await confirmDiscardDirty())) return;
    const colLabel = columnLetters(colIndex);
    const confirmed = await Promise.resolve(
      requestConfirmDialog(
        gt`Delete column ${{ col: colLabel }} from "${{ sheet: loaded.sheet }}"?`,
        { variant: "destructive" },
      ),
    );
    if (!confirmed) return;
    setBusy(true);
    const result = await runAction({
      environmentId,
      input: {
        _tag: "deleteColumn",
        file: loaded.file,
        sheet: loaded.sheet,
        column: colIndex,
      },
    });
    setBusy(false);
    if (result._tag === "Success") {
      toastManager.add({
        type: "info",
        title: gt`Deleted column ${{ col: colLabel }}`,
      });
      await loadSheet(loaded.file, loaded.sheet);
      return;
    }
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: gt`Could not delete column`,
        description:
          error instanceof Error
            ? (thrownErrorMessage(error, messages) ?? error.message)
            : undefined,
      });
    }
  };

  const loadedRowCount = loaded?.rows.length ?? 0;
  const loadedColumnCount = Math.max(1, loaded?.columnCount ?? 0);
  const totalRowPages = Math.max(1, Math.ceil(loadedRowCount / PAGE_ROWS));
  const totalColPages = Math.max(1, Math.ceil(loadedColumnCount / PAGE_COLS));
  const safeRowPage = Math.min(rowPage, totalRowPages - 1);
  const safeColPage = Math.min(colPage, totalColPages - 1);
  const rowStart = safeRowPage * PAGE_ROWS;
  const rowEnd = Math.min(loadedRowCount, rowStart + PAGE_ROWS);
  const colStart = safeColPage * PAGE_COLS;
  const colEnd = Math.min(loadedColumnCount, colStart + PAGE_COLS);

  const columnDescriptors = Array.from({ length: Math.max(0, colEnd - colStart) }, (_, offset) => {
    const index = colStart + offset;
    return { index, letter: columnLetters(index) };
  });
  const rowDescriptors = (loaded?.rows ?? []).slice(rowStart, rowEnd).map((cells, offset) => {
    const index = rowStart + offset;
    return {
      index,
      rowKey: `${loaded?.sheet ?? "sheet"}:row:${index + 1}`,
      cells,
    };
  });

  const hasMoreRowsOnServer =
    loaded !== null &&
    loaded.rowCount > loaded.rows.length &&
    loaded.loadedMaxRows < MAX_CONTRACT_ROWS;
  const hasMoreColsOnServer =
    loaded !== null &&
    loaded.columnCount > loaded.loadedMaxColumns &&
    loaded.loadedMaxColumns < MAX_CONTRACT_COLS;

  const selectedAddress = selectedCell ? cellAddressKey(selectedCell.row, selectedCell.col) : null;
  const selectedRangeLabel = selection ? selectionAddressLabel(selection) : null;
  const selectedFormula =
    selectedAddress && loaded ? (loaded.formulas[selectedAddress] ?? null) : null;
  const selectedEvaluatedValue =
    selectedCell && loaded ? (loaded.rows[selectedCell.row]?.[selectedCell.col] ?? "") : "";
  const selectedHyperlink =
    selectedCell && loaded
      ? parseCellHyperlink(
          displayCellValue(selectedCell.row, selectedCell.col),
          displayCellInput(selectedCell.row, selectedCell.col),
        )
      : null;

  const ensureCellOnVisiblePage = (addr: CellAddr) => {
    const nextRowPage = Math.floor(addr.row / PAGE_ROWS);
    const nextColPage = Math.floor(addr.col / PAGE_COLS);
    if (nextRowPage !== safeRowPage) setRowPage(nextRowPage);
    if (nextColPage !== safeColPage) setColPage(nextColPage);
  };

  const selectSingleCell = (addr: CellAddr) => {
    setSelection({ anchor: addr, focus: addr });
    ensureCellOnVisiblePage(addr);
  };

  const moveFocusBy = (rowDelta: number, colDelta: number, extendRange = false) => {
    if (loadedRowCount === 0 || loadedColumnCount === 0) return;
    const currentFocus = selectedCell ?? { row: rowStart, col: colStart };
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
    if (!canManage || busy) return;
    const key = editMapKey(addr.row, addr.col);
    setEditRestore({ key, previous: dirtyEdits[key] });
    setEditingCell(addr);
    selectSingleCell(addr);
    if (initialChar !== undefined) {
      setCellDraft(addr.row, addr.col, initialChar);
    }
  };

  const cancelInlineEdit = () => {
    if (editRestore) {
      const { key, previous } = editRestore;
      setDirtyEdits((prev) => {
        if (previous !== undefined) {
          return { ...prev, [key]: previous };
        }
        if (!(key in prev)) return prev;
        const next = { ...prev };
        delete next[key];
        return next;
      });
    }
    setEditingCell(null);
    setEditRestore(null);
    gridContainerRef.current?.focus({ preventScroll: true });
  };

  const commitInlineEdit = (move?: { readonly rowDelta: number; readonly colDelta: number }) => {
    setEditingCell(null);
    setEditRestore(null);
    if (move) {
      moveFocusBy(move.rowDelta, move.colDelta, false);
    }
    gridContainerRef.current?.focus({ preventScroll: true });
  };

  const copySelectedRangeTsv = async () => {
    if (!loaded || !selectedRange || !selectedRangeLabel) return;
    const rows: string[] = [];
    const maxRow = Math.min(selectedRange.bottom, selectedRange.top + 500, loadedRowCount - 1);
    const maxCol = Math.min(selectedRange.right, selectedRange.left + 200, loadedColumnCount - 1);
    for (let r = selectedRange.top; r <= maxRow; r += 1) {
      const values: string[] = [];
      for (let c = selectedRange.left; c <= maxCol; c += 1) {
        values.push(displayCellValue(r, c));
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
    setDirtyEdits((prev) => {
      const next = { ...prev };
      const maxRow = Math.min(selectedRange.bottom, loadedRowCount - 1);
      const maxCol = Math.min(selectedRange.right, loadedColumnCount - 1);
      for (let r = selectedRange.top; r <= maxRow; r += 1) {
        for (let c = selectedRange.left; c <= maxCol; c += 1) {
          next[editMapKey(r, c)] = { row: r, column: c, input: "" };
        }
      }
      return next;
    });
  };

  return (
    <div className="space-y-3 text-xs">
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
      </div>

      {errorMessage ? (
        <p
          role="alert"
          className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-destructive"
        >
          {errorMessage}
        </p>
      ) : null}

      {!loaded ? (
        <div className="flex flex-col items-center justify-center gap-2 rounded-lg border border-dashed p-8 text-center text-muted-foreground">
          <FileSpreadsheetIcon className="size-6 opacity-60" aria-hidden />
          <p>
            <T>
              Enter the relative path to an .xlsx workbook in shared storage or a bot workspace, or
              open one directly from the File Library.
            </T>
          </p>
        </div>
      ) : (
        <div className="space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1">
              {loaded.sheetNames.map((name) => (
                <Button
                  key={name}
                  size="xs"
                  variant={loaded.sheet === name ? "secondary" : "ghost"}
                  disabled={busy}
                  onClick={() => void handleSwitchSheet(name)}
                >
                  {name}
                </Button>
              ))}
              <Badge size="sm" variant="outline">
                <T>
                  <Var>{loaded.rowCount}</Var> rows × <Var>{loaded.columnCount}</Var> cols
                </T>
              </Badge>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {canRenderStyledCanvas ? (
                <ToggleGroup
                  aria-label={gt`Spreadsheet view mode`}
                  size="sm"
                  value={[showingStyledCanvas ? "styled" : "grid"]}
                  onValueChange={(next) => {
                    const value = next[0];
                    if (value === "styled" || value === "grid") {
                      setViewMode(value);
                    }
                  }}
                >
                  <Toggle value="styled" disabled={dirtyCount > 0}>
                    <Table2Icon className="size-3" aria-hidden />
                    <T>Styled</T>
                  </Toggle>
                  <Toggle value="grid">
                    <Grid3X3Icon className="size-3" aria-hidden />
                    <T>Grid</T>
                  </Toggle>
                </ToggleGroup>
              ) : null}
              {selectedRange ? (
                <Button
                  size="xs"
                  variant="outline"
                  disabled={busy}
                  onClick={() => void copySelectedRangeTsv()}
                >
                  <CopyIcon className="size-3" aria-hidden />
                  <T>Copy</T>
                </Button>
              ) : null}
              <Button
                size="xs"
                variant="outline"
                disabled={busy}
                onClick={() => void handleReloadSheet()}
              >
                <RefreshCwIcon className="size-3" aria-hidden />
                <T>Reload</T>
              </Button>
              {canManage ? (
                <>
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={busy}
                    onClick={() => void handleAddRow()}
                  >
                    <Rows3Icon className="size-3" aria-hidden />
                    <T>Add row</T>
                  </Button>
                  {selectedCell ? (
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={busy}
                      onClick={() => void handleAddRow(selectedCell.row)}
                    >
                      <PlusIcon className="size-3" aria-hidden />
                      <T>Insert row above</T>
                    </Button>
                  ) : null}
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={busy}
                    onClick={() =>
                      void handleInsertColumn(
                        selectedCell
                          ? Math.min(selectedCell.col + 1, loaded.columnCount)
                          : loaded.columnCount,
                      )
                    }
                  >
                    <Columns3Icon className="size-3" aria-hidden />
                    <T>Insert column</T>
                  </Button>
                  {dirtyList.length > 0 ? (
                    <>
                      <Button
                        size="xs"
                        variant="ghost"
                        disabled={busy}
                        onClick={() => setDirtyEdits({})}
                      >
                        <RotateCcwIcon className="size-3" aria-hidden />
                        <T>Discard</T>
                      </Button>
                      <Button size="xs" disabled={busy} onClick={() => void handleSaveCells()}>
                        <SaveIcon className="size-3" aria-hidden />
                        <T>
                          Save (<Var>{dirtyList.length}</Var>)
                        </T>
                      </Button>
                    </>
                  ) : null}
                </>
              ) : (
                <Badge size="sm" variant="outline">
                  <T>Read-only</T>
                </Badge>
              )}
            </div>
          </div>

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
                  value={displayCellInput(selectedCell.row, selectedCell.col)}
                  placeholder={gt`Enter value or formula (=SUM(A1:A5))`}
                  onChange={(event) =>
                    setCellDraft(selectedCell.row, selectedCell.col, event.target.value)
                  }
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && dirtyList.length > 0) {
                      event.preventDefault();
                      void handleSaveCells();
                    } else if (event.key === "Escape") {
                      setDirtyEdits((prev) => {
                        const key = editMapKey(selectedCell.row, selectedCell.col);
                        if (!(key in prev)) return prev;
                        const next = { ...prev };
                        delete next[key];
                        return next;
                      });
                    }
                  }}
                />
              </div>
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
              activeSheetName={loaded.sheet}
              selection={selection}
              onSelect={(next) => {
                setSelection(next);
                ensureCellOnVisiblePage(next.focus);
              }}
              onSwitchSheet={(sheetName) => void handleSwitchSheet(sheetName)}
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
              aria-label={loaded.sheet}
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
                if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
                  if (dirtyList.length > 0 && canManage && !busy) {
                    event.preventDefault();
                    void handleSaveCells();
                  }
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
                <thead className="sticky top-0 z-10 bg-muted/80">
                  <tr>
                    <th className="w-10 border-e border-b border-border p-0 text-center font-mono text-2xs text-muted-foreground">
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
                    {columnDescriptors.map((col) => {
                      const colInRange =
                        selectedRange !== null &&
                        col.index >= selectedRange.left &&
                        col.index <= selectedRange.right;
                      return (
                        <th
                          key={col.letter}
                          className={`min-w-28 border-e border-b border-border px-2 py-1 text-start font-mono text-2xs ${
                            colInRange ? "bg-primary/15 text-foreground" : "text-muted-foreground"
                          }`}
                        >
                          <div className="flex items-center justify-between gap-1">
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
                              className="flex-1 text-left font-mono hover:underline"
                            >
                              {col.letter}
                            </button>
                            {canManage ? (
                              <div className="flex items-center gap-0.5">
                                <Button
                                  size="icon-micro"
                                  variant="ghost"
                                  disabled={busy}
                                  aria-label={gt`Insert column before ${{ col: col.letter }}`}
                                  onClick={() => void handleInsertColumn(col.index)}
                                >
                                  <PlusIcon className="size-2.5" aria-hidden />
                                </Button>
                                {loaded.columnCount > 1 ? (
                                  <Button
                                    size="icon-micro"
                                    variant="ghost"
                                    disabled={busy}
                                    aria-label={gt`Delete column ${{ col: col.letter }}`}
                                    onClick={() => void handleDeleteColumn(col.index)}
                                  >
                                    <Trash2Icon className="size-2.5" aria-hidden />
                                  </Button>
                                ) : null}
                              </div>
                            ) : null}
                          </div>
                        </th>
                      );
                    })}
                    {canManage ? (
                      <th className="w-10 border-b border-border px-1 py-1 text-center text-2xs text-muted-foreground" />
                    ) : null}
                  </tr>
                </thead>
                <tbody>
                  {rowDescriptors.length === 0 ? (
                    <tr>
                      <td
                        colSpan={columnDescriptors.length + (canManage ? 2 : 1)}
                        className="p-4 text-center text-muted-foreground"
                      >
                        <T>This sheet is empty. Click Add row to insert data.</T>
                      </td>
                    </tr>
                  ) : (
                    rowDescriptors.map(({ index: rowIndex, rowKey }) => {
                      const rowInRange =
                        selectedRange !== null &&
                        rowIndex >= selectedRange.top &&
                        rowIndex <= selectedRange.bottom;
                      return (
                        <tr key={rowKey} className="hover:bg-muted/20">
                          <td
                            className={`border-e border-b border-border p-0 text-center font-mono text-2xs ${
                              rowInRange
                                ? "bg-primary/15 text-foreground"
                                : "bg-muted/30 text-muted-foreground"
                            }`}
                          >
                            <button
                              type="button"
                              aria-label={gt`Select row ${{ row: rowIndex + 1 }}`}
                              onClick={() => {
                                setEditingCell(null);
                                setSelection({
                                  anchor: { row: rowIndex, col: 0 },
                                  focus: { row: rowIndex, col: Math.max(0, loadedColumnCount - 1) },
                                });
                                gridContainerRef.current?.focus({ preventScroll: true });
                              }}
                              className="block size-full px-2 py-1 hover:bg-accent"
                            >
                              {rowIndex + 1}
                            </button>
                          </td>
                          {columnDescriptors.map(({ index: colIndex, letter }) => {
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
                            const isDirty =
                              dirtyEdits[editMapKey(rowIndex, colIndex)] !== undefined;
                            const hasFormula =
                              loaded.formulas[cellAddressKey(rowIndex, colIndex)] !== undefined;
                            const cellText = displayCellValue(rowIndex, colIndex);
                            const cellRawInput = displayCellInput(rowIndex, colIndex);
                            const cellLink = !isEditing
                              ? parseCellHyperlink(cellText, cellRawInput)
                              : null;
                            return (
                              <td
                                key={`${rowKey}:${letter}`}
                                role="gridcell"
                                aria-selected={isInRange}
                                onPointerDown={(event) => {
                                  if (event.button !== 0 || isEditing) return;
                                  if (editingCell) {
                                    setEditingCell(null);
                                    setEditRestore(null);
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
                                className={`border-e border-b border-border p-0 ${
                                  isFocused
                                    ? "ring-2 ring-inset ring-primary"
                                    : isInRange
                                      ? "bg-primary/10"
                                      : ""
                                } ${isDirty ? "bg-warning/10" : hasFormula && !isInRange ? "bg-info/5" : ""}`}
                              >
                                {isEditing ? (
                                  <input
                                    type="text"
                                    autoFocus
                                    readOnly={!canManage || busy}
                                    aria-label={gt`Cell ${{ cell: cellAddressKey(rowIndex, colIndex) }}`}
                                    value={cellRawInput}
                                    onChange={(event) =>
                                      setCellDraft(rowIndex, colIndex, event.target.value)
                                    }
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
                                  <div className="flex min-h-6 items-center gap-1 px-2 py-1 text-xs">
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
                                  <div className="min-h-6 truncate px-2 py-1 text-xs text-foreground">
                                    {cellText}
                                  </div>
                                )}
                              </td>
                            );
                          })}
                          {canManage ? (
                            <td className="border-b border-border px-1 py-0.5 text-center">
                              <Button
                                size="icon-xs"
                                variant="ghost"
                                disabled={busy}
                                aria-label={gt`Delete row ${{ row: rowIndex + 1 }}`}
                                onClick={() => void handleDeleteRow(rowIndex)}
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
                  <T>
                    Rows <Var>{loadedRowCount === 0 ? 0 : rowStart + 1}</Var>–<Var>{rowEnd}</Var> of{" "}
                    <Var>{loadedRowCount}</Var>
                  </T>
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
                    {columnLetters(colStart)}–{columnLetters(Math.max(colStart, colEnd - 1))}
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
            <T>Spreadsheet Editor (XLSX)</T>
          </DialogTitle>
          <DialogDescription>
            <T>
              View and edit Excel workbooks stored in shared files or bot workspaces with inline
              cell editing and formula support.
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
