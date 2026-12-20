import {
  OpenBotClientComputerCommand,
  OpenBotClientComputerDisplay,
  OpenBotClientComputerFailureCode,
  OpenBotClientComputerPlatform,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Electron from "electron";

import * as DesktopEnvironment from "../../app/DesktopEnvironment.ts";
import * as ElectronWindow from "../../electron/ElectronWindow.ts";
import {
  getActiveBackgroundTray,
  readBackgroundTrayPreference,
  writeBackgroundTrayPreference,
} from "../../window/BackgroundTray.ts";
import {
  disposeOpenBotBrowserWindows,
  getOpenBotBrowserWindowController,
  type OpenBotBrowserWindowEvent,
} from "../../openbot/browserWindowController.ts";
import {
  disposeClientComputerRunner,
  executeClientComputerCommand,
  getClientComputerMachineInfo,
} from "../../openbot/clientComputerRunner.ts";
import {
  captureScreenRegion,
  disposeScreenAsk,
  openScreenAskOverlay,
  type ScreenAskCapturePayload,
  setScreenAskShortcut,
} from "../../openbot/screenAskWindow.ts";
import {
  applySelectionSpeechShortcut,
  disposeSelectionSpeech,
  getSelectionSpeechState,
  readSelectionSpeechConfig,
  type SelectionSpeechTriggerPayload,
  writeSelectionSpeechConfig,
} from "../../openbot/selectionSpeech.ts";
import * as IpcChannels from "../channels.ts";
import * as DesktopIpc from "../DesktopIpc.ts";

const ClientComputerExecuteResultSchema = Schema.Union([
  Schema.Struct({
    ok: Schema.Literal(true),
    text: Schema.String,
    image: Schema.NullOr(Schema.String),
  }),
  Schema.Struct({
    ok: Schema.Literal(false),
    code: OpenBotClientComputerFailureCode,
    message: Schema.String,
  }),
]);

const ClientComputerMachineInfoResultSchema = Schema.Struct({
  platform: OpenBotClientComputerPlatform,
  home: Schema.String,
  shell: Schema.String,
  displays: Schema.Array(OpenBotClientComputerDisplay),
});

const ScreenAskBoundsSchema = Schema.Struct({
  x: Schema.Number,
  y: Schema.Number,
  width: Schema.Number,
  height: Schema.Number,
});

const ScreenAskPayloadSchema = Schema.Struct({
  imageBase64: Schema.String,
  mimeType: Schema.String,
  windowTitle: Schema.NullOr(Schema.String),
});

function broadcastScreenAskPayload(
  targetWindow: Electron.BrowserWindow | null,
  payload: ScreenAskCapturePayload,
): void {
  const candidates =
    targetWindow && !targetWindow.isDestroyed()
      ? [targetWindow]
      : Electron.BrowserWindow.getAllWindows().filter((win) => !win.isDestroyed());
  const main = candidates[0] ?? null;
  if (!main) return;
  if (main.isMinimized()) main.restore();
  main.show();
  main.focus();
  main.webContents.send(IpcChannels.OPENBOT_SCREEN_ASK_TRIGGER_CHANNEL, payload);
}

export const clientComputerExecute = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.OPENBOT_CLIENT_COMPUTER_EXECUTE_CHANNEL,
  payload: OpenBotClientComputerCommand,
  result: ClientComputerExecuteResultSchema,
  handler: Effect.fn("desktop.ipc.openbot.clientComputerExecute")(function* (command) {
    const platform = yield* HostProcess.Platform;
    const env = yield* HostProcess.Environment;
    return yield* Effect.promise(() => executeClientComputerCommand(command, { platform, env }));
  }),
});

export const clientComputerMachineInfo = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.OPENBOT_CLIENT_COMPUTER_MACHINE_INFO_CHANNEL,
  payload: Schema.Void,
  result: ClientComputerMachineInfoResultSchema,
  handler: Effect.fn("desktop.ipc.openbot.clientComputerMachineInfo")(function* () {
    const platform = yield* HostProcess.Platform;
    const env = yield* HostProcess.Environment;
    return yield* Effect.promise(() => getClientComputerMachineInfo({ platform, env }));
  }),
});

