// oxlint-disable effecttsgo/node-builtin-import -- Resolving target app window bounds on macOS uses osascript JXA.
import * as NodeChildProcess from "node:child_process";
import { COMPUTER_USE_EMERGENCY_STOP_MENU_ACTION } from "@t3tools/contracts/ipc";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Electron from "electron";
import { msg } from "gt-i18n";
import { m, onLocaleChange } from "../i18n/messages.ts";
import { MENU_ACTION_CHANNEL } from "../ipc/channels.ts";
import {
  type ComputerUseTraySession,
  updateActiveBackgroundTrayComputerUse,
} from "./BackgroundTray.ts";
import { applyMacPanelBehaviors } from "./BotPanelLevel.ts";
import {
  chooseAppTargetWindow,
  chooseTargets,
  type ComputerUseAgentSession,
  type ObservedAction,
  type ObservedPointer,
} from "./ComputerUseTargetWindow.ts";
import { keepOverlayOnAllHyprlandWorkspaces } from "./LinuxHyprlandOverlay.ts";
import { WindowsTopmostKeeper } from "./WindowsTopmostKeeper.ts";

export type { ComputerUseTraySession };

const DEFAULT_POLL_INTERVAL_MS = 33;
const SEARCH_POLL_INTERVAL_MS = 250;
const TARGET_BOUNDS_POLL_INTERVAL_MS = 250;
const IDLE_OVERLAY_MS = 60_000;
const LOAD_RETRY_MS = 5_000;
const DEFAULT_CORNER_RADIUS = 12;
const NON_MAC_FALLBACK_INSET = 4;
const DISPLAY_AWAKE_IDLE_RELEASE_MS = 600_000;
const CAFFEINATE_PATH = "/usr/bin/caffeinate";
const DRIVER_OVERLAY_APP = "cua-driver";

export type ReleaseDisplayHold = () => void;

export interface ComputerUseDisplayAwakeOptions {
  readonly turnRunning: () => boolean;
  readonly hold: (ended: () => void) => ReleaseDisplayHold;
  readonly idleReleaseMs?: number;
}

export function caffeinateDisplayHold(onError?: (error: Error) => void) {
  return (ended: () => void): ReleaseDisplayHold => {
    const child = NodeChildProcess.spawn(CAFFEINATE_PATH, ["-d", "-w", String(process.pid)], {
      stdio: "ignore",
    });
    child.once("error", (error) => {
      onError?.(error);
      ended();
    });
    child.once("exit", ended);
    child.unref();
    return () => {
      if (child.exitCode === null && child.signalCode === null) child.kill();
    };
  };
}

export function powerSaveBlockerDisplayHold(): (ended: () => void) => ReleaseDisplayHold {
  return () => {
    let blockerId: number | null = null;
    try {
      if (typeof Electron.powerSaveBlocker?.start === "function") {
        blockerId = Electron.powerSaveBlocker.start("prevent-display-sleep");
      }
    } catch {
      blockerId = null;
    }
    return () => {
      if (blockerId === null) return;
      const id = blockerId;
      blockerId = null;
      try {
        if (Electron.powerSaveBlocker?.isStarted(id)) {
          Electron.powerSaveBlocker.stop(id);
        }
      } catch {}
    };
  };
}

export class ComputerUseDisplayAwake {
  readonly #options: ComputerUseDisplayAwakeOptions;
  #releaseHold: ReleaseDisplayHold | null = null;
  #idleRelease: ReturnType<typeof setTimeout> | null = null;

  constructor(options: ComputerUseDisplayAwakeOptions) {
    this.#options = options;
  }

  get active(): boolean {
    return this.#releaseHold !== null;
  }

