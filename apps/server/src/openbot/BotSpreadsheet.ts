import {
  OpenBotChannelError,
  type OpenBotSpreadsheetAction,
  type OpenBotSpreadsheetFile,
  type OpenBotSpreadsheetResult,
} from "@t3tools/contracts";
import { unzipSync, zipSync } from "@t3tools/openbot-vendor";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Semaphore from "effect/Semaphore";

const MAX_WORKBOOK_BYTES = 20 * 1024 * 1024;
const MAX_DECOMPRESSED_BYTES = 50 * 1024 * 1024;
const MAX_ARCHIVE_ENTRIES = 2_000;
const DEFAULT_MAX_ROWS = 500;
const DEFAULT_MAX_COLUMNS = 50;

const refused = (message: string) => new OpenBotChannelError({ reason: "refused", message });
const notFound = (message: string) => new OpenBotChannelError({ reason: "not-found", message });
const failed = (message: string) => new OpenBotChannelError({ reason: "failed", message });

const decoder = new TextDecoder("utf-8");
const encoder = new TextEncoder();

interface ParsedCell {
  value: string;
  formula: string | null;
  type: "s" | "str" | "inlineStr" | "n" | "b" | "e";
  style: string | null;
  formulaAttrs: string | null;
  selfClosingFormula: boolean;
}

interface SheetRef {
  readonly name: string;
  readonly target: string;
}

const safeFromCodePoint = (raw: string, code: number): string =>
  Number.isInteger(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : raw;

const xmlDecode = (raw: string): string =>
  raw
    .replace(/&#x([0-9a-fA-F]+);/gu, (match, hex: string) =>
      safeFromCodePoint(match, Number.parseInt(hex, 16)),
    )
    .replace(/&#([0-9]+);/gu, (match, dec: string) =>
      safeFromCodePoint(match, Number.parseInt(dec, 10)),
    )
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&amp;", "&");

const xmlEncode = (raw: string): string =>
  raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");

function columnIndexToLetters(columnIndex: number): string {
  let n = columnIndex + 1;
  let letters = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    letters = String.fromCharCode(65 + rem) + letters;
    n = Math.floor((n - 1) / 26);
  }
  return letters;
}

function lettersToColumnIndex(letters: string): number {
  let result = 0;
  const upper = letters.toUpperCase();
  for (let i = 0; i < upper.length; i += 1) {
    result = result * 26 + (upper.charCodeAt(i) - 64);
  }
  return result - 1;
}

const parseCellRef = (ref: string): { readonly row: number; readonly col: number } | null => {
  const match = /^([A-Za-z]+)(\d+)$/u.exec(ref.trim());
  if (!match) return null;
  const col = lettersToColumnIndex(match[1]!);
  const row = Number.parseInt(match[2]!, 10) - 1;
  if (col < 0 || row < 0 || !Number.isFinite(row)) return null;
  return { row, col };
};

const readXmlAttr = (attrs: string, name: string): string | null => {
  const regex = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "u");
  const match = regex.exec(attrs);
  if (!match) return null;
  return xmlDecode(match[1] ?? match[2] ?? "");
};

const parseSharedStrings = (xml: string | undefined): string[] => {
  if (!xml) return [];
  const strings: string[] = [];
  const siRegex = /<si\b[^>]*>([\s\S]*?)<\/si>/gu;
  let match: RegExpExecArray | null;
  while ((match = siRegex.exec(xml)) !== null) {
    const inner = match[1] ?? "";
    const parts: string[] = [];
    const tRegex = /<t\b[^>]*>([\s\S]*?)<\/t>/gu;
    let tMatch: RegExpExecArray | null;
    while ((tMatch = tRegex.exec(inner)) !== null) {
      parts.push(xmlDecode(tMatch[1] ?? ""));
    }
    strings.push(parts.join(""));
  }
  return strings;
};

