// oxlint-disable effecttsgo/node-builtin-import -- Network interface discovery, PBKDF2 password hashing, and OS screen capture/clipboard tools require node:os, node:crypto, and node:child_process.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeOS from "node:os";

import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Base64Url from "effect/encoding/Base64Url";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import {
  formatRemoteDesktopCode,
  isRemoteDesktopError,
  normalizeRemoteDesktopCode,
  REMOTE_DESKTOP_LIMITS,
  RemoteDesktopAuthMode,
  RemoteDesktopError,
  RemoteDesktopSignalEnvelope,
  RemoteDesktopTempCodeRotation,
  RemoteDesktopTransportPreference,
  type RemoteDesktopAction,
  type RemoteDesktopActionResult,
  type RemoteDesktopActiveSession,
  type RemoteDesktopCliStatus,
  type RemoteDesktopConnectionKind,
  type RemoteDesktopControlEvent,
  type RemoteDesktopFrame,
  type RemoteDesktopGuestSession,
  type RemoteDesktopHostState,
  type RemoteDesktopSignalMessage,
  type RemoteDesktopSignalSender,
  type RemoteDesktopSnapshot,
  type RemoteDesktopStatus,
  type RemoteDesktopTransport,
  type RemoteDeviceSummary,
} from "../../../../packages/contracts/src/remoteDesktop.ts";

export const NATIVE_REMOTE_DESKTOP_FILE = "native-remote-desktop-v1.json";

const PBKDF2_ITERATIONS = 120_000;
const PBKDF2_KEYLEN = 32;
const PBKDF2_SALT_BYTES = 16;
const HOURLY_ROTATION_MS = 3_600_000;
const DAILY_ROTATION_MS = 86_400_000;
const DEFAULT_FRAME_MAX_WIDTH = 1280;
const DEFAULT_FRAME_QUALITY = 75;
const NATIVE_CMD_TIMEOUT_MS = 8_000;
const RELAY_TIMEOUT_MS = 5_000;

const GUEST_ALLOWED_ACTION_TAGS = new Set<RemoteDesktopAction["_tag"]>([
  "sendSignal",
  "pollSignals",
  "captureFrame",
  "disconnectSession",
]);

const UnknownJsonString = Schema.fromJsonString(Schema.Unknown);
const encodeJsonUnknown = Schema.encodeSync(UnknownJsonString);
const decodeJsonUnknown = Schema.decodeUnknownEffect(UnknownJsonString);

const PersistedPasswordHash = Schema.Struct({
  saltHex: Schema.NonEmptyString,
  hashHex: Schema.NonEmptyString,
  iterations: Schema.Int,
});
type PersistedPasswordHash = typeof PersistedPasswordHash.Type;

const PersistedConfig = Schema.Struct({
  version: Schema.Literal(1),
  enabled: Schema.Boolean,
  remoteCode: Schema.String,
  authMode: RemoteDesktopAuthMode,
  tempCodeRotation: RemoteDesktopTempCodeRotation,
  tempCode: Schema.String,
  tempCodeIssuedAtMs: Schema.Number,
  permanentPasswordHash: Schema.NullOr(PersistedPasswordHash),
  deviceTransportPreferences: Schema.Record(Schema.String, RemoteDesktopTransportPreference),
});
type PersistedConfig = typeof PersistedConfig.Type;

const PersistedConfigJson = Schema.fromJsonString(PersistedConfig);
const decodePersistedConfig = Schema.decodeUnknownEffect(PersistedConfigJson);
const encodePersistedConfig = Schema.encodeEffect(PersistedConfigJson);

const RelayRegisterResponse = Schema.Struct({
  registered: Schema.Boolean,
  hostSecret: Schema.optionalKey(Schema.String),
  expiresAt: Schema.optionalKey(Schema.String),
});
const decodeRelayRegisterResponse = Schema.decodeUnknownEffect(RelayRegisterResponse);

const RelayLookupResponse = Schema.Struct({
  remoteCode: Schema.String,
  p2pEndpoints: Schema.Array(Schema.String),
  sessionId: Schema.String,
  relayTicket: Schema.String,
  transport: Schema.Literals(["p2p", "relay"]),
});
const decodeRelayLookupResponse = Schema.decodeUnknownEffect(RelayLookupResponse);

const RelayPollResponse = Schema.Struct({
  sessionId: Schema.String,
  signals: Schema.Array(RemoteDesktopSignalEnvelope),
  nextSeq: Schema.Int,
});
const decodeRelayPollResponse = Schema.decodeUnknownEffect(RelayPollResponse);

export interface NativeRemoteDesktopComputerUseBridge {
  readonly mouseMove: (input: {
    readonly x: number;
    readonly y: number;
  }) => Effect.Effect<{ readonly ok: boolean }, Error>;
  readonly mouseClick: (input: {
    readonly x: number;
    readonly y: number;
    readonly button?: "left" | "right" | "middle";
    readonly clicks?: number;
  }) => Effect.Effect<{ readonly ok: boolean }, Error>;
  readonly mouseScroll: (input: {
    readonly x: number;
    readonly y: number;
    readonly deltaX: number;
    readonly deltaY: number;
  }) => Effect.Effect<{ readonly ok: boolean }, Error>;
  readonly keyPress: (input: {
    readonly key: string;
    readonly modifiers?: readonly string[];
  }) => Effect.Effect<{ readonly ok: boolean }, Error>;
  readonly typeText?: (input: {
    readonly text: string;
  }) => Effect.Effect<{ readonly ok: boolean }, Error>;
  readonly captureScreen?: () => Effect.Effect<
    { readonly dataBase64?: string; readonly width?: number; readonly height?: number },
    Error
  >;
}

export interface NativeRemoteDesktopElectronCapturerBridge {
  readonly getDisplayStatus?: () => Promise<"ready" | "no_display">;
  readonly captureDisplayJpeg: (
    displayId?: string,
    maxWidth?: number,
    quality?: number,
  ) => Promise<{
    readonly dataBase64: string;
    readonly width: number;
    readonly height: number;
  } | null>;
}

export interface NativeRemoteDesktopRelayConfig {
  readonly relayUrl: string;
  readonly authToken?: string;
  readonly fetchImpl?: typeof fetch;
}

export interface NativeRemoteDesktopDeviceInfo {
  readonly deviceId?: string;
  readonly environmentId?: string;
  readonly name?: string;
  readonly platform?: string;
  readonly roleTag?: string;
  readonly cliStatus?: RemoteDesktopCliStatus;
}

export interface NativeRemoteDesktopExecutionContext {
  readonly guestSessionId?: string;
}

export interface NativeRemoteDesktopCapturedFrameData {
  readonly dataBase64: string;
  readonly width: number;
  readonly height: number;
}

export interface NativeRemoteDesktopOptions {
  readonly stateDir: string;
  readonly changed?: () => void;
  readonly computerUse?: NativeRemoteDesktopComputerUseBridge;
  readonly electronCapturer?: NativeRemoteDesktopElectronCapturerBridge;
  readonly relayConfig?: NativeRemoteDesktopRelayConfig;
  readonly deviceInfo?: NativeRemoteDesktopDeviceInfo;
  readonly peerDevices?: () =>
    | readonly RemoteDeviceSummary[]
    | Effect.Effect<readonly RemoteDeviceSummary[]>;
  readonly networkInterfaces?: () => NodeJS.Dict<NodeOS.NetworkInterfaceInfo[]>;
  readonly detectDisplay?: () => Effect.Effect<"ready" | "no_display">;
  readonly captureNativeFrame?: (options: {
    readonly maxWidth: number;
    readonly quality: number;
  }) => Effect.Effect<NativeRemoteDesktopCapturedFrameData, RemoteDesktopError>;
  readonly dispatchClipboardPaste?: (text: string) => Effect.Effect<void, RemoteDesktopError>;
  readonly now?: () => number;
  readonly platform?: NodeJS.Platform;
}

