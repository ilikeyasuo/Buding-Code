import type { DesktopWindowAppearanceState } from "@t3tools/contracts/ipc";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Electron from "electron";

import { makeComponentLogger } from "../app/DesktopObservability.ts";
import { isBotPanel } from "../window/BotPanels.ts";

const WINDOW_APPEARANCE_STATE_FILE = "openbot-window-appearance.json";
const GLASS_VIBRANCY = "under-window" as const;
const LIGHT_WINDOW_BACKGROUND = "#f5f5f6";
const DARK_WINDOW_BACKGROUND = "#111415";

export type WindowAppearanceTheme = "system" | "light" | "dark";

const { logWarning } = makeComponentLogger("desktop-window-appearance");

const WindowAppearancePreferenceSchema = Schema.fromJsonString(
  Schema.Struct({
    transparentWindow: Schema.Boolean,
  }),
);
const decodePreference = Schema.decodeEffect(WindowAppearancePreferenceSchema);
const encodePreference = Schema.encodeEffect(WindowAppearancePreferenceSchema);

let transparentWindowEnabled = false;
let currentTheme: WindowAppearanceTheme = "system";
const trackedWindows = new Set<Electron.BrowserWindow>();
const nonGlassWindows = new WeakSet<Electron.BrowserWindow>();
let creatingNonGlassWindowDepth = 0;
let themeListenerInstalled = false;
let windowCreatedListenerInstalled = false;
const appearanceListeners = new Set<() => void>();

export function setInitialNativeFrameTheme(
  theme: WindowAppearanceTheme,
  platform: NodeJS.Platform,
): void {
  currentTheme = theme;
  if (platform === "win32") {
    const nativeTheme = readNativeTheme();
    if (nativeTheme) {
      nativeTheme.themeSource = theme;
    }
  }
}

export function setWindowAppearanceTheme(
  theme: WindowAppearanceTheme,
  platform: NodeJS.Platform,
): void {
  currentTheme = theme;
  const nativeTheme = readNativeTheme();
  if (nativeTheme && (transparentWindowEnabled || platform === "win32")) {
    nativeTheme.themeSource = theme;
  }
  for (const listener of appearanceListeners) {
    listener();
  }
}

export function windowBackgroundColor(darkColor = DARK_WINDOW_BACKGROUND): string {
  const nativeTheme = readNativeTheme();
  const dark =
    currentTheme === "system"
      ? typeof nativeTheme?.shouldUseDarkColors === "boolean"
        ? nativeTheme.shouldUseDarkColors
        : true
      : currentTheme === "dark";
  return dark ? darkColor : LIGHT_WINDOW_BACKGROUND;
}

export function followAppearance(
  window: Electron.BrowserWindow,
  darkColor = DARK_WINDOW_BACKGROUND,
): void {
  const update = () => {
    if (!window.isDestroyed() && typeof window.setBackgroundColor === "function") {
      window.setBackgroundColor(windowBackgroundColor(darkColor));
    }
  };
  const nativeTheme = readNativeTheme();
  nativeTheme?.on?.("updated", update);
  appearanceListeners.add(update);
  window.once("closed", () => {
    nativeTheme?.off?.("updated", update);
    appearanceListeners.delete(update);
  });
}

export function createNonGlassWindow<T extends Electron.BrowserWindow>(create: () => T): T {
  creatingNonGlassWindowDepth += 1;
  try {
    const win = create();
    nonGlassWindows.add(win);
    trackedWindows.delete(win);
    return win;
  } finally {
    creatingNonGlassWindowDepth -= 1;
  }
}

export function isWindowGlassActive(
  window: Electron.BrowserWindow,
  platform: NodeJS.Platform,
): boolean {
  return platform === "darwin" && transparentWindowEnabled && trackedWindows.has(window);
}

function readNativeTheme(): Electron.NativeTheme | null {
  try {
    return Electron.nativeTheme ?? null;
  } catch {
    return null;
  }
}

function readAllWindows(): readonly Electron.BrowserWindow[] {
  try {
    return typeof Electron.BrowserWindow?.getAllWindows === "function"
      ? Electron.BrowserWindow.getAllWindows()
      : [];
  } catch {
    return [];
  }
}

function readElectronApp(): Electron.App | null {
  try {
    return Electron.app ?? null;
  } catch {
    return null;
  }
}

function resolveBackgroundColor(): string {
  return windowBackgroundColor(DARK_WINDOW_BACKGROUND);
}

function isEligibleGlassWindow(
  window: Electron.BrowserWindow,
  options?: { readonly allowTransparentBackground?: boolean },
): boolean {
  if (window.isDestroyed() || isBotPanel(window) || nonGlassWindows.has(window)) return false;
  try {
    if (typeof window.isAlwaysOnTop === "function" && window.isAlwaysOnTop()) return false;
    if (typeof window.isFullScreenable === "function" && !window.isFullScreenable()) return false;
    if (typeof window.isFocusable === "function" && !window.isFocusable()) return false;
    if (typeof window.isMinimizable === "function" && !window.isMinimizable()) return false;
    if (typeof window.isMaximizable === "function" && !window.isMaximizable()) return false;
    if (
      !options?.allowTransparentBackground &&
      !trackedWindows.has(window) &&
      typeof window.getBackgroundColor === "function" &&
      window.getBackgroundColor().toLowerCase() === "#00000000"
    ) {
      return false;
    }
  } catch {
    return false;
  }
  return true;
}

