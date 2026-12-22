import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Electron from "electron";
import { msg } from "gt-i18n";

import * as DesktopAssets from "../app/DesktopAssets.ts";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import { makeComponentLogger } from "../app/DesktopObservability.ts";
import * as DesktopState from "../app/DesktopState.ts";
import * as ElectronApp from "../electron/ElectronApp.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import { m, onLocaleChange } from "../i18n/messages.ts";
import {
  OPENBOT_BACKGROUND_TRAY_CHANGED_CHANNEL,
  OPENBOT_SCREEN_ASK_TRIGGER_CHANNEL,
  OPENBOT_SHOW_IN_DOCK_CHANGED_CHANNEL,
} from "../ipc/channels.ts";
import { sendToWindowWhenReady } from "../openbot/windowIpcReady.ts";
import { getScreenAskShortcut, openScreenAskOverlay } from "../openbot/screenAskWindow.ts";
import { MAC_PERMISSION_SETTINGS_URLS } from "../permissions/MacPermission.ts";
import * as MacPermissions from "../permissions/MacPermissions.ts";
import * as DesktopSnapShot from "../snapShot/DesktopSnapShot.ts";
import * as DesktopUpdates from "../updates/DesktopUpdates.ts";
import * as DesktopWindow from "./DesktopWindow.ts";

const BACKGROUND_TRAY_STATE_FILE = "background-tray.json";
const COMPUTER_USE_TRAY_LIMIT = 10;

const REMOTE_DESKTOP_STOP_ALL_MENU_ACTION = "openbot.remote-desktop.stop-all";

const BackgroundTrayPreferenceSchema = Schema.fromJsonString(
  Schema.Struct({
    keepRunningInBackground: Schema.Boolean,
    showInDock: Schema.optionalKey(Schema.Boolean),
  }),
);
const decodePreference = Schema.decodeEffect(BackgroundTrayPreferenceSchema);
const encodePreference = Schema.encodeEffect(BackgroundTrayPreferenceSchema);

const { logWarning: logTrayWarning } = makeComponentLogger("desktop-background-tray");

export interface BackgroundTrayPreference {
  readonly keepRunningInBackground: boolean;
  readonly showInDock?: boolean;
}

export interface ComputerUseTraySession {
  readonly agentId: string;
  readonly name: string;
}

export interface BackgroundTrayComputerUseState {
  readonly active: boolean;
  readonly targetApp: string | null;
  readonly sessions: readonly ComputerUseTraySession[];
  readonly onEmergencyStop?: (agentId?: string) => void;
}

export interface BackgroundTrayRemoteControlState {
  readonly memberNames: readonly string[];
  readonly onStopAll?: () => void;
}

export interface BackgroundTrayOptions {
  readonly platform: NodeJS.Platform;
  readonly appName: string;
  readonly appVersion?: string;
  readonly initialKeepRunningInBackground?: boolean;
  readonly initialShowInDock?: boolean;
  readonly icon?: Electron.NativeImage;
  readonly isWindowVisible: () => boolean;
  readonly isQuitting: () => boolean;
  readonly isMainWindow?: (window: Electron.BrowserWindow) => boolean;
  readonly getScreenAskAccelerator?: () => string | null;
  readonly onShowWindow: () => void;
  readonly onToggleWindow: () => void;
  readonly onAskScreen: () => void;
  readonly onQuickCapture: () => void;
  readonly onOpenSettings: () => void;
  readonly onCheckForUpdates?: () => void;
  readonly onStopAllRemoteDesktop?: () => void;
  readonly onKeepRunningInBackgroundChange?: (enabled: boolean) => void;
  readonly onShowInDockChange?: (enabled: boolean) => void;
  readonly onQuit: () => void;
}

export interface BackgroundTrayController {
  readonly getKeepRunningInBackground: () => boolean;
  readonly setKeepRunningInBackground: (enabled: boolean, options?: { persist?: boolean }) => void;
  readonly getShowInDock: () => boolean;
  readonly setShowInDock: (enabled: boolean, options?: { persist?: boolean }) => void;
  readonly setHiddenWhileWorking: (hidden: boolean) => void;
  readonly setComputerUseState: (state: BackgroundTrayComputerUseState) => void;
  readonly setRemoteControlState: (state: BackgroundTrayRemoteControlState) => void;
  readonly attachWindow: (window: Electron.BrowserWindow) => void;
  readonly refresh: () => void;
  readonly destroy: () => void;
}

