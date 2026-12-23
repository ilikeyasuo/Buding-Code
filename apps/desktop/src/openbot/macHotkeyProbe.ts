// oxlint-disable effecttsgo/node-builtin-import -- Optional native Carbon hotkey probe via koffi and macOS O_EXLOCK lockfile.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

const DARWIN_O_EXLOCK = 0x20;

const CARBON_PATH = "/System/Library/Frameworks/Carbon.framework/Carbon";
const CORE_FOUNDATION_PATH = "/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation";
const EVENT_HOT_KEY_EXCLUSIVE = 1;
const EVENT_HOT_KEY_EXISTS = -9878;
const PROBE_SIGNATURE = 0x4f425354;
const CF_STRING_ENCODING_UTF8 = 0x08000100;
const UC_KEY_ACTION_DISPLAY = 3;
const UC_KEY_TRANSLATE_NO_DEAD_KEYS_MASK = 1;
// Carbon UCKeyTranslate takes (modifierFlags >> 8) & 0xff; shiftKey is 1 << 9 so shifted = 2.
const UC_MODIFIER_SHIFT = 1 << 1;

const CARBON_MODIFIERS = {
  meta: 1 << 8,
  shift: 1 << 9,
  alt: 1 << 11,
  ctrl: 1 << 12,
} as const;

export const LAYOUT_INDEPENDENT_KEY_CODES: ReadonlyMap<string, number> = new Map([
  ["Space", 49],
  ["Escape", 53],
  ["Tab", 48],
  ["ArrowUp", 126],
  ["ArrowDown", 125],
  ["ArrowLeft", 123],
  ["ArrowRight", 124],
  ["Up", 126],
  ["Down", 125],
  ["Left", 123],
  ["Right", 124],
  ["F1", 122],
  ["F2", 120],
  ["F3", 99],
  ["F4", 118],
  ["F5", 96],
  ["F6", 97],
  ["F7", 98],
  ["F8", 100],
  ["F9", 101],
  ["F10", 109],
  ["F11", 103],
  ["F12", 111],
  ["F13", 105],
  ["F14", 107],
  ["F15", 113],
  ["F16", 106],
  ["F17", 64],
  ["F18", 79],
  ["F19", 80],
  ["F20", 90],
]);

// Fallback used only when macOS TIS/UCKeyTranslate layout lookup is unavailable.
export const US_QWERTY_FALLBACK_KEY_CODES: ReadonlyMap<string, number> = new Map([
  ["A", 0],
  ["S", 1],
  ["D", 2],
  ["F", 3],
  ["H", 4],
  ["G", 5],
  ["Z", 6],
  ["X", 7],
  ["C", 8],
  ["V", 9],
  ["B", 11],
  ["Q", 12],
  ["W", 13],
  ["E", 14],
  ["R", 15],
  ["Y", 16],
  ["T", 17],
  ["1", 18],
  ["2", 19],
  ["3", 20],
  ["4", 21],
  ["6", 22],
  ["5", 23],
  ["9", 25],
  ["7", 26],
  ["8", 28],
  ["0", 29],
  ["O", 31],
  ["U", 32],
  ["I", 34],
  ["P", 35],
  ["L", 37],
  ["J", 38],
  ["K", 40],
  ["N", 45],
  ["M", 46],
]);

// Exclude numeric keypad virtual key codes so 0-9 resolve to the main keyboard number row.
const KEYPAD_VIRTUAL_KEY_CODES: ReadonlySet<number> = new Set([
  65, 67, 69, 71, 75, 76, 78, 81, 82, 83, 84, 85, 86, 87, 88, 89, 91, 92,
]);

export interface ParsedMacHotkey {
  readonly code: string;
  readonly ctrl: boolean;
  readonly alt: boolean;
  readonly shift: boolean;
  readonly meta: boolean;
}

export interface MacKeyboardLayoutTranslator {
  readonly sourceId: string;
  readonly translate: (keyCode: number, shift: boolean) => string | null;
}

