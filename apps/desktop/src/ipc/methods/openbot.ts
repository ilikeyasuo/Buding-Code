import {
  DesktopExternalLinkBrowserSchema,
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
} from "@t3tools/contracts/ipc";
import {
  OpenBotClientComputerCommand,
  OpenBotClientComputerDisplay,
  OpenBotClientComputerFailureCode,
  OpenBotClientComputerPlatform,
} from "@t3tools/contracts/openbotClientComputer";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Electron from "electron";

import * as DesktopEnvironment from "../../app/DesktopEnvironment.ts";
import * as DesktopWebLinks from "../../app/DesktopWebLinks.ts";
import * as ElectronShell from "../../electron/ElectronShell.ts";
import * as ElectronWindow from "../../electron/ElectronWindow.ts";
import { MAC_PERMISSION_SETTINGS_URLS } from "../../permissions/MacPermission.ts";
import * as MacPermissions from "../../permissions/MacPermissions.ts";
import * as PreviewManager from "../../preview/Manager.ts";
import {
  getActiveBackgroundTray,
  readBackgroundTrayPreference,
  refreshActiveBackgroundTray,
  writeBackgroundTrayPreference,
} from "../../window/BackgroundTray.ts";
import { botPanelsFor } from "../../window/BotPanels.ts";
import * as DesktopWindow from "../../window/DesktopWindow.ts";
import {
  disposeOpenBotBrowserWindows,
  getOpenBotBrowserWindowController,
  type OpenBotBrowserWindowEvent,
} from "../../openbot/browserWindowController.ts";
import {
  cancelClientComputerApproval,
  disposeClientComputerRunner,
  executeClientComputerCommand,
  getClientComputerMachineInfo,
  requestClientComputerApproval,
} from "../../openbot/clientComputerRunner.ts";
import {
  forgetRetainedNotifications,
  openNotificationSettings,
  requestNotificationPermission,
  sendDesktopNotification,
  sendTestDesktopNotification,
} from "../../openbot/desktopNotifications.ts";
import {
  chooseExternalLinkApp,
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
  readScreenAskShortcut,
  rememberScreenAskDraft,
  type ScreenAskCapturePayload,
  setScreenAskShortcut,
  showScreenAskFloatingReply,
  writeScreenAskShortcut,
} from "../../openbot/screenAskWindow.ts";
import {
  applySelectionSpeechShortcut,
  dismissSelectionSpeechPopup,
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
import { sendToWindowWhenReady } from "../../openbot/windowIpcReady.ts";
import * as IpcChannels from "../channels.ts";
import * as DesktopIpc from "../DesktopIpc.ts";
import { resolvePartitionScope } from "./preview.ts";

export { sendToWindowWhenReady };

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

export interface MainWindowResolver {
  readonly getMain: () => Electron.BrowserWindow | null;
  readonly revealOrCreateMain: () => Promise<Electron.BrowserWindow | null>;
}

const makeMainWindowResolver = Effect.gen(function* () {
  const electronWindow = yield* ElectronWindow.ElectronWindow;
  const desktopWindow = yield* Effect.serviceOption(DesktopWindow.DesktopWindow);
  const context = yield* Effect.context<never>();
  const runSync = Effect.runSyncWith(context);
  const runPromise = Effect.runPromiseWith(context);
  const getMain = (): Electron.BrowserWindow | null => {
    try {
      const current = runSync(electronWindow.main);
      if (Option.isSome(current) && !current.value.isDestroyed()) {
        return current.value;
      }
    } catch {
      // Ignore if ElectronWindow lookup fails during shutdown or tests.
    }
    return null;
  };
  const revealOrCreateMain = async (): Promise<Electron.BrowserWindow | null> => {
    const live = getMain();
    if (live) {
      if (live.isMinimized()) live.restore();
      live.show();
      live.focus();
      return live;
    }
    if (Option.isSome(desktopWindow)) {
      try {
        const created = await runPromise(desktopWindow.value.revealOrCreateMain);
        return created && !created.isDestroyed() ? created : null;
      } catch {
        return null;
      }
    }
    return null;
  };
  return { getMain, revealOrCreateMain } satisfies MainWindowResolver;
});

export function broadcastScreenAskPayload(
  resolver: MainWindowResolver,
  payload: ScreenAskCapturePayload,
): void {
  const live = resolver.getMain();
  if (live && !live.isDestroyed() && !live.webContents.isDestroyed()) {
    if (live.isMinimized()) live.restore();
    live.show();
    live.focus();
    sendToWindowWhenReady(live, IpcChannels.OPENBOT_SCREEN_ASK_TRIGGER_CHANNEL, payload);
    return;
  }
  void resolver
    .revealOrCreateMain()
    .then((created) => {
      sendToWindowWhenReady(created, IpcChannels.OPENBOT_SCREEN_ASK_TRIGGER_CHANNEL, payload);
    })
    .catch(() => undefined);
}

export const clientComputerExecute = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.OPENBOT_CLIENT_COMPUTER_EXECUTE_CHANNEL,
  payload: OpenBotClientComputerCommand,
  result: ClientComputerExecuteResultSchema,
  handler: Effect.fn("desktop.ipc.openbot.clientComputerExecute")(function* (command) {
    const platform = yield* HostProcess.Platform;
    const arch = yield* HostProcess.Architecture;
    const env = yield* HostProcess.Environment;
    return yield* Effect.promise(() =>
      executeClientComputerCommand(command, { platform, arch, env }),
    );
  }),
});

