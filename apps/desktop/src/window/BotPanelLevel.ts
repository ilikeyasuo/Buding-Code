import type { BrowserWindow } from "electron";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";

type KeepLevel = (window: BrowserWindow) => void;
type Ffi = typeof import("ffi-rs");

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
    if (handle.length != 8) return;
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
    const managed = 1 << 2;
    const transient = 1 << 3;
    const stationary = 1 << 4;
    load({
      library,
      funcName: "objc_msgSend",
      retType: DataType.Void,
      paramsType: [ptr, ptr, DataType.U64],
      paramsValue: [panel, setBehavior, (current & ~(managed | transient)) | stationary],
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
    if ((style & topmost) != 0) return false;
    const cloaked = Buffer.alloc(4);
    const result = load({
      library: dwm,
      funcName: "DwmGetWindowAttribute",
      retType: int,
      paramsType: [ptr, int, DataType.U8Array, int],
      paramsValue: [handle, cloakedAttribute, cloaked, 4],
    });
    return result != 0 || cloaked.readUInt32LE() == 0;
  };
  return (window) => {
    if (!window.isVisible()) return;
    if (!window.isAlwaysOnTop()) {
      window.setAlwaysOnTop(true, "normal");
      return;
    }
    // Windows can put a normal window above a still-topmost panel. Repair only that case without taking focus.
    const buffer = window.getNativeWindowHandle();
    const handle = buffer.length == 8 ? buffer.readBigUInt64LE() : BigInt(buffer.readUInt32LE());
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
    if (platform != "darwin" && platform != "win32") return;
    const ffi = yield* Effect.promise(() => import("ffi-rs"));
    if (window.isDestroyed()) return;
    api ??= platform == "darwin" ? stationaryMacPanel(ffi) : windowsTopmost(ffi);
    const keep = api;
    if (platform == "darwin") return keep(window);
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
