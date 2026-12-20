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
    yield* writeBackgroundTrayPreference(environment.stateDir, {
      keepRunningInBackground: enabled,
    });
    const controller = getActiveBackgroundTray();
    if (controller) {
      controller.setKeepRunningInBackground(enabled, { persist: false });
    }
    return enabled;
  }),
});

export const installOpenBotDesktopCleanup = Effect.fn("desktop.ipc.openbot.installCleanup")(
  function* () {
    yield* Effect.sync(() => {
      Electron.app.once("will-quit", () => {
        disposeScreenAsk();
        void disposeClientComputerRunner();
      });
    });
  },
);
