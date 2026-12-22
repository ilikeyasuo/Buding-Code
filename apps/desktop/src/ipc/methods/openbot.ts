import {
  DesktopExternalLinkBrowsersSchema,
  DesktopExternalLinkPreferenceSchema,
  DesktopKeepAwakeChangeSchema,
  DesktopKeepAwakeStateSchema,
  DesktopLoginItemStateSchema,
  DesktopNotificationSendInputSchema,
  DesktopScreenAskDraftSchema,
  DesktopScreenAskFloatingReplyInputSchema,
  DesktopScreenAskRepliesUpdateSchema,
  DesktopWindowAppearanceStateSchema,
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
import * as ElectronShell from "../../electron/ElectronShell.ts";
import * as ElectronWindow from "../../electron/ElectronWindow.ts";
import { MAC_PERMISSION_SETTINGS_URLS } from "../../permissions/MacPermission.ts";
import * as MacPermissions from "../../permissions/MacPermissions.ts";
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
  forgetRetainedNotifications,
  openNotificationSettings,
  sendDesktopNotification,
  sendTestDesktopNotification,
} from "../../openbot/desktopNotifications.ts";
import {
  getExternalLinkPreferenceCache,
  listMacBrowsers,
  openExternalWithPreference,
  readExternalLinkPreference,
  setExternalLinkPreferenceCache,
  writeExternalLinkPreference,
} from "../../openbot/externalLinkOpener.ts";
import {
  applyKeepAwakePreference,
  disposeKeepAwake,
  getKeepAwakeState,
  readKeepAwakePreference,
  writeKeepAwakePreference,
} from "../../openbot/keepAwake.ts";
import { createLoginItem } from "../../openbot/loginItem.ts";
import {
  captureScreenRegion,
  clearScreenAskDraft,
  closeScreenAskFloatingReply,
  disposeScreenAsk,
  getScreenAskDraft,
  openScreenAskOverlay,
  publishScreenAskReplies,
  rememberScreenAskDraft,
  type ScreenAskCapturePayload,
  setScreenAskShortcut,
  showScreenAskFloatingReply,
} from "../../openbot/screenAskWindow.ts";
import {
  applySelectionSpeechShortcut,
  disposeSelectionSpeech,
  getSelectionSpeechState,
  readSelectionSpeechConfig,
  type SelectionSpeechTriggerPayload,
  writeSelectionSpeechConfig,
} from "../../openbot/selectionSpeech.ts";
import {
  getWindowAppearanceState,
  installWindowAppearanceListener,
  readWindowAppearancePreference,
  setWindowAppearanceGlass,
  writeWindowAppearancePreference,
} from "../../openbot/windowAppearance.ts";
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
  draft: Schema.optionalKey(Schema.NullOr(Schema.String)),
  bounds: Schema.optionalKey(Schema.NullOr(ScreenAskBoundsSchema)),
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

function makeScreenAskPermissionMissingHandler(
  macPermissions: Option.Option<MacPermissions.MacPermissions["Service"]>,
  getOwner: () => Electron.BrowserWindow | null,
): () => void {
  return () => {
    void Electron.shell
      .openExternal(MAC_PERMISSION_SETTINGS_URLS["screen-recording"])
      .catch(() => undefined);
    if (Option.isSome(macPermissions)) {
      const owner = getOwner();
      Effect.runFork(
        macPermissions.value
          .showHelper("screen-recording", owner && !owner.isDestroyed() ? owner : null)
          .pipe(Effect.ignoreCause),
      );
    }
  };
}

