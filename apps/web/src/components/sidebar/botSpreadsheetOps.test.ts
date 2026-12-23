import { describe, expect, it } from "vite-plus/test";

import {
  addWorksheet,
  applyCsvImportToSheet,
  applyStyleToRange,
  computeSheetPendingEdits,
  computeVisibleRowIndices,
  createUndoHistory,
  createWorkbookFromCsv,
  createWorkbookFromServerSheet,
  deleteColumnInSheet,
  deleteRowInSheet,
  deleteWorksheet,
  getActiveSheet,
  insertColumnInSheet,
  insertRowInSheet,
  mergeCells,
  parseCsv,
  pushUndoHistory,
  redoHistory,
  renameWorksheet,
  serializeCsv,
  setCellInput,
  setColumnFilter,
  setFreezePanes,
  sortSheetByColumn,
  undoHistory,
  unmergeCells,
  validateSheetName,
} from "./botSpreadsheetOps";

describe("botSpreadsheetOps", () => {
  describe("CSV parse & serialize (RFC 4180)", () => {
    it("round-trips commas, doubled quotes, embedded newlines, and BOM", () => {
      const input =
        '\uFEFFName,Notes,Amount\r\n"Doe, Jane","Line 1\n""Quoted"" line 2",1200\r\nBob,Plain,50\r\n';
      const parsed = parseCsv(input);
      expect(parsed).toEqual([
        ["Name", "Notes", "Amount"],
        ["Doe, Jane", 'Line 1\n"Quoted" line 2', "1200"],
        ["Bob", "Plain", "50"],
      ]);

      const serialized = serializeCsv(parsed);
      expect(parseCsv(serialized)).toEqual(parsed);
    });

    it("normalizes jagged rows and avoids phantom rows on trailing newlines", () => {
      expect(parseCsv("a,b\nc\n")).toEqual([
        ["a", "b"],
        ["c", ""],
      ]);
      expect(parseCsv("")).toEqual([]);
    });

    it("emits clearing edits when CSV import shrinks a server-backed sheet", () => {
      const wb = createWorkbookFromServerSheet({
        sheetNames: ["Sheet1"],
        activeSheetName: "Sheet1",
        rowCount: 3,
        columnCount: 2,
        rows: [
          ["A", "B"],
          ["1", "2"],
          ["3", "4"],
        ],
        formulas: {},
      });
      const active = getActiveSheet(wb)!;
      const imported = applyCsvImportToSheet(active, [["Only"]]);
      const edits = computeSheetPendingEdits(imported);
      expect(edits).toEqual([
        { row: 0, column: 0, input: "Only" },
        { row: 0, column: 1, input: "" },
        { row: 1, column: 0, input: "" },
        { row: 1, column: 1, input: "" },
        { row: 2, column: 0, input: "" },
        { row: 2, column: 1, input: "" },
      ]);
    });
  });

  describe("Undo / Redo stack", () => {
    it("coalesces grouped edits, truncates redo on new branch, and enforces maxDepth", () => {
      let h = createUndoHistory("v0", 2);
      h = pushUndoHistory(h, "v1", "edit A1", "cell:0:0");
      h = pushUndoHistory(h, "v1b", "edit A1", "cell:0:0");
      expect(h.past).toHaveLength(1);
      expect(h.present).toBe("v1b");

      h = pushUndoHistory(h, "v2", "style");
      h = pushUndoHistory(h, "v3", "insert row");
      expect(h.past).toHaveLength(2);

      h = undoHistory(h);
      expect(h.present).toBe("v2");
      expect(h.future).toHaveLength(1);

      h = redoHistory(h);
      expect(h.present).toBe("v3");

      h = undoHistory(h);
      h = pushUndoHistory(h, "v4", "branch");
      expect(h.future).toHaveLength(0);
      expect(h.present).toBe("v4");
    });
  });

  describe("Merge / Unmerge and structural shifts", () => {
    it("promotes first non-empty cell when top-left is empty and replaces overlapping merges", () => {
      const wb = createWorkbookFromCsv("Data", [
        ["", "Title", "Extra"],
        ["Sub", "Val", ""],
      ]);
      let sheet = getActiveSheet(wb)!;
      sheet = mergeCells(sheet, { top: 0, bottom: 0, left: 0, right: 1 });
      expect(sheet.rows[0]?.[0]).toBe("Title");
      expect(sheet.rows[0]?.[1]).toBe("");
      expect(sheet.merges).toEqual([{ top: 0, bottom: 0, left: 0, right: 1 }]);

      // Re-merging across an overlapping range replaces the old merge cleanly.
      sheet = mergeCells(sheet, { top: 0, bottom: 1, left: 0, right: 2 });
      expect(sheet.merges).toEqual([{ top: 0, bottom: 1, left: 0, right: 2 }]);
      expect(sheet.rows[0]?.[0]).toBe("Title");
      expect(sheet.rows[1]?.[0]).toBe("");

      sheet = unmergeCells(sheet, { top: 0, bottom: 0, left: 1, right: 1 });
      expect(sheet.merges).toEqual([]);
    });

    it("shifts, expands, shrinks, and drops merges on row/col insert and delete", () => {
      const wb = createWorkbookFromCsv("Sheet1", [
        ["A", "B", "C"],
        ["D", "E", "F"],
        ["G", "H", "I"],
      ]);
      let sheet = getActiveSheet(wb)!;
      sheet = mergeCells(sheet, { top: 1, bottom: 2, left: 0, right: 1 });

      // Insert row inside merge expands bottom.
      sheet = insertRowInSheet(sheet, 2);
      expect(sheet.merges).toEqual([{ top: 1, bottom: 3, left: 0, right: 1 }]);

      // Delete row above shifts merge up.
      sheet = deleteRowInSheet(sheet, 0);
      expect(sheet.merges).toEqual([{ top: 0, bottom: 2, left: 0, right: 1 }]);

      // Insert column at left shifts right.
      sheet = insertColumnInSheet(sheet, 0);
      expect(sheet.merges).toEqual([{ top: 0, bottom: 2, left: 1, right: 2 }]);

      // Delete columns until 1x1 drop behavior on horizontal-only merge.
      let horiz = getActiveSheet(
        createWorkbookFromCsv("H", [
          ["1", "2"],
          ["3", "4"],
        ]),
      )!;
      horiz = mergeCells(horiz, { top: 0, bottom: 0, left: 0, right: 1 });
      horiz = deleteColumnInSheet(horiz, 1);
      expect(horiz.merges).toEqual([]);
    });
  });

  describe("Column sort, filter, and freeze panes", () => {
    it("sorts numbers numerically, keeps empty cells last, preserves frozen headers, and remaps styles/formulas", () => {
      const wb = createWorkbookFromCsv("Scores", [
        ["Name", "Score"],
        ["Alice", "10"],
        ["Bob", ""],
        ["Cara", "2"],
        ["Dan", "=SUM(B2:B2)"],
      ]);
      let sheet = getActiveSheet(wb)!;
      sheet = setFreezePanes(sheet, { rows: 1, cols: 0 });
      sheet = setCellInput(sheet, 4, 1, "=100");
      sheet = applyStyleToRange(sheet, { top: 3, bottom: 3, left: 0, right: 0 }, { bold: true });

      const asc = sortSheetByColumn(sheet, 1, "asc");
      expect(asc.rows.map((r) => r[0])).toEqual(["Name", "Cara", "Alice", "Dan", "Bob"]);
      expect(asc.styles["1:0"]?.bold).toBe(true);
      expect(asc.formulas["B4"]).toBe("=100");

      const desc = sortSheetByColumn(sheet, 1, "desc");
      expect(desc.rows.map((r) => r[0])).toEqual(["Name", "Dan", "Alice", "Cara", "Bob"]);
    });

    it("filters with substring and comparison operators while keeping frozen headers visible", () => {
      const wb = createWorkbookFromCsv("Items", [
        ["Item", "Price"],
        ["Apple", "12"],
        ["Apricot", "5"],
        ["Banana", "20"],
      ]);
      let sheet = getActiveSheet(wb)!;
      sheet = setFreezePanes(sheet, { rows: 1, cols: 0 });
      sheet = setColumnFilter(sheet, 0, "ap");
      sheet = setColumnFilter(sheet, 1, ">=10");
      expect(computeVisibleRowIndices(sheet)).toEqual([0, 1]);

      sheet = setColumnFilter(sheet, 0, "!banana");
      sheet = setColumnFilter(sheet, 1, "<15");
      expect(computeVisibleRowIndices(sheet)).toEqual([0, 1, 2]);
    });
  });

  describe("Worksheet add, delete, and rename", () => {
    it("validates names, prevents deleting the last sheet, and adjusts active index", () => {
      let wb = createWorkbookFromCsv("Budget", [["A"]]);
      expect(validateSheetName(wb, "   ")).toEqual({ ok: false, reason: "empty" });
      expect(validateSheetName(wb, "Q1/2026")).toEqual({ ok: false, reason: "invalid_chars" });
      expect(validateSheetName(wb, "budget")).toEqual({ ok: false, reason: "duplicate" });

      // Cannot delete last worksheet.
      expect(deleteWorksheet(wb, 0).sheets).toHaveLength(1);

      wb = addWorksheet(wb, "Summary");
      expect(wb.sheets.map((s) => s.name)).toEqual(["Budget", "Summary"]);
      expect(wb.activeSheetIndex).toBe(1);

      wb = renameWorksheet(wb, 1, "Q2 Summary");
      expect(wb.sheets[1]?.name).toBe("Q2 Summary");

      wb = deleteWorksheet(wb, 1);
      expect(wb.sheets.map((s) => s.name)).toEqual(["Budget"]);
      expect(wb.activeSheetIndex).toBe(0);
    });
  });
});