let activeController: BackgroundTrayController | null = null;
let pendingHiddenWhileWorking = false;
let pendingComputerUseState: BackgroundTrayComputerUseState = {
  active: false,
  targetApp: null,
  sessions: [],
};
let pendingRemoteControlState: BackgroundTrayRemoteControlState = {
  memberNames: [],
};

export function getActiveBackgroundTray(): BackgroundTrayController | null {
  return activeController;
}

export function isBackgroundTrayWorkActive(): boolean {
  return pendingComputerUseState.active || pendingRemoteControlState.memberNames.length > 0;
}

export function updateActiveBackgroundTrayHiddenWhileWorking(hidden: boolean): void {
  pendingHiddenWhileWorking = hidden;
  activeController?.setHiddenWhileWorking(hidden);
}

export function refreshActiveBackgroundTray(): void {
  activeController?.refresh();
}

export function updateActiveBackgroundTrayComputerUse(state: BackgroundTrayComputerUseState): void {
  pendingComputerUseState = state;
  activeController?.setComputerUseState(state);
}

export function updateActiveBackgroundTrayRemoteControl(
  state: BackgroundTrayRemoteControlState,
): void {
  pendingRemoteControlState = {
    memberNames: [...state.memberNames],
    ...(state.onStopAll ? { onStopAll: state.onStopAll } : {}),
  };
  activeController?.setRemoteControlState(pendingRemoteControlState);
}

function broadcastKeepRunningInBackground(enabled: boolean): void {
  try {
    if (typeof Electron.BrowserWindow?.getAllWindows !== "function") return;
    for (const win of Electron.BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) {
        win.webContents.send(OPENBOT_BACKGROUND_TRAY_CHANGED_CHANNEL, enabled);
      }
    }
  } catch {
    // Ignore broadcast failures during shutdown or unit tests.
  }
}

function broadcastShowInDock(enabled: boolean): void {
  try {
    if (typeof Electron.BrowserWindow?.getAllWindows !== "function") return;
    for (const win of Electron.BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) {
        win.webContents.send(OPENBOT_SHOW_IN_DOCK_CHANGED_CHANNEL, enabled);
      }
    }
  } catch {
    // Ignore broadcast failures during shutdown or unit tests.
  }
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

function resizeTrayIcon(
  source: Electron.NativeImage,
  platform: NodeJS.Platform,
  options?: { readonly template?: boolean },
): Electron.NativeImage {
  const size = platform === "linux" ? 32 : platform === "darwin" ? 20 : 16;
  const icon = source.resize({ width: size, height: size, quality: "best" });
  try {
    const retina = source.resize({ width: size * 2, height: size * 2, quality: "best" });
    if (typeof icon.addRepresentation === "function") {
      icon.addRepresentation({ scaleFactor: 2, buffer: retina.toPNG() });
    }
  } catch {
    // Ignore HiDPI representation failures in mocked test environments.
  }
  if (platform === "darwin" && options?.template && typeof icon.setTemplateImage === "function") {
    icon.setTemplateImage(true);
  }
  return icon;
}

function createTemplateStatusIcon(platform: NodeJS.Platform): Electron.NativeImage {
  if (platform === "darwin" && typeof Electron.nativeImage?.createFromNamedImage === "function") {
    const symbol = Electron.nativeImage.createFromNamedImage("NSStatusAvailable");
    if (!symbol.isEmpty()) {
      return resizeTrayIcon(symbol, platform, { template: false });
    }
  }
  return Electron.nativeImage.createEmpty();
}

function loadTrayIconFromAssetPath(
  assetPath: string | null,
  platform: NodeJS.Platform,
): Electron.NativeImage {
  if (assetPath && typeof Electron.nativeImage?.createFromPath === "function") {
    try {
      const loaded = Electron.nativeImage.createFromPath(assetPath);
      if (!loaded.isEmpty()) {
        const isTemplate = /template/i.test(assetPath);
        if (platform === "darwin" && isTemplate) {
          try {
            const scales =
              typeof loaded.getScaleFactors === "function" ? loaded.getScaleFactors() : [];
            if (!scales.includes(2) && typeof loaded.addRepresentation === "function") {
              const retinaPath = assetPath.replace(/(\.[^.]+)$/, "@2x$1");
              if (retinaPath !== assetPath) {
                const retina = Electron.nativeImage.createFromPath(retinaPath);
                if (!retina.isEmpty()) {
                  loaded.addRepresentation({ scaleFactor: 2, buffer: retina.toPNG() });
                }
              }
            }
          } catch {
            // Ignore optional @2x representation loading failures.
          }
          if (typeof loaded.setTemplateImage === "function") {
            loaded.setTemplateImage(true);
          }
          return loaded;
        }
        return resizeTrayIcon(loaded, platform, { template: isTemplate });
      }
    } catch {
      // Fall through to empty icon if asset cannot be decoded.
    }
  }
  return createTemplateStatusIcon(platform);
}