interface CarbonHotKeys {
  register: (
    keyCode: number,
    modifiers: number,
    id: { signature: number; id: number },
    target: unknown,
    options: number,
    reference: [unknown],
  ) => number;
  unregister: (reference: unknown) => number;
  applicationTarget: () => unknown;
}

interface CarbonKeyboardLayoutApi {
  readonly copyCurrentInputSource: () => unknown;
  readonly copyCurrentAsciiInputSource: () => unknown;
  readonly getInputSourceProperty: (source: unknown, propertyKey: unknown) => unknown;
  readonly getKeyboardType: () => number;
  readonly translateKey: (
    keyLayoutPtr: unknown,
    virtualKeyCode: number,
    keyAction: number,
    modifierKeyState: number,
    keyboardType: number,
    keyTranslateOptions: number,
    deadKeyState: [number],
    maxStringLength: number,
    actualStringLength: [number],
    unicodeString: number[],
  ) => number;
  readonly createCFString: (allocator: unknown, value: string, encoding: number) => unknown;
  readonly getCFStringLength: (value: unknown) => number;
  readonly getCFStringCString: (
    value: unknown,
    buffer: Buffer,
    bufferSize: number,
    encoding: number,
  ) => boolean;
  readonly getCFDataBytePtr: (data: unknown) => unknown;
  readonly releaseCF: (value: unknown) => void;
}

let carbonCache: CarbonHotKeys | null | undefined;
let carbonLayoutCache: CarbonKeyboardLayoutApi | null | undefined;
let resolvedLayoutCache: {
  readonly sourceId: string;
  readonly map: ReadonlyMap<string, number>;
} | null = null;

export function parseAcceleratorForMacProbe(accelerator: string): ParsedMacHotkey | null {
  const parts = accelerator
    .split("+")
    .map((part) => part.trim())
    .filter(Boolean);
  if (parts.length === 0) return null;
  let ctrl = false;
  let alt = false;
  let shift = false;
  let meta = false;
  let keyToken: string | null = null;
  for (const token of parts) {
    const lower = token.toLowerCase();
    if (
      lower === "commandorcontrol" ||
      lower === "cmdorctrl" ||
      lower === "command" ||
      lower === "cmd" ||
      lower === "super" ||
      lower === "meta"
    ) {
      meta = true;
    } else if (lower === "control" || lower === "ctrl") {
      ctrl = true;
    } else if (lower === "alt" || lower === "option") {
      alt = true;
    } else if (lower === "shift") {
      shift = true;
    } else {
      keyToken = token;
    }
  }
  if (!keyToken) return null;
  const normalizedKey = keyToken.length === 1 ? keyToken.toUpperCase() : keyToken;
  return { code: normalizedKey, ctrl, alt, shift, meta };
}

function loadCarbonHotKeys(): CarbonHotKeys | null {
  if (carbonCache !== undefined) return carbonCache;
  try {
    const requireModule = NodeModule.createRequire(import.meta.url);
    const koffi = requireModule("koffi") as {
      load: (path: string) => { func: (sig: string) => (...args: never[]) => unknown };
      struct: (name: string, fields: Record<string, string>) => unknown;
    };
    const library = koffi.load(CARBON_PATH);
    koffi.struct("BudOpenBotEventHotKeyID", { signature: "uint32_t", id: "uint32_t" });
    carbonCache = {
      register: library.func(
        "int32_t RegisterEventHotKey(uint32_t keyCode, uint32_t modifiers, BudOpenBotEventHotKeyID id, void *target, uint32_t options, _Out_ void **reference)",
      ) as CarbonHotKeys["register"],
      unregister: library.func(
        "int32_t UnregisterEventHotKey(void *reference)",
      ) as CarbonHotKeys["unregister"],
      applicationTarget: library.func(
        "void *GetApplicationEventTarget()",
      ) as CarbonHotKeys["applicationTarget"],
    };
    return carbonCache;
  } catch {
    carbonCache = null;
    return null;
  }
}