const parseWorkbookSheets = (entries: Record<string, Uint8Array>): SheetRef[] => {
  const workbookBytes = entries["xl/workbook.xml"];
  if (!workbookBytes) return [];
  const workbookXml = decoder.decode(workbookBytes);
  const relsBytes = entries["xl/_rels/workbook.xml.rels"];
  const relsXml = relsBytes ? decoder.decode(relsBytes) : "";

  const relTargets = new Map<string, string>();
  const relRegex = /<Relationship\b([^>]*)\/?>/gu;
  let relMatch: RegExpExecArray | null;
  while ((relMatch = relRegex.exec(relsXml)) !== null) {
    const attrs = relMatch[1] ?? "";
    const id = readXmlAttr(attrs, "Id");
    const target = readXmlAttr(attrs, "Target");
    if (id && target) {
      const normalized = target.replace(/^\/+/u, "");
      relTargets.set(id, normalized.startsWith("xl/") ? normalized : `xl/${normalized}`);
    }
  }

  const sheets: SheetRef[] = [];
  const sheetRegex = /<sheet\b([^>]*)\/?>/gu;
  let sheetMatch: RegExpExecArray | null;
  let fallbackIndex = 1;
  while ((sheetMatch = sheetRegex.exec(workbookXml)) !== null) {
    const attrs = sheetMatch[1] ?? "";
    const name = readXmlAttr(attrs, "name");
    const rId = readXmlAttr(attrs, "r:id");
    if (!name) continue;
    const target =
      (rId ? relTargets.get(rId) : undefined) ?? `xl/worksheets/sheet${fallbackIndex}.xml`;
    fallbackIndex += 1;
    sheets.push({ name, target });
  }
  return sheets;
};

const parseCellElement = (
  attrs: string,
  inner: string,
  sharedStrings: readonly string[],
): ParsedCell => {
  const tAttr = readXmlAttr(attrs, "t");
  const style = readXmlAttr(attrs, "s");
  const fSelfMatch = /<f\b([^>]*)\/>/u.exec(inner);
  const fPairMatch = fSelfMatch ? null : /<f\b([^>]*)>([\s\S]*?)<\/f>/u.exec(inner);
  const vMatch = /<v\b[^>]*>([\s\S]*?)<\/v>/u.exec(inner);

  const selfClosingFormula = fSelfMatch !== null;
  const formulaAttrs = fSelfMatch
    ? (fSelfMatch[1] ?? "")
    : fPairMatch
      ? (fPairMatch[1] ?? "")
      : null;
  const formula = fSelfMatch ? "" : fPairMatch ? xmlDecode(fPairMatch[2] ?? "") : null;

  let value = "";
  let type: ParsedCell["type"] = "n";

  if (tAttr === "s") {
    type = "s";
    const idx = vMatch ? Number.parseInt(vMatch[1] ?? "", 10) : -1;
    value = idx >= 0 && idx < sharedStrings.length ? (sharedStrings[idx] ?? "") : "";
  } else if (tAttr === "inlineStr") {
    type = "inlineStr";
    const tParts: string[] = [];
    const tRegex = /<t\b[^>]*>([\s\S]*?)<\/t>/gu;
    let tMatch: RegExpExecArray | null;
    while ((tMatch = tRegex.exec(inner)) !== null) {
      tParts.push(xmlDecode(tMatch[1] ?? ""));
    }
    value = tParts.join("");
  } else if (tAttr === "str") {
    type = "str";
    value = vMatch ? xmlDecode(vMatch[1] ?? "") : "";
  } else if (tAttr === "b") {
    type = "b";
    value = vMatch?.[1] === "1" ? "TRUE" : "FALSE";
  } else if (tAttr === "e") {
    type = "e";
    value = vMatch ? xmlDecode(vMatch[1] ?? "") : "";
  } else {
    type = "n";
    value = vMatch ? xmlDecode(vMatch[1] ?? "") : "";
  }

  return { value, formula, type, style, formulaAttrs, selfClosingFormula };
};

