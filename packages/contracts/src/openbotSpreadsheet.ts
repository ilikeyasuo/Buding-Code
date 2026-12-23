import * as Schema from "effect/Schema";
import { TrimmedNonEmptyString } from "./baseSchemas.ts";

const Id = Schema.NonEmptyString.check(Schema.isMaxLength(256));
const RelativePath = TrimmedNonEmptyString.check(Schema.isMaxLength(4_096));
const SheetName = TrimmedNonEmptyString.check(Schema.isMaxLength(255));
const CellInput = Schema.String.check(Schema.isMaxLength(32_767));
const CellIndex = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1_048_576 }));

export const SPREADSHEET_PREVIEW_LIMITS = {
  bytes: 50 * 1024 * 1024,
  sheets: 1_000,
  viewportExtent: 16_384,
  viewportOffset: 100_000_000,
  assetId: 512,
  handleId: 128,
} as const;

const PreviewHandleId = TrimmedNonEmptyString.check(
  Schema.isMaxLength(SPREADSHEET_PREVIEW_LIMITS.handleId),
);
const PreviewSheetIndex = Schema.Int.check(
  Schema.isBetween({ minimum: 0, maximum: SPREADSHEET_PREVIEW_LIMITS.sheets }),
);
const PreviewAssetId = TrimmedNonEmptyString.check(
  Schema.isMaxLength(SPREADSHEET_PREVIEW_LIMITS.assetId),
);

export const OpenBotSpreadsheetViewport = Schema.Struct({
  x: Schema.Finite.check(
    Schema.isBetween({ minimum: 0, maximum: SPREADSHEET_PREVIEW_LIMITS.viewportOffset }),
  ),
  y: Schema.Finite.check(
    Schema.isBetween({ minimum: 0, maximum: SPREADSHEET_PREVIEW_LIMITS.viewportOffset }),
  ),
  width: Schema.Finite.check(
    Schema.isBetween({ minimum: 1, maximum: SPREADSHEET_PREVIEW_LIMITS.viewportExtent }),
  ),
  height: Schema.Finite.check(
    Schema.isBetween({ minimum: 1, maximum: SPREADSHEET_PREVIEW_LIMITS.viewportExtent }),
  ),
});
export type OpenBotSpreadsheetViewport = typeof OpenBotSpreadsheetViewport.Type;

export const OpenBotSpreadsheetSheetInfo = Schema.Struct({
  sheetIds: Schema.Array(Schema.String),
  sheetNames: Schema.Array(Schema.String),
  activeSheet: Schema.Int,
  contentWidth: Schema.Finite,
  contentHeight: Schema.Finite,
  frozenRows: Schema.Int,
  frozenCols: Schema.Int,
  initialScrollX: Schema.Finite,
  initialScrollY: Schema.Finite,
  rowCount: Schema.Int,
  columnCount: Schema.Int,
});
export type OpenBotSpreadsheetSheetInfo = typeof OpenBotSpreadsheetSheetInfo.Type;

export const OpenBotSpreadsheetDisplayCommand = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("rect"),
    x: Schema.Finite,
    y: Schema.Finite,
    width: Schema.Finite,
    height: Schema.Finite,
    fill: Schema.optionalKey(Schema.String),
    stroke: Schema.optionalKey(Schema.String),
  }),
  Schema.Struct({
    kind: Schema.Literal("text"),
    x: Schema.Finite,
    y: Schema.Finite,
    width: Schema.Finite,
    height: Schema.Finite,
    text: Schema.String,
    row: Schema.Int,
    column: Schema.Int,
    align: Schema.optionalKey(Schema.Literals(["left", "right", "center"])),
  }),
]);
export type OpenBotSpreadsheetDisplayCommand = typeof OpenBotSpreadsheetDisplayCommand.Type;

export const OpenBotSpreadsheetDisplayList = Schema.Struct({
  width: Schema.Finite,
  height: Schema.Finite,
  grid: Schema.Struct({
    startRow: Schema.Int,
    startCol: Schema.Int,
    rowOffsets: Schema.Array(Schema.Finite),
    colOffsets: Schema.Array(Schema.Finite),
  }),
  commands: Schema.Array(OpenBotSpreadsheetDisplayCommand),
});
export type OpenBotSpreadsheetDisplayList = typeof OpenBotSpreadsheetDisplayList.Type;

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
  Schema.TaggedStruct("previewOpen", {
    file: Schema.optionalKey(OpenBotSpreadsheetFile),
    bytesBase64: Schema.optionalKey(Schema.String),
    sheet: Schema.optionalKey(SheetName),
  }),
  Schema.TaggedStruct("previewRead", {
    handleId: PreviewHandleId,
    sheetIndex: Schema.optionalKey(PreviewSheetIndex),
    sheet: Schema.optionalKey(SheetName),
    viewport: Schema.optionalKey(OpenBotSpreadsheetViewport),
    startRow: Schema.optionalKey(CellIndex),
    startCol: Schema.optionalKey(CellIndex),
    maxRows: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 2_000 }))),
    maxColumns: Schema.optionalKey(
      Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 200 })),
    ),
    assetId: Schema.optionalKey(PreviewAssetId),
  }),
  Schema.TaggedStruct("previewSelect", {
    handleId: PreviewHandleId,
    sheetIndex: Schema.optionalKey(PreviewSheetIndex),
    sheet: Schema.optionalKey(SheetName),
    row: Schema.optionalKey(CellIndex),
    column: Schema.optionalKey(CellIndex),
  }),
  Schema.TaggedStruct("previewFormula", {
    handleId: PreviewHandleId,
    sheetIndex: Schema.optionalKey(PreviewSheetIndex),
    sheet: Schema.optionalKey(SheetName),
    row: Schema.optionalKey(CellIndex),
    column: Schema.optionalKey(CellIndex),
    formula: Schema.optionalKey(CellInput),
  }),
  Schema.TaggedStruct("previewClose", {
    handleId: PreviewHandleId,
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
  Schema.TaggedStruct("previewSession", {
    handleId: Schema.String,
    sheetInfo: OpenBotSpreadsheetSheetInfo,
  }),
  Schema.TaggedStruct("previewFrame", {
    handleId: Schema.String,
    sheetInfo: OpenBotSpreadsheetSheetInfo,
    sheet: Schema.String,
    rowCount: Schema.Int,
    columnCount: Schema.Int,
    startRow: Schema.Int,
    startCol: Schema.Int,
    rows: Schema.Array(Schema.Array(Schema.String)),
    formulas: Schema.Record(Schema.String, Schema.String),
    displayList: OpenBotSpreadsheetDisplayList,
    mediaBase64: Schema.optionalKey(Schema.NullOr(Schema.String)),
  }),
  Schema.TaggedStruct("previewSelected", {
    handleId: Schema.String,
    sheetInfo: OpenBotSpreadsheetSheetInfo,
    sheet: Schema.String,
    cell: Schema.optionalKey(
      Schema.Struct({
        row: Schema.Int,
        column: Schema.Int,
        input: Schema.String,
        value: Schema.String,
        formula: Schema.Boolean,
      }),
    ),
  }),
  Schema.TaggedStruct("previewFormula", {
    handleId: Schema.String,
    sheet: Schema.String,
    formula: Schema.String,
    value: Schema.String,
    isFormula: Schema.Boolean,
    error: Schema.optionalKey(Schema.String),
  }),
  Schema.TaggedStruct("previewClosed", {
    handleId: Schema.String,
    closed: Schema.Boolean,
  }),
]);
export type OpenBotSpreadsheetResult = typeof OpenBotSpreadsheetResult.Type;