  noteToolCall(): void {
    if (this.#releaseHold === null) this.#startHold();
    if (this.#idleRelease) clearTimeout(this.#idleRelease);
    const delay = this.#options.idleReleaseMs ?? DISPLAY_AWAKE_IDLE_RELEASE_MS;
    // oxlint-disable-next-line effecttsgo/global-timers -- Turn-scoped safety release timer matching OpenBot.
    this.#idleRelease = setTimeout(() => this.release(), delay);
    this.#idleRelease.unref?.();
  }

  turnEnded(): void {
    if (!this.#options.turnRunning()) this.release();
  }

  release(): void {
    if (this.#idleRelease) {
      clearTimeout(this.#idleRelease);
      this.#idleRelease = null;
    }
    const releaseHold = this.#releaseHold;
    if (releaseHold === null) return;
    this.#releaseHold = null;
    releaseHold();
  }

  #startHold(): void {
    let releaseHold: ReleaseDisplayHold | null = null;
    releaseHold = this.#options.hold(() => {
      if (releaseHold !== null && this.#releaseHold === releaseHold) this.#releaseHold = null;
    });
    this.#releaseHold = releaseHold;
  }
}

export interface VisibleDesktopWindow {
  readonly windowId: number;
  readonly pid: number;
  readonly appName: string;
  readonly title: string;
  readonly bounds: Electron.Rectangle;
  /** Higher zIndex means closer to the user (frontmost has the largest zIndex). */
  readonly zIndex: number;
}

function intersectRectangles(
  left: Electron.Rectangle,
  right: Electron.Rectangle,
): Electron.Rectangle | null {
  const x = Math.max(left.x, right.x);
  const y = Math.max(left.y, right.y);
  const width = Math.min(left.x + left.width, right.x + right.width) - x;
  const height = Math.min(left.y + left.height, right.y + right.height) - y;
  return width > 0 && height > 0 ? { x, y, width, height } : null;
}

export function withoutOverlapRectangles(
  rectangles: readonly Electron.Rectangle[],
): Electron.Rectangle[] {
  if (rectangles.length < 2) return [...rectangles];
  const edges = [
    ...new Set(rectangles.flatMap((rectangle) => [rectangle.x, rectangle.x + rectangle.width])),
  ].sort((left, right) => left - right);
  const parts: Electron.Rectangle[] = [];
  for (let index = 0; index + 1 < edges.length; index += 1) {
    const left = edges[index];
    const right = edges[index + 1];
    if (left === undefined || right === undefined || right <= left) continue;
    const spans = rectangles
      .filter((rectangle) => rectangle.x <= left && rectangle.x + rectangle.width >= right)
      .map((rectangle) => ({ top: rectangle.y, bottom: rectangle.y + rectangle.height }))
      .sort((one, other) => one.top - other.top);
    let open: { top: number; bottom: number } | null = null;
    for (const span of spans) {
      if (open && span.top <= open.bottom) {
        open.bottom = Math.max(open.bottom, span.bottom);
        continue;
      }
      if (open) {
        parts.push({ x: left, y: open.top, width: right - left, height: open.bottom - open.top });
      }
      open = { ...span };
    }
    if (open) {
      parts.push({ x: left, y: open.top, width: right - left, height: open.bottom - open.top });
    }
  }
  return parts;
}

export function computeCoveredAreas(
  target: Pick<VisibleDesktopWindow, "windowId" | "bounds" | "zIndex">,
  visibleWindows: readonly VisibleDesktopWindow[],
  ownPid = process.pid,
  ownCoveringWindowIds: ReadonlySet<number> = new Set(),
): Electron.Rectangle[] {
  const covers: Electron.Rectangle[] = [];
  for (const other of visibleWindows) {
    if (other.windowId === target.windowId || other.zIndex <= target.zIndex) continue;
    if (other.appName === DRIVER_OVERLAY_APP) continue;
    if (other.pid === ownPid && !ownCoveringWindowIds.has(other.windowId)) continue;
    const shared = intersectRectangles(other.bounds, target.bounds);
    if (shared) covers.push(shared);
  }
  return withoutOverlapRectangles(covers);
}

class HighlightOverlayLoadFailed extends Schema.TaggedError<HighlightOverlayLoadFailed>()(
  "HighlightOverlayLoadFailed",
  { cause: Schema.Defect() },
) {}

export class HighlightTargetReadError extends Schema.TaggedError<HighlightTargetReadError>()(
  "HighlightTargetReadError",
  { cause: Schema.Defect() },
) {}

export interface ComputerUseCoveredArea {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface ComputerUseCursorPoint {
  readonly x: number;
  readonly y: number;
}

export interface ComputerUseHighlightTarget {
  readonly windowId: number;
  readonly title: string;
  readonly bounds: Electron.Rectangle;
  readonly covered: readonly Electron.Rectangle[];
}

export interface ComputerUseHighlightPlacement {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly cornerRadius: number;
  readonly windowTitle: string;
  readonly badgeLabel: string;
  readonly cursor: ComputerUseCursorPoint | null;
  readonly cursorName: string | null;
  readonly covered: readonly ComputerUseCoveredArea[];
}

export interface HighlightOverlayWindow {
  setBounds(bounds: Electron.Rectangle, animate: boolean): void;
  showInactive(): void;
  hide(): void;
  destroy(): void;
  isDestroyed(): boolean;
  isVisible(): boolean;
}

export interface HighlightDisplay {
  readonly id: number;
  readonly bounds: Electron.Rectangle;
}

export interface ComputerUseHighlight {
  readonly id: string;
  readonly target: ComputerUseHighlightTarget;
  readonly cursor: ComputerUseCursorPoint | null;
  readonly cursorName?: string | null;
}

export interface ComputerUseHighlightControllerOptions<
  W extends HighlightOverlayWindow = Electron.BrowserWindow,
> {
  readonly createWindow: (bounds: Electron.Rectangle) => W;
  readonly loadWindow: (window: W) => Promise<void>;
  readonly place: (window: W, placements: readonly ComputerUseHighlightPlacement[]) => void;
  readonly readTargets: (
    previous: ReadonlyMap<string, ComputerUseHighlightTarget>,
  ) => Effect.Effect<readonly ComputerUseHighlight[], HighlightTargetReadError>;
  readonly displays: () => readonly HighlightDisplay[];
  readonly idle?: () => boolean;
  readonly cornerRadius?: number;
  readonly pollIntervalMs?: number;
}

interface OverlayEntry<W> {
  readonly window: W;
  loaded: boolean;
  bounds: Electron.Rectangle;
}

class ComputerUseHighlightController<W extends HighlightOverlayWindow = Electron.BrowserWindow> {
  readonly #options: ComputerUseHighlightControllerOptions<W>;
  readonly #overlays = new Map<number, OverlayEntry<W>>();
  #targets: ReadonlyMap<string, ComputerUseHighlightTarget> = new Map();
  #pollFiber: Fiber.Fiber<unknown, never> | null = null;
  #pollInterval = 0;
  #tick: Deferred.Deferred<void> | null = null;
  #destroyed = false;
  #hiddenAt: number | null = null;
  #loadFailedAt: number | null = null;
  #generation = 0;

  constructor(options: ComputerUseHighlightControllerOptions<W>) {
    this.#options = options;
  }

  get visible(): boolean {
    for (const overlay of this.#overlays.values()) {
      if (!overlay.window.isDestroyed() && overlay.window.isVisible()) return true;
    }
    return false;
  }

  start(): void {
    if (this.#destroyed || this.#pollFiber) return;
    this.#poll(this.#options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS);
    Effect.runFork(this.refresh());
  }

  #poll(interval: number): void {
    if (this.#pollFiber && this.#pollInterval === interval) return;
    this.#stopPolling();
    this.#pollInterval = interval;
    this.#pollFiber = Effect.runFork(
      Effect.sleep(Duration.millis(interval)).pipe(
        Effect.andThen(this.refresh()),
        Effect.repeat(Schedule.spaced(Duration.millis(interval))),
      ),
    );
  }

  #stopPolling(): void {
    const active = this.#pollFiber;
    this.#pollFiber = null;
    if (active) {
      Effect.runFork(Fiber.interrupt(active));
    }
  }

  stop(): void {
    this.#generation += 1;
    this.#stopPolling();
    this.#hide(performance.now());
    this.#retireAll();
  }

  refresh(): Effect.Effect<void> {
    return Effect.suspend(() => {
      if (this.#destroyed) return Effect.void;
      if (this.#tick) return Deferred.await(this.#tick);
      const tick = Deferred.makeUnsafe<void>();
      this.#tick = tick;
      const failed = () =>
        Clock.currentTimeMillis.pipe(
          Effect.flatMap((now) =>
            Effect.sync(() => {
              this.#hide(now);
            }),
          ),
        );
      return this.#refresh().pipe(
        Effect.catch(() => failed()),
        Effect.catchDefect(() => failed()),
        Effect.ensuring(
          Effect.suspend(() => {
            this.#tick = null;
            return Deferred.done(tick, Exit.void);
          }),
        ),
      );
    });
  }

  destroy(): void {
    this.#destroyed = true;
    this.stop();
  }

  readonly #refresh = Effect.fn("ComputerUseHighlight.refresh")(function* (
    this: ComputerUseHighlightController<W>,
  ) {
    const generation = this.#generation;
    const stale = () => this.#destroyed || this.#generation !== generation;
    const highlights = yield* this.#options.readTargets(this.#targets);
    if (stale()) return;
    const now = yield* Clock.currentTimeMillis;
    this.#targets = new Map(highlights.map((highlight) => [highlight.id, highlight.target]));
    if (highlights.length === 0) {
      this.#hide(now);
      if (this.#overlays.size === 0 && this.#options.idle?.() && this.#pollFiber) {
        this.#stopPolling();
      } else if (this.#pollFiber) {
        this.#poll(
          Math.max(
            this.#options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS,
            SEARCH_POLL_INTERVAL_MS,
          ),
        );
      }
      return;
    }
    if (this.#pollFiber) this.#poll(this.#options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS);
    const displays = this.#options.displays();
    for (const id of this.#overlays.keys()) {
      if (!displays.some((display) => display.id === id)) this.#retire(id);
    }
    for (const display of displays) {
      let overlay = this.#overlays.get(display.id);
      if (!overlay || overlay.window.isDestroyed()) {
        if (this.#loadFailedAt !== null && now - this.#loadFailedAt < LOAD_RETRY_MS) {
          continue;
        }
        overlay = {
          window: this.#options.createWindow(display.bounds),
          loaded: false,
          bounds: display.bounds,
        };
        this.#overlays.set(display.id, overlay);
      }
      if (!overlay.loaded) {
        const window = overlay.window;
        const displayId = display.id;
        yield* Effect.tryPromise({
          try: () => this.#options.loadWindow(window),
          catch: (cause) => new HighlightOverlayLoadFailed({ cause }),
        }).pipe(
          Effect.tapError(() =>
            Clock.currentTimeMillis.pipe(
              Effect.flatMap((failedAt) =>
                Effect.sync(() => {
                  if (!stale()) this.#loadFailedAt = failedAt;
                  if (this.#overlays.get(displayId)?.window === window) this.#retire(displayId);
                }),
              ),
            ),
          ),
        );
        if (stale() || overlay.window.isDestroyed()) return;
        overlay.loaded = true;
        this.#loadFailedAt = null;
      }
      if (!sameRectangle(overlay.bounds, display.bounds)) {
        overlay.bounds = display.bounds;
        overlay.window.setBounds(display.bounds, false);
      }
      this.#place(overlay.window, highlights, display.bounds);
    }
  }).bind(this);

  #place(window: W, highlights: readonly ComputerUseHighlight[], display: Electron.Rectangle) {
    const cornerRadius = this.#options.cornerRadius ?? DEFAULT_CORNER_RADIUS;
    this.#options.place(
      window,
      highlights.map(({ id, target, cursor, cursorName }) => ({
        id,
        x: target.bounds.x - display.x,
        y: target.bounds.y - display.y,
        width: target.bounds.width,
        height: target.bounds.height,
        cornerRadius,
        windowTitle: target.title,
        badgeLabel: target.title
          ? m(msg`Bot controlling ${{ windowTitle: target.title }}`)
          : m(msg("Computer Use active")),
        cursor: cursorIn(cursor, display),
        cursorName: cursorName ?? null,
        covered: target.covered.map((area) => inDisplay(area, display)),
      })),
    );
    if (!window.isVisible()) window.showInactive();
    this.#hiddenAt = null;
  }