export const screenAskOpenOverlay = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.OPENBOT_SCREEN_ASK_OPEN_OVERLAY_CHANNEL,
  payload: Schema.Void,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.openbot.screenAskOpenOverlay")(function* () {
    const windowOption = yield* (yield* ElectronWindow.ElectronWindow).currentMainOrFirst;
    const targetWindow = Option.isSome(windowOption) ? windowOption.value : null;
    yield* Effect.promise(() =>
      openScreenAskOverlay((payload) => {
        broadcastScreenAskPayload(targetWindow, payload);
      }),
    );
  }),
});

export const screenAskSetShortcut = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.OPENBOT_SCREEN_ASK_SET_SHORTCUT_CHANNEL,
  payload: Schema.NullOr(Schema.String),
  result: Schema.Struct({
    registered: Schema.Boolean,
    accelerator: Schema.NullOr(Schema.String),
  }),
  handler: Effect.fn("desktop.ipc.openbot.screenAskSetShortcut")(function* (accelerator) {
    const windowOption = yield* (yield* ElectronWindow.ElectronWindow).currentMainOrFirst;
    const targetWindow = Option.isSome(windowOption) ? windowOption.value : null;
    return setScreenAskShortcut(accelerator, () => {
      void openScreenAskOverlay((payload) => {
        broadcastScreenAskPayload(targetWindow, payload);
      });
    });
  }),
});

export const screenAskCaptureRegion = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.OPENBOT_SCREEN_ASK_CAPTURE_REGION_CHANNEL,
  payload: Schema.UndefinedOr(ScreenAskBoundsSchema),
  result: Schema.NullOr(ScreenAskPayloadSchema),
  handler: Effect.fn("desktop.ipc.openbot.screenAskCaptureRegion")(function* (bounds) {
    return yield* Effect.promise(() => captureScreenRegion(bounds));
  }),
});

export const backgroundTrayGet = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.OPENBOT_BACKGROUND_TRAY_GET_CHANNEL,
  payload: Schema.Void,
  result: Schema.Boolean,
  handler: Effect.fn("desktop.ipc.openbot.backgroundTrayGet")(function* () {
    const controller = getActiveBackgroundTray();
    if (controller) {
      return controller.getKeepRunningInBackground();
    }
    const environment = yield* DesktopEnvironment.DesktopEnvironment;
    const preference = yield* readBackgroundTrayPreference(environment.stateDir);
    return preference.keepRunningInBackground;
  }),
});

export const backgroundTraySet = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.OPENBOT_BACKGROUND_TRAY_SET_CHANNEL,
  payload: Schema.Boolean,
  result: Schema.Boolean,
  handler: Effect.fn("desktop.ipc.openbot.backgroundTraySet")(function* (enabled) {
    const environment = yield* DesktopEnvironment.DesktopEnvironment;
    const controller = getActiveBackgroundTray();
    const current = yield* readBackgroundTrayPreference(environment.stateDir);
    const showInDock = controller ? controller.getShowInDock() : current.showInDock !== false;
    yield* writeBackgroundTrayPreference(environment.stateDir, {
      keepRunningInBackground: enabled,
      showInDock,
    });
    if (controller) {
      controller.setKeepRunningInBackground(enabled, { persist: false });
    }
    return enabled;
  }),
});

export const showInDockGet = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.OPENBOT_SHOW_IN_DOCK_GET_CHANNEL,
  payload: Schema.Void,
  result: Schema.Boolean,
  handler: Effect.fn("desktop.ipc.openbot.showInDockGet")(function* () {
    const controller = getActiveBackgroundTray();
    if (controller) {
      return controller.getShowInDock();
    }
    const environment = yield* DesktopEnvironment.DesktopEnvironment;
    const preference = yield* readBackgroundTrayPreference(environment.stateDir);
    return preference.showInDock !== false;
  }),
});

