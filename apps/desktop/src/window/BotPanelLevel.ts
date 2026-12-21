import * as NodeModule from "node:module";
import * as HostProcess from "@t3tools/shared/HostProcess";
import type { BaseWindow, BrowserWindow, Rectangle } from "electron";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import type * as Koffi from "koffi";

import { makeComponentLogger } from "../app/DesktopObservability.ts";

const { logWarning } = makeComponentLogger("desktop-bot-panel-level");
const requireModule = NodeModule.createRequire(import.meta.url);

type KeepLevel = (window: BrowserWindow) => void;
type Ffi = typeof import("ffi-rs");

interface ObjcRuntime {
  readonly pointerOf: (handle: Buffer) => unknown;
  readonly sel: (name: string) => unknown;
  readonly getClass: (name: string) => unknown;
  readonly sendPointer: (receiver: unknown, selector: unknown) => unknown;
  readonly sendRespondsTo: (receiver: unknown, selector: unknown, query: unknown) => boolean;
  readonly sendBool: (receiver: unknown, selector: unknown, value: boolean) => void;
  readonly sendCString: (receiver: unknown, selector: unknown, value: string) => unknown;
  readonly sendSetPointer: (receiver: unknown, selector: unknown, value: unknown) => void;
  readonly sendUnsigned: (receiver: unknown, selector: unknown) => number | bigint;
  readonly sendSetUnsigned: (receiver: unknown, selector: unknown, value: number) => void;
}

const COLLECTION_BEHAVIOR_MANAGED = 1 << 2;
const COLLECTION_BEHAVIOR_TRANSIENT = 1 << 3;
const COLLECTION_BEHAVIOR_STATIONARY = 1 << 4;
const ANIMATION_BEHAVIOR_NONE = 2;

let cachedObjcRuntime: ObjcRuntime | null | undefined;

function objcRuntime(): ObjcRuntime | null {
  if (cachedObjcRuntime !== undefined) return cachedObjcRuntime;
  try {
    const koffi: typeof Koffi = requireModule("koffi");
    const objc = koffi.load("/usr/lib/libobjc.A.dylib");
    cachedObjcRuntime = {
      pointerOf: (handle) => koffi.decode(handle, "void *"),
      sel: objc.func("void *sel_registerName(const char *name)"),
      getClass: objc.func("void *objc_getClass(const char *name)"),
      sendPointer: objc.func("objc_msgSend", "void *", ["void *", "void *"]),
      sendRespondsTo: objc.func("objc_msgSend", "bool", ["void *", "void *", "void *"]),
      sendBool: objc.func("objc_msgSend", "void", ["void *", "void *", "bool"]),
      sendCString: objc.func("objc_msgSend", "void *", ["void *", "void *", "const char *"]),
      sendSetPointer: objc.func("objc_msgSend", "void", ["void *", "void *", "void *"]),
      sendUnsigned: objc.func("objc_msgSend", "uint64", ["void *", "void *"]),
      sendSetUnsigned: objc.func("objc_msgSend", "void", ["void *", "void *", "uint64"]),
    };
  } catch (error) {
    cachedObjcRuntime = null;
    Effect.runFork(
      logWarning("Unable to load macOS ObjC panel bridge", {
        message: error instanceof Error ? error.message : String(error),
      }),
    );
  }
  return cachedObjcRuntime;
}

function getNsWindow(objc: ObjcRuntime, window: BaseWindow): unknown {
  if (window.isDestroyed()) return null;
  const handle = window.getNativeWindowHandle();
  if (handle.length === 0) return null;
  return objc.sendPointer(objc.pointerOf(handle), objc.sel("window"));
}

export function preventPanelActivation(
  window: BrowserWindow,
  platform: NodeJS.Platform = HostProcess.Platform.defaultValue(),
): void {
  if (platform !== "darwin") return;
  try {
    const objc = objcRuntime();
    if (!objc) return;
    const nsWindow = getNsWindow(objc, window);
    const setPreventsActivation = objc.sel("_setPreventsActivation:");
    if (
      !nsWindow ||
      !objc.sendRespondsTo(nsWindow, objc.sel("respondsToSelector:"), setPreventsActivation)
    ) {
      return;
    }
    objc.sendBool(nsWindow, setPreventsActivation, true);
  } catch {
    // Best-effort AppKit behavior; ignore on restricted or test runtimes.
  }
}