  #hide(now: number): void {
    this.#targets = new Map();
    this.#hiddenAt ??= now;
    if (now - this.#hiddenAt >= IDLE_OVERLAY_MS) {
      this.#retireAll();
      return;
    }
    for (const overlay of this.#overlays.values()) {
      if (!overlay.window.isDestroyed() && overlay.window.isVisible()) overlay.window.hide();
    }
  }

  #retireAll(): void {
    for (const id of this.#overlays.keys()) this.#retire(id);
  }

  #retire(id: number): void {
    const overlay = this.#overlays.get(id);
    this.#overlays.delete(id);
    if (overlay && !overlay.window.isDestroyed()) overlay.window.destroy();
  }
}

function cursorIn(
  point: ComputerUseCursorPoint | null,
  display: Electron.Rectangle,
): ComputerUseCursorPoint | null {
  if (!point) return null;
  const x = point.x - display.x;
  const y = point.y - display.y;
  if (x < 0 || y < 0 || x > display.width || y > display.height) return null;
  return { x, y };
}

function inDisplay(area: Electron.Rectangle, display: Electron.Rectangle): ComputerUseCoveredArea {
  return {
    x: area.x - display.x,
    y: area.y - display.y,
    width: area.width,
    height: area.height,
  };
}

function sameRectangle(left: Electron.Rectangle | null, right: Electron.Rectangle): boolean {
  return (
    left !== null &&
    left.x === right.x &&
    left.y === right.y &&
    left.width === right.width &&
    left.height === right.height
  );
}