export const showInDockSet = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.OPENBOT_SHOW_IN_DOCK_SET_CHANNEL,
  payload: Schema.Boolean,
  result: Schema.Boolean,
  handler: Effect.fn("desktop.ipc.openbot.showInDockSet")(function* (enabled) {
    const environment = yield* DesktopEnvironment.DesktopEnvironment;
    const controller = getActiveBackgroundTray();
    const current = yield* readBackgroundTrayPreference(environment.stateDir);
    const keepRunningInBackground = controller
      ? controller.getKeepRunningInBackground()
      : current.keepRunningInBackground;
    yield* writeBackgroundTrayPreference(environment.stateDir, {
      keepRunningInBackground,
      showInDock: enabled,
    });
    if (controller) {
      controller.setShowInDock(enabled, { persist: false });
    }
    return enabled;
  }),
});

const SelectionSpeechConfigPayloadSchema = Schema.Struct({
  enabled: Schema.Boolean,
  accelerator: Schema.NullOr(Schema.String),
});

const SelectionSpeechStateResultSchema = Schema.Struct({
  enabled: Schema.Boolean,
  accelerator: Schema.NullOr(Schema.String),
  registered: Schema.Boolean,
});

function broadcastSelectionSpeechPayload(
  targetWindow: Electron.BrowserWindow | null,
  payload: SelectionSpeechTriggerPayload,
): void {
  const candidates =
    targetWindow && !targetWindow.isDestroyed()
      ? [targetWindow]
      : Electron.BrowserWindow.getAllWindows().filter((win) => !win.isDestroyed());
  const main = candidates[0] ?? null;
  if (!main || main.webContents.isDestroyed()) return;
  main.webContents.send(IpcChannels.OPENBOT_SELECTION_SPEECH_TRIGGER_CHANNEL, payload);
}

export const selectionSpeechGet = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.OPENBOT_SELECTION_SPEECH_GET_CHANNEL,
  payload: Schema.Void,
  result: SelectionSpeechStateResultSchema,
  handler: Effect.fn("desktop.ipc.openbot.selectionSpeechGet")(function* () {
    const environment = yield* DesktopEnvironment.DesktopEnvironment;
    const saved = yield* readSelectionSpeechConfig(environment.stateDir);
    const current = getSelectionSpeechState();
    return {
      enabled: saved.enabled,
      accelerator: saved.accelerator,
      registered: current.registered,
    };
  }),
});

export const selectionSpeechSet = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.OPENBOT_SELECTION_SPEECH_SET_CHANNEL,
  payload: SelectionSpeechConfigPayloadSchema,
  result: SelectionSpeechStateResultSchema,
  handler: Effect.fn("desktop.ipc.openbot.selectionSpeechSet")(function* (config) {
    const environment = yield* DesktopEnvironment.DesktopEnvironment;
    const platform = yield* HostProcess.Platform;
    const windowOption = yield* (yield* ElectronWindow.ElectronWindow).currentMainOrFirst;
    const targetWindow = Option.isSome(windowOption) ? windowOption.value : null;
    const state = applySelectionSpeechShortcut(config, platform, (payload) => {
      broadcastSelectionSpeechPayload(targetWindow, payload);
    });
    yield* writeSelectionSpeechConfig(environment.stateDir, {
      enabled: state.enabled,
      accelerator: state.accelerator,
    });
    return state;
  }),
});

const BrowserBoundsSchema = Schema.Struct({
  x: Schema.Number,
  y: Schema.Number,
  width: Schema.Number,
  height: Schema.Number,
});

const BrowserControllerRoleSchema = Schema.Literals(["agent", "human", "none"]);

const BrowserSessionDescriptorSchema = Schema.Struct({
  tabId: Schema.optionalKey(Schema.NullOr(Schema.String)),
  botId: Schema.optionalKey(Schema.NullOr(Schema.String)),
  botName: Schema.optionalKey(Schema.NullOr(Schema.String)),
  profileId: Schema.optionalKey(Schema.NullOr(Schema.String)),
  profileName: Schema.optionalKey(Schema.NullOr(Schema.String)),
  url: Schema.optionalKey(Schema.NullOr(Schema.String)),
  title: Schema.optionalKey(Schema.NullOr(Schema.String)),
  controller: Schema.optionalKey(BrowserControllerRoleSchema),
  takeoverActive: Schema.optionalKey(Schema.Boolean),
  bounds: Schema.optionalKey(BrowserBoundsSchema),
});