export const screenAskOpenOverlay = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.OPENBOT_SCREEN_ASK_OPEN_OVERLAY_CHANNEL,
  payload: Schema.Void,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.openbot.screenAskOpenOverlay")(function* () {
    const environment = yield* DesktopEnvironment.DesktopEnvironment;
    const macPermissions = yield* Effect.serviceOption(MacPermissions.MacPermissions);
    const windowOption = yield* (yield* ElectronWindow.ElectronWindow).currentMainOrFirst;
    const targetWindow = Option.isSome(windowOption) ? windowOption.value : null;
    const preloadPath = environment.path.join(environment.dirname, "screen-ask-preload.cjs");
    const onPermissionMissing = makeScreenAskPermissionMissingHandler(
      macPermissions,
      () => targetWindow,
    );
    yield* Effect.promise(() =>
      openScreenAskOverlay(
        (payload) => {
          broadcastScreenAskPayload(targetWindow, payload);
        },
        { preloadPath, platform: environment.platform, onPermissionMissing },
      ),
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
    const environment = yield* DesktopEnvironment.DesktopEnvironment;
    const macPermissions = yield* Effect.serviceOption(MacPermissions.MacPermissions);
    const windowOption = yield* (yield* ElectronWindow.ElectronWindow).currentMainOrFirst;
    const targetWindow = Option.isSome(windowOption) ? windowOption.value : null;
    const preloadPath = environment.path.join(environment.dirname, "screen-ask-preload.cjs");
    const onPermissionMissing = makeScreenAskPermissionMissingHandler(
      macPermissions,
      () => targetWindow,
    );
    return setScreenAskShortcut(accelerator, () => {
      void openScreenAskOverlay(
        (payload) => {
          broadcastScreenAskPayload(targetWindow, payload);
        },
        { preloadPath, platform: environment.platform, onPermissionMissing },
      );
    });
  }),
});

export const screenAskCaptureRegion = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.OPENBOT_SCREEN_ASK_CAPTURE_REGION_CHANNEL,
  payload: Schema.UndefinedOr(ScreenAskBoundsSchema),
  result: Schema.NullOr(ScreenAskPayloadSchema),
  handler: Effect.fn("desktop.ipc.openbot.screenAskCaptureRegion")(function* (bounds) {
    const environment = yield* DesktopEnvironment.DesktopEnvironment;
    return yield* Effect.promise(() =>
      captureScreenRegion(bounds, undefined, environment.platform),
    );
  }),
});

export const screenAskRememberDraft = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.OPENBOT_SCREEN_ASK_REMEMBER_DRAFT_CHANNEL,
  payload: DesktopScreenAskDraftSchema,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.openbot.screenAskRememberDraft")(function* (draft) {
    yield* Effect.sync(() => rememberScreenAskDraft(draft));
  }),
});

export const screenAskGetDraft = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.OPENBOT_SCREEN_ASK_GET_DRAFT_CHANNEL,
  payload: Schema.Void,
  result: Schema.NullOr(DesktopScreenAskDraftSchema),
  handler: Effect.fn("desktop.ipc.openbot.screenAskGetDraft")(function* () {
    return yield* Effect.sync(() => getScreenAskDraft());
  }),
});

export const screenAskClearDraft = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.OPENBOT_SCREEN_ASK_CLEAR_DRAFT_CHANNEL,
  payload: Schema.Void,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.openbot.screenAskClearDraft")(function* () {
    yield* Effect.sync(() => clearScreenAskDraft());
  }),
});

export const screenAskShowFloatingReply = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.OPENBOT_SCREEN_ASK_SHOW_FLOATING_REPLY_CHANNEL,
  payload: DesktopScreenAskFloatingReplyInputSchema,
  result: Schema.Boolean,
  handler: Effect.fn("desktop.ipc.openbot.screenAskShowFloatingReply")(function* (input) {
    const environment = yield* DesktopEnvironment.DesktopEnvironment;
    const windowOption = yield* (yield* ElectronWindow.ElectronWindow).currentMainOrFirst;
    const targetWindow = Option.isSome(windowOption) ? windowOption.value : null;
    const preloadPath = environment.path.join(environment.dirname, "screen-ask-preload.cjs");
    return yield* Effect.promise(() =>
      showScreenAskFloatingReply(
        input,
        () => {
          if (targetWindow && !targetWindow.isDestroyed()) {
            if (targetWindow.isMinimized()) targetWindow.restore();
            targetWindow.show();
            targetWindow.focus();
          }
        },
        { preloadPath, platform: environment.platform },
      ),
    );
  }),
});

