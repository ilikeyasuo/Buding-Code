import * as Schema from "effect/Schema";
import { TrimmedNonEmptyString } from "./baseSchemas.ts";

const Id = Schema.NonEmptyString.check(Schema.isMaxLength(256));
const RelativePath = TrimmedNonEmptyString.check(Schema.isMaxLength(4_096));
const SheetName = TrimmedNonEmptyString.check(Schema.isMaxLength(255));
const CellInput = Schema.String.check(Schema.isMaxLength(32_767));
const CellIndex = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1_048_576 }));

export const OpenBotSpreadsheetFile = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("workspace"),
    agentId: Id,
    path: RelativePath,
  }),
  Schema.Struct({
    kind: Schema.Literal("shared"),
    path: RelativePath,
  }),
]);
export type OpenBotSpreadsheetFile = typeof OpenBotSpreadsheetFile.Type;

export const OpenBotSpreadsheetCellEdit = Schema.Struct({
  row: CellIndex,
  column: CellIndex,
  input: CellInput,
});
export type OpenBotSpreadsheetCellEdit = typeof OpenBotSpreadsheetCellEdit.Type;

export const OpenBotSpreadsheetAction = Schema.Union([
  Schema.TaggedStruct("readSheet", {
    file: OpenBotSpreadsheetFile,
    sheet: Schema.optionalKey(SheetName),
    maxRows: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 2_000 }))),
    maxColumns: Schema.optionalKey(
      Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 200 })),
    ),
  }),
  Schema.TaggedStruct("readCell", {
    file: OpenBotSpreadsheetFile,
    sheet: SheetName,
    row: CellIndex,
    column: CellIndex,
  }),
  Schema.TaggedStruct("updateCells", {
    file: OpenBotSpreadsheetFile,
    sheet: SheetName,
    edits: Schema.Array(OpenBotSpreadsheetCellEdit).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(500),
    ),
  }),
  Schema.TaggedStruct("addRow", {
    file: OpenBotSpreadsheetFile,
    sheet: SheetName,
    values: Schema.Array(CellInput).check(Schema.isMaxLength(200)),
    atRow: Schema.optionalKey(CellIndex),
  }),
  Schema.TaggedStruct("deleteRow", {
    file: OpenBotSpreadsheetFile,
    sheet: SheetName,
    row: CellIndex,
  }),
  Schema.TaggedStruct("addColumn", {
    file: OpenBotSpreadsheetFile,
    sheet: SheetName,
    values: Schema.Array(CellInput).check(Schema.isMaxLength(2_000)),
    atColumn: Schema.optionalKey(CellIndex),
  }),
  Schema.TaggedStruct("deleteColumn", {
    file: OpenBotSpreadsheetFile,
    sheet: SheetName,
    column: CellIndex,
  }),
]);
export type OpenBotSpreadsheetAction = typeof OpenBotSpreadsheetAction.Type;

export const OpenBotSpreadsheetResult = Schema.Union([
  Schema.TaggedStruct("sheet", {
    sheetNames: Schema.Array(Schema.String),
    sheet: Schema.String,
    rowCount: Schema.Int,
    columnCount: Schema.Int,
    rows: Schema.Array(Schema.Array(Schema.String)),
    formulas: Schema.Record(Schema.String, Schema.String),
  }),
  Schema.TaggedStruct("cell", {
    input: Schema.String,
    formula: Schema.Boolean,
  }),
  Schema.TaggedStruct("updated", {
    sheet: Schema.String,
    editedCount: Schema.Int,
    rowCount: Schema.Int,
    columnCount: Schema.Int,
  }),
]);
export type OpenBotSpreadsheetResult = typeof OpenBotSpreadsheetResult.Type;
