import { T, useGT, Var } from "gt-react";
import {
  AlignCenterIcon,
  AlignLeftIcon,
  AlignRightIcon,
  ArrowDownIcon,
  ArrowUpIcon,
  BoldIcon,
  CheckIcon,
  Columns3Icon,
  CopyIcon,
  DownloadIcon,
  FilterIcon,
  FilterXIcon,
  Grid3X3Icon,
  HighlighterIcon,
  ItalicIcon,
  PencilIcon,
  PlusIcon,
  Redo2Icon,
  RefreshCwIcon,
  RotateCcwIcon,
  Rows3Icon,
  SaveIcon,
  SnowflakeIcon,
  Table2Icon,
  TableCellsMergeIcon,
  TableCellsSplitIcon,
  Undo2Icon,
  UploadIcon,
  XIcon,
} from "lucide-react";
import { useState } from "react";

import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import {
  type CellAlign,
  type CellBgToken,
  type CellCoord,
  type CellRange,
  type CellStyle,
  type CellTextColorToken,
  columnLetters,
  type FreezePanes,
  isSingleCellRange,
  type WorksheetModel,
} from "./botSpreadsheetOps";

export const CELL_BG_CLASS: Readonly<Record<CellBgToken, string>> = {
  none: "",
  yellow: "bg-amber-500/20",
  green: "bg-emerald-500/20",
  blue: "bg-sky-500/20",
  red: "bg-rose-500/20",
  gray: "bg-muted/70",
};

export const CELL_TEXT_COLOR_CLASS: Readonly<Record<CellTextColorToken, string>> = {
  default: "text-foreground",
  red: "text-rose-600 dark:text-rose-400",
  green: "text-emerald-700 dark:text-emerald-400",
  blue: "text-sky-700 dark:text-sky-400",
  muted: "text-muted-foreground",
};

export const CELL_ALIGN_CLASS: Readonly<Record<CellAlign, string>> = {
  left: "text-left",
  center: "text-center",
  right: "text-right",
};

const BG_SWATCHES: readonly { readonly token: CellBgToken; readonly swatchClass: string }[] = [
  { token: "none", swatchClass: "bg-background border-border" },
  { token: "yellow", swatchClass: "bg-amber-400/60 border-amber-500/70" },
  { token: "green", swatchClass: "bg-emerald-400/60 border-emerald-500/70" },
  { token: "blue", swatchClass: "bg-sky-400/60 border-sky-500/70" },
  { token: "red", swatchClass: "bg-rose-400/60 border-rose-500/70" },
  { token: "gray", swatchClass: "bg-muted-foreground/30 border-muted-foreground/50" },
];

const TEXT_SWATCHES: readonly {
  readonly token: CellTextColorToken;
  readonly swatchClass: string;
}[] = [
  { token: "default", swatchClass: "bg-foreground border-border" },
  { token: "red", swatchClass: "bg-rose-500 border-rose-600" },
  { token: "green", swatchClass: "bg-emerald-600 border-emerald-700" },
  { token: "blue", swatchClass: "bg-sky-600 border-sky-700" },
  { token: "muted", swatchClass: "bg-muted-foreground border-muted-foreground" },
];

