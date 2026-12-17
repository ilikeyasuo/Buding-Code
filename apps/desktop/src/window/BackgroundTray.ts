import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Electron from "electron";
import { msg } from "gt-i18n";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import { makeComponentLogger } from "../app/DesktopObservability.ts";
import * as DesktopState from "../app/DesktopState.ts";
import * as ElectronApp from "../electron/ElectronApp.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import { m } from "../i18n/messages.ts";
import * as DesktopSnapShot from "../snapShot/DesktopSnapShot.ts";
import * as DesktopWindow from "./DesktopWindow.ts";

const BACKGROUND_TRAY_STATE_FILE = "background-tray.json";

// 16x16 monochrome glyph PNG (template image on macOS) so the persistent tray requires no disk asset.
const BACKGROUND_TRAY_ICON_DATA_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAVElEQVR42mNgGAUw8B8f/v//Pz51////x6v5////+NRjM+D/f1wa/uNRjy4PN51Y8xH6iTWArAGETiAWwGgAwQMQGwBjAOoBgw4g2gBMD6AcIDQAAwMAV+I9B0m8lZAAAAAASUVORK5CYII=";

const BackgroundTrayPreferenceSchema = Schema.fromJsonString(
  Schema.Struct({
    keepRunningInBackground: Schema.Boolean,
  }),
);
const decodePreference = Schema.decodeEffect(BackgroundTrayPreferenceSchema);
const encodePreference = Schema.encodeEffect(BackgroundTrayPreferenceSchema);

const { logWarning: logTrayWarning } = makeComponentLogger("desktop-background-tray");

export interface BackgroundTrayPreference {
  readonly keepRunningInBackground: boolean;
}

export interface BackgroundTrayOptions {
  readonly platform: NodeJS.Platform;
  readonly appName: string;
  readonly initialKeepRunningInBackground?: boolean;
  readonly icon?: Electron.NativeImage;
  readonly isWindowVisible: () => boolean;
  readonly isQuitting: () => boolean;
  readonly isMainWindow?: (window: Electron.BrowserWindow) => boolean;
  readonly onShowWindow: () => void;
  readonly onToggleWindow: () => void;
  readonly onQuickCapture: () => void;
  readonly onOpenSettings: () => void;
  readonly onKeepRunningInBackgroundChange?: (enabled: boolean) => void;
  readonly onQuit: () => void;
}

export interface BackgroundTrayController {
  readonly getKeepRunningInBackground: () => boolean;
  readonly setKeepRunningInBackground: (enabled: boolean) => void;
  readonly attachWindow: (window: Electron.BrowserWindow) => void;
  readonly refresh: () => void;
  readonly destroy: () => void;
}

function isElectronTraySupported(): boolean {
  try {
    return (
      typeof Electron.Tray === "function" &&
      typeof Electron.Menu?.buildFromTemplate === "function" &&
      typeof Electron.nativeImage?.createFromDataURL === "function"
    );
  } catch {
    return false;
  }
}

function createBackgroundTrayIcon(platform: NodeJS.Platform): Electron.NativeImage {
  const image = Electron.nativeImage.createFromDataURL(BACKGROUND_TRAY_ICON_DATA_URL);
  if (platform === "darwin") {
    image.setTemplateImage(true);
  }
  return image;
}

