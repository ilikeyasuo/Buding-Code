import type * as Electron from "electron";

const pendingWindowMessages = new WeakMap<
  Electron.WebContents,
  Array<{ readonly channel: string; readonly payload: unknown }>
>();

/**
 * Sends an IPC payload to a BrowserWindow, queuing until `did-finish-load` when the window was
 * freshly created or is still loading its initial document so events are never silently dropped.
 */
export function sendToWindowWhenReady(
  window: Electron.BrowserWindow | null | undefined,
  channel: string,
  payload: unknown,
): boolean {
  if (!window || window.isDestroyed()) return false;
  const wc = window.webContents;
  if (!wc || wc.isDestroyed()) return false;
  const loading =
    (typeof wc.isLoading === "function" && wc.isLoading()) ||
    (typeof wc.getURL === "function" && wc.getURL() === "");
  if (!loading || typeof wc.once !== "function") {
    wc.send(channel, payload);
    return true;
  }
  let queue = pendingWindowMessages.get(wc);
  if (!queue) {
    queue = [];
    pendingWindowMessages.set(wc, queue);
    const flush = () => {
      const queued = pendingWindowMessages.get(wc);
      pendingWindowMessages.delete(wc);
      if (!queued || wc.isDestroyed()) return;
      for (const item of queued) {
        wc.send(item.channel, item.payload);
      }
    };
    const cleanup = () => {
      pendingWindowMessages.delete(wc);
    };
    wc.once("did-finish-load", flush);
    wc.once("destroyed", cleanup);
  }
  queue.push({ channel, payload });
  return true;
}