export const clientComputerApprove = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.OPENBOT_CLIENT_COMPUTER_APPROVE_CHANNEL,
  payload: Schema.Struct({
    requestId: Schema.optionalKey(Schema.String),
    agentName: Schema.String,
    serverName: Schema.String,
    serverDisplayName: Schema.optionalKey(Schema.String),
    timeoutMs: Schema.optionalKey(Schema.Number),
    command: OpenBotClientComputerCommand,
  }),
  result: Schema.Literals(["deny", "allow", "always"]),
  handler: Effect.fn("desktop.ipc.openbot.clientComputerApprove")(function* (input) {
    const mainResolver = yield* makeMainWindowResolver;
    return yield* Effect.promise(() =>
      requestClientComputerApproval(input, {
        targetWindow: mainResolver.getMain(),
      }),
    );
  }),
});

export const clientComputerCancelApproval = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.OPENBOT_CLIENT_COMPUTER_CANCEL_APPROVAL_CHANNEL,
  payload: Schema.NullOr(Schema.String),
  result: Schema.Boolean,
  handler: Effect.fn("desktop.ipc.openbot.clientComputerCancelApproval")(function* (requestId) {
    return yield* Effect.sync(() => cancelClientComputerApproval(requestId));
  }),
});

export const webLinkCallbacksSetReady = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.OPENBOT_WEB_LINK_CALLBACKS_READY_CHANNEL,
  payload: Schema.Boolean,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.openbot.webLinkCallbacksSetReady")(function* (ready) {
    const webLinks = yield* Effect.serviceOption(DesktopWebLinks.DesktopWebLinks);
    if (Option.isSome(webLinks)) {
      yield* webLinks.value.setCallbacksReady(ready);
    }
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
    const mainResolver = yield* makeMainWindowResolver;
    const preloadPath = environment.path.join(environment.dirname, "screen-ask-preload.cjs");
    const onPermissionMissing = makeScreenAskPermissionMissingHandler(
      macPermissions,
      mainResolver.getMain,
    );
    yield* Effect.promise(() =>
      openScreenAskOverlay(
        (payload) => {
          broadcastScreenAskPayload(mainResolver, payload);
        },
        {
          preloadPath,
          platform: environment.platform,
          appId: environment.appUserModelId,
          onPermissionMissing,
        },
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
    const mainResolver = yield* makeMainWindowResolver;
    const preloadPath = environment.path.join(environment.dirname, "screen-ask-preload.cjs");
    const onPermissionMissing = makeScreenAskPermissionMissingHandler(
      macPermissions,
      mainResolver.getMain,
    );
    const result = setScreenAskShortcut(
      accelerator,
      () => {
        void openScreenAskOverlay(
          (payload) => {
            broadcastScreenAskPayload(mainResolver, payload);
          },
          {
            preloadPath,
            platform: environment.platform,
            appId: environment.appUserModelId,
            onPermissionMissing,
          },
        );
      },
      { platform: environment.platform, stateDir: environment.stateDir },
    );
    yield* writeScreenAskShortcut(environment.stateDir, result.accelerator);
    refreshActiveBackgroundTray();
    return result;
  }),
});

