import * as NodeModule from "node:module";
import * as Effect from "effect/Effect";
import type { BrowserWindow } from "electron";
import type * as Koffi from "koffi";

import { makeComponentLogger } from "../app/DesktopObservability.ts";

const { logWarning } = makeComponentLogger("windows-topmost-keeper");
const requireModule = NodeModule.createRequire(import.meta.url);

export const TOPMOST_CHECK_MS = 2_000;
const GW_HWNDPREV = 3;
const GWL_EXSTYLE = -20;
const WS_EX_TOPMOST = 0x8;
const DWMWA_CLOAKED = 14;
const HWND_TOPMOST = -1;
const SWP_NOSIZE = 0x1;
const SWP_NOMOVE = 0x2;
const SWP_NOACTIVATE = 0x10;
const MAX_WINDOWS_ABOVE = 1024;

export type WindowHandle = number | bigint;

export interface ZOrderApi {
  readonly windowAbove: (window: WindowHandle, command: number) => WindowHandle;
  readonly extendedStyle: (window: WindowHandle, index: number) => number;
  readonly isVisible: (window: WindowHandle) => number;
  readonly readAttribute: (
    window: WindowHandle,
    attribute: number,
    value: [number],
    size: number,
  ) => number;
  readonly setPosition: (
    window: WindowHandle,
    insertAfter: WindowHandle,
    x: number,
    y: number,
    width: number,
    height: number,
    flags: number,
  ) => number;
}

export type TopmostTrackedWindow = Pick<
  BrowserWindow,
  | "getNativeWindowHandle"
  | "isDestroyed"
  | "isVisible"
  | "isAlwaysOnTop"
  | "setAlwaysOnTop"
  | "on"
  | "once"
>;

let zOrderApi: ZOrderApi | null | undefined;
let raiseFailureLogged = false;

function loadZOrderApi(): ZOrderApi | null {
  if (zOrderApi !== undefined) return zOrderApi;
  try {
    const koffi: typeof Koffi = requireModule("koffi");
    const user32 = koffi.load("user32.dll");
    const dwmapi = koffi.load("dwmapi.dll");
    zOrderApi = {
      windowAbove: user32.func("intptr_t __stdcall GetWindow(intptr_t window, uint32_t command)"),
      extendedStyle: user32.func("int32_t __stdcall GetWindowLongW(intptr_t window, int index)"),
      isVisible: user32.func("int __stdcall IsWindowVisible(intptr_t window)"),
      readAttribute: dwmapi.func(
        "int32_t __stdcall DwmGetWindowAttribute(intptr_t window, uint32_t attribute, _Out_ uint32_t *value, uint32_t size)",
      ),
      setPosition: user32.func(
        "int __stdcall SetWindowPos(intptr_t window, intptr_t insertAfter, int x, int y, int width, int height, uint32_t flags)",
      ),
    };
  } catch (error) {
    zOrderApi = null;
    Effect.runFork(
      logWarning("Unable to load Windows z-order functions", {
        message: error instanceof Error ? error.message : String(error),
      }),
    );
  }
  return zOrderApi;
}

function nativeHandle(window: Pick<BrowserWindow, "getNativeWindowHandle">): WindowHandle {
  const handle = window.getNativeWindowHandle();
  return handle.length === 8 ? handle.readBigInt64LE(0) : handle.readInt32LE(0);
}

function shownNormalWindow(api: ZOrderApi, window: WindowHandle): boolean {
  if (!api.isVisible(window)) return false;
  if ((api.extendedStyle(window, GWL_EXSTYLE) & WS_EX_TOPMOST) !== 0) return false;
  const cloaked: [number] = [0];
  return api.readAttribute(window, DWMWA_CLOAKED, cloaked, 4) !== 0 || cloaked[0] === 0;
}

export function belowShownNormalWindow(api: ZOrderApi, window: WindowHandle): boolean {
  let above = api.windowAbove(window, GW_HWNDPREV);
  for (let step = 0; above && step < MAX_WINDOWS_ABOVE; step += 1) {
    if (shownNormalWindow(api, above)) return true;
    above = api.windowAbove(above, GW_HWNDPREV);
  }
  return false;
}

function raiseIntoTopmostBand(
  window: TopmostTrackedWindow,
  resolveApi: () => ZOrderApi | null,
): void {
  const api = resolveApi();
  if (!api) return;
  try {
    const handle = nativeHandle(window);
    if (!belowShownNormalWindow(api, handle)) return;
    api.setPosition(handle, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE);
  } catch (error) {
    if (raiseFailureLogged) return;
    raiseFailureLogged = true;
    Effect.runFork(
      logWarning("Unable to keep window in Windows topmost band", {
        message: error instanceof Error ? error.message : String(error),
      }),
    );
  }
}

export class WindowsTopmostKeeper {
  readonly #windows = new Set<TopmostTrackedWindow>();
  readonly #resolveApi: () => ZOrderApi | null;
  readonly #intervalMs: number;
  #timer: ReturnType<typeof setInterval> | undefined;

  constructor(options?: {
    readonly zOrderApi?: () => ZOrderApi | null;
    readonly intervalMs?: number;
  }) {
    this.#resolveApi = options?.zOrderApi ?? loadZOrderApi;
    this.#intervalMs = options?.intervalMs ?? TOPMOST_CHECK_MS;
  }

  keep(window: TopmostTrackedWindow): void {
    if (this.#windows.has(window)) return;
    this.#windows.add(window);
    window.on("show", this.#schedule);
    window.on("hide", this.#schedule);
    window.once("closed", () => {
      this.#windows.delete(window);
      this.#schedule();
    });
    this.#schedule();
  }

  dispose(): void {
    this.#windows.clear();
    if (this.#timer !== undefined) {
      clearInterval(this.#timer);
      this.#timer = undefined;
    }
  }

  readonly #check = (): void => {
    for (const window of this.#windows) {
      if (window.isDestroyed() || !window.isVisible()) continue;
      if (window.isAlwaysOnTop()) {
        raiseIntoTopmostBand(window, this.#resolveApi);
      } else {
        window.setAlwaysOnTop(true, "normal");
      }
    }
  };

  readonly #schedule = (): void => {
    const active = [...this.#windows].some((window) => !window.isDestroyed() && window.isVisible());
    if (active && this.#timer === undefined) {
      // oxlint-disable-next-line effecttsgo/global-timers -- Periodic Win32 HWND_TOPMOST z-order check while floating panels are visible.
      this.#timer = setInterval(this.#check, this.#intervalMs);
      this.#timer.unref?.();
    }
    if (!active && this.#timer !== undefined) {
      clearInterval(this.#timer);
      this.#timer = undefined;
    }
  };
}