// Static, animation-free overlay document rendered inside each transparent click-through highlight window.
const OVERLAY_HTML = `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
  html, body, #root {
    margin: 0;
    padding: 0;
    width: 100%;
    height: 100%;
    overflow: hidden;
    background: transparent;
    pointer-events: none;
    user-select: none;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  }
  #root {
    position: relative;
  }
  .cua-frame {
    position: absolute;
    box-sizing: border-box;
    border: 2px solid #2563eb;
    box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.35), 0 0 0 1px rgba(37, 99, 235, 0.35);
    pointer-events: none;
  }
  .cua-badge {
    position: absolute;
    top: 8px;
    left: 10px;
    padding: 3px 9px;
    border-radius: 6px;
    background: rgba(15, 23, 42, 0.88);
    border: 1px solid rgba(59, 130, 246, 0.7);
    color: #f8fafc;
    font-size: 11px;
    font-weight: 600;
    line-height: 1.3;
    letter-spacing: 0.01em;
    white-space: nowrap;
    max-width: calc(100% - 20px);
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .cua-cursor {
    position: absolute;
    left: 0;
    top: 0;
    pointer-events: none;
    display: inline-flex;
    align-items: flex-start;
    gap: 4px;
  }
  .cua-cursor-name {
    margin-top: 14px;
    padding: 2px 7px;
    border-radius: 999px;
    background: #2563eb;
    color: #ffffff;
    font-size: 11px;
    font-weight: 600;
    line-height: 1.25;
    white-space: nowrap;
    box-shadow: 0 2px 6px rgba(15, 23, 42, 0.35);
  }
</style>
</head>
<body>
<div id="root"></div>
<script>
  function buildClipOutside(covered, frameX, frameY) {
    if (!Array.isArray(covered) || covered.length === 0) return "";
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const rectPath = function(x, y, w, h) {
      return "M" + x + " " + y + "H" + (x + w) + "V" + (y + h) + "H" + x + "Z";
    };
    const holes = covered.map(function(area) {
      return rectPath(area.x - frameX, area.y - frameY, area.width, area.height);
    });
    return 'path(evenodd, "' + [rectPath(-frameX, -frameY, vw, vh), ...holes].join(" ") + '")';
  }

  window.__updateComputerUseHighlight = function(placements) {
    const root = document.getElementById("root");
    if (!root) return;
    root.textContent = "";
    for (const item of placements || []) {
      if (!item || item.width <= 0 || item.height <= 0) continue;
      const frame = document.createElement("div");
      frame.className = "cua-frame";
      frame.style.left = item.x + "px";
      frame.style.top = item.y + "px";
      frame.style.width = item.width + "px";
      frame.style.height = item.height + "px";
      frame.style.borderRadius = (item.cornerRadius || 12) + "px";
      const clip = buildClipOutside(item.covered, item.x, item.y);
      if (clip) frame.style.clipPath = clip;
      if (item.badgeLabel) {
        const badge = document.createElement("div");
        badge.className = "cua-badge";
        badge.textContent = item.badgeLabel;
        frame.appendChild(badge);
      }
      root.appendChild(frame);

      if (item.cursor && typeof item.cursor.x === "number" && typeof item.cursor.y === "number") {
        const cursor = document.createElement("div");
        cursor.className = "cua-cursor";
        cursor.style.transform = "translate(" + Math.round(item.cursor.x) + "px, " + Math.round(item.cursor.y) + "px)";
        const cursorClip = buildClipOutside(item.covered, item.cursor.x, item.cursor.y);
        if (cursorClip) cursor.style.clipPath = cursorClip;
        const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
        svg.setAttribute("width", "18");
        svg.setAttribute("height", "20");
        svg.setAttribute("viewBox", "0 0 18 20");
        const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
        path.setAttribute("d", "M1.5 1.5L15.5 10.2L8.9 11.4L6.2 17.8L1.5 1.5Z");
        path.setAttribute("fill", "#2563eb");
        path.setAttribute("stroke", "#ffffff");
        path.setAttribute("stroke-width", "1.5");
        path.setAttribute("stroke-linejoin", "round");
        svg.appendChild(path);
        cursor.appendChild(svg);
        if (item.cursorName) {
          const nameTag = document.createElement("span");
          nameTag.className = "cua-cursor-name";
          nameTag.textContent = item.cursorName;
          cursor.appendChild(nameTag);
        }
        root.appendChild(cursor);
      }
    }
  };
</script>
</body>
</html>`;