export const screenAskCaptureRegion = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.OPENBOT_SCREEN_ASK_CAPTURE_REGION_CHANNEL,
  payload: Schema.UndefinedOr(ScreenAskBoundsSchema),
  result: Schema.NullOr(ScreenAskPayloadSchema),
  handler: Effect.fn("desktop.ipc.openbot.screenAskCaptureRegion")(function* (bounds) {
    const environment = yield* DesktopEnvironment.DesktopEnvironment;
    return yield* Effect.promise(() =>
      captureScreenRegion(bounds, undefined, environment.platform, environment.appUserModelId),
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
    const mainResolver = yield* makeMainWindowResolver;
    const preloadPath = environment.path.join(environment.dirname, "screen-ask-preload.cjs");
    const main = mainResolver.getMain();
    const agentDockActive = main !== null && (botPanelsFor(main)?.hasLivePanels(["dock"]) ?? false);
    return yield* Effect.promise(() =>
      showScreenAskFloatingReply(
        input,
        () => {
          focusAndRevealMain(mainResolver);
        },
        {
          preloadPath,
          platform: environment.platform,
          preferAgentDock: agentDockActive,
          onRouteToAgentDock: () => {
            const liveMain = mainResolver.getMain();
            if (liveMain && !liveMain.isDestroyed() && !liveMain.webContents.isDestroyed()) {
              liveMain.webContents.send(IpcChannels.OPENBOT_SCREEN_ASK_ROUTE_TO_DOCK_CHANNEL, {
                serverId: input.serverId,
                agentId: input.agentId,
                messageId: input.messageId,
                title: input.title,
              });
            }
          },
        },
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

export const externalLinkChooseApp = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.OPENBOT_EXTERNAL_LINK_CHOOSE_APP_CHANNEL,
  payload: Schema.Void,
  result: Schema.NullOr(DesktopExternalLinkBrowserSchema),
  handler: Effect.fn("desktop.ipc.openbot.externalLinkChooseApp")(function* () {
    const environment = yield* DesktopEnvironment.DesktopEnvironment;
    const mainResolver = yield* makeMainWindowResolver;
    return yield* Effect.promise(() =>
      chooseExternalLinkApp({
        platform: environment.platform,
        parentWindow: mainResolver.getMain(),
      }),
    );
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
    const mainResolver = yield* makeMainWindowResolver;
    return yield* openExternalWithPreference(input.url, {
      platform: environment.platform,
      preference: getExternalLinkPreferenceCache(),
      openDefaultEffect: (targetUrl) => electronShell.openExternal(targetUrl),
      onFallback: (fallback) => {
        const liveMain = mainResolver.getMain();
        if (liveMain && !liveMain.isDestroyed() && !liveMain.webContents.isDestroyed()) {
          liveMain.webContents.send(IpcChannels.OPENBOT_EXTERNAL_LINK_FALLBACK_CHANNEL, fallback);
        }
      },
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
    const mainResolver = yield* makeMainWindowResolver;
    const next = setWindowAppearanceGlass(
      input.transparentWindow,
      environment.platform,
      mainResolver.getMain(),
    );
    yield* writeWindowAppearancePreference(environment.stateDir, {
      transparentWindow: next.transparentWindow,
    });
    return next;
  }),
});

export function focusAndRevealMain(resolver: MainWindowResolver): void {
  const live = resolver.getMain();
  if (live && !live.isDestroyed()) {
    if (live.isMinimized()) live.restore();
    live.show();
    live.focus();
    return;
  }
  void resolver.revealOrCreateMain().catch(() => undefined);
}

export const notificationSend = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.OPENBOT_NOTIFICATION_SEND_CHANNEL,
  payload: DesktopNotificationSendInputSchema,
  result: Schema.Boolean,
  handler: Effect.fn("desktop.ipc.openbot.notificationSend")(function* (input) {
    const mainResolver = yield* makeMainWindowResolver;
    return yield* Effect.sync(() =>
      sendDesktopNotification(input, {
        focusWindow: () => focusAndRevealMain(mainResolver),
        onClick: (event) => {
          const live = mainResolver.getMain();
          if (live && !live.isDestroyed() && !live.webContents.isDestroyed()) {
            sendToWindowWhenReady(live, IpcChannels.OPENBOT_NOTIFICATION_CLICKED_CHANNEL, event);
            return;
          }
          void mainResolver
            .revealOrCreateMain()
            .then((created) => {
              sendToWindowWhenReady(
                created,
                IpcChannels.OPENBOT_NOTIFICATION_CLICKED_CHANNEL,
                event,
              );
            })
            .catch(() => undefined);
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
    const mainResolver = yield* makeMainWindowResolver;
    return yield* Effect.sync(() =>
      sendTestDesktopNotification(environment.displayName, {
        focusWindow: () => focusAndRevealMain(mainResolver),
      }),
    );
  }),
});

export const notificationClearHistory = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.OPENBOT_NOTIFICATION_CLEAR_HISTORY_CHANNEL,
  payload: Schema.Void,
  result: Schema.Boolean,
  handler: Effect.fn("desktop.ipc.openbot.notificationClearHistory")(function* () {
    const environment = yield* DesktopEnvironment.DesktopEnvironment;
    return yield* Effect.sync(() =>
      forgetRetainedNotifications({
        platform: environment.platform,
        appUserModelId: environment.appUserModelId,
      }),
    );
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

export function broadcastSelectionSpeechPayload(
  resolver: MainWindowResolver,
  payload: SelectionSpeechTriggerPayload,
): boolean {
  const main = resolver.getMain();
  return sendToWindowWhenReady(main, IpcChannels.OPENBOT_SELECTION_SPEECH_TRIGGER_CHANNEL, payload);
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
    const mainResolver = yield* makeMainWindowResolver;
    const preloadPath = environment.path.join(
      environment.dirname,
      "selection-speech-popup-preload.cjs",
    );
    const state = applySelectionSpeechShortcut(
      config,
      platform,
      (payload) => broadcastSelectionSpeechPayload(mainResolver, payload),
      {
        stateDir: environment.stateDir,
        preloadPath,
        onPopupAction: (action) => {
          sendToWindowWhenReady(
            mainResolver.getMain(),
            IpcChannels.OPENBOT_SELECTION_SPEECH_POPUP_ACTION_CHANNEL,
            { action },
          );
        },
      },
    );
    yield* writeSelectionSpeechConfig(environment.stateDir, {
      enabled: state.enabled,
      accelerator: state.accelerator,
    });
    return state;
  }),
});

export const selectionSpeechNotifyFinished = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.OPENBOT_SELECTION_SPEECH_NOTIFY_FINISHED_CHANNEL,
  payload: Schema.Void,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.openbot.selectionSpeechNotifyFinished")(function* () {
    yield* Effect.sync(() => dismissSelectionSpeechPopup());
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
  environmentId: Schema.optionalKey(Schema.NullOr(Schema.String)),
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
  environmentId: Schema.NullOr(Schema.String),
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

export function broadcastBrowserWindowEvent(
  resolver: MainWindowResolver,
  event: OpenBotBrowserWindowEvent,
): void {
  const main = resolver.getMain();
  if (!main || main.isDestroyed() || main.webContents.isDestroyed()) return;
  main.webContents.send(IpcChannels.OPENBOT_BROWSER_WINDOW_EVENT_CHANNEL, event);
}

const previewPartitionCache = new Map<string, string>();
let cachedDefaultEnvironmentId: string | null = null;

function normalizeBrowserProfileId(profileId: string | null | undefined): string | undefined {
  const trimmed = profileId?.trim();
  if (!trimmed || trimmed === "shared") return undefined;
  return trimmed;
}

function previewPartitionCacheKey(environmentId: string, profileId: string | undefined): string {
  return `${environmentId}\0${profileId ?? ""}`;
}

const resolveDefaultEnvironmentId = Effect.fn("desktop.ipc.openbot.resolveDefaultEnvironmentId")(
  function* () {
    if (cachedDefaultEnvironmentId) return cachedDefaultEnvironmentId;
    const environment = yield* Effect.serviceOption(DesktopEnvironment.DesktopEnvironment);
    const fileSystem = yield* Effect.serviceOption(FileSystem.FileSystem);
    if (Option.isSome(environment) && Option.isSome(fileSystem)) {
      const hostEnvId = yield* fileSystem.value
        .readFileString(environment.value.path.join(environment.value.stateDir, "environment-id"))
        .pipe(
          Effect.map((raw) => raw.trim()),
          Effect.orElseSucceed(() => ""),
        );
      if (hostEnvId) {
        cachedDefaultEnvironmentId = hostEnvId;
        return hostEnvId;
      }
    }
    return "shared";
  },
);

const resolveAndCachePreviewPartition = Effect.fn(
  "desktop.ipc.openbot.resolveAndCachePreviewPartition",
)(function* (environmentId: string | null | undefined, profileId: string | null | undefined) {
  const resolvedEnvId = environmentId?.trim() || (yield* resolveDefaultEnvironmentId());
  const normalizedProfileId = normalizeBrowserProfileId(profileId);
  const cacheKey = previewPartitionCacheKey(resolvedEnvId, normalizedProfileId);
  const cached = previewPartitionCache.get(cacheKey);
  if (cached) return cached;
  const previewManager = yield* Effect.serviceOption(PreviewManager.PreviewManager);
  if (Option.isNone(previewManager)) return null;
  const { scope, persistent, namespace } = resolvePartitionScope(
    resolvedEnvId,
    normalizedProfileId,
  );
  // Ensure BrowserSession creates and configures UA/permission/certificate handlers before attaching.
  yield* previewManager.value.getBrowserSession(scope, persistent, namespace).pipe(Effect.ignore);
  const resolved = yield* previewManager.value
    .getBrowserPartition(scope, persistent, namespace)
    .pipe(Effect.orElseSucceed(() => null));
  if (resolved) {
    previewPartitionCache.set(cacheKey, resolved);
  }
  return resolved;
});

function attachBrowserControllerToMain(
  resolver: MainWindowResolver,
  platform: NodeJS.Platform,
  stateDir?: string,
) {
  const controller = getOpenBotBrowserWindowController();
  if (stateDir) {
    controller.configurePersistence(stateDir);
  }
  controller.configurePreviewPartitionResolver((profileId, environmentId) => {
    const resolvedEnvId = environmentId?.trim() || cachedDefaultEnvironmentId || "shared";
    const normalizedProfileId = normalizeBrowserProfileId(profileId);
    return (
      previewPartitionCache.get(previewPartitionCacheKey(resolvedEnvId, normalizedProfileId)) ??
      null
    );
  });
  controller.attachMainWindow(resolver.getMain(), platform, (event) => {
    broadcastBrowserWindowEvent(resolver, event);
  });
  return controller;
}

export const browserPipOpen = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.OPENBOT_BROWSER_PIP_OPEN_CHANNEL,
  payload: BrowserSessionDescriptorSchema,
  result: BrowserWindowStateSchema,
  handler: Effect.fn("desktop.ipc.openbot.browserPipOpen")(function* (descriptor) {
    const platform = yield* HostProcess.Platform;
    const mainResolver = yield* makeMainWindowResolver;
    yield* resolveAndCachePreviewPartition(descriptor.environmentId, descriptor.profileId);
    const controller = attachBrowserControllerToMain(mainResolver, platform);
    return controller.openPip(descriptor);
  }),
});

export const browserPipDock = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.OPENBOT_BROWSER_PIP_DOCK_CHANNEL,
  payload: Schema.Void,
  result: BrowserWindowStateSchema,
  handler: Effect.fn("desktop.ipc.openbot.browserPipDock")(function* () {
    const platform = yield* HostProcess.Platform;
    const mainResolver = yield* makeMainWindowResolver;
    const controller = attachBrowserControllerToMain(mainResolver, platform);
    return controller.dockPip();
  }),
});

export const browserPipClose = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.OPENBOT_BROWSER_PIP_CLOSE_CHANNEL,
  payload: Schema.Void,
  result: BrowserWindowStateSchema,
  handler: Effect.fn("desktop.ipc.openbot.browserPipClose")(function* () {
    const platform = yield* HostProcess.Platform;
    const mainResolver = yield* makeMainWindowResolver;
    const controller = attachBrowserControllerToMain(mainResolver, platform);
    return controller.closePip();
  }),
});