export const screenAskPublishReplies = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.OPENBOT_SCREEN_ASK_PUBLISH_REPLIES_CHANNEL,
  payload: DesktopScreenAskRepliesUpdateSchema,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.openbot.screenAskPublishReplies")(function* (update) {
    yield* Effect.sync(() => publishScreenAskReplies(update));
  }),
});

export const screenAskCloseFloatingReply = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.OPENBOT_SCREEN_ASK_CLOSE_FLOATING_REPLY_CHANNEL,
  payload: Schema.Void,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.openbot.screenAskCloseFloatingReply")(function* () {
    yield* Effect.sync(() => closeScreenAskFloatingReply());
  }),
});

export const loginItemGet = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.OPENBOT_LOGIN_ITEM_GET_CHANNEL,
  payload: Schema.Void,
  result: DesktopLoginItemStateSchema,
  handler: Effect.fn("desktop.ipc.openbot.loginItemGet")(function* () {
    const environment = yield* DesktopEnvironment.DesktopEnvironment;
    const env = yield* HostProcess.Environment;
    const item = createLoginItem({
      platform: environment.platform,
      isPackaged: environment.isPackaged,
      isDevelopment: environment.isDevelopment,
      appName: environment.displayName,
      env,
    });
    if (!item) return { supported: false, enabled: false };
    const enabled = yield* item.read().pipe(Effect.orElseSucceed(() => false));
    return { supported: true, enabled };
  }),
});

export const loginItemSet = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.OPENBOT_LOGIN_ITEM_SET_CHANNEL,
  payload: Schema.Boolean,
  result: DesktopLoginItemStateSchema,
  handler: Effect.fn("desktop.ipc.openbot.loginItemSet")(function* (enabled) {
    const environment = yield* DesktopEnvironment.DesktopEnvironment;
    const env = yield* HostProcess.Environment;
    const item = createLoginItem({
      platform: environment.platform,
      isPackaged: environment.isPackaged,
      isDevelopment: environment.isDevelopment,
      appName: environment.displayName,
      env,
    });
    if (!item) return { supported: false, enabled: false };
    yield* item.write(enabled).pipe(Effect.ignore);
    const current = yield* item.read().pipe(Effect.orElseSucceed(() => enabled));
    return { supported: true, enabled: current };
  }),
});

export const keepAwakeGet = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.OPENBOT_KEEP_AWAKE_GET_CHANNEL,
  payload: Schema.Void,
  result: DesktopKeepAwakeStateSchema,
  handler: Effect.fn("desktop.ipc.openbot.keepAwakeGet")(function* () {
    return yield* Effect.sync(() => getKeepAwakeState());
  }),
});

export const keepAwakeSet = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.OPENBOT_KEEP_AWAKE_SET_CHANNEL,
  payload: DesktopKeepAwakeChangeSchema,
  result: DesktopKeepAwakeStateSchema,
  handler: Effect.fn("desktop.ipc.openbot.keepAwakeSet")(function* (change) {
    const environment = yield* DesktopEnvironment.DesktopEnvironment;
    const next = applyKeepAwakePreference(change);
    yield* writeKeepAwakePreference(environment.stateDir, {
      enabled: next.enabled,
      onBatteryToo: next.onBatteryToo,
    });
    return next;
  }),
});

export const externalLinkGet = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.OPENBOT_EXTERNAL_LINK_GET_CHANNEL,
  payload: Schema.Void,
  result: DesktopExternalLinkPreferenceSchema,
  handler: Effect.fn("desktop.ipc.openbot.externalLinkGet")(function* () {
    const environment = yield* DesktopEnvironment.DesktopEnvironment;
    const saved = yield* readExternalLinkPreference(environment.stateDir);
    setExternalLinkPreferenceCache(saved);
    return saved;
  }),
});

