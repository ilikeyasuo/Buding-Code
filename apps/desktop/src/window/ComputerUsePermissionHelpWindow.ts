// oxlint-disable effecttsgo/node-builtin-import -- Basename parsing of macOS .app bundle paths.
import * as NodePath from "node:path";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { BrowserWindow, NativeImage, Rectangle } from "electron";

import { makeComponentLogger } from "../app/DesktopObservability.ts";

const { logWarning } = makeComponentLogger("computer-use-permission-help-window");

export type MacComputerUsePermissionId = "screen-recording" | "accessibility";

export interface ComputerUsePermissionApp {
  readonly name: string;
  readonly iconDataUrl: string | null;
}

export interface PermissionHelpWindow {
  showInactive(): void;
  hide(): void;
  close(): void;
  isDestroyed(): boolean;
  on(event: "closed", listener: () => void): unknown;
  readonly webContents: { readonly id: number };
}

export interface PermissionAppDragSender {
  readonly id: number;
  startDrag(item: { readonly file: string; readonly icon: NativeImage | string }): void;
}

export interface PermissionGuide {
  close(): void;
}

export interface ComputerUsePermissionHelpWindowOptions<
  W extends PermissionHelpWindow = BrowserWindow,
> {
  readonly createWindow: () => W;
  readonly startGuide: (window: W, permission: MacComputerUsePermissionId) => PermissionGuide;
  readonly loadWindow: (
    window: W,
    permission: MacComputerUsePermissionId,
    application?: "sunshine" | "screen-ask",
  ) => Promise<void>;
  readonly bundlePath: () => string | null;
  readonly bundleIcon: (path: string) => Promise<NativeImage | string>;
  readonly revealPath: (path: string) => void;
}

export class PermissionHelpFailed extends Schema.TaggedError<PermissionHelpFailed>()(
  "PermissionHelpFailed",
  { cause: Schema.Defect() },
) {}

const helpCall = <A>(tryFn: () => Promise<A>) =>
  Effect.tryPromise({
    try: tryFn,
    catch: (cause) => new PermissionHelpFailed({ cause }),
  });

export function applicationBundleName(bundlePath: string): string {
  return NodePath.basename(bundlePath).replace(/\.app$/iu, "") || "T3 Code";
}

export class ComputerUsePermissionHelpWindowController<
  W extends PermissionHelpWindow = BrowserWindow,