export interface DiscoveredEndpoints {
  readonly hasLoopback: boolean;
  readonly hasTailscale: boolean;
  readonly p2pEndpoints: readonly string[];
  readonly connectionKind: RemoteDesktopConnectionKind;
}

interface SessionRecord {
  readonly sessionId: string;
  readonly targetCode?: string;
  readonly targetDeviceId?: string;
  readonly connectedAt: string;
  readonly guestLabel?: string;
  readonly guestSandbox: boolean;
  transport: RemoteDesktopTransport;
  mode: "webrtc" | "frame_stream";
  state: "connecting" | "connected" | "closed";
  width?: number;
  height?: number;
  fps?: number;
  relayTicket?: string;
  remoteSessionId?: string;
  nextSeq: number;
  frameSeq: number;
  lastRelayedSeq: number;
  readonly signals: RemoteDesktopSignalEnvelope[];
}

export class NativeRemoteDesktop extends Context.Service<
  NativeRemoteDesktop,
  {
    readonly snapshot: () => Effect.Effect<RemoteDesktopSnapshot, RemoteDesktopError>;
    readonly action: (
      input: RemoteDesktopAction,
      context?: NativeRemoteDesktopExecutionContext,
    ) => Effect.Effect<RemoteDesktopActionResult, RemoteDesktopError>;
    readonly syncRelayRegistration: () => Effect.Effect<boolean>;
    readonly isGuestSession: (sessionId: string) => boolean;
  }
>()("t3/remoteDesktop/NativeRemoteDesktop") {}

export type NativeRemoteDesktopService = NativeRemoteDesktop["Service"];

const isoFromMs = (ms: number): string => DateTime.formatIso(DateTime.makeUnsafe(ms));

const isTailscaleIpv4 = (address: string): boolean => {
  const parts = address.split(".");
  if (parts.length !== 4) return false;
  const first = Number(parts[0]);
  const second = Number(parts[1]);
  return first === 100 && Number.isInteger(second) && second >= 64 && second <= 127;
};

const isTailscaleIpv6 = (address: string): boolean =>
  address.toLowerCase().startsWith("fd7a:115c:a1e0:");

const isLinkLocalIpv6 = (address: string): boolean => {
  const lower = address.toLowerCase();
  return (
    lower.startsWith("fe80:") ||
    lower.startsWith("fe8") ||
    lower.startsWith("fe9") ||
    lower.startsWith("fea") ||
    lower.startsWith("feb")
  );
};

const isNonRoutableVirtualIpv4 = (address: string): boolean => {
  const parts = address.split(".");
  if (parts.length !== 4) return false;
  const first = Number(parts[0]);
  const second = Number(parts[1]);
  // Skip link-local (169.254.0.0/16) and RFC 2544 / proxy TUN fake-IP range (198.18.0.0/15).
  return (first === 169 && second === 254) || (first === 198 && (second === 18 || second === 19));
};

const isLoopbackAddress = (address: string): boolean =>
  address === "::1" || address.startsWith("127.");

export function discoverNetworkEndpoints(
  interfaces: NodeJS.Dict<NodeOS.NetworkInterfaceInfo[]>,
  preference: RemoteDesktopTransportPreference = "prefer_p2p",
): DiscoveredEndpoints {
  let hasLoopback = false;
  let hasTailscale = false;
  const tailscaleEndpoints: string[] = [];
  const otherEndpoints: string[] = [];

  for (const [name, entries] of Object.entries(interfaces)) {
    if (!entries) continue;
    const isTailscaleIface = name.toLowerCase().includes("tailscale");
    for (const entry of entries) {
      const address = entry.address.trim();
      if (address.length === 0) continue;
      if (entry.internal || isLoopbackAddress(address)) {
        hasLoopback = true;
        continue;
      }
      if (entry.family === "IPv4" || entry.family === "IPv6") {
        if (entry.family === "IPv6" && isLinkLocalIpv6(address)) {
          continue;
        }
        if (entry.family === "IPv4" && isNonRoutableVirtualIpv4(address)) {
          continue;
        }
        const formatted = entry.family === "IPv6" ? `[${address}]` : address;
        if (
          isTailscaleIface ||
          (entry.family === "IPv4" && isTailscaleIpv4(address)) ||
          (entry.family === "IPv6" && isTailscaleIpv6(address))
        ) {
          hasTailscale = true;
          if (!tailscaleEndpoints.includes(formatted)) {
            tailscaleEndpoints.push(formatted);
          }
        } else if (!otherEndpoints.includes(formatted)) {
          otherEndpoints.push(formatted);
        }
      }
    }
  }

  const p2pEndpoints = [...tailscaleEndpoints, ...otherEndpoints].slice(
    0,
    REMOTE_DESKTOP_LIMITS.maxEndpoints,
  );
  const connectionKind: RemoteDesktopConnectionKind =
    preference === "force_relay"
      ? "relay"
      : hasTailscale
        ? "tailscale"
        : p2pEndpoints.length > 0
          ? "p2p"
          : hasLoopback
            ? "local"
            : "relay";

  return {
    hasLoopback,
    hasTailscale,
    p2pEndpoints,
    connectionKind,
  };
}

function isActionAllowedForGuest(guestSessionId: string, action: RemoteDesktopAction): boolean {
  if (!GUEST_ALLOWED_ACTION_TAGS.has(action._tag)) {
    return false;
  }
  switch (action._tag) {
    case "sendSignal":
    case "pollSignals":
    case "disconnectSession":
      return action.sessionId === guestSessionId;
    case "captureFrame":
      return action.sessionId === guestSessionId;
    default:
      return false;
  }
}

function constantTimeEqualStrings(left: string, right: string): boolean {
  const leftBuf = Buffer.from(left, "utf8");
  const rightBuf = Buffer.from(right, "utf8");
  if (leftBuf.byteLength !== rightBuf.byteLength) return false;
  return NodeCrypto.timingSafeEqual(leftBuf, rightBuf);
}

function hashPasswordPbkdf2(password: string, salt: Uint8Array): PersistedPasswordHash {
  const saltBuf = Buffer.from(salt);
  const derived = NodeCrypto.pbkdf2Sync(
    password,
    saltBuf,
    PBKDF2_ITERATIONS,
    PBKDF2_KEYLEN,
    "sha256",
  );
  return {
    saltHex: saltBuf.toString("hex"),
    hashHex: derived.toString("hex"),
    iterations: PBKDF2_ITERATIONS,
  };
}

function verifyPasswordPbkdf2(password: string, stored: PersistedPasswordHash): boolean {
  try {
    const saltBuf = Buffer.from(stored.saltHex, "hex");
    const expectedBuf = Buffer.from(stored.hashHex, "hex");
    if (saltBuf.byteLength === 0 || expectedBuf.byteLength === 0) return false;
    const derived = NodeCrypto.pbkdf2Sync(
      password,
      saltBuf,
      stored.iterations,
      expectedBuf.byteLength,
      "sha256",
    );
    return NodeCrypto.timingSafeEqual(derived, expectedBuf);
  } catch {
    return false;
  }
}