export function buildRemoteControlMenuItems(
  remoteControl: BackgroundTrayRemoteControlState,
  onFallbackStopAll?: () => void,
): Electron.MenuItemConstructorOptions[] {
  if (remoteControl.memberNames.length === 0) return [];
  const stopAll = () => {
    if (remoteControl.onStopAll) {
      remoteControl.onStopAll();
    } else {
      onFallbackStopAll?.();
    }
  };
  return [
    ...remoteControl.memberNames.map((name): Electron.MenuItemConstructorOptions => ({
      label: m(msg`Remote desktop: controlled by ${{ name }}`),
      enabled: false,
    })),
    {
      id: "remote-desktop-stop-all",
      label: m(msg("Stop All Remote Desktop")),
      click: stopAll,
    },
    { type: "separator" },
  ];
}

function buildComputerUseMenuItems(
  computerUse: BackgroundTrayComputerUseState,
): Electron.MenuItemConstructorOptions[] {
  if (!computerUse.active) return [];
  const stop = (agentId?: string) => {
    computerUse.onEmergencyStop?.(agentId);
  };
  const statusLabel = computerUse.targetApp
    ? m(msg`Bot controlling ${{ app: computerUse.targetApp }}`)
    : m(msg("Computer Use active"));

  const sessions = computerUse.sessions;
  if (sessions.length === 0) {
    return [
      { label: statusLabel, enabled: false },
      {
        id: "computer-use-emergency-stop",
        label: m(msg("Emergency Stop")),
        click: () => stop(),
      },
      { type: "separator" },
    ];
  }

  const stopItem = (session: ComputerUseTraySession): Electron.MenuItemConstructorOptions => ({
    label: m(msg`Emergency Stop (${{ name: session.name }})`),
    click: () => stop(session.agentId),
  });
  const shown = sessions.slice(0, COMPUTER_USE_TRAY_LIMIT).map(stopItem);
  const more = sessions.slice(COMPUTER_USE_TRAY_LIMIT).map(stopItem);

  return [
    { label: statusLabel, enabled: false },
    ...shown,
    ...(more.length > 0 ? [{ label: m(msg("More active sessions")), submenu: more }] : []),
    ...(sessions.length > 1
      ? [
          {
            id: "computer-use-emergency-stop-all",
            label: m(msg("Emergency Stop All")),
            click: () => stop(),
          },
        ]
      : []),
    { type: "separator" },
  ];
}

function createMacMenuSymbol(
  symbolName: string,
  platform: NodeJS.Platform,
): Electron.NativeImage | undefined {
  if (platform !== "darwin") return undefined;
  try {
    const api = Electron.nativeImage as typeof Electron.nativeImage & {
      createMenuSymbol?: (name: string) => Electron.NativeImage;
    };
    if (typeof api?.createMenuSymbol === "function") {
      return api.createMenuSymbol(symbolName);
    }
  } catch {
    // Ignore SF Symbol failures on older macOS / mocked environments.
  }
  return undefined;
}