function createBackgroundTray(options: BackgroundTrayOptions): BackgroundTrayController {
  let keepRunningInBackground = options.initialKeepRunningInBackground ?? false;
  let tray: Electron.Tray | null = null;
  let destroyed = false;
  const attachedWindows = new WeakSet<Electron.BrowserWindow>();
  const detachHandlers: Array<() => void> = [];

  function buildContextMenu(): Electron.Menu {
    const toggleLabel = options.isWindowVisible()
      ? m(msg("Hide Bud Code"))
      : m(msg("Show Bud Code"));
    const template: Electron.MenuItemConstructorOptions[] = [
      {
        id: "toggle-window",
        label: toggleLabel,
        click: () => options.onToggleWindow(),
      },
      {
        id: "quick-capture",
        label: m(msg("Ask Screen / Quick Capture")),
        click: () => options.onQuickCapture(),
      },
      {
        id: "open-settings",
        label: m(msg("Open Settings")),
        click: () => options.onOpenSettings(),
      },
      { type: "separator" },
      {
        id: "keep-running-in-background",
        label: m(msg("Keep Running in Background")),
        type: "checkbox",
        checked: keepRunningInBackground,
        click: (menuItem) => {
          setKeepRunningInBackground(menuItem.checked);
          options.onKeepRunningInBackgroundChange?.(menuItem.checked);
        },
      },
      { type: "separator" },
      {
        id: "quit",
        label: m(msg("Quit")),
        click: () => options.onQuit(),
      },
    ];
    const menu = Electron.Menu.buildFromTemplate(template);
    menu.on("menu-will-show", () => {
      const toggleItem = menu.getMenuItemById("toggle-window");
      if (toggleItem) {
        toggleItem.label = options.isWindowVisible()
          ? m(msg("Hide Bud Code"))
          : m(msg("Show Bud Code"));
      }
      const keepItem = menu.getMenuItemById("keep-running-in-background");
      if (keepItem) {
        keepItem.checked = keepRunningInBackground;
      }
    });
    return menu;
  }

  function refresh(): void {
    if (destroyed || !tray) return;
    tray.setToolTip(options.appName);
    tray.setContextMenu(buildContextMenu());
  }

  function setKeepRunningInBackground(enabled: boolean): void {
    if (keepRunningInBackground === enabled) return;
    keepRunningInBackground = enabled;
    refresh();
  }

  function attachWindow(window: Electron.BrowserWindow): void {
    if (destroyed || window.isDestroyed() || attachedWindows.has(window)) return;
    attachedWindows.add(window);

    const onClose = (event: Electron.Event) => {
      if (destroyed || !keepRunningInBackground || options.isQuitting()) return;
      if (options.isMainWindow && !options.isMainWindow(window)) return;
      event.preventDefault();
      if (!window.isDestroyed()) {
        window.hide();
      }
      refresh();
    };
    const onVisibilityChange = () => {
      refresh();
    };

    window.on("close", onClose);
    window.on("show", onVisibilityChange);
    window.on("hide", onVisibilityChange);
    detachHandlers.push(() => {
      if (window.isDestroyed()) return;
      window.removeListener("close", onClose);
      window.removeListener("show", onVisibilityChange);
      window.removeListener("hide", onVisibilityChange);
    });
  }

  function destroy(): void {
    if (destroyed) return;
    destroyed = true;
    for (const detach of detachHandlers.splice(0)) {
      detach();
    }
    if (tray) {
      tray.destroy();
      tray = null;
    }
  }

  if (isElectronTraySupported()) {
    const icon = options.icon ?? createBackgroundTrayIcon(options.platform);
    tray = new Electron.Tray(icon);
    tray.setToolTip(options.appName);
    if (options.platform !== "darwin") {
      tray.on("click", () => options.onShowWindow());
    }
    tray.on("double-click", () => options.onShowWindow());
    refresh();
  }

  return {
    getKeepRunningInBackground: () => keepRunningInBackground,
    setKeepRunningInBackground,
    attachWindow,
    refresh,
    destroy,
  };
}

const readBackgroundTrayPreference = Effect.fn("desktop.backgroundTray.readPreference")(function* (
  stateDir: string,
): Effect.fn.Return<BackgroundTrayPreference, never, FileSystem.FileSystem | Path.Path> {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const preferencePath = path.join(stateDir, BACKGROUND_TRAY_STATE_FILE);
  return yield* fileSystem.readFileString(preferencePath).pipe(
    Effect.flatMap((raw) => decodePreference(raw)),
    Effect.orElseSucceed(() => ({ keepRunningInBackground: false })),
  );
});

const writeBackgroundTrayPreference = Effect.fn("desktop.backgroundTray.writePreference")(
  function* (
    stateDir: string,
    preference: BackgroundTrayPreference,
  ): Effect.fn.Return<void, never, FileSystem.FileSystem | Path.Path> {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const preferencePath = path.join(stateDir, BACKGROUND_TRAY_STATE_FILE);
    yield* Effect.gen(function* () {
      const encoded = yield* encodePreference(preference);
      yield* fileSystem.makeDirectory(stateDir, { recursive: true });
      yield* fileSystem.writeFileString(preferencePath, `${encoded}\n`);
    }).pipe(
      Effect.catch((error) =>
        logTrayWarning("failed to persist background tray preference", {
          preferencePath,
          error: String(error),
        }),
      ),
    );
  },
);

