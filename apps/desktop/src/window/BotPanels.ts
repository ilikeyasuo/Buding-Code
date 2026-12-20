// oxlint-disable effecttsgo/node-builtin-import -- AppKit haptics run in one isolated JXA process while the island is open.
import * as NodeChildProcess from "node:child_process";
import type { DesktopBotDisplay, DesktopBotPanelCommand } from "@t3tools/contracts";
import * as Electron from "electron";
import { BOT_PANEL_DISPLAYS_CHANNEL } from "../ipc/channels.ts";
import {
  disposeOpenBotBrowserWindows,
  isOpenBotBrowserWindow,
} from "../openbot/browserWindowController.ts";
import { holdBackgroundThrottlingOff } from "./backgroundThrottling.ts";
import { installComputerUseOverlay } from "./ComputerUseOverlay.ts";

type Prepare = Extract<DesktopBotPanelCommand, { type: "prepare" }>;
type Layout = Extract<DesktopBotPanelCommand, { type: "layout" }>;
type Panel = {
  readonly request: Prepare;
  readonly window: Electron.BrowserWindow;
  layout?: Layout;
  returnFocus?: Electron.BrowserWindow | null;
};

const owners = new WeakMap<Electron.BrowserWindow, ReturnType<typeof installBotPanels>>();
const panels = new WeakSet<Electron.BrowserWindow>();
export const isBotPanel = (window: Electron.BrowserWindow) =>
  panels.has(window) || isOpenBotBrowserWindow(window);
export const botPanelsFor = (window: Electron.BrowserWindow) => owners.get(window);

export function botPanelNotch(
  display: Pick<Electron.Display, "internal" | "bounds">,
  mac: boolean,
) {
  const { width, height } = display.bounds;
  if (
    !mac ||
    !display.internal ||
    width <= 0 ||
    height <= 0 ||
    Math.abs(width / height - 1512 / 982) > 0.01
  )
    return null;
  return {
    width: Math.max(16, Math.round((185 * width) / 1512)),
    height: Math.max(32, Math.round((32 * width) / 1512)),
  };
}

export function botPanelBounds(
  surface: Prepare["surface"],
  display: Pick<Electron.Display, "workArea" | "bounds">,
  mac: boolean,
  layout: Pick<Layout, "width" | "height" | "edge" | "offset">,
): Electron.Rectangle {
  const area = surface == "island" && mac ? display.bounds : display.workArea;
  const width = Math.min(layout.width, area.width);
  const height = Math.min(layout.height, area.height);
  if (surface == "island")
    return {
      x: Math.round(display.bounds.x + (display.bounds.width - width) / 2),
      y: area.y,
      width,
      height,
    };
  if (layout.edge == "bottom") {
    const travel = Math.max(0, area.width - width);
    return {
      x: area.x + Math.round(travel * layout.offset),
      y: area.y + area.height - height,
      width,
      height,
    };
  }
  const travel = Math.max(0, area.height - height);
  return {
    x: layout.edge == "left" ? area.x : area.x + area.width - width,
    y: area.y + Math.round(travel * layout.offset),
    width,
    height,
  };
}

const ALIGNMENT = `
ObjC.import("AppKit");
ObjC.import("Foundation");
const input = $.NSFileHandle.fileHandleWithStandardInput;
const performer = $.NSHapticFeedbackManager.defaultPerformer;
function tick() {
  performer.performFeedbackPatternPerformanceTime($.NSHapticFeedbackPatternAlignment, $.NSHapticFeedbackPerformanceTimeNow);
}
while (Number(input.availableData.length) > 0) {
  tick();
  $.NSThread.sleepForTimeInterval(0.04);
  tick();
}
`;

