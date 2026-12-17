import * as Schema from "effect/Schema";

const Id = Schema.NonEmptyString.check(Schema.isMaxLength(256));
const ShortLabel = Schema.String.check(Schema.isMaxLength(256));
const EndpointString = Schema.NonEmptyString.check(Schema.isMaxLength(512));

export const REMOTE_DESKTOP_LIMITS = {
  maxEndpoints: 32,
  maxSdpLength: 262_144,
  maxCandidateLength: 16_384,
  maxClipboardLength: 65_536,
  maxFrameBase64Length: 4 * 1024 * 1024,
  maxPasswordLength: 128,
  maxSignalsPerSession: 256,
  maxFailedAttempts: 5,
  failedAttemptWindowMs: 60_000,
  lockoutDurationMs: 60_000,
} as const;

const REMOTE_DESKTOP_AUTH_MODES = ["temp_only", "permanent_only", "temp_or_permanent"] as const;
export const RemoteDesktopAuthMode = Schema.Literals(REMOTE_DESKTOP_AUTH_MODES);
export type RemoteDesktopAuthMode = typeof RemoteDesktopAuthMode.Type;

const REMOTE_DESKTOP_TEMP_CODE_ROTATIONS = [
  "after_each_connection",
  "hourly",
  "daily",
  "manual",
] as const;
export const RemoteDesktopTempCodeRotation = Schema.Literals(REMOTE_DESKTOP_TEMP_CODE_ROTATIONS);
export type RemoteDesktopTempCodeRotation = typeof RemoteDesktopTempCodeRotation.Type;

const REMOTE_DESKTOP_TRANSPORT_PREFERENCES = ["prefer_p2p", "force_relay"] as const;
export const RemoteDesktopTransportPreference = Schema.Literals(
  REMOTE_DESKTOP_TRANSPORT_PREFERENCES,
);
export type RemoteDesktopTransportPreference = typeof RemoteDesktopTransportPreference.Type;

const REMOTE_DESKTOP_CONNECTION_KINDS = ["local", "tailscale", "p2p", "relay"] as const;
export const RemoteDesktopConnectionKind = Schema.Literals(REMOTE_DESKTOP_CONNECTION_KINDS);
export type RemoteDesktopConnectionKind = typeof RemoteDesktopConnectionKind.Type;

const REMOTE_DESKTOP_TRANSPORTS = ["p2p", "relay"] as const;
export const RemoteDesktopTransport = Schema.Literals(REMOTE_DESKTOP_TRANSPORTS);
export type RemoteDesktopTransport = typeof RemoteDesktopTransport.Type;

const REMOTE_DESKTOP_STATUSES = ["ready", "no_display", "disabled"] as const;
export const RemoteDesktopStatus = Schema.Literals(REMOTE_DESKTOP_STATUSES);
export type RemoteDesktopStatus = typeof RemoteDesktopStatus.Type;

const REMOTE_DESKTOP_CLI_STATUSES = ["ready", "unavailable"] as const;
export const RemoteDesktopCliStatus = Schema.Literals(REMOTE_DESKTOP_CLI_STATUSES);
export type RemoteDesktopCliStatus = typeof RemoteDesktopCliStatus.Type;

const REMOTE_DESKTOP_SESSION_MODES = ["webrtc", "frame_stream"] as const;
export const RemoteDesktopSessionMode = Schema.Literals(REMOTE_DESKTOP_SESSION_MODES);
export type RemoteDesktopSessionMode = typeof RemoteDesktopSessionMode.Type;

const REMOTE_DESKTOP_SESSION_STATES = ["connecting", "connected", "closed"] as const;
export const RemoteDesktopSessionState = Schema.Literals(REMOTE_DESKTOP_SESSION_STATES);
export type RemoteDesktopSessionState = typeof RemoteDesktopSessionState.Type;

export const RemoteDesktopGuestSession = Schema.Struct({
  sessionId: Id,
  connectedAt: Schema.String,
  transport: RemoteDesktopTransport,
  guestLabel: ShortLabel,
});
export type RemoteDesktopGuestSession = typeof RemoteDesktopGuestSession.Type;