export function hidePanelFromWindowSwitchers(
  window: BaseWindow,
  platform: NodeJS.Platform = HostProcess.Platform.defaultValue(),
): void {
  if (platform !== "darwin") return;
  try {
    const objc = objcRuntime();
    if (!objc) return;
    const nsWindow = getNsWindow(objc, window);
    const setSubrole = objc.sel("setAccessibilitySubrole:");
    if (!nsWindow || !objc.sendRespondsTo(nsWindow, objc.sel("respondsToSelector:"), setSubrole)) {
      return;
    }
    const subrole = objc.sendCString(
      objc.getClass("NSString"),
      objc.sel("stringWithUTF8String:"),
      "AXFloatingWindow",
    );
    if (!subrole) return;
    objc.sendSetPointer(nsWindow, setSubrole, subrole);
  } catch {
    // Best-effort AppKit behavior; ignore on restricted or test runtimes.
  }
}

export function keepPanelThroughAppHide(
  window: BrowserWindow,
  platform: NodeJS.Platform = HostProcess.Platform.defaultValue(),
): void {
  if (platform !== "darwin") return;
  try {
    const objc = objcRuntime();
    if (!objc) return;
    const nsWindow = getNsWindow(objc, window);
    const setCanHide = objc.sel("setCanHide:");
    if (!nsWindow || !objc.sendRespondsTo(nsWindow, objc.sel("respondsToSelector:"), setCanHide)) {
      return;
    }
    objc.sendBool(nsWindow, setCanHide, false);
  } catch {
    // Best-effort AppKit behavior; ignore on restricted or test runtimes.
  }
}

export function keepPanelStationary(
  window: BrowserWindow,
  platform: NodeJS.Platform = HostProcess.Platform.defaultValue(),
): void {
  if (platform !== "darwin") return;
  try {
    const objc = objcRuntime();
    if (!objc) return;
    const nsWindow = getNsWindow(objc, window);
    const getBehavior = objc.sel("collectionBehavior");
    const setBehavior = objc.sel("setCollectionBehavior:");
    const respondsTo = objc.sel("respondsToSelector:");
    if (!nsWindow || !objc.sendRespondsTo(nsWindow, respondsTo, setBehavior)) {
      return;
    }
    const behavior = Number(objc.sendUnsigned(nsWindow, getBehavior));
    const stationary =
      (behavior & ~(COLLECTION_BEHAVIOR_MANAGED | COLLECTION_BEHAVIOR_TRANSIENT)) |
      COLLECTION_BEHAVIOR_STATIONARY;
    objc.sendSetUnsigned(nsWindow, setBehavior, stationary);
  } catch {
    // Best-effort AppKit behavior; ignore on restricted or test runtimes.
  }
}

export function showPanelWithoutAnimation(
  window: BrowserWindow,
  platform: NodeJS.Platform = HostProcess.Platform.defaultValue(),
): void {
  if (platform !== "darwin") return;
  try {
    const objc = objcRuntime();
    if (!objc) return;
    const nsWindow = getNsWindow(objc, window);
    const setAnimation = objc.sel("setAnimationBehavior:");
    if (
      !nsWindow ||
      !objc.sendRespondsTo(nsWindow, objc.sel("respondsToSelector:"), setAnimation)
    ) {
      return;
    }
    objc.sendSetUnsigned(nsWindow, setAnimation, ANIMATION_BEHAVIOR_NONE);
  } catch {
    // Best-effort AppKit behavior; ignore on restricted or test runtimes.
  }
}

export function applyMacPanelBehaviors(
  window: BrowserWindow,
  options: {
    readonly platform?: NodeJS.Platform;
    readonly preventActivation?: boolean;
    readonly hideFromSwitchers?: boolean;
    readonly keepThroughAppHide?: boolean;
    readonly stationary?: boolean;
    readonly withoutAnimation?: boolean;
  } = {},
): void {
  const platform = options.platform ?? HostProcess.Platform.defaultValue();
  if (platform !== "darwin" || window.isDestroyed()) return;
  if (options.preventActivation !== false) preventPanelActivation(window, platform);
  if (options.hideFromSwitchers !== false) hidePanelFromWindowSwitchers(window, platform);
  if (options.keepThroughAppHide !== false) keepPanelThroughAppHide(window, platform);
  if (options.stationary !== false) keepPanelStationary(window, platform);
  if (options.withoutAnimation !== false) showPanelWithoutAnimation(window, platform);
}

