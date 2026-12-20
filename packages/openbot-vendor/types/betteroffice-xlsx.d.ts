// Minimal @betteroffice/xlsx types for vendored OpenBot contracts that only reference type definitions.
declare module "@betteroffice/xlsx" {
  export interface SheetInfo {
    sheetIds: string[];
    sheetNames: string[];
    activeSheetIndex: number;
    contentWidth: number;
    contentHeight: number;
    frozenRows: number;
    frozenCols: number;
    initialScrollX: number;
    initialScrollY: number;
  }
  export interface Viewport {
    x: number;
    y: number;
    width: number;
    height: number;
    scale?: number;
  }
  export interface DisplayList {
    width: number;
    height: number;
    commands: unknown[];
    grid?: {
      startRow: number;
      startCol: number;
      [key: string]: unknown;
    };
  }
}