export const browserWindowOpen = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.OPENBOT_BROWSER_WINDOW_OPEN_CHANNEL,
  payload: BrowserSessionDescriptorSchema,
  result: BrowserWindowStateSchema,
  handler: Effect.fn("desktop.ipc.openbot.browserWindowOpen")(function* (descriptor) {
    const platform = yield* HostProcess.Platform;
    const mainResolver = yield* makeMainWindowResolver;
    yield* resolveAndCachePreviewPartition(descriptor.environmentId, descriptor.profileId);
    const controller = attachBrowserControllerToMain(mainResolver, platform);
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
    const mainResolver = yield* makeMainWindowResolver;
    const controller = attachBrowserControllerToMain(mainResolver, platform);
    return controller.closeDetachedWindow();
  }),
});

export const browserWindowNavigate = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.OPENBOT_BROWSER_WINDOW_NAVIGATE_CHANNEL,
  payload: Schema.String,
  result: BrowserWindowStateSchema,
  handler: Effect.fn("desktop.ipc.openbot.browserWindowNavigate")(function* (url) {
    const platform = yield* HostProcess.Platform;
    const mainResolver = yield* makeMainWindowResolver;
    const controller = attachBrowserControllerToMain(mainResolver, platform);
    return controller.navigate(url);
  }),
});