// Untraced helpers run inside the caller's service span.
const generateDigits = Effect.fnUntraced(function* (
  random: SecureRandom.SecureRandom["Service"],
  count: number,
  avoidLeadingZero = false,
) {
  let digits = "";
  while (digits.length < count) {
    const bytes = yield* random.randomBytes(count * 2);
    for (const byte of bytes) {
      if (byte >= 250) continue;
      const digit = byte % 10;
      if (digits.length === 0 && avoidLeadingZero && digit === 0) continue;
      digits += String(digit);
      if (digits.length === count) break;
    }
  }
  return digits;
});

const generateFormattedRemoteCode = Effect.fnUntraced(function* (
  random: SecureRandom.SecureRandom["Service"],
) {
  const raw = yield* generateDigits(random, 9, true);
  return `${raw.slice(0, 3)} ${raw.slice(3, 6)} ${raw.slice(6, 9)}`;
});

const generateTempCode = Effect.fnUntraced(function* (
  random: SecureRandom.SecureRandom["Service"],
) {
  return yield* generateDigits(random, 6, false);
});

const runExecFile = (
  command: string,
  args: readonly string[],
  input?: string,
): Effect.Effect<string, RemoteDesktopError> =>
  Effect.callback<string, RemoteDesktopError>((resume) => {
    const child = NodeChildProcess.execFile(
      command,
      [...args],
      { timeout: NATIVE_CMD_TIMEOUT_MS, maxBuffer: 8 * 1024 * 1024 },
      (error, stdout) => {
        if (error) {
          resume(
            Effect.fail(
              new RemoteDesktopError({
                reason: "failed",
                message: `Command ${command} failed.`,
                cause: error,
              }),
            ),
          );
          return;
        }
        resume(Effect.succeed(String(stdout)));
      },
    );
    if (input !== undefined && child.stdin) {
      child.stdin.write(input);
      child.stdin.end();
    }
    return Effect.sync(() => {
      child.kill();
    });
  });

const defaultDetectDisplay = Effect.fn("NativeRemoteDesktop.detectDisplay")(function* (
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
  electronCapturer?: NativeRemoteDesktopElectronCapturerBridge,
): Effect.fn.Return<"ready" | "no_display"> {
  if (electronCapturer?.getDisplayStatus) {
    const status = yield* Effect.tryPromise({
      try: () => electronCapturer.getDisplayStatus!(),
      catch: () => "no_display" as const,
    }).pipe(Effect.orElseSucceed(() => "no_display" as const));
    return status;
  }
  if (platform === "linux") {
    const hasDisplay = Boolean(env.DISPLAY || env.WAYLAND_DISPLAY);
    return hasDisplay ? "ready" : "no_display";
  }
  if (platform === "darwin" || platform === "win32") {
    return "ready";
  }
  return "no_display";
});

const defaultCaptureNativeFrame = Effect.fn("NativeRemoteDesktop.captureNativeFrame")(function* (
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
  fs: FileSystem.FileSystem,
  path: Path.Path,
  options: { readonly maxWidth: number; readonly quality: number },
): Effect.fn.Return<NativeRemoteDesktopCapturedFrameData, RemoteDesktopError> {
  return yield* Effect.scoped(
    Effect.gen(function* () {
      const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-rd-frame-" }).pipe(
        Effect.mapError(
          (cause) =>
            new RemoteDesktopError({
              reason: "failed",
              message: "Failed to allocate temporary directory for screen capture.",
              cause,
            }),
        ),
      );
      const outputPath = path.join(tempDir, "frame.jpg");

      if (platform === "darwin") {
        yield* runExecFile("screencapture", ["-x", "-t", "jpg", outputPath]).pipe(
          Effect.mapError(
            (cause) =>
              new RemoteDesktopError({
                reason: "no_display",
                message: "Native macOS screen capture unavailable or permission denied.",
                cause,
              }),
          ),
        );
        yield* runExecFile("sips", [
          "-Z",
          String(options.maxWidth),
          "-s",
          "formatOptions",
          String(options.quality),
          outputPath,
        ]).pipe(Effect.orElseSucceed(() => ""));
      } else if (platform === "linux") {
        if (!env.DISPLAY && !env.WAYLAND_DISPLAY) {
          return yield* new RemoteDesktopError({
            reason: "no_display",
            message: "Headless Linux environment has no active display.",
          });
        }
        yield* (
          env.WAYLAND_DISPLAY
            ? runExecFile("grim", ["-t", "jpeg", "-q", String(options.quality), outputPath])
            : runExecFile("scrot", ["-q", String(options.quality), outputPath])
        ).pipe(
          Effect.mapError(
            (cause) =>
              new RemoteDesktopError({
                reason: "no_display",
                message: "Linux screen capture requires grim (Wayland) or scrot (X11).",
                cause,
              }),
          ),
        );
      } else {
        return yield* new RemoteDesktopError({
          reason: "no_display",
          message: `Native screen capture is not available on platform ${platform}.`,
        });
      }

      const bytes = yield* fs.readFile(outputPath).pipe(
        Effect.mapError(
          (cause) =>
            new RemoteDesktopError({
              reason: "failed",
              message: "Failed to read captured screen frame.",
              cause,
            }),
        ),
      );

      return {
        dataBase64: Buffer.from(bytes).toString("base64"),
        width: options.maxWidth,
        height: Math.max(1, Math.round((options.maxWidth * 9) / 16)),
      };
    }),
  );
});

const defaultDispatchClipboardPaste = Effect.fn("NativeRemoteDesktop.dispatchClipboardPaste")(
  function* (
    platform: NodeJS.Platform,
    env: NodeJS.ProcessEnv,
    text: string,
    computerUse?: NativeRemoteDesktopComputerUseBridge,
  ): Effect.fn.Return<void, RemoteDesktopError> {
    if (platform === "darwin") {
      yield* runExecFile("pbcopy", [], text);
      if (computerUse) {
        yield* computerUse.keyPress({ key: "v", modifiers: ["command"] }).pipe(
          Effect.mapError(
            (cause) =>
              new RemoteDesktopError({
                reason: "failed",
                message: "Failed to dispatch Cmd+V paste keystroke.",
                cause,
              }),
          ),
        );
      }
      return;
    }
    if (platform === "linux") {
      const copied = yield* (
        env.WAYLAND_DISPLAY
          ? runExecFile("wl-copy", [], text)
          : runExecFile("xclip", ["-selection", "clipboard"], text)
      ).pipe(Effect.option);
      if (copied._tag === "Some" && computerUse) {
        yield* computerUse.keyPress({ key: "v", modifiers: ["control"] }).pipe(
          Effect.mapError(
            (cause) =>
              new RemoteDesktopError({
                reason: "failed",
                message: "Failed to dispatch Ctrl+V paste keystroke.",
                cause,
              }),
          ),
        );
        return;
      }
    }
    if (computerUse?.typeText) {
      yield* computerUse.typeText({ text }).pipe(
        Effect.mapError(
          (cause) =>
            new RemoteDesktopError({
              reason: "failed",
              message: "Failed to type clipboard text.",
              cause,
            }),
        ),
      );
      return;
    }
    return yield* new RemoteDesktopError({
      reason: "failed",
      message: "Clipboard paste is unavailable without platform clipboard or computer use.",
    });
  },
);