type BackgroundTrayRuntimeServices =
  | DesktopEnvironment.DesktopEnvironment
  | DesktopState.DesktopState
  | DesktopWindow.DesktopWindow
  | DesktopSnapShot.DesktopSnapShot
  | ElectronApp.ElectronApp
  | ElectronWindow.ElectronWindow
  | FileSystem.FileSystem
  | Path.Path;

export const installBackgroundTray: Effect.Effect<
  BackgroundTrayController,
  never,
  Scope.Scope | BackgroundTrayRuntimeServices
> = Effect.gen(function* () {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  if (!isElectronTraySupported()) {
    return createBackgroundTray({
      platform: environment.platform,
      appName: environment.displayName,
      isWindowVisible: () => false,
      isQuitting: () => false,
      onShowWindow: () => {},
      onToggleWindow: () => {},
      onQuickCapture: () => {},
      onOpenSettings: () => {},
      onQuit: () => {},
    });
  }

  const state = yield* DesktopState.DesktopState;
  const desktopWindow = yield* DesktopWindow.DesktopWindow;
  const snapShot = yield* DesktopSnapShot.DesktopSnapShot;
  const electronApp = yield* ElectronApp.ElectronApp;
  const electronWindow = yield* ElectronWindow.ElectronWindow;
  const context = yield* Effect.context<BackgroundTrayRuntimeServices>();
  const runFork = Effect.runForkWith(context);
  const runSync = Effect.runSyncWith(context);

  const preference = yield* readBackgroundTrayPreference(environment.stateDir);

  const currentMain = (): Electron.BrowserWindow | null => {
    const main = runSync(electronWindow.main);
    if (Option.isNone(main) || main.value.isDestroyed()) return null;
    return main.value;
  };

  const isWindowVisible = (): boolean => {
    const main = currentMain();
    return main !== null && main.isVisible() && !main.isMinimized();
  };

  const isQuitting = (): boolean => runSync(Ref.get(state.quitting));

  const controller = createBackgroundTray({
    platform: environment.platform,
    appName: environment.displayName,
    initialKeepRunningInBackground: preference.keepRunningInBackground,
    isWindowVisible,
    isQuitting,
    isMainWindow: (window) => currentMain() === window,
    onShowWindow: () => {
      runFork(desktopWindow.revealOrCreateMain.pipe(Effect.ignoreCause));
    },
    onToggleWindow: () => {
      const main = currentMain();
      if (main !== null && main.isVisible() && !main.isMinimized()) {
        main.hide();
        controller.refresh();
        return;
      }
      runFork(desktopWindow.revealOrCreateMain.pipe(Effect.ignoreCause));
    },
    onQuickCapture: () => {
      runFork(
        snapShot.capture.pipe(
          Effect.catch((error) =>
            logTrayWarning("tray quick capture failed", { message: error.message }),
          ),
        ),
      );
    },
    onOpenSettings: () => {
      runFork(
        desktopWindow
          .dispatchMenuAction("open-settings", { reveal: true })
          .pipe(Effect.ignoreCause),
      );
    },
    onKeepRunningInBackgroundChange: (enabled) => {
      runFork(
        writeBackgroundTrayPreference(environment.stateDir, {
          keepRunningInBackground: enabled,
        }),
      );
    },
    onQuit: () => {
      runFork(
        Ref.set(state.quitting, true).pipe(
          Effect.andThen(Effect.sync(() => controller.destroy())),
          Effect.andThen(electronApp.quit),
        ),
      );
    },
  });

  const existingMain = currentMain();
  if (existingMain) {
    controller.attachWindow(existingMain);
  }

  const onWindowCreated = (_event: Electron.Event, window: Electron.BrowserWindow) => {
    controller.attachWindow(window);
  };
  const onBeforeQuit = () => {
    controller.destroy();
  };

  if (typeof Electron.app?.on === "function") {
    yield* Effect.acquireRelease(
      Effect.sync(() => {
        Electron.app.on("browser-window-created", onWindowCreated);
        Electron.app.on("before-quit", onBeforeQuit);
      }),
      () =>
        Effect.sync(() => {
          Electron.app.removeListener("browser-window-created", onWindowCreated);
          Electron.app.removeListener("before-quit", onBeforeQuit);
        }),
    );
  }

  yield* Effect.addFinalizer(() => Effect.sync(() => controller.destroy()));

  return controller;
}).pipe(Effect.withSpan("desktop.backgroundTray.install"));