const SHAPE_INPUT = 2;
const SHAPE_SET = 0;
const UNSORTED_RECTANGLES = 0;

interface XShape {
  readonly koffi: typeof Koffi;
  readonly display: unknown;
  readonly combineRectangles: (
    display: unknown,
    window: number,
    kind: number,
    xOffset: number,
    yOffset: number,
    rectangles: Rectangle[],
    count: number,
    operation: number,
    ordering: number,
  ) => void;
  readonly flush: (display: unknown) => number;
}

let xShapeAfterFirstLoad: XShape | null | undefined;

function loadXShapeOnce(): XShape | null {
  if (xShapeAfterFirstLoad !== undefined) return xShapeAfterFirstLoad;
  try {
    const koffi: typeof Koffi = requireModule("koffi");
    const x11 = koffi.load("libX11.so.6");
    const xext = koffi.load("libXext.so.6");
    const rectangle = koffi.struct("OpenBotXShapeRectangle", {
      x: "short",
      y: "short",
      width: "unsigned short",
      height: "unsigned short",
    });
    const openDisplay = x11.func("void *XOpenDisplay(const char *name)");
    const display = openDisplay(null);
    if (!display) throw new Error("XOpenDisplay returned no display.");
    xShapeAfterFirstLoad = {
      koffi,
      display,
      combineRectangles: xext.func("XShapeCombineRectangles", "void", [
        "void *",
        "unsigned long",
        "int",
        "int",
        "int",
        koffi.pointer(rectangle),
        "int",
        "int",
        "int",
      ]),
      flush: x11.func("int XFlush(void *display)"),
    };
  } catch {
    xShapeAfterFirstLoad = null;
  }
  return xShapeAfterFirstLoad;
}

export function scaleInputShapeRectangles(
  rects: readonly Rectangle[],
  scaleFactor: number,
): Rectangle[] {
  const factor = Number.isFinite(scaleFactor) && scaleFactor > 0 ? scaleFactor : 1;
  return rects
    .map((rect) => {
      const left = Math.round(rect.x * factor);
      const top = Math.round(rect.y * factor);
      return {
        x: left,
        y: top,
        width: Math.round((rect.x + rect.width) * factor) - left,
        height: Math.round((rect.y + rect.height) * factor) - top,
      };
    })
    .filter((rect) => rect.width > 0 && rect.height > 0);
}

export function setX11InputShape(
  window: BrowserWindow,
  rects: readonly Rectangle[],
  scaleFactor: number,
  platform: NodeJS.Platform = HostProcess.Platform.defaultValue(),
): boolean {
  if (platform !== "linux" || window.isDestroyed()) return false;
  const x = loadXShapeOnce();
  if (!x) return false;
  try {
    const handle = window.getNativeWindowHandle();
    const xid = Number(x.koffi.decode(handle, handle.length === 8 ? "uint64_t" : "uint32_t"));
    const pixels = scaleInputShapeRectangles(rects, scaleFactor);
    x.combineRectangles(
      x.display,
      xid,
      SHAPE_INPUT,
      0,
      0,
      pixels,
      pixels.length,
      SHAPE_SET,
      UNSORTED_RECTANGLES,
    );
    x.flush(x.display);
    return true;
  } catch {
    return false;
  }
}

function stationaryMacPanel({ open, load, DataType }: Ffi): KeepLevel {
  const library = "t3-bot-panel-cocoa";
  open({ library, path: "/usr/lib/libobjc.A.dylib" });
  const selector = (name: string) =>
    load({
      library,
      funcName: "sel_registerName",
      retType: DataType.BigInt,
      paramsType: [DataType.String],
      paramsValue: [name],
    });
  const getWindow = selector("window");
  const getBehavior = selector("collectionBehavior");
  const setBehavior = selector("setCollectionBehavior:");
  const ptr = DataType.BigInt;
  return (window) => {
    const handle = window.getNativeWindowHandle();
    if (handle.length !== 8) return;
    const view = handle.readBigUInt64LE();
    const panel = load({
      library,
      funcName: "objc_msgSend",
      retType: ptr,
      paramsType: [ptr, ptr],
      paramsValue: [view, getWindow],
    });
    if (!panel) return;
    const current = load({
      library,
      funcName: "objc_msgSend",
      retType: DataType.U64,
      paramsType: [ptr, ptr],
      paramsValue: [panel, getBehavior],
    });
    // A stationary panel stays put while Spaces slide past it. AppKit disallows combining these three behaviors.
    load({
      library,
      funcName: "objc_msgSend",
      retType: DataType.Void,
      paramsType: [ptr, ptr, DataType.U64],
      paramsValue: [
        panel,
        setBehavior,
        (current & ~(COLLECTION_BEHAVIOR_MANAGED | COLLECTION_BEHAVIOR_TRANSIENT)) |
          COLLECTION_BEHAVIOR_STATIONARY,
      ],
    });
  };
}