function applyWindowGlass(
  window: Electron.BrowserWindow,
  enabled: boolean,
  platform: NodeJS.Platform,
): void {
  if (platform !== "darwin" || !isEligibleGlassWindow(window)) {
    trackedWindows.delete(window);
    return;
  }
  try {
    if (typeof window.setVibrancy === "function") {
      window.setVibrancy(enabled ? GLASS_VIBRANCY : null);
    }
    if (typeof window.setBackgroundColor === "function") {
      window.setBackgroundColor(enabled ? "#00000000" : resolveBackgroundColor());
    }
  } catch {
    // Ignore vibrancy errors in headless or test environments.
  }
}

export function followWindowGlass(
  window: Electron.BrowserWindow,
  platform: NodeJS.Platform,
  options?: { readonly explicit?: boolean },
): void {
  if (
    platform !== "darwin" ||
    !isEligibleGlassWindow(window, { allowTransparentBackground: options?.explicit === true })
  ) {
    return;
  }
  if (!trackedWindows.has(window)) {
    trackedWindows.add(window);
    window.once("closed", () => {
      trackedWindows.delete(window);
    });
  }
  const nativeTheme = readNativeTheme();
  if (!themeListenerInstalled && typeof nativeTheme?.on === "function") {
    themeListenerInstalled = true;
    nativeTheme.on("updated", () => {
      for (const win of trackedWindows) {
        if (!isEligibleGlassWindow(win)) {
          trackedWindows.delete(win);
          continue;
        }
        applyWindowGlass(win, transparentWindowEnabled, platform);
      }
    });
  }
  if (transparentWindowEnabled) {
    applyWindowGlass(window, true, platform);
  }
}

export function installWindowAppearanceListener(platform: NodeJS.Platform): void {
  if (platform !== "darwin") return;
  for (const win of readAllWindows()) {
    followWindowGlass(win, platform);
  }
  const app = readElectronApp();
  if (windowCreatedListenerInstalled || typeof app?.on !== "function") return;
  windowCreatedListenerInstalled = true;
  app.on("browser-window-created", (_event, win) => {
    if (creatingNonGlassWindowDepth > 0) {
      nonGlassWindows.add(win);
      trackedWindows.delete(win);
      return;
    }
    followWindowGlass(win, platform);
  });
}

export function getWindowAppearanceState(platform: NodeJS.Platform): DesktopWindowAppearanceState {
  const supported = platform === "darwin";
  return {
    transparentWindow: supported ? transparentWindowEnabled : false,
    supported,
  };
}

export function setWindowAppearanceGlass(
  enabled: boolean,
  platform: NodeJS.Platform,
  mainWindow: Electron.BrowserWindow | null,
): DesktopWindowAppearanceState {
  const supported = platform === "darwin";
  transparentWindowEnabled = supported ? enabled : false;
  const nativeTheme = readNativeTheme();
  if (nativeTheme) {
    nativeTheme.themeSource =
      transparentWindowEnabled || platform === "win32" ? currentTheme : "system";
  }
  if (supported) {
    installWindowAppearanceListener(platform);
    if (mainWindow && isEligibleGlassWindow(mainWindow, { allowTransparentBackground: true })) {
      followWindowGlass(mainWindow, platform, { explicit: true });
    }
    for (const win of trackedWindows) {
      if (!isEligibleGlassWindow(win)) {
        trackedWindows.delete(win);
        continue;
      }
      applyWindowGlass(win, transparentWindowEnabled, platform);
    }
  }
  for (const listener of appearanceListeners) {
    listener();
  }
  return getWindowAppearanceState(platform);
}

export const readWindowAppearancePreference = Effect.fn("desktop.windowAppearance.readPreference")(
  function* (
    stateDir: string,
  ): Effect.fn.Return<
    { readonly transparentWindow: boolean },
    never,
    FileSystem.FileSystem | Path.Path
  > {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const preferencePath = path.join(stateDir, WINDOW_APPEARANCE_STATE_FILE);
    return yield* fileSystem.readFileString(preferencePath).pipe(
      Effect.flatMap((raw) => decodePreference(raw)),
      Effect.orElseSucceed(() => ({ transparentWindow: false })),
    );
  },
);

export const writeWindowAppearancePreference = Effect.fn(
  "desktop.windowAppearance.writePreference",
)(function* (
  stateDir: string,
  preference: { readonly transparentWindow: boolean },
): Effect.fn.Return<void, never, FileSystem.FileSystem | Path.Path> {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const preferencePath = path.join(stateDir, WINDOW_APPEARANCE_STATE_FILE);
  yield* Effect.gen(function* () {
    const encoded = yield* encodePreference(preference);
    yield* fileSystem.makeDirectory(stateDir, { recursive: true });
    yield* fileSystem.writeFileString(preferencePath, `${encoded}\n`);
  }).pipe(
    Effect.catch((error) =>
      logWarning("failed to persist window appearance preference", {
        preferencePath,
        error: String(error),
      }),
    ),
  );
});
