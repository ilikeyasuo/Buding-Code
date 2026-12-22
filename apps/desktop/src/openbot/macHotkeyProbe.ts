// oxlint-disable effecttsgo/node-builtin-import -- Optional native Carbon hotkey probe via koffi and macOS O_EXLOCK lockfile.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

const DARWIN_O_EXLOCK = 0x20;

const CARBON_PATH = "/System/Library/Frameworks/Carbon.framework/Carbon";
const EVENT_HOT_KEY_EXCLUSIVE = 1;
const EVENT_HOT_KEY_EXISTS = -9878;
const PROBE_SIGNATURE = 0x4f425354;

const CARBON_MODIFIERS = {
  meta: 1 << 8,
  shift: 1 << 9,
  alt: 1 << 11,
  ctrl: 1 << 12,
} as const;

const LAYOUT_INDEPENDENT_KEY_CODES: ReadonlyMap<string, number> = new Map([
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

export interface ParsedMacHotkey {
  readonly code: string;
  readonly ctrl: boolean;
  readonly alt: boolean;
  readonly shift: boolean;
  readonly meta: boolean;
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

let carbonCache: CarbonHotKeys | null | undefined;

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
  },
): boolean {
  if (options.platform !== "darwin") return false;
  const shortcut = parseAcceleratorForMacProbe(accelerator);
  if (!shortcut) return false;
  const keyCode = LAYOUT_INDEPENDENT_KEY_CODES.get(shortcut.code);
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