const clampInt = (
  value: number | undefined,
  fallback: number,
  min: number,
  max: number,
): number => {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, Math.round(value)));
};

export const makeNativeRemoteDesktop = Effect.fn("NativeRemoteDesktop.make")(function* (
  options: NativeRemoteDesktopOptions,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const random = yield* SecureRandom.SecureRandom;
  const hostPlatform = yield* HostProcess.Platform;
  const hostEnv = yield* HostProcess.Environment;
  const lock = Semaphore.makeUnsafe(1);

  const currentTimeMillis: Effect.Effect<number> = options.now
    ? Effect.sync(options.now)
    : Clock.currentTimeMillis;
  const platform = options.platform ?? hostPlatform;
  const getNetworkInterfaces = options.networkInterfaces ?? (() => NodeOS.networkInterfaces());
  const configPath = path.join(options.stateDir, NATIVE_REMOTE_DESKTOP_FILE);
  const ownDeviceId = options.deviceInfo?.deviceId ?? `host-${NodeOS.hostname() || "local"}`;
  const ownDeviceName = options.deviceInfo?.name ?? (NodeOS.hostname() || "Local Host");
  const ownPlatform = options.deviceInfo?.platform ?? platform;
  const ownRoleTag = options.deviceInfo?.roleTag ?? "host";
  const ownCliStatus: RemoteDesktopCliStatus = options.deviceInfo?.cliStatus ?? "ready";

  let config: PersistedConfig = {
    version: 1,
    enabled: true,
    remoteCode: yield* generateFormattedRemoteCode(random),
    authMode: "temp_or_permanent",
    tempCodeRotation: "after_each_connection",
    tempCode: yield* generateTempCode(random),
    tempCodeIssuedAtMs: yield* currentTimeMillis,
    permanentPasswordHash: null,
    deviceTransportPreferences: {},
  };

  const existingText = yield* fs.readFileString(configPath).pipe(Effect.option);
  if (existingText._tag === "Some") {
    const decoded = yield* decodePersistedConfig(existingText.value).pipe(Effect.option);
    if (decoded._tag === "Some") {
      const formattedCode = formatRemoteDesktopCode(decoded.value.remoteCode);
      const validTempCode = /^\d{6}$/u.test(decoded.value.tempCode);
      config = {
        version: 1,
        enabled: decoded.value.enabled,
        remoteCode: formattedCode ?? (yield* generateFormattedRemoteCode(random)),
        authMode: decoded.value.authMode,
        tempCodeRotation: decoded.value.tempCodeRotation,
        tempCode: validTempCode ? decoded.value.tempCode : yield* generateTempCode(random),
        tempCodeIssuedAtMs: decoded.value.tempCodeIssuedAtMs,
        permanentPasswordHash: decoded.value.permanentPasswordHash,
        deviceTransportPreferences: { ...decoded.value.deviceTransportPreferences },
      };
    }
  }

  let failedAttemptTimestamps: number[] = [];
  let lockoutUntilMs: number | null = null;
  let relayHostSecret: string | null = null;
  const sessions = new Map<string, SessionRecord>();

  const persistConfig = Effect.fnUntraced(function* () {
    yield* fs.makeDirectory(options.stateDir, { recursive: true }).pipe(
      Effect.mapError(
        (cause) =>
          new RemoteDesktopError({
            reason: "failed",
            message: "Failed to create native remote desktop state directory.",
            cause,
          }),
      ),
    );
    const serialized = yield* encodePersistedConfig(config).pipe(
      Effect.mapError(
        (cause) =>
          new RemoteDesktopError({
            reason: "failed",
            message: "Failed to encode native remote desktop configuration.",
            cause,
          }),
      ),
    );
    yield* fs.writeFileString(configPath, `${serialized}\n`).pipe(
      Effect.mapError(
        (cause) =>
          new RemoteDesktopError({
            reason: "failed",
            message: "Failed to persist native remote desktop configuration.",
            cause,
          }),
      ),
    );
  });

  if (existingText._tag === "None") {
    yield* persistConfig().pipe(Effect.orElseSucceed(() => undefined));
  }

  const notifyChanged = (): void => {
    options.changed?.();
  };

  const pruneLockoutState = (nowMs: number): void => {
    if (lockoutUntilMs !== null && nowMs >= lockoutUntilMs) {
      lockoutUntilMs = null;
      failedAttemptTimestamps = [];
    }
    const cutoff = nowMs - REMOTE_DESKTOP_LIMITS.failedAttemptWindowMs;
    failedAttemptTimestamps = failedAttemptTimestamps.filter((ts) => ts > cutoff);
  };

  const maybeRotateTempCodeForSchedule = Effect.fnUntraced(function* (nowMs: number) {
    const intervalMs =
      config.tempCodeRotation === "hourly"
        ? HOURLY_ROTATION_MS
        : config.tempCodeRotation === "daily"
          ? DAILY_ROTATION_MS
          : null;
    if (intervalMs === null) return false;
    if (nowMs - config.tempCodeIssuedAtMs < intervalMs) return false;

    const nextTempCode = yield* generateTempCode(random);
    config = {
      ...config,
      tempCode: nextTempCode,
      tempCodeIssuedAtMs: nowMs,
    };
    yield* persistConfig().pipe(Effect.orElseSucceed(() => undefined));
    return true;
  });

  const detectHostDesktopStatus = Effect.fnUntraced(
    function* (): Effect.fn.Return<RemoteDesktopStatus> {
      if (!config.enabled) return "disabled";
      if (options.detectDisplay) {
        return yield* options.detectDisplay();
      }
      return yield* defaultDetectDisplay(platform, hostEnv, options.electronCapturer);
    },
  );

  const serializeActiveSession = (session: SessionRecord): RemoteDesktopActiveSession => ({
    sessionId: session.sessionId,
    ...(session.targetCode !== undefined ? { targetCode: session.targetCode } : {}),
    ...(session.targetDeviceId !== undefined ? { targetDeviceId: session.targetDeviceId } : {}),
    transport: session.transport,
    mode: session.mode,
    state: session.state,
    ...(session.width !== undefined ? { width: session.width } : {}),
    ...(session.height !== undefined ? { height: session.height } : {}),
    ...(session.fps !== undefined ? { fps: session.fps } : {}),
    guestSandbox: session.guestSandbox,
  });

  const loadPeerDevices = Effect.fnUntraced(function* (): Effect.fn.Return<
    readonly RemoteDeviceSummary[]
  > {
    if (!options.peerDevices) return [];
    const result = options.peerDevices();
    if (Effect.isEffect(result)) {
      return yield* result;
    }
    return result;
  });

  const buildSnapshot = Effect.fnUntraced(function* (): Effect.fn.Return<
    RemoteDesktopSnapshot,
    RemoteDesktopError
  > {
    const nowMs = yield* currentTimeMillis;
    pruneLockoutState(nowMs);
    yield* maybeRotateTempCodeForSchedule(nowMs);

    const ownPref = config.deviceTransportPreferences[ownDeviceId] ?? "prefer_p2p";
    const discovered = discoverNetworkEndpoints(getNetworkInterfaces(), ownPref);
    const desktopStatus = yield* detectHostDesktopStatus();

    const activeGuestSessions: RemoteDesktopGuestSession[] = [];
    const activeSessions: RemoteDesktopActiveSession[] = [];
    for (const session of sessions.values()) {
      if (session.state === "closed") continue;
      activeSessions.push(serializeActiveSession(session));
      if (session.guestSandbox) {
        activeGuestSessions.push({
          sessionId: session.sessionId,
          connectedAt: session.connectedAt,
          transport: session.transport,
          guestLabel: session.guestLabel ?? "Guest",
        });
      }
    }

    const host: RemoteDesktopHostState = {
      enabled: config.enabled,
      remoteCode: config.remoteCode,
      p2pEndpoints: [...discovered.p2pEndpoints],
      authMode: config.authMode,
      tempCodeRotation: config.tempCodeRotation,
      tempCode: config.tempCode,
      hasPermanentPassword: config.permanentPasswordHash !== null,
      failedAttempts: failedAttemptTimestamps.length,
      lockoutUntil: lockoutUntilMs !== null ? isoFromMs(lockoutUntilMs) : null,
      desktopStatus,
      cliStatus: ownCliStatus,
      activeGuestSessions,
    };

    const ownDevice: RemoteDeviceSummary = {
      deviceId: ownDeviceId,
      ...(options.deviceInfo?.environmentId !== undefined
        ? { environmentId: options.deviceInfo.environmentId }
        : {}),
      name: ownDeviceName,
      platform: ownPlatform,
      roleTag: ownRoleTag,
      isOwnDevice: true,
      online: true,
      desktopStatus,
      cliStatus: ownCliStatus,
      connectionKind: ownPref === "force_relay" ? "relay" : "local",
      transportPreference: ownPref,
      p2pEndpoints: [...discovered.p2pEndpoints],
      lastSeenAt: isoFromMs(nowMs),
    };

    const peers = yield* loadPeerDevices();
    const devices: RemoteDeviceSummary[] = [ownDevice];
    for (const peer of peers) {
      if (peer.deviceId === ownDeviceId) continue;
      const savedPref =
        config.deviceTransportPreferences[peer.deviceId] ?? peer.transportPreference;
      const effectiveKind: RemoteDesktopConnectionKind =
        savedPref === "force_relay" ? "relay" : peer.connectionKind;
      devices.push({
        ...peer,
        isOwnDevice: false,
        transportPreference: savedPref,
        connectionKind: effectiveKind,
      });
    }

    return {
      host,
      devices,
      activeSessions,
    };
  });

  const relayFetch = Effect.fn("NativeRemoteDesktop.relayFetch")(function* (
    pathname: string,
    init: RequestInit,
  ): Effect.fn.Return<{ readonly status: number; readonly body: unknown } | null> {
    const relayConfig = options.relayConfig;
    if (!relayConfig || relayConfig.relayUrl.trim().length === 0) return null;
    const fetchFn = relayConfig.fetchImpl ?? globalThis.fetch;
    if (typeof fetchFn !== "function") return null;

    const baseUrl = relayConfig.relayUrl.replace(/\/+$/u, "");
    const headers = new Headers(init.headers);
    if (relayConfig.authToken) {
      headers.set("authorization", `Bearer ${relayConfig.authToken}`);
    }
    if (init.body !== undefined && !headers.has("content-type")) {
      headers.set("content-type", "application/json");
    }

    const fetched = yield* Effect.tryPromise({
      try: async (signal) => {
        const response = await fetchFn(`${baseUrl}${pathname}`, {
          ...init,
          headers,
          signal,
        });
        const text = await response.text();
        return { status: response.status, text };
      },
      catch: () => null,
    }).pipe(
      Effect.timeoutOption(Duration.millis(RELAY_TIMEOUT_MS)),
      Effect.orElseSucceed(() => Option.none()),
    );

    if (Option.isNone(fetched)) return null;
    const { status, text } = fetched.value;
    const decoded =
      text.length > 0
        ? yield* decodeJsonUnknown(text).pipe(Effect.orElseSucceed(() => null))
        : null;
    return { status, body: decoded };
  });

  const syncRelayRegistration = Effect.fn("NativeRemoteDesktop.syncRelayRegistration")(
    function* () {
      if (!config.enabled || !options.relayConfig) return false;
      const ownPref = config.deviceTransportPreferences[ownDeviceId] ?? "prefer_p2p";
      const discovered = discoverNetworkEndpoints(getNetworkInterfaces(), ownPref);
      const desktopStatus = yield* detectHostDesktopStatus();

      const response = yield* relayFetch("/v1/remote-desktop/register", {
        method: "POST",
        body: encodeJsonUnknown({
          remoteCode: config.remoteCode,
          p2pEndpoints: discovered.p2pEndpoints,
          authMode: config.authMode,
          hasPermanentPassword: config.permanentPasswordHash !== null,
          desktopStatus,
          cliStatus: ownCliStatus,
          deviceName: ownDeviceName,
          platform: ownPlatform,
          ...(relayHostSecret !== null ? { hostSecret: relayHostSecret } : {}),
        }),
      });
      if (!response || response.status < 200 || response.status >= 300) {
        return false;
      }
      const decoded = yield* decodeRelayRegisterResponse(response.body).pipe(Effect.option);
      if (decoded._tag === "Some" && decoded.value.hostSecret) {
        relayHostSecret = decoded.value.hostSecret;
      }
      return true;
    },
  );

  const verifyHostPassword = Effect.fnUntraced(function* (
    password: string,
    nowMs: number,
  ): Effect.fn.Return<{ readonly matchedWithTempCode: boolean }, RemoteDesktopError> {
    pruneLockoutState(nowMs);
    yield* maybeRotateTempCodeForSchedule(nowMs);

    if (lockoutUntilMs !== null && nowMs < lockoutUntilMs) {
      const remainingSeconds = Math.max(1, Math.ceil((lockoutUntilMs - nowMs) / 1_000));
      return yield* new RemoteDesktopError({
        reason: "locked_out",
        message: `Too many failed password attempts. Try again in ${remainingSeconds}s.`,
        lockoutUntil: isoFromMs(lockoutUntilMs),
      });
    }

    const allowTemp = config.authMode === "temp_only" || config.authMode === "temp_or_permanent";
    const allowPermanent =
      config.authMode === "permanent_only" || config.authMode === "temp_or_permanent";

    const matchedTemp = allowTemp && constantTimeEqualStrings(password, config.tempCode);
    const matchedPermanent =
      !matchedTemp &&
      allowPermanent &&
      config.permanentPasswordHash !== null &&
      verifyPasswordPbkdf2(password, config.permanentPasswordHash);

    if (!matchedTemp && !matchedPermanent) {
      failedAttemptTimestamps.push(nowMs);
      if (failedAttemptTimestamps.length >= REMOTE_DESKTOP_LIMITS.maxFailedAttempts) {
        lockoutUntilMs = nowMs + REMOTE_DESKTOP_LIMITS.lockoutDurationMs;
        notifyChanged();
        return yield* new RemoteDesktopError({
          reason: "locked_out",
          message: "Too many failed password attempts. Remote login locked for 60s.",
          lockoutUntil: isoFromMs(lockoutUntilMs),
        });
      }
      notifyChanged();
      return yield* new RemoteDesktopError({
        reason: "invalid_password",
        message: "Invalid remote desktop password.",
      });
    }

    failedAttemptTimestamps = [];
    lockoutUntilMs = null;

    if (config.tempCodeRotation === "after_each_connection") {
      const rotatedTempCode = yield* generateTempCode(random);
      config = {
        ...config,
        tempCode: rotatedTempCode,
        tempCodeIssuedAtMs: nowMs,
      };
      yield* persistConfig();
    }

    return { matchedWithTempCode: matchedTemp };
  });

  const dispatchControlEvent = Effect.fnUntraced(function* (
    event: RemoteDesktopControlEvent,
  ): Effect.fn.Return<void, RemoteDesktopError> {
    switch (event._tag) {
      case "MouseMove": {
        if (!options.computerUse) return;
        yield* options.computerUse.mouseMove({ x: event.x, y: event.y }).pipe(
          Effect.mapError(
            (cause) =>
              new RemoteDesktopError({
                reason: "failed",
                message: "Failed to dispatch mouse move event.",
                cause,
              }),
          ),
        );
        return;
      }
      case "MouseClick": {
        if (!options.computerUse) return;
        yield* options.computerUse
          .mouseClick({
            x: event.x,
            y: event.y,
            ...(event.button !== undefined ? { button: event.button } : {}),
            ...(event.clicks !== undefined ? { clicks: event.clicks } : {}),
          })
          .pipe(
            Effect.mapError(
              (cause) =>
                new RemoteDesktopError({
                  reason: "failed",
                  message: "Failed to dispatch mouse click event.",
                  cause,
                }),
            ),
          );
        return;
      }
      case "MouseWheel": {
        if (!options.computerUse) return;
        yield* options.computerUse
          .mouseScroll({
            x: event.x,
            y: event.y,
            deltaX: event.deltaX,
            deltaY: event.deltaY,
          })
          .pipe(
            Effect.mapError(
              (cause) =>
                new RemoteDesktopError({
                  reason: "failed",
                  message: "Failed to dispatch mouse wheel event.",
                  cause,
                }),
            ),
          );
        return;
      }
      case "KeyEvent": {
        if (!options.computerUse) return;
        if (event.text && event.text.length > 0 && options.computerUse.typeText) {
          yield* options.computerUse.typeText({ text: event.text }).pipe(
            Effect.mapError(
              (cause) =>
                new RemoteDesktopError({
                  reason: "failed",
                  message: "Failed to dispatch text input event.",
                  cause,
                }),
            ),
          );
          return;
        }
        yield* options.computerUse
          .keyPress({
            key: event.key,
            ...(event.modifiers !== undefined ? { modifiers: event.modifiers } : {}),
          })
          .pipe(
            Effect.mapError(
              (cause) =>
                new RemoteDesktopError({
                  reason: "failed",
                  message: "Failed to dispatch keyboard event.",
                  cause,
                }),
            ),
          );
        return;
      }
      case "ClipboardPaste": {
        if (options.dispatchClipboardPaste) {
          yield* options.dispatchClipboardPaste(event.text);
          return;
        }
        yield* defaultDispatchClipboardPaste(platform, hostEnv, event.text, options.computerUse);
        return;
      }
    }
  });

  const captureFrameInternal = Effect.fnUntraced(function* (input: {
    readonly sessionId?: string;
    readonly maxWidth?: number;
    readonly quality?: number;
  }): Effect.fn.Return<RemoteDesktopFrame, RemoteDesktopError> {
    const desktopStatus = yield* detectHostDesktopStatus();
    if (desktopStatus === "disabled") {
      return yield* new RemoteDesktopError({
        reason: "disabled",
        message: "Remote desktop is disabled on this host.",
      });
    }
    if (desktopStatus === "no_display") {
      return yield* new RemoteDesktopError({
        reason: "no_display",
        message: "No display is attached to this host.",
      });
    }

    const maxWidth = clampInt(input.maxWidth, DEFAULT_FRAME_MAX_WIDTH, 320, 3840);
    const quality = clampInt(input.quality, DEFAULT_FRAME_QUALITY, 20, 95);

    let captured: NativeRemoteDesktopCapturedFrameData | null = null;
    if (options.captureNativeFrame) {
      captured = yield* options.captureNativeFrame({ maxWidth, quality });
    } else if (options.electronCapturer) {
      captured = yield* Effect.tryPromise({
        try: () => options.electronCapturer!.captureDisplayJpeg(undefined, maxWidth, quality),
        catch: () => null,
      }).pipe(Effect.orElseSucceed(() => null));
    }

    if (captured === null && options.computerUse?.captureScreen) {
      const fromCua = yield* options.computerUse
        .captureScreen()
        .pipe(Effect.orElseSucceed(() => null));
      if (fromCua && typeof fromCua.dataBase64 === "string" && fromCua.dataBase64.length > 0) {
        captured = {
          dataBase64: fromCua.dataBase64,
          width: fromCua.width ?? maxWidth,
          height: fromCua.height ?? Math.round((maxWidth * 9) / 16),
        };
      }
    }

    if (captured === null) {
      captured = yield* defaultCaptureNativeFrame(platform, hostEnv, fs, path, {
        maxWidth,
        quality,
      });
    }

    let seq = 1;
    if (input.sessionId) {
      const session = sessions.get(input.sessionId);
      if (!session || session.state === "closed") {
        return yield* new RemoteDesktopError({
          reason: "session_not_found",
          message: "Remote desktop session not found.",
        });
      }
      session.frameSeq += 1;
      seq = session.frameSeq;
      session.mode = "frame_stream";
      session.state = "connected";
      session.width = captured.width;
      session.height = captured.height;
    }

    return {
      mimeType: "image/jpeg",
      dataBase64: captured.dataBase64,
      width: captured.width,
      height: captured.height,
      seq,
      capturedAt: isoFromMs(yield* currentTimeMillis),
    };
  });

  const appendSignal = (
    session: SessionRecord,
    sender: RemoteDesktopSignalSender,
    signal: RemoteDesktopSignalMessage,
    nowMs: number,
  ): RemoteDesktopSignalEnvelope => {
    const seq = session.nextSeq;
    session.nextSeq += 1;
    const envelope: RemoteDesktopSignalEnvelope = {
      seq,
      sender,
      at: isoFromMs(nowMs),
      signal,
    };
    session.signals.push(envelope);
    while (session.signals.length > REMOTE_DESKTOP_LIMITS.maxSignalsPerSession) {
      session.signals.shift();
    }
    if (signal._tag === "offer") {
      session.mode = "webrtc";
    } else if (signal._tag === "answer") {
      session.mode = "webrtc";
      session.state = "connected";
    } else if (signal._tag === "frame") {
      session.mode = "frame_stream";
      session.state = "connected";
      session.width = signal.width;
      session.height = signal.height;
    }
    return envelope;
  };

  const snapshot = Effect.fn("NativeRemoteDesktop.snapshot")(function* () {
    return yield* lock.withPermits(1)(buildSnapshot());
  });

  const action = Effect.fn("NativeRemoteDesktop.action")(function* (
    input: RemoteDesktopAction,
    context?: NativeRemoteDesktopExecutionContext,
  ): Effect.fn.Return<RemoteDesktopActionResult, RemoteDesktopError> {
    return yield* lock.withPermits(1)(
      Effect.gen(function* () {
        // Guest sessions authenticated via Quick Remote Code are strictly sandboxed to desktop stream/input/disconnect.
        if (context?.guestSessionId !== undefined) {
          const guestSession = sessions.get(context.guestSessionId);
          if (
            !guestSession ||
            !guestSession.guestSandbox ||
            guestSession.state === "closed" ||
            !isActionAllowedForGuest(context.guestSessionId, input)
          ) {
            return yield* new RemoteDesktopError({
              reason: "sandbox_forbidden",
              message:
                "Guest remote desktop sessions are sandboxed to desktop stream and input only.",
            });
          }
        }

        const nowMs = yield* currentTimeMillis;

        switch (input._tag) {
          case "setEnabled": {
            config = { ...config, enabled: input.enabled };
            if (!input.enabled) {
              for (const session of sessions.values()) {
                if (session.guestSandbox) {
                  session.state = "closed";
                }
              }
            }
            yield* persistConfig();
            notifyChanged();
            if (input.enabled && options.relayConfig) {
              yield* syncRelayRegistration();
            }
            return { _tag: "snapshot" as const, snapshot: yield* buildSnapshot() };
          }

          case "rotateRemoteCode": {
            const nextCode = yield* generateFormattedRemoteCode(random);
            config = { ...config, remoteCode: nextCode };
            relayHostSecret = null;
            yield* persistConfig();
            notifyChanged();
            if (config.enabled && options.relayConfig) {
              yield* syncRelayRegistration();
            }
            return { _tag: "snapshot" as const, snapshot: yield* buildSnapshot() };
          }

          case "setAuthMode": {
            config = { ...config, authMode: input.authMode };
            yield* persistConfig();
            notifyChanged();
            if (config.enabled && options.relayConfig) {
              yield* syncRelayRegistration();
            }
            return { _tag: "snapshot" as const, snapshot: yield* buildSnapshot() };
          }

          case "setTempCodeRotation": {
            config = { ...config, tempCodeRotation: input.rotation };
            yield* persistConfig();
            notifyChanged();
            return { _tag: "snapshot" as const, snapshot: yield* buildSnapshot() };
          }

          case "refreshTempCode": {
            const nextTempCode = yield* generateTempCode(random);
            config = {
              ...config,
              tempCode: nextTempCode,
              tempCodeIssuedAtMs: nowMs,
            };
            yield* persistConfig();
            notifyChanged();
            return { _tag: "snapshot" as const, snapshot: yield* buildSnapshot() };
          }

          case "setPermanentPassword": {
            const trimmed = input.password;
            if (trimmed.length < 4) {
              return yield* new RemoteDesktopError({
                reason: "invalid_input",
                message: "Permanent password must be at least 4 characters long.",
              });
            }
            const salt = yield* random.randomBytes(PBKDF2_SALT_BYTES);
            const passwordHash = hashPasswordPbkdf2(trimmed, salt);
            config = {
              ...config,
              permanentPasswordHash: passwordHash,
            };
            yield* persistConfig();
            notifyChanged();
            if (config.enabled && options.relayConfig) {
              yield* syncRelayRegistration();
            }
            return { _tag: "snapshot" as const, snapshot: yield* buildSnapshot() };
          }

          case "clearPermanentPassword": {
            config = {
              ...config,
              permanentPasswordHash: null,
            };
            yield* persistConfig();
            notifyChanged();
            if (config.enabled && options.relayConfig) {
              yield* syncRelayRegistration();
            }
            return { _tag: "snapshot" as const, snapshot: yield* buildSnapshot() };
          }

          case "refreshStatus": {
            if (config.enabled && options.relayConfig) {
              yield* syncRelayRegistration();
            }
            return { _tag: "snapshot" as const, snapshot: yield* buildSnapshot() };
          }

          case "connectByCode": {
            const normalizedRequested = normalizeRemoteDesktopCode(input.remoteCode);
            const formattedRequested = formatRemoteDesktopCode(input.remoteCode);
            if (normalizedRequested === null || formattedRequested === null) {
              return yield* new RemoteDesktopError({
                reason: "invalid_code",
                message: "Remote code must contain exactly 9 digits.",
              });
            }

            const ownNormalized = normalizeRemoteDesktopCode(config.remoteCode);
            const preference = input.transportPreference ?? "prefer_p2p";

            if (normalizedRequested === ownNormalized) {
              if (!config.enabled) {
                return yield* new RemoteDesktopError({
                  reason: "disabled",
                  message: "Remote desktop access is currently disabled on this host.",
                });
              }

              yield* verifyHostPassword(input.password, nowMs);

              const discovered = discoverNetworkEndpoints(getNetworkInterfaces(), preference);
              const transport: RemoteDesktopTransport =
                preference === "force_relay" || discovered.p2pEndpoints.length === 0
                  ? "relay"
                  : "p2p";
              const sessionId = `guest-rd-${Base64Url.encode(yield* random.randomBytes(12))}`;
              const session: SessionRecord = {
                sessionId,
                targetCode: formattedRequested,
                connectedAt: isoFromMs(nowMs),
                guestLabel: input.guestLabel?.trim() || "Guest",
                guestSandbox: true,
                transport,
                mode: "webrtc",
                state: "connecting",
                nextSeq: 1,
                frameSeq: 0,
                lastRelayedSeq: 0,
                signals: [],
              };
              sessions.set(sessionId, session);
              notifyChanged();
              const nextSnap = yield* buildSnapshot();
              return {
                _tag: "session" as const,
                session: serializeActiveSession(session),
                p2pEndpoints: preference === "force_relay" ? [] : [...discovered.p2pEndpoints],
                snapshot: nextSnap,
              };
            }

            if (!options.relayConfig) {
              return yield* new RemoteDesktopError({
                reason: "invalid_code",
                message: "Remote code does not match this host and no relay is configured.",
              });
            }

            const lookup = yield* relayFetch("/v1/remote-desktop/lookup", {
              method: "POST",
              body: encodeJsonUnknown({
                remoteCode: normalizedRequested,
                transportPreference: preference,
                ...(input.guestLabel ? { guestLabel: input.guestLabel } : {}),
              }),
            });
            if (!lookup) {
              return yield* new RemoteDesktopError({
                reason: "relay_unavailable",
                message: "Unable to reach the remote desktop relay.",
              });
            }
            if (lookup.status === 429) {
              return yield* new RemoteDesktopError({
                reason: "locked_out",
                message: "Too many remote code lookups. Please wait before trying again.",
              });
            }
            if (lookup.status === 404) {
              return yield* new RemoteDesktopError({
                reason: "invalid_code",
                message: "Remote desktop code not found or offline.",
              });
            }
            const parsedLookup = yield* decodeRelayLookupResponse(lookup.body).pipe(
              Effect.mapError(
                (cause) =>
                  new RemoteDesktopError({
                    reason: "relay_unavailable",
                    message: "Unexpected response from remote desktop relay.",
                    cause,
                  }),
              ),
            );

            const sessionId = `guest-rd-${Base64Url.encode(yield* random.randomBytes(12))}`;
            const session: SessionRecord = {
              sessionId,
              targetCode: parsedLookup.remoteCode,
              connectedAt: isoFromMs(nowMs),
              guestLabel: input.guestLabel?.trim() || "Guest",
              guestSandbox: true,
              transport: parsedLookup.transport,
              mode: "webrtc",
              state: "connecting",
              relayTicket: parsedLookup.relayTicket,
              remoteSessionId: parsedLookup.sessionId,
              nextSeq: 1,
              frameSeq: 0,
              lastRelayedSeq: 0,
              signals: [],
            };
            sessions.set(sessionId, session);
            notifyChanged();
            const nextSnap = yield* buildSnapshot();
            return {
              _tag: "session" as const,
              session: serializeActiveSession(session),
              p2pEndpoints: [...parsedLookup.p2pEndpoints],
              relayTicket: parsedLookup.relayTicket,
              snapshot: nextSnap,
            };
          }

          case "connectToDevice": {
            const currentSnap = yield* buildSnapshot();
            const target = currentSnap.devices.find((d) => d.deviceId === input.deviceId);
            if (!target) {
              return yield* new RemoteDesktopError({
                reason: "device_not_found",
                message: `Remote device ${input.deviceId} was not found.`,
              });
            }
            if (!target.online) {
              return yield* new RemoteDesktopError({
                reason: "disabled",
                message: `Remote device ${target.name} is offline.`,
              });
            }
            if (target.desktopStatus === "disabled") {
              return yield* new RemoteDesktopError({
                reason: "disabled",
                message: `Remote desktop is disabled on ${target.name}.`,
              });
            }

            const effectivePref =
              input.transportPreference ??
              config.deviceTransportPreferences[target.deviceId] ??
              target.transportPreference;
            const transport: RemoteDesktopTransport =
              effectivePref === "force_relay" || target.p2pEndpoints.length === 0 ? "relay" : "p2p";
            const sessionId = `rd-${Base64Url.encode(yield* random.randomBytes(12))}`;
            const session: SessionRecord = {
              sessionId,
              targetDeviceId: target.deviceId,
              connectedAt: isoFromMs(nowMs),
              guestSandbox: false,
              transport,
              mode: "webrtc",
              state: "connecting",
              nextSeq: 1,
              frameSeq: 0,
              lastRelayedSeq: 0,
              signals: [],
            };
            sessions.set(sessionId, session);
            notifyChanged();
            const nextSnap = yield* buildSnapshot();
            return {
              _tag: "session" as const,
              session: serializeActiveSession(session),
              p2pEndpoints: effectivePref === "force_relay" ? [] : [...target.p2pEndpoints],
              snapshot: nextSnap,
            };
          }

          case "setDeviceTransportPreference": {
            config = {
              ...config,
              deviceTransportPreferences: {
                ...config.deviceTransportPreferences,
                [input.deviceId]: input.preference,
              },
            };
            yield* persistConfig();
            notifyChanged();
            return { _tag: "snapshot" as const, snapshot: yield* buildSnapshot() };
          }

          case "sendSignal": {
            const session = sessions.get(input.sessionId);
            if (!session || session.state === "closed") {
              return yield* new RemoteDesktopError({
                reason: "session_not_found",
                message: "Remote desktop session not found or already closed.",
              });
            }

            const sender: RemoteDesktopSignalSender =
              input.sender ?? (context?.guestSessionId ? "viewer" : "host");
            appendSignal(session, sender, input.signal, nowMs);

            if (input.signal._tag === "control") {
              yield* dispatchControlEvent(input.signal.event);
            }

            if (session.remoteSessionId && session.relayTicket && options.relayConfig) {
              yield* relayFetch(
                `/v1/remote-desktop/signal/${encodeURIComponent(session.remoteSessionId)}`,
                {
                  method: "POST",
                  headers: { "x-relay-ticket": session.relayTicket },
                  body: encodeJsonUnknown({
                    signal: input.signal,
                    sender,
                  }),
                },
              );
            }

            return { _tag: "ok" as const, ok: true };
          }

          case "pollSignals": {
            const session = sessions.get(input.sessionId);
            if (!session || session.state === "closed") {
              return yield* new RemoteDesktopError({
                reason: "session_not_found",
                message: "Remote desktop session not found or already closed.",
              });
            }

            if (session.remoteSessionId && session.relayTicket && options.relayConfig) {
              const relayRes = yield* relayFetch(
                `/v1/remote-desktop/signal/${encodeURIComponent(session.remoteSessionId)}?sinceSeq=${session.lastRelayedSeq}&excludeSelf=1`,
                {
                  method: "GET",
                  headers: { "x-relay-ticket": session.relayTicket },
                },
              );
              if (relayRes && relayRes.status >= 200 && relayRes.status < 300) {
                const decoded = yield* decodeRelayPollResponse(relayRes.body).pipe(Effect.option);
                if (decoded._tag === "Some") {
                  for (const envelope of decoded.value.signals) {
                    appendSignal(session, envelope.sender, envelope.signal, nowMs);
                    if (envelope.seq > session.lastRelayedSeq) {
                      session.lastRelayedSeq = envelope.seq;
                    }
                  }
                }
              }
            }

            const sinceSeq =
              input.sinceSeq !== undefined && input.sinceSeq > 0 ? input.sinceSeq : 0;
            const signals = session.signals.filter((entry) => entry.seq > sinceSeq);
            return {
              _tag: "signals" as const,
              sessionId: session.sessionId,
              signals,
              nextSeq: session.nextSeq,
            };
          }

          case "captureFrame": {
            const frame = yield* captureFrameInternal({
              ...(input.sessionId !== undefined ? { sessionId: input.sessionId } : {}),
              ...(input.maxWidth !== undefined ? { maxWidth: input.maxWidth } : {}),
              ...(input.quality !== undefined ? { quality: input.quality } : {}),
            });
            return { _tag: "frame" as const, frame };
          }

          case "disconnectSession": {
            const session = sessions.get(input.sessionId);
            if (!session) {
              return yield* new RemoteDesktopError({
                reason: "session_not_found",
                message: "Remote desktop session not found.",
              });
            }
            session.state = "closed";
            sessions.delete(input.sessionId);
            notifyChanged();
            return {
              _tag: "ok" as const,
              ok: true,
              ...(context?.guestSessionId === undefined
                ? { snapshot: yield* buildSnapshot() }
                : {}),
            };
          }

          case "openRemoteCli": {
            const currentSnap = yield* buildSnapshot();
            const target = currentSnap.devices.find((d) => d.deviceId === input.deviceId);
            if (!target) {
              return yield* new RemoteDesktopError({
                reason: "device_not_found",
                message: `Remote device ${input.deviceId} was not found.`,
              });
            }
            if (!target.online || target.cliStatus !== "ready") {
              return yield* new RemoteDesktopError({
                reason: "cli_unavailable",
                message: `Remote CLI is unavailable on ${target.name}.`,
              });
            }
            const transport: RemoteDesktopTransport =
              target.transportPreference === "force_relay" || target.p2pEndpoints.length === 0
                ? "relay"
                : "p2p";
            const launchHint =
              target.environmentId !== undefined
                ? `t3-cli://environment/${target.environmentId}`
                : `t3-cli://device/${target.deviceId}`;
            return {
              _tag: "remoteCli" as const,
              deviceId: target.deviceId,
              ...(target.environmentId !== undefined
                ? { environmentId: target.environmentId }
                : {}),
              connectionKind: target.connectionKind,
              transport,
              launchHint,
            };
          }
        }
      }).pipe(
        Effect.mapError((error) =>
          isRemoteDesktopError(error)
            ? error
            : new RemoteDesktopError({
                reason: "failed",
                message: "Remote desktop operation failed.",
                cause: error,
              }),
        ),
      ),
    );
  });

  const isGuestSession = (sessionId: string): boolean => {
    const session = sessions.get(sessionId);
    return Boolean(session && session.guestSandbox && session.state !== "closed");
  };

  return NativeRemoteDesktop.of({
    snapshot,
    action,
    syncRelayRegistration,
    isGuestSession,
  });
});