export const browserWindowUpdate = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.OPENBOT_BROWSER_WINDOW_UPDATE_CHANNEL,
  payload: BrowserSessionDescriptorSchema,
  result: BrowserWindowStateSchema,
  handler: Effect.fn("desktop.ipc.openbot.browserWindowUpdate")(function* (descriptor) {
    const platform = yield* HostProcess.Platform;
    const mainResolver = yield* makeMainWindowResolver;
    const currentState = getOpenBotBrowserWindowController().getState();
    const effectiveEnvironmentId =
      descriptor.environmentId !== undefined
        ? descriptor.environmentId
        : currentState.environmentId;
    const effectiveProfileId =
      descriptor.profileId !== undefined ? descriptor.profileId : currentState.profileId;
    if (descriptor.profileId !== undefined || descriptor.environmentId !== undefined) {
      yield* resolveAndCachePreviewPartition(effectiveEnvironmentId, effectiveProfileId);
    }
    const controller = attachBrowserControllerToMain(mainResolver, platform);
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

const ComputerUsePermissionIdSchema = Schema.Literals(["screen-recording", "accessibility"]);

const ComputerUsePermissionAppSchema = Schema.NullOr(
  Schema.Struct({
    name: Schema.String,
    iconDataUrl: Schema.NullOr(Schema.String),
  }),
);

export const computerUsePermissionHelpShow = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.OPENBOT_COMPUTER_USE_PERMISSION_HELP_SHOW_CHANNEL,
  payload: Schema.Struct({
    permission: ComputerUsePermissionIdSchema,
    source: Schema.optional(
      Schema.Union([
        Schema.Literal("screen-ask"),
        Schema.Struct({ sunshineAppPath: Schema.String }),
      ]),
    ),
  }),
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.openbot.computerUsePermissionHelpShow")(function* (input) {
    const macPermissions = yield* Effect.serviceOption(MacPermissions.MacPermissions);
    if (Option.isSome(macPermissions)) {
      yield* macPermissions.value.showComputerUseHelp(input.permission, input.source);
    }
  }),
});