export function BotSpreadsheetSheetTabs({
  sheets,
  activeSheetIndex,
  rowCount,
  columnCount,
  canManage,
  busy,
  onSelectSheet,
  onAddSheet,
  onRenameSheet,
  onDeleteSheet,
}: {
  readonly sheets: readonly WorksheetModel[];
  readonly activeSheetIndex: number;
  readonly rowCount: number;
  readonly columnCount: number;
  readonly canManage: boolean;
  readonly busy: boolean;
  readonly onSelectSheet: (index: number) => void;
  readonly onAddSheet: () => void;
  readonly onRenameSheet: (index: number, nextName: string) => boolean;
  readonly onDeleteSheet: (index: number) => void;
}) {
  const gt = useGT();
  const [renamingIndex, setRenamingIndex] = useState<number | null>(null);
  const [renameDraft, setRenameDraft] = useState("");

  const startRename = (index: number, currentName: string) => {
    if (!canManage || busy) return;
    setRenamingIndex(index);
    setRenameDraft(currentName);
  };

  const commitRename = () => {
    if (renamingIndex === null) return;
    const ok = onRenameSheet(renamingIndex, renameDraft);
    if (ok) {
      setRenamingIndex(null);
      setRenameDraft("");
    }
  };

  return (
    <div className="flex flex-wrap items-center gap-1">
      {sheets.map((sheet, index) => {
        const isActive = index === activeSheetIndex;
        if (renamingIndex === index) {
          return (
            <div key={sheet.id} className="flex items-center gap-1">
              <div className="w-32">
                <Input
                  size="sm"
                  autoFocus
                  aria-label={gt`Worksheet name`}
                  value={renameDraft}
                  onChange={(event) => setRenameDraft(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      commitRename();
                    } else if (event.key === "Escape") {
                      event.preventDefault();
                      setRenamingIndex(null);
                    }
                  }}
                />
              </div>
              <Button
                size="icon-xs"
                variant="secondary"
                aria-label={gt`Confirm rename`}
                onClick={commitRename}
              >
                <CheckIcon className="size-3" aria-hidden />
              </Button>
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label={gt`Cancel rename`}
                onClick={() => setRenamingIndex(null)}
              >
                <XIcon className="size-3" aria-hidden />
              </Button>
            </div>
          );
        }

        return (
          <div
            key={sheet.id}
            className={`inline-flex items-center rounded-md border ${
              isActive ? "border-border bg-secondary/70" : "border-transparent"
            }`}
          >
            <Button
              size="xs"
              variant={isActive ? "secondary" : "ghost"}
              disabled={busy}
              onClick={() => onSelectSheet(index)}
              onDoubleClick={() => startRename(index, sheet.name)}
            >
              {sheet.name}
            </Button>
            {isActive && canManage ? (
              <div className="flex items-center pr-0.5">
                <Button
                  size="icon-micro"
                  variant="ghost"
                  disabled={busy}
                  aria-label={gt`Rename worksheet ${{ sheet: sheet.name }}`}
                  onClick={() => startRename(index, sheet.name)}
                >
                  <PencilIcon className="size-2.5" aria-hidden />
                </Button>
                {sheets.length > 1 ? (
                  <Button
                    size="icon-micro"
                    variant="ghost"
                    disabled={busy}
                    aria-label={gt`Delete worksheet ${{ sheet: sheet.name }}`}
                    onClick={() => onDeleteSheet(index)}
                  >
                    <XIcon className="size-2.5" aria-hidden />
                  </Button>
                ) : null}
              </div>
            ) : null}
          </div>
        );
      })}

      {canManage ? (
        <Button
          size="icon-xs"
          variant="outline"
          disabled={busy}
          aria-label={gt`Add worksheet`}
          title={gt`Add worksheet`}
          onClick={onAddSheet}
        >
          <PlusIcon className="size-3" aria-hidden />
        </Button>
      ) : null}

      <Badge size="sm" variant="outline">
        <T>
          <Var>{rowCount}</Var> rows × <Var>{columnCount}</Var> cols
        </T>
      </Badge>
    </div>
  );
}