const parseSheetCells = (
  sheetXml: string,
  sharedStrings: readonly string[],
): Map<number, Map<number, ParsedCell>> => {
  const rows = new Map<number, Map<number, ParsedCell>>();
  const recordCell = (row: number, col: number, cell: ParsedCell) => {
    let rowMap = rows.get(row);
    if (!rowMap) {
      rowMap = new Map();
      rows.set(row, rowMap);
    }
    rowMap.set(col, cell);
  };

  const rowRegex = /<row\b([^>]*)(?:\/>|>([\s\S]*?)<\/row>)/gu;
  let rowMatch: RegExpExecArray | null;
  let sawRowTag = false;
  let nextRowIndex = 0;

  while ((rowMatch = rowRegex.exec(sheetXml)) !== null) {
    sawRowTag = true;
    const rowAttrs = rowMatch[1] ?? "";
    const rowInner = rowMatch[2] ?? "";
    const rowNumAttr = readXmlAttr(rowAttrs, "r");
    const parsedRowNum = rowNumAttr ? Number.parseInt(rowNumAttr, 10) - 1 : Number.NaN;
    const currentRow =
      Number.isInteger(parsedRowNum) && parsedRowNum >= 0 ? parsedRowNum : nextRowIndex;
    nextRowIndex = currentRow + 1;

    const cellRegex = /<c\b([^>]*)(?:\/>|>([\s\S]*?)<\/c>)/gu;
    let cellMatch: RegExpExecArray | null;
    let nextColIndex = 0;
    while ((cellMatch = cellRegex.exec(rowInner)) !== null) {
      const attrs = cellMatch[1] ?? "";
      const inner = cellMatch[2] ?? "";
      const refAttr = readXmlAttr(attrs, "r");
      const coords = refAttr ? parseCellRef(refAttr) : null;
      const row = coords ? coords.row : currentRow;
      const col = coords ? coords.col : nextColIndex;
      nextColIndex = col + 1;
      recordCell(row, col, parseCellElement(attrs, inner, sharedStrings));
    }
  }

  if (!sawRowTag) {
    const cellRegex = /<c\b([^>]*)(?:\/>|>([\s\S]*?)<\/c>)/gu;
    let match: RegExpExecArray | null;
    while ((match = cellRegex.exec(sheetXml)) !== null) {
      const attrs = match[1] ?? "";
      const inner = match[2] ?? "";
      const refAttr = readXmlAttr(attrs, "r");
      if (!refAttr) continue;
      const coords = parseCellRef(refAttr);
      if (!coords) continue;
      recordCell(coords.row, coords.col, parseCellElement(attrs, inner, sharedStrings));
    }
  }

  return rows;
};

const cellFromInput = (input: string, existingStyle: string | null = null): ParsedCell | null => {
  if (input === "") return null;
  if (input.startsWith("=")) {
    return {
      value: "",
      formula: input.slice(1),
      type: "str",
      style: existingStyle,
      formulaAttrs: null,
      selfClosingFormula: false,
    };
  }
  if (/^(?:true|false)$/iu.test(input.trim())) {
    return {
      value: input.trim().toUpperCase(),
      formula: null,
      type: "b",
      style: existingStyle,
      formulaAttrs: null,
      selfClosingFormula: false,
    };
  }
  if (/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/u.test(input.trim())) {
    return {
      value: input.trim(),
      formula: null,
      type: "n",
      style: existingStyle,
      formulaAttrs: null,
      selfClosingFormula: false,
    };
  }
  return {
    value: input,
    formula: null,
    type: "inlineStr",
    style: existingStyle,
    formulaAttrs: null,
    selfClosingFormula: false,
  };
};

