import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { unzipSync, zipSync } from "@t3tools/openbot-vendor";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import { makeBotSpreadsheet } from "./BotSpreadsheet.ts";

const testLayer = Layer.mergeAll(NodeServices.layer, SecureRandom.layerWebCrypto);
const encodeText = (text: string) => new TextEncoder().encode(text);

const buildMultiSheetXlsx = (
  sheets: ReadonlyArray<{ readonly name: string; readonly xml: string }>,
  sharedStringsXml?: string,
): Uint8Array => {
  const entries: Record<string, Uint8Array> = {
    "[Content_Types].xml": encodeText(
      `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${sheets
        .map(
          (_, i) =>
            `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`,
        )
        .join("")}${
        sharedStringsXml
          ? '<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>'
          : ""
      }</Types>`,
    ),
    "_rels/.rels": encodeText(
      '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
    ),
    "xl/workbook.xml": encodeText(
      `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheets
        .map((sheet, i) => `<sheet name="${sheet.name}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`)
        .join("")}</sheets></workbook>`,
    ),
    "xl/_rels/workbook.xml.rels": encodeText(
      `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets
        .map(
          (_, i) =>
            `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`,
        )
        .join("")}</Relationships>`,
    ),
  };
  for (let i = 0; i < sheets.length; i += 1) {
    entries[`xl/worksheets/sheet${i + 1}.xml`] = encodeText(sheets[i]!.xml);
  }
  if (sharedStringsXml) {
    entries["xl/sharedStrings.xml"] = encodeText(sharedStringsXml);
  }
  return zipSync(entries);
};

describe("BotSpreadsheet formula evaluator and OOXML preservation", () => {
  it.effect(
    "evaluates formulas, cross-sheet refs, ranges, cycle detection, and writes cached <v> values",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-sheet-" });
          const xlsxPath = path.join(dir, "calc.xlsx");

          const sheet1Xml =
            '<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><dimension ref="A1:B4"/><sheetData>' +
            '<row r="1"><c r="A1" s="2" t="s"><v>0</v></c><c r="B1"><v>10</v></c></row>' +
            '<row r="2"><c r="A2" t="inlineStr"><is><r><rPr><b/></rPr><t>Beta</t></r></is></c><c r="B2"><v>20</v></c></row>' +
            '<row r="3"><c r="A3" t="s"><v>1</v></c><c r="B3"><v>-5.456</v></c></row>' +
            "</sheetData></worksheet>";
          const sheet2Xml =
            '<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>' +
            '<row r="1"><c r="A1"><f>SUM(Data!B1:B2)</f><v>0</v></c></row>' +
            "</sheetData></worksheet>";
          const sharedStringsXml =
            '<?xml version="1.0" encoding="UTF-8"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="2" uniqueCount="2">' +
            "<si><r><rPr><b/></rPr><t>Alpha</t></r></si><si><t>Gamma</t></si></sst>";

          yield* fs.writeFile(
            xlsxPath,
            buildMultiSheetXlsx(
              [
                { name: "Data", xml: sheet1Xml },
                { name: "Summary", xml: sheet2Xml },
              ],
              sharedStringsXml,
            ),
          );

          const spreadsheet = yield* makeBotSpreadsheet({
            resolveAgentWorkspace: () => dir,
            sharedRoot: () => dir,
          });
          const file = { kind: "workspace" as const, agentId: "bot-1", path: "calc.xlsx" };

          yield* spreadsheet.action({
            _tag: "updateCells",
            file,
            sheet: "Data",
            edits: [
              { row: 0, column: 2, input: "=SUM(B1:B2)" },
              { row: 1, column: 2, input: "=AVERAGE(B1:B2)" },
              { row: 2, column: 2, input: "=MIN(B1:B3)" },
              { row: 3, column: 2, input: "=MAX(B1:B3)" },
              { row: 4, column: 2, input: "=COUNT(A1:B3)" },
              { row: 5, column: 2, input: "=COUNTA(A1:B3)" },
              { row: 6, column: 2, input: '=IF(C1>25, "High", "Low")' },
              { row: 7, column: 2, input: "=ROUND(ABS(B3), 2)" },
              { row: 8, column: 2, input: '=CONCAT(A1, "-", A2)' },
              { row: 9, column: 2, input: "=10 + 2 * (3 + 4)" },
              // Circular reference pair
              { row: 10, column: 0, input: "=B11+1" },
              { row: 10, column: 1, input: "=A11+1" },
            ],
          });

          const dataSheet = yield* spreadsheet.action({ _tag: "readSheet", file, sheet: "Data" });
          expect(dataSheet._tag).toBe("sheet");
          if (dataSheet._tag !== "sheet") return;
          expect(dataSheet.rows[0]?.[2]).toBe("30");
          expect(dataSheet.rows[1]?.[2]).toBe("15");
          expect(dataSheet.rows[2]?.[2]).toBe("-5.456");
          expect(dataSheet.rows[3]?.[2]).toBe("20");
          expect(dataSheet.rows[4]?.[2]).toBe("3");
          expect(dataSheet.rows[5]?.[2]).toBe("6");
          expect(dataSheet.rows[6]?.[2]).toBe("High");
          expect(dataSheet.rows[7]?.[2]).toBe("5.46");
          expect(dataSheet.rows[8]?.[2]).toBe("Alpha-Beta");
          expect(dataSheet.rows[9]?.[2]).toBe("24");
          expect(dataSheet.rows[10]?.[0]).toBe("#CYCLE!");
          expect(dataSheet.rows[10]?.[1]).toBe("#CYCLE!");

          // Cross-sheet formula in Summary must have its cached <v> updated to 30
          const summarySheet = yield* spreadsheet.action({
            _tag: "readSheet",
            file,
            sheet: "Summary",
          });
          expect(summarySheet._tag).toBe("sheet");
          if (summarySheet._tag !== "sheet") return;
          expect(summarySheet.rows[0]?.[0]).toBe("30");

          // Verify untouched shared string cells, styles, and rich inlineStr XML are preserved
          const savedEntries = unzipSync(yield* fs.readFile(xlsxPath));
          const savedDataXml = new TextDecoder().decode(savedEntries["xl/worksheets/sheet1.xml"]!);
          const savedSummaryXml = new TextDecoder().decode(
            savedEntries["xl/worksheets/sheet2.xml"]!,
          );
          expect(savedDataXml).toContain('<c r="A1" s="2" t="s"><v>0</v></c>');
          expect(savedDataXml).toContain("<is><r><rPr><b/></rPr><t>Beta</t></r></is>");
          expect(savedSummaryXml).toContain("<f>SUM(Data!B1:B2)</f><v>30</v>");
        }),
      ).pipe(Effect.provide(testLayer)),
  );

  it.effect(
    "adds and deletes rows and columns cleanly while shifting formula references and recalculating cached values",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-sheet-rc-" });
          const xlsxPath = path.join(dir, "grid.xlsx");

          const xml =
            '<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>' +
            '<row r="1"><c r="A1"><v>10</v></c><c r="B1"><v>20</v></c><c r="C1"><f>SUM(A1:B1)</f><v>30</v></c></row>' +
            "</sheetData></worksheet>";
          yield* fs.writeFile(xlsxPath, buildMultiSheetXlsx([{ name: "Sheet1", xml }]));

          const spreadsheet = yield* makeBotSpreadsheet({
            resolveAgentWorkspace: () => dir,
            sharedRoot: () => dir,
          });
          const file = { kind: "workspace" as const, agentId: "bot-1", path: "grid.xlsx" };

          // Insert column at index 1 via RPC action -> old B1 becomes C1, old C1 becomes D1 with shifted formula =SUM(A1:C1)
          yield* spreadsheet.action({
            _tag: "addColumn",
            file,
            sheet: "Sheet1",
            atColumn: 1,
            values: ["5"],
          });
          const afterAddCol = yield* spreadsheet.action({ _tag: "readSheet", file });
          expect(afterAddCol._tag).toBe("sheet");
          if (afterAddCol._tag !== "sheet") return;
          expect(afterAddCol.rows[0]).toEqual(["10", "5", "20", "35"]);
          expect(afterAddCol.formulas["D1"]).toBe("=SUM(A1:C1)");

          // Delete column 1 via RPC action -> old C1 becomes B1, formula shifts back to =SUM(A1:B1) = 30
          yield* spreadsheet.action({ _tag: "deleteColumn", file, sheet: "Sheet1", column: 1 });
          const afterDelCol = yield* spreadsheet.action({ _tag: "readSheet", file });
          expect(afterDelCol._tag).toBe("sheet");
          if (afterDelCol._tag !== "sheet") return;
          expect(afterDelCol.rows[0]).toEqual(["10", "20", "30"]);
          expect(afterDelCol.formulas["C1"]).toBe("=SUM(A1:B1)");

          // Insert row at index 0 -> old row 0 moves to row 1 and formula shifts to =SUM(A2:B2)
          yield* spreadsheet.action({
            _tag: "addRow",
            file,
            sheet: "Sheet1",
            atRow: 0,
            values: ["X", "Y", "Total"],
          });
          const afterAddRow = yield* spreadsheet.action({ _tag: "readSheet", file });
          expect(afterAddRow._tag).toBe("sheet");
          if (afterAddRow._tag !== "sheet") return;
          expect(afterAddRow.rows).toEqual([
            ["X", "Y", "Total"],
            ["10", "20", "30"],
          ]);
          expect(afterAddRow.formulas["C2"]).toBe("=SUM(A2:B2)");
        }),
      ).pipe(Effect.provide(testLayer)),
  );

  it.effect(
    "persists blank rows and trailing blank columns on empty and populated sheets across reload",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-sheet-blank-" });
          const xlsxPath = path.join(dir, "empty.xlsx");

          const emptyXml =
            '<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><dimension ref="A1"/><sheetData/></worksheet>';
          yield* fs.writeFile(xlsxPath, buildMultiSheetXlsx([{ name: "Sheet1", xml: emptyXml }]));

          const spreadsheet = yield* makeBotSpreadsheet({
            resolveAgentWorkspace: () => dir,
            sharedRoot: () => dir,
          });
          const file = { kind: "workspace" as const, agentId: "bot-1", path: "empty.xlsx" };

          // 1. Add a blank row to an empty 0x0 sheet -> becomes 1x1 and survives reload
          const addedFirstRow = yield* spreadsheet.action({
            _tag: "addRow",
            file,
            sheet: "Sheet1",
            values: [""],
          });
          expect(addedFirstRow).toMatchObject({ _tag: "updated", rowCount: 1, columnCount: 1 });

          const afterFirstRow = yield* spreadsheet.action({ _tag: "readSheet", file });
          expect(afterFirstRow._tag).toBe("sheet");
          if (afterFirstRow._tag !== "sheet") return;
          expect(afterFirstRow.rowCount).toBe(1);
          expect(afterFirstRow.columnCount).toBe(1);
          expect(afterFirstRow.rows).toEqual([[""]]);

          // 2. Append a trailing blank column at columnCount (1) -> becomes 1x2 and survives reload
          const addedCol = yield* spreadsheet.action({
            _tag: "addColumn",
            file,
            sheet: "Sheet1",
            atColumn: 1,
            values: [],
          });
          expect(addedCol).toMatchObject({ _tag: "updated", rowCount: 1, columnCount: 2 });

          const afterCol = yield* spreadsheet.action({ _tag: "readSheet", file });
          expect(afterCol._tag).toBe("sheet");
          if (afterCol._tag !== "sheet") return;
          expect(afterCol.rowCount).toBe(1);
          expect(afterCol.columnCount).toBe(2);
          expect(afterCol.rows).toEqual([["", ""]]);

          // 3. Append a blank row with all-empty values -> becomes 2x2 and survives reload
          const addedSecondRow = yield* spreadsheet.action({
            _tag: "addRow",
            file,
            sheet: "Sheet1",
            values: ["", ""],
          });
          expect(addedSecondRow).toMatchObject({ _tag: "updated", rowCount: 2, columnCount: 2 });

          const afterSecondRow = yield* spreadsheet.action({ _tag: "readSheet", file });
          expect(afterSecondRow._tag).toBe("sheet");
          if (afterSecondRow._tag !== "sheet") return;
          expect(afterSecondRow.rowCount).toBe(2);
          expect(afterSecondRow.columnCount).toBe(2);
          expect(afterSecondRow.rows).toEqual([
            ["", ""],
            ["", ""],
          ]);

          // 4. Verify OOXML dimension and self-closing empty cell syntax (<c r="..."/>, no invalid <v></v>)
          const savedEntries = unzipSync(yield* fs.readFile(xlsxPath));
          const savedXml = new TextDecoder().decode(savedEntries["xl/worksheets/sheet1.xml"]!);
          expect(savedXml).toContain('<dimension ref="A1:B2"/>');
          expect(savedXml).toContain('<c r="A1"/>');
          expect(savedXml).toContain('<c r="B1"/>');
          expect(savedXml).not.toContain("<v></v>");

          // 5. Inserting a blank column directly on a brand-new empty sheet creates 1x1
          const emptyColPath = path.join(dir, "empty-col.xlsx");
          yield* fs.writeFile(
            emptyColPath,
            buildMultiSheetXlsx([{ name: "Sheet1", xml: emptyXml }]),
          );
          const emptyColFile = {
            kind: "workspace" as const,
            agentId: "bot-1",
            path: "empty-col.xlsx",
          };
          const addedEmptyCol = yield* spreadsheet.action({
            _tag: "addColumn",
            file: emptyColFile,
            sheet: "Sheet1",
            atColumn: 0,
            values: [],
          });
          expect(addedEmptyCol).toMatchObject({ _tag: "updated", rowCount: 1, columnCount: 1 });
          const readEmptyCol = yield* spreadsheet.action({ _tag: "readSheet", file: emptyColFile });
          expect(readEmptyCol._tag).toBe("sheet");
          if (readEmptyCol._tag !== "sheet") return;
          expect(readEmptyCol.rows).toEqual([[""]]);
        }),
      ).pipe(Effect.provide(testLayer)),
  );

  it.effect(
    "preserves cached values on unsupported Excel functions, row attrs, mergeCells, shared formulas, calcChain, styles.xml, stat.mode, code access, and excludedFolders",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-sheet-parity-" });
          const codeDir = path.join(dir, "code-ws");
          const botDir = path.join(dir, "bot-ws");
          const excludedDir = path.join(botDir, "private");
          yield* fs.makeDirectory(codeDir, { recursive: true });
          yield* fs.makeDirectory(excludedDir, { recursive: true });

          const sheetXml =
            '<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><dimension ref="A1:D4"/><sheetData>' +
            '<row r="1" ht="28" customHeight="1"><c r="A1"><v>10</v></c><c r="B1"><f>VLOOKUP(A1,A1:B2,2,FALSE)</f><v>42</v></c><c r="C1"><f>B1*2</f><v>84</v></c><c r="D1"><f>XLOOKUP(A1,A1:A2,B1:B2)</f><v>99</v></c></row>' +
            '<row r="2" hidden="1"><c r="A2"><v>20</v></c><c r="B2"><f t="shared" ref="B2:B3" si="0">A2+5</f><v>25</v></c><c r="C2"><f>DATE(2026,12,22)</f><v>46378</v></c></row>' +
            '<row r="3"><c r="A3"><v>30</v></c><c r="B3"><f t="shared" si="0"/><v>35</v></c></row>' +
            '</sheetData><mergeCells count="1"><mergeCell ref="A1:A2"/></mergeCells></worksheet>';
          const baseEntries = unzipSync(buildMultiSheetXlsx([{ name: "Sheet1", xml: sheetXml }]));
          baseEntries["xl/calcChain.xml"] = encodeText(
            '<?xml version="1.0" encoding="UTF-8"?><calcChain xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><c r="B1" i="1"/><c r="C1" i="1"/><c r="D1" i="1"/></calcChain>',
          );
          baseEntries["xl/styles.xml"] = encodeText(
            '<?xml version="1.0" encoding="UTF-8"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="1"><font><sz val="11"/></font></fonts></styleSheet>',
          );

          const xlsxPath = path.join(botDir, "report.xlsx");
          const excludedXlsxPath = path.join(excludedDir, "secret.xlsx");
          const codeXlsxPath = path.join(codeDir, "code.xlsx");
          const packed = zipSync(baseEntries);
          yield* fs.writeFile(xlsxPath, packed);
          yield* fs.chmod(xlsxPath, 0o640);
          yield* fs.writeFile(excludedXlsxPath, packed);
          yield* fs.writeFile(codeXlsxPath, packed);

          const spreadsheet = yield* makeBotSpreadsheet({
            resolveAgentWorkspace: (agentId) => (agentId === "bot-1" ? botDir : null),
            resolveCodeWorkspace: () => codeDir,
            resolveExcludedFolders: (agentId) => (agentId === "bot-1" ? ["private"] : []),
            sharedRoot: () => dir,
          });

          const file = { kind: "workspace" as const, agentId: "bot-1", path: "report.xlsx" };

          // Slave shared formula cell resolves its formula text via master + offset.
          const slaveCell = yield* spreadsheet.action({
            _tag: "readCell",
            file,
            sheet: "Sheet1",
            row: 2,
            column: 1,
          });
          expect(slaveCell).toEqual({ _tag: "cell", input: "=A3+5", formula: true });

          // Editing an unrelated cell must NOT corrupt VLOOKUP/XLOOKUP/DATE with #NAME?.
          yield* spreadsheet.action({
            _tag: "updateCells",
            file,
            sheet: "Sheet1",
            edits: [{ row: 0, column: 0, input: "15" }],
          });

          const afterEdit = yield* spreadsheet.action({ _tag: "readSheet", file });
          expect(afterEdit._tag).toBe("sheet");
          if (afterEdit._tag !== "sheet") return;
          expect(afterEdit.rows[0]?.[1]).toBe("42");
          expect(afterEdit.rows[0]?.[2]).toBe("84");
          expect(afterEdit.rows[0]?.[3]).toBe("99");
          expect(afterEdit.rows[1]?.[2]).toBe("46378");

          const savedEntries = unzipSync(yield* fs.readFile(xlsxPath));
          const savedSheet = new TextDecoder().decode(savedEntries["xl/worksheets/sheet1.xml"]!);
          const savedWorkbook = new TextDecoder().decode(savedEntries["xl/workbook.xml"]!);
          const savedCalcChain = new TextDecoder().decode(savedEntries["xl/calcChain.xml"]!);
          const savedStyles = new TextDecoder().decode(savedEntries["xl/styles.xml"]!);
          expect(savedSheet).not.toContain("#NAME?");
          expect(savedSheet).toContain('<row r="1" ht="28" customHeight="1">');
          expect(savedSheet).toContain('<row r="2" hidden="1">');
          expect(savedSheet).toContain(
            '<mergeCells count="1"><mergeCell ref="A1:A2"/></mergeCells>',
          );
          expect(savedSheet).toContain('<f t="shared" si="0"/><v>35</v>');
          expect(savedWorkbook).toContain('fullCalcOnLoad="1"');
          expect(savedCalcChain).toContain('<c r="B1" i="1"/>');
          expect(savedStyles).toContain("<styleSheet");

          // File mode (0o640) is preserved across atomic replacement.
          const updatedStat = yield* fs.stat(xlsxPath);
          expect(updatedStat.mode & 0o777).toBe(0o640);

          // Inserting a row shifts mergeCells and calcChain references cleanly.
          yield* spreadsheet.action({
            _tag: "addRow",
            file,
            sheet: "Sheet1",
            atRow: 0,
            values: ["Header"],
          });
          const afterShift = unzipSync(yield* fs.readFile(xlsxPath));
          const shiftedSheet = new TextDecoder().decode(afterShift["xl/worksheets/sheet1.xml"]!);
          const shiftedCalcChain = new TextDecoder().decode(afterShift["xl/calcChain.xml"]!);
          expect(shiftedSheet).toContain(
            '<mergeCells count="1"><mergeCell ref="A2:A3"/></mergeCells>',
          );
          expect(shiftedCalcChain).toContain('<c r="B2" i="1"/>');

          // Excluded folder is refused; "code" workspace is accessible.
          const excludedExit = yield* Effect.exit(
            spreadsheet.action({
              _tag: "readSheet",
              file: { kind: "workspace", agentId: "bot-1", path: "private/secret.xlsx" },
            }),
          );
          expect(excludedExit._tag).toBe("Failure");

          const codeRead = yield* spreadsheet.action({
            _tag: "readSheet",
            file: { kind: "workspace", agentId: "code", path: "code.xlsx" },
          });
          expect(codeRead._tag).toBe("sheet");
        }),
      ).pipe(Effect.provide(testLayer)),
  );

  it.effect(
    "preserves named-range COUNTIF/SUMIF cached values, recalculates shared formula slaves, propagates calcChain sheetId, removes empty calcChain, and updates non-self-closing calcPr",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-sheet-edge-" });

          const sheetXml =
            '<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><dimension ref="A1:E3"/><sheetData>' +
            '<row r="1"><c r="A1"><v>10</v></c><c r="B1"><f>COUNTIF(SalesRange,"&gt;5")</f><v>3</v></c><c r="C1"><f>SUMIF(A1:A3,"&gt;0",SalesRange)</f><v>150</v></c></row>' +
            '<row r="2"><c r="A2"><v>20</v></c><c r="B2"><f t="shared" ref="B2:B3" si="0">A2+5</f><v>25</v></c><c r="C2"><f>B2*2</f><v>50</v></c></row>' +
            '<row r="3"><c r="A3"><v>30</v></c><c r="B3"><f t="shared" si="0"/><v>35</v></c><c r="C3"><f>B3*2</f><v>70</v></c></row>' +
            "</sheetData></worksheet>";
          const baseEntries = unzipSync(buildMultiSheetXlsx([{ name: "Sheet1", xml: sheetXml }]));
          baseEntries["xl/workbook.xml"] = encodeText(
            '<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets><calcPr calcId="191029"></calcPr></workbook>',
          );
          baseEntries["xl/calcChain.xml"] = encodeText(
            '<?xml version="1.0" encoding="UTF-8"?><calcChain xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><c r="B1" i="1"/><c r="C1"/></calcChain>',
          );
          baseEntries["[Content_Types].xml"] = encodeText(
            new TextDecoder()
              .decode(baseEntries["[Content_Types].xml"]!)
              .replace(
                "</Types>",
                '<Override PartName="/xl/calcChain.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.calcChain+xml"/></Types>',
              ),
          );
          baseEntries["xl/_rels/workbook.xml.rels"] = encodeText(
            new TextDecoder()
              .decode(baseEntries["xl/_rels/workbook.xml.rels"]!)
              .replace(
                "</Relationships>",
                '<Relationship Id="rId9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/calcChain" Target="calcChain.xml"/></Relationships>',
              ),
          );

          const xlsxPath = path.join(dir, "edge.xlsx");
          yield* fs.writeFile(xlsxPath, zipSync(baseEntries));

          const spreadsheet = yield* makeBotSpreadsheet({
            resolveAgentWorkspace: () => dir,
            sharedRoot: () => dir,
          });
          const file = { kind: "workspace" as const, agentId: "bot-1", path: "edge.xlsx" };

          // 1. Edit A3 (30 -> 40): shared slave B3 recalculates (45) and dependent C3 updates (90);
          //    named-range COUNTIF (B1) and SUMIF (C1) keep cached 3 / 150 (never #VALUE!);
          //    non-self-closing <calcPr> receives fullCalcOnLoad="1" without duplicating <calcPr>.
          yield* spreadsheet.action({
            _tag: "updateCells",
            file,
            sheet: "Sheet1",
            edits: [{ row: 2, column: 0, input: "40" }],
          });
          const afterEdit = yield* spreadsheet.action({ _tag: "readSheet", file });
          expect(afterEdit._tag).toBe("sheet");
          if (afterEdit._tag !== "sheet") return;
          expect(afterEdit.rows[0]?.[1]).toBe("3");
          expect(afterEdit.rows[0]?.[2]).toBe("150");
          expect(afterEdit.rows[2]?.[1]).toBe("45");
          expect(afterEdit.rows[2]?.[2]).toBe("90");

          const editedEntries = unzipSync(yield* fs.readFile(xlsxPath));
          const editedSheet = new TextDecoder().decode(editedEntries["xl/worksheets/sheet1.xml"]!);
          const editedWorkbook = new TextDecoder().decode(editedEntries["xl/workbook.xml"]!);
          expect(editedSheet).not.toContain("#VALUE!");
          expect(editedSheet).toContain('<f t="shared" si="0"/><v>45</v>');
          expect(editedWorkbook).toContain('<calcPr calcId="191029" fullCalcOnLoad="1"></calcPr>');
          expect(editedWorkbook.match(/<calcPr\b/g)).toHaveLength(1);

          // 2. Delete column B (index 1): calcChain removes <c r="B1" i="1"/> and propagates i="1"
          //    to the surviving shifted cell <c r="B1" i="1"/> (formerly C1 with omitted i).
          yield* spreadsheet.action({
            _tag: "deleteColumn",
            file,
            sheet: "Sheet1",
            column: 1,
          });
          const afterDelColB = unzipSync(yield* fs.readFile(xlsxPath));
          const calcChainAfterDelB = new TextDecoder().decode(afterDelColB["xl/calcChain.xml"]!);
          expect(calcChainAfterDelB).toContain('<c r="B1" i="1"/>');

          // 3. Delete the remaining formula column B (formerly C): zero calcChain entries survive,
          //    so xl/calcChain.xml is removed instead of emitting an empty <calcChain/>.
          yield* spreadsheet.action({
            _tag: "deleteColumn",
            file,
            sheet: "Sheet1",
            column: 1,
          });
          const afterDelLast = unzipSync(yield* fs.readFile(xlsxPath));
          expect(afterDelLast["xl/calcChain.xml"]).toBeUndefined();
          const finalContentTypes = new TextDecoder().decode(afterDelLast["[Content_Types].xml"]!);
          const finalWorkbookRels = new TextDecoder().decode(
            afterDelLast["xl/_rels/workbook.xml.rels"]!,
          );
          expect(finalContentTypes).not.toContain("calcChain.xml");
          expect(finalWorkbookRels).not.toContain("calcChain.xml");
          expect(finalWorkbookRels).not.toContain("/calcChain");
        }),
      ).pipe(Effect.provide(testLayer)),
  );

  it.effect(
    "supports the 5 preview session RPCs (open, read, select, formula, close), canvas displayList, media lookup, and LRU disposal",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-sheet-preview-" });
          const xlsxPath = path.join(dir, "preview.xlsx");

          const sheet1Xml =
            '<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
            '<sheetViews><sheetView tabSelected="1" workbookViewId="0"><pane ySplit="1" xSplit="1" topLeftCell="B2" activePane="bottomRight" state="frozen"/></sheetView></sheetViews>' +
            '<cols><col min="1" max="1" width="15"/></cols>' +
            "<sheetData>" +
            '<row r="1" ht="24"><c r="A1" t="inlineStr"><is><t>Item</t></is></c><c r="B1" t="inlineStr"><is><t>Amount</t></is></c></row>' +
            '<row r="2"><c r="A2" t="inlineStr"><is><t>Widget</t></is></c><c r="B2"><v>15</v></c></row>' +
            '<row r="3"><c r="A3" t="inlineStr"><is><t>Total</t></is></c><c r="B3"><f>B2*2</f></c></row>' +
            "</sheetData></worksheet>";
          const sheet2Xml =
            '<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>' +
            '<row r="1"><c r="A1"><f>Data!B3+10</f></c></row>' +
            "</sheetData></worksheet>";

          const rawBytes = buildMultiSheetXlsx([
            { name: "Data", xml: sheet1Xml },
            { name: "Summary", xml: sheet2Xml },
          ]);
          const entries = unzipSync(rawBytes);
          entries["xl/media/logo.png"] = new Uint8Array([137, 80, 78, 71]);
          const withMedia = zipSync(entries);
          yield* fs.writeFile(xlsxPath, withMedia);

          const spreadsheet = yield* makeBotSpreadsheet({
            resolveAgentWorkspace: () => dir,
            sharedRoot: () => dir,
          });
          const file = { kind: "workspace" as const, agentId: "bot-1", path: "preview.xlsx" };

          // 1. previewOpen
          const opened = yield* spreadsheet.action({ _tag: "previewOpen", file });
          expect(opened._tag).toBe("previewSession");
          if (opened._tag !== "previewSession") return;
          expect(opened.handleId.length).toBeGreaterThan(0);
          expect(opened.sheetInfo.sheetNames).toEqual(["Data", "Summary"]);
          expect(opened.sheetInfo.activeSheet).toBe(0);
          expect(opened.sheetInfo.frozenRows).toBe(1);
          expect(opened.sheetInfo.frozenCols).toBe(1);
          expect(opened.sheetInfo.rowCount).toBe(3);
          expect(opened.sheetInfo.columnCount).toBe(2);

          // 2. previewRead with viewport + canvas displayList + media lookup
          const frame = yield* spreadsheet.action({
            _tag: "previewRead",
            handleId: opened.handleId,
            viewport: { x: 0, y: 0, width: 400, height: 200 },
            assetId: "logo.png",
          });
          expect(frame._tag).toBe("previewFrame");
          if (frame._tag !== "previewFrame") return;
          expect(frame.rows[2]?.[1]).toBe("30");
          expect(frame.formulas.B3).toBe("=B2*2");
          expect(
            frame.displayList.commands.some((cmd) => cmd.kind === "text" && cmd.text === "30"),
          ).toBe(true);
          expect(frame.mediaBase64).toBe(Buffer.from([137, 80, 78, 71]).toString("base64"));

          // Traversal assetId is safely rejected as null
          const badMedia = yield* spreadsheet.action({
            _tag: "previewRead",
            handleId: opened.handleId,
            assetId: "../workbook.xml",
          });
          expect(badMedia._tag).toBe("previewFrame");
          if (badMedia._tag === "previewFrame") {
            expect(badMedia.mediaBase64).toBeNull();
          }

          // 3. previewSelect switches to Summary sheet & inspects cell A1
          const selected = yield* spreadsheet.action({
            _tag: "previewSelect",
            handleId: opened.handleId,
            sheetIndex: 1,
            row: 0,
            column: 0,
          });
          expect(selected._tag).toBe("previewSelected");
          if (selected._tag !== "previewSelected") return;
          expect(selected.sheet).toBe("Summary");
          expect(selected.sheetInfo.activeSheet).toBe(1);
          expect(selected.cell).toEqual({
            row: 0,
            column: 0,
            input: "=Data!B3+10",
            value: "40",
            formula: true,
          });

          // 4. previewFormula evaluates ad-hoc formula and cell formula without mutating disk
          const adHoc = yield* spreadsheet.action({
            _tag: "previewFormula",
            handleId: opened.handleId,
            sheet: "Data",
            formula: "=SUM(B2:B3)+Summary!A1",
          });
          expect(adHoc._tag).toBe("previewFormula");
          if (adHoc._tag === "previewFormula") {
            expect(adHoc.value).toBe("85");
            expect(adHoc.isFormula).toBe(true);
            expect(adHoc.error).toBeUndefined();
          }

          const cellFormula = yield* spreadsheet.action({
            _tag: "previewFormula",
            handleId: opened.handleId,
            sheet: "Data",
            row: 2,
            column: 1,
          });
          expect(cellFormula._tag).toBe("previewFormula");
          if (cellFormula._tag === "previewFormula") {
            expect(cellFormula.formula).toBe("=B2*2");
            expect(cellFormula.value).toBe("30");
          }

          // 5. LRU eviction past 4 handles disposes the oldest session cleanly
          const bytesBase64 = Buffer.from(withMedia).toString("base64");
          const handles: string[] = [opened.handleId];
          for (let i = 0; i < 4; i += 1) {
            const extra = yield* spreadsheet.action({ _tag: "previewOpen", bytesBase64 });
            if (extra._tag === "previewSession") handles.push(extra.handleId);
          }
          const evictedRead = yield* spreadsheet
            .action({ _tag: "previewRead", handleId: handles[0]! })
            .pipe(Effect.result);
          expect(evictedRead._tag).toBe("Failure");

          // 6. previewClose disposes an active session
          const activeHandle = handles.at(-1)!;
          const closed = yield* spreadsheet.action({
            _tag: "previewClose",
            handleId: activeHandle,
          });
          expect(closed).toEqual({ _tag: "previewClosed", handleId: activeHandle, closed: true });
          const afterClose = yield* spreadsheet
            .action({ _tag: "previewRead", handleId: activeHandle })
            .pipe(Effect.result);
          expect(afterClose._tag).toBe("Failure");

          spreadsheet.closeAllPreviews();
        }),
      ).pipe(Effect.provide(testLayer)),
  );
});
