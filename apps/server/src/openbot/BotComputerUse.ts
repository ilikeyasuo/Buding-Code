// oxlint-disable effecttsgo/node-builtin-import -- Host desktop capture, CUA driver daemon sockets, and OS-native desktop automation require node:child_process, node:fs, node:module, and node:os.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeModule from "node:module";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import {
  OPENBOT_LOCAL_MEMBER_ID,
  OpenBotChannelError,
  type OpenBotClientActivityRecord,
  type OpenBotComputerUseAction,
  type OpenBotComputerUsePermission,
  type OpenBotComputerUseResult,
  type OpenBotComputerUseSnapshot,
  type OpenBotComputerUseStatus,
  type OpenBotMacAutomationApp,
  OpenBotMacAutomationItem,
  type OpenBotMacAutomationOperation,
  type OpenBotMacAutomationPermissionResult,
  type OpenBotMacAutomationPermissionTarget,
  type OpenBotMacAutomationRule,
  type OpenBotMouseButton,
  type OpenBotScreenCaptureRegion,
  type OpenBotScreenCaptureTarget,
} from "@t3tools/contracts";
import type {
  ComputerUseImage,
  RemoteComputerUseDriver,
} from "@t3tools/openbot-vendor/client-computer";
import {
  caffeinateDisplayHold,
  ComputerUseDisplayAwake,
  createComputerIdle,
  CuaDriverActionTap,
  cuaDriverCommandAlias,
  CuaDriverDaemonClient,
  cuaDriverDrivesWayland,
  CuaDriverRuntime,
  isSupportedCuaDriverTarget,
  parseAnswerLine,
  resolveCuaDriver,
  resolveCuaDriverEndpoint,
  rewriteCallAnswer,
  type CompactScreenshot,
  type CuaDriverRuntimeOptions,
} from "@t3tools/openbot-vendor/cua";
import {
  MAC_AUTOMATION_TARGETS,
  type MacAutomationTarget,
  requestMacAutomation,
} from "@t3tools/openbot-vendor/mac-automation";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import type { AppendAuditInput } from "./BotAdminPolicies.ts";
import type { OpenBotComputerUseContext } from "./DeveloperInstructions.ts";

const requireOptional = NodeModule.createRequire(import.meta.url);
const loadSharp = () => requireOptional("sharp") as typeof import("sharp").default;

const parseJsonUnknown = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown));
const encodeJsonUnknown = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const MacAutomationPayloadSchema = Schema.fromJsonString(
  Schema.Struct({
    items: Schema.Array(OpenBotMacAutomationItem),
    output: Schema.String,
  }),
);
const decodeMacAutomationPayload = Schema.decodeUnknownSync(MacAutomationPayloadSchema);

const WindowBoundsSchema = Schema.fromJsonString(
  Schema.Struct({
    x: Schema.Number,
    y: Schema.Number,
    width: Schema.Number,
    height: Schema.Number,
  }),
);
const decodeWindowBounds = Schema.decodeUnknownSync(WindowBoundsSchema);

const MAC_AUTOMATION_APPS: readonly OpenBotMacAutomationApp[] = [
  "calendar",
  "reminders",
  "notes",
  "contacts",
  "mail",
];

interface StoredComputerUseSettings {
  readonly enabled: boolean;
  readonly allowScreenCapture: boolean;
  readonly allowInputControl: boolean;
  readonly browserProfileAccess: boolean;
  readonly targetApp: string | null;
}

interface StoredMacAutomationFile {
  readonly rules?: ReadonlyArray<{
    readonly app?: unknown;
    readonly allowed?: unknown;
    readonly updatedAt?: unknown;
  }>;
}

export type DesktopControlCommand =
  | { readonly kind: "activateApp"; readonly app: string }
  | { readonly kind: "typeText"; readonly text: string }
  | { readonly kind: "keystroke"; readonly key: string; readonly modifiers?: readonly string[] };

export interface MouseClickInput {
  readonly x: number;
  readonly y: number;
  readonly button?: OpenBotMouseButton;
  readonly clicks?: number;
}

export interface MouseMoveInput {
  readonly x: number;
  readonly y: number;
}

export interface MouseDragInput {
  readonly fromX: number;
  readonly fromY: number;
  readonly toX: number;
  readonly toY: number;
}

export interface MouseScrollInput {
  readonly x: number;
  readonly y: number;
  readonly deltaX: number;
  readonly deltaY: number;
}

export interface RunMacAutomationInput {
  readonly app: OpenBotMacAutomationApp;
  readonly operation: OpenBotMacAutomationOperation;
  readonly query?: string;
  readonly title?: string;
  readonly body?: string;
  readonly dueDate?: string;
}

export interface MacAutomationResult {
  readonly app: OpenBotMacAutomationApp;
  readonly operation: OpenBotMacAutomationOperation;
  readonly items: readonly OpenBotMacAutomationItem[];
  readonly output: string;
}

export interface ReadStructuredTreeInput {
  readonly app?: string;
  readonly query?: string;
  readonly maxElements?: number;
}

export interface CaptureScreenInput {
  readonly target?: OpenBotScreenCaptureTarget;
  readonly displayId?: string;
  readonly windowId?: string;
  readonly region?: OpenBotScreenCaptureRegion;
}

export interface RecordClientActivityInput {
  readonly memberId?: string;
  readonly sessionId?: string;
  readonly idleSeconds: number;
}

export interface CuaCallOptions {
  readonly agentId?: string;
  readonly timeoutMs?: number;
}

export interface BotComputerUseOptions {
  readonly platform?: NodeJS.Platform;
  readonly cuaDriverPath?: string | null;
  readonly hostBundleId?: string;
  readonly drawsCursor?: boolean;
  readonly foregroundInput?: boolean;
  readonly commandAlias?: string | null;
  readonly compactScreenshot?: CompactScreenshot | null;
  readonly actionTap?: CuaDriverActionTap;
  readonly onDiagnostic?: (message: string) => void;
  readonly spawnProcess?: CuaDriverRuntimeOptions["spawnProcess"];
  readonly readPermissions?: CuaDriverRuntimeOptions["readPermissions"];
  readonly waitForSocket?: CuaDriverRuntimeOptions["waitForSocket"];
  readonly cuaCallTimeoutMs?: number;
  readonly maxCaptureFiles?: number;
  readonly captureMaxAgeMs?: number;
  readonly onClientActivity?: (input: {
    readonly sessionId: string;
    readonly memberId: string;
    readonly idleSeconds: number;
  }) => boolean;
  readonly requestMacAutomation?: (
    platform: NodeJS.Platform,
    targets: readonly MacAutomationTarget[],
  ) => Effect.Effect<readonly OpenBotMacAutomationPermissionResult[]>;
  readonly canAgentUseComputer?: (agentId: string) => boolean;
  readonly onAudit?: (entry: AppendAuditInput) => Effect.Effect<void>;
  readonly execCommand?: (
    file: string,
    args: readonly string[],
    options?: {
      readonly timeoutMs?: number;
      readonly env?: Readonly<Record<string, string>>;
    },
  ) => Effect.Effect<string, OpenBotChannelError>;
  readonly findExecutable?: (candidates: readonly string[]) => Effect.Effect<string | null>;
  readonly spawnKeepAwake?: (
    command: string,
    args: readonly string[],
    onExit: () => void,
  ) => { readonly stop: () => void };
}

const CUA_CALL_TIMEOUT_MS = 90_000;
const CUA_BROWSER_PREPARE_TIMEOUT_MS = 150_000;
const CUA_CALL_MAX_BYTES = 48 * 1024 * 1024;
const CUA_SESSION_ID = "t3-computer-use";
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const MAX_IMAGE_PIXELS = 120_000_000;
const SCREENSHOT_JPEG_QUALITY = 85;
const DEFAULT_MAX_CAPTURE_FILES = 50;
const DEFAULT_CAPTURE_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const MAX_CLIENT_ACTIVITY_SESSIONS = 200;
const REMOTE_IMAGE_LIMIT_BASE64 = 700_000;
const REMOTE_IMAGE_QUALITIES = [80, 65, 50, 40] as const;
const REMOTE_IMAGE_RESIZE_STEPS = [
  { side: 1600, quality: 80 },
  { side: 1600, quality: 60 },
  { side: 1280, quality: 60 },
  { side: 1024, quality: 50 },
  { side: 800, quality: 45 },
] as const;

const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isAccessibilityRefusalText = (text: string): boolean =>
  text.includes("kAXErrorAPIDisabled") || text.includes("AXError -25211");

const isCuaUnavailableCause = (cause: unknown): boolean => {
  const code =
    cause instanceof Error && "code" in cause && typeof cause.code === "string"
      ? cause.code
      : undefined;
  if (code === "ENOENT" || code === "ECONNREFUSED" || code === "ENOTSOCK") return true;
  const message = cause instanceof Error ? cause.message : String(cause);
  return (
    message.includes("is not running") ||
    message.includes("ENOENT") ||
    message.includes("ECONNREFUSED")
  );
};

interface ElectronNativeImageLike {
  isEmpty(): boolean;
  getSize(): { readonly width: number; readonly height: number };
  toBitmap(): Buffer;
  toJPEG(quality: number): Buffer;
  resize(options: {
    readonly width: number;
    readonly height: number;
    readonly quality: "good";
  }): ElectronNativeImageLike;
}

const loadElectronNativeImage = (): {
  readonly createFromBuffer: (buffer: Buffer) => ElectronNativeImageLike;
} | null => {
  if (!process.versions.electron) return null;
  try {
    const electron = requireOptional("electron") as {
      readonly nativeImage?: {
        readonly createFromBuffer?: (buffer: Buffer) => ElectronNativeImageLike;
      };
    };
    return typeof electron.nativeImage?.createFromBuffer === "function"
      ? { createFromBuffer: electron.nativeImage.createFromBuffer.bind(electron.nativeImage) }
      : null;
  } catch {
    return null;
  }
};

const hasNoVisiblePixel = (bitmap: Buffer): boolean => {
  for (let index = 3; index < bitmap.length; index += 4) {
    if (bitmap[index] !== 0) return false;
  }
  return true;
};

export const readImageDimensions = (
  data: Uint8Array,
): { readonly width: number; readonly height: number } => {
  const buf = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  if (
    buf.length >= 24 &&
    buf.subarray(0, 8).equals(PNG_SIGNATURE) &&
    buf.subarray(12, 16).toString("ascii") === "IHDR"
  ) {
    return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  }
  if (buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8) {
    let offset = 2;
    while (offset + 9 < buf.length) {
      if (buf[offset] !== 0xff) break;
      const marker = buf[offset + 1] ?? 0;
      if (marker === 0xd9 || marker === 0xda) break;
      const segLength = buf.readUInt16BE(offset + 2);
      if (segLength < 2) break;
      if (
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf)
      ) {
        return {
          height: buf.readUInt16BE(offset + 5),
          width: buf.readUInt16BE(offset + 7),
        };
      }
      offset += 2 + segLength;
    }
  }
  return { width: 0, height: 0 };
};

const execFilePromise = (file: string, args: readonly string[], timeoutMs: number): Promise<void> =>
  new Promise((resolve, reject) => {
    NodeChildProcess.execFile(file, [...args], { timeout: timeoutMs }, (error) => {
      if (error) reject(error);
      else resolve();
    });
  });

export const sipsConvertToJpeg = async (
  input: Buffer,
  quality: number,
  maxSide?: number,
): Promise<Buffer | null> => {
  let tempDir: string | null = null;
  try {
    tempDir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-cua-img-"));
    const inPath = NodePath.join(tempDir, "in.png");
    const outPath = NodePath.join(tempDir, "out.jpg");
    await NodeFSP.writeFile(inPath, input);
    const args = [
      "-s",
      "format",
      "jpeg",
      "-s",
      "formatOptions",
      String(quality),
      ...(maxSide !== undefined ? ["-Z", String(maxSide)] : []),
      inPath,
      "--out",
      outPath,
    ];
    await execFilePromise("/usr/bin/sips", args, 5_000);
    return await NodeFSP.readFile(outPath);
  } catch {
    return null;
  } finally {
    if (tempDir) {
      try {
        await NodeFSP.rm(tempDir, { recursive: true, force: true });
      } catch {
        // ignore temp cleanup failure
      }
    }
  }
};

export const createCompactScreenshot =
  (_platform: NodeJS.Platform): CompactScreenshot =>
  (png: Buffer): Buffer | null => {
    if (png.length < 24 || !png.subarray(0, 8).equals(PNG_SIGNATURE)) return null;
    const width = png.readUInt32BE(16);
    const height = png.readUInt32BE(20);
    if (width === 0 || height === 0 || width * height > MAX_IMAGE_PIXELS) return null;
    const electronImage = loadElectronNativeImage();
    if (electronImage) {
      const image = electronImage.createFromBuffer(png);
      if (image.isEmpty() || hasNoVisiblePixel(image.toBitmap())) return null;
      const jpeg = image.toJPEG(SCREENSHOT_JPEG_QUALITY);
      return jpeg.length > 0 && jpeg.length < png.length ? jpeg : null;
    }
    return null;
  };

export const createCompactScreenshotAsync =
  (platform: NodeJS.Platform) =>
  async (png: Buffer): Promise<Buffer | null> => {
    if (png.length < 24 || !png.subarray(0, 8).equals(PNG_SIGNATURE)) return null;
    const width = png.readUInt32BE(16);
    const height = png.readUInt32BE(20);
    if (width === 0 || height === 0 || width * height > MAX_IMAGE_PIXELS) return null;
    const electronImage = loadElectronNativeImage();
    if (electronImage) {
      const image = electronImage.createFromBuffer(png);
      if (image.isEmpty() || hasNoVisiblePixel(image.toBitmap())) return null;
      const jpeg = image.toJPEG(SCREENSHOT_JPEG_QUALITY);
      return jpeg.length > 0 && jpeg.length < png.length ? jpeg : null;
    }
    if (platform === "darwin") {
      const jpeg = await sipsConvertToJpeg(png, SCREENSHOT_JPEG_QUALITY);
      return jpeg && jpeg.length > 0 && jpeg.length < png.length ? jpeg : null;
    }
    return null;
  };

export const createRemoteComputerUseImageEncoder =
  (_platform: NodeJS.Platform) =>
  (data: Buffer): ComputerUseImage | null => {
    const electronImage = loadElectronNativeImage();
    if (electronImage) {
      const image = electronImage.createFromBuffer(data);
      if (image.isEmpty()) return null;
      const source = image.getSize();
      for (const quality of REMOTE_IMAGE_QUALITIES) {
        const base64 = image.toJPEG(quality).toString("base64");
        if (base64.length <= REMOTE_IMAGE_LIMIT_BASE64) {
          return {
            base64,
            width: source.width,
            height: source.height,
            sourceWidth: source.width,
            sourceHeight: source.height,
          };
        }
      }
      for (const step of REMOTE_IMAGE_RESIZE_STEPS) {
        const scale = Math.min(1, step.side / Math.max(source.width, source.height));
        const width = Math.max(1, Math.round(source.width * scale));
        const height = Math.max(1, Math.round(source.height * scale));
        const sized = scale < 1 ? image.resize({ width, height, quality: "good" }) : image;
        const base64 = sized.toJPEG(step.quality).toString("base64");
        if (base64.length <= REMOTE_IMAGE_LIMIT_BASE64) {
          return {
            base64,
            width,
            height,
            sourceWidth: source.width,
            sourceHeight: source.height,
          };
        }
      }
      return null;
    }

    const source = readImageDimensions(data);
    const base64 = data.toString("base64");
    if (base64.length > REMOTE_IMAGE_LIMIT_BASE64) return null;
    return {
      base64,
      width: source.width,
      height: source.height,
      sourceWidth: source.width,
      sourceHeight: source.height,
    };
  };