export const RemoteDesktopHostState = Schema.Struct({
  enabled: Schema.Boolean,
  remoteCode: Schema.String.check(Schema.isPattern(/^\d{3} \d{3} \d{3}$/u)),
  p2pEndpoints: Schema.Array(EndpointString),
  authMode: RemoteDesktopAuthMode,
  tempCodeRotation: RemoteDesktopTempCodeRotation,
  tempCode: Schema.String.check(Schema.isPattern(/^\d{6}$/u)),
  hasPermanentPassword: Schema.Boolean,
  failedAttempts: Schema.Int,
  lockoutUntil: Schema.NullOr(Schema.String),
  desktopStatus: RemoteDesktopStatus,
  cliStatus: RemoteDesktopCliStatus,
  activeGuestSessions: Schema.Array(RemoteDesktopGuestSession),
});
export type RemoteDesktopHostState = typeof RemoteDesktopHostState.Type;

export const RemoteDeviceSummary = Schema.Struct({
  deviceId: Id,
  environmentId: Schema.optionalKey(Id),
  name: ShortLabel,
  platform: ShortLabel,
  roleTag: ShortLabel,
  isOwnDevice: Schema.Boolean,
  online: Schema.Boolean,
  desktopStatus: RemoteDesktopStatus,
  cliStatus: RemoteDesktopCliStatus,
  connectionKind: RemoteDesktopConnectionKind,
  transportPreference: RemoteDesktopTransportPreference,
  p2pEndpoints: Schema.Array(EndpointString),
  lastSeenAt: Schema.String,
});
export type RemoteDeviceSummary = typeof RemoteDeviceSummary.Type;

export const RemoteDesktopActiveSession = Schema.Struct({
  sessionId: Id,
  targetCode: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(32))),
  targetDeviceId: Schema.optionalKey(Id),
  transport: RemoteDesktopTransport,
  mode: RemoteDesktopSessionMode,
  state: RemoteDesktopSessionState,
  width: Schema.optionalKey(Schema.Int),
  height: Schema.optionalKey(Schema.Int),
  fps: Schema.optionalKey(Schema.Number),
  guestSandbox: Schema.Boolean,
});
export type RemoteDesktopActiveSession = typeof RemoteDesktopActiveSession.Type;

export const RemoteDesktopSnapshot = Schema.Struct({
  host: RemoteDesktopHostState,
  devices: Schema.Array(RemoteDeviceSummary),
  activeSessions: Schema.Array(RemoteDesktopActiveSession),
});
export type RemoteDesktopSnapshot = typeof RemoteDesktopSnapshot.Type;

export const RemoteDesktopMouseButton = Schema.Literals(["left", "right", "middle"]);
export type RemoteDesktopMouseButton = typeof RemoteDesktopMouseButton.Type;

export const RemoteDesktopMouseMoveEvent = Schema.TaggedStruct("MouseMove", {
  x: Schema.Number,
  y: Schema.Number,
});
export type RemoteDesktopMouseMoveEvent = typeof RemoteDesktopMouseMoveEvent.Type;

export const RemoteDesktopMouseClickEvent = Schema.TaggedStruct("MouseClick", {
  x: Schema.Number,
  y: Schema.Number,
  button: Schema.optionalKey(RemoteDesktopMouseButton),
  clicks: Schema.optionalKey(Schema.Int),
});
export type RemoteDesktopMouseClickEvent = typeof RemoteDesktopMouseClickEvent.Type;

export const RemoteDesktopMouseWheelEvent = Schema.TaggedStruct("MouseWheel", {
  x: Schema.Number,
  y: Schema.Number,
  deltaX: Schema.Number,
  deltaY: Schema.Number,
});
export type RemoteDesktopMouseWheelEvent = typeof RemoteDesktopMouseWheelEvent.Type;

export const RemoteDesktopKeyEvent = Schema.TaggedStruct("KeyEvent", {
  key: Schema.NonEmptyString.check(Schema.isMaxLength(64)),
  modifiers: Schema.optionalKey(Schema.Array(Schema.NonEmptyString.check(Schema.isMaxLength(32)))),
  action: Schema.optionalKey(Schema.Literals(["press", "down", "up"])),
  text: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(1024))),
});
export type RemoteDesktopKeyEvent = typeof RemoteDesktopKeyEvent.Type;