const renderSheetDataXml = (rows: Map<number, Map<number, ParsedCell>>): string => {
  const sortedRows = [...rows.keys()].toSorted((a, b) => a - b);
  const rowXmlParts: string[] = [];
  for (const r of sortedRows) {
    const rowMap = rows.get(r);
    if (!rowMap || rowMap.size === 0) continue;
    const sortedCols = [...rowMap.keys()].toSorted((a, b) => a - b);
    const cellParts: string[] = [];
    for (const c of sortedCols) {
      const cell = rowMap.get(c);
      if (!cell) continue;
      const ref = `${columnIndexToLetters(c)}${r + 1}`;
      const styleAttr = cell.style !== null ? ` s="${xmlEncode(cell.style)}"` : "";
      if (cell.formula !== null) {
        const fAttrs = cell.formulaAttrs ?? "";
        const fTag = cell.selfClosingFormula
          ? `<f${fAttrs}/>`
          : `<f${fAttrs}>${xmlEncode(cell.formula)}</f>`;
        const typeAttr =
          cell.type === "e"
            ? ' t="e"'
            : cell.type === "b"
              ? ' t="b"'
              : cell.type === "n"
                ? ""
                : ' t="str"';
        const valTag =
          cell.type === "b"
            ? `<v>${cell.value === "TRUE" ? "1" : "0"}</v>`
            : cell.value
              ? `<v>${xmlEncode(cell.value)}</v>`
              : "";
        cellParts.push(`<c r="${ref}"${styleAttr}${typeAttr}>${fTag}${valTag}</c>`);
      } else if (cell.type === "e") {
        cellParts.push(`<c r="${ref}"${styleAttr} t="e"><v>${xmlEncode(cell.value)}</v></c>`);
      } else if (cell.type === "n") {
        cellParts.push(`<c r="${ref}"${styleAttr}><v>${xmlEncode(cell.value)}</v></c>`);
      } else if (cell.type === "b") {
        cellParts.push(
          `<c r="${ref}"${styleAttr} t="b"><v>${cell.value === "TRUE" ? "1" : "0"}</v></c>`,
        );
      } else {
        const preserve =
          cell.value.startsWith(" ") || cell.value.endsWith(" ") || cell.value.includes("\n")
            ? ' xml:space="preserve"'
            : "";
        cellParts.push(
          `<c r="${ref}"${styleAttr} t="inlineStr"><is><t${preserve}>${xmlEncode(cell.value)}</t></is></c>`,
        );
      }
    }
    if (cellParts.length > 0) {
      rowXmlParts.push(`<row r="${r + 1}">${cellParts.join("")}</row>`);
    }
  }
  return `<sheetData>${rowXmlParts.join("")}</sheetData>`;
};

const replaceSheetData = (sheetXml: string, rows: Map<number, Map<number, ParsedCell>>): string => {
  const rendered = renderSheetDataXml(rows);
  if (/<sheetData\b[^>]*\/>/u.test(sheetXml)) {
    return sheetXml.replace(/<sheetData\b[^>]*\/>/u, () => rendered);
  }
  if (/<sheetData\b[^>]*>[\s\S]*?<\/sheetData>/u.test(sheetXml)) {
    return sheetXml.replace(/<sheetData\b[^>]*>[\s\S]*?<\/sheetData>/u, () => rendered);
  }
  return sheetXml.replace(/<\/worksheet>/u, () => `${rendered}</worksheet>`);
};

const computeBounds = (
  rows: Map<number, Map<number, ParsedCell>>,
): { readonly rowCount: number; readonly columnCount: number } => {
  let maxRow = -1;
  let maxCol = -1;
  for (const [r, rowMap] of rows) {
    if (rowMap.size === 0) continue;
    if (r > maxRow) maxRow = r;
    for (const c of rowMap.keys()) {
      if (c > maxCol) maxCol = c;
    }
  }
  return { rowCount: maxRow + 1, columnCount: maxCol + 1 };
};

export interface BotSpreadsheetHooks {
  readonly resolveAgentWorkspace: (agentId: string) => string | null;
  readonly sharedRoot: () => string;
}

