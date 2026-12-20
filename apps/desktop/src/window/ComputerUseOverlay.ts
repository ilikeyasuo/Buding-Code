// oxlint-disable effecttsgo/node-builtin-import -- Resolving target app window bounds on macOS uses osascript JXA.
import * as NodeChildProcess from "node:child_process";
import { COMPUTER_USE_EMERGENCY_STOP_MENU_ACTION } from "@t3tools/contracts";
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

const DEFAULT_POLL_INTERVAL_MS = 33;
const SEARCH_POLL_INTERVAL_MS = 250;
const TARGET_BOUNDS_POLL_INTERVAL_MS = 250;
const IDLE_OVERLAY_MS = 60_000;
const LOAD_RETRY_MS = 5_000;
const DEFAULT_CORNER_RADIUS = 12;
const COMPUTER_USE_TRAY_LIMIT = 10;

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
  readonly cursor: ComputerUseCursorPoint | null;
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
      highlights.map(({ id, target, cursor }) => ({
        id,
        x: target.bounds.x - display.x,
        y: target.bounds.y - display.y,
        width: target.bounds.width,
        height: target.bounds.height,
        cornerRadius,
        windowTitle: target.title,
        cursor: cursorIn(cursor, display),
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
</style>
</head>
<body>
<div id="root"></div>
<script>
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
      if (item.windowTitle) {
        const badge = document.createElement("div");
        badge.className = "cua-badge";
        badge.textContent = "Bot controlling " + item.windowTitle;
        frame.appendChild(badge);
      }
      root.appendChild(frame);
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
  } else if (platform === "linux") {
    window.setVisibleOnAllWorkspaces(true);
  }
  window.setIgnoreMouseEvents(true);
  window.webContents.setZoomMode("isolated");
  window.webContents.setZoomFactor(1);
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  return window;
}

export interface ComputerUseTraySession {
  readonly agentId: string;
  readonly name: string;
}

export interface ComputerUseTrayItem {
  readonly type?: "separator";
  readonly label?: string;
  readonly enabled?: boolean;
  readonly agentId?: string;
  readonly click?: () => void;
  readonly submenu?: ComputerUseTrayItem[];
}

export interface ComputerUseTrayLabels {
  readonly heading: string;
  readonly more: string;
  readonly stopAll: string;
  readonly stop: (name: string) => string;
}

function resolveComputerUseTrayLabels(): ComputerUseTrayLabels {
  return {
    heading: m(msg("Computer Use active")),
    more: m(msg("More active sessions")),
    stopAll: m(msg("Emergency Stop All")),
    stop: (name) => m(msg`Emergency Stop (${{ name }})`),
  };
}

function computerUseTrayItems(
  sessions: readonly ComputerUseTraySession[],
  labels: ComputerUseTrayLabels,
  stop: (agentId: string) => void,
): ComputerUseTrayItem[] {
  if (sessions.length === 0) return [];
  const stopItem = ({ agentId, name }: ComputerUseTraySession): ComputerUseTrayItem => ({
    label: labels.stop(name),
    agentId,
    click: () => stop(agentId),
  });
  const shown = sessions.slice(0, COMPUTER_USE_TRAY_LIMIT).map(stopItem);
  const more = sessions.slice(COMPUTER_USE_TRAY_LIMIT).map(stopItem);
  const stopAll = () => {
    for (const session of sessions) stop(session.agentId);
  };
  return [
    { label: labels.heading, enabled: false },
    ...shown,
    ...(more.length > 0 ? [{ label: labels.more, submenu: more }] : []),
    ...(sessions.length > 1 ? [{ label: labels.stopAll, click: stopAll }] : []),
    { type: "separator" },
  ];
}

// 16x16 monochrome status dot PNG (template image on macOS) so the tray requires no disk asset.
const TRAY_ICON_DATA_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAWElEQVR42mNgGAUw8B8f/v//Pz51////x6v5////+NRjM+D/f1wa/uNRjy4PN51Y8xH6iTWArAGETiAWwGgAwQMQGwBjAOoBgw4g2gBMD6AcIDQAEwMGGgAABv8s9fL7H0AAAAAASUVORK5CYII=";

function createTrayIcon(platform: NodeJS.Platform): Electron.NativeImage {
  const image = Electron.nativeImage.createFromDataURL(TRAY_ICON_DATA_URL);
  if (platform === "darwin") {
    image.setTemplateImage(true);
  }
  return image;
}

export interface ComputerUseTrayState {
  readonly active: boolean;
  readonly targetApp: string | null;
  readonly sessions: readonly ComputerUseTraySession[];
}

export interface ComputerUseTrayController {
  readonly update: (state: ComputerUseTrayState) => void;
  readonly destroy: () => void;
}

function createComputerUseTray(options: {
  readonly platform: NodeJS.Platform;
  readonly onEmergencyStop: (agentId?: string) => void;
  readonly onOpenMain: () => void;
}): ComputerUseTrayController {
  let tray: Electron.Tray | null = null;

  function destroy(): void {
    if (!tray) return;
    tray.destroy();
    tray = null;
  }

  function update(state: ComputerUseTrayState): void {
    if (!state.active) {
      destroy();
      return;
    }
    if (!tray) {
      tray = new Electron.Tray(createTrayIcon(options.platform));
      tray.on("click", options.onOpenMain);
    }
    const statusLabel = state.targetApp
      ? m(msg`Bot controlling ${{ app: state.targetApp }}`)
      : m(msg("Computer Use active"));
    tray.setToolTip(statusLabel);

    const sessionItems = computerUseTrayItems(
      state.sessions,
      resolveComputerUseTrayLabels(),
      (agentId) => options.onEmergencyStop(agentId),
    );
    const template: Electron.MenuItemConstructorOptions[] = [
      ...(sessionItems.length > 0
        ? sessionItems.map(toElectronMenuItem)
        : [{ label: statusLabel, enabled: false }]),
      {
        label: m(msg("Emergency Stop")),
        click: () => options.onEmergencyStop(),
      },
      { type: "separator" },
      {
        label: m(msg("Open Bud Code")),
        click: options.onOpenMain,
      },
    ];
    tray.setContextMenu(Electron.Menu.buildFromTemplate(template));
  }

  return { update, destroy };
}

function toElectronMenuItem(item: ComputerUseTrayItem): Electron.MenuItemConstructorOptions {
  if (item.type === "separator") {
    return { type: "separator" };
  }
  return {
    ...(item.label !== undefined ? { label: item.label } : {}),
    ...(item.enabled !== undefined ? { enabled: item.enabled } : {}),
    ...(item.click !== undefined ? { click: item.click } : {}),
    ...(item.submenu !== undefined ? { submenu: item.submenu.map(toElectronMenuItem) } : {}),
  };
}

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

export interface ComputerUseOverlayState {
  readonly active: boolean;
  readonly targetApp: string | null;
  readonly bounds?: Electron.Rectangle | null;
  readonly sessions?: readonly ComputerUseTraySession[];
}

export function installComputerUseOverlay(main: Electron.BrowserWindow, platform: NodeJS.Platform) {
  let current: ComputerUseOverlayState = {
    active: false,
    targetApp: null,
    bounds: null,
    sessions: [],
  };

  const highlight = new ComputerUseHighlightController<Electron.BrowserWindow>({
    pollIntervalMs: TARGET_BOUNDS_POLL_INTERVAL_MS,
    createWindow: (bounds) => createComputerUseHighlightWindow(bounds, platform),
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
    readTargets: Effect.fn("ComputerUseOverlay.readTargets")(function* () {
      if (!current.active) return [];
      const label = current.targetApp?.trim() || "";
      const explicit = current.bounds ?? null;
      if (explicit && explicit.width > 0 && explicit.height > 0) {
        return [
          {
            id: "target-lock",
            target: {
              windowId: 1,
              title: label || "Desktop",
              bounds: explicit,
              covered: [],
            },
            cursor: null,
          },
        ];
      }
      if (!label || platform !== "darwin") return [];
      const resolved = yield* readMacAppWindowBounds(label);
      if (!resolved) return [];
      return [
        {
          id: `app:${label}`,
          target: {
            windowId: 1,
            title: label,
            bounds: resolved,
            covered: [],
          },
          cursor: null,
        },
      ];
    }),
  });

  let displaySleepBlockerId: number | null = null;
  const syncDisplaySleepBlocker = (active: boolean): void => {
    if (active) {
      if (
        displaySleepBlockerId === null ||
        !Electron.powerSaveBlocker.isStarted(displaySleepBlockerId)
      ) {
        displaySleepBlockerId = Electron.powerSaveBlocker.start("prevent-display-sleep");
      }
      return;
    }
    if (displaySleepBlockerId !== null) {
      if (Electron.powerSaveBlocker.isStarted(displaySleepBlockerId)) {
        Electron.powerSaveBlocker.stop(displaySleepBlockerId);
      }
      displaySleepBlockerId = null;
    }
  };

  const tray = createComputerUseTray({
    platform,
    onEmergencyStop: () => {
      current = { active: false, targetApp: null, bounds: null, sessions: [] };
      syncDisplaySleepBlocker(false);
      highlight.stop();
      tray.destroy();
      if (!main.isDestroyed()) {
        main.webContents.send(MENU_ACTION_CHANNEL, COMPUTER_USE_EMERGENCY_STOP_MENU_ACTION);
      }
    },
    onOpenMain: () => {
      if (main.isDestroyed()) return;
      if (main.isMinimized()) main.restore();
      main.show();
      main.focus();
    },
  });

  const unsubscribeLocale = onLocaleChange(() => {
    if (current.active) {
      tray.update({
        active: current.active,
        targetApp: current.targetApp,
        sessions: current.sessions ?? [],
      });
    }
  });

  function update(next: ComputerUseOverlayState): void {
    current = {
      active: next.active,
      targetApp: next.targetApp,
      bounds: next.bounds ?? null,
      sessions: next.sessions ?? [],
    };
    syncDisplaySleepBlocker(current.active);
    tray.update({
      active: current.active,
      targetApp: current.targetApp,
      sessions: current.sessions ?? [],
    });
    if (!current.active || (!current.targetApp && !current.bounds)) {
      highlight.stop();
      return;
    }
    highlight.start();
    Effect.runFork(highlight.refresh());
  }

  function destroy(): void {
    current = { active: false, targetApp: null, bounds: null, sessions: [] };
    unsubscribeLocale();
    syncDisplaySleepBlocker(false);
    highlight.destroy();
    tray.destroy();
  }

  return { update, destroy };
}
