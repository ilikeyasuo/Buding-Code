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
  FileSpreadsheetIcon,
  FolderOpenIcon,
  PlusIcon,
  RefreshCwIcon,
  RotateCcwIcon,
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

  const effectiveAgentId = selectedAgentId || bots[0]?.id || "";
  const dirtyList = Object.values(dirtyEdits);

  const loadSheet = async (file: OpenBotSpreadsheetFile, sheet?: string) => {
    setBusy(true);
    setErrorMessage(null);
    const result = await runAction({
      environmentId,
      input: {
        _tag: "readSheet",
        file,
        ...(sheet ? { sheet } : {}),
        maxRows: 500,
        maxColumns: 50,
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
      });
      setDirtyEdits({});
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
        maxRows: 500,
        maxColumns: 50,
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
        });
        setDirtyEdits({});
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

  const displayCellInput = (row: number, col: number): string => {
    const dirty = dirtyEdits[editMapKey(row, col)];
    if (dirty !== undefined) return dirty.input;
    if (!loaded) return "";
    const addr = cellAddressKey(row, col);
    if (loaded.formulas[addr]) return `=${loaded.formulas[addr]}`;
    return loaded.rows[row]?.[col] ?? "";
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

  const handleSaveCells = async () => {
    if (!loaded || dirtyList.length === 0) return;
    setBusy(true);
    const result = await runAction({
      environmentId,
      input: {
        _tag: "updateCells",
        file: loaded.file,
        sheet: loaded.sheet,
        edits: dirtyList,
      },
    });
    setBusy(false);
    if (result._tag === "Success" && result.value._tag === "updated") {
      toastManager.add({
        type: "success",
        title: gt`Saved ${{ count: result.value.editedCount }} cells`,
      });
      await loadSheet(loaded.file, loaded.sheet);
      return;
    }
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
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
  };

  const handleAddRow = async () => {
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
      },
    });
    setBusy(false);
    if (result._tag === "Success") {
      toastManager.add({ type: "success", title: gt`Row added` });
      await loadSheet(loaded.file, loaded.sheet);
      return;
    }
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: gt`Could not add row`,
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

  const visibleColumnCount = Math.max(1, loaded?.columnCount ?? 0);
  const columnDescriptors = Array.from({ length: visibleColumnCount }, (_, index) => ({
    index,
    letter: columnLetters(index),
  }));
  const rowDescriptors = (loaded?.rows ?? []).map((cells, index) => ({
    index,
    rowKey: `${loaded?.sheet ?? "sheet"}:row:${index + 1}`,
    cells,
  }));
  const visibleRowCount = rowDescriptors.length;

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
                    <PlusIcon className="size-3" aria-hidden />
                    <T>Add row</T>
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

          {selectedCell ? (
            <div className="flex items-center gap-2 rounded-md border border-border/70 bg-muted/20 px-2.5 py-1.5">
              <span className="w-12 shrink-0 font-mono font-semibold text-foreground">
                {cellAddressKey(selectedCell.row, selectedCell.col)}
              </span>
              <div className="min-w-0 flex-1">
                <Input
                  size="sm"
                  disabled={!canManage || busy}
                  aria-label={gt`Formula or value for cell ${{ cell: cellAddressKey(selectedCell.row, selectedCell.col) }}`}
                  value={displayCellInput(selectedCell.row, selectedCell.col)}
                  placeholder={gt`Enter value or formula (=SUM(A1:A5))`}
                  onChange={(event) =>
                    setCellDraft(selectedCell.row, selectedCell.col, event.target.value)
                  }
                />
              </div>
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
                      {col.letter}
                    </th>
                  ))}
                  {canManage ? (
                    <th className="w-10 border-b border-border px-1 py-1 text-center text-2xs text-muted-foreground" />
                  ) : null}
                </tr>
              </thead>
              <tbody>
                {visibleRowCount === 0 ? (
                  <tr>
                    <td
                      colSpan={visibleColumnCount + (canManage ? 2 : 1)}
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
                        return (
                          <td
                            key={`${rowKey}:${letter}`}
                            className={`border-e border-b border-border p-0 ${
                              isSelected ? "ring-2 ring-inset ring-primary" : ""
                            } ${isDirty ? "bg-warning/10" : ""}`}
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
