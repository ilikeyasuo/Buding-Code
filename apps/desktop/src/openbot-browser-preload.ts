import { contextBridge, ipcRenderer } from "electron";

import {
  OPENBOT_BROWSER_CHROME_ACTION_CHANNEL,
  OPENBOT_BROWSER_CHROME_STATE_CHANNEL,
} from "./ipc/channels.ts";

contextBridge.exposeInMainWorld("__openbotBrowserBridge", {
  sendChromeAction: (action: string, value?: string) => {
    ipcRenderer.send(OPENBOT_BROWSER_CHROME_ACTION_CHANNEL, {
      action,
      ...(typeof value === "string" ? { value } : {}),
    });
  },
  onChromeState: (listener: (state: unknown) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, state: unknown) => {
      listener(state);
    };
    ipcRenderer.on(OPENBOT_BROWSER_CHROME_STATE_CHANNEL, handler);
    return () => {
      ipcRenderer.removeListener(OPENBOT_BROWSER_CHROME_STATE_CHANNEL, handler);
    };
  },
});