export function installBotPanels(
  main: Electron.BrowserWindow,
  platform: NodeJS.Platform,
  activateX11: (window: Electron.BrowserWindow) => void,
) {
  const mac = platform == "darwin";
  const prepared = new Map<string, Prepare>();
  const opening = new Map<string, Prepare>();
  const live = new Map<string, Panel>();
  const computerUseOverlay = installComputerUseOverlay(main, platform);
  let listening = false;
  let followed: number | undefined;
  let lastHaptic = -Infinity;
  let feedback: NodeChildProcess.ChildProcess | undefined;
  main.once("closed", () => computerUseOverlay.destroy());

  function haptic() {
    if (!mac || performance.now() - lastHaptic < 300) return;
    lastHaptic = performance.now();
    if (!feedback) {
      const child = NodeChildProcess.spawn(
        "/usr/bin/osascript",
        ["-l", "JavaScript", "-e", ALIGNMENT],
        {
          stdio: ["pipe", "ignore", "ignore"],
        },
      );
      feedback = child;
      const clear = () => {
        if (feedback == child) feedback = undefined;
      };
      child.once("error", clear);
      child.once("exit", clear);
      child.stdin.once("error", clear);
    }
    if (feedback.stdin?.writable) feedback.stdin.write("\n");
  }

  function position(panel: Panel, layout: Layout) {
    const { window, request } = panel;
    if (window.isDestroyed()) return;
    const display = Electron.screen.getAllDisplays().find((item) => item.id == request.displayId);
    if (!display) return;
    const bounds = botPanelBounds(request.surface, display, mac, layout);
    const current = window.getBounds();
    if (
      current.x != bounds.x ||
      current.y != bounds.y ||
      current.width != bounds.width ||
      current.height != bounds.height
    ) {
      window.setBounds(bounds, false);
    }
    if (!window.isVisible()) window.showInactive();
    if (platform == "linux" && (request.surface == "dock" || request.surface == "browserDock"))
      window.setShape([...layout.regions]);
    if (layout.keyboard != panel.layout?.keyboard) {
      if (layout.keyboard) panel.returnFocus = Electron.BrowserWindow.getFocusedWindow();
      const restore = panel.returnFocus;
      const focused = window.isFocused();
      window.setFocusable(layout.keyboard);
      if (layout.keyboard && !focused) {
        window.focus();
        if (platform == "linux") activateX11(window);
      }
      if (
        !layout.keyboard &&
        focused &&
        restore &&
        restore != window &&
        !restore.isDestroyed() &&
        restore.isVisible() &&
        !restore.isMinimized()
      ) {
        restore.focus();
      }
    }
    panel.layout = layout;
  }

  function changed() {
    if (main.isDestroyed()) return;
    for (const panel of live.values()) {
      if (panel.layout) position(panel, panel.layout);
    }
    main.webContents.send(BOT_PANEL_DISPLAYS_CHANNEL);
  }

  function moved() {
    if (!main.isDestroyed() && Electron.screen.getDisplayMatching(main.getBounds()).id != followed)
      changed();
  }

  function displays(): DesktopBotDisplay[] {
    if (!listening) {
      listening = true;
      Electron.screen.on("display-added", changed);
      Electron.screen.on("display-removed", changed);
      Electron.screen.on("display-metrics-changed", changed);
      Electron.powerMonitor.on("resume", changed);
      main.on("move", moved);
      main.on("resize", moved);
      main.on("enter-full-screen", changed);
      main.on("leave-full-screen", changed);
    }
    const primary = Electron.screen.getPrimaryDisplay().id;
    followed = Electron.screen.getDisplayMatching(main.getBounds()).id;
    return Electron.screen
      .getAllDisplays()
      .slice(0, 16)
      .map((display) => ({
        id: display.id,
        label: display.label,
        internal: display.internal,
        primary: display.id == primary,
        main: display.id == followed,
        bounds: display.bounds,
        workArea: { width: display.workArea.width, height: display.workArea.height },
        notch: botPanelNotch(display, mac),
      }));
  }

  function command(command: DesktopBotPanelCommand) {
    if (command.type == "computerUseOverlay") {
      computerUseOverlay.update({
        active: command.active,
        targetApp: command.targetApp,
        ...(command.bounds !== undefined ? { bounds: command.bounds } : {}),
        ...(command.sessions !== undefined ? { sessions: command.sessions } : {}),
      });
      return;
    }
    const { name } = command;
    if (command.type == "prepare") {
      const exists = Electron.screen
        .getAllDisplays()
        .some((display) => display.id == command.displayId);
      if (
        exists &&
        prepared.size + opening.size + live.size < 32 &&
        !opening.has(name) &&
        !live.has(name)
      )
        prepared.set(name, command);
      return;
    }
    const panel = live.get(name);
    if (command.type == "close") {
      prepared.delete(name);
      opening.delete(name);
      if (panel && !panel.window.isDestroyed()) panel.window.destroy();
      return;
    }
    if (!panel || panel.window.isDestroyed()) return;
    if (command.type == "layout") position(panel, command);
    if (
      command.type == "pointer" &&
      platform != "linux" &&
      (panel.request.surface == "dock" || panel.request.surface == "browserDock")
    ) {
      panel.window.setIgnoreMouseEvents(command.through, { forward: command.through });
    }
    if (command.type == "haptic" && panel.request.surface == "island") haptic();
  }

  function consume(name: string): Electron.BrowserWindowConstructorOptions | undefined {
    const request = prepared.get(name);
    if (!request) return;
    prepared.delete(name);
    opening.set(name, request);
    return {
      show: false,
      width: 450,
      height: 380,
      transparent: true,
      backgroundColor: "#00000000",
      alwaysOnTop: true,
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
      autoHideMenuBar: true,
      type: mac ? "panel" : platform == "linux" ? "dock" : "toolbar",
      webPreferences: {
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        webviewTag: false,
      },
    };
  }

  function attach(name: string, window: Electron.BrowserWindow) {
    const request = opening.get(name);
    if (!request) return false;
    opening.delete(name);
    live.set(name, { request, window });
    panels.add(window);
    holdBackgroundThrottlingOff(main.webContents, "bot-panels", true);
    window.webContents.setZoomMode("isolated");
    window.webContents.setZoomFactor(1);
    window.setAlwaysOnTop(
      true,
      mac ? (request.surface == "island" ? "status" : "floating") : "normal",
    );
    if (mac) {
      window.excludedFromShownWindowsMenu = true;
      window.setWindowButtonVisibility(false);
      window.setVisibleOnAllWorkspaces(true, {
        visibleOnFullScreen: true,
        skipTransformProcessType: true,
      });
    } else if (platform == "linux") {
      window.setVisibleOnAllWorkspaces(true);
    }
    window.once("closed", () => {
      live.delete(name);
      if (![...live.values()].some(({ request }) => request.surface == "island")) {
        feedback?.stdin?.end();
        feedback = undefined;
      }
      if (!live.size && !main.isDestroyed())
        holdBackgroundThrottlingOff(main.webContents, "bot-panels", false);
    });
    return true;
  }

  function clear() {
    computerUseOverlay.destroy();
    disposeOpenBotBrowserWindows();
    prepared.clear();
    opening.clear();
    for (const { window } of live.values()) {
      if (!window.isDestroyed()) window.destroy();
    }
    if (listening) {
      listening = false;
      Electron.screen.off("display-added", changed);
      Electron.screen.off("display-removed", changed);
      Electron.screen.off("display-metrics-changed", changed);
      Electron.powerMonitor.off("resume", changed);
      main.off("move", moved);
      main.off("resize", moved);
      main.off("enter-full-screen", changed);
      main.off("leave-full-screen", changed);
    }
  }

  const controller = { displays, command, consume, attach, clear };
  owners.set(main, controller);
  return controller;
}