export const makeBotSpreadsheet = Effect.fn("OpenBot.spreadsheet")(function* (
  hooks: BotSpreadsheetHooks,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const random = yield* SecureRandom.SecureRandom;
  const fileLocks = new Map<string, { readonly lock: Semaphore.Semaphore; refCount: number }>();

  const withFileLock = <A, E, R>(
    resolvedPath: string,
    effect: Effect.Effect<A, E, R>,
  ): Effect.Effect<A, E, R> =>
    Effect.suspend(() => {
      let entry = fileLocks.get(resolvedPath);
      if (!entry) {
        entry = { lock: Semaphore.makeUnsafe(1), refCount: 0 };
        fileLocks.set(resolvedPath, entry);
      }
      const held = entry;
      held.refCount += 1;
      return held.lock.withPermit(effect).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            held.refCount -= 1;
            if (held.refCount <= 0 && fileLocks.get(resolvedPath) === held) {
              fileLocks.delete(resolvedPath);
            }
          }),
        ),
      );
    });

  const resolveConfinedPath = Effect.fn("OpenBot.spreadsheetResolvePath")(function* (
    file: OpenBotSpreadsheetFile,
  ): Effect.fn.Return<string, OpenBotChannelError> {
    const rawRoot =
      file.kind === "shared" ? hooks.sharedRoot() : hooks.resolveAgentWorkspace(file.agentId);
    if (!rawRoot) {
      return yield* notFound(
        file.kind === "shared"
          ? "Shared folder is not available."
          : `Workspace for agent ${file.agentId} not found.`,
      );
    }
    const rel = file.path.trim();
    if (!rel || rel.includes("\u0000") || path.isAbsolute(rel)) {
      return yield* refused("Spreadsheet path must be a relative path inside the workspace.");
    }
    const rootResolved = path.resolve(rawRoot);
    const candidate = path.resolve(rootResolved, rel);
    const rootWithSep = rootResolved.endsWith(path.sep)
      ? rootResolved
      : `${rootResolved}${path.sep}`;
    if (candidate !== rootResolved && !candidate.startsWith(rootWithSep)) {
      return yield* refused("Spreadsheet path escapes the allowed workspace root.");
    }
    if (path.extname(candidate).toLowerCase() !== ".xlsx") {
      return yield* refused("Only .xlsx spreadsheet files are supported.");
    }
    if (!(yield* fs.exists(candidate).pipe(Effect.orElseSucceed(() => false)))) {
      return yield* notFound(`Spreadsheet file not found: ${rel}`);
    }
    // Verify symlink targets stay within the real root directory.
    const realRoot = yield* fs
      .realPath(rootResolved)
      .pipe(Effect.mapError(() => failed("Cannot resolve workspace root.")));
    const realCandidate = yield* fs
      .realPath(candidate)
      .pipe(Effect.mapError(() => notFound(`Spreadsheet file not found: ${rel}`)));
    const realRootWithSep = realRoot.endsWith(path.sep) ? realRoot : `${realRoot}${path.sep}`;
    if (realCandidate !== realRoot && !realCandidate.startsWith(realRootWithSep)) {
      return yield* refused("Spreadsheet symlink target escapes the allowed workspace root.");
    }
    const stat = yield* fs
      .stat(realCandidate)
      .pipe(Effect.mapError(() => failed("Cannot stat spreadsheet file.")));
    if (Number(stat.size) > MAX_WORKBOOK_BYTES) {
      return yield* refused("Spreadsheet exceeds the 20 MB editing limit.");
    }
    return realCandidate;
  });

  const loadWorkbook = Effect.fn("OpenBot.spreadsheetLoadWorkbook")(function* (filePath: string) {
    const bytes = yield* fs
      .readFile(filePath)
      .pipe(Effect.mapError(() => failed("Could not read spreadsheet file.")));
    if (bytes.byteLength > MAX_WORKBOOK_BYTES) {
      return yield* refused("Spreadsheet exceeds the 20 MB editing limit.");
    }
    const entries = yield* Effect.try({
      try: () => {
        let declaredBytes = 0;
        let fileCount = 0;
        const unpacked = unzipSync(bytes, {
          filter: (file) => {
            fileCount += 1;
            declaredBytes += file.originalSize;
            if (fileCount > MAX_ARCHIVE_ENTRIES || declaredBytes > MAX_DECOMPRESSED_BYTES) {
              throw new Error("Spreadsheet archive exceeds decompressed size limit.");
            }
            return true;
          },
        });
        let actualBytes = 0;
        for (const data of Object.values(unpacked)) {
          actualBytes += data.byteLength;
          if (actualBytes > MAX_DECOMPRESSED_BYTES) {
            throw new Error("Spreadsheet archive exceeds decompressed size limit.");
          }
        }
        return unpacked;
      },
      catch: (cause) =>
        cause instanceof Error && cause.message.includes("decompressed size limit")
          ? refused("Spreadsheet exceeds the 50 MB decompressed size limit.")
          : refused("Invalid or corrupted .xlsx workbook."),
    });
    const sheets = parseWorkbookSheets(entries);
    if (sheets.length === 0) {
      return yield* refused("Workbook does not contain any readable sheets.");
    }
    const sharedStrings = parseSharedStrings(
      entries["xl/sharedStrings.xml"] ? decoder.decode(entries["xl/sharedStrings.xml"]) : undefined,
    );
    return { entries, sheets, sharedStrings };
  });

  const saveWorkbookAtomically = Effect.fn("OpenBot.spreadsheetSaveWorkbook")(function* (
    filePath: string,
    entries: Record<string, Uint8Array>,
  ) {
    const packed = yield* Effect.try({
      try: () => zipSync(entries),
      catch: () => failed("Could not encode updated .xlsx workbook."),
    });
    const tmpName = `.${path.basename(filePath)}.${yield* random.uuidV4()}.tmp`;
    const tmpPath = path.join(path.dirname(filePath), tmpName);
    yield* fs
      .writeFile(tmpPath, packed)
      .pipe(Effect.mapError(() => failed("Could not write temporary spreadsheet file.")));
    yield* fs.rename(tmpPath, filePath).pipe(
      Effect.tapError(() => fs.remove(tmpPath, { force: true }).pipe(Effect.ignore)),
      Effect.mapError(() => failed("Could not commit updated spreadsheet file.")),
    );
  });

  const action = Effect.fn("OpenBot.spreadsheetAction")(function* (
    input: OpenBotSpreadsheetAction,
  ): Effect.fn.Return<OpenBotSpreadsheetResult, OpenBotChannelError> {
    const filePath = yield* resolveConfinedPath(input.file);
    return yield* withFileLock(
      filePath,
      Effect.gen(function* () {
        const { entries, sheets, sharedStrings } = yield* loadWorkbook(filePath);
        const sheetNames = sheets.map((s) => s.name);

        const resolveSheet = Effect.fn("OpenBot.spreadsheetResolveSheet")(function* (
          requestedName?: string,
        ) {
          const ref = requestedName ? sheets.find((s) => s.name === requestedName) : sheets[0];
          if (!ref) {
            return yield* notFound(`Sheet "${requestedName ?? ""}" not found in workbook.`);
          }
          const rawBytes = entries[ref.target];
          if (!rawBytes) {
            return yield* notFound(`Worksheet data missing for "${ref.name}".`);
          }
          const xml = decoder.decode(rawBytes);
          const cells = parseSheetCells(xml, sharedStrings);
          return { ref, xml, cells };
        });

        switch (input._tag) {
          case "readSheet": {
            const { ref, cells } = yield* resolveSheet(input.sheet);
            const bounds = computeBounds(cells);
            const rowLimit = Math.min(bounds.rowCount, input.maxRows ?? DEFAULT_MAX_ROWS);
            const colLimit = Math.min(bounds.columnCount, input.maxColumns ?? DEFAULT_MAX_COLUMNS);
            const grid: string[][] = [];
            const formulas: Record<string, string> = {};
            for (let r = 0; r < rowLimit; r += 1) {
              const rowMap = cells.get(r);
              const line: string[] = [];
              for (let c = 0; c < colLimit; c += 1) {
                const cell = rowMap?.get(c);
                if (!cell) {
                  line.push("");
                } else {
                  const hasFormulaText = cell.formula !== null && cell.formula.length > 0;
                  line.push(hasFormulaText && !cell.value ? `=${cell.formula}` : cell.value);
                  if (hasFormulaText) {
                    formulas[`${r}:${c}`] = `=${cell.formula}`;
                  }
                }
              }
              grid.push(line);
            }
            return {
              _tag: "sheet" as const,
              sheetNames,
              sheet: ref.name,
              rowCount: bounds.rowCount,
              columnCount: bounds.columnCount,
              rows: grid,
              formulas,
            };
          }

          case "readCell": {
            const { cells } = yield* resolveSheet(input.sheet);
            const cell = cells.get(input.row)?.get(input.column);
            if (!cell) {
              return { _tag: "cell" as const, input: "", formula: false };
            }
            if (cell.formula !== null && cell.formula.length > 0) {
              return { _tag: "cell" as const, input: `=${cell.formula}`, formula: true };
            }
            return { _tag: "cell" as const, input: cell.value, formula: false };
          }

          case "updateCells": {
            const { ref, xml, cells } = yield* resolveSheet(input.sheet);
            for (const edit of input.edits) {
              const existingStyle = cells.get(edit.row)?.get(edit.column)?.style ?? null;
              const parsed = cellFromInput(edit.input, existingStyle);
              if (parsed === null) {
                const rowMap = cells.get(edit.row);
                rowMap?.delete(edit.column);
                if (rowMap && rowMap.size === 0) cells.delete(edit.row);
              } else {
                let rowMap = cells.get(edit.row);
                if (!rowMap) {
                  rowMap = new Map();
                  cells.set(edit.row, rowMap);
                }
                rowMap.set(edit.column, parsed);
              }
            }
            entries[ref.target] = encoder.encode(replaceSheetData(xml, cells));
            yield* saveWorkbookAtomically(filePath, entries);
            const bounds = computeBounds(cells);
            return {
              _tag: "updated" as const,
              sheet: ref.name,
              editedCount: input.edits.length,
              rowCount: bounds.rowCount,
              columnCount: bounds.columnCount,
            };
          }

          case "addRow": {
            const { ref, xml, cells } = yield* resolveSheet(input.sheet);
            const bounds = computeBounds(cells);
            const insertRow = input.atRow !== undefined ? input.atRow : bounds.rowCount;
            const nextCells = new Map<number, Map<number, ParsedCell>>();
            for (const [r, rowMap] of cells) {
              nextCells.set(r >= insertRow ? r + 1 : r, rowMap);
            }
            const inserted = new Map<number, ParsedCell>();
            for (let c = 0; c < input.values.length; c += 1) {
              const parsed = cellFromInput(input.values[c] ?? "");
              if (parsed !== null) inserted.set(c, parsed);
            }
            if (inserted.size > 0) nextCells.set(insertRow, inserted);
            entries[ref.target] = encoder.encode(replaceSheetData(xml, nextCells));
            yield* saveWorkbookAtomically(filePath, entries);
            const nextBounds = computeBounds(nextCells);
            return {
              _tag: "updated" as const,
              sheet: ref.name,
              editedCount: input.values.length,
              rowCount: nextBounds.rowCount,
              columnCount: nextBounds.columnCount,
            };
          }

          case "deleteRow": {
            const { ref, xml, cells } = yield* resolveSheet(input.sheet);
            const nextCells = new Map<number, Map<number, ParsedCell>>();
            for (const [r, rowMap] of cells) {
              if (r === input.row) continue;
              nextCells.set(r > input.row ? r - 1 : r, rowMap);
            }
            entries[ref.target] = encoder.encode(replaceSheetData(xml, nextCells));
            yield* saveWorkbookAtomically(filePath, entries);
            const nextBounds = computeBounds(nextCells);
            return {
              _tag: "updated" as const,
              sheet: ref.name,
              editedCount: 1,
              rowCount: nextBounds.rowCount,
              columnCount: nextBounds.columnCount,
            };
          }
        }
      }),
    );
  });

  return { action };
});

export type BotSpreadsheet = Effect.Success<ReturnType<typeof makeBotSpreadsheet>>;