const OVERLAY_DATA_URL = `data:text/html;charset=utf-8,${encodeURIComponent(OVERLAY_HTML)}`;

function createComputerUseHighlightWindow(
  bounds: Electron.Rectangle,
  platform: NodeJS.Platform,
): Electron.BrowserWindow {
  const mac = platform === "darwin";
  const window = new Electron.BrowserWindow({
    ...bounds,
    show: false,
    transparent: true,
    frame: false,
    focusable: false,
    hiddenInMissionControl: true,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    enableLargerThanScreen: true,
    hasShadow: false,
    skipTaskbar: true,
    acceptFirstMouse: false,
    autoHideMenuBar: true,
    type: mac ? "panel" : platform === "linux" ? "dock" : "toolbar",
    backgroundColor: "#00000000",
    webPreferences: {
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
    },
  });
  window.setAlwaysOnTop(true, mac ? "floating" : "normal");
  if (mac) {
    window.excludedFromShownWindowsMenu = true;
    window.setWindowButtonVisibility(false);
    window.setVisibleOnAllWorkspaces(true, {
      visibleOnFullScreen: true,
      skipTransformProcessType: true,
    });
    applyMacPanelBehaviors(window, {
      preventActivation: true,
      hideFromSwitchers: true,
      keepThroughAppHide: true,
      stationary: true,
      withoutAnimation: true,
    });
  } else if (platform === "linux") {
    window.setVisibleOnAllWorkspaces(true);
    keepOverlayOnAllHyprlandWorkspaces(window, process.env, platform);
  }
  window.setIgnoreMouseEvents(true);
  window.webContents.setZoomMode("isolated");
  window.webContents.setZoomFactor(1);
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  return window;
}

const JXA_VISIBLE_WINDOWS_SCRIPT = `
ObjC.import("CoreGraphics");
ObjC.import("Foundation");
function run() {
  const list = $.CGWindowListCopyWindowInfo(
    $.kCGWindowListOptionOnScreenOnly | $.kCGWindowListExcludeDesktopElements,
    $.kCGNullWindowID
  );
  const count = Number($.CFArrayGetCount(list));
  const out = [];
  for (let i = 0; i < count; i++) {
    const info = ObjC.castRefToObject($.CFArrayGetValueAtIndex(list, i));
    const layer = Number(info.objectForKey("kCGWindowLayer") || 0);
    if (layer !== 0) continue;
    const alpha = Number(info.objectForKey("kCGWindowAlpha"));
    if (Number.isFinite(alpha) && alpha <= 0.01) continue;
    const bounds = info.objectForKey("kCGWindowBounds");
    if (!bounds) continue;
    const x = Number(bounds.objectForKey("X") || 0);
    const y = Number(bounds.objectForKey("Y") || 0);
    const width = Number(bounds.objectForKey("Width") || 0);
    const height = Number(bounds.objectForKey("Height") || 0);
    if (width < 40 || height < 40) continue;
    const owner = String(ObjC.unwrap(info.objectForKey("kCGWindowOwnerName")) || "");
    const title = String(ObjC.unwrap(info.objectForKey("kCGWindowName")) || "");
    const windowId = Number(info.objectForKey("kCGWindowNumber") || 0);
    const pid = Number(info.objectForKey("kCGWindowOwnerPID") || 0);
    // CGWindowListCopyWindowInfo returns front-to-back, so invert index for higher = frontmost.
    out.push({
      windowId,
      pid,
      appName: owner,
      title,
      zIndex: count - i,
      bounds: { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) },
    });
  }
  return JSON.stringify(out);
}
`;

const DecodedVisibleWindowsSchema = Schema.fromJsonString(
  Schema.Array(
    Schema.Struct({
      windowId: Schema.Number,
      pid: Schema.Number,
      appName: Schema.String,
      title: Schema.String,
      zIndex: Schema.Number,
      bounds: Schema.Struct({
        x: Schema.Number,
        y: Schema.Number,
        width: Schema.Number,
        height: Schema.Number,
      }),
    }),
  ),
);
const decodeVisibleWindows = Schema.decodeUnknownSync(DecodedVisibleWindowsSchema);

const readMacVisibleWindows = (): Effect.Effect<
  readonly VisibleDesktopWindow[],
  HighlightTargetReadError
> =>
  Effect.callback<readonly VisibleDesktopWindow[], HighlightTargetReadError>((resume) => {
    const child = NodeChildProcess.execFile(
      "/usr/bin/osascript",
      ["-l", "JavaScript", "-e", JXA_VISIBLE_WINDOWS_SCRIPT],
      { timeout: 2_000, maxBuffer: 256 * 1024 },
      (error, stdout) => {
        if (error) {
          resume(Effect.succeed([]));
          return;
        }
        const trimmed = (stdout ?? "").trim();
        if (!trimmed) {
          resume(Effect.succeed([]));
          return;
        }
        try {
          resume(Effect.succeed(decodeVisibleWindows(trimmed)));
          return;
        } catch {
          resume(Effect.succeed([]));
        }
      },
    );
    return Effect.sync(() => {
      child.kill();
    });
  });