export const createRemoteComputerUseImageEncoderAsync =
  (platform: NodeJS.Platform) =>
  async (data: Buffer): Promise<ComputerUseImage | null> => {
    const syncEncoded = createRemoteComputerUseImageEncoder(platform)(data);
    if (syncEncoded) return syncEncoded;
    const source = readImageDimensions(data);
    if (platform === "darwin" && data.length >= 24 && data.subarray(0, 8).equals(PNG_SIGNATURE)) {
      for (const quality of REMOTE_IMAGE_QUALITIES) {
        const jpeg = await sipsConvertToJpeg(data, quality);
        if (!jpeg) break;
        const base64 = jpeg.toString("base64");
        if (base64.length <= REMOTE_IMAGE_LIMIT_BASE64) {
          const dims = readImageDimensions(jpeg);
          return {
            base64,
            width: dims.width || source.width,
            height: dims.height || source.height,
            sourceWidth: source.width,
            sourceHeight: source.height,
          };
        }
      }
      for (const step of REMOTE_IMAGE_RESIZE_STEPS) {
        const jpeg = await sipsConvertToJpeg(data, step.quality, step.side);
        if (!jpeg) break;
        const base64 = jpeg.toString("base64");
        if (base64.length <= REMOTE_IMAGE_LIMIT_BASE64) {
          const dims = readImageDimensions(jpeg);
          return {
            base64,
            width: dims.width || source.width,
            height: dims.height || source.height,
            sourceWidth: source.width,
            sourceHeight: source.height,
          };
        }
      }
    }
    return null;
  };

const compressCaptureImage = async (
  bytes: Uint8Array,
  platform: NodeJS.Platform,
): Promise<{
  readonly bytes: Uint8Array;
  readonly mimeType: "image/jpeg" | "image/png";
  readonly ext: ".jpg" | ".png";
  readonly width: number;
  readonly height: number;
}> => {
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const fallbackDims = readImageDimensions(buf);
  if (buf.length < 24 || !buf.subarray(0, 8).equals(PNG_SIGNATURE)) {
    return {
      bytes: buf,
      mimeType: "image/png",
      ext: ".png",
      width: fallbackDims.width,
      height: fallbackDims.height,
    };
  }
  const headerWidth = buf.readUInt32BE(16);
  const headerHeight = buf.readUInt32BE(20);
  if (headerWidth === 0 || headerHeight === 0 || headerWidth * headerHeight > MAX_IMAGE_PIXELS) {
    return {
      bytes: buf,
      mimeType: "image/png",
      ext: ".png",
      width: headerWidth,
      height: headerHeight,
    };
  }
  try {
    const sharp = loadSharp();
    const meta = await sharp(buf).metadata();
    const width = meta.width ?? headerWidth;
    const height = meta.height ?? headerHeight;
    const jpeg = await sharp(buf).jpeg({ quality: SCREENSHOT_JPEG_QUALITY }).toBuffer();
    if (jpeg.length > 0 && jpeg.length < buf.length) {
      return { bytes: jpeg, mimeType: "image/jpeg", ext: ".jpg", width, height };
    }
    return { bytes: buf, mimeType: "image/png", ext: ".png", width, height };
  } catch {
    if (platform === "darwin") {
      const jpeg = await sipsConvertToJpeg(buf, SCREENSHOT_JPEG_QUALITY);
      if (jpeg && jpeg.length > 0 && jpeg.length < buf.length) {
        return {
          bytes: jpeg,
          mimeType: "image/jpeg",
          ext: ".jpg",
          width: headerWidth,
          height: headerHeight,
        };
      }
    }
    return {
      bytes: buf,
      mimeType: "image/png",
      ext: ".png",
      width: headerWidth,
      height: headerHeight,
    };
  }
};

const extractCuaResultText = (result: unknown): string => {
  if (!isPlainRecord(result)) return "";
  const content = result.content;
  if (!Array.isArray(content)) return "";
  const lines: string[] = [];
  for (const item of content) {
    if (isPlainRecord(item) && item.type === "text" && typeof item.text === "string") {
      lines.push(item.text);
    }
  }
  return lines.join("\n").trim();
};

const extractCuaWindows = (
  payload: unknown,
): { readonly apps: string[]; readonly frontmost: string | null } => {
  if (!isPlainRecord(payload) || !Array.isArray(payload.windows)) {
    return { apps: [], frontmost: null };
  }
  const seen = new Set<string>();
  const apps: string[] = [];
  let frontmost: string | null = null;
  let bestZ = -Infinity;
  for (const entry of payload.windows) {
    if (!isPlainRecord(entry)) continue;
    const name = typeof entry.app_name === "string" ? entry.app_name.trim() : "";
    if (!name || name === "cua-driver") continue;
    if (!seen.has(name)) {
      seen.add(name);
      apps.push(name);
    }
    const zIndex = typeof entry.z_index === "number" ? entry.z_index : 0;
    const onScreen = entry.is_on_screen !== false;
    if (onScreen && zIndex >= bestZ) {
      bestZ = zIndex;
      frontmost = name;
    }
  }
  return { apps, frontmost };
};

const refused = (message: string) => new OpenBotChannelError({ reason: "refused", message });

const execFileAsync = (
  file: string,
  args: readonly string[],
  options?: {
    readonly timeoutMs?: number;
    readonly env?: Readonly<Record<string, string>>;
  },
): Effect.Effect<string, OpenBotChannelError> =>
  Effect.callback<string, OpenBotChannelError>((resume) => {
    const child = NodeChildProcess.execFile(
      file,
      [...args],
      {
        timeout: options?.timeoutMs ?? 15_000,
        maxBuffer: 4 * 1024 * 1024,
        ...(options?.env ? { env: { ...process.env, ...options.env } } : {}),
      },
      (error, stdout, stderr) => {
        if (error) {
          resume(
            Effect.fail(refused(stderr?.trim() || error.message || `Command ${file} failed.`)),
          );
          return;
        }
        resume(Effect.succeed(stdout ?? ""));
      },
    );
    return Effect.sync(() => {
      child.kill();
    });
  });

const spawnBackgroundHold = (
  command: string,
  args: readonly string[],
  onExit: () => void,
): { readonly stop: () => void } => {
  const child = NodeChildProcess.spawn(command, [...args], {
    stdio: "ignore",
    windowsHide: true,
  });
  let stopped = false;
  child.once("exit", () => {
    if (!stopped) onExit();
  });
  child.once("error", () => {
    if (!stopped) onExit();
  });
  return {
    stop: () => {
      if (stopped) return;
      stopped = true;
      child.kill();
    },
  };
};

const isExecutableFile = (candidate: string): Effect.Effect<boolean> =>
  Effect.tryPromise({
    try: () => NodeFSP.access(candidate, NodeFS.constants.X_OK),
    catch: () => null,
  }).pipe(
    Effect.as(true),
    Effect.orElseSucceed(() => false),
  );

const escapeWindowsSendKeys = (text: string): string =>
  text.replace(/[+^%~(){}[\]]/gu, (ch) => `{${ch}}`);

const WINDOWS_SENDKEYS_MAP: Readonly<Record<string, string>> = {
  return: "{ENTER}",
  enter: "{ENTER}",
  tab: "{TAB}",
  space: " ",
  backspace: "{BS}",
  delete: "{BS}",
  forwarddelete: "{DEL}",
  escape: "{ESC}",
  esc: "{ESC}",
  left: "{LEFT}",
  arrowleft: "{LEFT}",
  right: "{RIGHT}",
  arrowright: "{RIGHT}",
  up: "{UP}",
  arrowup: "{UP}",
  down: "{DOWN}",
  arrowdown: "{DOWN}",
  home: "{HOME}",
  end: "{END}",
  pageup: "{PGUP}",
  pagedown: "{PGDN}",
  f1: "{F1}",
  f2: "{F2}",
  f3: "{F3}",
  f4: "{F4}",
  f5: "{F5}",
  f6: "{F6}",
  f7: "{F7}",
  f8: "{F8}",
  f9: "{F9}",
  f10: "{F10}",
  f11: "{F11}",
  f12: "{F12}",
};

const buildWindowsSendKeysChord = (key: string, modifiers?: readonly string[]): string => {
  const prefix = (modifiers ?? [])
    .map((m) => {
      const lower = m.toLowerCase();
      if (lower === "ctrl" || lower === "control" || lower === "cmd" || lower === "command")
        return "^";
      if (lower === "shift") return "+";
      if (lower === "alt" || lower === "option") return "%";
      return "";
    })
    .join("");
  const mapped = WINDOWS_SENDKEYS_MAP[key.toLowerCase()] ?? escapeWindowsSendKeys(key);
  return `${prefix}${mapped}`;
};

const LINUX_XDOTOOL_MOD_MAP: Readonly<Record<string, string>> = {
  ctrl: "ctrl",
  control: "ctrl",
  shift: "shift",
  alt: "alt",
  option: "alt",
  cmd: "super",
  command: "super",
  meta: "super",
  super: "super",
};

const LINUX_XDOTOOL_KEY_MAP: Readonly<Record<string, string>> = {
  return: "Return",
  enter: "Return",
  tab: "Tab",
  space: "space",
  backspace: "BackSpace",
  delete: "BackSpace",
  forwarddelete: "Delete",
  escape: "Escape",
  esc: "Escape",
  left: "Left",
  arrowleft: "Left",
  right: "Right",
  arrowright: "Right",
  up: "Up",
  arrowup: "Up",
  down: "Down",
  arrowdown: "Down",
  home: "Home",
  end: "End",
  pageup: "Page_Up",
  pagedown: "Page_Down",
  f1: "F1",
  f2: "F2",
  f3: "F3",
  f4: "F4",
  f5: "F5",
  f6: "F6",
  f7: "F7",
  f8: "F8",
  f9: "F9",
  f10: "F10",
  f11: "F11",
  f12: "F12",
};

const buildLinuxKeyCombo = (key: string, modifiers?: readonly string[]): string => {
  const mods = (modifiers ?? [])
    .map((m) => LINUX_XDOTOOL_MOD_MAP[m.toLowerCase()])
    .filter((v): v is string => v !== undefined);
  const mappedKey = LINUX_XDOTOOL_KEY_MAP[key.toLowerCase()] ?? key;
  return mods.length > 0 ? `${mods.join("+")}+${mappedKey}` : mappedKey;
};

const PS_CAPTURE_SCRIPT = `
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$outPath = $env:OPENBOT_CUA_OUT
$targetApp = $env:OPENBOT_CUA_TARGET
$displayId = $env:OPENBOT_CUA_DISPLAY_ID
$regionRaw = $env:OPENBOT_CUA_REGION
$bounds = [System.Windows.Forms.SystemInformation]::VirtualScreen
if ($regionRaw) {
  $parts = $regionRaw.Split(",")
  if ($parts.Length -eq 4) {
    $bounds = New-Object System.Drawing.Rectangle([int]$parts[0], [int]$parts[1], [int]$parts[2], [int]$parts[3])
  }
} elseif ($displayId) {
  $screens = [System.Windows.Forms.Screen]::AllScreens
  $match = $screens | Where-Object { $_.DeviceName -ieq $displayId } | Select-Object -First 1
  if (-not $match) {
    $idx = 0
    if ([int]::TryParse($displayId, [ref]$idx) -and $idx -ge 1 -and $idx -le $screens.Length) {
      $match = $screens[$idx - 1]
    }
  }
  if ($match) { $bounds = $match.Bounds }
} elseif ($targetApp) {
  Add-Type @"
using System;
using System.Runtime.InteropServices;
public class OpenBotWinRect {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);
}
"@
  $proc = Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and ($_.ProcessName -ieq $targetApp -or $_.MainWindowTitle -like "*$targetApp*") } | Select-Object -First 1
  if ($proc) {
    $rect = New-Object OpenBotWinRect+RECT
    if ([OpenBotWinRect]::GetWindowRect($proc.MainWindowHandle, [ref]$rect) -and ($rect.Right -gt $rect.Left) -and ($rect.Bottom -gt $rect.Top)) {
      $bounds = New-Object System.Drawing.Rectangle($rect.Left, $rect.Top, ($rect.Right - $rect.Left), ($rect.Bottom - $rect.Top))
    }
  }
}
$bmp = New-Object System.Drawing.Bitmap($bounds.Width, $bounds.Height)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen($bounds.Location, [System.Drawing.Point]::Empty, $bounds.Size)
$bmp.Save($outPath, [System.Drawing.Imaging.ImageFormat]::Png)
$g.Dispose()
$bmp.Dispose()
`;

const PS_LIST_WINDOWS_SCRIPT = `
Add-Type @"
using System;
using System.Text;
using System.Runtime.InteropServices;
public class OpenBotWinList {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);
}
"@
$procs = Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle }
$apps = @($procs | Select-Object -ExpandProperty ProcessName -Unique)
$fg = [OpenBotWinList]::GetForegroundWindow()
$fgPid = [uint32]0
[void][OpenBotWinList]::GetWindowThreadProcessId($fg, [ref]$fgPid)
$frontmost = $null
if ($fgPid -gt 0) {
  $fgProc = Get-Process -Id $fgPid -ErrorAction SilentlyContinue
  if ($fgProc) { $frontmost = $fgProc.ProcessName }
}
if (-not $frontmost -and $fg -ne [IntPtr]::Zero) {
  $sb = New-Object System.Text.StringBuilder 512
  [void][OpenBotWinList]::GetWindowText($fg, $sb, $sb.Capacity)
  $t = $sb.ToString().Trim()
  if ($t) { $frontmost = $t }
}
@{ apps = $apps; frontmost = $frontmost } | ConvertTo-Json -Compress
`;

const PS_ACTIVATE_APP_SCRIPT = `
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class OpenBotWinFocus {
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
}
"@
$target = $env:OPENBOT_CUA_TARGET
$proc = Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and ($_.ProcessName -ieq $target -or $_.MainWindowTitle -like "*$target*") } | Select-Object -First 1
if (-not $proc) { throw "Application window not found: $target" }
[void][OpenBotWinFocus]::ShowWindow($proc.MainWindowHandle, 9)
[void][OpenBotWinFocus]::SetForegroundWindow($proc.MainWindowHandle)
`;

const PS_SENDKEYS_SCRIPT = `
Add-Type -AssemblyName System.Windows.Forms
[System.Windows.Forms.SendKeys]::SendWait($env:OPENBOT_CUA_KEYS)
`;

const PS_MOUSE_CLICK_SCRIPT = `
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class OpenBotMouseClick {
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, uint dx, uint dy, int dwData, UIntPtr dwExtraInfo);
}
"@
$x = [int][Math]::Round([double]$env:OPENBOT_CUA_X)
$y = [int][Math]::Round([double]$env:OPENBOT_CUA_Y)
$btn = $env:OPENBOT_CUA_BTN
$clicks = [int]$env:OPENBOT_CUA_CLICKS
$down = 0x0002; $up = 0x0004
if ($btn -eq "right") { $down = 0x0008; $up = 0x0010 }
elseif ($btn -eq "middle") { $down = 0x0020; $up = 0x0040 }
[void][OpenBotMouseClick]::SetCursorPos($x, $y)
for ($i = 0; $i -lt $clicks; $i++) {
  [OpenBotMouseClick]::mouse_event($down, 0, 0, 0, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 30
  [OpenBotMouseClick]::mouse_event($up, 0, 0, 0, [UIntPtr]::Zero)
  if ($i -lt ($clicks - 1)) { Start-Sleep -Milliseconds 40 }
}
`;

const PS_MOUSE_MOVE_SCRIPT = `
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class OpenBotMouseMove {
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
}
"@
[void][OpenBotMouseMove]::SetCursorPos([int][Math]::Round([double]$env:OPENBOT_CUA_X), [int][Math]::Round([double]$env:OPENBOT_CUA_Y))
`;

