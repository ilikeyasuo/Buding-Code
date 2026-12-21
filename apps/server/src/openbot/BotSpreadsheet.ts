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
const MAX_RANGE_CELLS = 100_000;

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
  sharedStringIndex: number | null;
  rawInlineXml: string | null;
}

interface SheetRef {
  readonly name: string;
  readonly target: string;
}

type SheetGrid = Map<number, Map<number, ParsedCell>>;

type FormulaValue =
  | { readonly kind: "number"; readonly value: number }
  | { readonly kind: "string"; readonly value: string }
  | { readonly kind: "boolean"; readonly value: boolean }
  | { readonly kind: "empty" }
  | { readonly kind: "error"; readonly value: string };

const EXCEL_ERRORS = new Set([
  "#DIV/0!",
  "#VALUE!",
  "#REF!",
  "#NAME?",
  "#NUM!",
  "#N/A",
  "#NULL!",
  "#CYCLE!",
]);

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

const parseCellRef = (
  ref: string,
): {
  readonly row: number;
  readonly col: number;
  readonly absCol: boolean;
  readonly absRow: boolean;
} | null => {
  const match = /^(\$?)([A-Za-z]+)(\$?)(\d+)$/u.exec(ref.trim());
  if (!match) return null;
  const col = lettersToColumnIndex(match[2]!);
  const row = Number.parseInt(match[4]!, 10) - 1;
  if (col < 0 || row < 0 || !Number.isFinite(row)) return null;
  return { row, col, absCol: match[1] === "$", absRow: match[3] === "$" };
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
  const isMatch = /<is\b[^>]*>[\s\S]*?<\/is>/u.exec(inner);

  const selfClosingFormula = fSelfMatch !== null;
  const formulaAttrs = fSelfMatch
    ? (fSelfMatch[1] ?? "")
    : fPairMatch
      ? (fPairMatch[1] ?? "")
      : null;
  const formula = fSelfMatch ? "" : fPairMatch ? xmlDecode(fPairMatch[2] ?? "") : null;

  let value = "";
  let type: ParsedCell["type"] = "n";
  let sharedStringIndex: number | null = null;
  let rawInlineXml: string | null = null;

  if (tAttr === "s") {
    type = "s";
    const idx = vMatch ? Number.parseInt(vMatch[1] ?? "", 10) : -1;
    if (Number.isInteger(idx) && idx >= 0 && idx < sharedStrings.length) {
      sharedStringIndex = idx;
      value = sharedStrings[idx] ?? "";
    }
  } else if (tAttr === "inlineStr") {
    type = "inlineStr";
    rawInlineXml = isMatch ? isMatch[0] : null;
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

  return {
    value,
    formula,
    type,
    style,
    formulaAttrs,
    selfClosingFormula,
    sharedStringIndex,
    rawInlineXml,
  };
};

const parseSheetCells = (sheetXml: string, sharedStrings: readonly string[]): SheetGrid => {
  const rows: SheetGrid = new Map();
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

const emptyCell = (): ParsedCell => ({
  value: "",
  formula: null,
  type: "n",
  style: null,
  formulaAttrs: null,
  selfClosingFormula: false,
  sharedStringIndex: null,
  rawInlineXml: null,
});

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
      sharedStringIndex: null,
      rawInlineXml: null,
    };
  }
  const trimmed = input.trim();
  if (EXCEL_ERRORS.has(trimmed.toUpperCase())) {
    return {
      value: trimmed.toUpperCase(),
      formula: null,
      type: "e",
      style: existingStyle,
      formulaAttrs: null,
      selfClosingFormula: false,
      sharedStringIndex: null,
      rawInlineXml: null,
    };
  }
  if (/^(?:true|false)$/iu.test(trimmed)) {
    return {
      value: trimmed.toUpperCase(),
      formula: null,
      type: "b",
      style: existingStyle,
      formulaAttrs: null,
      selfClosingFormula: false,
      sharedStringIndex: null,
      rawInlineXml: null,
    };
  }
  if (/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/u.test(trimmed)) {
    return {
      value: trimmed,
      formula: null,
      type: "n",
      style: existingStyle,
      formulaAttrs: null,
      selfClosingFormula: false,
      sharedStringIndex: null,
      rawInlineXml: null,
    };
  }
  return {
    value: input,
    formula: null,
    type: "inlineStr",
    style: existingStyle,
    formulaAttrs: null,
    selfClosingFormula: false,
    sharedStringIndex: null,
    rawInlineXml: null,
  };
};

// ── Formula Tokenizer, Parser & Evaluator ──────────────────────────────────

type Token =
  | { readonly kind: "number"; readonly value: number }
  | { readonly kind: "string"; readonly value: string }
  | { readonly kind: "boolean"; readonly value: boolean }
  | { readonly kind: "error"; readonly value: string }
  | { readonly kind: "ident"; readonly value: string }
  | { readonly kind: "quotedSheet"; readonly value: string }
  | { readonly kind: "op"; readonly value: string }
  | { readonly kind: "lparen" }
  | { readonly kind: "rparen" }
  | { readonly kind: "comma" }
  | { readonly kind: "colon" }
  | { readonly kind: "bang" };