export const computerUsePermissionAppGet = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.OPENBOT_COMPUTER_USE_PERMISSION_APP_GET_CHANNEL,
  payload: Schema.Void,
  result: ComputerUsePermissionAppSchema,
  handler: Effect.fn("desktop.ipc.openbot.computerUsePermissionAppGet")(function* (_input, event) {
    const macPermissions = yield* Effect.serviceOption(MacPermissions.MacPermissions);
    if (Option.isNone(macPermissions)) return null;
    return yield* macPermissions.value.getComputerUsePermissionApp(event?.sender.id);
  }),
});

export const computerUsePermissionAppReveal = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.OPENBOT_COMPUTER_USE_PERMISSION_APP_REVEAL_CHANNEL,
  payload: Schema.Void,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.openbot.computerUsePermissionAppReveal")(
    function* (_input, event) {
      const macPermissions = yield* Effect.serviceOption(MacPermissions.MacPermissions);
      if (Option.isSome(macPermissions)) {
        yield* macPermissions.value.revealComputerUsePermissionApp(event?.sender.id);
      }
    },
  ),
});

export const computerUsePermissionAppDrag = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.OPENBOT_COMPUTER_USE_PERMISSION_APP_DRAG_CHANNEL,
  payload: Schema.Void,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.openbot.computerUsePermissionAppDrag")(function* (_input, event) {
    const macPermissions = yield* Effect.serviceOption(MacPermissions.MacPermissions);
    if (Option.isNone(macPermissions) || !event) return;
    const contents = Electron.webContents.fromId(event.sender.id);
    if (!contents || contents.isDestroyed()) return;
    yield* macPermissions.value.startComputerUsePermissionAppDrag(contents);
  }),
});

