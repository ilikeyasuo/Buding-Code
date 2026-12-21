import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type {
  EnvironmentId,
  OpenBotSpreadsheetCellEdit,
  OpenBotSpreadsheetFile,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  Columns3Icon,
  FileSpreadsheetIcon,
  FolderOpenIcon,
  FunctionSquareIcon,
  PlusIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  Rows3Icon,
  SaveIcon,
  Trash2Icon,
} from "lucide-react";
import { useEffect, useState } from "react";

import { requestConfirmDialog } from "../../confirmDialog";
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

export function BotSpreadsheetEditorPanel({
  environmentId,
  initialFile = null,
  label = null,
}: {
  readonly environmentId: EnvironmentId;
  readonly initialFile?: OpenBotSpreadsheetFile | null;
  readonly label?: string | null;
}) {
  const gt = useGT();
  const messages = useMessages();
  const botsResult = useAtomValue(serverEnvironment.openbotBotsLive({ environmentId, input: {} }));
  const canManage = useAtomValue(
    serverEnvironment.openbotSpreadsheetAction.permissionAtom(environmentId),
  );
  const runAction = useAtomCommand(serverEnvironment.openbotSpreadsheetAction, {
    reportFailure: false,
  });

  const bots = AsyncResult.getOrElse(botsResult, () => null)?.bots ?? [];

  const [sourceKind, setSourceKind] = useState<"shared" | "workspace">(
    initialFile?.kind ?? "shared",
  );
  const [selectedAgentId, setSelectedAgentId] = useState<string>(
    initialFile?.kind === "workspace" ? initialFile.agentId : "",
  );
  const [filePath, setFilePath] = useState<string>(initialFile?.path ?? "");
  const [loaded, setLoaded] = useState<LoadedSheetState | null>(null);
  const [busy, setBusy] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [selectedCell, setSelectedCell] = useState<{
    readonly row: number;
    readonly col: number;
  } | null>(null);
  const [dirtyEdits, setDirtyEdits] = useState<
    Readonly<Record<string, OpenBotSpreadsheetCellEdit>>
  >({});
  const [rowPage, setRowPage] = useState(0);
  const [colPage, setColPage] = useState(0);

  const effectiveAgentId = selectedAgentId || bots[0]?.id || "";
  const dirtyList = Object.values(dirtyEdits);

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
      setRowPage(0);
      setColPage(0);
      setSelectedCell({ row: 0, col: 0 });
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
        setRowPage(0);
        setColPage(0);
        setSelectedCell({ row: 0, col: 0 });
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

  const handleOpenPath = () => {
    const trimmed = filePath.trim();
    if (!trimmed) return;
    if (sourceKind === "workspace") {
      if (!effectiveAgentId) return;
      void loadSheet({ kind: "workspace", agentId: effectiveAgentId, path: trimmed });
      return;
    }
    void loadSheet({ kind: "shared", path: trimmed });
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
  const selectedFormula =
    selectedAddress && loaded ? (loaded.formulas[selectedAddress] ?? null) : null;
  const selectedEvaluatedValue =
    selectedCell && loaded ? (loaded.rows[selectedCell.row]?.[selectedCell.col] ?? "") : "";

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
                handleOpenPath();
              }
            }}
          />
        </div>

        <Button
          size="xs"
          disabled={busy || !filePath.trim() || (sourceKind === "workspace" && !effectiveAgentId)}
          onClick={handleOpenPath}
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
                  onClick={() => void loadSheet(loaded.file, name)}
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
              <Button
                size="xs"
                variant="outline"
                disabled={busy}
                onClick={() => void loadSheet(loaded.file, loaded.sheet)}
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
              <span className="inline-flex w-14 shrink-0 items-center gap-1 font-mono font-semibold text-foreground">
                <FunctionSquareIcon className="size-3.5 text-muted-foreground" aria-hidden />
                {selectedAddress}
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
              {selectedFormula ? (
                <Badge size="sm" variant="info" title={selectedFormula}>
                  <T>
                    Result: <Var>{selectedEvaluatedValue}</Var>
                  </T>
                </Badge>
              ) : null}
            </div>
          ) : null}

          <div className="max-h-96 overflow-auto rounded-lg border">
            <table className="w-full border-collapse text-xs">
              <thead className="sticky top-0 z-10 bg-muted/80">
                <tr>
                  <th className="w-10 border-e border-b border-border px-2 py-1 text-center font-mono text-2xs text-muted-foreground">
                    #
                  </th>
                  {columnDescriptors.map((col) => (
                    <th
                      key={col.letter}
                      className="min-w-28 border-e border-b border-border px-2 py-1 text-start font-mono text-2xs text-muted-foreground"
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span>{col.letter}</span>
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
                  ))}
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
                  rowDescriptors.map(({ index: rowIndex, rowKey }) => (
                    <tr key={rowKey} className="hover:bg-muted/20">
                      <td className="border-e border-b border-border bg-muted/30 px-2 py-1 text-center font-mono text-2xs text-muted-foreground">
                        {rowIndex + 1}
                      </td>
                      {columnDescriptors.map(({ index: colIndex, letter }) => {
                        const isSelected =
                          selectedCell?.row === rowIndex && selectedCell?.col === colIndex;
                        const isDirty = dirtyEdits[editMapKey(rowIndex, colIndex)] !== undefined;
                        const hasFormula =
                          loaded.formulas[cellAddressKey(rowIndex, colIndex)] !== undefined;
                        return (
                          <td
                            key={`${rowKey}:${letter}`}
                            className={`border-e border-b border-border p-0 ${
                              isSelected ? "ring-2 ring-inset ring-primary" : ""
                            } ${isDirty ? "bg-warning/10" : hasFormula ? "bg-info/5" : ""}`}
                          >
                            <input
                              type="text"
                              readOnly={!canManage || busy}
                              aria-label={gt`Cell ${{ cell: cellAddressKey(rowIndex, colIndex) }}`}
                              value={
                                isSelected
                                  ? displayCellInput(rowIndex, colIndex)
                                  : displayCellValue(rowIndex, colIndex)
                              }
                              onFocus={() => setSelectedCell({ row: rowIndex, col: colIndex })}
                              onChange={(event) =>
                                setCellDraft(rowIndex, colIndex, event.target.value)
                              }
                              className="w-full bg-transparent px-2 py-1 text-xs text-foreground outline-none"
                            />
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
                  ))
                )}
              </tbody>
            </table>
          </div>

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
                onClick={() =>
                  void loadSheet(loaded.file, loaded.sheet, {
                    maxRows: Math.min(MAX_CONTRACT_ROWS, loaded.loadedMaxRows + 500),
                    maxColumns: Math.min(MAX_CONTRACT_COLS, loaded.loadedMaxColumns + 50),
                  })
                }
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
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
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
              />
            ))}
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" onClick={close}>
            <T>Close</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