export function BotSpreadsheetToolbar({
  canManage,
  busy,
  isServerBacked,
  canRenderStyledCanvas,
  showingStyledCanvas,
  canUndoAction,
  canRedoAction,
  dirtyCount,
  hasUnsavedChanges,
  selectedCell,
  selectedRange,
  activeStyle,
  selectionHasMerge,
  freeze,
  filterRowOpen,
  activeFilterCount,
  onSetViewMode,
  onUndo,
  onRedo,
  onStylePatch,
  onMergeToggle,
  onSetFreeze,
  onSortActiveColumn,
  onToggleFilterRow,
  onClearFilters,
  onAddRow,
  onInsertRowAbove,
  onInsertColumn,
  onCopyRange,
  onReload,
  onImportCsvClick,
  onExportCsv,
  onDiscard,
  onSave,
}: {
  readonly canManage: boolean;
  readonly busy: boolean;
  readonly isServerBacked: boolean;
  readonly canRenderStyledCanvas: boolean;
  readonly showingStyledCanvas: boolean;
  readonly canUndoAction: boolean;
  readonly canRedoAction: boolean;
  readonly dirtyCount: number;
  readonly hasUnsavedChanges: boolean;
  readonly selectedCell: CellCoord | null;
  readonly selectedRange: CellRange | null;
  readonly activeStyle: CellStyle;
  readonly selectionHasMerge: boolean;
  readonly freeze: FreezePanes;
  readonly filterRowOpen: boolean;
  readonly activeFilterCount: number;
  readonly onSetViewMode: (mode: "styled" | "grid") => void;
  readonly onUndo: () => void;
  readonly onRedo: () => void;
  readonly onStylePatch: (patch: Partial<CellStyle>) => void;
  readonly onMergeToggle: () => void;
  readonly onSetFreeze: (next: FreezePanes) => void;
  readonly onSortActiveColumn: (direction: "asc" | "desc") => void;
  readonly onToggleFilterRow: () => void;
  readonly onClearFilters: () => void;
  readonly onAddRow: () => void;
  readonly onInsertRowAbove: () => void;
  readonly onInsertColumn: () => void;
  readonly onCopyRange: () => void;
  readonly onReload: () => void;
  readonly onImportCsvClick: () => void;
  readonly onExportCsv: () => void;
  readonly onDiscard: () => void;
  readonly onSave: () => void;
}) {
  const gt = useGT();
  const canMergeRange =
    selectedRange !== null && (!isSingleCellRange(selectedRange) || selectionHasMerge);
  const isFrozen = freeze.rows > 0 || freeze.cols > 0;
  const activeColLabel = selectedCell ? columnLetters(selectedCell.col) : "A";

  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <div className="flex flex-wrap items-center gap-1">
          {canManage ? (
            <>
              <Button
                size="icon-xs"
                variant="outline"
                disabled={busy || !canUndoAction}
                aria-label={gt`Undo`}
                title={gt`Undo (Cmd/Ctrl+Z)`}
                onClick={onUndo}
              >
                <Undo2Icon className="size-3" aria-hidden />
              </Button>
              <Button
                size="icon-xs"
                variant="outline"
                disabled={busy || !canRedoAction}
                aria-label={gt`Redo`}
                title={gt`Redo (Shift+Cmd/Ctrl+Z or Ctrl+Y)`}
                onClick={onRedo}
              >
                <Redo2Icon className="size-3" aria-hidden />
              </Button>

              <span className="mx-0.5 h-4 w-px bg-border" aria-hidden />

              <Button
                size="icon-xs"
                variant={activeStyle.bold ? "secondary" : "outline"}
                disabled={busy || !selectedRange}
                aria-label={gt`Bold`}
                title={gt`Bold`}
                aria-pressed={Boolean(activeStyle.bold)}
                onClick={() => onStylePatch({ bold: !activeStyle.bold })}
              >
                <BoldIcon className="size-3" aria-hidden />
              </Button>
              <Button
                size="icon-xs"
                variant={activeStyle.italic ? "secondary" : "outline"}
                disabled={busy || !selectedRange}
                aria-label={gt`Italic`}
                title={gt`Italic`}
                aria-pressed={Boolean(activeStyle.italic)}
                onClick={() => onStylePatch({ italic: !activeStyle.italic })}
              >
                <ItalicIcon className="size-3" aria-hidden />
              </Button>
              <Button
                size="icon-xs"
                variant={(activeStyle.align ?? "left") === "left" ? "secondary" : "outline"}
                disabled={busy || !selectedRange}
                aria-label={gt`Align left`}
                title={gt`Align left`}
                onClick={() => onStylePatch({ align: "left" })}
              >
                <AlignLeftIcon className="size-3" aria-hidden />
              </Button>
              <Button
                size="icon-xs"
                variant={activeStyle.align === "center" ? "secondary" : "outline"}
                disabled={busy || !selectedRange}
                aria-label={gt`Align center`}
                title={gt`Align center`}
                onClick={() => onStylePatch({ align: "center" })}
              >
                <AlignCenterIcon className="size-3" aria-hidden />
              </Button>
              <Button
                size="icon-xs"
                variant={activeStyle.align === "right" ? "secondary" : "outline"}
                disabled={busy || !selectedRange}
                aria-label={gt`Align right`}
                title={gt`Align right`}
                onClick={() => onStylePatch({ align: "right" })}
              >
                <AlignRightIcon className="size-3" aria-hidden />
              </Button>

              <Popover>
                <PopoverTrigger
                  render={
                    <Button
                      size="icon-xs"
                      variant={activeStyle.bg || activeStyle.color ? "secondary" : "outline"}
                      disabled={busy || !selectedRange}
                      aria-label={gt`Cell colors`}
                      title={gt`Cell colors`}
                    />
                  }
                >
                  <HighlighterIcon className="size-3" aria-hidden />
                </PopoverTrigger>
                <PopoverPopup side="bottom" align="start" padding="compact" width="auto">
                  <div className="space-y-2 text-xs">
                    <div className="space-y-1">
                      <p className="text-2xs font-medium text-muted-foreground">
                        <T>Fill color</T>
                      </p>
                      <div className="flex items-center gap-1">
                        {BG_SWATCHES.map((swatch) => (
                          <button
                            key={swatch.token}
                            type="button"
                            aria-label={gt`Fill ${{ color: swatch.token }}`}
                            onClick={() => onStylePatch({ bg: swatch.token })}
                            className={`size-5 rounded border ${swatch.swatchClass} ${
                              (activeStyle.bg ?? "none") === swatch.token
                                ? "ring-2 ring-primary ring-offset-1"
                                : ""
                            }`}
                          />
                        ))}
                      </div>
                    </div>
                    <div className="space-y-1">
                      <p className="text-2xs font-medium text-muted-foreground">
                        <T>Text color</T>
                      </p>
                      <div className="flex items-center gap-1">
                        {TEXT_SWATCHES.map((swatch) => (
                          <button
                            key={swatch.token}
                            type="button"
                            aria-label={gt`Text ${{ color: swatch.token }}`}
                            onClick={() => onStylePatch({ color: swatch.token })}
                            className={`size-5 rounded-full border ${swatch.swatchClass} ${
                              (activeStyle.color ?? "default") === swatch.token
                                ? "ring-2 ring-primary ring-offset-1"
                                : ""
                            }`}
                          />
                        ))}
                      </div>
                    </div>
                  </div>
                </PopoverPopup>
              </Popover>

              <span className="mx-0.5 h-4 w-px bg-border" aria-hidden />

              <Button
                size="xs"
                variant={selectionHasMerge ? "secondary" : "outline"}
                disabled={busy || !canMergeRange}
                onClick={onMergeToggle}
              >
                {selectionHasMerge ? (
                  <>
                    <TableCellsSplitIcon className="size-3" aria-hidden />
                    <T>Unmerge</T>
                  </>
                ) : (
                  <>
                    <TableCellsMergeIcon className="size-3" aria-hidden />
                    <T>Merge</T>
                  </>
                )}
              </Button>
            </>
          ) : null}

          <Popover>
            <PopoverTrigger
              render={
                <Button size="xs" variant={isFrozen ? "secondary" : "outline"} disabled={busy} />
              }
            >
              <SnowflakeIcon className="size-3" aria-hidden />
              {isFrozen ? (
                <T>
                  Freeze (<Var>{freeze.rows}</Var>R·<Var>{freeze.cols}</Var>C)
                </T>
              ) : (
                <T>Freeze</T>
              )}
            </PopoverTrigger>
            <PopoverPopup side="bottom" align="start" padding="compact" width="sm">
              <div className="space-y-2 text-xs">
                <p className="font-medium text-foreground">
                  <T>Freeze panes</T>
                </p>
                <div className="flex flex-wrap gap-1">
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={() => onSetFreeze({ rows: 1, cols: freeze.cols })}
                  >
                    <T>Top row</T>
                  </Button>
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={() => onSetFreeze({ rows: freeze.rows, cols: 1 })}
                  >
                    <T>First col</T>
                  </Button>
                  {selectedCell && (selectedCell.row > 0 || selectedCell.col > 0) ? (
                    <Button
                      size="xs"
                      variant="outline"
                      onClick={() =>
                        onSetFreeze({ rows: selectedCell.row, cols: selectedCell.col })
                      }
                    >
                      <T>Up to active cell</T>
                    </Button>
                  ) : null}
                  {isFrozen ? (
                    <Button
                      size="xs"
                      variant="ghost"
                      onClick={() => onSetFreeze({ rows: 0, cols: 0 })}
                    >
                      <T>Unfreeze</T>
                    </Button>
                  ) : null}
                </div>
                <div className="flex items-center justify-between gap-2 pt-1">
                  <span className="text-muted-foreground">
                    <T>Frozen rows</T>
                  </span>
                  <div className="flex items-center gap-1">
                    <Button
                      size="icon-xs"
                      variant="outline"
                      disabled={freeze.rows <= 0}
                      aria-label={gt`Decrease frozen rows`}
                      onClick={() =>
                        onSetFreeze({ rows: Math.max(0, freeze.rows - 1), cols: freeze.cols })
                      }
                    >
                      -
                    </Button>
                    <span className="w-6 text-center font-mono tabular-nums">{freeze.rows}</span>
                    <Button
                      size="icon-xs"
                      variant="outline"
                      aria-label={gt`Increase frozen rows`}
                      onClick={() => onSetFreeze({ rows: freeze.rows + 1, cols: freeze.cols })}
                    >
                      +
                    </Button>
                  </div>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-muted-foreground">
                    <T>Frozen columns</T>
                  </span>
                  <div className="flex items-center gap-1">
                    <Button
                      size="icon-xs"
                      variant="outline"
                      disabled={freeze.cols <= 0}
                      aria-label={gt`Decrease frozen columns`}
                      onClick={() =>
                        onSetFreeze({ rows: freeze.rows, cols: Math.max(0, freeze.cols - 1) })
                      }
                    >
                      -
                    </Button>
                    <span className="w-6 text-center font-mono tabular-nums">{freeze.cols}</span>
                    <Button
                      size="icon-xs"
                      variant="outline"
                      aria-label={gt`Increase frozen columns`}
                      onClick={() => onSetFreeze({ rows: freeze.rows, cols: freeze.cols + 1 })}
                    >
                      +
                    </Button>
                  </div>
                </div>
              </div>
            </PopoverPopup>
          </Popover>

          {canManage ? (
            <>
              <Button
                size="xs"
                variant="outline"
                disabled={busy || !selectedCell}
                title={gt`Sort column ${{ col: activeColLabel }} ascending`}
                onClick={() => onSortActiveColumn("asc")}
              >
                <ArrowUpIcon className="size-3" aria-hidden />
                <T>Sort A–Z</T>
              </Button>
              <Button
                size="xs"
                variant="outline"
                disabled={busy || !selectedCell}
                title={gt`Sort column ${{ col: activeColLabel }} descending`}
                onClick={() => onSortActiveColumn("desc")}
              >
                <ArrowDownIcon className="size-3" aria-hidden />
                <T>Sort Z–A</T>
              </Button>
            </>
          ) : null}

          <Button
            size="xs"
            variant={filterRowOpen || activeFilterCount > 0 ? "secondary" : "outline"}
            disabled={busy}
            onClick={onToggleFilterRow}
          >
            <FilterIcon className="size-3" aria-hidden />
            {activeFilterCount > 0 ? (
              <T>
                Filter (<Var>{activeFilterCount}</Var>)
              </T>
            ) : (
              <T>Filter</T>
            )}
          </Button>
          {activeFilterCount > 0 ? (
            <Button size="xs" variant="ghost" disabled={busy} onClick={onClearFilters}>
              <FilterXIcon className="size-3" aria-hidden />
              <T>Clear</T>
            </Button>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-1">
          {canRenderStyledCanvas ? (
            <ToggleGroup
              aria-label={gt`Spreadsheet view mode`}
              size="sm"
              value={[showingStyledCanvas ? "styled" : "grid"]}
              onValueChange={(next) => {
                const value = next[0];
                if (value === "styled" || value === "grid") {
                  onSetViewMode(value);
                }
              }}
            >
              <Toggle value="styled" disabled={hasUnsavedChanges}>
                <Table2Icon className="size-3" aria-hidden />
                <T>Styled</T>
              </Toggle>
              <Toggle value="grid">
                <Grid3X3Icon className="size-3" aria-hidden />
                <T>Grid</T>
              </Toggle>
            </ToggleGroup>
          ) : null}

          {canManage ? (
            <Button size="xs" variant="outline" disabled={busy} onClick={onImportCsvClick}>
              <UploadIcon className="size-3" aria-hidden />
              <T>Import CSV</T>
            </Button>
          ) : null}
          <Button size="xs" variant="outline" disabled={busy} onClick={onExportCsv}>
            <DownloadIcon className="size-3" aria-hidden />
            <T>Export CSV</T>
          </Button>

          {selectedRange ? (
            <Button size="xs" variant="outline" disabled={busy} onClick={onCopyRange}>
              <CopyIcon className="size-3" aria-hidden />
              <T>Copy</T>
            </Button>
          ) : null}
          {isServerBacked ? (
            <Button size="xs" variant="outline" disabled={busy} onClick={onReload}>
              <RefreshCwIcon className="size-3" aria-hidden />
              <T>Reload</T>
            </Button>
          ) : null}
          {canManage ? (
            <>
              <Button size="xs" variant="outline" disabled={busy} onClick={onAddRow}>
                <Rows3Icon className="size-3" aria-hidden />
                <T>Add row</T>
              </Button>
              {selectedCell ? (
                <Button size="xs" variant="outline" disabled={busy} onClick={onInsertRowAbove}>
                  <PlusIcon className="size-3" aria-hidden />
                  <T>Row above</T>
                </Button>
              ) : null}
              <Button size="xs" variant="outline" disabled={busy} onClick={onInsertColumn}>
                <Columns3Icon className="size-3" aria-hidden />
                <T>Add col</T>
              </Button>
              {hasUnsavedChanges && isServerBacked ? (
                <>
                  <Button size="xs" variant="ghost" disabled={busy} onClick={onDiscard}>
                    <RotateCcwIcon className="size-3" aria-hidden />
                    <T>Discard</T>
                  </Button>
                  <Button size="xs" disabled={busy} onClick={onSave}>
                    <SaveIcon className="size-3" aria-hidden />
                    {dirtyCount > 0 ? (
                      <T>
                        Save (<Var>{dirtyCount}</Var>)
                      </T>
                    ) : (
                      <T>Save</T>
                    )}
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
    </div>
  );
}
