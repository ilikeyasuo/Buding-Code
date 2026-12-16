import { createRequire } from "node:module";
import type { BrowserWindow, WebContents } from "electron";

export interface ComputerIdle {
  seconds(): number;
}

interface ElectronIdleModule {
  app: {
    commandLine: { getSwitchValue(switchName: string): string };
    on(event: "browser-window-created", listener: (event: unknown, window: BrowserWindow) => void): void;
  };
  BrowserWindow: {
    getAllWindows(): BrowserWindow[];
  };
  powerMonitor: {
    getSystemIdleTime(): number;
  };
}

const requireModule = createRequire(import.meta.url);

function loadElectron(): ElectronIdleModule | null {
  try {
    return requireModule("electron") as ElectronIdleModule;
  } catch {
    return null;
  }
}

export function createComputerIdle(ownWindow: (contents: WebContents) => boolean): ComputerIdle {
  const electron = loadElectron();
  if (!electron) return { seconds: () => 0 };
  const { app, BrowserWindow, powerMonitor } = electron;
  if (process.platform !== "linux" || app.commandLine.getSwitchValue("ozone-platform") !== "wayland") {
    return { seconds: () => powerMonitor.getSystemIdleTime() };
  }
  let lastInput = Date.now();
  let measured = false;
  const watch = ({ webContents: contents }: BrowserWindow) => {
    contents.on("input-event", () => {
      if (ownWindow(contents)) lastInput = Date.now();
    });
  };
  for (const window of BrowserWindow.getAllWindows()) watch(window);
  app.on("browser-window-created", (_event, window) => watch(window));
  return {
    seconds: () => {
      const system = powerMonitor.getSystemIdleTime();
      if (system > 0) measured = true;
      return measured ? system : Math.floor((Date.now() - lastInput) / 1_000);
    },
  };
}