const JXA_TARGET_WINDOW_BOUNDS_SCRIPT = `
function run(argv) {
  const appName = String(argv[0] || "");
  if (!appName) return "";
  const se = Application("System Events");
  const proc = se.applicationProcesses.byName(appName);
  if (!proc.exists()) return "";
  const wins = proc.windows();
  if (!wins || wins.length === 0) return "";
  const pos = wins[0].position();
  const sz = wins[0].size();
  return JSON.stringify({ x: Number(pos[0]), y: Number(pos[1]), width: Number(sz[0]), height: Number(sz[1]) });
}
`;

const DecodedBoundsSchema = Schema.fromJsonString(
  Schema.Struct({
    x: Schema.Number,
    y: Schema.Number,
    width: Schema.Number,
    height: Schema.Number,
  }),
);
const decodeBounds = Schema.decodeUnknownSync(DecodedBoundsSchema);

const readMacAppWindowBounds = (
  appName: string,
): Effect.Effect<Electron.Rectangle | null, HighlightTargetReadError> =>
  Effect.callback<Electron.Rectangle | null, HighlightTargetReadError>((resume) => {
    const child = NodeChildProcess.execFile(
      "/usr/bin/osascript",
      ["-l", "JavaScript", "-e", JXA_TARGET_WINDOW_BOUNDS_SCRIPT, "--", appName],
      { timeout: 2_000, maxBuffer: 64 * 1024 },
      (error, stdout) => {
        if (error) {
          resume(Effect.succeed(null));
          return;
        }
        const trimmed = (stdout ?? "").trim();
        if (!trimmed) {
          resume(Effect.succeed(null));
          return;
        }
        try {
          const parsed = decodeBounds(trimmed);
          if (parsed.width > 0 && parsed.height > 0) {
            resume(
              Effect.succeed({
                x: Math.round(parsed.x),
                y: Math.round(parsed.y),
                width: Math.round(parsed.width),
                height: Math.round(parsed.height),
              }),
            );
            return;
          }
        } catch {
          // Ignore malformed bounds and keep overlay hidden until next poll.
        }
        resume(Effect.succeed(null));
      },
    );
    return Effect.sync(() => {
      child.kill();
    });
  });

const PS_VISIBLE_WINDOWS_SCRIPT = `
Add-Type -TypeDefinition @"
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public class BudWinEnum {
  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
}
"@ -ErrorAction SilentlyContinue
$list = New-Object System.Collections.Generic.List[object]
$null = [BudWinEnum]::EnumWindows([BudWinEnum+EnumWindowsProc]{
  param($hWnd, $lParam)
  if (-not [BudWinEnum]::IsWindowVisible($hWnd) -or [BudWinEnum]::IsIconic($hWnd)) { return $true }
  $r = New-Object BudWinEnum+RECT
  if (-not [BudWinEnum]::GetWindowRect($hWnd, [ref]$r)) { return $true }
  $w = $r.Right - $r.Left; $h = $r.Bottom - $r.Top
  if ($w -lt 40 -or $h -lt 40) { return $true }
  $sb = New-Object System.Text.StringBuilder 256
  [void][BudWinEnum]::GetWindowText($hWnd, $sb, 256)
  $title = $sb.ToString()
  $pidOut = 0
  [void][BudWinEnum]::GetWindowThreadProcessId($hWnd, [ref]$pidOut)
  $appName = ""
  try { $appName = (Get-Process -Id $pidOut -ErrorAction Stop).ProcessName } catch {}
  $list.Add([PSCustomObject]@{ windowId = [int64]$hWnd; pid = [int]$pidOut; appName = $appName; title = $title; bounds = @{ x = $r.Left; y = $r.Top; width = $w; height = $h } })
  return $true
}, [IntPtr]::Zero)
$count = $list.Count
$out = for ($i = 0; $i -lt $count; $i++) {
  $item = $list[$i]
  [PSCustomObject]@{ windowId = $item.windowId; pid = $item.pid; appName = $item.appName; title = $item.title; zIndex = $count - $i; bounds = $item.bounds }
}
ConvertTo-Json -InputObject @($out) -Compress -Depth 4
`;