export const computerUsePermissionGuideVisible = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.OPENBOT_COMPUTER_USE_PERMISSION_GUIDE_VISIBLE_CHANNEL,
  payload: Schema.Struct({ visible: Schema.Boolean }),
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.openbot.computerUsePermissionGuideVisible")(function* (input) {
    const macPermissions = yield* Effect.serviceOption(MacPermissions.MacPermissions);
    if (Option.isSome(macPermissions)) {
      yield* macPermissions.value.setComputerUsePermissionGuideVisible(input.visible);
    }
  }),
});

export const installOpenBotDesktopCleanup = Effect.fn("desktop.ipc.openbot.installCleanup")(
  function* () {
    const environment = yield* DesktopEnvironment.DesktopEnvironment;
    const platform = yield* HostProcess.Platform;
    const env = yield* HostProcess.Environment;
    const macPermissions = yield* Effect.serviceOption(MacPermissions.MacPermissions);
    const mainResolver = yield* makeMainWindowResolver;

    const browserController = getOpenBotBrowserWindowController();
    browserController.configurePersistence(environment.stateDir);
    browserController.configurePreload(
      environment.path.join(environment.dirname, "openbot-browser-preload.cjs"),
    );
    browserController.configurePagePreload(
      environment.path.join(environment.dirname, "openbot-browser-page-preload.cjs"),
    );
    yield* resolveAndCachePreviewPartition(null, null);
    browserController.configurePreviewPartitionResolver((profileId, environmentId) => {
      const resolvedEnvId = environmentId?.trim() || cachedDefaultEnvironmentId || "shared";
      const normalizedProfileId = normalizeBrowserProfileId(profileId);
      return (
        previewPartitionCache.get(previewPartitionCacheKey(resolvedEnvId, normalizedProfileId)) ??
        null
      );
    });

    const screenAskPreloadPath = environment.path.join(
      environment.dirname,
      "screen-ask-preload.cjs",
    );
    const onScreenAskPermissionMissing = makeScreenAskPermissionMissingHandler(
      macPermissions,
      mainResolver.getMain,
    );
    const savedScreenAskShortcut = yield* readScreenAskShortcut(environment.stateDir);
    if (savedScreenAskShortcut) {
      setScreenAskShortcut(
        savedScreenAskShortcut,
        () => {
          void openScreenAskOverlay(
            (payload) => {
              broadcastScreenAskPayload(mainResolver, payload);
            },
            {
              preloadPath: screenAskPreloadPath,
              platform: environment.platform,
              appId: environment.appUserModelId,
              onPermissionMissing: onScreenAskPermissionMissing,
            },
          );
        },
        { platform: environment.platform, stateDir: environment.stateDir },
      );
      refreshActiveBackgroundTray();
    }

    const savedSelectionSpeech = yield* readSelectionSpeechConfig(environment.stateDir);
    if (savedSelectionSpeech.enabled && savedSelectionSpeech.accelerator) {
      const selectionSpeechPreloadPath = environment.path.join(
        environment.dirname,
        "selection-speech-popup-preload.cjs",
      );
      applySelectionSpeechShortcut(
        savedSelectionSpeech,
        platform,
        (payload) => broadcastSelectionSpeechPayload(mainResolver, payload),
        {
          stateDir: environment.stateDir,
          preloadPath: selectionSpeechPreloadPath,
          onPopupAction: (action) => {
            sendToWindowWhenReady(
              mainResolver.getMain(),
              IpcChannels.OPENBOT_SELECTION_SPEECH_POPUP_ACTION_CHANNEL,
              { action },
            );
          },
        },
      );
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
        setWindowAppearanceGlass(true, platform, mainResolver.getMain());
      }
      yield* requestNotificationPermission({
        platform,
        stateDir: environment.stateDir,
        appName: environment.displayName,
        focusWindow: () => focusAndRevealMain(mainResolver),
      }).pipe(Effect.forkScoped);
    }
    if (platform === "linux" && environment.isPackaged) {
      const loginItem = createLoginItem({
        platform,
        isPackaged: environment.isPackaged,
        isDevelopment: environment.isDevelopment,
        appName: environment.displayName,
        env,
      });
      if (loginItem) {
        yield* loginItem.refresh().pipe(Effect.ignore);
      }
    }
    yield* Effect.sync(() => {
      Electron.app.once("will-quit", () => {
        disposeOpenBotBrowserWindows();
        disposeScreenAsk();
        disposeSelectionSpeech();
        disposeKeepAwake();
        forgetRetainedNotifications({
          platform: environment.platform,
          appUserModelId: environment.appUserModelId,
        });
        void disposeClientComputerRunner();
      });
    });
  },
);