export const externalLinkSet = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.OPENBOT_EXTERNAL_LINK_SET_CHANNEL,
  payload: DesktopExternalLinkPreferenceSchema,
  result: DesktopExternalLinkPreferenceSchema,
  handler: Effect.fn("desktop.ipc.openbot.externalLinkSet")(function* (preference) {
    const environment = yield* DesktopEnvironment.DesktopEnvironment;
    setExternalLinkPreferenceCache(preference);
    yield* writeExternalLinkPreference(environment.stateDir, preference);
    return preference;
  }),
});

export const externalLinkListBrowsers = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.OPENBOT_EXTERNAL_LINK_LIST_BROWSERS_CHANNEL,
  payload: Schema.Void,
  result: DesktopExternalLinkBrowsersSchema,
  handler: Effect.fn("desktop.ipc.openbot.externalLinkListBrowsers")(function* () {
    const environment = yield* DesktopEnvironment.DesktopEnvironment;
    return yield* listMacBrowsers(environment.platform);
  }),
});

export const externalLinkOpen = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.OPENBOT_EXTERNAL_LINK_OPEN_CHANNEL,
  payload: Schema.Struct({
    url: Schema.String,
    preferChrome: Schema.optionalKey(Schema.Boolean),
  }),
  result: Schema.Boolean,
  handler: Effect.fn("desktop.ipc.openbot.externalLinkOpen")(function* (input) {
    const environment = yield* DesktopEnvironment.DesktopEnvironment;
    const electronShell = yield* ElectronShell.ElectronShell;
    return yield* openExternalWithPreference(input.url, {
      platform: environment.platform,
      preference: getExternalLinkPreferenceCache(),
      openDefaultEffect: (targetUrl) => electronShell.openExternal(targetUrl),
      ...(input.preferChrome !== undefined ? { preferChrome: input.preferChrome } : {}),
    });
  }),
});

export const windowAppearanceGet = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.OPENBOT_WINDOW_APPEARANCE_GET_CHANNEL,
  payload: Schema.Void,
  result: DesktopWindowAppearanceStateSchema,
  handler: Effect.fn("desktop.ipc.openbot.windowAppearanceGet")(function* () {
    const environment = yield* DesktopEnvironment.DesktopEnvironment;
    return yield* Effect.sync(() => getWindowAppearanceState(environment.platform));
  }),
});

export const windowAppearanceSet = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.OPENBOT_WINDOW_APPEARANCE_SET_CHANNEL,
  payload: Schema.Struct({ transparentWindow: Schema.Boolean }),
  result: DesktopWindowAppearanceStateSchema,
  handler: Effect.fn("desktop.ipc.openbot.windowAppearanceSet")(function* (input) {
    const environment = yield* DesktopEnvironment.DesktopEnvironment;
    const windowOption = yield* (yield* ElectronWindow.ElectronWindow).currentMainOrFirst;
    const mainWindow = Option.isSome(windowOption) ? windowOption.value : null;
    const next = setWindowAppearanceGlass(
      input.transparentWindow,
      environment.platform,
      mainWindow,
    );
    yield* writeWindowAppearancePreference(environment.stateDir, {
      transparentWindow: next.transparentWindow,
    });
    return next;
  }),
});

function focusAndRevealMain(targetWindow: Electron.BrowserWindow | null): void {
  const candidates =
    targetWindow && !targetWindow.isDestroyed()
      ? [targetWindow]
      : Electron.BrowserWindow.getAllWindows().filter((win) => !win.isDestroyed());
  const main = candidates[0] ?? null;
  if (!main) return;
  if (main.isMinimized()) main.restore();
  main.show();
  main.focus();
}

