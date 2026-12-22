import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as DesktopWindow from "../window/DesktopWindow.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import { WEB_LINK_OPEN_CHANNEL } from "../ipc/channels.ts";
import { isImmediateOpenBotCallbackDeepLink } from "../openbot/deepLinkRouter.ts";

export const isWebLink = (value: string) => {
  if (!URL.canParse(value)) return false;
  const { protocol } = new URL(value);
  return protocol === "http:" || protocol === "https:";
};

export const isWebPageFile = (path: string) => /\.x?html?$/i.test(path);

export class DesktopWebLinks extends Context.Service<
  DesktopWebLinks,
  {
    readonly receive: (url: string) => Effect.Effect<void>;
    readonly setRendererReady: (ready: boolean) => Effect.Effect<void>;
    readonly setCallbacksReady: (ready: boolean) => Effect.Effect<void>;
  }
>()("@t3tools/desktop/app/DesktopWebLinks") {}

const make = Effect.gen(function* () {
  const electronWindow = yield* ElectronWindow.ElectronWindow;
  const desktopWindow = yield* DesktopWindow.DesktopWindow;
  const pending: Array<string> = [];
  const pendingCallbacks: Array<string> = [];
  let listening: Electron.WebContents | null = null;
  let detachListening: (() => void) | null = null;
  let callbacksListening: Electron.WebContents | null = null;
  let detachCallbacksListening: (() => void) | null = null;
  let rendererHasListened = false;

  const stopListening = () => {
    detachListening?.();
    detachListening = null;
    listening = null;
  };

  const stopCallbacksListening = () => {
    detachCallbacksListening?.();
    detachCallbacksListening = null;
    callbacksListening = null;
  };

  const flush = Effect.gen(function* () {
    if (listening === null || pending.length === 0) return;
    const window = yield* electronWindow.currentMainOrFirst;
    if (Option.isNone(window) || window.value.webContents !== listening) return;
    if (listening.isDestroyed()) {
      stopListening();
      return;
    }
    for (const url of pending.splice(0)) listening.send(WEB_LINK_OPEN_CHANNEL, url);
    yield* desktopWindow.activate.pipe(Effect.ignore);
  });

  const flushCallbacks = Effect.gen(function* () {
    const target = callbacksListening ?? listening;
    if (target === null || pendingCallbacks.length === 0) return;
    const window = yield* electronWindow.currentMainOrFirst;
    if (Option.isNone(window) || window.value.webContents !== target) return;
    if (target.isDestroyed()) {
      if (target === callbacksListening) stopCallbacksListening();
      if (target === listening) stopListening();
      return;
    }
    for (const url of pendingCallbacks.splice(0)) target.send(WEB_LINK_OPEN_CHANNEL, url);
    yield* desktopWindow.activate.pipe(Effect.ignore);
  });

  const startListening = Effect.gen(function* () {
    const window = yield* electronWindow.currentMainOrFirst;
    if (Option.isNone(window) || window.value.webContents.isDestroyed()) return;
    const webContents = window.value.webContents;
    if (listening === webContents) return;
    stopListening();
    listening = webContents;
    rendererHasListened = true;
    const onNavigation = (
      event: Electron.Event<Electron.WebContentsDidStartNavigationEventParams>,
    ) => {
      if (event.isMainFrame && !event.isSameDocument) stopListening();
    };
    webContents.on("did-start-navigation", onNavigation);
    webContents.on("render-process-gone", stopListening);
    webContents.once("destroyed", stopListening);
    detachListening = () => {
      webContents.removeListener("did-start-navigation", onNavigation);
      webContents.removeListener("render-process-gone", stopListening);
      webContents.removeListener("destroyed", stopListening);
    };
  });

  const startCallbacksListening = Effect.gen(function* () {
    const window = yield* electronWindow.currentMainOrFirst;
    if (Option.isNone(window) || window.value.webContents.isDestroyed()) return;
    const webContents = window.value.webContents;
    if (callbacksListening === webContents) return;
    stopCallbacksListening();
    callbacksListening = webContents;
    rendererHasListened = true;
    const onNavigation = (
      event: Electron.Event<Electron.WebContentsDidStartNavigationEventParams>,
    ) => {
      if (event.isMainFrame && !event.isSameDocument) stopCallbacksListening();
    };
    webContents.on("did-start-navigation", onNavigation);
    webContents.on("render-process-gone", stopCallbacksListening);
    webContents.once("destroyed", stopCallbacksListening);
    detachCallbacksListening = () => {
      webContents.removeListener("did-start-navigation", onNavigation);
      webContents.removeListener("render-process-gone", stopCallbacksListening);
      webContents.removeListener("destroyed", stopCallbacksListening);
    };
  });

  return DesktopWebLinks.of({
    receive: Effect.fn("DesktopWebLinks.receive")(function* (url) {
      // OAuth and signing callbacks queue separately and flush as soon as the renderer's
      // lightweight callback listener mounts, without waiting for full workspace readiness
      // and without dropping callbacks arriving during cold start or reload.
      if (isImmediateOpenBotCallbackDeepLink(url)) {
        pendingCallbacks.push(url);
        yield* flushCallbacks;
        if (!rendererHasListened || Option.isSome(yield* electronWindow.main)) return;
        yield* desktopWindow.activate.pipe(Effect.ignore);
        return;
      }
      pending.push(url);
      yield* flush;
      if (!rendererHasListened || Option.isSome(yield* electronWindow.main)) return;
      // macOS fires `activate` only on reopen, not when a link opens the app.
      yield* desktopWindow.activate.pipe(Effect.ignore);
    }),
    setRendererReady: Effect.fn("DesktopWebLinks.setRendererReady")(
      function (ready) {
        return ready ? startListening : Effect.sync(stopListening);
      },
      Effect.andThen(flush),
      Effect.andThen(flushCallbacks),
    ),
    setCallbacksReady: Effect.fn("DesktopWebLinks.setCallbacksReady")(function (ready) {
      return ready ? startCallbacksListening : Effect.sync(stopCallbacksListening);
    }, Effect.andThen(flushCallbacks)),
  });
});

export const layer = Layer.effect(DesktopWebLinks, make);