function windowsTopmost({ open, load, DataType }: Ffi): KeepLevel {
  const library = "t3-bot-panel-user32";
  const dwm = "t3-bot-panel-dwm";
  open({ library, path: "user32.dll" });
  open({ library: dwm, path: "dwmapi.dll" });
  const ptr = DataType.BigInt;
  const int = DataType.I32;
  const previous = 3;
  const extendedStyle = -20;
  const topmost = 8;
  const cloakedAttribute = 14;
  const above = (handle: bigint) =>
    load({
      library,
      funcName: "GetWindow",
      retType: ptr,
      paramsType: [ptr, int],
      paramsValue: [handle, previous],
    }) as bigint;
  const shown = (handle: bigint) => {
    const visible = load({
      library,
      funcName: "IsWindowVisible",
      retType: int,
      paramsType: [ptr],
      paramsValue: [handle],
    });
    if (!visible) return false;
    const style = load({
      library,
      funcName: "GetWindowLongW",
      retType: int,
      paramsType: [ptr, int],
      paramsValue: [handle, extendedStyle],
    });
    if ((style & topmost) !== 0) return false;
    const cloaked = Buffer.alloc(4);
    const result = load({
      library: dwm,
      funcName: "DwmGetWindowAttribute",
      retType: int,
      paramsType: [ptr, int, DataType.U8Array, int],
      paramsValue: [handle, cloakedAttribute, cloaked, 4],
    });
    return result !== 0 || cloaked.readUInt32LE() === 0;
  };
  return (window) => {
    if (!window.isVisible()) return;
    if (!window.isAlwaysOnTop()) {
      window.setAlwaysOnTop(true, "normal");
      return;
    }
    // Windows can put a normal window above a still-topmost panel. Repair only that case without taking focus.
    const buffer = window.getNativeWindowHandle();
    const handle = buffer.length === 8 ? buffer.readBigUInt64LE() : BigInt(buffer.readUInt32LE());
    let candidate = above(handle);
    for (let count = 0; candidate && count < 1024; count++) {
      if (shown(candidate)) {
        const noSizeMoveOrActivate = 0x01 | 0x02 | 0x10;
        load({
          library,
          funcName: "SetWindowPos",
          retType: int,
          paramsType: [ptr, ptr, int, int, int, int, int],
          paramsValue: [handle, -1n, 0, 0, 0, 0, noSizeMoveOrActivate],
        });
        return;
      }
      candidate = above(candidate);
    }
  };
}

let api: KeepLevel | undefined;
export const keepBotPanelLevel = Effect.fn("desktop.keepBotPanelLevel")(
  function* (window: BrowserWindow, platform: NodeJS.Platform) {
    if (platform !== "darwin" && platform !== "win32") return;
    if (platform === "darwin") {
      if (window.isDestroyed()) return;
      if (objcRuntime()) {
        applyMacPanelBehaviors(window);
        return;
      }
    }
    const ffi = yield* Effect.promise(() => import("ffi-rs"));
    if (window.isDestroyed()) return;
    api ??= platform === "darwin" ? stationaryMacPanel(ffi) : windowsTopmost(ffi);
    const keep = api;
    if (platform === "darwin") return keep(window);
    const check = Effect.sync(() => {
      if (!window.isDestroyed()) keep(window);
    });
    const closed = Effect.callback<void>((resume) => {
      if (window.isDestroyed()) return resume(Effect.void);
      const stop = () => resume(Effect.void);
      window.once("closed", stop);
      return Effect.sync(() => {
        window.off("closed", stop);
      });
    });
    yield* Effect.raceFirst(Effect.repeat(check, Schedule.spaced("2 seconds")), closed);
  },
  Effect.catchCause((cause) => Effect.logWarning("Native bot panel placement unavailable", cause)),
);