function loadCarbonKeyboardLayoutApi(): CarbonKeyboardLayoutApi | null {
  if (carbonLayoutCache !== undefined) return carbonLayoutCache;
  try {
    const requireModule = NodeModule.createRequire(import.meta.url);
    const koffi = requireModule("koffi") as {
      load: (path: string) => { func: (sig: string) => (...args: never[]) => unknown };
    };
    const carbon = koffi.load(CARBON_PATH);
    const cf = koffi.load(CORE_FOUNDATION_PATH);
    carbonLayoutCache = {
      copyCurrentInputSource: carbon.func(
        "void *TISCopyCurrentKeyboardLayoutInputSource()",
      ) as CarbonKeyboardLayoutApi["copyCurrentInputSource"],
      copyCurrentAsciiInputSource: carbon.func(
        "void *TISCopyCurrentASCIICapableKeyboardLayoutInputSource()",
      ) as CarbonKeyboardLayoutApi["copyCurrentAsciiInputSource"],
      getInputSourceProperty: carbon.func(
        "void *TISGetInputSourceProperty(void *inputSource, void *propertyKey)",
      ) as CarbonKeyboardLayoutApi["getInputSourceProperty"],
      getKeyboardType: carbon.func(
        "uint8_t LMGetKbdType()",
      ) as CarbonKeyboardLayoutApi["getKeyboardType"],
      translateKey: carbon.func(
        "int32_t UCKeyTranslate(void *keyLayoutPtr, uint16_t virtualKeyCode, uint16_t keyAction, uint32_t modifierKeyState, uint32_t keyboardType, uint32_t keyTranslateOptions, _Inout_ uint32_t *deadKeyState, uintptr_t maxStringLength, _Out_ uintptr_t *actualStringLength, _Out_ uint16_t *unicodeString)",
      ) as CarbonKeyboardLayoutApi["translateKey"],
      createCFString: cf.func(
        "void *CFStringCreateWithCString(void *allocator, const char *cStr, uint32_t encoding)",
      ) as CarbonKeyboardLayoutApi["createCFString"],
      getCFStringLength: cf.func(
        "long CFStringGetLength(void *theString)",
      ) as CarbonKeyboardLayoutApi["getCFStringLength"],
      getCFStringCString: cf.func(
        "bool CFStringGetCString(void *theString, char *buffer, long bufferSize, uint32_t encoding)",
      ) as CarbonKeyboardLayoutApi["getCFStringCString"],
      getCFDataBytePtr: cf.func(
        "void *CFDataGetBytePtr(void *theData)",
      ) as CarbonKeyboardLayoutApi["getCFDataBytePtr"],
      releaseCF: cf.func("void CFRelease(void *cf)") as CarbonKeyboardLayoutApi["releaseCF"],
    };
    return carbonLayoutCache;
  } catch {
    carbonLayoutCache = null;
    return null;
  }
}

export function buildKeyboardLayoutKeyMap(
  translate: (keyCode: number, shift: boolean) => string | null,
): ReadonlyMap<string, number> {
  const map = new Map<string, number>();

  // Pass 1: unshifted scan maps A-Z, standard 0-9, and primary punctuation on active layout.
  for (let keyCode = 0; keyCode < 128; keyCode += 1) {
    if (KEYPAD_VIRTUAL_KEY_CODES.has(keyCode)) continue;
    const translated = translate(keyCode, false);
    if (!translated || translated.length !== 1) continue;
    const normalized = translated.toUpperCase();
    if (!map.has(normalized)) {
      map.set(normalized, keyCode);
    }
  }

  // Pass 2: shifted scan fills digits/letters placed on shifted layer (e.g. 0-9 on AZERTY).
  for (let keyCode = 0; keyCode < 128; keyCode += 1) {
    if (KEYPAD_VIRTUAL_KEY_CODES.has(keyCode)) continue;
    const translated = translate(keyCode, true);
    if (!translated || translated.length !== 1) continue;
    const normalized = translated.toUpperCase();
    if (/^[A-Z0-9]$/u.test(normalized) && !map.has(normalized)) {
      map.set(normalized, keyCode);
    }
  }

  return map;
}