export const RemoteDesktopClipboardPasteEvent = Schema.TaggedStruct("ClipboardPaste", {
  text: Schema.String.check(Schema.isMaxLength(REMOTE_DESKTOP_LIMITS.maxClipboardLength)),
});
export type RemoteDesktopClipboardPasteEvent = typeof RemoteDesktopClipboardPasteEvent.Type;

export const RemoteDesktopControlEvent = Schema.Union([
  RemoteDesktopMouseMoveEvent,
  RemoteDesktopMouseClickEvent,
  RemoteDesktopMouseWheelEvent,
  RemoteDesktopKeyEvent,
  RemoteDesktopClipboardPasteEvent,
]);
export type RemoteDesktopControlEvent = typeof RemoteDesktopControlEvent.Type;

export const RemoteDesktopSignalMessage = Schema.Union([
  Schema.TaggedStruct("offer", {
    sdp: Schema.NonEmptyString.check(Schema.isMaxLength(REMOTE_DESKTOP_LIMITS.maxSdpLength)),
  }),
  Schema.TaggedStruct("answer", {
    sdp: Schema.NonEmptyString.check(Schema.isMaxLength(REMOTE_DESKTOP_LIMITS.maxSdpLength)),
  }),
  Schema.TaggedStruct("ice", {
    candidate: Schema.String.check(Schema.isMaxLength(REMOTE_DESKTOP_LIMITS.maxCandidateLength)),
    sdpMid: Schema.optionalKey(Schema.NullOr(Schema.String.check(Schema.isMaxLength(64)))),
    sdpMLineIndex: Schema.optionalKey(Schema.NullOr(Schema.Int)),
  }),
  Schema.TaggedStruct("control", {
    event: RemoteDesktopControlEvent,
  }),
  Schema.TaggedStruct("frame", {
    mimeType: Schema.Literal("image/jpeg"),
    dataBase64: Schema.NonEmptyString.check(
      Schema.isMaxLength(REMOTE_DESKTOP_LIMITS.maxFrameBase64Length),
    ),
    width: Schema.Int,
    height: Schema.Int,
    seq: Schema.Int,
  }),
]);
export type RemoteDesktopSignalMessage = typeof RemoteDesktopSignalMessage.Type;

export const RemoteDesktopSignalSender = Schema.Literals(["host", "viewer"]);
export type RemoteDesktopSignalSender = typeof RemoteDesktopSignalSender.Type;

export const RemoteDesktopSignalEnvelope = Schema.Struct({
  seq: Schema.Int,
  sender: RemoteDesktopSignalSender,
  at: Schema.String,
  signal: RemoteDesktopSignalMessage,
});
export type RemoteDesktopSignalEnvelope = typeof RemoteDesktopSignalEnvelope.Type;

export const RemoteDesktopFrame = Schema.Struct({
  mimeType: Schema.Literal("image/jpeg"),
  dataBase64: Schema.NonEmptyString.check(
    Schema.isMaxLength(REMOTE_DESKTOP_LIMITS.maxFrameBase64Length),
  ),
  width: Schema.Int,
  height: Schema.Int,
  seq: Schema.Int,
  capturedAt: Schema.String,
});
export type RemoteDesktopFrame = typeof RemoteDesktopFrame.Type;