export function parseX11WmctrlWindows(stdout: string): VisibleDesktopWindow[] {
  const lines = stdout
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter(Boolean);
  const windows: VisibleDesktopWindow[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    // wmctrl -lGpx format: <hexId> <desktop> <pid> <x> <y> <w> <h> <wm_class> <host> <title...>
    const match =
      /^(0x[0-9a-f]+)\s+(-?\d+)\s+(\d+)\s+(-?\d+)\s+(-?\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+\S+\s*(.*)$/iu.exec(
        lines[index]!,
      );
    if (!match) continue;
    const width = Number.parseInt(match[6]!, 10);
    const height = Number.parseInt(match[7]!, 10);
    if (width < 40 || height < 40) continue;
    const wmClass = match[8]!.split(".").at(-1) ?? match[8]!;
    windows.push({
      windowId: Number.parseInt(match[1]!, 16),
      pid: Number.parseInt(match[3]!, 10),
      appName: wmClass,
      title: match[9]!.trim(),
      zIndex: index + 1,
      bounds: {
        x: Number.parseInt(match[4]!, 10),
        y: Number.parseInt(match[5]!, 10),
        width,
        height,
      },
    });
  }
  return windows;
}

const readWin32VisibleWindows = (): Effect.Effect<
  readonly VisibleDesktopWindow[],
  HighlightTargetReadError
> =>
  Effect.callback<readonly VisibleDesktopWindow[], HighlightTargetReadError>((resume) => {
    const child = NodeChildProcess.execFile(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", PS_VISIBLE_WINDOWS_SCRIPT],
      { timeout: 2_000, maxBuffer: 256 * 1024, windowsHide: true },
      (error, stdout) => {
        if (error || !stdout?.trim()) {
          resume(Effect.succeed([]));
          return;
        }
        try {
          resume(Effect.succeed(decodeVisibleWindows(stdout.trim())));
        } catch {
          resume(Effect.succeed([]));
        }
      },
    );
    return Effect.sync(() => {
      child.kill();
    });
  });

const readLinuxVisibleWindows = (): Effect.Effect<
  readonly VisibleDesktopWindow[],
  HighlightTargetReadError
> =>
  Effect.callback<readonly VisibleDesktopWindow[], HighlightTargetReadError>((resume) => {
    const child = NodeChildProcess.execFile(
      "wmctrl",
      ["-lGpx"],
      { timeout: 2_000, maxBuffer: 256 * 1024 },
      (error, stdout) => {
        if (error || !stdout?.trim()) {
          resume(Effect.succeed([]));
          return;
        }
        resume(Effect.succeed(parseX11WmctrlWindows(stdout)));
      },
    );
    return Effect.sync(() => {
      child.kill();
    });
  });

function fallbackDesktopBounds(): Electron.Rectangle | null {
  try {
    const primary = Electron.screen.getPrimaryDisplay();
    const workArea = primary?.workArea ?? primary?.bounds;
    if (!workArea || workArea.width <= 0 || workArea.height <= 0) return null;
    const inset = NON_MAC_FALLBACK_INSET;
    return {
      x: workArea.x + inset,
      y: workArea.y + inset,
      width: Math.max(1, workArea.width - inset * 2),
      height: Math.max(1, workArea.height - inset * 2),
    };
  } catch {
    return null;
  }
}

function readCurrentCursorPoint(): ComputerUseCursorPoint | null {
  try {
    if (typeof Electron.screen?.getCursorScreenPoint !== "function") return null;
    const pt = Electron.screen.getCursorScreenPoint();
    if (typeof pt?.x === "number" && typeof pt?.y === "number") {
      return { x: Math.round(pt.x), y: Math.round(pt.y) };
    }
  } catch {
    // Ignore cursor probe errors on headless or restricted environments.
  }
  return null;
}

export interface ComputerUseOverlayState {
  readonly active: boolean;
  readonly targetApp: string | null;
  readonly bounds?: Electron.Rectangle | null;
  readonly sessions?: readonly ComputerUseTraySession[];
  readonly action?: ObservedAction | null;
  readonly pointer?: ObservedPointer | null;
  readonly agentSessions?: readonly ComputerUseAgentSession[];
}

export function installComputerUseOverlay(main: Electron.BrowserWindow, platform: NodeJS.Platform) {
  let current: ComputerUseOverlayState = {
    active: false,
    targetApp: null,
    bounds: null,
    sessions: [],
    action: null,
    pointer: null,
    agentSessions: [],
  };
  const topmostKeeper = platform === "win32" ? new WindowsTopmostKeeper() : null;

  const highlight = new ComputerUseHighlightController<Electron.BrowserWindow>({
    pollIntervalMs: TARGET_BOUNDS_POLL_INTERVAL_MS,
    createWindow: (bounds) => {
      const window = createComputerUseHighlightWindow(bounds, platform);
      topmostKeeper?.keep(window);
      return window;
    },
    loadWindow: (window) => window.loadURL(OVERLAY_DATA_URL),
    place: (window, placements) => {
      if (window.isDestroyed()) return;
      void window.webContents
        .executeJavaScript(
          `window.__updateComputerUseHighlight(${JSON.stringify(placements)})`,
          false,
        )
        .catch(() => {});
    },
    displays: () =>
      Electron.screen.getAllDisplays().map((display) => ({
        id: display.id,
        bounds: display.bounds,
      })),
    idle: () => !current.active,
    readTargets: Effect.fn("ComputerUseOverlay.readTargets")(function* (previous) {
      if (!current.active) return [];
      const label = current.targetApp?.trim() || "";
      const activeCursorName = current.sessions?.[0]?.name ?? null;
      const cursor = readCurrentCursorPoint();
      const explicit = current.bounds ?? null;
      if (explicit && explicit.width > 0 && explicit.height > 0) {
        return [
          {
            id: "target-lock",
            target: {
              windowId: 1,
              title: label,
              bounds: explicit,
              covered: [],
            },
            cursor,
            cursorName: activeCursorName,
          },
        ];
      }
      const hasAgentSessions = (current.agentSessions?.length ?? 0) > 0;
      if (label || hasAgentSessions || current.action || current.pointer) {
        const visibleWindows =
          platform === "darwin"
            ? yield* readMacVisibleWindows()
            : platform === "win32"
              ? yield* readWin32VisibleWindows()
              : yield* readLinuxVisibleWindows();
        const driverWindows = visibleWindows.map((win) => ({
          ...win,
          onScreen: true,
          onCurrentSpace: true,
        }));
        if (hasAgentSessions) {
          const payload = {
            windows: driverWindows.map((win) => ({
              window_id: win.windowId,
              pid: win.pid,
              app_name: win.appName,
              title: win.title,
              bounds: win.bounds,
              z_index: win.zIndex,
              is_on_screen: win.onScreen,
              on_current_space: win.onCurrentSpace,
            })),
          };
          const now = yield* Clock.currentTimeMillis;
          const tracked = chooseTargets({
            windows: payload,
            sessions: current.agentSessions ?? [],
            ownPid: process.pid,
            previous,
            now,
          });
          if (tracked.length > 0) {
            return tracked.map((entry) => {
              const sessionName =
                current.agentSessions?.find((session) => session.agentId === entry.agentId)
                  ?.agentName ??
                current.sessions?.find((session) => session.agentId === entry.agentId)?.name ??
                activeCursorName;
              return {
                id: entry.agentId,
                target: entry.target,
                cursor: entry.pointer ?? cursor,
                cursorName: sessionName,
              };
            });
          }
        }
        const key = label ? `app:${label}` : "target-window";
        const previousTarget =
          previous.get(key) ??
          [...previous.entries()].find(([entryId]) => entryId.startsWith(`${key}:`))?.[1] ??
          null;
        const resolvedTarget = chooseAppTargetWindow({
          windows: driverWindows,
          targetApp: label,
          ownPid: process.pid,
          previous: previousTarget,
          action: current.action ?? null,
          pointer: current.pointer ?? null,
        });
        if (resolvedTarget) {
          return [
            {
              id: key,
              target: {
                ...resolvedTarget,
                title: resolvedTarget.title || label,
              },
              cursor,
              cursorName: activeCursorName,
            },
          ];
        }
        if (label && platform === "darwin") {
          const resolved = yield* readMacAppWindowBounds(label);
          if (resolved) {
            return [
              {
                id: key,
                target: {
                  windowId: 1,
                  title: label,
                  bounds: resolved,
                  covered: [],
                },
                cursor,
                cursorName: activeCursorName,
              },
            ];
          }
        }
      }
      // On non-macOS (or when macOS cannot inspect target window bounds yet), show a clean workArea border.
      const fallback = fallbackDesktopBounds();
      if (!fallback) return [];
      return [
        {
          id: label ? `fallback:${label}` : "desktop-fallback",
          target: {
            windowId: 1,
            title: label,
            bounds: fallback,
            covered: [],
          },
          cursor,
          cursorName: activeCursorName,
        },
      ];
    }),
  });

  const createDisplayAwakeHold = (): ((ended: () => void) => ReleaseDisplayHold) => {
    if (platform === "darwin") {
      return (ended) => {
        let fallbackRelease: ReleaseDisplayHold | null = null;
        const releaseCaffeinate = caffeinateDisplayHold(() => {
          fallbackRelease = powerSaveBlockerDisplayHold()(ended);
        })(ended);
        return () => {
          releaseCaffeinate();
          fallbackRelease?.();
        };
      };
    }
    return powerSaveBlockerDisplayHold();
  };

  const displayAwake = new ComputerUseDisplayAwake({
    turnRunning: () => current.active,
    hold: createDisplayAwakeHold(),
  });

  const syncDisplaySleepBlocker = (active: boolean): void => {
    if (active) {
      displayAwake.noteToolCall();
      return;
    }
    displayAwake.turnEnded();
  };

  function handleEmergencyStop(agentId?: string): void {
    const trimmedAgentId = agentId?.trim();
    if (trimmedAgentId) {
      const remaining = (current.sessions ?? []).filter(
        (session) => session.agentId !== trimmedAgentId,
      );
      if (remaining.length === 0) {
        current = { active: false, targetApp: null, bounds: null, sessions: [] };
        syncDisplaySleepBlocker(false);
        highlight.stop();
      } else {
        current = { ...current, sessions: remaining };
      }
      syncTray();
      if (!main.isDestroyed()) {
        main.webContents.send(
          MENU_ACTION_CHANNEL,
          `${COMPUTER_USE_EMERGENCY_STOP_MENU_ACTION}:${trimmedAgentId}`,
        );
      }
      return;
    }

    current = { active: false, targetApp: null, bounds: null, sessions: [] };
    syncDisplaySleepBlocker(false);
    highlight.stop();
    syncTray();
    if (!main.isDestroyed()) {
      main.webContents.send(MENU_ACTION_CHANNEL, COMPUTER_USE_EMERGENCY_STOP_MENU_ACTION);
    }
  }

  function syncTray(): void {
    updateActiveBackgroundTrayComputerUse({
      active: current.active,
      targetApp: current.targetApp,
      sessions: current.sessions ?? [],
      onEmergencyStop: handleEmergencyStop,
    });
  }

  const unsubscribeLocale = onLocaleChange(() => {
    if (current.active) {
      syncTray();
      Effect.runFork(highlight.refresh());
    }
  });

  function update(next: ComputerUseOverlayState): void {
    current = {
      active: next.active,
      targetApp: next.targetApp,
      bounds: next.bounds ?? null,
      sessions: next.sessions ?? [],
      action: next.action ?? null,
      pointer: next.pointer ?? null,
      agentSessions: next.agentSessions ?? [],
    };
    syncDisplaySleepBlocker(current.active);
    syncTray();
    if (!current.active) {
      highlight.stop();
      return;
    }
    highlight.start();
    Effect.runFork(highlight.refresh());
  }

  function destroy(): void {
    current = {
      active: false,
      targetApp: null,
      bounds: null,
      sessions: [],
      action: null,
      pointer: null,
      agentSessions: [],
    };
    unsubscribeLocale();
    topmostKeeper?.dispose();
    syncDisplaySleepBlocker(false);
    highlight.destroy();
    updateActiveBackgroundTrayComputerUse({
      active: false,
      targetApp: null,
      sessions: [],
    });
  }

  return { update, destroy };
}