const BrowserWindowStateSchema = Schema.Struct({
  pipOpen: Schema.Boolean,
  windowOpen: Schema.Boolean,
  tabId: Schema.NullOr(Schema.String),
  botId: Schema.NullOr(Schema.String),
  botName: Schema.NullOr(Schema.String),
  profileId: Schema.NullOr(Schema.String),
  profileName: Schema.NullOr(Schema.String),
  url: Schema.NullOr(Schema.String),
  title: Schema.NullOr(Schema.String),
  controller: BrowserControllerRoleSchema,
  takeoverActive: Schema.Boolean,
  canGoBack: Schema.Boolean,
  canGoForward: Schema.Boolean,
  loading: Schema.Boolean,
  pipBounds: Schema.NullOr(BrowserBoundsSchema),
  windowBounds: Schema.NullOr(BrowserBoundsSchema),
});

function broadcastBrowserWindowEvent(
  targetWindow: Electron.BrowserWindow | null,
  event: OpenBotBrowserWindowEvent,
): void {
  const candidates =
    targetWindow && !targetWindow.isDestroyed()
      ? [targetWindow]
      : Electron.BrowserWindow.getAllWindows().filter((win) => !win.isDestroyed());
  const main = candidates[0] ?? null;
  if (!main || main.webContents.isDestroyed()) return;
  main.webContents.send(IpcChannels.OPENBOT_BROWSER_WINDOW_EVENT_CHANNEL, event);
}

function attachBrowserControllerToMain(
  targetWindow: Electron.BrowserWindow | null,
  platform: NodeJS.Platform,
) {
  const controller = getOpenBotBrowserWindowController();
  controller.attachMainWindow(targetWindow, platform, (event) => {
    broadcastBrowserWindowEvent(targetWindow, event);
  });
  return controller;
}

export const browserPipOpen = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.OPENBOT_BROWSER_PIP_OPEN_CHANNEL,
  payload: BrowserSessionDescriptorSchema,
  result: BrowserWindowStateSchema,
  handler: Effect.fn("desktop.ipc.openbot.browserPipOpen")(function* (descriptor) {
    const platform = yield* HostProcess.Platform;
    const windowOption = yield* (yield* ElectronWindow.ElectronWindow).currentMainOrFirst;
    const targetWindow = Option.isSome(windowOption) ? windowOption.value : null;
    const controller = attachBrowserControllerToMain(targetWindow, platform);
    return controller.openPip(descriptor);
  }),
});

export const browserPipDock = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.OPENBOT_BROWSER_PIP_DOCK_CHANNEL,
  payload: Schema.Void,
  result: BrowserWindowStateSchema,
  handler: Effect.fn("desktop.ipc.openbot.browserPipDock")(function* () {
    const platform = yield* HostProcess.Platform;
    const windowOption = yield* (yield* ElectronWindow.ElectronWindow).currentMainOrFirst;
    const targetWindow = Option.isSome(windowOption) ? windowOption.value : null;
    const controller = attachBrowserControllerToMain(targetWindow, platform);
    return controller.dockPip();
  }),
});

export const browserPipClose = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.OPENBOT_BROWSER_PIP_CLOSE_CHANNEL,
  payload: Schema.Void,
  result: BrowserWindowStateSchema,
  handler: Effect.fn("desktop.ipc.openbot.browserPipClose")(function* () {
    const platform = yield* HostProcess.Platform;
    const windowOption = yield* (yield* ElectronWindow.ElectronWindow).currentMainOrFirst;
    const targetWindow = Option.isSome(windowOption) ? windowOption.value : null;
    const controller = attachBrowserControllerToMain(targetWindow, platform);
    return controller.closePip();
  }),
});

