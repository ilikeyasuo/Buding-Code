import { contextBridge, ipcRenderer } from "electron";

import {
  OPENBOT_SELECTION_SPEECH_POPUP_ACTION_CHANNEL,
  OPENBOT_SELECTION_SPEECH_POPUP_STATE_CHANNEL,
} from "./ipc/channels.ts";

contextBridge.exposeInMainWorld("__openbotSelectionSpeechPopup", {
  sendAction: (payload: {
    readonly id: number;
    readonly action: "play" | "stop" | "dismiss" | "settings";
  }) => {
    ipcRenderer.send(OPENBOT_SELECTION_SPEECH_POPUP_ACTION_CHANNEL, payload);
  },
  onState: (listener: (state: unknown) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, state: unknown) => {
      listener(state);
    };
    ipcRenderer.on(OPENBOT_SELECTION_SPEECH_POPUP_STATE_CHANNEL, handler);
    return () => {
      ipcRenderer.removeListener(OPENBOT_SELECTION_SPEECH_POPUP_STATE_CHANNEL, handler);
    };
  },
});