export function createBackgroundTray(options: BackgroundTrayOptions): BackgroundTrayController {
  let keepRunningInBackground = options.initialKeepRunningInBackground ?? false;
  let showInDock = options.initialShowInDock ?? true;
  let hiddenWhileWorking = false;
  let computerUse: BackgroundTrayComputerUseState = {
    active: false,
    targetApp: null,
    sessions: [],
  };
  let remoteControl: BackgroundTrayRemoteControlState = {
    memberNames: [],
  };
  let hiddenInBackground = false;
  let tray: Electron.Tray | null = null;
  let destroyed = false;
  let pendingDockShow: Promise<void> | null = null;
  let anyWindowShown = false;
  const attachedWindows = new WeakSet<Electron.BrowserWindow>();
  const detachHandlers: Array<() => void> = [];

  function shouldHideMacDock(): boolean {
    if (destroyed || options.platform !== "darwin") return false;
    return keepRunningInBackground && !showInDock && !options.isWindowVisible();
  }

  function showMacDock(): Promise<void> {
    if (options.platform !== "darwin") return Promise.resolve();
    const dock = Electron.app?.dock;
    if (!dock) return Promise.resolve();
    if (pendingDockShow) return pendingDockShow;
    try {
      if (typeof dock.isVisible === "function" && dock.isVisible()) {
        return Promise.resolve();
      }
      if (typeof Electron.app.setActivationPolicy === "function") {
        Electron.app.setActivationPolicy("regular");
      }
      const shown = Promise.resolve(dock.show())
        .catch(() => undefined)
        .finally(() => {
          pendingDockShow = null;
        });
      pendingDockShow = shown;
      return shown;
    } catch {
      return Promise.resolve();
    }
  }

  function syncMacDock(): void {
    if (options.platform !== "darwin") return;
    const dock = Electron.app?.dock;
    if (!dock) return;
    if (pendingDockShow) {
      void pendingDockShow.then(() => syncMacDock());
      return;
    }
    if (!shouldHideMacDock()) {
      void showMacDock();
      return;
    }
    if (!anyWindowShown) return;
    try {
      if (typeof Electron.app.setActivationPolicy === "function") {
        Electron.app.setActivationPolicy("accessory");
      } else if (typeof dock.hide === "function") {
        dock.hide();
      }
    } catch {
      // Ignore Dock hide failures in headless tests or restricted environments.
    }
  }

  function shouldShowTray(): boolean {
    if (destroyed || !isElectronTraySupported()) return false;
    return (
      keepRunningInBackground ||
      hiddenWhileWorking ||
      hiddenInBackground ||
      computerUse.active ||
      remoteControl.memberNames.length > 0
    );
  }

  function resolveIcon(): Electron.NativeImage {
    if (options.icon && !options.icon.isEmpty()) {
      return options.icon;
    }
    return createTemplateStatusIcon(options.platform);
  }

  function toggleWindowLabel(): string {
    return options.isWindowVisible()
      ? m(msg`Hide ${{ appName: options.appName }}`)
      : m(msg`Show ${{ appName: options.appName }}`);
  }

  function buildContextMenu(): Electron.Menu {
    const versionLabel = options.appVersion
      ? `${options.appName} ${options.appVersion}`
      : options.appName;
    const screenAskAccelerator = options.getScreenAskAccelerator?.() ?? null;
    const menuIcon = (symbol: string) => {
      const icon = createMacMenuSymbol(symbol, options.platform);
      return icon ? { icon } : {};
    };
    const template: Electron.MenuItemConstructorOptions[] = [
      ...buildRemoteControlMenuItems(remoteControl, options.onStopAllRemoteDesktop),
      ...buildComputerUseMenuItems(computerUse),
      {
        id: "toggle-window",
        label: toggleWindowLabel(),
        ...menuIcon("macwindow"),
        click: () => options.onToggleWindow(),
      },
      {
        id: "app-version",
        label: versionLabel,
        enabled: false,
      },
      { type: "separator" },
      {
        id: "ask-screen",
        label: m(msg("Ask Screen")),
        ...menuIcon("viewfinder"),
        ...(screenAskAccelerator ? { accelerator: screenAskAccelerator } : {}),
        click: () => options.onAskScreen(),
      },
      {
        id: "quick-capture",
        label: m(msg("Quick Capture")),
        click: () => options.onQuickCapture(),
      },
      {
        id: "open-settings",
        label: m(msg("Open Settings")),
        ...menuIcon("gearshape"),
        ...(options.platform === "darwin" ? { accelerator: "Command+," } : {}),
        click: () => options.onOpenSettings(),
      },
      ...(options.onCheckForUpdates
        ? [
            {
              id: "check-for-updates",
              label: m(msg("Check for Updates...")),
              ...menuIcon("arrow.triangle.2.circlepath"),
              click: () => options.onCheckForUpdates?.(),
            },
          ]
        : []),
      { type: "separator" },
      {
        id: "keep-running-in-background",
        label: m(msg("Keep Running in Background")),
        type: "checkbox",
        checked: keepRunningInBackground,
        click: (menuItem) => {
          setKeepRunningInBackground(menuItem.checked, { persist: true });
        },
      },
      ...(options.platform === "darwin"
        ? [
            {
              id: "show-in-dock",
              label: m(msg("Show in Dock")),
              type: "checkbox" as const,
              checked: showInDock,
              enabled: keepRunningInBackground,
              click: (menuItem: Electron.MenuItem) => {
                setShowInDock(menuItem.checked, { persist: true });
              },
            },
          ]
        : []),
      { type: "separator" },
      {
        id: "quit",
        label: m(msg("Quit")),
        ...menuIcon("xmark.rectangle"),
        click: () => options.onQuit(),
      },
    ];
    const menu = Electron.Menu.buildFromTemplate(template);
    menu.on("menu-will-show", () => {
      const toggleItem = menu.getMenuItemById("toggle-window");
      if (toggleItem) {
        toggleItem.label = toggleWindowLabel();
      }
      const keepItem = menu.getMenuItemById("keep-running-in-background");
      if (keepItem) {
        keepItem.checked = keepRunningInBackground;
      }
      const dockItem = menu.getMenuItemById("show-in-dock");
      if (dockItem) {
        dockItem.checked = showInDock;
        dockItem.enabled = keepRunningInBackground;
      }
    });
    return menu;
  }

  function destroyTrayOnly(): void {
    if (tray) {
      tray.destroy();
      tray = null;
    }
  }

  function syncTray(): void {
    if (!shouldShowTray()) {
      destroyTrayOnly();
      return;
    }
    if (!tray) {
      tray = new Electron.Tray(resolveIcon());
      if (options.platform !== "darwin") {
        tray.on("click", () => options.onShowWindow());
      }
      tray.on("double-click", () => options.onShowWindow());
    } else {
      tray.setImage(resolveIcon());
    }
    const tooltip =
      remoteControl.memberNames.length > 0
        ? m(msg("Remote desktop session active"))
        : computerUse.active
          ? computerUse.targetApp
            ? m(msg`Bot controlling ${{ app: computerUse.targetApp }}`)
            : m(msg("Computer Use active"))
          : options.appName;
    tray.setToolTip(tooltip);
    tray.setContextMenu(buildContextMenu());
  }

  function refresh(): void {
    syncTray();
    syncMacDock();
  }

  function setKeepRunningInBackground(enabled: boolean, opts?: { persist?: boolean }): void {
    if (keepRunningInBackground === enabled) return;
    keepRunningInBackground = enabled;
    if (opts?.persist !== false) {
      options.onKeepRunningInBackgroundChange?.(enabled);
    }
    broadcastKeepRunningInBackground(enabled);
    syncTray();
    syncMacDock();
  }

  function setShowInDock(enabled: boolean, opts?: { persist?: boolean }): void {
    if (showInDock === enabled) return;
    showInDock = enabled;
    if (opts?.persist !== false) {
      options.onShowInDockChange?.(enabled);
    }
    broadcastShowInDock(enabled);
    syncTray();
    syncMacDock();
  }

  function setHiddenWhileWorking(hidden: boolean): void {
    if (hiddenWhileWorking === hidden) return;
    hiddenWhileWorking = hidden;
    syncTray();
  }

  function setComputerUseState(next: BackgroundTrayComputerUseState): void {
    computerUse = {
      active: next.active,
      targetApp: next.targetApp,
      sessions: [...next.sessions],
      ...(next.onEmergencyStop ? { onEmergencyStop: next.onEmergencyStop } : {}),
    };
    syncTray();
  }

  function setRemoteControlState(next: BackgroundTrayRemoteControlState): void {
    remoteControl = {
      memberNames: [...next.memberNames],
      ...(next.onStopAll ? { onStopAll: next.onStopAll } : {}),
    };
    syncTray();
  }

  function attachWindow(window: Electron.BrowserWindow): void {
    if (destroyed || window.isDestroyed() || attachedWindows.has(window)) return;
    attachedWindows.add(window);

    const onClose = (event: Electron.Event) => {
      if (destroyed || !keepRunningInBackground || options.isQuitting()) return;
      if (options.isMainWindow && !options.isMainWindow(window)) return;
      event.preventDefault();
      hiddenInBackground = true;
      if (!window.isDestroyed()) {
        window.hide();
      }
      syncTray();
      syncMacDock();
    };
    const onShow = () => {
      anyWindowShown = true;
      hiddenInBackground = false;
      syncTray();
      void showMacDock();
    };
    const onHide = () => {
      if (keepRunningInBackground) {
        hiddenInBackground = true;
      }
      syncTray();
      syncMacDock();
    };
    const onClosed = () => {
      syncMacDock();
    };

    if (window.isVisible()) {
      anyWindowShown = true;
    }

    window.on("close", onClose);
    window.on("show", onShow);
    window.on("hide", onHide);
    window.on("closed", onClosed);
    detachHandlers.push(() => {
      if (window.isDestroyed()) return;
      window.removeListener("close", onClose);
      window.removeListener("show", onShow);
      window.removeListener("hide", onHide);
      window.removeListener("closed", onClosed);
    });
  }

  function destroy(): void {
    if (destroyed) return;
    destroyed = true;
    for (const detach of detachHandlers.splice(0)) {
      detach();
    }
    destroyTrayOnly();
  }

  syncTray();

  return {
    getKeepRunningInBackground: () => keepRunningInBackground,
    setKeepRunningInBackground,
    getShowInDock: () => showInDock,
    setShowInDock,
    setHiddenWhileWorking,
    setComputerUseState,
    setRemoteControlState,
    attachWindow,
    refresh,
    destroy,
  };
}

