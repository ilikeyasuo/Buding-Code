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
});
