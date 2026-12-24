import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  OpenBotSpreadsheetAction,
  OpenBotSpreadsheetFile,
  OpenBotSpreadsheetResult,
} from "@t3tools/contracts/openbotSpreadsheet";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg } from "gt-i18n";
import { ScrollView, ScrollViewContent, Text, TextInput, View } from "nitro-ui-renderer";
import { useEffect, useState } from "react";

import { useMessages } from "../../i18n/messages.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { Button } from "../../ui/Button.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { confirmAlert } from "../../ui/uikit.ts";
import { reportOpenBotFailure } from "./openbotHelpers.ts";

type SheetData = Extract<OpenBotSpreadsheetResult, { readonly _tag: "sheet" }>;

function columnLetter(index: number): string {
  let n = index;
  let result = "";
  while (n >= 0) {
    result = String.fromCharCode((n % 26) + 65) + result;
    n = Math.floor(n / 26) - 1;
  }
  return result;
}

export function BotSpreadsheet({
  environmentId,
  initialFile,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly initialFile?: OpenBotSpreadsheetFile | null;
  readonly onClose?: () => void;
}) {
  const m = useMessages();
  const theme = useTheme();
  const botsResult = useAtomValue(serverEnvironment.openbotBotsLive({ environmentId, input: {} }));
  const canManage = useAtomValue(
    serverEnvironment.openbotSpreadsheetAction.permissionAtom(environmentId),
  );
  const bots = AsyncResult.getOrElse(botsResult, () => null)?.bots ?? [];

  const [fileKind, setFileKind] = useState<"shared" | "workspace">(initialFile?.kind ?? "shared");
  const [agentId, setAgentId] = useState<string>(
    initialFile?.kind === "workspace" ? initialFile.agentId : (bots[0]?.id ?? ""),
  );
  const [filePath, setFilePath] = useState<string>(initialFile?.path ?? "");
  const [activeFile, setActiveFile] = useState<OpenBotSpreadsheetFile | null>(initialFile ?? null);
  const [sheetData, setSheetData] = useState<SheetData | null>(null);
  const [busy, setBusy] = useState(false);

  // Selected cell editor state
  const [selectedCell, setSelectedCell] = useState<{
    readonly row: number;
    readonly column: number;
    readonly formula: boolean;
  } | null>(null);
  const [cellInput, setCellInput] = useState("");
  const [cellRev, setCellRev] = useState(0);

  // Add row state
  const [addingRow, setAddingRow] = useState(false);
  const [newRowValues, setNewRowValues] = useState("");
  const [newRowAt, setNewRowAt] = useState("");
  const [rowRev, setRowRev] = useState(0);

  // Add column state
  const [addingColumn, setAddingColumn] = useState(false);
  const [newColValues, setNewColValues] = useState("");
  const [newColAt, setNewColAt] = useState("");
  const [colRev, setColRev] = useState(0);

  const exec = async (input: OpenBotSpreadsheetAction) => {
    setBusy(true);
    const res = await runAtomCommand(appAtomRegistry, serverEnvironment.openbotSpreadsheetAction, {
      environmentId,
      input,
    });
    setBusy(false);
    if (res._tag !== "Success") {
      reportOpenBotFailure(m(msg("Spreadsheet")), res, m);
      return null;
    }
    return res.value;
  };

  const loadSheet = async (file: OpenBotSpreadsheetFile, sheet?: string) => {
    const res = await exec({
      _tag: "readSheet",
      file,
      ...(sheet ? { sheet } : {}),
      maxRows: 200,
      maxColumns: 32,
    });
    if (res && res._tag === "sheet") {
      setActiveFile(file);
      setSheetData(res);
      setSelectedCell(null);
    }
  };

  useEffect(() => {
    if (!initialFile) return;
    let active = true;
    void runAtomCommand(appAtomRegistry, serverEnvironment.openbotSpreadsheetAction, {
      environmentId,
      input: {
        _tag: "readSheet",
        file: initialFile,
        maxRows: 200,
        maxColumns: 32,
      },
    }).then((res) => {
      if (!active) return;
      if (res._tag === "Success" && res.value._tag === "sheet") {
        setActiveFile(initialFile);
        setSheetData(res.value);
        setSelectedCell(null);
      }
    });
    return () => {
      active = false;
    };
  }, [environmentId, initialFile]);

  const effectiveAgentId = agentId || bots[0]?.id || "";

  const handleOpenManual = () => {
    const trimmed = filePath.trim();
    if (!trimmed) return;
    if (fileKind === "workspace") {
      if (!effectiveAgentId) return;
      void loadSheet({ kind: "workspace", agentId: effectiveAgentId, path: trimmed });
    } else {
      void loadSheet({ kind: "shared", path: trimmed });
    }
  };

  const handleSelectCell = async (row: number, column: number) => {
    if (!activeFile || !sheetData) return;
    const res = await exec({
      _tag: "readCell",
      file: activeFile,
      sheet: sheetData.sheet,
      row,
      column,
    });
    if (res && res._tag === "cell") {
      setSelectedCell({ row, column, formula: res.formula });
      setCellInput(res.input);
      setCellRev((r) => r + 1);
    }
  };

  const handleSaveCell = async () => {
    if (!activeFile || !sheetData || !selectedCell) return;
    const res = await exec({
      _tag: "updateCells",
      file: activeFile,
      sheet: sheetData.sheet,
      edits: [{ row: selectedCell.row, column: selectedCell.column, input: cellInput }],
    });
    if (res) {
      await loadSheet(activeFile, sheetData.sheet);
    }
  };

  const handleAddRow = async () => {
    if (!activeFile || !sheetData) return;
    const values = newRowValues.split(",").map((part) => part.trim());
    const parsedAt = newRowAt.trim() ? Number.parseInt(newRowAt.trim(), 10) : NaN;
    const atRow = Number.isInteger(parsedAt) && parsedAt >= 0 ? parsedAt : undefined;
    const res = await exec({
      _tag: "addRow",
      file: activeFile,
      sheet: sheetData.sheet,
      values,
      ...(atRow !== undefined ? { atRow } : {}),
    });
    if (res) {
      setNewRowValues("");
      setNewRowAt("");
      setAddingRow(false);
      setRowRev((r) => r + 1);
      await loadSheet(activeFile, sheetData.sheet);
    }
  };

  const handleDeleteRow = async (rowIndex: number) => {
    if (!activeFile || !sheetData) return;
    const confirmed = await confirmAlert({
      title: m(msg`Delete row ${{ row: rowIndex + 1 }}?`),
      message: m(msg("This removes the row from the worksheet.")),
      confirmTitle: m(msg("Delete")),
      destructive: true,
    });
    if (!confirmed) return;
    const res = await exec({
      _tag: "deleteRow",
      file: activeFile,
      sheet: sheetData.sheet,
      row: rowIndex,
    });
    if (res) {
      await loadSheet(activeFile, sheetData.sheet);
    }
  };

  const handleAddColumn = async () => {
    if (!activeFile || !sheetData) return;
    const values = newColValues.trim() ? newColValues.split(",").map((part) => part.trim()) : [];
    const parsedAt = newColAt.trim() ? Number.parseInt(newColAt.trim(), 10) : NaN;
    const atColumn = Number.isInteger(parsedAt) && parsedAt >= 0 ? parsedAt : undefined;
    const res = await exec({
      _tag: "addColumn",
      file: activeFile,
      sheet: sheetData.sheet,
      values,
      ...(atColumn !== undefined ? { atColumn } : {}),
    });
    if (res) {
      setNewColValues("");
      setNewColAt("");
      setAddingColumn(false);
      setColRev((r) => r + 1);
      await loadSheet(activeFile, sheetData.sheet);
    }
  };

  const handleInsertColumnAt = async (atColumn: number) => {
    if (!activeFile || !sheetData) return;
    const res = await exec({
      _tag: "addColumn",
      file: activeFile,
      sheet: sheetData.sheet,
      values: [],
      atColumn,
    });
    if (res) {
      await loadSheet(activeFile, sheetData.sheet);
    }
  };

  const handleDeleteColumn = async (columnIndex: number) => {
    if (!activeFile || !sheetData) return;
    const col = columnLetter(columnIndex);
    const confirmed = await confirmAlert({
      title: m(msg`Delete column ${{ col }}?`),
      message: m(msg("This removes the column from the worksheet.")),
      confirmTitle: m(msg("Delete")),
      destructive: true,
    });
    if (!confirmed) return;
    const res = await exec({
      _tag: "deleteColumn",
      file: activeFile,
      sheet: sheetData.sheet,
      column: columnIndex,
    });
    if (res) {
      await loadSheet(activeFile, sheetData.sheet);
    }
  };

  const maxCols = sheetData
    ? Math.max(sheetData.columnCount, ...sheetData.rows.map((r) => r.length), 1)
    : 0;
  const colIndices = Array.from({ length: Math.min(maxCols, 32) }, (_, index) => index);

  return (
    <View layout={{ gap: 10, padding: 10 }} style={{ background: theme.subtle, cornerRadius: 10 }}>
      <View
        layout={{
          flexDirection: "row",
          justifyContent: "space-between",
          alignItems: "center",
          gap: 8,
        }}
      >
        <Text color={theme.foreground} fontSize={14} fontWeight="semibold">
          {m(msg("Spreadsheet editor"))}
        </Text>
        {onClose ? (
          <Button compact tone="secondary" label={m(msg("Close"))} onPress={onClose} />
        ) : null}
      </View>

      <View layout={{ gap: 6 }}>
        <View layout={{ flexDirection: "row", gap: 6 }}>
          <Button
            compact
            tone={fileKind === "shared" ? "primary" : "secondary"}
            label={m(msg("Shared"))}
            onPress={() => setFileKind("shared")}
          />
          <Button
            compact
            tone={fileKind === "workspace" ? "primary" : "secondary"}
            label={m(msg("Bot workspace"))}
            onPress={() => setFileKind("workspace")}
          />
        </View>
        {fileKind === "workspace" && bots.length > 0 ? (
          <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
            {bots.map((bot) => (
              <Button
                key={bot.id}
                compact
                tone={effectiveAgentId === bot.id ? "primary" : "secondary"}
                label={bot.name}
                onPress={() => setAgentId(bot.id)}
              />
            ))}
          </View>
        ) : null}
        <View layout={{ flexDirection: "row", gap: 6, alignItems: "center" }}>
          <TextInput
            defaultValue={filePath}
            placeholder={m(msg("Relative path (e.g. reports/budget.xlsx)"))}
            onTextChanged={(e) => setFilePath(e.text)}
            layout={{ flex: 1, minHeight: 34 }}
          />
          <Button
            compact
            tone="primary"
            disabled={busy || !filePath.trim() || (fileKind === "workspace" && !effectiveAgentId)}
            label={m(msg("Open"))}
            onPress={handleOpenManual}
          />
        </View>
      </View>

      {sheetData && activeFile ? (
        <View layout={{ gap: 8 }}>
          <View
            layout={{
              flexDirection: "row",
              justifyContent: "space-between",
              alignItems: "center",
              gap: 8,
            }}
          >
            <Text color={theme.secondary} fontSize={12}>
              {`${activeFile.path} · ${sheetData.rowCount}×${sheetData.columnCount}`}
            </Text>
            {canManage ? (
              <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                <Button
                  compact
                  tone="secondary"
                  disabled={busy}
                  label={addingRow ? m(msg("Cancel")) : m(msg("Add row"))}
                  onPress={() => {
                    setAddingRow((prev) => !prev);
                    setAddingColumn(false);
                  }}
                />
                <Button
                  compact
                  tone="secondary"
                  disabled={busy}
                  label={addingColumn ? m(msg("Cancel")) : m(msg("Add column"))}
                  onPress={() => {
                    setAddingColumn((prev) => !prev);
                    setAddingRow(false);
                  }}
                />
              </View>
            ) : null}
          </View>

          {sheetData.sheetNames.length > 1 ? (
            <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
              {sheetData.sheetNames.map((name) => (
                <Button
                  key={name}
                  compact
                  tone={sheetData.sheet === name ? "primary" : "secondary"}
                  disabled={busy}
                  label={name}
                  onPress={() => void loadSheet(activeFile, name)}
                />
              ))}
            </View>
          ) : null}

          {addingRow && canManage ? (
            <View
              key={`add-row-${rowRev}`}
              layout={{ gap: 6, padding: 8 }}
              style={{ background: theme.screen, cornerRadius: 8 }}
            >
              <TextInput
                defaultValue={newRowValues}
                placeholder={m(msg("Comma-separated values (e.g. A, B, =SUM(A1:A2))"))}
                onTextChanged={(e) => setNewRowValues(e.text)}
                layout={{ minHeight: 34 }}
              />
              <TextInput
                defaultValue={newRowAt}
                placeholder={m(msg("Insert at 0-based row (blank = append)"))}
                onTextChanged={(e) => setNewRowAt(e.text)}
                layout={{ minHeight: 34 }}
              />
              <Button
                compact
                tone="primary"
                disabled={busy}
                label={m(msg("Insert row"))}
                onPress={() => void handleAddRow()}
              />
            </View>
          ) : null}

          {addingColumn && canManage ? (
            <View
              key={`add-col-${colRev}`}
              layout={{ gap: 6, padding: 8 }}
              style={{ background: theme.screen, cornerRadius: 8 }}
            >
              <TextInput
                defaultValue={newColValues}
                placeholder={m(msg("Comma-separated values (blank = empty column)"))}
                onTextChanged={(e) => setNewColValues(e.text)}
                layout={{ minHeight: 34 }}
              />
              <TextInput
                defaultValue={newColAt}
                placeholder={m(msg("Insert at 0-based column (blank = append)"))}
                onTextChanged={(e) => setNewColAt(e.text)}
                layout={{ minHeight: 34 }}
              />
              <Button
                compact
                tone="primary"
                disabled={busy}
                label={m(msg("Insert column"))}
                onPress={() => void handleAddColumn()}
              />
            </View>
          ) : null}

          {selectedCell ? (
            <View
              key={`cell-${selectedCell.row}-${selectedCell.column}-${cellRev}`}
              layout={{ gap: 6, padding: 8 }}
              style={{ background: theme.screen, cornerRadius: 8 }}
            >
              <Text color={theme.foreground} fontSize={12} fontWeight="semibold">
                {`${columnLetter(selectedCell.column)}${selectedCell.row + 1}${selectedCell.formula ? ` (${m(msg("formula"))})` : ""}`}
              </Text>
              <TextInput
                defaultValue={cellInput}
                placeholder={m(msg("Value or =formula"))}
                onTextChanged={(e) => setCellInput(e.text)}
                layout={{ minHeight: 34 }}
              />
              <View layout={{ flexDirection: "row", gap: 6 }}>
                {canManage ? (
                  <Button
                    compact
                    tone="primary"
                    disabled={busy}
                    label={m(msg("Save cell"))}
                    onPress={() => void handleSaveCell()}
                  />
                ) : null}
                <Button
                  compact
                  tone="secondary"
                  label={m(msg("Cancel"))}
                  onPress={() => setSelectedCell(null)}
                />
              </View>
            </View>
          ) : null}

          <ScrollView layout={{ flex: undefined, maxHeight: 340 }}>
            <ScrollViewContent layout={{ gap: 4 }}>
              <View layout={{ flexDirection: "row", gap: 4 }}>
                <View layout={{ width: 42, padding: 4 }}>
                  <Text color={theme.secondary} fontSize={11} fontWeight="semibold">
                    #
                  </Text>
                </View>
                {colIndices.map((col) => (
                  <View
                    key={`hdr-${col}`}
                    layout={{
                      width: 96,
                      padding: 4,
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 2,
                    }}
                  >
                    <Text color={theme.secondary} fontSize={11} fontWeight="semibold">
                      {columnLetter(col)}
                    </Text>
                    {canManage ? (
                      <View layout={{ flexDirection: "row", gap: 2 }}>
                        <Button
                          compact
                          tone="secondary"
                          disabled={busy}
                          label="+"
                          onPress={() => void handleInsertColumnAt(col)}
                        />
                        {sheetData.columnCount > 1 ? (
                          <Button
                            compact
                            tone="danger"
                            disabled={busy}
                            label="×"
                            onPress={() => void handleDeleteColumn(col)}
                          />
                        ) : null}
                      </View>
                    ) : null}
                  </View>
                ))}
                {canManage ? <View layout={{ width: 48 }} /> : null}
              </View>
              {sheetData.rows
                .slice(0, 60)
                .map((row, rowIndex) => ({
                  rowKey: `${sheetData.sheet}:r${rowIndex + 1}`,
                  rowIndex,
                  row,
                }))
                .map(({ rowKey, rowIndex, row }) => (
                  <View
                    key={rowKey}
                    layout={{ flexDirection: "row", alignItems: "center", gap: 4 }}
                  >
                    <View layout={{ width: 42, padding: 4 }}>
                      <Text color={theme.secondary} fontSize={11}>
                        {String(rowIndex + 1)}
                      </Text>
                    </View>
                    {colIndices.map((colIndex) => {
                      const value = row[colIndex] ?? "";
                      const isSelected =
                        selectedCell?.row === rowIndex && selectedCell?.column === colIndex;
                      return (
                        <Pressable
                          key={`${rowKey}:c${colIndex + 1}`}
                          onPress={() => void handleSelectCell(rowIndex, colIndex)}
                        >
                          <View
                            layout={{
                              width: 96,
                              minHeight: 28,
                              padding: 4,
                              justifyContent: "center",
                            }}
                            style={{
                              background: isSelected ? theme.primary : theme.screen,
                              cornerRadius: 6,
                            }}
                          >
                            <Text
                              color={isSelected ? theme.primaryForeground : theme.foreground}
                              fontSize={12}
                              numberOfLines={1}
                            >
                              {value || " "}
                            </Text>
                          </View>
                        </Pressable>
                      );
                    })}
                    {canManage ? (
                      <Button
                        compact
                        tone="danger"
                        disabled={busy}
                        label="×"
                        onPress={() => void handleDeleteRow(rowIndex)}
                      />
                    ) : null}
                  </View>
                ))}
            </ScrollViewContent>
          </ScrollView>
        </View>
      ) : null}
    </View>
  );
}