const PS_MOUSE_DRAG_SCRIPT = `
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class OpenBotMouseDrag {
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, uint dx, uint dy, int dwData, UIntPtr dwExtraInfo);
}
"@
$fx = [double]$env:OPENBOT_CUA_FX; $fy = [double]$env:OPENBOT_CUA_FY
$tx = [double]$env:OPENBOT_CUA_TX; $ty = [double]$env:OPENBOT_CUA_TY
[void][OpenBotMouseDrag]::SetCursorPos([int][Math]::Round($fx), [int][Math]::Round($fy))
Start-Sleep -Milliseconds 20
[OpenBotMouseDrag]::mouse_event(0x0002, 0, 0, 0, [UIntPtr]::Zero)
for ($i = 1; $i -le 10; $i++) {
  $t = $i / 10.0
  [void][OpenBotMouseDrag]::SetCursorPos([int][Math]::Round($fx + ($tx - $fx) * $t), [int][Math]::Round($fy + ($ty - $fy) * $t))
  Start-Sleep -Milliseconds 15
}
[OpenBotMouseDrag]::mouse_event(0x0004, 0, 0, 0, [UIntPtr]::Zero)
`;

const PS_MOUSE_SCROLL_SCRIPT = `
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class OpenBotMouseScroll {
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, uint dx, uint dy, int dwData, UIntPtr dwExtraInfo);
}
"@
[void][OpenBotMouseScroll]::SetCursorPos([int][Math]::Round([double]$env:OPENBOT_CUA_X), [int][Math]::Round([double]$env:OPENBOT_CUA_Y))
$dy = [int][Math]::Round([double]$env:OPENBOT_CUA_DY)
$dx = [int][Math]::Round([double]$env:OPENBOT_CUA_DX)
if ($dy -ne 0) { [OpenBotMouseScroll]::mouse_event(0x0800, 0, 0, $dy, [UIntPtr]::Zero) }
if ($dx -ne 0) { [OpenBotMouseScroll]::mouse_event(0x1000, 0, 0, $dx, [UIntPtr]::Zero) }
`;

const PS_IDLE_TIME_SCRIPT = `
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class OpenBotIdleTime {
  [StructLayout(LayoutKind.Sequential)] public struct LASTINPUTINFO { public uint cbSize; public uint dwTime; }
  [DllImport("user32.dll")] public static extern bool GetLastInputInfo(ref LASTINPUTINFO plii);
}
"@
$info = New-Object OpenBotIdleTime+LASTINPUTINFO
$info.cbSize = [uint32][System.Runtime.InteropServices.Marshal]::SizeOf($info)
if ([OpenBotIdleTime]::GetLastInputInfo([ref]$info)) {
  $ms = ([uint32][Environment]::TickCount) - $info.dwTime
  [Math]::Floor($ms / 1000)
} else { 0 }
`;

const PS_KEEP_AWAKE_SCRIPT = `
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class OpenBotAwake {
  [DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint esFlags);
}
"@
[void][OpenBotAwake]::SetThreadExecutionState(0x80000003)
while ($true) { Start-Sleep -Seconds 30 }
`;

const WindowsListPayloadSchema = Schema.fromJsonString(
  Schema.Struct({
    apps: Schema.Union([Schema.Array(Schema.String), Schema.String, Schema.Null]),
    frontmost: Schema.NullOr(Schema.String),
  }),
);
const decodeWindowsListPayload = Schema.decodeUnknownSync(WindowsListPayloadSchema);

const JXA_MODIFIER_MAP: Readonly<Record<string, string>> = {
  command: "command down",
  cmd: "command down",
  shift: "shift down",
  option: "option down",
  alt: "option down",
  control: "control down",
  ctrl: "control down",
};

const JXA_TYPE_TEXT_SCRIPT = `
function run(argv) {
  const text = String(argv[0] || "");
  if (!text) return "ok";
  const se = Application("System Events");
  se.keystroke(text);
  return "ok";
}
`;

const JXA_KEY_PRESS_SCRIPT = `
function run(argv) {
  const key = String(argv[0] || "");
  if (!key) throw new Error("Key is required.");
  const mods = argv.slice(1).filter(Boolean);
  const se = Application("System Events");
  const keyCodes = {
    return: 36,
    enter: 36,
    tab: 48,
    space: 49,
    backspace: 51,
    delete: 51,
    forwarddelete: 117,
    escape: 53,
    esc: 53,
    left: 123,
    arrowleft: 123,
    right: 124,
    arrowright: 124,
    down: 125,
    arrowdown: 125,
    up: 126,
    arrowup: 126,
    home: 115,
    end: 119,
    pageup: 116,
    pagedown: 121,
    f1: 122,
    f2: 120,
    f3: 99,
    f4: 118,
    f5: 96,
    f6: 97,
    f7: 98,
    f8: 100,
    f9: 101,
    f10: 109,
    f11: 103,
    f12: 111
  };
  const mappedCode = keyCodes[key.toLowerCase()];
  if (mappedCode !== undefined) {
    if (mods.length > 0) {
      se.keyCode(mappedCode, { using: mods });
    } else {
      se.keyCode(mappedCode);
    }
  } else if (mods.length > 0) {
    se.keystroke(key, { using: mods });
  } else {
    se.keystroke(key);
  }
  return "ok";
}
`;

const JXA_MOUSE_CLICK_SCRIPT = `
function run(argv) {
  ObjC.import("CoreGraphics");
  const x = Number(argv[0]);
  const y = Number(argv[1]);
  const button = String(argv[2] || "left");
  const clicks = Math.max(1, Math.min(3, Math.floor(Number(argv[3] || "1"))));
  const pt = $.CGPointMake(x, y);
  let downType = $.kCGEventLeftMouseDown;
  let upType = $.kCGEventLeftMouseUp;
  let btn = $.kCGMouseButtonLeft;
  if (button === "right") {
    downType = $.kCGEventRightMouseDown;
    upType = $.kCGEventRightMouseUp;
    btn = $.kCGMouseButtonRight;
  } else if (button === "middle") {
    downType = $.kCGEventOtherMouseDown;
    upType = $.kCGEventOtherMouseUp;
    btn = $.kCGMouseButtonCenter;
  }
  const move = $.CGEventCreateMouseEvent(null, $.kCGEventMouseMoved, pt, btn);
  $.CGEventPost($.kCGHIDEventTap, move);
  for (let i = 1; i <= clicks; i++) {
    const down = $.CGEventCreateMouseEvent(null, downType, pt, btn);
    $.CGEventSetIntegerValueField(down, $.kCGMouseEventClickState, i);
    const up = $.CGEventCreateMouseEvent(null, upType, pt, btn);
    $.CGEventSetIntegerValueField(up, $.kCGMouseEventClickState, i);
    $.CGEventPost($.kCGHIDEventTap, down);
    delay(0.03);
    $.CGEventPost($.kCGHIDEventTap, up);
    if (i < clicks) delay(0.04);
  }
  return "ok";
}
`;

const JXA_MOUSE_MOVE_SCRIPT = `
function run(argv) {
  ObjC.import("CoreGraphics");
  const x = Number(argv[0]);
  const y = Number(argv[1]);
  const pt = $.CGPointMake(x, y);
  const ev = $.CGEventCreateMouseEvent(null, $.kCGEventMouseMoved, pt, $.kCGMouseButtonLeft);
  $.CGEventPost($.kCGHIDEventTap, ev);
  return "ok";
}
`;

const JXA_MOUSE_DRAG_SCRIPT = `
function run(argv) {
  ObjC.import("CoreGraphics");
  const fromX = Number(argv[0]);
  const fromY = Number(argv[1]);
  const toX = Number(argv[2]);
  const toY = Number(argv[3]);
  const start = $.CGPointMake(fromX, fromY);
  const end = $.CGPointMake(toX, toY);
  $.CGEventPost($.kCGHIDEventTap, $.CGEventCreateMouseEvent(null, $.kCGEventMouseMoved, start, $.kCGMouseButtonLeft));
  delay(0.02);
  $.CGEventPost($.kCGHIDEventTap, $.CGEventCreateMouseEvent(null, $.kCGEventLeftMouseDown, start, $.kCGMouseButtonLeft));
  const steps = 10;
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const pt = $.CGPointMake(fromX + (toX - fromX) * t, fromY + (toY - fromY) * t);
    $.CGEventPost($.kCGHIDEventTap, $.CGEventCreateMouseEvent(null, $.kCGEventLeftMouseDragged, pt, $.kCGMouseButtonLeft));
    delay(0.015);
  }
  $.CGEventPost($.kCGHIDEventTap, $.CGEventCreateMouseEvent(null, $.kCGEventLeftMouseUp, end, $.kCGMouseButtonLeft));
  return "ok";
}
`;

const JXA_MOUSE_SCROLL_SCRIPT = `
function run(argv) {
  ObjC.import("CoreGraphics");
  const x = Number(argv[0]);
  const y = Number(argv[1]);
  const deltaX = Math.round(Number(argv[2]));
  const deltaY = Math.round(Number(argv[3]));
  const pt = $.CGPointMake(x, y);
  $.CGEventPost($.kCGHIDEventTap, $.CGEventCreateMouseEvent(null, $.kCGEventMouseMoved, pt, $.kCGMouseButtonLeft));
  const ev = $.CGEventCreateScrollWheelEvent(null, $.kCGScrollEventUnitPixel, 2, deltaY, deltaX);
  $.CGEventPost($.kCGHIDEventTap, ev);
  return "ok";
}
`;

const JXA_WINDOW_BOUNDS_SCRIPT = `
function run(argv) {
  const appName = String(argv[0] || "");
  if (!appName) return "";
  const se = Application("System Events");
  const proc = se.applicationProcesses.byName(appName);
  if (!proc.exists()) return "";
  const wins = proc.windows();
  if (!wins || wins.length === 0) return "";
  const pos = wins[0].position();
  const sz = wins[0].size();
  return JSON.stringify({ x: Number(pos[0]), y: Number(pos[1]), width: Number(sz[0]), height: Number(sz[1]) });
}
`;

const JXA_MAC_AUTOMATION_SCRIPT = `
function run(argv) {
  const appKind = String(argv[0] || "");
  const operation = String(argv[1] || "");
  const query = String(argv[2] || "").trim();
  const title = String(argv[3] || "").trim();
  const body = String(argv[4] || "");
  const dueDateRaw = String(argv[5] || "").trim();
  const queryLower = query.toLowerCase();
  const MAX_ITEMS = 30;

  function iso(value) {
    try {
      if (!value) return undefined;
      const d = value instanceof Date ? value : new Date(value);
      return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
    } catch (_) {
      return undefined;
    }
  }

  function escapeHtml(text) {
    return String(text)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/\\n/g, "<br>");
  }

  function parseDateOrNull(raw) {
    if (!raw) return null;
    const d = new Date(raw);
    return Number.isNaN(d.getTime()) ? null : d;
  }

  const items = [];

  if (appKind === "calendar") {
    const app = Application("Calendar");
    if (operation === "create") {
      if (!title) throw new Error("title is required to create a calendar event.");
      const cals = app.calendars();
      if (!cals.length) throw new Error("No calendars available in Calendar.app.");
      let targetCal = cals[0];
      for (const c of cals) {
        try {
          if (c.writable()) { targetCal = c; break; }
        } catch (_) {}
      }
      const start = parseDateOrNull(dueDateRaw) || new Date(Date.now() + 3600000);
      const end = new Date(start.getTime() + 3600000);
      const ev = app.Event({ summary: title, description: body, startDate: start, endDate: end });
      targetCal.events.push(ev);
      const created = { title, subtitle: targetCal.name(), body: body || undefined, date: iso(start) };
      return JSON.stringify({ items: [created], output: "Created calendar event: " + title });
    }
    const cals = app.calendars();
    for (const cal of cals) {
      if (items.length >= MAX_ITEMS) break;
      const calName = cal.name();
      let events = [];
      try { events = cal.events(); } catch (_) { events = []; }
      for (let i = 0; i < events.length && items.length < MAX_ITEMS; i++) {
        const ev = events[i];
        const summary = String(ev.summary() || "");
        let desc = "";
        try { desc = String(ev.description() || ""); } catch (_) {}
        if (operation === "search" && !summary.toLowerCase().includes(queryLower) && !desc.toLowerCase().includes(queryLower)) {
          continue;
        }
        items.push({
          id: String(ev.uid() || ""),
          title: summary || "(Untitled event)",
          subtitle: calName,
          body: desc ? desc.slice(0, 300) : undefined,
          date: iso(ev.startDate()),
        });
      }
    }
    return JSON.stringify({ items, output: "Found " + items.length + " calendar event(s)." });
  }

  if (appKind === "reminders") {
    const app = Application("Reminders");
    if (operation === "create") {
      if (!title) throw new Error("title is required to create a reminder.");
      const lists = app.lists();
      if (!lists.length) throw new Error("No reminder lists available in Reminders.app.");
      const props = { name: title };
      if (body) props.body = body;
      const due = parseDateOrNull(dueDateRaw);
      if (due) props.dueDate = due;
      const rem = app.Reminder(props);
      lists[0].reminders.push(rem);
      return JSON.stringify({
        items: [{ title, subtitle: lists[0].name(), body: body || undefined, date: due ? iso(due) : undefined }],
        output: "Created reminder: " + title,
      });
    }
    const lists = app.lists();
    for (const list of lists) {
      if (items.length >= MAX_ITEMS) break;
      const listName = list.name();
      let rems = [];
      try { rems = list.reminders.whose({ completed: false })(); } catch (_) { rems = []; }
      for (let i = 0; i < rems.length && items.length < MAX_ITEMS; i++) {
        const rem = rems[i];
        const name = String(rem.name() || "");
        let remBody = "";
        try { remBody = String(rem.body() || ""); } catch (_) {}
        if (operation === "search" && !name.toLowerCase().includes(queryLower) && !remBody.toLowerCase().includes(queryLower)) {
          continue;
        }
        let due;
        try { due = iso(rem.dueDate()); } catch (_) {}
        items.push({
          id: String(rem.id() || ""),
          title: name || "(Untitled reminder)",
          subtitle: listName,
          body: remBody ? remBody.slice(0, 300) : undefined,
          date: due,
        });
      }
    }
    return JSON.stringify({ items, output: "Found " + items.length + " reminder(s)." });
  }

  if (appKind === "notes") {
    const app = Application("Notes");
    if (operation === "create") {
      if (!title) throw new Error("title is required to create a note.");
      const html = "<div><h1>" + escapeHtml(title) + "</h1>" + (body ? "<div>" + escapeHtml(body) + "</div>" : "") + "</div>";
      const note = app.Note({ name: title, body: html });
      const folders = app.folders();
      if (folders.length > 0) {
        folders[0].notes.push(note);
      } else {
        app.notes.push(note);
      }
      return JSON.stringify({
        items: [{ title, body: body || undefined }],
        output: "Created note: " + title,
      });
    }
    const notes = app.notes();
    for (let i = 0; i < notes.length && items.length < MAX_ITEMS; i++) {
      const note = notes[i];
      const name = String(note.name() || "");
      let plain = "";
      try { plain = String(note.plaintext() || ""); } catch (_) {}
      if (operation === "search" && !name.toLowerCase().includes(queryLower) && !plain.toLowerCase().includes(queryLower)) {
        continue;
      }
      items.push({
        id: String(note.id() || ""),
        title: name || "(Untitled note)",
        body: plain ? plain.slice(0, 300) : undefined,
        date: iso(note.modificationDate()),
      });
    }
    return JSON.stringify({ items, output: "Found " + items.length + " note(s)." });
  }

  if (appKind === "contacts") {
    const app = Application("Contacts");
    if (operation === "create") {
      if (!title) throw new Error("title (full name) is required to create a contact.");
      const parts = title.split(/\\s+/);
      const firstName = parts[0] || title;
      const lastName = parts.slice(1).join(" ");
      const person = app.Person({ firstName: firstName, lastName: lastName, note: body || "" });
      app.people.push(person);
      if (query && query.includes("@")) {
        person.emails.push(app.Email({ label: "work", value: query }));
      }
      app.save();
      return JSON.stringify({
        items: [{ title, subtitle: query || undefined, body: body || undefined }],
        output: "Created contact: " + title,
      });
    }
    const people = app.people();
    for (let i = 0; i < people.length && items.length < MAX_ITEMS; i++) {
      const person = people[i];
      const name = String(person.name() || "");
      let org = "";
      try { org = String(person.organization() || ""); } catch (_) {}
      let email = "";
      try {
        const emails = person.emails();
        if (emails.length > 0) email = String(emails[0].value() || "");
      } catch (_) {}
      let phone = "";
      try {
        const phones = person.phones();
        if (phones.length > 0) phone = String(phones[0].value() || "");
      } catch (_) {}
      const haystack = [name, org, email, phone].join(" ").toLowerCase();
      if (operation === "search" && !haystack.includes(queryLower)) continue;
      items.push({
        id: String(person.id() || ""),
        title: name || "(Unnamed contact)",
        subtitle: [email, phone, org].filter(Boolean).join(" · ") || undefined,
      });
    }
    return JSON.stringify({ items, output: "Found " + items.length + " contact(s)." });
  }

  if (appKind === "mail") {
    const app = Application("Mail");
    if (operation === "create") {
      if (!title) throw new Error("title (subject) is required to create a mail draft.");
      const draft = app.OutgoingMessage({ subject: title, content: body || "", visible: true });
      app.outgoingMessages.push(draft);
      if (query && query.includes("@")) {
        draft.toRecipients.push(app.ToRecipient({ address: query }));
      }
      return JSON.stringify({
        items: [{ title, subtitle: query || undefined, body: body || undefined }],
        output: "Created Mail draft: " + title,
      });
    }
    const messages = app.inbox.messages();
    const limit = Math.min(messages.length, operation === "search" ? 200 : MAX_ITEMS);
    for (let i = 0; i < limit && items.length < MAX_ITEMS; i++) {
      const msg = messages[i];
      const subject = String(msg.subject() || "");
      const sender = String(msg.sender() || "");
      if (operation === "search" && !subject.toLowerCase().includes(queryLower) && !sender.toLowerCase().includes(queryLower)) {
        continue;
      }
      items.push({
        id: String(msg.id() || ""),
        title: subject || "(No subject)",
        subtitle: sender || undefined,
        date: iso(msg.dateReceived()),
      });
    }
    return JSON.stringify({ items, output: "Found " + items.length + " mail message(s)." });
  }

  throw new Error("Unsupported macOS automation app: " + appKind);
}
`;