> {
  readonly #options: ComputerUsePermissionHelpWindowOptions<W>;
  #window: W | null = null;
  #guide: PermissionGuide | null = null;
  #permission: MacComputerUsePermissionId | null = null;
  #generation = 0;
  #sunshineAppPath: string | null = null;

  constructor(options: ComputerUsePermissionHelpWindowOptions<W>) {
    this.#options = options;
  }

  get open(): boolean {
    return this.#window !== null && !this.#window.isDestroyed();
  }

  readonly show = Effect.fn("PermissionHelpWindow.show")(function* (
    this: ComputerUsePermissionHelpWindowController<W>,
    permission: MacComputerUsePermissionId,
    source?: "screen-ask" | { readonly sunshineAppPath: string },
  ): Effect.fn.Return<void, PermissionHelpFailed> {
    const generation = ++this.#generation;
    this.setGuideVisible(false);
    const window = this.#ensureWindow();
    this.#permission = permission;
    this.#sunshineAppPath = typeof source === "object" ? source.sunshineAppPath : null;
    const application = typeof source === "object" ? "sunshine" : source;
    yield* helpCall(() => this.#options.loadWindow(window, permission, application));
    if (generation !== this.#generation || window.isDestroyed()) return;
    window.showInactive();
  }).bind(this);

  readonly permissionApp = Effect.fn("PermissionHelpWindow.permissionApp")(function* (
    this: ComputerUsePermissionHelpWindowController<W>,
    senderId?: number,
  ): Effect.fn.Return<ComputerUsePermissionApp | null> {
    const path = this.#bundlePath(senderId);
    if (!path) return null;
    const icon = yield* helpCall(() => this.#options.bundleIcon(path)).pipe(
      Effect.orElseSucceed(() => null),
    );
    return {
      name: applicationBundleName(path),
      iconDataUrl: typeof icon === "string" ? icon : (icon?.toDataURL() ?? null),
    };
  }).bind(this);

  readonly startDrag = Effect.fn("PermissionHelpWindow.startDrag")(function* (
    this: ComputerUsePermissionHelpWindowController<W>,
    sender: PermissionAppDragSender,
  ): Effect.fn.Return<void, PermissionHelpFailed> {
    if (sender.id !== this.rendererId) {
      return yield* new PermissionHelpFailed({
        cause: new Error("The Computer Use drag must start in the help window."),
      });
    }
    const generation = this.#generation;
    this.setGuideVisible(false);
    const path = this.#bundlePath(sender.id);
    if (!path) {
      return yield* new PermissionHelpFailed({
        cause: new Error("No application bundle found to drag."),
      });
    }
    const icon = yield* helpCall(() => this.#options.bundleIcon(path));
    if (generation !== this.#generation || sender.id !== this.rendererId) {
      return yield* new PermissionHelpFailed({
        cause: new Error("The permission help window changed before dragging started."),
      });
    }
    sender.startDrag({
      file: path,
      icon: typeof icon === "string" ? icon : icon.resize({ width: 48, height: 48 }),
    });
  }).bind(this);

  reveal(senderId?: number): void {
    const path = this.#bundlePath(senderId);
    if (!path) throw new Error("No application bundle found to reveal.");
    this.#options.revealPath(path);
  }

  #bundlePath(senderId?: number): string | null {
    return this.#sunshineAppPath && senderId === this.rendererId
      ? this.#sunshineAppPath
      : this.#options.bundlePath();
  }

  setGuideVisible(visible: boolean): void {
    this.#guide?.close();
    this.#guide =
      visible &&
      !this.#sunshineAppPath &&
      this.#window &&
      !this.#window.isDestroyed() &&
      this.#permission
        ? this.#options.startGuide(this.#window, this.#permission)
        : null;
  }

  get rendererId(): number | null {
    return this.#window && !this.#window.isDestroyed() ? this.#window.webContents.id : null;
  }

  closeScreenRecordingHelp(): void {
    if (this.#permission !== "screen-recording" || this.#sunshineAppPath || !this.open) return;
    this.#window?.hide();
    this.close();
  }

  close(): void {
    this.setGuideVisible(false);
    this.#generation += 1;
    const window = this.#window;
    this.#window = null;
    this.#sunshineAppPath = null;
    if (window && !window.isDestroyed()) window.close();
  }

  #ensureWindow(): W {
    if (this.#window && !this.#window.isDestroyed()) return this.#window;
    const window = this.#options.createWindow();
    this.#window = window;
    window.on("closed", () => {
      if (this.#window === window) {
        this.setGuideVisible(false);
        this.#window = null;
      }
    });
    return window;
  }
}

export interface SystemSettingsWindowGeometry {
  readonly windowId: number;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly titleHash?: number | null;
}

const HELP_WIDTH = 360;
const HELP_HEIGHT = 180;
const SETTINGS_LIST_LEFT = 228;
const SETTINGS_LIST_RIGHT = 24;
const SETTINGS_LIST_TOP: Record<MacComputerUsePermissionId, number> = {
  "screen-recording": 146,
  accessibility: 120,
};

export function permissionPanelBounds(settings: SystemSettingsWindowGeometry): Rectangle {
  const listWidth = Math.max(0, settings.width - SETTINGS_LIST_LEFT - SETTINGS_LIST_RIGHT);
  const listCenter = settings.x + SETTINGS_LIST_LEFT + listWidth / 2;
  return {
    x: Math.round(listCenter - HELP_WIDTH / 2),
    y: Math.round(settings.y + settings.height + 12),
    width: HELP_WIDTH,
    height: HELP_HEIGHT,
  };
}

export function permissionGuideBounds(
  settings: SystemSettingsWindowGeometry,
  permission: MacComputerUsePermissionId,
): { readonly panelBounds: Rectangle; readonly guideBounds: Rectangle } | null {
  const panelBounds = permissionPanelBounds(settings);
  const top = Math.round(settings.y + SETTINGS_LIST_TOP[permission]);
  const guideBounds: Rectangle = {
    x: Math.round(settings.x + SETTINGS_LIST_LEFT),
    y: top,
    width: Math.round(settings.width - SETTINGS_LIST_LEFT - SETTINGS_LIST_RIGHT),
    height: panelBounds.y - top + 32,
  };
  const listCenter = guideBounds.x + guideBounds.width / 2;
  const panelCenter = panelBounds.x + HELP_WIDTH / 2;
  if (guideBounds.height < 210 || Math.abs(listCenter - panelCenter) > 1) return null;
  return { panelBounds, guideBounds };
}

export interface PermissionGuideOverlayWindow {
  setBounds(bounds: Rectangle, animate?: boolean): void;
  showInactive(): void;
  hide(): void;
  destroy(): void;
  isDestroyed(): boolean;
  isVisible(): boolean;
}

export function startPermissionGuide(options: {
  readonly panel: Pick<BrowserWindow, "isDestroyed" | "setBounds">;
  readonly permission: MacComputerUsePermissionId;
  readonly frontSystemSettingsWindow: () => SystemSettingsWindowGeometry | null;
  readonly createGuideWindow: (bounds: Rectangle) => PermissionGuideOverlayWindow;
  readonly loadGuideWindow: (window: PermissionGuideOverlayWindow) => Promise<void>;
  readonly startupTimeoutMs?: number;
}): PermissionGuide {
  let overlay: PermissionGuideOverlayWindow | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const startupDeadline = performance.now() + (options.startupTimeoutMs ?? 2_500);
  let loaded = false;
  let pane: SystemSettingsWindowGeometry | undefined;
  let last: Rectangle | undefined;

  function close(): void {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
    if (overlay && !overlay.isDestroyed()) overlay.destroy();
    overlay = undefined;
  }

  function update(settings: SystemSettingsWindowGeometry): boolean {
    const placed = permissionGuideBounds(settings, options.permission);
    if (!placed) {
      last = undefined;
      return false;
    }
    const { panelBounds, guideBounds } = placed;
    if (
      last &&
      last.x === guideBounds.x &&
      last.y === guideBounds.y &&
      last.width === guideBounds.width &&
      last.height === guideBounds.height
    ) {
      return true;
    }
    options.panel.setBounds(panelBounds, false);
    last = guideBounds;
    if (overlay) {
      overlay.setBounds(guideBounds, false);
      return true;
    }
    const guide = options.createGuideWindow(guideBounds);
    overlay = guide;
    void options
      .loadGuideWindow(guide)
      .then(() => {
        if (guide.isDestroyed()) return;
        loaded = true;
      })
      .catch(close);
    return true;
  }

  function refresh(): void {
    try {
      if (options.panel.isDestroyed()) {
        close();
        return;
      }
      const settings = options.frontSystemSettingsWindow();
      if (!settings && !overlay && performance.now() > startupDeadline) {
        close();
        return;
      }
      // oxlint-disable-next-line effecttsgo/global-timers -- Tracks System Settings bounds while permission guide is active.
      timer = setTimeout(refresh, loaded && !settings ? 750 : 180);
      timer.unref?.();
      if (settings && pane && settings.windowId !== pane.windowId) {
        close();
        return;
      }
      if (settings && loaded) pane ??= settings;
      if (
        !settings ||
        (pane?.titleHash != null && settings.titleHash !== pane.titleHash) ||
        !update(settings)
      ) {
        if (overlay?.isVisible()) overlay.hide();
        return;
      }
      if (loaded && overlay && !overlay.isVisible()) overlay.showInactive();
    } catch (error) {
      close();
      Effect.runFork(
        logWarning("Could not place permission guide", {
          message: error instanceof Error ? error.message : String(error),
        }),
      );
    }
  }

  refresh();
  return { close };
}
