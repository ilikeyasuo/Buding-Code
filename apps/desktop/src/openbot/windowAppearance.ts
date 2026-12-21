import type { DesktopWindowAppearanceState } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Electron from "electron";

import { makeComponentLogger } from "../app/DesktopObservability.ts";

const WINDOW_APPEARANCE_STATE_FILE = "openbot-window-appearance.json";
const GLASS_VIBRANCY = "under-window" as const;
const LIGHT_WINDOW_BACKGROUND = "#f5f5f6";
const DARK_WINDOW_BACKGROUND = "#111415";

const { logWarning } = makeComponentLogger("desktop-window-appearance");

const WindowAppearancePreferenceSchema = Schema.fromJsonString(
  Schema.Struct({
    transparentWindow: Schema.Boolean,
  }),
);
const decodePreference = Schema.decodeEffect(WindowAppearancePreferenceSchema);
const encodePreference = Schema.encodeEffect(WindowAppearancePreferenceSchema);

let transparentWindowEnabled = false;
const trackedWindows = new Set<Electron.BrowserWindow>();
let themeListenerInstalled = false;

function resolveBackgroundColor(): string {
  const dark =
    typeof Electron.nativeTheme?.shouldUseDarkColors === "boolean"
      ? Electron.nativeTheme.shouldUseDarkColors
      : true;
  return dark ? DARK_WINDOW_BACKGROUND : LIGHT_WINDOW_BACKGROUND;
}

export function applyWindowGlass(
  window: Electron.BrowserWindow,
  enabled: boolean,
  platform: NodeJS.Platform,
): void {
  if (platform !== "darwin" || window.isDestroyed()) return;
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

export function followWindowGlass(window: Electron.BrowserWindow, platform: NodeJS.Platform): void {
  if (platform !== "darwin" || window.isDestroyed()) return;
  if (!trackedWindows.has(window)) {
    trackedWindows.add(window);
    window.once("closed", () => {
      trackedWindows.delete(window);
    });
  }
  if (!themeListenerInstalled && typeof Electron.nativeTheme?.on === "function") {
    themeListenerInstalled = true;
    Electron.nativeTheme.on("updated", () => {
      for (const win of trackedWindows) {
        if (!win.isDestroyed()) {
          applyWindowGlass(win, transparentWindowEnabled, platform);
        }
      }
    });
  }
  applyWindowGlass(window, transparentWindowEnabled, platform);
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
  if (supported) {
    if (mainWindow && !mainWindow.isDestroyed()) {
      followWindowGlass(mainWindow, platform);
    }
    for (const win of trackedWindows) {
      if (!win.isDestroyed()) {
        applyWindowGlass(win, transparentWindowEnabled, platform);
      }
    }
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