const assertFiniteNumber = (value: number, label: string) =>
  Number.isFinite(value) ? Effect.void : Effect.fail(refused(`${label} must be a finite number.`));

const defaultMacRules = (): Record<OpenBotMacAutomationApp, OpenBotMacAutomationRule> => ({
  calendar: { app: "calendar", allowed: false, updatedAt: "" },
  reminders: { app: "reminders", allowed: false, updatedAt: "" },
  notes: { app: "notes", allowed: false, updatedAt: "" },
  contacts: { app: "contacts", allowed: false, updatedAt: "" },
  mail: { app: "mail", allowed: false, updatedAt: "" },
});

const isMacAutomationApp = (value: unknown): value is OpenBotMacAutomationApp =>
  typeof value === "string" && (MAC_AUTOMATION_APPS as readonly string[]).includes(value);

export const makeBotComputerUse = Effect.fn("OpenBot.computerUse")(function* (
  stateDir: string,
  changed: () => void,
  options?: BotComputerUseOptions,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const random = yield* SecureRandom.SecureRandom;
  const filePath = path.join(stateDir, "openbot-computer-use.json");
  const macRulesPath = path.join(stateDir, "openbot-mac-automation.json");
  const capturesDir = path.join(stateDir, "openbot-captures");
  const lock = Semaphore.makeUnsafe(1);
  const audit = (entry: AppendAuditInput) =>
    options?.onAudit ? options.onAudit(entry).pipe(Effect.ignore) : Effect.void;
  const assertAgentAllowed = (agentId: string): Effect.Effect<void, OpenBotChannelError> =>
    options?.canAgentUseComputer?.(agentId) === false
      ? Effect.fail(refused("Computer Use is disabled for this agent by host admin policy."))
      : Effect.void;

  const hostPlatform = yield* HostProcess.Platform;
  const platform = options?.platform ?? hostPlatform;
  const architecture = yield* HostProcess.Architecture;
  const homeDirectory = yield* HostProcess.HomeDirectory;
  const env = yield* HostProcess.Environment;
  const cuaSupported = isSupportedCuaDriverTarget(platform, architecture);

  const execCmd = options?.execCommand ?? execFileAsync;
  const spawnHold = options?.spawnKeepAwake ?? spawnBackgroundHold;

  const findBin: (candidates: readonly string[]) => Effect.Effect<string | null> =
    options?.findExecutable ??
    ((candidates) =>
      Effect.gen(function* () {
        const pathDelimiter = platform === "win32" ? ";" : ":";
        const pathEntries = (env.PATH ?? "")
          .split(pathDelimiter)
          .map((entry) => entry.trim())
          .filter(Boolean);
        for (const candidate of candidates) {
          if (path.isAbsolute(candidate)) {
            if (yield* isExecutableFile(candidate)) return candidate;
            continue;
          }
          for (const dir of pathEntries) {
            const full = path.join(dir, candidate);
            if (yield* isExecutableFile(full)) return full;
          }
        }
        return null;
      }));

  const resolveOverridePath = (raw: string | undefined): string | undefined => {
    const trimmed = raw?.trim();
    if (!trimmed) return undefined;
    return path.isAbsolute(trimmed) ? trimmed : path.resolve(process.cwd(), trimmed);
  };

  const cuaDriverName = platform === "win32" ? "cua-driver.exe" : "cua-driver";
  const packagedResourcesPath = (process as NodeJS.Process & { readonly resourcesPath?: string })
    .resourcesPath;

  const discoverCuaDriver = Effect.gen(function* () {
    const overrides = [
      resolveOverridePath(env.T3_CUA_DRIVER_PATH),
      resolveOverridePath(env.OPENBOT_CUA_DRIVER_PATH),
    ];
    for (const override of overrides) {
      if (override && (yield* isExecutableFile(override))) {
        return override;
      }
    }

    if (packagedResourcesPath) {
      const packagedHit = yield* resolveCuaDriver({
        isPackaged: true,
        resourcesPath: packagedResourcesPath,
        sourceRoot: process.cwd(),
        platform,
        architecture,
        homeDirectory,
        pathVariable: env.PATH ?? null,
      });
      if (packagedHit) return packagedHit;
    }

    const fromVendor = yield* resolveCuaDriver({
      isPackaged: false,
      resourcesPath: packagedResourcesPath ?? stateDir,
      sourceRoot: process.cwd(),
      platform,
      architecture,
      homeDirectory,
      pathVariable: env.PATH ?? null,
      overrides,
      installDirectory: env.CUA_DRIVER_INSTALL_DIR,
      localAppDataDirectory: env.LOCALAPPDATA,
      applicationsDirectory: "/Applications",
    });
    if (fromVendor) return fromVendor;

    const stateCandidates = [
      path.join(stateDir, "build", "cua-driver", platform, architecture, cuaDriverName),
      path.join(stateDir, "cua-driver", platform, architecture, cuaDriverName),
      path.join(stateDir, "cua-driver", cuaDriverName),
      path.join(stateDir, "bin", cuaDriverName),
    ];
    for (const candidate of stateCandidates) {
      if (yield* isExecutableFile(candidate)) return candidate;
    }
    return null;
  });

  const cuaDriverPath =
    options?.cuaDriverPath !== undefined ? options.cuaDriverPath : yield* discoverCuaDriver;

  const cuaDriverAvailable = cuaDriverPath !== null;
  const supported =
    platform === "darwin" || platform === "linux" || platform === "win32" || cuaDriverAvailable;

  const cuaEndpoint = yield* resolveCuaDriverEndpoint({
    platform,
    userDataPath: stateDir,
    temporaryDirectory: NodeOS.tmpdir(),
    runtimeDirectory: env.XDG_RUNTIME_DIR,
  }).pipe(Effect.orElseSucceed(() => null));

  const onWayland = cuaDriverDrivesWayland(platform);
  const foregroundInput = options?.foregroundInput ?? (platform === "linux" && !onWayland);
  const drawsCursor = options?.drawsCursor ?? (platform !== "linux" || onWayland);
  const compactScreenshotFn =
    options?.compactScreenshot !== undefined
      ? options.compactScreenshot
      : createCompactScreenshot(platform);
  const actionTap =
    options?.actionTap ??
    new CuaDriverActionTap(Date.now, undefined, compactScreenshotFn, foregroundInput);
  const commandAlias =
    options?.commandAlias !== undefined
      ? options.commandAlias
      : cuaDriverCommandAlias({
          platform,
          isPackaged: Boolean(packagedResourcesPath),
          appImagePath: env.APPIMAGE ?? null,
          userDataPath: stateDir,
        });

  const cuaRuntime =
    cuaEndpoint !== null
      ? new CuaDriverRuntime({
          actionTap,
          executable: cuaDriverPath,
          resolveExecutable: () => discoverCuaDriver,
          commandAlias,
          endpoint: cuaEndpoint,
          stateDirectory: path.join(stateDir, "cua-driver"),
          supported: cuaSupported,
          hostBundleId: options?.hostBundleId ?? "com.t3code.desktop",
          platform,
          drawsCursor,
          ...(options?.onDiagnostic ? { onDiagnostic: options.onDiagnostic } : {}),
          ...(options?.spawnProcess ? { spawnProcess: options.spawnProcess } : {}),
          ...(options?.readPermissions ? { readPermissions: options.readPermissions } : {}),
          ...(options?.waitForSocket ? { waitForSocket: options.waitForSocket } : {}),
        })
      : null;

  const defaultCallTimeoutMs = options?.cuaCallTimeoutMs ?? CUA_CALL_TIMEOUT_MS;

  const cuaDaemon = new CuaDriverDaemonClient(
    () => (cuaRuntime?.running() ? cuaRuntime.tapAddress() : null),
    CUA_SESSION_ID,
    { timeoutMs: defaultCallTimeoutMs, maxResponseBytes: CUA_CALL_MAX_BYTES },
  );

  const agentDaemonClients = new Map<string, CuaDriverDaemonClient>();
  const runningAgentTurns = new Map<string, Set<string>>();
  const stoppedAgents = new Set<string>();
  const clientActivityBySession = new Map<string, OpenBotClientActivityRecord>();
  let latestClientActivity: OpenBotClientActivityRecord | null = null;
  let accessibilityRestartRequired = false;

  const computerIdle = process.versions.electron
    ? createComputerIdle(() => false)
    : { seconds: () => 0 };
  const runRequestMacAutomation = options?.requestMacAutomation ?? requestMacAutomation;

  let settings: StoredComputerUseSettings = {
    enabled: false,
    allowScreenCapture: false,
    allowInputControl: false,
    browserProfileAccess: true,
    targetApp: null,
  };

  let macRules: Record<OpenBotMacAutomationApp, OpenBotMacAutomationRule> = defaultMacRules();
  let keepAwake = false;
  let emergencyStopped = false;
  let idleSeconds = 0;
  let explicitAwakeHold: { readonly stop: () => void } | null = null;

  const displayAwake = new ComputerUseDisplayAwake({
    turnRunning: () => runningAgentTurns.size > 0 || keepAwake,
    hold: caffeinateDisplayHold(() => undefined),
  });

  const unsubState = cuaRuntime?.onStateChanged(() => changed()) ?? null;
  const unsubSessions = cuaRuntime?.onComputerUseSessionsChanged(() => changed()) ?? null;
  const unsubToolCall =
    cuaRuntime?.onToolCall(() => {
      if (platform === "darwin") {
        displayAwake.noteToolCall();
      }
    }) ?? null;

  const getDaemonClientFor = (agentId?: string): CuaDriverDaemonClient => {
    const key = agentId ?? "__default__";
    const existing = agentDaemonClients.get(key);
    if (existing) return existing;
    const sessionId = agentId ? `${CUA_SESSION_ID}-${agentId.slice(0, 24)}` : CUA_SESSION_ID;
    const client = new CuaDriverDaemonClient(
      () => {
        if (!cuaRuntime?.running()) return null;
        if (agentId) {
          return (
            cuaRuntime.computerUseAddress(agentId) ??
            actionTap.addressFor(agentId) ??
            cuaRuntime.tapAddress()
          );
        }
        return cuaRuntime.tapAddress();
      },
      sessionId,
      { timeoutMs: defaultCallTimeoutMs, maxResponseBytes: CUA_CALL_MAX_BYTES },
    );
    agentDaemonClients.set(key, client);
    return client;
  };

  const markAccessibilityRestartRequired = () => {
    if (!accessibilityRestartRequired) {
      accessibilityRestartRequired = true;
      options?.onDiagnostic?.(
        "OpenBot: macOS refused Accessibility to Computer Use (AXError -25211).\n",
      );
      changed();
    }
  };

  const runPowerShell = (
    script: string,
    extraEnv: Readonly<Record<string, string>> = {},
    timeoutMs = 15_000,
  ) =>
    execCmd("powershell.exe", ["-NoProfile", "-NonInteractive", "-STA", "-Command", script], {
      timeoutMs,
      env: extraEnv,
    });

  if (yield* fs.exists(filePath).pipe(Effect.orElseSucceed(() => false))) {
    const raw = yield* fs.readFileString(filePath).pipe(Effect.orElseSucceed(() => ""));
    if (raw) {
      const parsed = yield* Effect.try({
        try: () => parseJsonUnknown(raw) as Partial<StoredComputerUseSettings>,
        catch: () => null,
      }).pipe(Effect.orElseSucceed(() => null));
      if (parsed) {
        const rawTarget = typeof parsed.targetApp === "string" ? parsed.targetApp.trim() : "";
        settings = {
          enabled: parsed.enabled === true,
          allowScreenCapture: parsed.allowScreenCapture === true,
          allowInputControl: parsed.allowInputControl === true,
          browserProfileAccess: parsed.browserProfileAccess !== false,
          targetApp: rawTarget || null,
        };
        if (cuaRuntime) {
          yield* cuaRuntime
            .setBrowserProfileAccess(settings.browserProfileAccess)
            .pipe(Effect.ignore);
        }
      }
    }
  }

  if (yield* fs.exists(macRulesPath).pipe(Effect.orElseSucceed(() => false))) {
    const raw = yield* fs.readFileString(macRulesPath).pipe(Effect.orElseSucceed(() => ""));
    if (raw) {
      const parsed = yield* Effect.try({
        try: () => parseJsonUnknown(raw) as StoredMacAutomationFile,
        catch: () => null,
      }).pipe(Effect.orElseSucceed(() => null));
      if (parsed && Array.isArray(parsed.rules)) {
        const loaded = defaultMacRules();
        for (const entry of parsed.rules) {
          const app = entry?.app;
          if (!isMacAutomationApp(app)) continue;
          loaded[app] = {
            app,
            allowed: entry.allowed === true,
            updatedAt: typeof entry.updatedAt === "string" ? entry.updatedAt : "",
          };
        }
        macRules = loaded;
      }
    }
  }

  const persistSettings = Effect.fn("OpenBot.computerUsePersist")(function* (
    next: StoredComputerUseSettings,
  ) {
    yield* fs.makeDirectory(path.dirname(filePath), { recursive: true });
    yield* fs.writeFileString(filePath, encodeJsonUnknown(next));
    settings = next;
  });

  const persistMacRules = Effect.fn("OpenBot.computerUsePersistMacRules")(function* (
    next: Record<OpenBotMacAutomationApp, OpenBotMacAutomationRule>,
  ) {
    yield* fs.makeDirectory(path.dirname(macRulesPath), { recursive: true });
    yield* fs.writeFileString(
      macRulesPath,
      encodeJsonUnknown({ rules: MAC_AUTOMATION_APPS.map((app) => next[app]) }),
    );
    macRules = next;
  });

  const stopKeepAwake = Effect.fn("OpenBot.computerUseStopKeepAwake")(function* () {
    keepAwake = false;
    yield* Effect.sync(() => {
      displayAwake.release();
      if (explicitAwakeHold) {
        explicitAwakeHold.stop();
        explicitAwakeHold = null;
      }
    });
  });

  const startKeepAwake = Effect.fn("OpenBot.computerUseStartKeepAwake")(function* () {
    if (explicitAwakeHold) {
      explicitAwakeHold.stop();
      explicitAwakeHold = null;
    }
    if (platform === "darwin") {
      keepAwake = true;
      explicitAwakeHold = spawnHold(
        "/usr/bin/caffeinate",
        ["-d", "-w", String(process.pid)],
        () => {
          explicitAwakeHold = null;
          if (keepAwake) {
            keepAwake = false;
            changed();
          }
        },
      );
      return;
    }
    if (platform === "linux") {
      const inhibit = yield* findBin(["systemd-inhibit", "/usr/bin/systemd-inhibit"]);
      if (!inhibit) {
        return yield* refused(
          "Display keep-awake on Linux requires systemd-inhibit, which was not found in PATH.",
        );
      }
      keepAwake = true;
      explicitAwakeHold = spawnHold(
        inhibit,
        [
          "--what=idle:sleep",
          "--who=OpenBot",
          "--why=Computer Use keep-awake active",
          "--mode=block",
          "sleep",
          "infinity",
        ],
        () => {
          explicitAwakeHold = null;
          if (keepAwake) {
            keepAwake = false;
            changed();
          }
        },
      );
      return;
    }
    if (platform === "win32") {
      keepAwake = true;
      explicitAwakeHold = spawnHold(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-Command", PS_KEEP_AWAKE_SCRIPT],
        () => {
          explicitAwakeHold = null;
          if (keepAwake) {
            keepAwake = false;
            changed();
          }
        },
      );
      return;
    }
    return yield* refused(`Display keep-awake is not supported on ${platform}.`);
  });

  const ensureCuaDriverRunning = Effect.fn("OpenBot.computerUseEnsureCuaDriver")(function* () {
    if (!cuaDriverAvailable || !cuaRuntime) return false;
    if (cuaRuntime.running()) return true;
    return yield* cuaRuntime.start().pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false),
    );
  });

  type CuaTryOutcome =
    | { readonly kind: "ok"; readonly value: { readonly result: unknown; readonly text: string } }
    | { readonly kind: "unavailable" };

  const tryCuaCall = Effect.fn("OpenBot.computerUseTryCuaCall")(function* (
    name: string,
    args: Record<string, unknown>,
    callOptions?: CuaCallOptions,
  ): Effect.fn.Return<CuaTryOutcome, OpenBotChannelError> {
    if (callOptions?.agentId) {
      yield* assertAgentAllowed(callOptions.agentId);
      if (stoppedAgents.has(callOptions.agentId)) {
        return yield* refused("Computer Use was stopped for this agent.");
      }
    }
    const running = yield* ensureCuaDriverRunning();
    if (!running || !cuaRuntime) {
      return { kind: "unavailable" as const };
    }
    const timeoutMs =
      callOptions?.timeoutMs ??
      (name === "browser_prepare" ? CUA_BROWSER_PREPARE_TIMEOUT_MS : defaultCallTimeoutMs);
    const client = getDaemonClientFor(callOptions?.agentId);
    const outcome = yield* client.call(name, args, timeoutMs).pipe(
      Effect.map((answer) => ({ ok: true as const, answer })),
      Effect.catch((failure) => Effect.succeed({ ok: false as const, failure })),
    );
    if (!outcome.ok) {
      const cause = outcome.failure.cause;
      const message = cause instanceof Error ? cause.message : String(cause);
      if (isAccessibilityRefusalText(message)) {
        markAccessibilityRestartRequired();
      }
      if (isCuaUnavailableCause(cause)) {
        return { kind: "unavailable" as const };
      }
      return yield* refused(message || `CUA driver call ${name} failed.`);
    }
    const answer = outcome.answer;
    if (!answer.ok) {
      if (isAccessibilityRefusalText(answer.error)) {
        markAccessibilityRestartRequired();
      }
      return yield* refused(answer.error || `CUA driver call ${name} failed.`);
    }
    const rewritten = rewriteCallAnswer({ ok: true, result: answer.result });
    const parsedRewritten = rewritten ? parseAnswerLine(rewritten) : null;
    const normalizedResult =
      parsedRewritten && parsedRewritten.ok === true ? parsedRewritten.result : answer.result;
    const text = extractCuaResultText(normalizedResult);
    if (isPlainRecord(normalizedResult) && normalizedResult.isError === true) {
      const structured = isPlainRecord(normalizedResult.structuredContent)
        ? normalizedResult.structuredContent
        : null;
      const message =
        (structured && typeof structured.message === "string" ? structured.message : "") ||
        text ||
        `CUA driver call ${name} was refused.`;
      if (isAccessibilityRefusalText(message)) {
        markAccessibilityRestartRequired();
      }
      return yield* refused(message);
    }
    return {
      kind: "ok" as const,
      value: { result: normalizedResult, text },
    };
  });

  const cuaCall = Effect.fn("OpenBot.computerUseCuaCall")(function* (
    name: string,
    args: Record<string, unknown>,
    callOptions?: CuaCallOptions,
  ) {
    const outcome = yield* tryCuaCall(name, args, callOptions);
    if (outcome.kind === "unavailable") {
      return yield* refused("CUA driver is not available.");
    }
    return outcome.value;
  });

  const agentTurnStarted = (agentId: string, threadId = "default"): void => {
    const active = runningAgentTurns.get(agentId) ?? new Set<string>();
    active.add(threadId);
    runningAgentTurns.set(agentId, active);
    cuaRuntime?.agentTurnStarted(agentId, threadId);
  };

  const agentTurnEnded = (agentId: string, threadId = "default"): void => {
    const active = runningAgentTurns.get(agentId);
    active?.delete(threadId);
    if (active?.size === 0) {
      runningAgentTurns.delete(agentId);
      stoppedAgents.delete(agentId);
    }
    cuaRuntime?.agentTurnEnded(agentId, threadId);
    displayAwake.turnEnded();
  };

  const stopAgentComputerUse = Effect.fn("OpenBot.computerUseStopAgent")(function* (
    agentId: string,
  ) {
    if (runningAgentTurns.has(agentId)) {
      stoppedAgents.add(agentId);
    }
    const client = agentDaemonClients.get(agentId);
    if (client) {
      agentDaemonClients.delete(agentId);
      yield* client.close().pipe(Effect.ignore);
    }
    if (cuaRuntime) {
      yield* cuaRuntime.stopAgentComputerUse(agentId).pipe(Effect.ignore);
    }
    changed();
  });

  const isAgentEnabled = (agentId: string): boolean =>
    settings.enabled && !emergencyStopped && options?.canAgentUseComputer?.(agentId) !== false;

  const mcpServerForProviders = (agentId?: string) => {
    if (!settings.enabled || emergencyStopped) return null;
    if (agentId !== undefined && options?.canAgentUseComputer?.(agentId) === false) return null;
    return cuaRuntime?.mcpServerForProviders(agentId) ?? null;
  };

  const computerUseAddress = (agentId: string): string | null => {
    if (!isAgentEnabled(agentId) || !cuaRuntime) return null;
    return cuaRuntime.computerUseAddress(agentId);
  };

  const tapAddress = (): string | null => cuaRuntime?.tapAddress() ?? null;

  const effectiveDriverState = (): {
    readonly status: OpenBotComputerUseStatus;
    readonly message: string | null;
    readonly permissions: readonly OpenBotComputerUsePermission[];
    readonly restartRequired: boolean;
  } => {
    if (!cuaRuntime) {
      const permissions: OpenBotComputerUsePermission[] =
        platform === "darwin"
          ? [
              { id: "screen-recording", granted: false },
              { id: "accessibility", granted: false },
            ]
          : [];
      return {
        status: !cuaSupported
          ? "unsupported"
          : cuaDriverAvailable
            ? "permissions-required"
            : "driver-missing",
        message: null,
        permissions,
        restartRequired: accessibilityRestartRequired,
      };
    }
    const runtimeState = cuaRuntime.lastState;
    const restartRequired =
      accessibilityRestartRequired || runtimeState.status === "restart-required";
    const status: OpenBotComputerUseStatus = restartRequired
      ? "restart-required"
      : runtimeState.status;
    return {
      status,
      message: runtimeState.message,
      permissions: runtimeState.permissions.map((permission) => ({
        id: permission.id,
        granted: permission.granted,
      })),
      restartRequired,
    };
  };

  const contextForAgent = (
    agentId: string,
    contextOptions?: { readonly serverHost?: boolean },
  ): OpenBotComputerUseContext => {
    const enabled = isAgentEnabled(agentId);
    const driver = effectiveDriverState();
    const ready =
      enabled &&
      supported &&
      driver.status === "ready" &&
      (cuaRuntime?.running() === true || cuaDriverAvailable);
    const inputRefused =
      cuaRuntime?.waylandInputRefused() === true || (enabled && !settings.allowInputControl);
    return {
      enabled,
      ready,
      serverHost: contextOptions?.serverHost ?? false,
      onWayland,
      inputRefused,
      foregroundInput,
      agentCursorDrawn: drawsCursor,
    };
  };

  const createRemoteDriver = (
    encodeImage?: (data: Buffer) => ComputerUseImage | null,
  ): RemoteComputerUseDriver => {
    const encoder = encodeImage ?? createRemoteComputerUseImageEncoder(platform);
    return {
      listAddress: () => (mcpServerForProviders() && cuaRuntime ? cuaRuntime.tapAddress() : null),
      addressFor: (tapId) =>
        mcpServerForProviders() && cuaRuntime ? cuaRuntime.computerUseAddress(tapId) : null,
      turnStarted: (tapId, threadId) => agentTurnStarted(tapId, threadId),
      turnEnded: (tapId, threadId) => agentTurnEnded(tapId, threadId),
      stopAgent: (tapId) => stopAgentComputerUse(tapId),
      encodeImage: encoder,
    };
  };

  yield* Effect.addFinalizer(() =>
    Effect.gen(function* () {
      unsubState?.();
      unsubSessions?.();
      unsubToolCall?.();
      yield* stopKeepAwake();
      yield* cuaDaemon.close().pipe(Effect.ignore);
      for (const client of agentDaemonClients.values()) {
        yield* client.close().pipe(Effect.ignore);
      }
      agentDaemonClients.clear();
      if (cuaRuntime) {
        yield* cuaRuntime.stop().pipe(Effect.ignore);
      }
    }),
  );

  const snapshot = (): OpenBotComputerUseSnapshot => {
    const driver = effectiveDriverState();
    const activeAgentSessions = (cuaRuntime?.computerUseSessions() ?? []).map((session) => ({
      agentId: session.agentId,
      lastCallAt: session.lastCallAt,
    }));
    return {
      enabled: settings.enabled,
      platform,
      supported,
      status: driver.status,
      statusMessage: driver.message,
      permissions: [...driver.permissions],
      restartRequired: driver.restartRequired,
      waylandInputRefused: cuaRuntime?.waylandInputRefused() ?? false,
      cuaDriverAvailable,
      cuaDriverPath,
      allowScreenCapture: settings.allowScreenCapture,
      allowInputControl: settings.allowInputControl,
      browserProfileAccess: settings.browserProfileAccess,
      keepAwake,
      emergencyStopped,
      targetApp: settings.targetApp,
      idleSeconds,
      activeAgentSessions,
      lastClientActivity: latestClientActivity,
      macAutomationRules: MAC_AUTOMATION_APPS.map((app) => macRules[app]),
    };
  };

  const requireNotStopped = (agentId?: string) =>
    emergencyStopped
      ? Effect.fail(refused("Computer Use is paused by Emergency Stop. Resume in Settings → Bots."))
      : agentId && stoppedAgents.has(agentId)
        ? Effect.fail(refused("Computer Use was stopped for this agent."))
        : Effect.void;

  const requireInputControl = Effect.fn("OpenBot.computerUseRequireInput")(function* (
    agentId?: string,
  ) {
    yield* requireNotStopped(agentId);
    if (!settings.enabled || !settings.allowInputControl) {
      return yield* refused("Desktop input control is disabled. Enable it in Settings → Bots.");
    }
    if (
      platform !== "darwin" &&
      platform !== "win32" &&
      platform !== "linux" &&
      !cuaDriverAvailable
    ) {
      return yield* refused(
        `Desktop input control is not supported on ${platform} without cua-driver.`,
      );
    }
  });

  const ensureTargetAppFocused = Effect.fn("OpenBot.computerUseFocusTarget")(function* () {
    if (!settings.targetApp) return;
    if (platform === "darwin") {
      yield* execCmd("/usr/bin/open", ["-a", settings.targetApp]);
      return;
    }
    if (platform === "win32") {
      yield* runPowerShell(PS_ACTIVATE_APP_SCRIPT, { OPENBOT_CUA_TARGET: settings.targetApp }).pipe(
        Effect.ignore,
      );
      return;
    }
    if (platform === "linux") {
      const wmctrl = yield* findBin(["wmctrl"]);
      if (wmctrl) {
        yield* execCmd(wmctrl, ["-a", settings.targetApp]).pipe(Effect.ignore);
        return;
      }
      const xdotool = yield* findBin(["xdotool"]);
      if (xdotool) {
        yield* execCmd(xdotool, ["search", "--name", settings.targetApp, "windowactivate"]).pipe(
          Effect.ignore,
        );
      }
    }
  });

  const pruneCaptures = Effect.fn("OpenBot.computerUsePruneCaptures")(function* () {
    const maxFiles = Math.max(1, options?.maxCaptureFiles ?? DEFAULT_MAX_CAPTURE_FILES);
    const maxAgeMs = Math.max(0, options?.captureMaxAgeMs ?? DEFAULT_CAPTURE_MAX_AGE_MS);
    const entries = yield* Effect.tryPromise({
      try: () => NodeFSP.readdir(capturesDir),
      catch: () => [] as string[],
    }).pipe(Effect.orElseSucceed(() => [] as string[]));
    const captureFiles = entries.filter((name) => name.startsWith("capture-"));
    if (captureFiles.length === 0) return;
    const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
    const stats = yield* Effect.forEach(
      captureFiles,
      (name) => {
        const fullPath = path.join(capturesDir, name);
        return Effect.tryPromise({
          try: async () => {
            const info = await NodeFSP.stat(fullPath);
            return { fullPath, mtimeMs: info.mtimeMs };
          },
          catch: () => null,
        }).pipe(Effect.orElseSucceed(() => null));
      },
      { concurrency: 16 },
    );
    const valid = stats
      .filter(
        (item): item is { readonly fullPath: string; readonly mtimeMs: number } => item !== null,
      )
      .toSorted((a, b) => b.mtimeMs - a.mtimeMs);
    const toDelete = valid.filter(
      (item, index) => index >= maxFiles || (maxAgeMs > 0 && nowMs - item.mtimeMs > maxAgeMs),
    );
    yield* Effect.forEach(
      toDelete,
      (item) =>
        Effect.tryPromise({
          try: () => NodeFSP.rm(item.fullPath, { force: true }),
          catch: () => undefined,
        }).pipe(Effect.ignore),
      { concurrency: 8, discard: true },
    );
  });

  const captureScreen = Effect.fn("OpenBot.computerUseCapture")(function* (
    input: CaptureScreenInput = {},
    callOptions?: CuaCallOptions,
  ) {
    yield* requireNotStopped(callOptions?.agentId);
    if (!settings.enabled || !settings.allowScreenCapture) {
      return yield* refused(
        "Screen capture is disabled. Enable Computer Use & Screen Capture in Settings → Bots.",
      );
    }
    if (!supported) {
      return yield* refused(`Screen capture is not supported on ${platform}.`);
    }
    const target = input.target ?? "screen";
    const displayId = input.displayId?.trim() || undefined;
    const windowId = input.windowId?.trim() || undefined;
    const region = input.region;
    if (target === "window" && !windowId) {
      return yield* refused("window capture needs windowId.");
    }
    if (target === "region") {
      if (!region) {
        return yield* refused("region capture needs region.");
      }
      yield* assertFiniteNumber(region.x, "region.x");
      yield* assertFiniteNumber(region.y, "region.y");
      yield* assertFiniteNumber(region.width, "region.width");
      yield* assertFiniteNumber(region.height, "region.height");
      if (region.width <= 0 || region.height <= 0) {
        return yield* refused("region width and height must be positive numbers.");
      }
    }

    yield* fs
      .makeDirectory(capturesDir, { recursive: true })
      .pipe(Effect.mapError(() => refused("Could not create screenshot directory.")));
    const captureId = (yield* random.uuidV4()).slice(0, 12);
    const rawOutPath = path.join(capturesDir, `capture-${captureId}.png`);
    if (platform === "darwin") {
      const captureArgs: string[] = ["-x"];
      if (target === "region" && region) {
        captureArgs.push(
          "-R",
          `${Math.round(region.x)},${Math.round(region.y)},${Math.round(region.width)},${Math.round(region.height)}`,
        );
      } else if (target === "window" && windowId) {
        if (/^\d+$/u.test(windowId)) {
          captureArgs.push("-l", windowId);
        } else {
          const boundsRaw = yield* execCmd("/usr/bin/osascript", [
            "-l",
            "JavaScript",
            "-e",
            JXA_WINDOW_BOUNDS_SCRIPT,
            "--",
            windowId,
          ]).pipe(Effect.orElseSucceed(() => ""));
          const trimmed = boundsRaw.trim();
          const parsed = trimmed
            ? yield* Effect.try({
                try: () => decodeWindowBounds(trimmed),
                catch: () => null,
              }).pipe(Effect.orElseSucceed(() => null))
            : null;
          if (!parsed || parsed.width <= 0 || parsed.height <= 0) {
            return yield* refused(`Window "${windowId}" was not found for capture.`);
          }
          captureArgs.push(
            "-R",
            `${Math.round(parsed.x)},${Math.round(parsed.y)},${Math.round(parsed.width)},${Math.round(parsed.height)}`,
          );
        }
      } else if (displayId && /^\d+$/u.test(displayId)) {
        captureArgs.push("-D", displayId);
      } else if (settings.targetApp) {
        const boundsRaw = yield* execCmd("/usr/bin/osascript", [
          "-l",
          "JavaScript",
          "-e",
          JXA_WINDOW_BOUNDS_SCRIPT,
          "--",
          settings.targetApp,
        ]).pipe(Effect.orElseSucceed(() => ""));
        const trimmed = boundsRaw.trim();
        if (trimmed) {
          const parsed = yield* Effect.try({
            try: () => decodeWindowBounds(trimmed),
            catch: () => null,
          }).pipe(Effect.orElseSucceed(() => null));
          if (parsed && parsed.width > 0 && parsed.height > 0) {
            captureArgs.push(
              "-R",
              `${Math.round(parsed.x)},${Math.round(parsed.y)},${Math.round(parsed.width)},${Math.round(parsed.height)}`,
            );
          }
        }
      }
      captureArgs.push(rawOutPath);
      yield* execCmd("/usr/sbin/screencapture", captureArgs);
    } else if (platform === "win32") {
      const targetWindow = target === "window" ? windowId : (settings.targetApp ?? undefined);
      yield* runPowerShell(PS_CAPTURE_SCRIPT, {
        OPENBOT_CUA_OUT: rawOutPath,
        ...(targetWindow ? { OPENBOT_CUA_TARGET: targetWindow } : {}),
        ...(target === "screen" && displayId ? { OPENBOT_CUA_DISPLAY_ID: displayId } : {}),
        ...(target === "region" && region
          ? {
              OPENBOT_CUA_REGION: `${Math.round(region.x)},${Math.round(region.y)},${Math.round(region.width)},${Math.round(region.height)}`,
            }
          : {}),
      });
    } else if (platform === "linux") {
      const grim = yield* findBin(["grim"]);
      const magickImport = yield* findBin(["import"]);
      if (target === "window" && windowId && magickImport) {
        yield* execCmd(magickImport, ["-window", windowId, rawOutPath]);
      } else if (grim) {
        const grimArgs: string[] = [];
        if (target === "region" && region) {
          grimArgs.push(
            "-g",
            `${Math.round(region.x)},${Math.round(region.y)} ${Math.round(region.width)}x${Math.round(region.height)}`,
          );
        } else if (target === "screen" && displayId) {
          grimArgs.push("-o", displayId);
        }
        grimArgs.push(rawOutPath);
        yield* execCmd(grim, grimArgs);
      } else if (magickImport) {
        const importArgs =
          target === "region" && region
            ? [
                "-window",
                "root",
                "-crop",
                `${Math.round(region.width)}x${Math.round(region.height)}+${Math.round(region.x)}+${Math.round(region.y)}`,
                rawOutPath,
              ]
            : ["-window", "root", rawOutPath];
        yield* execCmd(magickImport, importArgs);
      } else {
        const scrot = yield* findBin(["scrot"]);
        if (scrot) {
          yield* execCmd(scrot, [rawOutPath]);
        } else {
          const gnome = yield* findBin(["gnome-screenshot"]);
          if (gnome) {
            yield* execCmd(gnome, ["-f", rawOutPath]);
          } else {
            return yield* refused(
              "No Linux screenshot utility found (checked grim, scrot, import, gnome-screenshot).",
            );
          }
        }
      }
    } else {
      return yield* refused(`Screen capture is not supported on ${platform}.`);
    }
    const rawBytes = yield* fs
      .readFile(rawOutPath)
      .pipe(Effect.mapError(() => refused("Could not read captured screenshot.")));
    const encoded = yield* Effect.promise(() => compressCaptureImage(rawBytes, platform));
    let finalPath = rawOutPath;
    if (encoded.ext === ".jpg") {
      finalPath = path.join(capturesDir, `capture-${captureId}.jpg`);
      yield* fs
        .writeFile(finalPath, encoded.bytes)
        .pipe(Effect.mapError(() => refused("Could not write compressed screenshot.")));
      yield* Effect.tryPromise({
        try: () => NodeFSP.rm(rawOutPath, { force: true }),
        catch: () => undefined,
      }).pipe(Effect.ignore);
    }
    yield* pruneCaptures();
    return {
      mimeType: encoded.mimeType,
      dataBase64: Buffer.from(encoded.bytes).toString("base64"),
      path: finalPath,
      ...(encoded.width > 0 && encoded.height > 0
        ? { width: encoded.width, height: encoded.height }
        : {}),
    };
  });

  const listWindows = Effect.fn("OpenBot.computerUseWindows")(function* () {
    yield* requireNotStopped();
    if (!settings.enabled) {
      return yield* refused("Computer Use is disabled. Enable it in Settings → Bots.");
    }
    if (cuaDriverAvailable && (yield* ensureCuaDriverRunning())) {
      const driverList = yield* cuaDaemon.listWindows().pipe(
        Effect.map((payload) => ({ ok: true as const, payload })),
        Effect.catch((failure) => Effect.succeed({ ok: false as const, failure })),
      );
      if (driverList.ok) {
        const extracted = extractCuaWindows(driverList.payload);
        return extracted;
      }
      const cause = driverList.failure.cause;
      const message = cause instanceof Error ? cause.message : String(cause);
      if (isAccessibilityRefusalText(message)) {
        markAccessibilityRestartRequired();
      }
      if (!isCuaUnavailableCause(cause)) {
        return yield* refused(message || "CUA driver list_windows failed.");
      }
    }
    if (platform === "darwin") {
      const appsRaw = yield* execCmd("/usr/bin/osascript", [
        "-e",
        'tell application "System Events" to get name of every application process whose background only is false',
      ]);
      const frontRaw = yield* execCmd("/usr/bin/osascript", [
        "-e",
        'tell application "System Events" to get name of first application process whose frontmost is true',
      ]).pipe(Effect.orElseSucceed(() => ""));
      const apps = appsRaw
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      const frontmost = frontRaw.trim() || null;
      return { apps, frontmost };
    }
    if (platform === "win32") {
      const raw = yield* runPowerShell(PS_LIST_WINDOWS_SCRIPT).pipe(Effect.orElseSucceed(() => ""));
      const trimmed = raw.trim();
      if (!trimmed) return { apps: [] as string[], frontmost: null as string | null };
      const decoded = yield* Effect.try({
        try: () => decodeWindowsListPayload(trimmed),
        catch: () => null,
      }).pipe(Effect.orElseSucceed(() => null));
      if (!decoded) return { apps: [] as string[], frontmost: null as string | null };
      const apps =
        decoded.apps === null
          ? []
          : typeof decoded.apps === "string"
            ? decoded.apps.trim()
              ? [decoded.apps.trim()]
              : []
            : decoded.apps.map((s) => s.trim()).filter(Boolean);
      return { apps, frontmost: decoded.frontmost?.trim() || null };
    }
    if (platform === "linux") {
      const wmctrl = yield* findBin(["wmctrl"]);
      const apps: string[] = [];
      const seen = new Set<string>();
      if (wmctrl) {
        const out = yield* execCmd(wmctrl, ["-lx"]).pipe(Effect.orElseSucceed(() => ""));
        for (const line of out.split(/\r?\n/u)) {
          const parts = line.trim().split(/\s+/u);
          if (parts.length < 3) continue;
          const wmClass = parts[2] ?? "";
          const label = wmClass.includes(".") ? (wmClass.split(".").at(-1) ?? wmClass) : wmClass;
          const cleaned = label.trim();
          if (cleaned && !seen.has(cleaned)) {
            seen.add(cleaned);
            apps.push(cleaned);
          }
        }
      }
      let frontmost: string | null = null;
      const xprop = yield* findBin(["xprop"]);
      if (xprop) {
        const activeOut = yield* execCmd(xprop, ["-root", "_NET_ACTIVE_WINDOW"]).pipe(
          Effect.orElseSucceed(() => ""),
        );
        const winMatch = /0x[0-9a-f]+/iu.exec(activeOut);
        if (winMatch && winMatch[0] !== "0x0") {
          const classOut = yield* execCmd(xprop, ["-id", winMatch[0], "WM_CLASS"]).pipe(
            Effect.orElseSucceed(() => ""),
          );
          const quoted = [...classOut.matchAll(/"([^"]+)"/gu)].map((m) => m[1]!).filter(Boolean);
          frontmost = quoted.at(-1) ?? null;
        }
      }
      if (!frontmost) {
        const xdotool = yield* findBin(["xdotool"]);
        if (xdotool) {
          const name = yield* execCmd(xdotool, ["getactivewindow", "getwindowclassname"]).pipe(
            Effect.orElseSucceed(() => ""),
          );
          frontmost = name.trim() || null;
        }
      }
      return { apps, frontmost };
    }
    return { apps: [] as string[], frontmost: null as string | null };
  });

  const readStructuredTree = Effect.fn("OpenBot.computerUseReadStructuredTree")(function* (
    input: ReadStructuredTreeInput = {},
    callOptions?: CuaCallOptions,
  ) {
    yield* requireNotStopped(callOptions?.agentId);
    if (!settings.enabled) {
      return yield* refused("Computer Use is disabled. Enable it in Settings → Bots.");
    }
    const targetApp = input.app?.trim() || settings.targetApp || undefined;
    if (cuaDriverAvailable) {
      const args: Record<string, unknown> = {
        ...(targetApp ? { app: targetApp } : {}),
        ...(input.query?.trim() ? { query: input.query.trim() } : {}),
        ...(input.maxElements !== undefined && Number.isFinite(input.maxElements)
          ? { max_elements: Math.max(1, Math.floor(input.maxElements)) }
          : {}),
      };
      const outcome = yield* tryCuaCall("get_window_state", args, callOptions);
      if (outcome.kind === "ok") {
        return { text: outcome.value.text, source: "cua-driver" as const };
      }
    }
    const listed = yield* listWindows();
    const fallbackSummary = encodeJsonUnknown({
      targetApp: targetApp ?? null,
      frontmost: listed.frontmost,
      apps: listed.apps,
    });
    return { text: fallbackSummary, source: "fallback" as const };
  });

  const activateApp = Effect.fn("OpenBot.computerUseActivateApp")(function* (
    app: string,
    callOptions?: CuaCallOptions,
  ) {
    yield* requireInputControl(callOptions?.agentId);
    const appName = app.trim();
    if (!appName) return yield* refused("Application name is required.");
    if (settings.targetApp && settings.targetApp !== appName) {
      return yield* refused(
        `Target window is locked to "${settings.targetApp}". Unlock it before activating "${appName}".`,
      );
    }
    if (cuaDriverAvailable) {
      const outcome = yield* tryCuaCall("focus_window", { app: appName }, callOptions);
      if (outcome.kind === "ok") return { ok: true as const };
    }
    if (platform === "darwin") {
      yield* execCmd("/usr/bin/open", ["-a", appName]);
      return { ok: true as const };
    }
    if (platform === "win32") {
      yield* runPowerShell(PS_ACTIVATE_APP_SCRIPT, { OPENBOT_CUA_TARGET: appName });
      return { ok: true as const };
    }
    if (platform === "linux") {
      const wmctrl = yield* findBin(["wmctrl"]);
      if (wmctrl) {
        yield* execCmd(wmctrl, ["-a", appName]);
        return { ok: true as const };
      }
      const xdotool = yield* findBin(["xdotool"]);
      if (xdotool) {
        yield* execCmd(xdotool, ["search", "--name", appName, "windowactivate"]);
        return { ok: true as const };
      }
      return yield* refused("Activating windows on Linux requires wmctrl or xdotool.");
    }
    return yield* refused(`Activating applications is not supported on ${platform}.`);
  });

  const typeText = Effect.fn("OpenBot.computerUseTypeText")(function* (
    text: string,
    callOptions?: CuaCallOptions,
  ) {
    yield* requireInputControl(callOptions?.agentId);
    const bounded = text.slice(0, 1000);
    if (cuaDriverAvailable) {
      const outcome = yield* tryCuaCall(
        "type_text",
        {
          text: bounded,
          ...(settings.targetApp ? { app: settings.targetApp } : {}),
        },
        callOptions,
      );
      if (outcome.kind === "ok") return { ok: true as const };
    }
    yield* ensureTargetAppFocused();
    if (platform === "darwin") {
      yield* execCmd("/usr/bin/osascript", [
        "-l",
        "JavaScript",
        "-e",
        JXA_TYPE_TEXT_SCRIPT,
        "--",
        bounded,
      ]);
      return { ok: true as const };
    }
    if (platform === "win32") {
      yield* runPowerShell(PS_SENDKEYS_SCRIPT, {
        OPENBOT_CUA_KEYS: escapeWindowsSendKeys(bounded),
      });
      return { ok: true as const };
    }
    if (platform === "linux") {
      const xdotool = yield* findBin(["xdotool"]);
      if (xdotool) {
        yield* execCmd(xdotool, ["type", "--clearmodifiers", "--", bounded]);
        return { ok: true as const };
      }
      const ydotool = yield* findBin(["ydotool"]);
      if (ydotool) {
        yield* execCmd(ydotool, ["type", "--", bounded]);
        return { ok: true as const };
      }
      return yield* refused("Typing text on Linux requires xdotool or ydotool.");
    }
    return yield* refused(`Typing text is not supported on ${platform}.`);
  });

  const keyPress = Effect.fn("OpenBot.computerUseKeyPress")(function* (
    key: string,
    modifiers?: readonly string[],
    callOptions?: CuaCallOptions,
  ) {
    yield* requireInputControl(callOptions?.agentId);
    const trimmed = key.slice(0, 32);
    if (!trimmed) return yield* refused("Key is required.");
    if (cuaDriverAvailable) {
      const outcome = yield* tryCuaCall(
        "press_key",
        {
          key: trimmed,
          ...(modifiers && modifiers.length > 0 ? { modifiers: [...modifiers] } : {}),
          ...(settings.targetApp ? { app: settings.targetApp } : {}),
        },
        callOptions,
      );
      if (outcome.kind === "ok") return { ok: true as const };
    }
    yield* ensureTargetAppFocused();
    if (platform === "darwin") {
      const mods = (modifiers ?? [])
        .map((m) => JXA_MODIFIER_MAP[m.toLowerCase()])
        .filter((v): v is string => v !== undefined);
      yield* execCmd("/usr/bin/osascript", [
        "-l",
        "JavaScript",
        "-e",
        JXA_KEY_PRESS_SCRIPT,
        "--",
        trimmed,
        ...mods,
      ]);
      return { ok: true as const };
    }
    if (platform === "win32") {
      yield* runPowerShell(PS_SENDKEYS_SCRIPT, {
        OPENBOT_CUA_KEYS: buildWindowsSendKeysChord(trimmed, modifiers),
      });
      return { ok: true as const };
    }
    if (platform === "linux") {
      const combo = buildLinuxKeyCombo(trimmed, modifiers);
      const xdotool = yield* findBin(["xdotool"]);
      if (xdotool) {
        yield* execCmd(xdotool, ["key", "--clearmodifiers", combo]);
        return { ok: true as const };
      }
      const ydotool = yield* findBin(["ydotool"]);
      if (ydotool) {
        yield* execCmd(ydotool, ["key", combo]);
        return { ok: true as const };
      }
      return yield* refused("Key input on Linux requires xdotool or ydotool.");
    }
    return yield* refused(`Key input is not supported on ${platform}.`);
  });

  const mouseClick = Effect.fn("OpenBot.computerUseMouseClick")(function* (
    input: MouseClickInput,
    callOptions?: CuaCallOptions,
  ) {
    yield* requireInputControl(callOptions?.agentId);
    yield* assertFiniteNumber(input.x, "x");
    yield* assertFiniteNumber(input.y, "y");
    const clicks = input.clicks ?? 1;
    yield* assertFiniteNumber(clicks, "clicks");
    const clampedClicks = Math.max(1, Math.min(3, Math.floor(clicks)));
    const button = input.button ?? "left";
    if (cuaDriverAvailable) {
      const outcome = yield* tryCuaCall(
        "click",
        {
          x: input.x,
          y: input.y,
          button,
          clicks: clampedClicks,
          ...(settings.targetApp ? { app: settings.targetApp } : {}),
        },
        callOptions,
      );
      if (outcome.kind === "ok") return { ok: true as const };
    }
    yield* ensureTargetAppFocused();
    if (platform === "darwin") {
      yield* execCmd("/usr/bin/osascript", [
        "-l",
        "JavaScript",
        "-e",
        JXA_MOUSE_CLICK_SCRIPT,
        "--",
        String(input.x),
        String(input.y),
        button,
        String(clampedClicks),
      ]);
      return { ok: true as const };
    }
    if (platform === "win32") {
      yield* runPowerShell(PS_MOUSE_CLICK_SCRIPT, {
        OPENBOT_CUA_X: String(input.x),
        OPENBOT_CUA_Y: String(input.y),
        OPENBOT_CUA_BTN: button,
        OPENBOT_CUA_CLICKS: String(clampedClicks),
      });
      return { ok: true as const };
    }
    if (platform === "linux") {
      const xBtn = button === "right" ? "3" : button === "middle" ? "2" : "1";
      const xdotool = yield* findBin(["xdotool"]);
      if (xdotool) {
        yield* execCmd(xdotool, [
          "mousemove",
          "--sync",
          String(Math.round(input.x)),
          String(Math.round(input.y)),
          "click",
          "--repeat",
          String(clampedClicks),
          xBtn,
        ]);
        return { ok: true as const };
      }
      const ydotool = yield* findBin(["ydotool"]);
      if (ydotool) {
        const yCode = button === "right" ? "0xC1" : button === "middle" ? "0xC2" : "0xC0";
        yield* execCmd(ydotool, [
          "mousemove",
          "-a",
          "-x",
          String(Math.round(input.x)),
          "-y",
          String(Math.round(input.y)),
        ]);
        for (let i = 0; i < clampedClicks; i += 1) {
          yield* execCmd(ydotool, ["click", yCode]);
        }
        return { ok: true as const };
      }
      return yield* refused("Mouse click on Linux requires xdotool or ydotool.");
    }
    return yield* refused(`Mouse click is not supported on ${platform}.`);
  });

  const mouseMove = Effect.fn("OpenBot.computerUseMouseMove")(function* (
    input: MouseMoveInput,
    callOptions?: CuaCallOptions,
  ) {
    yield* requireInputControl(callOptions?.agentId);
    yield* assertFiniteNumber(input.x, "x");
    yield* assertFiniteNumber(input.y, "y");
    if (cuaDriverAvailable) {
      const outcome = yield* tryCuaCall(
        "move_cursor",
        {
          x: input.x,
          y: input.y,
          ...(settings.targetApp ? { app: settings.targetApp } : {}),
        },
        callOptions,
      );
      if (outcome.kind === "ok") return { ok: true as const };
    }
    yield* ensureTargetAppFocused();
    if (platform === "darwin") {
      yield* execCmd("/usr/bin/osascript", [
        "-l",
        "JavaScript",
        "-e",
        JXA_MOUSE_MOVE_SCRIPT,
        "--",
        String(input.x),
        String(input.y),
      ]);
      return { ok: true as const };
    }
    if (platform === "win32") {
      yield* runPowerShell(PS_MOUSE_MOVE_SCRIPT, {
        OPENBOT_CUA_X: String(input.x),
        OPENBOT_CUA_Y: String(input.y),
      });
      return { ok: true as const };
    }
    if (platform === "linux") {
      const xdotool = yield* findBin(["xdotool"]);
      if (xdotool) {
        yield* execCmd(xdotool, [
          "mousemove",
          "--sync",
          String(Math.round(input.x)),
          String(Math.round(input.y)),
        ]);
        return { ok: true as const };
      }
      const ydotool = yield* findBin(["ydotool"]);
      if (ydotool) {
        yield* execCmd(ydotool, [
          "mousemove",
          "-a",
          "-x",
          String(Math.round(input.x)),
          "-y",
          String(Math.round(input.y)),
        ]);
        return { ok: true as const };
      }
      return yield* refused("Mouse move on Linux requires xdotool or ydotool.");
    }
    return yield* refused(`Mouse move is not supported on ${platform}.`);
  });

  const mouseDrag = Effect.fn("OpenBot.computerUseMouseDrag")(function* (
    input: MouseDragInput,
    callOptions?: CuaCallOptions,
  ) {
    yield* requireInputControl(callOptions?.agentId);
    yield* assertFiniteNumber(input.fromX, "fromX");
    yield* assertFiniteNumber(input.fromY, "fromY");
    yield* assertFiniteNumber(input.toX, "toX");
    yield* assertFiniteNumber(input.toY, "toY");
    if (cuaDriverAvailable) {
      const outcome = yield* tryCuaCall(
        "drag",
        {
          from_x: input.fromX,
          from_y: input.fromY,
          to_x: input.toX,
          to_y: input.toY,
          ...(settings.targetApp ? { app: settings.targetApp } : {}),
        },
        callOptions,
      );
      if (outcome.kind === "ok") return { ok: true as const };
    }
    yield* ensureTargetAppFocused();
    if (platform === "darwin") {
      yield* execCmd("/usr/bin/osascript", [
        "-l",
        "JavaScript",
        "-e",
        JXA_MOUSE_DRAG_SCRIPT,
        "--",
        String(input.fromX),
        String(input.fromY),
        String(input.toX),
        String(input.toY),
      ]);
      return { ok: true as const };
    }
    if (platform === "win32") {
      yield* runPowerShell(PS_MOUSE_DRAG_SCRIPT, {
        OPENBOT_CUA_FX: String(input.fromX),
        OPENBOT_CUA_FY: String(input.fromY),
        OPENBOT_CUA_TX: String(input.toX),
        OPENBOT_CUA_TY: String(input.toY),
      });
      return { ok: true as const };
    }
    if (platform === "linux") {
      const xdotool = yield* findBin(["xdotool"]);
      if (xdotool) {
        yield* execCmd(xdotool, [
          "mousemove",
          "--sync",
          String(Math.round(input.fromX)),
          String(Math.round(input.fromY)),
          "mousedown",
          "1",
          "mousemove",
          "--sync",
          String(Math.round(input.toX)),
          String(Math.round(input.toY)),
          "mouseup",
          "1",
        ]);
        return { ok: true as const };
      }
      const ydotool = yield* findBin(["ydotool"]);
      if (ydotool) {
        yield* execCmd(ydotool, [
          "mousemove",
          "-a",
          "-x",
          String(Math.round(input.fromX)),
          "-y",
          String(Math.round(input.fromY)),
        ]);
        yield* execCmd(ydotool, ["click", "0x40"]);
        yield* execCmd(ydotool, [
          "mousemove",
          "-a",
          "-x",
          String(Math.round(input.toX)),
          "-y",
          String(Math.round(input.toY)),
        ]);
        yield* execCmd(ydotool, ["click", "0x80"]);
        return { ok: true as const };
      }
      return yield* refused("Mouse drag on Linux requires xdotool or ydotool.");
    }
    return yield* refused(`Mouse drag is not supported on ${platform}.`);
  });

  const mouseScroll = Effect.fn("OpenBot.computerUseMouseScroll")(function* (
    input: MouseScrollInput,
    callOptions?: CuaCallOptions,
  ) {
    yield* requireInputControl(callOptions?.agentId);
    yield* assertFiniteNumber(input.x, "x");
    yield* assertFiniteNumber(input.y, "y");
    yield* assertFiniteNumber(input.deltaX, "deltaX");
    yield* assertFiniteNumber(input.deltaY, "deltaY");
    if (cuaDriverAvailable) {
      const outcome = yield* tryCuaCall(
        "scroll",
        {
          x: input.x,
          y: input.y,
          delta_x: input.deltaX,
          delta_y: input.deltaY,
          ...(settings.targetApp ? { app: settings.targetApp } : {}),
        },
        callOptions,
      );
      if (outcome.kind === "ok") return { ok: true as const };
    }
    yield* ensureTargetAppFocused();
    if (platform === "darwin") {
      yield* execCmd("/usr/bin/osascript", [
        "-l",
        "JavaScript",
        "-e",
        JXA_MOUSE_SCROLL_SCRIPT,
        "--",
        String(input.x),
        String(input.y),
        String(input.deltaX),
        String(input.deltaY),
      ]);
      return { ok: true as const };
    }
    if (platform === "win32") {
      yield* runPowerShell(PS_MOUSE_SCROLL_SCRIPT, {
        OPENBOT_CUA_X: String(input.x),
        OPENBOT_CUA_Y: String(input.y),
        OPENBOT_CUA_DX: String(input.deltaX),
        OPENBOT_CUA_DY: String(input.deltaY),
      });
      return { ok: true as const };
    }
    if (platform === "linux") {
      const xdotool = yield* findBin(["xdotool"]);
      if (xdotool) {
        yield* execCmd(xdotool, [
          "mousemove",
          "--sync",
          String(Math.round(input.x)),
          String(Math.round(input.y)),
        ]);
        if (input.deltaY !== 0) {
          const steps = Math.max(1, Math.min(20, Math.round(Math.abs(input.deltaY) / 20) || 1));
          const btn = input.deltaY > 0 ? "4" : "5";
          yield* execCmd(xdotool, ["click", "--repeat", String(steps), btn]);
        }
        if (input.deltaX !== 0) {
          const steps = Math.max(1, Math.min(20, Math.round(Math.abs(input.deltaX) / 20) || 1));
          const btn = input.deltaX > 0 ? "6" : "7";
          yield* execCmd(xdotool, ["click", "--repeat", String(steps), btn]);
        }
        return { ok: true as const };
      }
      return yield* refused("Mouse scroll on Linux requires xdotool.");
    }
    return yield* refused(`Mouse scroll is not supported on ${platform}.`);
  });

  const control = Effect.fn("OpenBot.computerUseControl")(function* (
    cmd: DesktopControlCommand,
    callOptions?: CuaCallOptions,
  ) {
    switch (cmd.kind) {
      case "activateApp":
        return yield* activateApp(cmd.app, callOptions);
      case "typeText":
        return yield* typeText(cmd.text, callOptions);
      case "keystroke":
        return yield* keyPress(cmd.key, cmd.modifiers, callOptions);
    }
  });

  const getIdleTimeInternal = Effect.fn("OpenBot.computerUseIdleTime")(function* () {
    const idleFromPowerMonitor = computerIdle.seconds();
    let normalized =
      Number.isFinite(idleFromPowerMonitor) && idleFromPowerMonitor > 0
        ? Math.floor(idleFromPowerMonitor)
        : 0;
    if (normalized === 0 && platform === "darwin") {
      const raw = yield* execCmd("/usr/sbin/ioreg", ["-c", "IOHIDSystem"]).pipe(
        Effect.orElseSucceed(() => ""),
      );
      const match = raw.match(/"HIDIdleTime"\s*=\s*(\d+)/u);
      const nextSeconds = match?.[1]
        ? Math.max(0, Math.floor(Number(match[1]) / 1_000_000_000))
        : 0;
      normalized = Number.isFinite(nextSeconds) ? nextSeconds : 0;
    } else if (normalized === 0 && platform === "win32") {
      const raw = yield* runPowerShell(PS_IDLE_TIME_SCRIPT).pipe(Effect.orElseSucceed(() => ""));
      const parsed = Number.parseInt(raw.trim(), 10);
      normalized = Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
    } else if (normalized === 0 && platform === "linux") {
      const xprintidle = yield* findBin(["xprintidle"]);
      if (xprintidle) {
        const raw = yield* execCmd(xprintidle, []).pipe(Effect.orElseSucceed(() => ""));
        const parsedMs = Number.parseInt(raw.trim(), 10);
        normalized = Number.isFinite(parsedMs) && parsedMs > 0 ? Math.floor(parsedMs / 1000) : 0;
      }
    }
    if (normalized !== idleSeconds) {
      idleSeconds = normalized;
      changed();
    }
    return { idleSeconds: normalized };
  });

  const setTargetAppInternal = Effect.fn("OpenBot.computerUseSetTargetApp")(function* (
    app: string | null,
  ) {
    const normalized = app?.trim() || null;
    if (normalized !== null) {
      yield* requireNotStopped();
    }
    const next: StoredComputerUseSettings = {
      ...settings,
      targetApp: normalized,
    };
    yield* persistSettings(next).pipe(
      Effect.mapError(() => refused("Could not save target application lock.")),
    );
    yield* audit({
      actor: "owner",
      action: "computer-use.target-app",
      target: normalized ?? "any",
      summary: normalized
        ? `Locked Computer Use target app to "${normalized}"`
        : "Cleared Computer Use target app lock",
      outcome: "succeeded",
    });
    changed();
    return snapshot();
  });

  const setKeepAwakeInternal = Effect.fn("OpenBot.computerUseSetKeepAwake")(function* (
    enabled: boolean,
  ) {
    if (!enabled) {
      yield* stopKeepAwake();
      yield* audit({
        actor: "owner",
        action: "computer-use.keep-awake",
        target: "host",
        summary: "Disabled Computer Use display keep-awake",
        outcome: "succeeded",
      });
      changed();
      return snapshot();
    }
    yield* requireNotStopped();
    if (!settings.enabled) {
      return yield* refused("Computer Use is disabled. Enable it in Settings → Bots.");
    }
    yield* startKeepAwake();
    yield* audit({
      actor: "owner",
      action: "computer-use.keep-awake",
      target: "host",
      summary: "Enabled Computer Use display keep-awake",
      outcome: "succeeded",
    });
    changed();
    return snapshot();
  });

  const emergencyStopInternal = Effect.fn("OpenBot.computerUseEmergencyStop")(function* (
    stopped: boolean,
  ) {
    if (stopped) {
      yield* stopKeepAwake();
      emergencyStopped = true;
      if (settings.targetApp !== null) {
        yield* persistSettings({ ...settings, targetApp: null }).pipe(
          Effect.mapError(() => refused("Could not clear target application lock.")),
        );
      }
    } else {
      emergencyStopped = false;
    }
    yield* audit({
      actor: "owner",
      action: "computer-use.emergency-stop",
      target: "host",
      summary: stopped
        ? "Activated Computer Use emergency stop"
        : "Cleared Computer Use emergency stop",
      outcome: "succeeded",
    });
    changed();
    return snapshot();
  });

  const setMacAutomationRuleInternal = Effect.fn("OpenBot.computerUseSetMacRule")(function* (
    app: OpenBotMacAutomationApp,
    allowed: boolean,
  ) {
    const updatedAt = DateTime.formatIso(yield* DateTime.now);
    const next: Record<OpenBotMacAutomationApp, OpenBotMacAutomationRule> = {
      ...macRules,
      [app]: { app, allowed, updatedAt },
    };
    yield* persistMacRules(next).pipe(
      Effect.mapError(() => refused("Could not save macOS automation rules.")),
    );
    yield* audit({
      actor: "owner",
      action: "computer-use.mac-rule",
      target: app,
      summary: `${allowed ? "Allowed" : "Blocked"} macOS automation for ${app}`,
      outcome: "succeeded",
    });
    changed();
    return snapshot();
  });

  const requestMacAutomationPermissionsInternal = Effect.fn(
    "OpenBot.computerUseRequestMacAutomationPermissions",
  )(function* (targets?: readonly OpenBotMacAutomationPermissionTarget[]) {
    const resolvedTargets: readonly MacAutomationTarget[] =
      targets && targets.length > 0 ? targets : MAC_AUTOMATION_TARGETS;
    const results = yield* runRequestMacAutomation(platform, resolvedTargets);
    return { results: [...results] };
  });

  const refreshStateInternal = Effect.fn("OpenBot.computerUseRefreshState")(function* () {
    if (cuaRuntime) {
      yield* cuaRuntime.state().pipe(Effect.ignore);
    }
    changed();
    return snapshot();
  });

  const warmUpInternal = Effect.fn("OpenBot.computerUseWarmUp")(function* () {
    if (cuaRuntime) {
      yield* cuaRuntime.warmUp().pipe(Effect.ignore);
    }
    return snapshot();
  });

  const setBrowserProfileAccessInternal = Effect.fn("OpenBot.computerUseSetBrowserProfileAccess")(
    function* (enabled: boolean) {
      const next: StoredComputerUseSettings = {
        ...settings,
        browserProfileAccess: enabled,
      };
      yield* persistSettings(next).pipe(
        Effect.mapError(() => refused("Could not save Computer Use settings.")),
      );
      if (cuaRuntime) {
        yield* cuaRuntime.setBrowserProfileAccess(next.browserProfileAccess).pipe(Effect.ignore);
      }
      yield* audit({
        actor: "owner",
        action: "computer-use.browser-profile-access",
        target: "host",
        summary: `${enabled ? "Enabled" : "Disabled"} Computer Use browser profile access`,
        outcome: "succeeded",
      });
      changed();
      return snapshot();
    },
  );

  const recordClientActivityInternal = Effect.fn("OpenBot.computerUseRecordClientActivity")(
    function* (input: RecordClientActivityInput) {
      yield* assertFiniteNumber(input.idleSeconds, "idleSeconds");
      if (input.idleSeconds < 0) {
        return yield* refused("idleSeconds must be a non-negative number.");
      }
      const normalized = Math.floor(input.idleSeconds);
      const memberId = input.memberId?.trim() || OPENBOT_LOCAL_MEMBER_ID;
      const sessionId = input.sessionId?.trim() || memberId;
      const recordedAt = DateTime.formatIso(yield* DateTime.now);
      const record: OpenBotClientActivityRecord = {
        memberId,
        sessionId,
        idleSeconds: normalized,
        recordedAt,
      };
      clientActivityBySession.delete(sessionId);
      clientActivityBySession.set(sessionId, record);
      if (clientActivityBySession.size > MAX_CLIENT_ACTIVITY_SESSIONS) {
        const oldest = clientActivityBySession.keys().next().value;
        if (oldest !== undefined) clientActivityBySession.delete(oldest);
      }
      latestClientActivity = record;
      const phones =
        options?.onClientActivity?.({ sessionId, memberId, idleSeconds: normalized }) ?? false;
      changed();
      return { phones, idleSeconds: normalized, recordedAt };
    },
  );

  const lastClientActivity = (sessionId?: string): OpenBotClientActivityRecord | null =>
    sessionId !== undefined
      ? (clientActivityBySession.get(sessionId) ?? null)
      : latestClientActivity;

  const runMacAutomationInternal = Effect.fn("OpenBot.computerUseRunMacAutomation")(function* (
    input: RunMacAutomationInput,
  ): Effect.fn.Return<MacAutomationResult, OpenBotChannelError> {
    yield* requireNotStopped();
    if (!settings.enabled) {
      return yield* refused("Computer Use is disabled. Enable it in Settings → Bots.");
    }
    if (platform !== "darwin") {
      return yield* refused(
        `macOS application automation is only supported on macOS (current: ${platform}).`,
      );
    }
    const rule = macRules[input.app];
    if (!rule.allowed) {
      return yield* refused(
        `macOS automation for ${input.app} is denied. Allow it in Settings → Bots.`,
      );
    }
    if (input.operation === "search" && !input.query?.trim()) {
      return yield* refused("A search query is required for search operations.");
    }
    if (input.operation === "create" && !input.title?.trim()) {
      return yield* refused("A title is required for create operations.");
    }
    const stdout = yield* execCmd(
      "/usr/bin/osascript",
      [
        "-l",
        "JavaScript",
        "-e",
        JXA_MAC_AUTOMATION_SCRIPT,
        "--",
        input.app,
        input.operation,
        input.query ?? "",
        input.title ?? "",
        input.body ?? "",
        input.dueDate ?? "",
      ],
      { timeoutMs: 20_000 },
    );
    const decoded = yield* Effect.try({
      try: () => decodeMacAutomationPayload(stdout.trim()),
      catch: () => refused("Could not parse macOS automation response."),
    });
    return {
      app: input.app,
      operation: input.operation,
      items: decoded.items,
      output: decoded.output,
    };
  });

  const setTargetApp = (app: string | null) => lock.withPermit(setTargetAppInternal(app));
  const setKeepAwake = (enabled: boolean) => lock.withPermit(setKeepAwakeInternal(enabled));
  const emergencyStop = (stopped: boolean) => lock.withPermit(emergencyStopInternal(stopped));
  const getIdleTime = () => getIdleTimeInternal();
  const refreshState = () => lock.withPermit(refreshStateInternal());
  const warmUp = () => lock.withPermit(warmUpInternal());
  const setBrowserProfileAccess = (enabled: boolean) =>
    lock.withPermit(setBrowserProfileAccessInternal(enabled));
  const recordClientActivity = (input: RecordClientActivityInput) =>
    recordClientActivityInternal(input);
  const setMacAutomationRule = (app: OpenBotMacAutomationApp, allowed: boolean) =>
    lock.withPermit(setMacAutomationRuleInternal(app, allowed));
  const requestMacAutomationPermissions = (
    targets?: readonly OpenBotMacAutomationPermissionTarget[],
  ) => lock.withPermit(requestMacAutomationPermissionsInternal(targets));
  const runMacAutomation = (input: RunMacAutomationInput) => runMacAutomationInternal(input);

  const action = Effect.fn("OpenBot.computerUseAction")(function* (
    input: OpenBotComputerUseAction,
  ): Effect.fn.Return<OpenBotComputerUseResult, OpenBotChannelError> {
    return yield* lock.withPermit(
      Effect.gen(function* () {
        switch (input._tag) {
          case "setSettings": {
            const next: StoredComputerUseSettings = {
              enabled: input.enabled,
              allowScreenCapture:
                input.allowScreenCapture ?? (input.enabled ? settings.allowScreenCapture : false),
              allowInputControl:
                input.allowInputControl ?? (input.enabled ? settings.allowInputControl : false),
              browserProfileAccess: input.browserProfileAccess ?? settings.browserProfileAccess,
              targetApp: input.enabled ? settings.targetApp : null,
            };
            if (!input.enabled) {
              yield* stopKeepAwake();
            }
            yield* persistSettings(next).pipe(
              Effect.mapError(() => refused("Could not save Computer Use settings.")),
            );
            if (cuaRuntime) {
              yield* cuaRuntime
                .setBrowserProfileAccess(next.browserProfileAccess)
                .pipe(Effect.ignore);
            }
            yield* audit({
              actor: "owner",
              action: "computer-use.settings",
              target: "host",
              summary: `Updated Computer Use (enabled=${String(next.enabled)}, screenCapture=${String(next.allowScreenCapture)}, inputControl=${String(next.allowInputControl)}, browserProfileAccess=${String(next.browserProfileAccess)})`,
              outcome: "succeeded",
            });
            changed();
            return { _tag: "snapshot" as const, snapshot: snapshot() };
          }
          case "setBrowserProfileAccess": {
            const nextSnap = yield* setBrowserProfileAccessInternal(input.enabled);
            return { _tag: "snapshot" as const, snapshot: nextSnap };
          }
          case "refreshState": {
            const nextSnap = yield* refreshStateInternal();
            return { _tag: "snapshot" as const, snapshot: nextSnap };
          }
          case "warmUp": {
            const nextSnap = yield* warmUpInternal();
            return { _tag: "snapshot" as const, snapshot: nextSnap };
          }
          case "stopAgent": {
            const agentId = input.agentId.trim();
            if (!agentId) return yield* refused("agentId is required.");
            yield* stopAgentComputerUse(agentId);
            return { _tag: "snapshot" as const, snapshot: snapshot() };
          }
          case "recordClientActivity": {
            const recorded = yield* recordClientActivityInternal({
              ...(input.memberId !== undefined ? { memberId: input.memberId } : {}),
              ...(input.sessionId !== undefined ? { sessionId: input.sessionId } : {}),
              idleSeconds: input.idleSeconds,
            });
            return { _tag: "clientActivity" as const, ...recorded };
          }
          case "captureScreen": {
            const captured = yield* captureScreen({
              ...(input.target !== undefined ? { target: input.target } : {}),
              ...(input.displayId !== undefined ? { displayId: input.displayId } : {}),
              ...(input.windowId !== undefined ? { windowId: input.windowId } : {}),
              ...(input.region !== undefined ? { region: input.region } : {}),
            });
            return { _tag: "screenshot" as const, ...captured };
          }
          case "listWindows": {
            const listed = yield* listWindows();
            return { _tag: "windows" as const, ...listed };
          }
          case "readStructuredTree": {
            const tree = yield* readStructuredTree({
              ...(input.app !== undefined ? { app: input.app } : {}),
              ...(input.query !== undefined ? { query: input.query } : {}),
              ...(input.maxElements !== undefined ? { maxElements: input.maxElements } : {}),
            });
            return { _tag: "structuredTree" as const, ...tree };
          }
          case "activateApp": {
            const res = yield* activateApp(input.app);
            return { _tag: "actionOk" as const, ok: res.ok };
          }
          case "typeText": {
            const res = yield* typeText(input.text);
            return { _tag: "actionOk" as const, ok: res.ok };
          }
          case "keyPress": {
            const res = yield* keyPress(input.key, input.modifiers);
            return { _tag: "actionOk" as const, ok: res.ok };
          }
          case "mouseClick": {
            const res = yield* mouseClick({
              x: input.x,
              y: input.y,
              ...(input.button !== undefined ? { button: input.button } : {}),
              ...(input.clicks !== undefined ? { clicks: input.clicks } : {}),
            });
            return { _tag: "actionOk" as const, ok: res.ok };
          }
          case "mouseMove": {
            const res = yield* mouseMove({ x: input.x, y: input.y });
            return { _tag: "actionOk" as const, ok: res.ok };
          }
          case "mouseDrag": {
            const res = yield* mouseDrag({
              fromX: input.fromX,
              fromY: input.fromY,
              toX: input.toX,
              toY: input.toY,
            });
            return { _tag: "actionOk" as const, ok: res.ok };
          }
          case "mouseScroll": {
            const res = yield* mouseScroll({
              x: input.x,
              y: input.y,
              deltaX: input.deltaX,
              deltaY: input.deltaY,
            });
            return { _tag: "actionOk" as const, ok: res.ok };
          }
          case "setTargetApp": {
            const nextSnap = yield* setTargetAppInternal(input.app);
            return { _tag: "snapshot" as const, snapshot: nextSnap };
          }
          case "setKeepAwake": {
            const nextSnap = yield* setKeepAwakeInternal(input.enabled);
            return { _tag: "snapshot" as const, snapshot: nextSnap };
          }
          case "emergencyStop": {
            const nextSnap = yield* emergencyStopInternal(input.stopped);
            return { _tag: "snapshot" as const, snapshot: nextSnap };
          }
          case "getIdleTime": {
            const idle = yield* getIdleTimeInternal();
            return { _tag: "idle" as const, idleSeconds: idle.idleSeconds };
          }
          case "setMacAutomationRule": {
            const nextSnap = yield* setMacAutomationRuleInternal(input.app, input.allowed);
            return { _tag: "snapshot" as const, snapshot: nextSnap };
          }
          case "requestMacAutomationPermissions": {
            const res = yield* requestMacAutomationPermissionsInternal(input.targets);
            return { _tag: "macAutomationPermissions" as const, ...res };
          }
          case "runMacAutomation": {
            const res = yield* runMacAutomationInternal({
              app: input.app,
              operation: input.operation,
              ...(input.query !== undefined ? { query: input.query } : {}),
              ...(input.title !== undefined ? { title: input.title } : {}),
              ...(input.body !== undefined ? { body: input.body } : {}),
              ...(input.dueDate !== undefined ? { dueDate: input.dueDate } : {}),
            });
            return { _tag: "macAutomation" as const, ...res };
          }
        }
      }),
    );
  });

  return {
    snapshot,
    action,
    assertAgentAllowed,
    isAgentEnabled,
    contextForAgent,
    refreshState,
    warmUp,
    setBrowserProfileAccess,
    mcpServerForProviders,
    computerUseAddress,
    tapAddress,
    createRemoteDriver,
    agentTurnStarted,
    agentTurnEnded,
    stopAgentComputerUse,
    recordClientActivity,
    lastClientActivity,
    captureScreen,
    listWindows,
    readStructuredTree,
    cuaCall,
    control,
    activateApp,
    typeText,
    keyPress,
    mouseClick,
    mouseMove,
    mouseDrag,
    mouseScroll,
    setTargetApp,
    setKeepAwake,
    emergencyStop,
    getIdleTime,
    setMacAutomationRule,
    requestMacAutomationPermissions,
    runMacAutomation,
  };
});