export const notificationSend = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.OPENBOT_NOTIFICATION_SEND_CHANNEL,
  payload: DesktopNotificationSendInputSchema,
  result: Schema.Boolean,
  handler: Effect.fn("desktop.ipc.openbot.notificationSend")(function* (input) {
    const windowOption = yield* (yield* ElectronWindow.ElectronWindow).currentMainOrFirst;
    const targetWindow = Option.isSome(windowOption) ? windowOption.value : null;
    return yield* Effect.sync(() =>
      sendDesktopNotification(input, {
        focusWindow: () => focusAndRevealMain(targetWindow),
        onClick: (event) => {
          const candidates =
            targetWindow && !targetWindow.isDestroyed()
              ? [targetWindow]
              : Electron.BrowserWindow.getAllWindows().filter((win) => !win.isDestroyed());
          const main = candidates[0] ?? null;
          if (main && !main.webContents.isDestroyed()) {
            main.webContents.send(IpcChannels.OPENBOT_NOTIFICATION_CLICKED_CHANNEL, event);
          }
        },
      }),
    );
  }),
});

export const notificationSendTest = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.OPENBOT_NOTIFICATION_TEST_CHANNEL,
  payload: Schema.Void,
  result: Schema.Boolean,
  handler: Effect.fn("desktop.ipc.openbot.notificationSendTest")(function* () {
    const environment = yield* DesktopEnvironment.DesktopEnvironment;
    const windowOption = yield* (yield* ElectronWindow.ElectronWindow).currentMainOrFirst;
    const targetWindow = Option.isSome(windowOption) ? windowOption.value : null;
    return yield* Effect.sync(() =>
      sendTestDesktopNotification(environment.displayName, {
        focusWindow: () => focusAndRevealMain(targetWindow),
      }),
    );
  }),
});

export const notificationClearHistory = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.OPENBOT_NOTIFICATION_CLEAR_HISTORY_CHANNEL,
  payload: Schema.Void,
  result: Schema.Boolean,
  handler: Effect.fn("desktop.ipc.openbot.notificationClearHistory")(function* () {
    return yield* Effect.sync(() => forgetRetainedNotifications());
  }),
});

export const notificationOpenSettings = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.OPENBOT_NOTIFICATION_OPEN_SETTINGS_CHANNEL,
  payload: Schema.Void,
  result: Schema.Boolean,
  handler: Effect.fn("desktop.ipc.openbot.notificationOpenSettings")(function* () {
    const environment = yield* DesktopEnvironment.DesktopEnvironment;
    return yield* Effect.promise(() => openNotificationSettings(environment.platform));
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
  stateDir?: string,
) {
  const controller = getOpenBotBrowserWindowController();
  if (stateDir) {
    controller.configurePersistence(stateDir);
  }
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
    const browserController = getOpenBotBrowserWindowController();
    browserController.configurePersistence(environment.stateDir);
    browserController.configurePreload(
      environment.path.join(environment.dirname, "openbot-browser-preload.cjs"),
    );
    const savedSelectionSpeech = yield* readSelectionSpeechConfig(environment.stateDir);
    if (savedSelectionSpeech.enabled && savedSelectionSpeech.accelerator) {
      applySelectionSpeechShortcut(savedSelectionSpeech, platform, (payload) => {
        broadcastSelectionSpeechPayload(null, payload);
      });
    }
    const savedKeepAwake = yield* readKeepAwakePreference(environment.stateDir);
    if (savedKeepAwake.enabled || savedKeepAwake.onBatteryToo) {
      applyKeepAwakePreference(savedKeepAwake);
    }
    const savedExternalLink = yield* readExternalLinkPreference(environment.stateDir);
    setExternalLinkPreferenceCache(savedExternalLink);
    const savedAppearance = yield* readWindowAppearancePreference(environment.stateDir);
    if (platform === "darwin") {
      installWindowAppearanceListener(platform);
      if (savedAppearance.transparentWindow) {
        setWindowAppearanceGlass(true, platform, null);
      }
    }
    yield* Effect.sync(() => {
      Electron.app.once("will-quit", () => {
        disposeOpenBotBrowserWindows();
        disposeScreenAsk();
        disposeSelectionSpeech();
        disposeKeepAwake();
        forgetRetainedNotifications();
        void disposeClientComputerRunner();
      });
    });
  },
);
