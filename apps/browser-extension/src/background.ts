import { ClientBrowserBridge } from "./bridge.ts";
import { ASK_CHOICES, type AskChoice, isBoolean, isDynamicRecord, isString } from "./protocol.ts";
import { removeAllowedSite } from "./storage.ts";

const bridge = new ClientBrowserBridge();
bridge.start();

chrome.runtime.onInstalled.addListener(() => {
  void bridge.refreshTabs().catch(() => undefined);
});

chrome.runtime.onStartup.addListener(() => {
  void bridge.connect().catch(() => undefined);
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!sender.url?.startsWith(chrome.runtime.getURL(""))) return undefined;
  if (!isDynamicRecord(message) || !isString(message.type)) return undefined;

  switch (message.type) {
    case "connect": {
      const serverUrl = isString(message.serverUrl) ? message.serverUrl : undefined;
      const authToken = isString(message.authToken) ? message.authToken : undefined;
      const sharingEnabled = isBoolean(message.sharingEnabled) ? message.sharingEnabled : true;
      void bridge
        .connect({
          ...(serverUrl !== undefined ? { serverUrl } : {}),
          ...(authToken !== undefined ? { authToken } : {}),
          sharingEnabled,
        })
        .then(
          () => sendResponse({ ok: true }),
          (error: unknown) =>
            sendResponse({
              ok: false,
              error: error instanceof Error ? error.message : String(error),
            }),
        );
      return true;
    }
    case "setSharing": {
      if (!isBoolean(message.enabled)) return undefined;
      void bridge.setSharingEnabled(message.enabled).then(
        () => sendResponse({ ok: true }),
        (error: unknown) =>
          sendResponse({
            ok: false,
            error: error instanceof Error ? error.message : String(error),
          }),
      );
      return true;
    }
    case "disconnect": {
      void bridge.disconnect().then(
        () => sendResponse({ ok: true }),
        (error: unknown) =>
          sendResponse({
            ok: false,
            error: error instanceof Error ? error.message : String(error),
          }),
      );
      return true;
    }
    case "refreshTabs": {
      void bridge.refreshTabs().then(
        () => sendResponse({ ok: true }),
        (error: unknown) =>
          sendResponse({
            ok: false,
            error: error instanceof Error ? error.message : String(error),
          }),
      );
      return true;
    }
    case "answerAsk": {
      if (
        !isString(message.id) ||
        !isString(message.choice) ||
        !(ASK_CHOICES as readonly string[]).includes(message.choice)
      ) {
        return undefined;
      }
      bridge.answerAsk(message.id, message.choice as AskChoice);
      sendResponse({ ok: true });
      return undefined;
    }
    case "removeAllowedSite": {
      if (!isString(message.origin)) return undefined;
      void removeAllowedSite(message.origin).then(
        () => sendResponse({ ok: true }),
        (error: unknown) =>
          sendResponse({
            ok: false,
            error: error instanceof Error ? error.message : String(error),
          }),
      );
      return true;
    }
    default:
      return undefined;
  }
});