export const RemoteDesktopAction = Schema.Union([
  Schema.TaggedStruct("setEnabled", {
    enabled: Schema.Boolean,
  }),
  Schema.TaggedStruct("rotateRemoteCode", {}),
  Schema.TaggedStruct("setAuthMode", {
    authMode: RemoteDesktopAuthMode,
  }),
  Schema.TaggedStruct("setTempCodeRotation", {
    rotation: RemoteDesktopTempCodeRotation,
  }),
  Schema.TaggedStruct("refreshTempCode", {}),
  Schema.TaggedStruct("setPermanentPassword", {
    password: Schema.NonEmptyString.check(
      Schema.isMaxLength(REMOTE_DESKTOP_LIMITS.maxPasswordLength),
    ),
  }),
  Schema.TaggedStruct("clearPermanentPassword", {}),
  Schema.TaggedStruct("refreshStatus", {}),
  Schema.TaggedStruct("connectByCode", {
    remoteCode: Schema.NonEmptyString.check(Schema.isMaxLength(32)),
    password: Schema.NonEmptyString.check(
      Schema.isMaxLength(REMOTE_DESKTOP_LIMITS.maxPasswordLength),
    ),
    transportPreference: Schema.optionalKey(RemoteDesktopTransportPreference),
    guestLabel: Schema.optionalKey(ShortLabel),
  }),
  Schema.TaggedStruct("connectToDevice", {
    deviceId: Id,
    transportPreference: Schema.optionalKey(RemoteDesktopTransportPreference),
  }),
  Schema.TaggedStruct("setDeviceTransportPreference", {
    deviceId: Id,
    preference: RemoteDesktopTransportPreference,
  }),
  Schema.TaggedStruct("sendSignal", {
    sessionId: Id,
    signal: RemoteDesktopSignalMessage,
    sender: Schema.optionalKey(RemoteDesktopSignalSender),
  }),
  Schema.TaggedStruct("pollSignals", {
    sessionId: Id,
    sinceSeq: Schema.optionalKey(Schema.Int),
  }),
  Schema.TaggedStruct("captureFrame", {
    sessionId: Schema.optionalKey(Id),
    maxWidth: Schema.optionalKey(Schema.Int),
    quality: Schema.optionalKey(Schema.Int),
  }),
  Schema.TaggedStruct("disconnectSession", {
    sessionId: Id,
  }),
  Schema.TaggedStruct("openRemoteCli", {
    deviceId: Id,
  }),
]);
export type RemoteDesktopAction = typeof RemoteDesktopAction.Type;

export const RemoteDesktopActionResult = Schema.Union([
  Schema.TaggedStruct("snapshot", {
    snapshot: RemoteDesktopSnapshot,
  }),
  Schema.TaggedStruct("session", {
    session: RemoteDesktopActiveSession,
    p2pEndpoints: Schema.Array(EndpointString),
    relayTicket: Schema.optionalKey(Schema.String),
    snapshot: RemoteDesktopSnapshot,
  }),
  Schema.TaggedStruct("signals", {
    sessionId: Id,
    signals: Schema.Array(RemoteDesktopSignalEnvelope),
    nextSeq: Schema.Int,
  }),
  Schema.TaggedStruct("frame", {
    frame: RemoteDesktopFrame,
  }),
  Schema.TaggedStruct("remoteCli", {
    deviceId: Id,
    environmentId: Schema.optionalKey(Id),
    connectionKind: RemoteDesktopConnectionKind,
    transport: RemoteDesktopTransport,
    launchHint: Schema.String,
  }),
  Schema.TaggedStruct("ok", {
    ok: Schema.Boolean,
    snapshot: Schema.optionalKey(RemoteDesktopSnapshot),
  }),
]);
export type RemoteDesktopActionResult = typeof RemoteDesktopActionResult.Type;

const REMOTE_DESKTOP_ERROR_REASONS = [
  "disabled",
  "invalid_code",
  "invalid_password",
  "locked_out",
  "sandbox_forbidden",
  "session_not_found",
  "device_not_found",
  "no_display",
  "cli_unavailable",
  "relay_unavailable",
  "invalid_input",
  "failed",
] as const;
export const RemoteDesktopErrorReason = Schema.Literals(REMOTE_DESKTOP_ERROR_REASONS);
export type RemoteDesktopErrorReason = typeof RemoteDesktopErrorReason.Type;

export class RemoteDesktopError extends Schema.TaggedError<RemoteDesktopError>()(
  "RemoteDesktopError",
  {
    reason: RemoteDesktopErrorReason,
    message: Schema.String,
    lockoutUntil: Schema.optionalKey(Schema.String),
    cause: Schema.optionalKey(Schema.Defect()),
  },
) {}

export const isRemoteDesktopError = Schema.is(RemoteDesktopError);

export function normalizeRemoteDesktopCode(raw: string): string | null {
  const digits = raw.replace(/[\s-]+/gu, "");
  return /^\d{9}$/u.test(digits) ? digits : null;
}

export function formatRemoteDesktopCode(raw: string): string | null {
  const normalized = normalizeRemoteDesktopCode(raw);
  if (normalized === null) return null;
  return `${normalized.slice(0, 3)} ${normalized.slice(3, 6)} ${normalized.slice(6, 9)}`;
}