export const readBackgroundTrayPreference = Effect.fn("desktop.backgroundTray.readPreference")(
  function* (
    stateDir: string,
  ): Effect.fn.Return<BackgroundTrayPreference, never, FileSystem.FileSystem | Path.Path> {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const preferencePath = path.join(stateDir, BACKGROUND_TRAY_STATE_FILE);
    return yield* fileSystem.readFileString(preferencePath).pipe(
      Effect.flatMap((raw) => decodePreference(raw)),
      Effect.orElseSucceed(() => ({ keepRunningInBackground: false, showInDock: true })),
    );
  },
);

export const writeBackgroundTrayPreference = Effect.fn("desktop.backgroundTray.writePreference")(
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
  const preference = yield* readBackgroundTrayPreference(environment.stateDir);
  if (!isElectronTraySupported()) {
    const fallback = createBackgroundTray({
      platform: environment.platform,
      appName: environment.displayName,
      initialKeepRunningInBackground: preference.keepRunningInBackground,
      initialShowInDock: preference.showInDock !== false,
      isWindowVisible: () => false,
      isQuitting: () => false,
      onShowWindow: () => {},
      onToggleWindow: () => {},
      onAskScreen: () => {},
      onQuickCapture: () => {},
      onOpenSettings: () => {},
      onQuit: () => {},
    });
    activeController = fallback;
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        if (activeController === fallback) activeController = null;
        fallback.destroy();
      }),
    );
    return fallback;
  }

  const state = yield* DesktopState.DesktopState;
  const desktopWindow = yield* DesktopWindow.DesktopWindow;
  const snapShot = yield* DesktopSnapShot.DesktopSnapShot;
  const electronApp = yield* ElectronApp.ElectronApp;
  const electronWindow = yield* ElectronWindow.ElectronWindow;
  const assets = yield* Effect.serviceOption(DesktopAssets.DesktopAssets);
  const updates = yield* Effect.serviceOption(DesktopUpdates.DesktopUpdates);
  const macPermissions = yield* Effect.serviceOption(MacPermissions.MacPermissions);
  const context = yield* Effect.context<BackgroundTrayRuntimeServices>();
  const runFork = Effect.runForkWith(context);
  const runSync = Effect.runSyncWith(context);

  const trayIconAssetPath = Option.isSome(assets)
    ? environment.platform === "darwin"
      ? yield* assets.value.resolveResourcePath("trayTemplate.png").pipe(
          Effect.filterOrElse(Option.isSome, () =>
            assets.value.iconPaths.pipe(Effect.map((paths) => paths.png)),
          ),
          Effect.orElseSucceed(() => Option.none<string>()),
        )
      : yield* assets.value.iconPaths.pipe(
          Effect.map((paths) => paths.png),
          Effect.orElseSucceed(() => Option.none<string>()),
        )
    : Option.none<string>();
  const resolvedTrayIcon = loadTrayIconFromAssetPath(
    Option.getOrNull(trayIconAssetPath),
    environment.platform,
  );
  const screenAskPreloadPath = environment.path.join(environment.dirname, "screen-ask-preload.cjs");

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

  const handleScreenAskPermissionMissing = () => {
    runFork(
      Effect.gen(function* () {
        yield* Effect.promise(() =>
          Electron.shell
            .openExternal(MAC_PERMISSION_SETTINGS_URLS["screen-recording"])
            .catch(() => undefined),
        );
        if (Option.isSome(macPermissions)) {
          yield* macPermissions.value.showHelper("screen-recording", currentMain());
        }
      }).pipe(Effect.ignoreCause),
    );
  };

  const controller = createBackgroundTray({
    platform: environment.platform,
    appName: environment.displayName,
    appVersion: environment.appVersion,
    icon: resolvedTrayIcon,
    initialKeepRunningInBackground: preference.keepRunningInBackground,
    initialShowInDock: preference.showInDock !== false,
    isWindowVisible,
    isQuitting,
    isMainWindow: (window) => currentMain() === window,
    getScreenAskAccelerator: () => getScreenAskShortcut(),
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
    onAskScreen: () => {
      const targetWindow = currentMain();
      void openScreenAskOverlay(
        (payload) => {
          const win = targetWindow && !targetWindow.isDestroyed() ? targetWindow : currentMain();
          if (win) {
            if (win.isMinimized()) win.restore();
            win.show();
            win.focus();
            sendToWindowWhenReady(win, OPENBOT_SCREEN_ASK_TRIGGER_CHANNEL, payload);
            return;
          }
          runFork(
            desktopWindow.revealOrCreateMain.pipe(
              Effect.tap((recreated) =>
                Effect.sync(() => {
                  sendToWindowWhenReady(
                    recreated ?? currentMain(),
                    OPENBOT_SCREEN_ASK_TRIGGER_CHANNEL,
                    payload,
                  );
                }),
              ),
              Effect.ignoreCause,
            ),
          );
        },
        {
          preloadPath: screenAskPreloadPath,
          platform: environment.platform,
          appId: environment.appUserModelId,
          onPermissionMissing: handleScreenAskPermissionMissing,
        },
      ).catch((error) => {
        runFork(
          logTrayWarning("tray ask screen failed", {
            message: error instanceof Error ? error.message : String(error),
          }),
        );
      });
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
    onCheckForUpdates: () => {
      if (Option.isSome(updates)) {
        runFork(updates.value.check("menu").pipe(Effect.ignoreCause));
      }
      runFork(
        desktopWindow
          .dispatchMenuAction("open-settings", { reveal: true })
          .pipe(Effect.ignoreCause),
      );
    },
    onStopAllRemoteDesktop: () => {
      runFork(
        desktopWindow
          .dispatchMenuAction(REMOTE_DESKTOP_STOP_ALL_MENU_ACTION, { reveal: false })
          .pipe(Effect.ignoreCause),
      );
    },
    onKeepRunningInBackgroundChange: (enabled) => {
      runFork(
        writeBackgroundTrayPreference(environment.stateDir, {
          keepRunningInBackground: enabled,
          showInDock: controller.getShowInDock(),
        }),
      );
    },
    onShowInDockChange: (enabled) => {
      runFork(
        writeBackgroundTrayPreference(environment.stateDir, {
          keepRunningInBackground: controller.getKeepRunningInBackground(),
          showInDock: enabled,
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

  activeController = controller;
  if (pendingHiddenWhileWorking) {
    controller.setHiddenWhileWorking(true);
  }
  if (pendingComputerUseState.active) {
    controller.setComputerUseState(pendingComputerUseState);
  }
  if (pendingRemoteControlState.memberNames.length > 0) {
    controller.setRemoteControlState(pendingRemoteControlState);
  }

  const unsubscribeLocale = onLocaleChange(() => {
    controller.refresh();
  });

  const existingMain = currentMain();
  if (existingMain) {
    controller.attachWindow(existingMain);
  }

  const onWindowCreated = (_event: Electron.Event, window: Electron.BrowserWindow) => {
    controller.attachWindow(window);
  };
  const onWillQuit = () => {
    controller.destroy();
  };

  if (typeof Electron.app?.on === "function") {
    yield* Effect.acquireRelease(
      Effect.sync(() => {
        Electron.app.on("browser-window-created", onWindowCreated);
        Electron.app.on("will-quit", onWillQuit);
      }),
      () =>
        Effect.sync(() => {
          Electron.app.removeListener("browser-window-created", onWindowCreated);
          Electron.app.removeListener("will-quit", onWillQuit);
        }),
    );
  }

  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      unsubscribeLocale();
      if (activeController === controller) activeController = null;
      controller.destroy();
    }),
  );

  return controller;
}).pipe(Effect.withSpan("desktop.backgroundTray.install"));