export const browserWindowOpen = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.OPENBOT_BROWSER_WINDOW_OPEN_CHANNEL,
  payload: BrowserSessionDescriptorSchema,
  result: BrowserWindowStateSchema,
  handler: Effect.fn("desktop.ipc.openbot.browserWindowOpen")(function* (descriptor) {
    const platform = yield* HostProcess.Platform;
    const windowOption = yield* (yield* ElectronWindow.ElectronWindow).currentMainOrFirst;
    const targetWindow = Option.isSome(windowOption) ? windowOption.value : null;
    const controller = attachBrowserControllerToMain(targetWindow, platform);
    return controller.openDetachedWindow(descriptor);
  }),
});

export const browserWindowFocus = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.OPENBOT_BROWSER_WINDOW_FOCUS_CHANNEL,
  payload: Schema.Void,
  result: Schema.Boolean,
  handler: Effect.fn("desktop.ipc.openbot.browserWindowFocus")(function* () {
    return yield* Effect.sync(() => getOpenBotBrowserWindowController().focusDetachedWindow());
  }),
});

export const browserWindowClose = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.OPENBOT_BROWSER_WINDOW_CLOSE_CHANNEL,
  payload: Schema.Void,
  result: BrowserWindowStateSchema,
  handler: Effect.fn("desktop.ipc.openbot.browserWindowClose")(function* () {
    const platform = yield* HostProcess.Platform;
    const windowOption = yield* (yield* ElectronWindow.ElectronWindow).currentMainOrFirst;
    const targetWindow = Option.isSome(windowOption) ? windowOption.value : null;
    const controller = attachBrowserControllerToMain(targetWindow, platform);
    return controller.closeDetachedWindow();
  }),
});

export const browserWindowNavigate = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.OPENBOT_BROWSER_WINDOW_NAVIGATE_CHANNEL,
  payload: Schema.String,
  result: BrowserWindowStateSchema,
  handler: Effect.fn("desktop.ipc.openbot.browserWindowNavigate")(function* (url) {
    const platform = yield* HostProcess.Platform;
    const windowOption = yield* (yield* ElectronWindow.ElectronWindow).currentMainOrFirst;
    const targetWindow = Option.isSome(windowOption) ? windowOption.value : null;
    const controller = attachBrowserControllerToMain(targetWindow, platform);
    return controller.navigate(url);
  }),
});

export const browserWindowUpdate = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.OPENBOT_BROWSER_WINDOW_UPDATE_CHANNEL,
  payload: BrowserSessionDescriptorSchema,
  result: BrowserWindowStateSchema,
  handler: Effect.fn("desktop.ipc.openbot.browserWindowUpdate")(function* (descriptor) {
    const platform = yield* HostProcess.Platform;
    const windowOption = yield* (yield* ElectronWindow.ElectronWindow).currentMainOrFirst;
    const targetWindow = Option.isSome(windowOption) ? windowOption.value : null;
    const controller = attachBrowserControllerToMain(targetWindow, platform);
    return controller.updateSessionState(descriptor);
  }),
});

export const browserWindowGetState = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.OPENBOT_BROWSER_WINDOW_GET_STATE_CHANNEL,
  payload: Schema.Void,
  result: BrowserWindowStateSchema,
  handler: Effect.fn("desktop.ipc.openbot.browserWindowGetState")(function* () {
    return yield* Effect.sync(() => getOpenBotBrowserWindowController().getState());
  }),
});

export const installOpenBotDesktopCleanup = Effect.fn("desktop.ipc.openbot.installCleanup")(
  function* () {
    const environment = yield* DesktopEnvironment.DesktopEnvironment;
    const platform = yield* HostProcess.Platform;
    const savedSelectionSpeech = yield* readSelectionSpeechConfig(environment.stateDir);
    if (savedSelectionSpeech.enabled && savedSelectionSpeech.accelerator) {
      applySelectionSpeechShortcut(savedSelectionSpeech, platform, (payload) => {
        broadcastSelectionSpeechPayload(null, payload);
      });
    }
    yield* Effect.sync(() => {
      Electron.app.once("will-quit", () => {
        disposeOpenBotBrowserWindows();
        disposeScreenAsk();
        disposeSelectionSpeech();
        void disposeClientComputerRunner();
      });
    });
  },
);