function readCFString(api: CarbonKeyboardLayoutApi, ref: unknown): string {
  if (!ref) return "";
  const length = Number(api.getCFStringLength(ref));
  if (!Number.isFinite(length) || length <= 0 || length > 512) return "";
  const buffer = Buffer.alloc(length * 4 + 1);
  if (!api.getCFStringCString(ref, buffer, buffer.length, CF_STRING_ENCODING_UTF8)) return "";
  const end = buffer.indexOf(0);
  return buffer.toString("utf8", 0, end === -1 ? buffer.length : end);
}

function resolveCurrentMacLayoutMap(): ReadonlyMap<string, number> | null {
  const api = loadCarbonKeyboardLayoutApi();
  if (!api) return null;

  const ownedRefs: unknown[] = [];
  const own = (ref: unknown): unknown => {
    if (ref) ownedRefs.push(ref);
    return ref;
  };

  try {
    const layoutDataKey = own(
      api.createCFString(null, "TISPropertyUnicodeKeyLayoutData", CF_STRING_ENCODING_UTF8),
    );
    const sourceIdKey = own(
      api.createCFString(null, "TISPropertyInputSourceID", CF_STRING_ENCODING_UTF8),
    );
    if (!layoutDataKey) return null;

    let source = own(api.copyCurrentInputSource());
    let layoutData = source ? api.getInputSourceProperty(source, layoutDataKey) : null;
    if (!layoutData) {
      // Non-ASCII IMEs (e.g. CJK) may omit uchr layout data; fall back to ASCII-capable layout.
      source = own(api.copyCurrentAsciiInputSource());
      layoutData = source ? api.getInputSourceProperty(source, layoutDataKey) : null;
    }
    if (!source || !layoutData) return null;

    const sourceId = sourceIdKey
      ? readCFString(api, api.getInputSourceProperty(source, sourceIdKey))
      : "";
    if (sourceId && resolvedLayoutCache?.sourceId === sourceId) {
      return resolvedLayoutCache.map;
    }

    const layoutPtr = api.getCFDataBytePtr(layoutData);
    if (!layoutPtr) return null;
    const keyboardType = api.getKeyboardType();

    const map = buildKeyboardLayoutKeyMap((keyCode, shift) => {
      const deadKeyState: [number] = [0];
      const actualLength: [number] = [0];
      const chars = [0, 0, 0, 0];
      const status = api.translateKey(
        layoutPtr,
        keyCode,
        UC_KEY_ACTION_DISPLAY,
        shift ? UC_MODIFIER_SHIFT : 0,
        keyboardType,
        UC_KEY_TRANSLATE_NO_DEAD_KEYS_MASK,
        deadKeyState,
        chars.length,
        actualLength,
        chars,
      );
      if (status !== 0 || actualLength[0] <= 0) return null;
      return String.fromCharCode(...chars.slice(0, actualLength[0]));
    });

    if (sourceId && map.size > 0) {
      resolvedLayoutCache = { sourceId, map };
    }
    return map.size > 0 ? map : null;
  } catch {
    return null;
  } finally {
    for (const ref of ownedRefs.reverse()) {
      try {
        api.releaseCF(ref);
      } catch {}
    }
  }
}

