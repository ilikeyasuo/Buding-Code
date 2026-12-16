export { RemoteDesktopManager } from "./src/main/remote-desktop-manager";
export {
  RemoteRuntimeStartError,
  SunshineApiError,
  SunshineMoonlightRuntime,
  type MoonlightWebRtcPortRange,
  type RemoteRuntimeSpawn,
  type RemoteRuntimeStartStage,
  type SunshineMoonlightRuntimeState,
} from "./src/main/sunshine-moonlight-runtime";
export { remoteDesktopKeyboardScript } from "./src/main/remote-desktop-keyboard";
export { remoteDesktopPasteScript } from "./src/main/remote-desktop-paste";
export {
  decodeRemoteDesktopSignalBinary,
  decodeRemoteDesktopSignalControl,
  encodeRemoteDesktopSignalBinary,
  encodeRemoteDesktopSignalControl,
} from "./src/main/remote-desktop-signal";
export { remoteDesktopStreamWatchScript } from "./src/main/remote-desktop-stream-watch";
export {
  RemoteDesktopOperationError,
  desktopCall,
  desktopFailure,
  desktopSync,
} from "./src/main/remote-desktop-effects";
export {
  displayMacosVersion,
  isMacosOlderThan,
  readRuntimeMinimumMacosVersion,
  resolveRemoteDesktopRuntime,
  type RemoteDesktopRuntimePaths,
} from "./src/main/remote-desktop-runtime-artifact";
export { RemoteProtocolError, RemoteRequestError } from "./src/main/remote-server-errors";
export {
  RemoteRequest,
  RemoteWorkflowError,
  remoteCall,
  remoteDecode,
  toRemoteWorkflowError,
  type RemoteFileProgress,
  type RemoteRequestFn,
} from "./src/main/remote-service-effects";
export * from "./packages/contracts/src/ipc-remote-desktop-setup";
export * from "./packages/contracts/src/ipc-remote-sessions";
