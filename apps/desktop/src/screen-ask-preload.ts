import { contextBridge, ipcRenderer } from "electron";

import {
  OPENBOT_SCREEN_ASK_FLOATING_ACTION_CHANNEL,
  OPENBOT_SCREEN_ASK_FLOATING_REPLIES_CHANNEL,
  OPENBOT_SCREEN_ASK_OVERLAY_ACTION_CHANNEL,
  OPENBOT_SCREEN_ASK_OVERLAY_FREEZE_CHANNEL,
} from "./ipc/channels.ts";

contextBridge.exposeInMainWorld("__screenAskBridge", {
  sendOverlayAction: (action: unknown) => {
    ipcRenderer.send(OPENBOT_SCREEN_ASK_OVERLAY_ACTION_CHANNEL, action);
  },
  onOverlayFreeze: (listener: (dataUrl: string) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, dataUrl: unknown) => {
      if (typeof dataUrl === "string" && dataUrl.length > 0) {
        listener(dataUrl);
      }
    };
    ipcRenderer.on(OPENBOT_SCREEN_ASK_OVERLAY_FREEZE_CHANNEL, handler);
    return () => {
      ipcRenderer.removeListener(OPENBOT_SCREEN_ASK_OVERLAY_FREEZE_CHANNEL, handler);
    };
  },
  sendFloatingAction: (action: "open-chat" | "close") => {
    ipcRenderer.send(OPENBOT_SCREEN_ASK_FLOATING_ACTION_CHANNEL, action);
  },
  onFloatingReplies: (listener: (update: unknown) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, update: unknown) => {
      listener(update);
    };
    ipcRenderer.on(OPENBOT_SCREEN_ASK_FLOATING_REPLIES_CHANNEL, handler);
    return () => {
      ipcRenderer.removeListener(OPENBOT_SCREEN_ASK_FLOATING_REPLIES_CHANNEL, handler);
    };
  },
});