const tokenizeFormula = (source: string): Token[] | null => {
  const tokens: Token[] = [];
  let i = 0;
  const len = source.length;

  while (i < len) {
    const ch = source[i]!;
    if (/\s/u.test(ch)) {
      i += 1;
      continue;
    }

    if (ch === '"') {
      let str = "";
      i += 1;
      let closed = false;
      while (i < len) {
        if (source[i] === '"') {
          if (source[i + 1] === '"') {
            str += '"';
            i += 2;
            continue;
          }
          closed = true;
          i += 1;
          break;
        }
        str += source[i]!;
        i += 1;
      }
      if (!closed) return null;
      tokens.push({ kind: "string", value: str });
      continue;
    }

    if (ch === "'") {
      let name = "";
      i += 1;
      let closed = false;
      while (i < len) {
        if (source[i] === "'") {
          if (source[i + 1] === "'") {
            name += "'";
            i += 2;
            continue;
          }
          closed = true;
          i += 1;
          break;
        }
        name += source[i]!;
        i += 1;
      }
      if (!closed) return null;
      tokens.push({ kind: "quotedSheet", value: name });
      continue;
    }

    if (ch === "#") {
      const rest = source.slice(i);
      const errMatch = /^#(?:DIV\/0!|VALUE!|REF!|NAME\?|NUM!|N\/A|NULL!|CYCLE!)/iu.exec(rest);
      if (!errMatch) return null;
      tokens.push({ kind: "error", value: errMatch[0].toUpperCase() });
      i += errMatch[0].length;
      continue;
    }

    if (
      (ch >= "0" && ch <= "9") ||
      (ch === "." && i + 1 < len && source[i + 1]! >= "0" && source[i + 1]! <= "9")
    ) {
      const rest = source.slice(i);
      const numMatch = /^(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/u.exec(rest);
      if (!numMatch) return null;
      tokens.push({ kind: "number", value: Number(numMatch[0]) });
      i += numMatch[0].length;
      continue;
    }

    if (ch === "(") {
      tokens.push({ kind: "lparen" });
      i += 1;
      continue;
    }
    if (ch === ")") {
      tokens.push({ kind: "rparen" });
      i += 1;
      continue;
    }
    if (ch === ",") {
      tokens.push({ kind: "comma" });
      i += 1;
      continue;
    }
    if (ch === ":") {
      tokens.push({ kind: "colon" });
      i += 1;
      continue;
    }
    if (ch === "!") {
      tokens.push({ kind: "bang" });
      i += 1;
      continue;
    }

    const two = source.slice(i, i + 2);
    if (two === "<>" || two === "!=" || two === "<=" || two === ">=") {
      tokens.push({ kind: "op", value: two === "!=" ? "<>" : two });
      i += 2;
      continue;
    }
    if (
      ch === "+" ||
      ch === "-" ||
      ch === "*" ||
      ch === "/" ||
      ch === "^" ||
      ch === "&" ||
      ch === "=" ||
      ch === "<" ||
      ch === ">" ||
      ch === "%"
    ) {
      tokens.push({ kind: "op", value: ch });
      i += 1;
      continue;
    }

    if (/[A-Za-z_$]/u.test(ch)) {
      const rest = source.slice(i);
      const idMatch = /^[A-Za-z_$][A-Za-z0-9_.$]*/u.exec(rest);
      if (!idMatch) return null;
      const raw = idMatch[0];
      const upper = raw.toUpperCase();
      if (upper === "TRUE" || upper === "FALSE") {
        tokens.push({ kind: "boolean", value: upper === "TRUE" });
      } else {
        tokens.push({ kind: "ident", value: raw });
      }
      i += raw.length;
      continue;
    }

    return null;
  }

  return tokens;
};

type ExprNode =
  | { readonly kind: "literal"; readonly value: FormulaValue }
  | {
      readonly kind: "cell";
      readonly sheet: string | null;
      readonly row: number;
      readonly col: number;
    }
  | {
      readonly kind: "range";
      readonly sheet: string | null;
      readonly r1: number;
      readonly c1: number;
      readonly r2: number;
      readonly c2: number;
    }
  | { readonly kind: "unary"; readonly op: "+" | "-" | "%"; readonly operand: ExprNode }
  | {
      readonly kind: "binary";
      readonly op: string;
      readonly left: ExprNode;
      readonly right: ExprNode;
    }
  | { readonly kind: "call"; readonly name: string; readonly args: readonly ExprNode[] };

class FormulaParser {
  private readonly tokens: readonly Token[];
  private pos = 0;
  constructor(tokens: readonly Token[]) {
    this.tokens = tokens;
  }

  parse(): ExprNode | null {
    if (this.tokens.length === 0) return null;
    const node = this.parseComparison();
    if (!node || this.pos !== this.tokens.length) return null;
    return node;
  }

  private peek(offset = 0): Token | undefined {
    return this.tokens[this.pos + offset];
  }

  private consume(): Token | undefined {
    const tok = this.tokens[this.pos];
    this.pos += 1;
    return tok;
  }

  private parseComparison(): ExprNode | null {
    let left = this.parseConcat();
    if (!left) return null;
    for (;;) {
      const tok = this.peek();
      if (
        tok?.kind === "op" &&
        (tok.value === "=" ||
          tok.value === "<>" ||
          tok.value === "<" ||
          tok.value === "<=" ||
          tok.value === ">" ||
          tok.value === ">=")
      ) {
        this.consume();
        const right = this.parseConcat();
        if (!right) return null;
        left = { kind: "binary", op: tok.value, left, right };
      } else {
        break;
      }
    }
    return left;
  }

  private parseConcat(): ExprNode | null {
    let left = this.parseAddSub();
    if (!left) return null;
    while (this.peek()?.kind === "op" && (this.peek() as { value: string }).value === "&") {
      this.consume();
      const right = this.parseAddSub();
      if (!right) return null;
      left = { kind: "binary", op: "&", left, right };
    }
    return left;
  }

  private parseAddSub(): ExprNode | null {
    let left = this.parseMulDiv();
    if (!left) return null;
    for (;;) {
      const tok = this.peek();
      if (tok?.kind === "op" && (tok.value === "+" || tok.value === "-")) {
        this.consume();
        const right = this.parseMulDiv();
        if (!right) return null;
        left = { kind: "binary", op: tok.value, left, right };
      } else {
        break;
      }
    }
    return left;
  }

  private parseMulDiv(): ExprNode | null {
    let left = this.parsePower();
    if (!left) return null;
    for (;;) {
      const tok = this.peek();
      if (tok?.kind === "op" && (tok.value === "*" || tok.value === "/")) {
        this.consume();
        const right = this.parsePower();
        if (!right) return null;
        left = { kind: "binary", op: tok.value, left, right };
      } else {
        break;
      }
    }
    return left;
  }

  private parsePower(): ExprNode | null {
    const left = this.parseUnary();
    if (!left) return null;
    if (this.peek()?.kind === "op" && (this.peek() as { value: string }).value === "^") {
      this.consume();
      const right = this.parsePower();
      if (!right) return null;
      return { kind: "binary", op: "^", left, right };
    }
    return left;
  }

  private parseUnary(): ExprNode | null {
    const tok = this.peek();
    if (tok?.kind === "op" && (tok.value === "+" || tok.value === "-")) {
      this.consume();
      const operand = this.parseUnary();
      if (!operand) return null;
      return { kind: "unary", op: tok.value, operand };
    }
    let node = this.parsePrimary();
    if (!node) return null;
    while (this.peek()?.kind === "op" && (this.peek() as { value: string }).value === "%") {
      this.consume();
      node = { kind: "unary", op: "%", operand: node };
    }
    return node;
  }

  private parsePrimary(): ExprNode | null {
    const tok = this.peek();
    if (!tok) return null;

    if (tok.kind === "number") {
      this.consume();
      return { kind: "literal", value: { kind: "number", value: tok.value } };
    }
    if (tok.kind === "string") {
      this.consume();
      return { kind: "literal", value: { kind: "string", value: tok.value } };
    }
    if (tok.kind === "boolean") {
      this.consume();
      return { kind: "literal", value: { kind: "boolean", value: tok.value } };
    }
    if (tok.kind === "error") {
      this.consume();
      return { kind: "literal", value: { kind: "error", value: tok.value } };
    }
    if (tok.kind === "lparen") {
      this.consume();
      const inner = this.parseComparison();
      if (!inner || this.peek()?.kind !== "rparen") return null;
      this.consume();
      return inner;
    }

    if (tok.kind === "quotedSheet") {
      const sheetName = tok.value;
      if (this.peek(1)?.kind !== "bang") return null;
      this.consume();
      this.consume();
      return this.parseCellOrRange(sheetName);
    }

    if (tok.kind === "ident") {
      if (this.peek(1)?.kind === "lparen") {
        this.consume();
        this.consume();
        const args: ExprNode[] = [];
        if (this.peek()?.kind !== "rparen") {
          for (;;) {
            if (this.peek()?.kind === "comma" || this.peek()?.kind === "rparen") {
              args.push({ kind: "literal", value: { kind: "empty" } });
            } else {
              const arg = this.parseComparison();
              if (!arg) return null;
              args.push(arg);
            }
            if (this.peek()?.kind === "comma") {
              this.consume();
              continue;
            }
            break;
          }
        }
        if (this.peek()?.kind !== "rparen") return null;
        this.consume();
        return { kind: "call", name: tok.value.toUpperCase(), args };
      }

      if (this.peek(1)?.kind === "bang") {
        const sheetName = tok.value;
        this.consume();
        this.consume();
        return this.parseCellOrRange(sheetName);
      }

      return this.parseCellOrRange(null);
    }

    return null;
  }

  private parseCellOrRange(sheet: string | null): ExprNode | null {
    const startTok = this.peek();
    if (!startTok || startTok.kind !== "ident") {
      if (startTok?.kind === "error") {
        this.consume();
        return { kind: "literal", value: { kind: "error", value: startTok.value } };
      }
      return null;
    }
    const startRef = parseCellRef(startTok.value);
    if (!startRef) {
      this.consume();
      return { kind: "literal", value: { kind: "error", value: "#NAME?" } };
    }
    this.consume();

    if (this.peek()?.kind === "colon") {
      this.consume();
      const endTok = this.peek();
      if (!endTok || endTok.kind !== "ident") return null;
      const endRef = parseCellRef(endTok.value);
      if (!endRef) return null;
      this.consume();
      return {
        kind: "range",
        sheet,
        r1: Math.min(startRef.row, endRef.row),
        c1: Math.min(startRef.col, endRef.col),
        r2: Math.max(startRef.row, endRef.row),
        c2: Math.max(startRef.col, endRef.col),
      };
    }

    return { kind: "cell", sheet, row: startRef.row, col: startRef.col };
  }
}

const errVal = (value: string): FormulaValue => ({ kind: "error", value });

const toNumber = (
  val: FormulaValue,
):
  | { readonly ok: true; readonly value: number }
  | { readonly ok: false; readonly error: FormulaValue } => {
  switch (val.kind) {
    case "number":
      return { ok: true, value: val.value };
    case "empty":
      return { ok: true, value: 0 };
    case "boolean":
      return { ok: true, value: val.value ? 1 : 0 };
    case "string": {
      const trimmed = val.value.trim();
      if (!trimmed) return { ok: false, error: errVal("#VALUE!") };
      const parsed = Number(trimmed);
      return Number.isFinite(parsed)
        ? { ok: true, value: parsed }
        : { ok: false, error: errVal("#VALUE!") };
    }
    case "error":
      return { ok: false, error: val };
  }
};

const toStringVal = (
  val: FormulaValue,
):
  | { readonly ok: true; readonly value: string }
  | { readonly ok: false; readonly error: FormulaValue } => {
  switch (val.kind) {
    case "string":
      return { ok: true, value: val.value };
    case "number":
      return { ok: true, value: formatNumberResult(val.value) };
    case "boolean":
      return { ok: true, value: val.value ? "TRUE" : "FALSE" };
    case "empty":
      return { ok: true, value: "" };
    case "error":
      return { ok: false, error: val };
  }
};

const toBoolean = (
  val: FormulaValue,
):
  | { readonly ok: true; readonly value: boolean }
  | { readonly ok: false; readonly error: FormulaValue } => {
  switch (val.kind) {
    case "boolean":
      return { ok: true, value: val.value };
    case "number":
      return { ok: true, value: val.value !== 0 };
    case "empty":
      return { ok: true, value: false };
    case "string": {
      const upper = val.value.trim().toUpperCase();
      if (upper === "TRUE") return { ok: true, value: true };
      if (upper === "FALSE") return { ok: true, value: false };
      return { ok: false, error: errVal("#VALUE!") };
    }
    case "error":
      return { ok: false, error: val };
  }
};

const formatNumberResult = (n: number): string => {
  if (!Number.isFinite(n)) return "#NUM!";
  const cleaned = Object.is(n, -0) ? 0 : Number(n.toPrecision(15));
  return String(cleaned);
};

const compareValues = (a: FormulaValue, b: FormulaValue): number => {
  if (a.kind === "empty" && b.kind === "empty") return 0;
  if (a.kind === "empty") {
    if (b.kind === "number") return 0 - b.value;
    if (b.kind === "string") return "".localeCompare(b.value);
    if (b.kind === "boolean") return b.value ? -1 : 0;
  }
  if (b.kind === "empty") return -compareValues(b, a);
  if (a.kind === "number" && b.kind === "number") return a.value - b.value;
  if (a.kind === "string" && b.kind === "string") {
    const al = a.value.toLowerCase();
    const bl = b.value.toLowerCase();
    return al < bl ? -1 : al > bl ? 1 : 0;
  }
  if (a.kind === "boolean" && b.kind === "boolean") return Number(a.value) - Number(b.value);
  const rank = (v: FormulaValue) => (v.kind === "number" ? 0 : v.kind === "string" ? 1 : 2);
  return rank(a) - rank(b);
};

const matchesCriteria = (cellVal: FormulaValue, criteria: FormulaValue): boolean => {
  if (criteria.kind === "error")
    return cellVal.kind === "error" && cellVal.value === criteria.value;
  if (criteria.kind === "string") {
    const match = /^(<=|>=|<>|!=|=|<|>)(.*)$/u.exec(criteria.value);
    if (match) {
      const op = match[1] === "!=" ? "<>" : match[1]!;
      const rhsRaw = match[2]!;
      const num = Number(rhsRaw);
      const rhs: FormulaValue =
        rhsRaw.trim() !== "" && Number.isFinite(num)
          ? { kind: "number", value: num }
          : /^(?:true|false)$/iu.test(rhsRaw.trim())
            ? { kind: "boolean", value: rhsRaw.trim().toUpperCase() === "TRUE" }
            : { kind: "string", value: rhsRaw };
      const cmp = compareValues(cellVal, rhs);
      switch (op) {
        case "=":
          return cmp === 0;
        case "<>":
          return cmp !== 0;
        case "<":
          return cmp < 0;
        case "<=":
          return cmp <= 0;
        case ">":
          return cmp > 0;
        case ">=":
          return cmp >= 0;
      }
    }
    return compareValues(cellVal, criteria) === 0;
  }
  return compareValues(cellVal, criteria) === 0;
};

class WorkbookEvaluator {
  private readonly cache = new Map<string, FormulaValue>();
  private readonly visiting = new Set<string>();
  private readonly sheetsByLower = new Map<
    string,
    { readonly name: string; readonly grid: SheetGrid }
  >();

  constructor(sheets: ReadonlyMap<string, SheetGrid>) {
    for (const [name, grid] of sheets) {
      this.sheetsByLower.set(name.toLowerCase(), { name, grid });
    }
  }

  evaluateCell(sheetName: string, row: number, col: number): FormulaValue {
    const resolved = this.sheetsByLower.get(sheetName.toLowerCase());
    if (!resolved) return errVal("#REF!");
    const key = `${resolved.name}!${row}:${col}`;
    const cached = this.cache.get(key);
    if (cached) return cached;
    if (this.visiting.has(key)) return errVal("#CYCLE!");

    const cell = resolved.grid.get(row)?.get(col);
    if (!cell) {
      const empty: FormulaValue = { kind: "empty" };
      this.cache.set(key, empty);
      return empty;
    }

    if (cell.formula !== null && cell.formula.length > 0 && !cell.selfClosingFormula) {
      this.visiting.add(key);
      let result: FormulaValue;
      try {
        result = this.evaluateFormula(resolved.name, cell.formula);
      } finally {
        this.visiting.delete(key);
      }
      this.cache.set(key, result);
      return result;
    }

    const literal = this.cellStoredValue(cell);
    this.cache.set(key, literal);
    return literal;
  }

  private cellStoredValue(cell: ParsedCell): FormulaValue {
    if (cell.type === "e") return errVal(cell.value || "#VALUE!");
    if (cell.type === "b") return { kind: "boolean", value: cell.value === "TRUE" };
    if (cell.type === "n") {
      if (cell.value === "") return { kind: "empty" };
      const num = Number(cell.value);
      return Number.isFinite(num)
        ? { kind: "number", value: num }
        : { kind: "string", value: cell.value };
    }
    if (cell.value === "") return { kind: "empty" };
    return { kind: "string", value: cell.value };
  }

  evaluateFormula(sheetName: string, formula: string): FormulaValue {
    const tokens = tokenizeFormula(formula);
    if (!tokens) return errVal("#VALUE!");
    const ast = new FormulaParser(tokens).parse();
    if (!ast) return errVal("#VALUE!");
    return this.evalNode(sheetName, ast);
  }

  private expandRange(
    currentSheet: string,
    node: Extract<ExprNode, { kind: "range" }>,
  ):
    | { readonly ok: true; readonly values: FormulaValue[] }
    | { readonly ok: false; readonly error: FormulaValue } {
    const targetName = node.sheet ?? currentSheet;
    if (!this.sheetsByLower.has(targetName.toLowerCase())) {
      return { ok: false, error: errVal("#REF!") };
    }
    const count = (node.r2 - node.r1 + 1) * (node.c2 - node.c1 + 1);
    if (count > MAX_RANGE_CELLS) {
      return { ok: false, error: errVal("#NUM!") };
    }
    const values: FormulaValue[] = [];
    for (let r = node.r1; r <= node.r2; r += 1) {
      for (let c = node.c1; c <= node.c2; c += 1) {
        values.push(this.evaluateCell(targetName, r, c));
      }
    }
    return { ok: true, values };
  }

  private evalNode(sheetName: string, node: ExprNode): FormulaValue {
    switch (node.kind) {
      case "literal":
        return node.value;

      case "cell":
        return this.evaluateCell(node.sheet ?? sheetName, node.row, node.col);

      case "range":
        return errVal("#VALUE!");

      case "unary": {
        const val = this.evalNode(sheetName, node.operand);
        const num = toNumber(val);
        if (!num.ok) return num.error;
        if (node.op === "-") return { kind: "number", value: -num.value };
        if (node.op === "%") return { kind: "number", value: num.value / 100 };
        return { kind: "number", value: num.value };
      }

      case "binary": {
        const left = this.evalNode(sheetName, node.left);
        if (left.kind === "error") return left;
        const right = this.evalNode(sheetName, node.right);
        if (right.kind === "error") return right;

        if (node.op === "&") {
          const ls = toStringVal(left);
          if (!ls.ok) return ls.error;
          const rs = toStringVal(right);
          if (!rs.ok) return rs.error;
          return { kind: "string", value: ls.value + rs.value };
        }

        if (
          node.op === "=" ||
          node.op === "<>" ||
          node.op === "<" ||
          node.op === "<=" ||
          node.op === ">" ||
          node.op === ">="
        ) {
          const cmp = compareValues(left, right);
          const result =
            node.op === "="
              ? cmp === 0
              : node.op === "<>"
                ? cmp !== 0
                : node.op === "<"
                  ? cmp < 0
                  : node.op === "<="
                    ? cmp <= 0
                    : node.op === ">"
                      ? cmp > 0
                      : cmp >= 0;
          return { kind: "boolean", value: result };
        }

        const ln = toNumber(left);
        if (!ln.ok) return ln.error;
        const rn = toNumber(right);
        if (!rn.ok) return rn.error;
        let out: number;
        switch (node.op) {
          case "+":
            out = ln.value + rn.value;
            break;
          case "-":
            out = ln.value - rn.value;
            break;
          case "*":
            out = ln.value * rn.value;
            break;
          case "/":
            if (rn.value === 0) return errVal("#DIV/0!");
            out = ln.value / rn.value;
            break;
          case "^":
            out = Math.pow(ln.value, rn.value);
            break;
          default:
            return errVal("#VALUE!");
        }
        return Number.isFinite(out) ? { kind: "number", value: out } : errVal("#NUM!");
      }

      case "call":
        return this.evalCall(sheetName, node.name, node.args);
    }
  }

  private collectArgValues(
    sheetName: string,
    args: readonly ExprNode[],
  ):
    | {
        readonly ok: true;
        readonly items: Array<{ readonly value: FormulaValue; readonly fromRange: boolean }>;
      }
    | { readonly ok: false; readonly error: FormulaValue } {
    const items: Array<{ readonly value: FormulaValue; readonly fromRange: boolean }> = [];
    for (const arg of args) {
      if (arg.kind === "range") {
        const expanded = this.expandRange(sheetName, arg);
        if (!expanded.ok) return expanded;
        for (const value of expanded.values) {
          if (value.kind === "error") return { ok: false, error: value };
          items.push({ value, fromRange: true });
        }
      } else {
        const value = this.evalNode(sheetName, arg);
        if (value.kind === "error") return { ok: false, error: value };
        items.push({ value, fromRange: false });
      }
    }
    return { ok: true, items };
  }

  private evalCall(sheetName: string, name: string, args: readonly ExprNode[]): FormulaValue {
    switch (name) {
      case "IF": {
        if (args.length < 2 || args.length > 3) return errVal("#VALUE!");
        const cond = this.evalNode(sheetName, args[0]!);
        const bool = toBoolean(cond);
        if (!bool.ok) return bool.error;
        if (bool.value) return this.evalNode(sheetName, args[1]!);
        return args[2] ? this.evalNode(sheetName, args[2]) : { kind: "boolean", value: false };
      }

      case "IFERROR": {
        if (args.length !== 2) return errVal("#VALUE!");
        const primary = this.evalNode(sheetName, args[0]!);
        return primary.kind === "error" ? this.evalNode(sheetName, args[1]!) : primary;
      }

      case "SUM": {
        const collected = this.collectArgValues(sheetName, args);
        if (!collected.ok) return collected.error;
        let total = 0;
        for (const item of collected.items) {
          if (item.fromRange) {
            if (item.value.kind === "number") total += item.value.value;
          } else if (item.value.kind !== "empty") {
            const num = toNumber(item.value);
            if (!num.ok) return num.error;
            total += num.value;
          }
        }
        return { kind: "number", value: total };
      }

      case "AVERAGE": {
        const collected = this.collectArgValues(sheetName, args);
        if (!collected.ok) return collected.error;
        let total = 0;
        let count = 0;
        for (const item of collected.items) {
          if (item.fromRange) {
            if (item.value.kind === "number") {
              total += item.value.value;
              count += 1;
            }
          } else if (item.value.kind !== "empty") {
            const num = toNumber(item.value);
            if (!num.ok) return num.error;
            total += num.value;
            count += 1;
          }
        }
        return count === 0 ? errVal("#DIV/0!") : { kind: "number", value: total / count };
      }

      case "MIN":
      case "MAX": {
        const collected = this.collectArgValues(sheetName, args);
        if (!collected.ok) return collected.error;
        let best: number | null = null;
        for (const item of collected.items) {
          let candidate: number | null = null;
          if (item.fromRange) {
            if (item.value.kind === "number") candidate = item.value.value;
          } else if (item.value.kind !== "empty") {
            const num = toNumber(item.value);
            if (!num.ok) return num.error;
            candidate = num.value;
          }
          if (candidate !== null) {
            best =
              best === null
                ? candidate
                : name === "MIN"
                  ? Math.min(best, candidate)
                  : Math.max(best, candidate);
          }
        }
        return { kind: "number", value: best ?? 0 };
      }

      case "COUNT": {
        let count = 0;
        for (const arg of args) {
          if (arg.kind === "range") {
            const expanded = this.expandRange(sheetName, arg);
            if (!expanded.ok) return expanded.error;
            for (const val of expanded.values) {
              if (val.kind === "number") count += 1;
            }
          } else {
            const val = this.evalNode(sheetName, arg);
            if (val.kind === "number" || val.kind === "boolean") {
              count += 1;
            } else if (
              val.kind === "string" &&
              val.value.trim() !== "" &&
              Number.isFinite(Number(val.value))
            ) {
              count += 1;
            }
          }
        }
        return { kind: "number", value: count };
      }

      case "COUNTA": {
        let count = 0;
        for (const arg of args) {
          if (arg.kind === "range") {
            const expanded = this.expandRange(sheetName, arg);
            if (!expanded.ok) return expanded.error;
            for (const val of expanded.values) {
              if (val.kind !== "empty") count += 1;
            }
          } else {
            const val = this.evalNode(sheetName, arg);
            if (val.kind !== "empty") count += 1;
          }
        }
        return { kind: "number", value: count };
      }

      case "ROUND": {
        if (args.length < 1 || args.length > 2) return errVal("#VALUE!");
        const n = toNumber(this.evalNode(sheetName, args[0]!));
        if (!n.ok) return n.error;
        const d = args[1]
          ? toNumber(this.evalNode(sheetName, args[1]))
          : { ok: true as const, value: 0 };
        if (!d.ok) return d.error;
        const digits = Math.trunc(d.value);
        const factor = Math.pow(10, digits);
        if (!Number.isFinite(factor) || factor === 0) return errVal("#NUM!");
        const rounded =
          n.value >= 0
            ? Math.round(n.value * factor) / factor
            : -Math.round(-n.value * factor) / factor;
        return { kind: "number", value: rounded };
      }

      case "ABS": {
        if (args.length !== 1) return errVal("#VALUE!");
        const n = toNumber(this.evalNode(sheetName, args[0]!));
        if (!n.ok) return n.error;
        return { kind: "number", value: Math.abs(n.value) };
      }

      case "INT": {
        if (args.length !== 1) return errVal("#VALUE!");
        const n = toNumber(this.evalNode(sheetName, args[0]!));
        if (!n.ok) return n.error;
        return { kind: "number", value: Math.floor(n.value) };
      }

      case "FLOOR":
      case "CEILING": {
        if (args.length < 1 || args.length > 2) return errVal("#VALUE!");
        const n = toNumber(this.evalNode(sheetName, args[0]!));
        if (!n.ok) return n.error;
        const sig = args[1]
          ? toNumber(this.evalNode(sheetName, args[1]))
          : { ok: true as const, value: 1 };
        if (!sig.ok) return sig.error;
        if (sig.value === 0)
          return name === "FLOOR" ? errVal("#DIV/0!") : { kind: "number", value: 0 };
        const result =
          name === "FLOOR"
            ? Math.floor(n.value / sig.value) * sig.value
            : Math.ceil(n.value / sig.value) * sig.value;
        return { kind: "number", value: result };
      }

      case "MOD": {
        if (args.length !== 2) return errVal("#VALUE!");
        const n = toNumber(this.evalNode(sheetName, args[0]!));
        if (!n.ok) return n.error;
        const d = toNumber(this.evalNode(sheetName, args[1]!));
        if (!d.ok) return d.error;
        if (d.value === 0) return errVal("#DIV/0!");
        return { kind: "number", value: n.value - d.value * Math.floor(n.value / d.value) };
      }

      case "POWER": {
        if (args.length !== 2) return errVal("#VALUE!");
        const base = toNumber(this.evalNode(sheetName, args[0]!));
        if (!base.ok) return base.error;
        const exp = toNumber(this.evalNode(sheetName, args[1]!));
        if (!exp.ok) return exp.error;
        const out = Math.pow(base.value, exp.value);
        return Number.isFinite(out) ? { kind: "number", value: out } : errVal("#NUM!");
      }

      case "SQRT": {
        if (args.length !== 1) return errVal("#VALUE!");
        const n = toNumber(this.evalNode(sheetName, args[0]!));
        if (!n.ok) return n.error;
        if (n.value < 0) return errVal("#NUM!");
        return { kind: "number", value: Math.sqrt(n.value) };
      }

      case "CONCAT":
      case "CONCATENATE": {
        const collected = this.collectArgValues(sheetName, args);
        if (!collected.ok) return collected.error;
        const parts: string[] = [];
        for (const item of collected.items) {
          const s = toStringVal(item.value);
          if (!s.ok) return s.error;
          parts.push(s.value);
        }
        return { kind: "string", value: parts.join("") };
      }

      case "LEN": {
        if (args.length !== 1) return errVal("#VALUE!");
        const s = toStringVal(this.evalNode(sheetName, args[0]!));
        if (!s.ok) return s.error;
        return { kind: "number", value: s.value.length };
      }

      case "LOWER":
      case "UPPER":
      case "TRIM": {
        if (args.length !== 1) return errVal("#VALUE!");
        const s = toStringVal(this.evalNode(sheetName, args[0]!));
        if (!s.ok) return s.error;
        const out =
          name === "LOWER"
            ? s.value.toLowerCase()
            : name === "UPPER"
              ? s.value.toUpperCase()
              : s.value.trim().replace(/\s+/gu, " ");
        return { kind: "string", value: out };
      }

      case "AND":
      case "OR": {
        const collected = this.collectArgValues(sheetName, args);
        if (!collected.ok) return collected.error;
        let sawBool = false;
        let acc = name === "AND";
        for (const item of collected.items) {
          if (item.fromRange && (item.value.kind === "empty" || item.value.kind === "string")) {
            continue;
          }
          const b = toBoolean(item.value);
          if (!b.ok) return b.error;
          sawBool = true;
          acc = name === "AND" ? acc && b.value : acc || b.value;
        }
        return sawBool ? { kind: "boolean", value: acc } : errVal("#VALUE!");
      }

      case "NOT": {
        if (args.length !== 1) return errVal("#VALUE!");
        const b = toBoolean(this.evalNode(sheetName, args[0]!));
        if (!b.ok) return b.error;
        return { kind: "boolean", value: !b.value };
      }

      case "COUNTIF": {
        if (args.length !== 2 || args[0]?.kind !== "range") return errVal("#VALUE!");
        const expanded = this.expandRange(sheetName, args[0]);
        if (!expanded.ok) return expanded.error;
        const criteria = this.evalNode(sheetName, args[1]!);
        let count = 0;
        for (const val of expanded.values) {
          if (matchesCriteria(val, criteria)) count += 1;
        }
        return { kind: "number", value: count };
      }

      case "SUMIF": {
        if (args.length < 2 || args.length > 3 || args[0]?.kind !== "range")
          return errVal("#VALUE!");
        const condRange = this.expandRange(sheetName, args[0]);
        if (!condRange.ok) return condRange.error;
        const criteria = this.evalNode(sheetName, args[1]!);
        const sumRangeNode = args[2];
        const sumValues =
          sumRangeNode && sumRangeNode.kind === "range"
            ? this.expandRange(sheetName, sumRangeNode)
            : condRange;
        if (!sumValues.ok) return sumValues.error;
        let total = 0;
        for (let i = 0; i < condRange.values.length; i += 1) {
          if (matchesCriteria(condRange.values[i]!, criteria)) {
            const v = sumValues.values[i];
            if (v?.kind === "number") total += v.value;
          }
        }
        return { kind: "number", value: total };
      }

      default:
        return errVal("#NAME?");
    }
  }
}

const applyFormulaValueToCell = (cell: ParsedCell, evaluated: FormulaValue): void => {
  switch (evaluated.kind) {
    case "number":
      cell.type = "n";
      cell.value = formatNumberResult(evaluated.value);
      break;
    case "boolean":
      cell.type = "b";
      cell.value = evaluated.value ? "TRUE" : "FALSE";
      break;
    case "string":
      cell.type = "str";
      cell.value = evaluated.value;
      break;
    case "empty":
      cell.type = "n";
      cell.value = "";
      break;
    case "error":
      cell.type = "e";
      cell.value = evaluated.value;
      break;
  }
};

const recalculateWorkbookSheets = (sheets: ReadonlyMap<string, SheetGrid>): Set<string> => {
  const evaluator = new WorkbookEvaluator(sheets);
  const dirtySheets = new Set<string>();
  for (const [sheetName, grid] of sheets) {
    for (const [r, rowMap] of grid) {
      for (const [c, cell] of rowMap) {
        if (cell.formula !== null && cell.formula.length > 0 && !cell.selfClosingFormula) {
          const prevType = cell.type;
          const prevValue = cell.value;
          const evaluated = evaluator.evaluateCell(sheetName, r, c);
          applyFormulaValueToCell(cell, evaluated);
          if (cell.type !== prevType || cell.value !== prevValue) {
            dirtySheets.add(sheetName);
          }
        }
      }
    }
  }
  return dirtySheets;
};

// Shifts relative cell references inside a formula on row/column insert or delete.
// Leaves quoted strings and cross-sheet references pointing to other sheets untouched.
const shiftFormulaReferences = (
  formula: string,
  targetSheetName: string,
  currentSheetName: string,
  axis: "row" | "col",
  atIndex: number,
  delta: 1 | -1,
): string => {
  const isSameSheet = targetSheetName.toLowerCase() === currentSheetName.toLowerCase();
  let out = "";
  let i = 0;
  while (i < formula.length) {
    const ch = formula[i]!;
    if (ch === '"') {
      const start = i;
      i += 1;
      while (i < formula.length) {
        if (formula[i] === '"') {
          if (formula[i + 1] === '"') {
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        i += 1;
      }
      out += formula.slice(start, i);
      continue;
    }

    // Match optional sheet prefix followed by cell ref or range
    const rest = formula.slice(i);
    const refMatch =
      /^(?:('(?:[^']|'')+'|[A-Za-z_][A-Za-z0-9_.]*)!)?(\$?[A-Za-z]+\$?\d+)(?::(\$?[A-Za-z]+\$?\d+))?(?![A-Za-z0-9_(])/u.exec(
        rest,
      );
    if (refMatch) {
      const rawSheet = refMatch[1];
      const sheetName = rawSheet
        ? rawSheet.startsWith("'")
          ? rawSheet.slice(1, -1).replaceAll("''", "'")
          : rawSheet
        : null;
      const applies =
        sheetName !== null
          ? sheetName.toLowerCase() === targetSheetName.toLowerCase()
          : isSameSheet;
      if (applies) {
        const shiftOne = (token: string): string => {
          const parsed = parseCellRef(token);
          if (!parsed) return token;
          let { row, col } = parsed;
          if (axis === "row" && !parsed.absRow) {
            if (delta === -1 && row === atIndex) return "#REF!";
            if (row >= atIndex) row += delta;
          } else if (axis === "col" && !parsed.absCol) {
            if (delta === -1 && col === atIndex) return "#REF!";
            if (col >= atIndex) col += delta;
          }
          if (row < 0 || col < 0) return "#REF!";
          return `${parsed.absCol ? "$" : ""}${columnIndexToLetters(col)}${parsed.absRow ? "$" : ""}${row + 1}`;
        };
        const prefix = rawSheet ? `${rawSheet}!` : "";
        const left = shiftOne(refMatch[2]!);
        const right = refMatch[3] ? shiftOne(refMatch[3]) : null;
        if (left === "#REF!" || right === "#REF!") {
          out += "#REF!";
        } else {
          out += right ? `${prefix}${left}:${right}` : `${prefix}${left}`;
        }
      } else {
        out += refMatch[0];
      }
      i += refMatch[0].length;
      continue;
    }

    out += ch;
    i += 1;
  }
  return out;
};

const shiftAllSheetFormulas = (
  allSheets: ReadonlyMap<string, SheetGrid>,
  targetSheetName: string,
  axis: "row" | "col",
  atIndex: number,
  delta: 1 | -1,
): Set<string> => {
  const modified = new Set<string>();
  for (const [sheetName, grid] of allSheets) {
    for (const rowMap of grid.values()) {
      for (const cell of rowMap.values()) {
        if (cell.formula !== null && cell.formula.length > 0 && !cell.selfClosingFormula) {
          const shifted = shiftFormulaReferences(
            cell.formula,
            targetSheetName,
            sheetName,
            axis,
            atIndex,
            delta,
          );
          if (shifted !== cell.formula) {
            cell.formula = shifted;
            modified.add(sheetName);
          }
        }
      }
    }
  }
  return modified;
};

const renderSheetDataXml = (rows: SheetGrid): string => {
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
            : cell.value !== ""
              ? `<v>${xmlEncode(cell.value)}</v>`
              : "";
        cellParts.push(`<c r="${ref}"${styleAttr}${typeAttr}>${fTag}${valTag}</c>`);
      } else if (cell.type === "s" && cell.sharedStringIndex !== null) {
        cellParts.push(`<c r="${ref}"${styleAttr} t="s"><v>${cell.sharedStringIndex}</v></c>`);
      } else if (cell.type === "e") {
        cellParts.push(`<c r="${ref}"${styleAttr} t="e"><v>${xmlEncode(cell.value)}</v></c>`);
      } else if (cell.type === "n") {
        cellParts.push(
          cell.value === ""
            ? `<c r="${ref}"${styleAttr}/>`
            : `<c r="${ref}"${styleAttr}><v>${xmlEncode(cell.value)}</v></c>`,
        );
      } else if (cell.type === "b") {
        cellParts.push(
          `<c r="${ref}"${styleAttr} t="b"><v>${cell.value === "TRUE" ? "1" : "0"}</v></c>`,
        );
      } else if (cell.type === "inlineStr" && cell.rawInlineXml !== null) {
        cellParts.push(`<c r="${ref}"${styleAttr} t="inlineStr">${cell.rawInlineXml}</c>`);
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

const computeBounds = (
  rows: SheetGrid,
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

const updateDimensionTag = (sheetXml: string, rows: SheetGrid): string => {
  const bounds = computeBounds(rows);
  if (bounds.rowCount === 0 || bounds.columnCount === 0) {
    if (/<dimension\b[^>]*\/>/u.test(sheetXml)) {
      return sheetXml.replace(/<dimension\b[^>]*\/>/u, () => '<dimension ref="A1"/>');
    }
    if (/<dimension\b[^>]*>[\s\S]*?<\/dimension>/u.test(sheetXml)) {
      return sheetXml.replace(
        /<dimension\b[^>]*>[\s\S]*?<\/dimension>/u,
        () => '<dimension ref="A1"/>',
      );
    }
    return sheetXml;
  }
  const endRef = `${columnIndexToLetters(bounds.columnCount - 1)}${bounds.rowCount}`;
  const dimRef = endRef === "A1" ? "A1" : `A1:${endRef}`;
  if (/<dimension\b[^>]*\/>/u.test(sheetXml)) {
    return sheetXml.replace(/<dimension\b[^>]*\/>/u, () => `<dimension ref="${dimRef}"/>`);
  }
  if (/<dimension\b[^>]*>[\s\S]*?<\/dimension>/u.test(sheetXml)) {
    return sheetXml.replace(
      /<dimension\b[^>]*>[\s\S]*?<\/dimension>/u,
      () => `<dimension ref="${dimRef}"/>`,
    );
  }
  if (/(<sheetViews\b|<sheetFormatPr\b|<cols\b|<sheetData\b)/u.test(sheetXml)) {
    return sheetXml.replace(
      /(<sheetViews\b|<sheetFormatPr\b|<cols\b|<sheetData\b)/u,
      `<dimension ref="${dimRef}"/>$1`,
    );
  }
  return sheetXml;
};

const replaceSheetData = (sheetXml: string, rows: SheetGrid): string => {
  const withDim = updateDimensionTag(sheetXml, rows);
  const rendered = renderSheetDataXml(rows);
  if (/<sheetData\b[^>]*\/>/u.test(withDim)) {
    return withDim.replace(/<sheetData\b[^>]*\/>/u, () => rendered);
  }
  if (/<sheetData\b[^>]*>[\s\S]*?<\/sheetData>/u.test(withDim)) {
    return withDim.replace(/<sheetData\b[^>]*>[\s\S]*?<\/sheetData>/u, () => rendered);
  }
  return withDim.replace(/<\/worksheet>/u, () => `${rendered}</worksheet>`);
};

export interface BotSpreadsheetHooks {
  readonly resolveAgentWorkspace: (agentId: string) => string | null;
  readonly sharedRoot: () => string;
}

export interface BotSpreadsheetAddColumnInput {
  readonly file: OpenBotSpreadsheetFile;
  readonly sheet: string;
  readonly values: readonly string[];
  readonly atColumn?: number;
}

export interface BotSpreadsheetDeleteColumnInput {
  readonly file: OpenBotSpreadsheetFile;
  readonly sheet: string;
  readonly column: number;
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
    const sheetXmlByName = new Map<string, string>();
    const sheetGrids = new Map<string, SheetGrid>();
    for (const ref of sheets) {
      const rawBytes = entries[ref.target];
      if (!rawBytes) continue;
      const xml = decoder.decode(rawBytes);
      sheetXmlByName.set(ref.name, xml);
      sheetGrids.set(ref.name, parseSheetCells(xml, sharedStrings));
    }
    return { entries, sheets, sharedStrings, sheetXmlByName, sheetGrids };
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

  const flushModifiedSheets = (
    entries: Record<string, Uint8Array>,
    sheets: readonly SheetRef[],
    sheetXmlByName: ReadonlyMap<string, string>,
    sheetGrids: ReadonlyMap<string, SheetGrid>,
    dirtyNames: ReadonlySet<string>,
  ): void => {
    for (const ref of sheets) {
      if (!dirtyNames.has(ref.name)) continue;
      const xml = sheetXmlByName.get(ref.name);
      const grid = sheetGrids.get(ref.name);
      if (xml === undefined || !grid) continue;
      entries[ref.target] = encoder.encode(replaceSheetData(xml, grid));
    }
  };

  const addColumn = Effect.fn("OpenBot.spreadsheetAddColumn")(function* (
    input: BotSpreadsheetAddColumnInput,
  ): Effect.fn.Return<Extract<OpenBotSpreadsheetResult, { _tag: "updated" }>, OpenBotChannelError> {
    const filePath = yield* resolveConfinedPath(input.file);
    return yield* withFileLock(
      filePath,
      Effect.gen(function* () {
        const { entries, sheets, sheetXmlByName, sheetGrids } = yield* loadWorkbook(filePath);
        const ref = sheets.find((s) => s.name === input.sheet);
        if (!ref) return yield* notFound(`Sheet "${input.sheet}" not found in workbook.`);
        const cells = sheetGrids.get(ref.name);
        if (!cells) return yield* notFound(`Worksheet data missing for "${ref.name}".`);
        const bounds = computeBounds(cells);
        const insertCol =
          input.atColumn !== undefined && input.atColumn >= 0 ? input.atColumn : bounds.columnCount;

        const nextCells: SheetGrid = new Map();
        for (const [r, rowMap] of cells) {
          const shiftedRow = new Map<number, ParsedCell>();
          for (const [c, cell] of rowMap) {
            shiftedRow.set(c >= insertCol ? c + 1 : c, cell);
          }
          nextCells.set(r, shiftedRow);
        }
        for (let r = 0; r < input.values.length; r += 1) {
          const parsed = cellFromInput(input.values[r] ?? "");
          if (parsed !== null) {
            let rowMap = nextCells.get(r);
            if (!rowMap) {
              rowMap = new Map();
              nextCells.set(r, rowMap);
            }
            rowMap.set(insertCol, parsed);
          }
        }
        const provisionalBounds = computeBounds(nextCells);
        if (provisionalBounds.columnCount <= insertCol) {
          let firstRow = nextCells.get(0);
          if (!firstRow) {
            firstRow = new Map();
            nextCells.set(0, firstRow);
          }
          firstRow.set(insertCol, emptyCell());
          if (input.values.length > 1 && provisionalBounds.rowCount < input.values.length) {
            const lastRowIndex = input.values.length - 1;
            let lastRow = nextCells.get(lastRowIndex);
            if (!lastRow) {
              lastRow = new Map();
              nextCells.set(lastRowIndex, lastRow);
            }
            lastRow.set(insertCol, emptyCell());
          }
        }
        sheetGrids.set(ref.name, nextCells);
        const dirty = shiftAllSheetFormulas(sheetGrids, ref.name, "col", insertCol, 1);
        dirty.add(ref.name);
        for (const recalculated of recalculateWorkbookSheets(sheetGrids)) {
          dirty.add(recalculated);
        }
        flushModifiedSheets(entries, sheets, sheetXmlByName, sheetGrids, dirty);
        yield* saveWorkbookAtomically(filePath, entries);
        const nextBounds = computeBounds(nextCells);
        return {
          _tag: "updated" as const,
          sheet: ref.name,
          editedCount: input.values.length,
          rowCount: nextBounds.rowCount,
          columnCount: nextBounds.columnCount,
        };
      }),
    );
  });

  const deleteColumn = Effect.fn("OpenBot.spreadsheetDeleteColumn")(function* (
    input: BotSpreadsheetDeleteColumnInput,
  ): Effect.fn.Return<Extract<OpenBotSpreadsheetResult, { _tag: "updated" }>, OpenBotChannelError> {
    if (!Number.isInteger(input.column) || input.column < 0) {
      return yield* refused("Column index must be a non-negative integer.");
    }
    const filePath = yield* resolveConfinedPath(input.file);
    return yield* withFileLock(
      filePath,
      Effect.gen(function* () {
        const { entries, sheets, sheetXmlByName, sheetGrids } = yield* loadWorkbook(filePath);
        const ref = sheets.find((s) => s.name === input.sheet);
        if (!ref) return yield* notFound(`Sheet "${input.sheet}" not found in workbook.`);
        const cells = sheetGrids.get(ref.name);
        if (!cells) return yield* notFound(`Worksheet data missing for "${ref.name}".`);

        const nextCells: SheetGrid = new Map();
        for (const [r, rowMap] of cells) {
          const shiftedRow = new Map<number, ParsedCell>();
          for (const [c, cell] of rowMap) {
            if (c === input.column) continue;
            shiftedRow.set(c > input.column ? c - 1 : c, cell);
          }
          if (shiftedRow.size > 0) nextCells.set(r, shiftedRow);
        }
        sheetGrids.set(ref.name, nextCells);
        const dirty = shiftAllSheetFormulas(sheetGrids, ref.name, "col", input.column, -1);
        dirty.add(ref.name);
        for (const recalculated of recalculateWorkbookSheets(sheetGrids)) {
          dirty.add(recalculated);
        }
        flushModifiedSheets(entries, sheets, sheetXmlByName, sheetGrids, dirty);
        yield* saveWorkbookAtomically(filePath, entries);
        const nextBounds = computeBounds(nextCells);
        return {
          _tag: "updated" as const,
          sheet: ref.name,
          editedCount: 1,
          rowCount: nextBounds.rowCount,
          columnCount: nextBounds.columnCount,
        };
      }),
    );
  });

  const action = Effect.fn("OpenBot.spreadsheetAction")(function* (
    input: OpenBotSpreadsheetAction,
  ): Effect.fn.Return<OpenBotSpreadsheetResult, OpenBotChannelError> {
    if (input._tag === "addColumn") {
      return yield* addColumn(input);
    }
    if (input._tag === "deleteColumn") {
      return yield* deleteColumn(input);
    }
    const filePath = yield* resolveConfinedPath(input.file);
    return yield* withFileLock(
      filePath,
      Effect.gen(function* () {
        const { entries, sheets, sheetXmlByName, sheetGrids } = yield* loadWorkbook(filePath);
        const sheetNames = sheets.map((s) => s.name);

        const resolveSheet = Effect.fn("OpenBot.spreadsheetResolveSheet")(function* (
          requestedName?: string,
        ) {
          const ref = requestedName ? sheets.find((s) => s.name === requestedName) : sheets[0];
          if (!ref) {
            return yield* notFound(`Sheet "${requestedName ?? ""}" not found in workbook.`);
          }
          const xml = sheetXmlByName.get(ref.name);
          const cells = sheetGrids.get(ref.name);
          if (xml === undefined || !cells) {
            return yield* notFound(`Worksheet data missing for "${ref.name}".`);
          }
          return { ref, xml, cells };
        });

        switch (input._tag) {
          case "readSheet": {
            const { ref, cells } = yield* resolveSheet(input.sheet);
            const evaluator = new WorkbookEvaluator(sheetGrids);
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
                  const hasFormulaText =
                    cell.formula !== null && cell.formula.length > 0 && !cell.selfClosingFormula;
                  if (hasFormulaText) {
                    // Canonical A1 cell key ("A1", "B2") with leading "=" formula value ("=SUM(A2:A5)").
                    formulas[`${columnIndexToLetters(c)}${r + 1}`] = `=${cell.formula}`;
                    if (cell.value !== "") {
                      line.push(cell.value);
                    } else {
                      const evaluated = evaluator.evaluateCell(ref.name, r, c);
                      applyFormulaValueToCell(cell, evaluated);
                      line.push(cell.value);
                    }
                  } else {
                    line.push(cell.value);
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
            const { ref, cells } = yield* resolveSheet(input.sheet);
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
            const dirty = recalculateWorkbookSheets(sheetGrids);
            dirty.add(ref.name);
            flushModifiedSheets(entries, sheets, sheetXmlByName, sheetGrids, dirty);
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
            const { ref, cells } = yield* resolveSheet(input.sheet);
            const bounds = computeBounds(cells);
            const insertRow = input.atRow !== undefined ? input.atRow : bounds.rowCount;
            const nextCells: SheetGrid = new Map();
            for (const [r, rowMap] of cells) {
              nextCells.set(r >= insertRow ? r + 1 : r, rowMap);
            }
            const inserted = new Map<number, ParsedCell>();
            for (let c = 0; c < input.values.length; c += 1) {
              const parsed = cellFromInput(input.values[c] ?? "");
              if (parsed !== null) inserted.set(c, parsed);
            }
            if (inserted.size === 0) {
              inserted.set(0, emptyCell());
              if (input.values.length > 1) {
                inserted.set(input.values.length - 1, emptyCell());
              }
            }
            nextCells.set(insertRow, inserted);
            sheetGrids.set(ref.name, nextCells);
            const dirty = shiftAllSheetFormulas(sheetGrids, ref.name, "row", insertRow, 1);
            dirty.add(ref.name);
            for (const recalculated of recalculateWorkbookSheets(sheetGrids)) {
              dirty.add(recalculated);
            }
            flushModifiedSheets(entries, sheets, sheetXmlByName, sheetGrids, dirty);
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
            const { ref, cells } = yield* resolveSheet(input.sheet);
            const nextCells: SheetGrid = new Map();
            for (const [r, rowMap] of cells) {
              if (r === input.row) continue;
              nextCells.set(r > input.row ? r - 1 : r, rowMap);
            }
            sheetGrids.set(ref.name, nextCells);
            const dirty = shiftAllSheetFormulas(sheetGrids, ref.name, "row", input.row, -1);
            dirty.add(ref.name);
            for (const recalculated of recalculateWorkbookSheets(sheetGrids)) {
              dirty.add(recalculated);
            }
            flushModifiedSheets(entries, sheets, sheetXmlByName, sheetGrids, dirty);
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

  return { action, addColumn, deleteColumn };
});

export type BotSpreadsheet = Effect.Success<ReturnType<typeof makeBotSpreadsheet>>;
