import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  OpenBotSpreadsheetAction,
  OpenBotSpreadsheetFile,
} from "@t3tools/contracts/openbotSpreadsheet";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg, useMessages } from "gt-react-native";
import { useState } from "react";
import { Pressable, ScrollView, TextInput, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSection } from "../settings/components/SettingsSection";
import { reportOpenBotFailure } from "./openbotHelpers";

function columnLabel(index: number): string {
  let n = index + 1;
  let label = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    label = String.fromCharCode(65 + rem) + label;
    n = Math.floor((n - 1) / 26);
  }
  return label;
}

interface LoadedSheet {
  readonly sheetNames: readonly string[];
  readonly sheet: string;
  readonly rowCount: number;
  readonly columnCount: number;
  readonly rows: readonly (readonly string[])[];
  readonly formulas: Readonly<Record<string, string>>;
}

export function BotSpreadsheetEditor({
  environmentId,
  initialFile,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly initialFile?: OpenBotSpreadsheetFile | null;
  readonly onClose?: () => void;
}) {
  const m = useMessages();
  const botsResult = useAtomValue(serverEnvironment.openbotBotsLive({ environmentId, input: {} }));
  const canOperate = useAtomValue(
    serverEnvironment.openbotSpreadsheetAction.permissionAtom(environmentId),
  );
  const runAction = useAtomCommand(serverEnvironment.openbotSpreadsheetAction, {
    reportFailure: false,
  });

  const bots = AsyncResult.getOrElse(botsResult, () => null)?.bots ?? [];

  const [scopeKind, setScopeKind] = useState<"shared" | "workspace">(initialFile?.kind ?? "shared");
  const [agentId, setAgentId] = useState(
    initialFile?.kind === "workspace" ? initialFile.agentId : (bots[0]?.id ?? ""),
  );
  const [filePath, setFilePath] = useState(initialFile?.path ?? "");
  const [loaded, setLoaded] = useState<LoadedSheet | null>(null);
  const [busy, setBusy] = useState(false);

  const [editingCell, setEditingCell] = useState<{
    readonly row: number;
    readonly column: number;
    readonly value: string;
  } | null>(null);
  const [newRowText, setNewRowText] = useState("");
  const [newColumnText, setNewColumnText] = useState("");

  const effectiveAgentId = agentId || bots[0]?.id || "";
  const buildFile = (): OpenBotSpreadsheetFile | null => {
    const trimmed = filePath.trim();
    if (!trimmed) return null;
    if (scopeKind === "workspace") {
      if (!effectiveAgentId) return null;
      return { kind: "workspace", agentId: effectiveAgentId, path: trimmed };
    }
    return { kind: "shared", path: trimmed };
  };

  const exec = async (input: OpenBotSpreadsheetAction) => {
    setBusy(true);
    const res = await runAction({ environmentId, input }).finally(() => setBusy(false));
    if (res._tag !== "Success") {
      reportOpenBotFailure(m(msg("Spreadsheet")), res);
      return null;
    }
    return res.value;
  };

  const loadSheet = async (sheetName?: string) => {
    const file = buildFile();
    if (!file) return;
    const res = await exec({
      _tag: "readSheet",
      file,
      ...(sheetName ? { sheet: sheetName } : {}),
      maxRows: 100,
      maxColumns: 26,
    });
    if (res && res._tag === "sheet") {
      setLoaded({
        sheetNames: res.sheetNames,
        sheet: res.sheet,
        rowCount: res.rowCount,
        columnCount: res.columnCount,
        rows: res.rows,
        formulas: res.formulas,
      });
      setEditingCell(null);
    }
  };

  const openCellEditor = async (row: number, column: number, fallbackValue: string) => {
    const file = buildFile();
    if (!file || !loaded) return;
    const res = await exec({
      _tag: "readCell",
      file,
      sheet: loaded.sheet,
      row,
      column,
    });
    const input = res && res._tag === "cell" ? res.input : fallbackValue;
    setEditingCell({ row, column, value: input });
  };

  const saveCell = async () => {
    const file = buildFile();
    if (!file || !loaded || !editingCell) return;
    const res = await exec({
      _tag: "updateCells",
      file,
      sheet: loaded.sheet,
      edits: [{ row: editingCell.row, column: editingCell.column, input: editingCell.value }],
    });
    if (res) {
      setEditingCell(null);
      await loadSheet(loaded.sheet);
    }
  };

  const handleAddRow = async () => {
    const file = buildFile();
    if (!file || !loaded) return;
    const values = newRowText.split(",").map((cell) => cell.trim());
    const res = await exec({
      _tag: "addRow",
      file,
      sheet: loaded.sheet,
      values,
    });
    if (res) {
      setNewRowText("");
      await loadSheet(loaded.sheet);
    }
  };

  const handleDeleteRow = (rowIndex: number) => {
    const file = buildFile();
    if (!file || !loaded) return;
    Dialog.confirm({
      title: m(msg`Delete row ${{ row: rowIndex + 1 }}?`),
      message: m(msg("This permanently removes the row from the spreadsheet.")),
      confirmText: m(msg("Delete")),
      destructive: true,
      onConfirm: () => {
        void exec({
          _tag: "deleteRow",
          file,
          sheet: loaded.sheet,
          row: rowIndex,
        }).then((res) => {
          if (res) void loadSheet(loaded.sheet);
        });
      },
    });
  };

  const handleAddColumn = async (atColumn?: number, fromForm = false) => {
    const file = buildFile();
    if (!file || !loaded) return;
    const values =
      fromForm && newColumnText.trim() ? newColumnText.split(",").map((cell) => cell.trim()) : [];
    const res = await exec({
      _tag: "addColumn",
      file,
      sheet: loaded.sheet,
      values,
      ...(atColumn !== undefined ? { atColumn } : {}),
    });
    if (res) {
      if (fromForm) setNewColumnText("");
      await loadSheet(loaded.sheet);
    }
  };

  const handleDeleteColumn = (columnIndex: number) => {
    const file = buildFile();
    if (!file || !loaded) return;
    const col = columnLabel(columnIndex);
    Dialog.confirm({
      title: m(msg`Delete column ${{ col }}?`),
      message: m(msg("This permanently removes the column from the spreadsheet.")),
      confirmText: m(msg("Delete")),
      destructive: true,
      onConfirm: () => {
        void exec({
          _tag: "deleteColumn",
          file,
          sheet: loaded.sheet,
          column: columnIndex,
        }).then((res) => {
          if (res) void loadSheet(loaded.sheet);
        });
      },
    });
  };

  const openColumnMenu = (columnIndex: number) => {
    if (!loaded) return;
    const col = columnLabel(columnIndex);
    void Dialog.choose(m(msg`Column ${{ col }}`), [
      {
        text: m(msg`Insert column before ${{ col }}`),
        onPress: () => void handleAddColumn(columnIndex),
      },
      {
        text: m(msg`Insert column after ${{ col }}`),
        onPress: () => void handleAddColumn(columnIndex + 1),
      },
      ...(loaded.columnCount > 1
        ? [
            {
              text: m(msg`Delete column ${{ col }}`),
              style: "destructive" as const,
              onPress: () => handleDeleteColumn(columnIndex),
            },
          ]
        : []),
    ]);
  };

  const maxCols = loaded
    ? Math.max(loaded.columnCount, ...loaded.rows.map((row) => row.length), 1)
    : 0;
  const colIndices = Array.from({ length: Math.min(maxCols, 26) }, (_, index) => index);

  const agentName = bots.find((bot) => bot.id === effectiveAgentId)?.name ?? effectiveAgentId;

  return (
    <SettingsSection title={m(msg("Spreadsheet editor"))}>
      <View className="gap-3 px-4 py-3">
        <View className="flex-row items-center justify-between gap-2">
          <Text className="text-xs text-foreground-muted">
            {m(msg("Inspect and edit .xlsx spreadsheets directly."))}
          </Text>
          {onClose ? (
            <Button size="compact" tone="text" label={m(msg("Close"))} onPress={onClose} />
          ) : null}
        </View>

        <SegmentedControl<"shared" | "workspace">
          selected={scopeKind}
          onSelect={setScopeKind}
          options={[
            { value: "shared", label: m(msg("Shared")) },
            { value: "workspace", label: m(msg("Workspace")) },
          ]}
        />

        {scopeKind === "workspace" && bots.length > 0 ? (
          <Button
            size="compact"
            tone="secondary"
            label={m(msg`Agent: ${{ name: agentName }}`)}
            onPress={() => {
              void Dialog.choose(
                m(msg("Select agent")),
                bots.map((bot) => ({
                  text: bot.name,
                  onPress: () => setAgentId(bot.id),
                })),
              );
            }}
          />
        ) : null}

        <TextInput
          value={filePath}
          onChangeText={setFilePath}
          placeholder={m(msg("Relative path (e.g. reports/budget.xlsx)"))}
          autoCapitalize="none"
          className="rounded-lg border border-border bg-background px-3 py-2 text-xs text-foreground"
        />

        <Button
          size="compact"
          tone="primary"
          label={m(msg("Load sheet"))}
          disabled={!canOperate || busy || !filePath.trim()}
          onPress={() => void loadSheet()}
        />

        {loaded ? (
          <View className="gap-3 border-t border-border-subtle pt-3">
            <View className="flex-row flex-wrap gap-1.5">
              {loaded.sheetNames.map((name) => (
                <Button
                  key={name}
                  size="compact"
                  tone={name === loaded.sheet ? "primary" : "secondary"}
                  label={name}
                  disabled={busy}
                  onPress={() => void loadSheet(name)}
                />
              ))}
            </View>

            <Text className="text-xs text-foreground-muted">
              {m(
                msg`${{ rows: loaded.rowCount }} rows × ${{ cols: loaded.columnCount }} columns · tap any cell to edit`,
              )}
            </Text>

            {editingCell ? (
              <View className="gap-2 rounded-xl border border-primary bg-subtle p-3">
                <Text className="text-xs font-medium text-foreground">
                  {m(
                    msg`Editing ${{ cell: `${columnLabel(editingCell.column)}${editingCell.row + 1}` }}`,
                  )}
                </Text>
                <TextInput
                  value={editingCell.value}
                  onChangeText={(value) =>
                    setEditingCell((prev) => (prev ? { ...prev, value } : null))
                  }
                  placeholder={m(msg("Value or =FORMULA"))}
                  autoCapitalize="none"
                  className="rounded-lg border border-border bg-background px-3 py-2 text-xs text-foreground"
                />
                <View className="flex-row gap-2">
                  <Button
                    size="compact"
                    tone="primary"
                    label={m(msg("Save cell"))}
                    disabled={!canOperate || busy}
                    onPress={() => void saveCell()}
                  />
                  <Button
                    size="compact"
                    tone="secondary"
                    label={m(msg("Cancel"))}
                    onPress={() => setEditingCell(null)}
                  />
                </View>
              </View>
            ) : null}

            <ScrollView horizontal showsHorizontalScrollIndicator>
              <View className="gap-1">
                <View className="flex-row items-center gap-1">
                  <View className="w-8 items-center justify-center rounded border border-border bg-subtle py-1.5">
                    <Text className="text-xs font-medium text-foreground-muted">#</Text>
                  </View>
                  {colIndices.map((colIndex) => {
                    const col = columnLabel(colIndex);
                    return (
                      <Pressable
                        key={`${loaded.sheet}:hdr:${col}`}
                        accessibilityRole="button"
                        accessibilityLabel={m(msg`Column ${{ col }} actions`)}
                        disabled={!canOperate || busy}
                        onPress={() => openColumnMenu(colIndex)}
                        className="min-w-24 max-w-44 items-center justify-center rounded border border-border bg-subtle px-2 py-1.5"
                      >
                        <Text className="text-xs font-medium text-foreground-muted">{col}</Text>
                      </Pressable>
                    );
                  })}
                </View>
                {loaded.rows
                  .map((rowValues, r) => ({
                    rowIndex: r,
                    rowKey: `${loaded.sheet}:r${r + 1}`,
                    cells: colIndices.map((c) => ({
                      colIndex: c,
                      cellKey: `${loaded.sheet}:${columnLabel(c)}${r + 1}`,
                      cellValue: rowValues[c] ?? "",
                    })),
                  }))
                  .map((sheetRow) => (
                    <View key={sheetRow.rowKey} className="flex-row items-center gap-1">
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={m(msg`Delete row ${{ row: sheetRow.rowIndex + 1 }}`)}
                        disabled={!canOperate || busy}
                        onLongPress={() => handleDeleteRow(sheetRow.rowIndex)}
                        onPress={() => handleDeleteRow(sheetRow.rowIndex)}
                        className="w-8 items-center justify-center rounded border border-border bg-subtle py-1.5"
                      >
                        <Text className="text-xs font-medium text-foreground-muted">
                          {sheetRow.rowIndex + 1}
                        </Text>
                      </Pressable>
                      {sheetRow.cells.map((cell) => {
                        const isSelected =
                          editingCell?.row === sheetRow.rowIndex &&
                          editingCell.column === cell.colIndex;
                        return (
                          <Pressable
                            key={cell.cellKey}
                            accessibilityRole="button"
                            disabled={!canOperate || busy}
                            onPress={() =>
                              void openCellEditor(sheetRow.rowIndex, cell.colIndex, cell.cellValue)
                            }
                            className={`min-w-24 max-w-44 rounded border px-2 py-1.5 ${
                              isSelected ? "border-primary bg-primary/10" : "border-border bg-card"
                            }`}
                          >
                            <Text numberOfLines={1} className="text-xs text-foreground">
                              {cell.cellValue || " "}
                            </Text>
                          </Pressable>
                        );
                      })}
                    </View>
                  ))}
              </View>
            </ScrollView>

            <View className="gap-2 border-t border-border-subtle pt-2">
              <TextInput
                value={newRowText}
                onChangeText={setNewRowText}
                placeholder={m(msg("Add row values (comma-separated)"))}
                className="rounded-lg border border-border bg-background px-3 py-2 text-xs text-foreground"
              />
              <Button
                size="compact"
                tone="secondary"
                label={m(msg("Add row"))}
                disabled={!canOperate || busy}
                onPress={() => void handleAddRow()}
              />
              <TextInput
                value={newColumnText}
                onChangeText={setNewColumnText}
                placeholder={m(msg("Add column values (comma-separated, optional)"))}
                className="rounded-lg border border-border bg-background px-3 py-2 text-xs text-foreground"
              />
              <Button
                size="compact"
                tone="secondary"
                label={m(msg("Add column"))}
                disabled={!canOperate || busy}
                onPress={() => void handleAddColumn(undefined, true)}
              />
            </View>
          </View>
        ) : null}
      </View>
    </SettingsSection>
  );
}