export function resolveMacVirtualKeyCode(
  code: string,
  options: {
    readonly platform: NodeJS.Platform;
    readonly layoutTranslator?: MacKeyboardLayoutTranslator | null;
  },
): number | undefined {
  const fixed = LAYOUT_INDEPENDENT_KEY_CODES.get(code);
  if (fixed !== undefined) return fixed;

  if (options.platform === "darwin") {
    try {
      const dynamicMap =
        options.layoutTranslator !== undefined
          ? options.layoutTranslator
            ? buildKeyboardLayoutKeyMap(options.layoutTranslator.translate)
            : null
          : resolveCurrentMacLayoutMap();
      const dynamicCode = dynamicMap?.get(code);
      if (dynamicCode !== undefined) return dynamicCode;
    } catch {
      // Fall back to US-QWERTY mapping if dynamic layout lookup fails.
    }
  }

  return US_QWERTY_FALLBACK_KEY_CODES.get(code);
}

function carbonModifiers(shortcut: ParsedMacHotkey): number {
  let modifiers = 0;
  if (shortcut.ctrl) modifiers |= CARBON_MODIFIERS.ctrl;
  if (shortcut.alt) modifiers |= CARBON_MODIFIERS.alt;
  if (shortcut.shift) modifiers |= CARBON_MODIFIERS.shift;
  if (shortcut.meta) modifiers |= CARBON_MODIFIERS.meta;
  return modifiers;
}

export function macHotkeyHeldByAnotherApp(
  accelerator: string,
  options: {
    readonly platform: NodeJS.Platform;
    readonly carbon?: CarbonHotKeys | null;
    readonly layoutTranslator?: MacKeyboardLayoutTranslator | null;
  },
): boolean {
  if (options.platform !== "darwin") return false;
  const shortcut = parseAcceleratorForMacProbe(accelerator);
  if (!shortcut) return false;
  const keyCode = resolveMacVirtualKeyCode(shortcut.code, {
    platform: options.platform,
    ...(options.layoutTranslator !== undefined
      ? { layoutTranslator: options.layoutTranslator }
      : {}),
  });
  if (keyCode === undefined) return false;
  try {
    const api = options.carbon !== undefined ? options.carbon : loadCarbonHotKeys();
    if (!api) return false;
    const reference: [unknown] = [null];
    const status = api.register(
      keyCode,
      carbonModifiers(shortcut),
      { signature: PROBE_SIGNATURE, id: 1 },
      api.applicationTarget(),
      EVENT_HOT_KEY_EXCLUSIVE,
      reference,
    );
    if (reference[0]) api.unregister(reference[0]);
    return status === EVENT_HOT_KEY_EXISTS;
  } catch {
    return false;
  }
}

export interface MacShortcutLockResult {
  readonly fd: number | null;
  readonly taken: boolean;
}

/**
 * Acquires an exclusive non-blocking macOS `O_EXLOCK` lockfile matching OpenBot's
 * `desktop-shortcut.ts`. Callers MUST hold the returned `fd` until the shortcut is
 * unregistered or replaced, and release it with `releaseMacShortcutLock(fd)`.
 */
export function reserveMacShortcutLock(
  accelerator: string,
  options: { readonly platform: NodeJS.Platform; readonly lockDir?: string },
): MacShortcutLockResult {
  if (options.platform !== "darwin") {
    return { fd: null, taken: false };
  }
  const identifier = NodeCrypto.createHash("sha256").update(accelerator).digest("hex");
  const directory = options.lockDir ?? NodeOS.tmpdir();
  const lockPath = NodePath.join(directory, `openbot-screen-${identifier}.lock`);
  try {
    const fd = NodeFS.openSync(
      lockPath,
      NodeFS.constants.O_RDONLY |
        NodeFS.constants.O_CREAT |
        NodeFS.constants.O_NOFOLLOW |
        NodeFS.constants.O_NONBLOCK |
        DARWIN_O_EXLOCK,
      0o600,
    );
    return { fd, taken: false };
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "EAGAIN") {
      return { fd: null, taken: true };
    }
    return { fd: null, taken: false };
  }
}

export function releaseMacShortcutLock(fd: number | null): void {
  if (fd === null) return;
  try {
    NodeFS.closeSync(fd);
  } catch {}
}
