// oxlint-disable effecttsgo/node-builtin-import -- Desktop main-process runner directly executes local filesystem and shell actions.

import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

import type {
  OpenBotClientComputerCommand,
  OpenBotClientComputerDisplay,
  OpenBotClientComputerFailureCode,
  OpenBotClientComputerPlatform,
} from "@t3tools/contracts/openbotClientComputer";
import { msg } from "gt-i18n";

import { m } from "../i18n/messages.ts";
import {
  caffeinateDisplayHold,
  ComputerUseDisplayAwake,
  powerSaveBlockerDisplayHold,
  type ReleaseDisplayHold,
} from "../window/ComputerUseOverlay.ts";

const TEXT_LIMIT_BYTES = 150_000;
const OUTPUT_HEAD_BYTES = 70_000;
const OUTPUT_TAIL_BYTES = 70_000;
const BINARY_PROBE_BYTES = 8_000;
const DIRECTORY_ENTRY_LIMIT = 1_000;
const IMAGE_FILE_LIMIT_BYTES = 30_000_000;
export const CLIENT_COMPUTER_IMAGE_LIMIT = 700_000;
const IMAGE_ENCODING_STEPS = [
  { side: 1600, quality: 80 },
  { side: 1600, quality: 60 },
  { side: 1280, quality: 60 },
  { side: 1024, quality: 50 },
  { side: 800, quality: 45 },
] as const;
const APPROVAL_ANSWERS = ["deny", "allow", "always"] as const;
const KILL_GRACE_MS = 2_000;
const STREAM_DRAIN_MS = 500;
const ERROR_LIMIT_CHARS = 2_000;
const DEFAULT_RUN_TIMEOUT_MS = 30_000;
const MAX_RUN_TIMEOUT_MS = 300_000;

export type ClientComputerApproval = (typeof APPROVAL_ANSWERS)[number];

export interface ClientComputerApprovalRequest {
  readonly requestId?: string;
  readonly agentName: string;
  readonly serverName: string;
  readonly serverDisplayName?: string;
  readonly timeoutMs?: number;
  readonly command: OpenBotClientComputerCommand;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const activeApprovalControllersById = new Map<string, AbortController>();
const activeApprovalControllers = new Set<AbortController>();

export function cancelClientComputerApproval(requestId?: string | null): boolean {
  const normalizedId = requestId?.trim();
  if (normalizedId) {
    const controller = activeApprovalControllersById.get(normalizedId);
    if (!controller) return false;
    activeApprovalControllersById.delete(normalizedId);
    activeApprovalControllers.delete(controller);
    controller.abort(new Error("Approval cancelled."));
    return true;
  }
  if (activeApprovalControllers.size === 0) return false;
  const controllers = [...activeApprovalControllers];
  activeApprovalControllers.clear();
  activeApprovalControllersById.clear();
  for (const controller of controllers) {
    controller.abort(new Error("Approval cancelled."));
  }
  return true;
}

function resolveApprovalServerLabel(request: ClientComputerApprovalRequest): string {
  const displayName = request.serverDisplayName?.trim();
  if (displayName) return displayName;
  const rawName = request.serverName.trim();
  if (!rawName || UUID_PATTERN.test(rawName)) {
    return m(msg("a connected server"));
  }
  return rawName;
}

export interface ClientComputerImageLike {
  readonly isEmpty: () => boolean;
  readonly getSize: () => { readonly width: number; readonly height: number };
  readonly resize: (options: {
    readonly width: number;
    readonly height: number;
    readonly quality?: "good" | "better" | "best";
  }) => ClientComputerImageLike;
  readonly toJPEG: (quality: number) => Buffer;
}

export function encodeComputerImage(
  image: ClientComputerImageLike,
  maxBase64Length = CLIENT_COMPUTER_IMAGE_LIMIT,
): ClientComputerCapturedImage | null {
  if (image.isEmpty()) return null;
  const size = image.getSize();
  if (size.width <= 0 || size.height <= 0) return null;
  for (const step of IMAGE_ENCODING_STEPS) {
    const scale = Math.min(1, step.side / Math.max(size.width, size.height));
    const width = Math.max(1, Math.round(size.width * scale));
    const height = Math.max(1, Math.round(size.height * scale));
    const sized = scale < 1 ? image.resize({ width, height, quality: "good" }) : image;
    const base64 = sized.toJPEG(step.quality).toString("base64");
    if (base64.length <= maxBase64Length) {
      return { base64, width, height };
    }
  }
  return null;
}

function formatApprovalDetail(command: OpenBotClientComputerCommand): string {
  switch (command.kind) {
    case "run":
      return `${command.command}\n(${command.cwd ?? "~"})`;
    case "read_file":
      return m(msg`Read file: ${{ path: command.path }}`);
    case "write_file":
      return command.append
        ? m(msg`Append to file: ${{ path: command.path }}`)
        : m(msg`Write file: ${{ path: command.path }}`);
    case "list_directory":
      return m(msg`List folder: ${{ path: command.path }}`);
    case "open":
      return m(msg`Open: ${{ target: command.target }}`);
    case "screenshot":
      return m(msg("Take a screenshot of this display."));
    case "rename":
      return m(msg`Rename device to: ${{ name: command.name }}`);
    case "computer_use":
      return `${command.tool}(${JSON.stringify(command.arguments).slice(0, 400)})`;
    case "computer_tools":
      return command.tool
        ? m(msg`Inspect computer tools: ${{ tool: command.tool }}`)
        : m(msg("Inspect computer tools"));
  }
}

export async function requestClientComputerApproval(
  request: ClientComputerApprovalRequest,
  options: {
    readonly signal?: AbortSignal;
    readonly timeoutMs?: number;
    readonly dialog?: Pick<typeof import("electron").dialog, "showMessageBox">;
    readonly targetWindow?: Electron.BrowserWindow | null;
    readonly attention?: () => void;
  } = {},
): Promise<ClientComputerApproval> {
  if (options.signal?.aborted) {
    return "deny";
  }
  const electron = options.dialog ? null : await loadElectronModule();
  const dialog = options.dialog ?? electron?.dialog;
  if (!dialog || typeof dialog.showMessageBox !== "function") {
    return "deny";
  }
  if (options.attention) {
    options.attention();
  } else {
    try {
      electron?.app?.dock?.bounce?.("informational");
      const target =
        options.targetWindow && !options.targetWindow.isDestroyed() ? options.targetWindow : null;
      if (target && !target.isFocused()) {
        target.flashFrame(true);
      }
    } catch {
      // Ignore attention failures in headless or test environments.
    }
  }

  const controller = new AbortController();
  const requestId = request.requestId?.trim() || null;
  if (requestId) {
    const previous = activeApprovalControllersById.get(requestId);
    if (previous) {
      activeApprovalControllers.delete(previous);
      previous.abort(new Error("Superseded by a newer approval request."));
    }
    activeApprovalControllersById.set(requestId, controller);
  }
  activeApprovalControllers.add(controller);

  const onExternalAbort = () => {
    controller.abort(options.signal?.reason);
  };
  options.signal?.addEventListener("abort", onExternalAbort, { once: true });

  const timeoutMs = options.timeoutMs ?? request.timeoutMs;
  let timer: ReturnType<typeof setTimeout> | null = null;
  if (typeof timeoutMs === "number" && Number.isFinite(timeoutMs) && timeoutMs > 0) {
    // oxlint-disable-next-line effecttsgo/global-timers -- Bounded approval prompt timeout.
    timer = setTimeout(() => {
      controller.abort(new Error("Approval timed out."));
    }, timeoutMs);
    timer.unref?.();
  }

  const serverLabel = resolveApprovalServerLabel(request);
  const messageBoxOptions: Electron.MessageBoxOptions = {
    type: "question",
    title: m(msg("Approve computer action")),
    message: m(
      msg`${{ agent: request.agentName }} on ${{ server: serverLabel }} wants to run an action on this computer.`,
    ),
    detail: formatApprovalDetail(request.command),
    buttons: [m(msg("Deny")), m(msg("Allow")), m(msg("Always allow"))],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
    signal: controller.signal,
  };
  try {
    const { response } = await dialog.showMessageBox(messageBoxOptions);
    if (controller.signal.aborted) {
      return "deny";
    }
    return APPROVAL_ANSWERS[response] ?? "deny";
  } catch {
    return "deny";
  } finally {
    if (timer !== null) {
      clearTimeout(timer);
    }
    options.signal?.removeEventListener("abort", onExternalAbort);
    activeApprovalControllers.delete(controller);
    if (requestId && activeApprovalControllersById.get(requestId) === controller) {
      activeApprovalControllersById.delete(requestId);
    }
  }
}

function resolveCuaDriverBinary(
  platform: NodeJS.Platform,
  env: Readonly<Record<string, string | undefined>> = process.env,
  resourcesPath?: string,
  arch?: string,
): string | null {
  const configured = env.CUA_DRIVER_EXECUTABLE?.trim();
  if (configured && NodeFS.existsSync(configured)) {
    return configured;
  }
  const binaryName = platform === "win32" ? "cua-driver.exe" : "cua-driver";
  const baseResources =
    resourcesPath ??
    (typeof (process as NodeJS.Process & { resourcesPath?: unknown }).resourcesPath === "string"
      ? (process as NodeJS.Process & { resourcesPath: string }).resourcesPath
      : null);
  if (!baseResources || !arch) return null;
  const candidate = NodePath.join(baseResources, "cua-driver", platform, arch, binaryName);
  return NodeFS.existsSync(candidate) ? candidate : null;
}

const IMAGE_EXTENSIONS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".bmp",
  ".tif",
  ".tiff",
]);

export type ClientComputerExecutionResponse =
  | { readonly ok: true; readonly text: string; readonly image: string | null }
  | {
      readonly ok: false;
      readonly code: OpenBotClientComputerFailureCode;
      readonly message: string;
    };

export interface ClientComputerMachineInfo {
  readonly platform: OpenBotClientComputerPlatform;
  readonly home: string;
  readonly shell: string;
  readonly displays: readonly OpenBotClientComputerDisplay[];
}

export interface ClientComputerCapturedImage {
  readonly base64: string;
  readonly width: number;
  readonly height: number;
}

export interface ClientComputerRunnerDeps {
  readonly platform: NodeJS.Platform;
  readonly arch?: string;
  readonly home?: string;
  readonly shell?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly getDisplays?: () => readonly OpenBotClientComputerDisplay[];
  readonly captureScreenshot?: () => Promise<ClientComputerCapturedImage>;
  readonly openExternal?: (url: string) => Promise<void>;
  readonly openPath?: (targetPath: string) => Promise<string>;
  readonly readClipboardText?: () => string;
  readonly writeClipboardText?: (text: string) => void;
  readonly readImageFile?: (filePath: string) => Promise<ClientComputerCapturedImage | null>;
  readonly runAppleScript?: (script: string) => Promise<string>;
  readonly runJxaScript?: (script: string, args?: readonly string[]) => Promise<string>;
  readonly runPowerShell?: (script: string, args?: readonly string[]) => Promise<string>;
  readonly runLinuxTool?: (command: string, args: readonly string[]) => Promise<string>;
  readonly getSystemIdleTime?: () => number;
  readonly acquireDisplayAwake?: () => () => void;
  readonly approveCommand?: (
    request: ClientComputerApprovalRequest,
  ) => Promise<ClientComputerApproval>;
  readonly approvalContext?: {
    readonly agentName: string;
    readonly serverName: string;
    readonly requireApproval?: boolean;
  };
  readonly delegateCuaDriver?: (
    tool: string,
    args: Record<string, unknown>,
  ) => Promise<ClientComputerExecutionResponse | null>;
  readonly cuaDriverSocketPath?: string | null;
  readonly userDataPath?: string | null;
}

let activeTurnCount = 0;
let displayAwakeController: ComputerUseDisplayAwake | null = null;

export function isClientComputerBusy(): boolean {
  return activeTurnCount > 0 || activeApprovalControllers.size > 0;
}

function ensureDisplayAwakeController(platform: NodeJS.Platform): ComputerUseDisplayAwake {
  if (!displayAwakeController) {
    const hold =
      platform === "darwin"
        ? (ended: () => void): ReleaseDisplayHold => {
            let fallbackRelease: ReleaseDisplayHold | null = null;
            const releaseCaffeinate = caffeinateDisplayHold(() => {
              fallbackRelease = powerSaveBlockerDisplayHold()(ended);
            })(ended);
            return () => {
              releaseCaffeinate();
              fallbackRelease?.();
            };
          }
        : powerSaveBlockerDisplayHold();
    displayAwakeController = new ComputerUseDisplayAwake({
      turnRunning: () => activeTurnCount > 0,
      hold,
    });
  }
  return displayAwakeController;
}

function beginComputerUseDisplayAwake(platform: NodeJS.Platform): () => void {
  activeTurnCount += 1;
  const controller = ensureDisplayAwakeController(platform);
  controller.noteToolCall();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    activeTurnCount = Math.max(0, activeTurnCount - 1);
    controller.turnEnded();
  };
}

export async function disposeClientComputerRunner(): Promise<void> {
  cancelClientComputerApproval();
  activeTurnCount = 0;
  displayAwakeController?.release();
  displayAwakeController = null;
}

const COMPUTER_TOOL_CATALOG = [
  {
    name: "screenshot",
    description: "Capture a PNG screenshot of the primary display.",
    parameters: "{}",
  },
  {
    name: "open_app",
    description: "Open a local application, file path, or http/https URL.",
    parameters: '{"target": "string"}',
  },
  {
    name: "clipboard_read",
    description: "Read current plain text from the desktop clipboard.",
    parameters: "{}",
  },
  {
    name: "clipboard_write",
    description: "Write plain text to the desktop clipboard.",
    parameters: '{"text": "string"}',
  },
  {
    name: "activate_app",
    description: "Bring an application to the foreground.",
    parameters: '{"app": "string"}',
  },
  {
    name: "key_press",
    description: "Send a keystroke or shortcut.",
    parameters: '{"key": "string", "modifiers"?: ["command"|"shift"|"option"|"control"]}',
  },
  {
    name: "type_text",
    description: "Type arbitrary text into the active input.",
    parameters: '{"text": "string"}',
  },
  {
    name: "mouse_move",
    description: "Move the mouse cursor to screen coordinates (x, y).",
    parameters: '{"x": number, "y": number}',
  },
  {
    name: "mouse_click",
    description: "Click the mouse at screen coordinates (x, y).",
    parameters: '{"x": number, "y": number, "button"?: "left"|"right"|"middle", "clicks"?: number}',
  },
  {
    name: "mouse_drag",
    description: "Drag the mouse from (fromX, fromY) to (toX, toY).",
    parameters: '{"fromX": number, "fromY": number, "toX": number, "toY": number}',
  },
  {
    name: "mouse_scroll",
    description: "Scroll at optional (x, y) by deltaX/deltaY lines.",
    parameters: '{"x"?: number, "y"?: number, "deltaX"?: number, "deltaY"?: number}',
  },
  {
    name: "list_windows",
    description: "List visible application windows with titles and screen bounds.",
    parameters: '{"app"?: "string"}',
  },
  {
    name: "read_structured_tree",
    description: "Read the accessibility UI element tree for the target or frontmost app.",
    parameters: '{"app"?: "string", "query"?: "string", "maxElements"?: number}',
  },
  {
    name: "get_idle_time",
    description: "Return system idle time in seconds.",
    parameters: "{}",
  },
] as const;

export function mapClientComputerPlatform(
  platform: NodeJS.Platform,
): OpenBotClientComputerPlatform {
  if (platform === "darwin" || platform === "win32" || platform === "linux") {
    return platform;
  }
  throw new Error(`Unsupported client computer platform: ${platform}`);
}

function fail(
  code: OpenBotClientComputerFailureCode,
  message: string,
): ClientComputerExecutionResponse {
  return {
    ok: false,
    code,
    message: message.slice(0, ERROR_LIMIT_CHARS),
  };
}

function errorCodeOf(cause: unknown): string | undefined {
  return cause instanceof Error && "code" in cause && typeof cause.code === "string"
    ? cause.code
    : undefined;
}

function causeMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

function ioFailure(cause: unknown, subject: string): ClientComputerExecutionResponse {
  const code = errorCodeOf(cause);
  if (code === "ENOENT") return fail("not-found", `Not found: ${subject}`);
  if (code === "EACCES" || code === "EPERM") return fail("failed", `No permission: ${subject}`);
  if (code === "EISDIR") return fail("failed", `${subject} is a folder. Use list_directory.`);
  return fail("failed", causeMessage(cause));
}

function cleanControlText(value: string): string {
  const visible = NodeUtil.stripVTControlCharacters(value).replaceAll("\r\n", "\n");
  let result = "";
  for (const character of visible) {
    const code = character.charCodeAt(0);
    if (code === 10 || code === 9 || (code >= 32 && code !== 127)) {
      result += character;
    }
  }
  return result;
}

export function capHeadTailText(value: string, limit = TEXT_LIMIT_BYTES): string {
  const bytes = Buffer.from(value, "utf8");
  if (bytes.length <= limit) return value;
  const half = Math.floor(limit / 2);
  const omitted = bytes.length - half * 2;
  return `${bytes.subarray(0, half).toString("utf8")}\n[${omitted} bytes left out]\n${bytes.subarray(bytes.length - half).toString("utf8")}`;
}

function formatByteSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(value < 10 ? 1 : 0)} ${units[unit]}`;
}

function resolveComputerPath(input: string, home: string, platform: NodeJS.Platform): string {
  const paths = platform === "win32" ? NodePath.win32 : NodePath.posix;
  if (input === "~") return home;
  if (input.startsWith("~/") || (platform === "win32" && input.startsWith("~\\"))) {
    return paths.join(home, input.slice(2));
  }
  return paths.resolve(home, input);
}

function isLikelyBinary(bytes: Buffer): boolean {
  return bytes.subarray(0, BINARY_PROBE_BYTES).includes(0);
}

function isWebTarget(target: string): boolean {
  if (!URL.canParse(target)) return false;
  const protocol = new URL(target).protocol;
  return protocol === "http:" || protocol === "https:" || protocol === "mailto:";
}

class OutputCapture {
  readonly #head: Buffer[] = [];
  #headBytes = 0;
  #tail: Buffer[] = [];
  #tailBytes = 0;
  #total = 0;

  readonly add = (chunk: Buffer): void => {
    this.#total += chunk.length;
    if (this.#headBytes < OUTPUT_HEAD_BYTES) {
      const taken = chunk.subarray(0, OUTPUT_HEAD_BYTES - this.#headBytes);
      this.#head.push(taken);
      this.#headBytes += taken.length;
      chunk = chunk.subarray(taken.length);
      if (chunk.length === 0) return;
    }
    this.#tail.push(chunk);
    this.#tailBytes += chunk.length;
    if (this.#tailBytes > OUTPUT_TAIL_BYTES * 2) {
      const joined = Buffer.concat(this.#tail);
      this.#tail = [joined.subarray(joined.length - OUTPUT_TAIL_BYTES)];
      this.#tailBytes = OUTPUT_TAIL_BYTES;
    }
  };

  text(): string {
    const head = Buffer.concat(this.#head).toString("utf8");
    const tail = Buffer.concat(this.#tail);
    const kept = tail.subarray(Math.max(0, tail.length - OUTPUT_TAIL_BYTES));
    const omitted = this.#total - this.#headBytes - kept.length;
    const middle = omitted > 0 ? `\n[${omitted} bytes of output left out]\n` : "";
    return cleanControlText(head + middle + kept.toString("utf8"));
  }
}

function resolveShell(
  platform: NodeJS.Platform,
  shell: string,
  env: Readonly<Record<string, string | undefined>>,
) {
  if (platform === "win32") {
    const root = env.SystemRoot?.trim() || env.windir?.trim() || "C:\\Windows";
    return {
      file: NodePath.win32.join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
      args: ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command"] as const,
    };
  }
  const file = shell.startsWith("/") ? shell : "/bin/sh";
  return { file, args: ["-lc"] as const };
}

function endProcessTree(child: NodeChildProcess.ChildProcess, platform: NodeJS.Platform): void {
  const pid = child.pid;
  if (pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
  if (platform === "win32") {
    NodeChildProcess.execFile(
      "taskkill",
      ["/pid", String(pid), "/T", "/F"],
      { windowsHide: true },
      () => undefined,
    );
    return;
  }
  const sendSignal = (name: NodeJS.Signals) => {
    try {
      process.kill(-pid, name);
    } catch {
      child.kill(name);
    }
  };
  sendSignal("SIGTERM");
  // oxlint-disable-next-line effecttsgo/global-timers -- Raw Node child process grace-kill timer outside Effect runtime.
  setTimeout(() => {
    if (child.exitCode === null && child.signalCode === null) {
      sendSignal("SIGKILL");
    }
  }, KILL_GRACE_MS).unref();
}

interface RunOutcome {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly timedOut: boolean;
  readonly output: string;
}

function runShellCommand(
  platform: NodeJS.Platform,
  shell: string,
  env: Readonly<Record<string, string | undefined>>,
  command: string,
  cwd: string,
  timeoutMs: number,
): Promise<RunOutcome> {
  const resolved = resolveShell(platform, shell, env);
  return new Promise<RunOutcome>((resolve, reject) => {
    let child: NodeChildProcess.ChildProcess;
    try {
      child = NodeChildProcess.spawn(resolved.file, [...resolved.args, command], {
        cwd,
        env,
        detached: platform !== "win32",
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      });
    } catch (error) {
      reject(error);
      return;
    }

    const output = new OutputCapture();
    child.stdout?.on("data", output.add);
    child.stderr?.on("data", output.add);

    let timedOut = false;
    let settled = false;
    let drainTimer: ReturnType<typeof setTimeout> | null = null;
    // oxlint-disable-next-line effecttsgo/global-timers -- Raw Node child process deadline timer outside Effect runtime.
    const deadline = setTimeout(() => {
      timedOut = true;
      endProcessTree(child, platform);
    }, timeoutMs);

    const finish = (code: number | null, signal: NodeJS.Signals | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      if (drainTimer) clearTimeout(drainTimer);
      child.stdout?.destroy();
      child.stderr?.destroy();
      resolve({ code, signal, timedOut, output: output.text() });
    };

    child.once("error", (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      if (drainTimer) clearTimeout(drainTimer);
      reject(error);
    });

    child.once("close", finish);
    child.once("exit", (code, signal) => {
      // oxlint-disable-next-line effecttsgo/global-timers -- Brief stdio drain window after child process exit.
      drainTimer = setTimeout(() => {
        child.off("close", finish);
        finish(code, signal);
      }, STREAM_DRAIN_MS);
    });
  });
}

async function readStartOfFile(filePath: string): Promise<{ bytes: Buffer; more: boolean }> {
  const handle = await NodeFSP.open(filePath, "r");
  try {
    const buffer = Buffer.alloc(TEXT_LIMIT_BYTES + 1);
    let filled = 0;
    while (filled < buffer.length) {
      const { bytesRead } = await handle.read(buffer, filled, buffer.length - filled, filled);
      if (bytesRead === 0) break;
      filled += bytesRead;
    }
    return {
      bytes: buffer.subarray(0, Math.min(filled, TEXT_LIMIT_BYTES)),
      more: filled > TEXT_LIMIT_BYTES,
    };
  } finally {
    await handle.close();
  }
}

async function loadElectronModule(): Promise<typeof import("electron") | null> {
  try {
    return await import("electron");
  } catch {
    return null;
  }
}

async function defaultCaptureScreenshot(
  platform: NodeJS.Platform,
): Promise<ClientComputerCapturedImage> {
  const electron = await loadElectronModule();
  if (!electron) {
    throw new Error("Electron desktopCapturer is unavailable in this environment.");
  }
  if (
    platform === "darwin" &&
    typeof electron.systemPreferences?.getMediaAccessStatus === "function" &&
    electron.systemPreferences.getMediaAccessStatus("screen") !== "granted"
  ) {
    throw new Error(
      "Screen Recording permission is required to capture screenshots. Allow Bud Code in System Settings → Privacy & Security → Screen Recording.",
    );
  }
  const primary = electron.screen.getPrimaryDisplay();
  const width = Math.max(1, Math.round(primary.size.width * (primary.scaleFactor || 1)));
  const height = Math.max(1, Math.round(primary.size.height * (primary.scaleFactor || 1)));
  const sources = await electron.desktopCapturer.getSources({
    types: ["screen"],
    thumbnailSize: { width, height },
  });
  const matched =
    sources.find((source) => source.display_id === String(primary.id)) ?? sources[0] ?? null;
  if (!matched || matched.thumbnail.isEmpty()) {
    throw new Error(
      "Could not capture primary display screenshot (check Screen Recording permission).",
    );
  }
  const encoded = encodeComputerImage(matched.thumbnail);
  if (!encoded) {
    throw new Error("Could not encode primary display screenshot within the wire size limit.");
  }
  return encoded;
}

async function defaultReadImageFile(filePath: string): Promise<ClientComputerCapturedImage | null> {
  const electron = await loadElectronModule();
  if (electron) {
    const image = electron.nativeImage.createFromPath(filePath);
    if (!image.isEmpty()) {
      return encodeComputerImage(image);
    }
  }
  const raw = await NodeFSP.readFile(filePath);
  if (raw.length === 0) return null;
  const base64 = raw.toString("base64");
  if (base64.length > CLIENT_COMPUTER_IMAGE_LIMIT) return null;
  return {
    base64,
    width: 0,
    height: 0,
  };
}

export async function getClientComputerMachineInfo(
  deps: ClientComputerRunnerDeps,
): Promise<ClientComputerMachineInfo> {
  const platform = mapClientComputerPlatform(deps.platform);
  const env = deps.env ?? process.env;
  const home = deps.home ?? NodeOS.homedir();
  const shell = deps.shell ?? env.SHELL ?? env.ComSpec ?? "";

  let displays: readonly OpenBotClientComputerDisplay[];
  if (deps.getDisplays) {
    displays = deps.getDisplays();
  } else {
    const electron = await loadElectronModule();
    if (electron) {
      const primaryId = electron.screen.getPrimaryDisplay().id;
      displays = electron.screen.getAllDisplays().map((display) => ({
        id: String(display.id),
        width: Math.max(1, Math.round(display.size.width)),
        height: Math.max(1, Math.round(display.size.height)),
        scaleFactor: display.scaleFactor,
        primary: display.id === primaryId,
      }));
    } else {
      displays = [];
    }
  }

  return {
    platform,
    home,
    shell,
    displays,
  };
}

function runAppleScript(script: string): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    NodeChildProcess.execFile(
      "osascript",
      ["-e", script],
      { timeout: 10_000 },
      (error, stdout, stderr) => {
        if (error) {
          reject(new Error(stderr.trim() || error.message));
          return;
        }
        resolve(stdout.trim());
      },
    );
  });
}

function runJxaScript(script: string, args: readonly string[] = []): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    NodeChildProcess.execFile(
      "osascript",
      ["-l", "JavaScript", "-e", script, "--", ...args],
      { timeout: 15_000, maxBuffer: 2 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error) {
          reject(new Error(stderr.trim() || error.message));
          return;
        }
        resolve(stdout.trim());
      },
    );
  });
}

function runPowerShellScript(
  script: string,
  args: readonly string[] = [],
  env: Readonly<Record<string, string | undefined>> = process.env,
): Promise<string> {
  const root = env.SystemRoot?.trim() || env.windir?.trim() || "C:\\Windows";
  const file = NodePath.win32.join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const argEnv: Record<string, string | undefined> = { ...env };
  args.forEach((value, index) => {
    argEnv[`OPENBOT_ARG_${index}`] = value;
  });
  return new Promise<string>((resolve, reject) => {
    NodeChildProcess.execFile(
      file,
      ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script],
      { timeout: 15_000, maxBuffer: 2 * 1024 * 1024, windowsHide: true, env: argEnv },
      (error, stdout, stderr) => {
        if (error) {
          reject(new Error(stderr.trim() || error.message));
          return;
        }
        resolve(stdout.trim());
      },
    );
  });
}

function runLinuxCommand(command: string, args: readonly string[]): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    NodeChildProcess.execFile(
      command,
      [...args],
      { timeout: 15_000, maxBuffer: 2 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error) {
          reject(new Error(stderr.trim() || error.message));
          return;
        }
        resolve(stdout.trim());
      },
    );
  });
}

async function runLinuxWithFallback(
  runner: (command: string, args: readonly string[]) => Promise<string>,
  attempts: readonly (readonly [string, readonly string[]])[],
): Promise<string> {
  let lastError: unknown = null;
  for (const [command, args] of attempts) {
    try {
      return await runner(command, args);
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

const KNOWN_KEY_MODIFIERS = new Set([
  "command",
  "cmd",
  "meta",
  "super",
  "control",
  "ctrl",
  "shift",
  "alt",
  "option",
  "opt",
]);

function parseKeyCombo(
  rawKey: string,
  explicitModifiers: readonly string[],
): { readonly key: string; readonly modifiers: readonly string[] } {
  const trimmed = rawKey.trim();
  const parsedModifiers: string[] = [];
  let key = trimmed;

  if (trimmed.length > 1 && trimmed.includes("+")) {
    const endsWithPlus = trimmed.endsWith("++");
    const rawParts = (endsWithPlus ? trimmed.slice(0, -2) : trimmed).split("+");
    const candidateModifiers = endsWithPlus ? rawParts : rawParts.slice(0, -1);
    const candidateKey = endsWithPlus ? "+" : (rawParts.at(-1) ?? "");
    if (
      candidateModifiers.length > 0 &&
      candidateKey.length > 0 &&
      candidateModifiers.every((part) => KNOWN_KEY_MODIFIERS.has(part.trim().toLowerCase()))
    ) {
      parsedModifiers.push(...candidateModifiers.map((part) => part.trim()));
      key = candidateKey.trim() || candidateKey;
    }
  }

  const seen = new Set<string>();
  const modifiers: string[] = [];
  for (const mod of [...parsedModifiers, ...explicitModifiers]) {
    const normalized = mod.trim().toLowerCase();
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    modifiers.push(normalized);
  }
  return { key, modifiers };
}

const MAC_KEY_CODES: Readonly<Record<string, number>> = {
  enter: 36,
  return: 36,
  escape: 53,
  esc: 53,
  tab: 48,
  space: 49,
  backspace: 51,
  delete: 51,
  forwarddelete: 117,
  del: 117,
  up: 126,
  arrowup: 126,
  down: 125,
  arrowdown: 125,
  left: 123,
  arrowleft: 123,
  right: 124,
  arrowright: 124,
  home: 115,
  end: 119,
  pageup: 116,
  page_up: 116,
  pgup: 116,
  pagedown: 121,
  page_down: 121,
  pgdn: 121,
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
  f12: 111,
};

function toMacKeyScript(key: string, modifiers: readonly string[]): string {
  const mappedModifiers: string[] = [];
  const seen = new Set<string>();
  for (const mod of modifiers) {
    const lower = mod.toLowerCase();
    let clause: string | null = null;
    if (lower === "command" || lower === "cmd" || lower === "meta" || lower === "super") {
      clause = "command down";
    } else if (lower === "shift") {
      clause = "shift down";
    } else if (lower === "option" || lower === "opt" || lower === "alt") {
      clause = "option down";
    } else if (lower === "control" || lower === "ctrl") {
      clause = "control down";
    }
    if (clause && !seen.has(clause)) {
      seen.add(clause);
      mappedModifiers.push(clause);
    }
  }
  const usingClause = mappedModifiers.length > 0 ? ` using {${mappedModifiers.join(", ")}}` : "";
  const keyCode = MAC_KEY_CODES[key.toLowerCase()];
  if (keyCode !== undefined) {
    return `tell application "System Events" to key code ${keyCode}${usingClause}`;
  }
  return `tell application "System Events" to keystroke "${escapeAppleScriptString(key)}"${usingClause}`;
}

const LINUX_EVDEV_KEYS: Readonly<Record<string, number>> = {
  esc: 1,
  escape: 1,
  "1": 2,
  "2": 3,
  "3": 4,
  "4": 5,
  "5": 6,
  "6": 7,
  "7": 8,
  "8": 9,
  "9": 10,
  "0": 11,
  "-": 12,
  "=": 13,
  backspace: 14,
  tab: 15,
  q: 16,
  w: 17,
  e: 18,
  r: 19,
  t: 20,
  y: 21,
  u: 22,
  i: 23,
  o: 24,
  p: 25,
  "[": 26,
  "]": 27,
  enter: 28,
  return: 28,
  a: 30,
  s: 31,
  d: 32,
  f: 33,
  g: 34,
  h: 35,
  j: 36,
  k: 37,
  l: 38,
  ";": 39,
  "'": 40,
  "`": 41,
  "\\": 43,
  z: 44,
  x: 45,
  c: 46,
  v: 47,
  b: 48,
  n: 49,
  m: 50,
  ",": 51,
  ".": 52,
  "/": 53,
  space: 57,
  f1: 59,
  f2: 60,
  f3: 61,
  f4: 62,
  f5: 63,
  f6: 64,
  f7: 65,
  f8: 66,
  f9: 67,
  f10: 68,
  f11: 87,
  f12: 88,
  home: 102,
  up: 103,
  arrowup: 103,
  pageup: 104,
  page_up: 104,
  pgup: 104,
  left: 105,
  arrowleft: 105,
  right: 106,
  arrowright: 106,
  end: 107,
  down: 108,
  arrowdown: 108,
  pagedown: 109,
  page_down: 109,
  pgdn: 109,
  insert: 110,
  delete: 111,
  forwarddelete: 111,
  del: 111,
};

function toYdotoolKeyArgs(key: string, modifiers: readonly string[]): readonly string[] | null {
  const lowerKey = key.toLowerCase();
  const keyCode = LINUX_EVDEV_KEYS[lowerKey];
  if (keyCode === undefined) return null;

  const modCodes: number[] = [];
  const seen = new Set<number>();
  const addMod = (code: number) => {
    if (!seen.has(code)) {
      seen.add(code);
      modCodes.push(code);
    }
  };
  for (const mod of modifiers) {
    const lower = mod.toLowerCase();
    if (lower === "control" || lower === "ctrl") addMod(29);
    else if (lower === "shift") addMod(42);
    else if (lower === "alt" || lower === "option" || lower === "opt") addMod(56);
    else if (lower === "command" || lower === "cmd" || lower === "meta" || lower === "super") {
      addMod(125);
    }
  }
  if (key.length === 1 && key >= "A" && key <= "Z") {
    addMod(42);
  }

  return [
    ...modCodes.map((code) => `${code}:1`),
    `${keyCode}:1`,
    `${keyCode}:0`,
    ...[...modCodes].reverse().map((code) => `${code}:0`),
  ];
}

function toWindowsSendKeys(key: string, modifiers: readonly string[]): string {
  const prefix = modifiers
    .map((mod) => {
      const lower = mod.toLowerCase();
      if (lower === "control" || lower === "ctrl" || lower === "command" || lower === "cmd") {
        return "^";
      }
      if (lower === "shift") return "+";
      if (lower === "alt" || lower === "option" || lower === "opt") return "%";
      return "";
    })
    .join("");
  const specialKeys: Record<string, string> = {
    enter: "{ENTER}",
    return: "{ENTER}",
    tab: "{TAB}",
    escape: "{ESC}",
    esc: "{ESC}",
    backspace: "{BACKSPACE}",
    delete: "{DELETE}",
    forwarddelete: "{DELETE}",
    del: "{DELETE}",
    up: "{UP}",
    arrowup: "{UP}",
    down: "{DOWN}",
    arrowdown: "{DOWN}",
    left: "{LEFT}",
    arrowleft: "{LEFT}",
    right: "{RIGHT}",
    arrowright: "{RIGHT}",
    home: "{HOME}",
    end: "{END}",
    pageup: "{PGUP}",
    page_up: "{PGUP}",
    pgup: "{PGUP}",
    pagedown: "{PGDN}",
    page_down: "{PGDN}",
    pgdn: "{PGDN}",
    space: " ",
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
  const mapped = specialKeys[key.toLowerCase()] ?? escapeSendKeysLiteral(key);
  return `${prefix}${mapped}`;
}

function escapeSendKeysLiteral(text: string): string {
  return text.replace(/[+^%~(){}[\]]/g, (ch) => `{${ch}}`);
}

function toXdotoolKey(key: string, modifiers: readonly string[]): string {
  const mods = modifiers
    .map((mod) => {
      const lower = mod.toLowerCase();
      if (lower === "control" || lower === "ctrl") return "ctrl";
      if (lower === "shift") return "shift";
      if (lower === "alt" || lower === "option" || lower === "opt") return "alt";
      if (lower === "command" || lower === "cmd" || lower === "meta" || lower === "super") {
        return "super";
      }
      return null;
    })
    .filter((entry) => entry !== null);
  const specialKeys: Record<string, string> = {
    enter: "Return",
    return: "Return",
    tab: "Tab",
    escape: "Escape",
    esc: "Escape",
    backspace: "BackSpace",
    delete: "Delete",
    forwarddelete: "Delete",
    del: "Delete",
    up: "Up",
    arrowup: "Up",
    down: "Down",
    arrowdown: "Down",
    left: "Left",
    arrowleft: "Left",
    right: "Right",
    arrowright: "Right",
    home: "Home",
    end: "End",
    pageup: "Page_Up",
    page_up: "Page_Up",
    pgup: "Page_Up",
    pagedown: "Page_Down",
    page_down: "Page_Down",
    pgdn: "Page_Down",
    space: "space",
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
  const mappedKey = specialKeys[key.toLowerCase()] ?? key;
  return [...mods, mappedKey].join("+");
}

function parseWmctrlWindows(stdout: string, appFilter: string): string {
  const filter = appFilter.trim().toLowerCase();
  const out: Array<{
    app: string;
    title: string;
    frontmost: boolean;
    bounds: { x: number; y: number; width: number; height: number };
  }> = [];
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    // wmctrl -lGp format: <winId> <desktop> <pid> <x> <y> <w> <h> <host> <title...>
    const match = /^(\S+)\s+(-?\d+)\s+(\d+)\s+(-?\d+)\s+(-?\d+)\s+(\d+)\s+(\d+)\s+\S+\s*(.*)$/.exec(
      line,
    );
    if (!match) continue;
    const [, , , pidStr, xStr, yStr, wStr, hStr, title = ""] = match;
    if (filter && !title.toLowerCase().includes(filter)) continue;
    out.push({
      app: `pid:${pidStr}`,
      title: title.trim(),
      frontmost: out.length === 0,
      bounds: {
        x: Number(xStr),
        y: Number(yStr),
        width: Number(wStr),
        height: Number(hStr),
      },
    });
    if (out.length >= 80) break;
  }
  return JSON.stringify(out);
}

const PS_WIN32_MOUSE_TYPE = `
Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class OpenBotWin32 {
  [StructLayout(LayoutKind.Sequential)]
  public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, int dx, int dy, int dwData, UIntPtr dwExtraInfo);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);
}
"@
`;

const PS_ACTIVATE_APP_SCRIPT = `${PS_WIN32_MOUSE_TYPE}
$target = $env:OPENBOT_ARG_0
$proc = Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and ($_.ProcessName -like "*$target*" -or $_.MainWindowTitle -like "*$target*") } | Select-Object -First 1
if (-not $proc) { throw "Window not found for $target" }
[OpenBotWin32]::ShowWindow($proc.MainWindowHandle, 9) | Out-Null
[OpenBotWin32]::SetForegroundWindow($proc.MainWindowHandle) | Out-Null
Write-Output $proc.ProcessName
`;

const PS_SEND_KEYS_SCRIPT = `
Add-Type -AssemblyName System.Windows.Forms
[System.Windows.Forms.SendKeys]::SendWait($env:OPENBOT_ARG_0)
`;

const PS_MOUSE_MOVE_SCRIPT = `${PS_WIN32_MOUSE_TYPE}
[OpenBotWin32]::SetCursorPos([int]$env:OPENBOT_ARG_0, [int]$env:OPENBOT_ARG_1) | Out-Null
Write-Output ('{"x":' + [int]$env:OPENBOT_ARG_0 + ',"y":' + [int]$env:OPENBOT_ARG_1 + '}')
`;

const PS_MOUSE_CLICK_SCRIPT = `${PS_WIN32_MOUSE_TYPE}
$x = [int]$env:OPENBOT_ARG_0
$y = [int]$env:OPENBOT_ARG_1
$btn = $env:OPENBOT_ARG_2
$clicks = [Math]::Max(1, [Math]::Min(3, [int]$env:OPENBOT_ARG_3))
$down = if ($btn -eq "right") { 0x0008 } elseif ($btn -eq "middle") { 0x0020 } else { 0x0002 }
$up = if ($btn -eq "right") { 0x0010 } elseif ($btn -eq "middle") { 0x0040 } else { 0x0004 }
[OpenBotWin32]::SetCursorPos($x, $y) | Out-Null
for ($i = 0; $i -lt $clicks; $i++) {
  [OpenBotWin32]::mouse_event($down, 0, 0, 0, [UIntPtr]::Zero)
  [OpenBotWin32]::mouse_event($up, 0, 0, 0, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 30
}
Write-Output (@{ x = $x; y = $y; button = $btn; clicks = $clicks } | ConvertTo-Json -Compress)
`;

const PS_MOUSE_DRAG_SCRIPT = `${PS_WIN32_MOUSE_TYPE}
$fx = [int]$env:OPENBOT_ARG_0
$fy = [int]$env:OPENBOT_ARG_1
$tx = [int]$env:OPENBOT_ARG_2
$ty = [int]$env:OPENBOT_ARG_3
[OpenBotWin32]::SetCursorPos($fx, $fy) | Out-Null
[OpenBotWin32]::mouse_event(0x0002, 0, 0, 0, [UIntPtr]::Zero)
for ($i = 1; $i -le 8; $i++) {
  $t = $i / 8.0
  [OpenBotWin32]::SetCursorPos([int]($fx + ($tx - $fx) * $t), [int]($fy + ($ty - $fy) * $t)) | Out-Null
  Start-Sleep -Milliseconds 15
}
[OpenBotWin32]::mouse_event(0x0004, 0, 0, 0, [UIntPtr]::Zero)
Write-Output (@{ fromX = $fx; fromY = $fy; toX = $tx; toY = $ty } | ConvertTo-Json -Compress)
`;

const PS_MOUSE_SCROLL_SCRIPT = `${PS_WIN32_MOUSE_TYPE}
if (-not [string]::IsNullOrEmpty($env:OPENBOT_ARG_0) -and -not [string]::IsNullOrEmpty($env:OPENBOT_ARG_1)) {
  [OpenBotWin32]::SetCursorPos([int]$env:OPENBOT_ARG_0, [int]$env:OPENBOT_ARG_1) | Out-Null
}
$dy = [int]$env:OPENBOT_ARG_2
$dx = [int]$env:OPENBOT_ARG_3
if ($dy -ne 0) { [OpenBotWin32]::mouse_event(0x0800, 0, 0, $dy * 120, [UIntPtr]::Zero) }
if ($dx -ne 0) { [OpenBotWin32]::mouse_event(0x01000, 0, 0, $dx * 120, [UIntPtr]::Zero) }
Write-Output (@{ deltaX = $dx; deltaY = $dy } | ConvertTo-Json -Compress)
`;

const PS_LIST_WINDOWS_SCRIPT = `${PS_WIN32_MOUSE_TYPE}
$rawFilter = if ([string]::IsNullOrEmpty($env:OPENBOT_ARG_0)) { "" } else { $env:OPENBOT_ARG_0 }
$filter = $rawFilter.ToLowerInvariant()
$fg = [OpenBotWin32]::GetForegroundWindow()
$out = @()
foreach ($proc in (Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle })) {
  if ($filter -and -not ($proc.ProcessName.ToLowerInvariant().Contains($filter) -or $proc.MainWindowTitle.ToLowerInvariant().Contains($filter))) { continue }
  $rect = New-Object OpenBotWin32+RECT
  $bounds = $null
  if ([OpenBotWin32]::GetWindowRect($proc.MainWindowHandle, [ref]$rect)) {
    $bounds = @{ x = $rect.Left; y = $rect.Top; width = $rect.Right - $rect.Left; height = $rect.Bottom - $rect.Top }
  }
  $out += @{ app = $proc.ProcessName; title = $proc.MainWindowTitle; frontmost = ($proc.MainWindowHandle -eq $fg); bounds = $bounds }
  if ($out.Count -ge 80) { break }
}
ConvertTo-Json -InputObject $out -Compress -Depth 4
`;

const PS_READ_STRUCTURED_TREE_SCRIPT = `${PS_WIN32_MOUSE_TYPE}
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$target = $env:OPENBOT_ARG_0
$rawQuery = if ([string]::IsNullOrEmpty($env:OPENBOT_ARG_1)) { "" } else { $env:OPENBOT_ARG_1 }
$query = $rawQuery.ToLowerInvariant()
$rawMax = if ([string]::IsNullOrEmpty($env:OPENBOT_ARG_2)) { 120 } else { [int]$env:OPENBOT_ARG_2 }
$max = [Math]::Max(10, [Math]::Min(300, $rawMax))
$hwnd = [OpenBotWin32]::GetForegroundWindow()
$appName = $target
if ($target) {
  $proc = Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and ($_.ProcessName -like "*$target*" -or $_.MainWindowTitle -like "*$target*") } | Select-Object -First 1
  if ($proc) { $hwnd = $proc.MainWindowHandle; $appName = $proc.ProcessName }
}
$root = if ($hwnd -ne [IntPtr]::Zero) { [System.Windows.Automation.AutomationElement]::FromHandle($hwnd) } else { $null }
if (-not $root) { Write-Output '{"app":null,"elements":[]}'; exit 0 }
$walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
$queue = New-Object System.Collections.Generic.Queue[object]
$queue.Enqueue(@{ node = $root; depth = 0 })
$elements = @()
while ($queue.Count -gt 0 -and $elements.Count -lt $max) {
  $item = $queue.Dequeue()
  $node = $item.node; $depth = $item.depth
  if ($depth -gt 6) { continue }
  $role = $node.Current.ControlType.ProgrammaticName
  $title = $node.Current.Name
  $rect = $node.Current.BoundingRectangle
  $bounds = if (-not $rect.IsEmpty) { @{ x = [int]$rect.X; y = [int]$rect.Y; width = [int]$rect.Width; height = [int]$rect.Height } } else { $null }
  $hay = "$role $title".ToLowerInvariant()
  if (-not $query -or $hay.Contains($query)) {
    $elements += @{ depth = $depth; role = $role; title = $title; description = ""; value = ""; bounds = $bounds }
  }
  $child = $walker.GetFirstChild($node)
  $childCount = 0
  while ($child -ne $null -and $childCount -lt 40) {
    $queue.Enqueue(@{ node = $child; depth = $depth + 1 })
    $child = $walker.GetNextSibling($child)
    $childCount++
  }
}
ConvertTo-Json -InputObject @{ app = $appName; elements = $elements } -Compress -Depth 5
`;

const LINUX_ATSPI_TREE_SCRIPT = `
import json, sys
try:
  import pyatspi
except Exception as exc:
  sys.stderr.write("pyatspi unavailable: " + str(exc))
  sys.exit(2)
target = (sys.argv[1] if len(sys.argv) > 1 else "").strip().lower()
query = (sys.argv[2] if len(sys.argv) > 2 else "").strip().lower()
max_el = max(10, min(300, int(sys.argv[3]) if len(sys.argv) > 3 else 120))
desktop = pyatspi.Registry.getDesktop(0)
root = None
app_name = target or None
for app in desktop:
  if not app: continue
  name = str(app.name or "")
  if target and target in name.lower():
    root = app; app_name = name; break
  if not target and root is None:
    for win in app:
      try:
        if win and win.getState().contains(pyatspi.STATE_ACTIVE):
          root = win; app_name = name; break
      except Exception:
        pass
  if root is not None: break
if root is None:
  print(json.dumps({"app": app_name, "elements": []}))
  sys.exit(0)
elements = []
queue = [(root, 0)]
while queue and len(elements) < max_el:
  node, depth = queue.pop(0)
  if depth > 6: continue
  role = ""; title = ""; desc = ""
  try: role = str(node.getRoleName() or "")
  except Exception: pass
  try: title = str(node.name or "")
  except Exception: pass
  try: desc = str(node.description or "")
  except Exception: pass
  hay = (role + " " + title + " " + desc).lower()
  if not query or query in hay:
    if role or title or desc:
      elements.append({"depth": depth, "role": role, "title": title, "description": desc, "value": "", "bounds": None})
  try:
    for i in range(min(40, node.childCount)):
      child = node.getChildAtIndex(i)
      if child: queue.append((child, depth + 1))
  except Exception:
    pass
print(json.dumps({"app": app_name, "elements": elements}))
`;

function escapeAppleScriptString(value: string): string {
  return value.replaceAll("\\", "\\\\").replaceAll('"', '\\"');
}

function readFiniteNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

const JXA_MOUSE_MOVE_SCRIPT = `
function run(argv) {
  ObjC.import("CoreGraphics");
  const x = Number(argv[0]);
  const y = Number(argv[1]);
  const pt = $.CGPointMake(x, y);
  const evt = $.CGEventCreateMouseEvent(null, $.kCGEventMouseMoved, pt, $.kCGMouseButtonLeft);
  $.CGEventPost($.kCGHIDEventTap, evt);
  return JSON.stringify({ x, y });
}
`;

const JXA_MOUSE_CLICK_SCRIPT = `
function run(argv) {
  ObjC.import("CoreGraphics");
  const x = Number(argv[0]);
  const y = Number(argv[1]);
  const button = String(argv[2] || "left");
  const clicks = Math.max(1, Math.min(3, Number(argv[3] || 1)));
  const pt = $.CGPointMake(x, y);
  const downType = button === "right" ? $.kCGEventRightMouseDown : button === "middle" ? $.kCGEventOtherMouseDown : $.kCGEventLeftMouseDown;
  const upType = button === "right" ? $.kCGEventRightMouseUp : button === "middle" ? $.kCGEventOtherMouseUp : $.kCGEventLeftMouseUp;
  const cgBtn = button === "right" ? $.kCGMouseButtonRight : button === "middle" ? $.kCGMouseButtonCenter : $.kCGMouseButtonLeft;
  const moveEvt = $.CGEventCreateMouseEvent(null, $.kCGEventMouseMoved, pt, $.kCGMouseButtonLeft);
  $.CGEventPost($.kCGHIDEventTap, moveEvt);
  for (let i = 1; i <= clicks; i++) {
    const down = $.CGEventCreateMouseEvent(null, downType, pt, cgBtn);
    $.CGEventSetIntegerValueField(down, $.kCGMouseEventClickState, i);
    $.CGEventPost($.kCGHIDEventTap, down);
    const up = $.CGEventCreateMouseEvent(null, upType, pt, cgBtn);
    $.CGEventSetIntegerValueField(up, $.kCGMouseEventClickState, i);
    $.CGEventPost($.kCGHIDEventTap, up);
    delay(0.03);
  }
  return JSON.stringify({ x, y, button, clicks });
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
  $.CGEventPost($.kCGHIDEventTap, $.CGEventCreateMouseEvent(null, $.kCGEventLeftMouseDown, start, $.kCGMouseButtonLeft));
  const steps = 8;
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const pt = $.CGPointMake(fromX + (toX - fromX) * t, fromY + (toY - fromY) * t);
    $.CGEventPost($.kCGHIDEventTap, $.CGEventCreateMouseEvent(null, $.kCGEventLeftMouseDragged, pt, $.kCGMouseButtonLeft));
    delay(0.015);
  }
  $.CGEventPost($.kCGHIDEventTap, $.CGEventCreateMouseEvent(null, $.kCGEventLeftMouseUp, end, $.kCGMouseButtonLeft));
  return JSON.stringify({ fromX, fromY, toX, toY });
}
`;

const JXA_MOUSE_SCROLL_SCRIPT = `
function run(argv) {
  ObjC.import("CoreGraphics");
  const hasPos = argv[0] !== "" && argv[1] !== "";
  if (hasPos) {
    const pt = $.CGPointMake(Number(argv[0]), Number(argv[1]));
    $.CGEventPost($.kCGHIDEventTap, $.CGEventCreateMouseEvent(null, $.kCGEventMouseMoved, pt, $.kCGMouseButtonLeft));
  }
  const deltaY = Math.round(Number(argv[2] || 0));
  const deltaX = Math.round(Number(argv[3] || 0));
  const evt = $.CGEventCreateScrollWheelEvent(null, $.kCGScrollEventUnitLine, 2, deltaY, deltaX);
  $.CGEventPost($.kCGHIDEventTap, evt);
  return JSON.stringify({ deltaX, deltaY });
}
`;

const JXA_LIST_WINDOWS_SCRIPT = `
function run(argv) {
  const filterApp = String(argv[0] || "").trim().toLowerCase();
  const se = Application("System Events");
  const procs = se.applicationProcesses.whose({ backgroundOnly: false })();
  const out = [];
  for (let i = 0; i < procs.length; i++) {
    const proc = procs[i];
    let name = "";
    let frontmost = false;
    try { name = String(proc.name() || ""); } catch {}
    if (!name) continue;
    if (filterApp && !name.toLowerCase().includes(filterApp)) continue;
    try { frontmost = Boolean(proc.frontmost()); } catch {}
    let wins = [];
    try { wins = proc.windows(); } catch { wins = []; }
    for (let j = 0; j < wins.length; j++) {
      const win = wins[j];
      let title = "";
      let bounds = null;
      try { title = String(win.name() || ""); } catch {}
      try {
        const pos = win.position();
        const sz = win.size();
        bounds = { x: Number(pos[0]), y: Number(pos[1]), width: Number(sz[0]), height: Number(sz[1]) };
      } catch {}
      out.push({ app: name, title, frontmost, bounds });
      if (out.length >= 80) return JSON.stringify(out);
    }
  }
  return JSON.stringify(out);
}
`;

const JXA_READ_STRUCTURED_TREE_SCRIPT = `
function run(argv) {
  const targetApp = String(argv[0] || "").trim();
  const query = String(argv[1] || "").trim().toLowerCase();
  const maxElements = Math.max(10, Math.min(300, Number(argv[2] || 120)));
  const se = Application("System Events");
  let proc = null;
  if (targetApp) {
    const named = se.applicationProcesses.byName(targetApp);
    if (named.exists()) proc = named;
  } else {
    const front = se.applicationProcesses.whose({ frontmost: true })();
    if (front && front.length > 0) proc = front[0];
  }
  if (!proc) return JSON.stringify({ app: targetApp || null, elements: [] });
  const appName = String(proc.name() || targetApp);
  const elements = [];
  let wins = [];
  try { wins = proc.windows(); } catch { wins = []; }
  const root = wins.length > 0 ? wins[0] : proc;
  const queue = [{ node: root, depth: 0 }];
  while (queue.length > 0 && elements.length < maxElements) {
    const { node, depth } = queue.shift();
    if (depth > 6) continue;
    let role = "";
    let title = "";
    let desc = "";
    let val = "";
    let bounds = null;
    try { role = String(node.role() || ""); } catch {}
    try { title = String(node.title() || node.name() || ""); } catch {}
    try { desc = String(node.description() || ""); } catch {}
    try {
      const rawVal = node.value();
      if (typeof rawVal === "string" || typeof rawVal === "number" || typeof rawVal === "boolean") {
        val = String(rawVal).slice(0, 120);
      }
    } catch {}
    try {
      const pos = node.position();
      const sz = node.size();
      bounds = { x: Math.round(Number(pos[0])), y: Math.round(Number(pos[1])), width: Math.round(Number(sz[0])), height: Math.round(Number(sz[1])) };
    } catch {}
    const hay = (role + " " + title + " " + desc + " " + val).toLowerCase();
    if (!query || hay.includes(query)) {
      if (role || title || desc || val) {
        elements.push({ depth, role, title, description: desc, value: val, bounds });
      }
    }
    if (elements.length >= maxElements) break;
    let children = [];
    try { children = node.uiElements(); } catch { children = []; }
    for (let i = 0; i < children.length && i < 40; i++) {
      queue.push({ node: children[i], depth: depth + 1 });
    }
  }
  return JSON.stringify({ app: appName, elements });
}
`;

const JXA_TYPE_UNICODE_SCRIPT = `
ObjC.import("ApplicationServices");
function postKeyCode(keyCode) {
  const down = $.CGEventCreateKeyboardEvent(null, keyCode, true);
  const up = $.CGEventCreateKeyboardEvent(null, keyCode, false);
  $.CGEventPost($.kCGHIDEventTap, down);
  $.CGEventPost($.kCGHIDEventTap, up);
}
function postUnicodeChunk(chunk) {
  if (!chunk || chunk.length === 0) return;
  const ns = $(chunk);
  const len = ns.length;
  const units = [];
  for (let i = 0; i < len; i += 1) {
    units.push(ns.characterAtIndex(i));
  }
  const down = $.CGEventCreateKeyboardEvent(null, 0, true);
  const up = $.CGEventCreateKeyboardEvent(null, 0, false);
  $.CGEventKeyboardSetUnicodeString(down, units.length, units);
  $.CGEventKeyboardSetUnicodeString(up, units.length, units);
  $.CGEventPost($.kCGHIDEventTap, down);
  $.CGEventPost($.kCGHIDEventTap, up);
}
function run(argv) {
  const text = String(argv[0] || "").replace(/\\r\\n/g, "\\n").replace(/\\r/g, "\\n");
  const lines = text.split("\\n");
  for (let i = 0; i < lines.length; i += 1) {
    const segs = lines[i].split("\\t");
    for (let j = 0; j < segs.length; j += 1) {
      const seg = segs[j];
      for (let k = 0; k < seg.length; k += 16) {
        postUnicodeChunk(seg.slice(k, k + 16));
      }
      if (j + 1 < segs.length) postKeyCode(48);
    }
    if (i + 1 < lines.length) postKeyCode(36);
  }
  return "ok";
}
`;

const CUA_DRIVER_WINDOWS_PIPE_PATTERN = /^\\\\\.\\pipe\\openbot-cua-[0-9a-f-]{36}$/u;
const CUA_DRIVER_SOCKET_TIMEOUT_MS = 30_000;
const CUA_DRIVER_MAX_RESPONSE_BYTES = 16 * 1024 * 1024;
const CUA_DRIVER_CLIENT_SESSION_ID = "bud-client-computer";

function resolveCuaDriverDaemonSocketPath(
  platform: NodeJS.Platform,
  env: Readonly<Record<string, string | undefined>> = process.env,
  userDataPath?: string | null,
): string | null {
  const explicit = env.CUA_DRIVER_SOCKET?.trim();
  if (explicit) return explicit;
  const resolvedUserData = userDataPath?.trim();
  if (!resolvedUserData) return null;
  if (platform === "win32") {
    try {
      const pipeFile = NodePath.join(resolvedUserData, "cua-driver", "pipe-name");
      const pipeName = NodeFS.readFileSync(pipeFile, "utf8").trim();
      return CUA_DRIVER_WINDOWS_PIPE_PATTERN.test(pipeName) ? pipeName : null;
    } catch {
      return null;
    }
  }
  const runtimeDir = env.XDG_RUNTIME_DIR?.trim();
  const parent =
    platform === "linux" && runtimeDir && NodePath.isAbsolute(runtimeDir)
      ? runtimeDir
      : NodeOS.tmpdir();
  const digest = NodeCrypto.createHash("sha256")
    .update(resolvedUserData)
    .digest("hex")
    .slice(0, 12);
  const candidate = NodePath.join(parent, `openbot-cua-${digest}`, "driver.sock");
  return NodeFS.existsSync(candidate) ? candidate : null;
}

function decodeCuaDriverResultPayload(result: unknown): ClientComputerExecutionResponse | null {
  if (typeof result === "string") {
    return { ok: true, text: capHeadTailText(result), image: null };
  }
  if (typeof result !== "object" || result === null) {
    return null;
  }
  const record = result as Record<string, unknown>;
  if (Array.isArray(record.content)) {
    const textParts: string[] = [];
    let image: string | null = null;
    for (const item of record.content) {
      if (typeof item !== "object" || item === null) continue;
      const block = item as Record<string, unknown>;
      if (block.type === "text" && typeof block.text === "string") {
        textParts.push(block.text);
      } else if (block.type === "image" && typeof block.data === "string" && image === null) {
        image = block.data;
      }
    }
    const text =
      textParts.length > 0
        ? textParts.join("\n")
        : record.structuredContent !== undefined
          ? JSON.stringify(record.structuredContent)
          : "";
    if (record.isError === true) {
      return fail("failed", capHeadTailText(text || "cua-driver tool call failed."));
    }
    return { ok: true, text: capHeadTailText(text), image };
  }
  if (typeof record.text === "string") {
    return {
      ok: true,
      text: capHeadTailText(record.text),
      image: typeof record.image === "string" ? record.image : null,
    };
  }
  if (record.structuredContent !== undefined) {
    return {
      ok: true,
      text: capHeadTailText(JSON.stringify(record.structuredContent)),
      image: null,
    };
  }
  return { ok: true, text: capHeadTailText(JSON.stringify(record)), image: null };
}

export async function runCuaDriverDaemonTool(
  socketPath: string,
  tool: string,
  args: Record<string, unknown>,
  timeoutMs = CUA_DRIVER_SOCKET_TIMEOUT_MS,
): Promise<ClientComputerExecutionResponse | null> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value: ClientComputerExecutionResponse | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(value);
    };

    const socket = NodeNet.connect(socketPath);
    // oxlint-disable-next-line effecttsgo/global-timers -- Bounded socket read timeout for cua-driver daemon call.
    const timer = setTimeout(() => finish(null), timeoutMs);
    timer.unref?.();

    let buffer = "";
    socket.setEncoding("utf8");
    socket.once("connect", () => {
      const payload = {
        method: "call",
        name: tool,
        args,
        session_id: CUA_DRIVER_CLIENT_SESSION_ID,
        client_kind: "cli",
      };
      try {
        socket.write(`${JSON.stringify(payload)}\n`);
      } catch {
        finish(null);
      }
    });
    socket.on("data", (chunk: string) => {
      buffer += chunk;
      if (Buffer.byteLength(buffer, "utf8") > CUA_DRIVER_MAX_RESPONSE_BYTES) {
        finish(null);
        return;
      }
      const newlineIndex = buffer.indexOf("\n");
      if (newlineIndex === -1) return;
      const line = buffer.slice(0, newlineIndex).trim();
      if (!line) {
        finish(null);
        return;
      }
      try {
        const answer = JSON.parse(line) as { ok?: unknown; result?: unknown; error?: unknown };
        if (answer.ok === false) {
          finish(
            fail(
              "failed",
              typeof answer.error === "string" ? answer.error : "cua-driver refused the request.",
            ),
          );
          return;
        }
        if (answer.ok === true) {
          finish(decodeCuaDriverResultPayload(answer.result));
          return;
        }
        finish(null);
      } catch {
        finish(null);
      }
    });
    socket.on("error", () => finish(null));
    socket.once("end", () => finish(null));
  });
}

async function runCuaDriverTool(
  driverBinary: string,
  tool: string,
  args: Record<string, unknown>,
  env: Readonly<Record<string, string | undefined>>,
): Promise<ClientComputerExecutionResponse | null> {
  return new Promise((resolve) => {
    NodeChildProcess.execFile(
      driverBinary,
      ["call", tool, JSON.stringify(args)],
      { env, timeout: 30_000, maxBuffer: 4 * 1024 * 1024, windowsHide: true },
      (error, stdout) => {
        if (error) {
          resolve(null);
          return;
        }
        const trimmed = (stdout ?? "").trim();
        if (!trimmed) {
          resolve(null);
          return;
        }
        try {
          const parsed = JSON.parse(trimmed) as {
            ok?: unknown;
            text?: unknown;
            image?: unknown;
            message?: unknown;
          };
          if (parsed.ok === true && typeof parsed.text === "string") {
            resolve({
              ok: true,
              text: parsed.text,
              image: typeof parsed.image === "string" ? parsed.image : null,
            });
            return;
          }
          if (parsed.ok === false && typeof parsed.message === "string") {
            resolve(fail("failed", parsed.message));
            return;
          }
        } catch {
          resolve({ ok: true, text: capHeadTailText(trimmed), image: null });
          return;
        }
        resolve(null);
      },
    );
  });
}

async function runComputerUseAction(
  tool: string,
  args: Record<string, unknown>,
  platform: NodeJS.Platform,
  home: string,
  deps: ClientComputerRunnerDeps,
): Promise<ClientComputerExecutionResponse> {
  const execAppleScript = deps.runAppleScript ?? runAppleScript;
  const execJxa = deps.runJxaScript ?? runJxaScript;
  const execPowerShell =
    deps.runPowerShell ??
    ((script: string, psArgs?: readonly string[]) =>
      runPowerShellScript(script, psArgs, deps.env ?? process.env));
  const execLinux = deps.runLinuxTool ?? runLinuxCommand;
  const releaseAwake = deps.acquireDisplayAwake
    ? deps.acquireDisplayAwake()
    : beginComputerUseDisplayAwake(platform);

  try {
    if (deps.delegateCuaDriver) {
      const delegated = await deps.delegateCuaDriver(tool, args);
      if (delegated !== null) return delegated;
    } else {
      const env = deps.env ?? process.env;
      let resolvedUserData = deps.userDataPath ?? null;
      if (!resolvedUserData) {
        try {
          const electron = await loadElectronModule();
          resolvedUserData = electron?.app?.getPath?.("userData") ?? null;
        } catch {
          resolvedUserData = null;
        }
      }
      const socketPath =
        deps.cuaDriverSocketPath !== undefined
          ? deps.cuaDriverSocketPath
          : resolveCuaDriverDaemonSocketPath(platform, env, resolvedUserData);
      if (socketPath) {
        const daemonResult = await runCuaDriverDaemonTool(socketPath, tool, args);
        if (daemonResult !== null) return daemonResult;
      }
      const driverBinary = resolveCuaDriverBinary(platform, env, undefined, deps.arch);
      if (driverBinary) {
        const delegated = await runCuaDriverTool(driverBinary, tool, args, env);
        if (delegated !== null) return delegated;
      }
    }

    const normalized = tool.trim().toLowerCase();
    if (normalized === "screenshot") {
      try {
        const image = deps.captureScreenshot
          ? await deps.captureScreenshot()
          : await defaultCaptureScreenshot(platform);
        const dims = image.width > 0 && image.height > 0 ? ` (${image.width}x${image.height})` : "";
        return { ok: true, text: `Screenshot of the main display${dims}`, image: image.base64 };
      } catch (error) {
        return fail("failed", causeMessage(error));
      }
    }

    if (normalized === "open_app" || normalized === "open") {
      const rawTarget =
        typeof args.target === "string"
          ? args.target.trim()
          : typeof args.app === "string"
            ? args.app.trim()
            : "";
      if (!rawTarget) {
        return fail("failed", "Missing 'target' or 'app' argument.");
      }
      return executeClientComputerCommand({ kind: "open", target: rawTarget }, deps);
    }

    if (normalized === "clipboard_read" || normalized === "clipboardread") {
      if (deps.readClipboardText) {
        return { ok: true, text: capHeadTailText(deps.readClipboardText()), image: null };
      }
      const electron = await loadElectronModule();
      if (!electron) return fail("failed", "Clipboard is unavailable outside Electron.");
      const clipboardText = await Promise.resolve(electron.clipboard.readText());
      return { ok: true, text: capHeadTailText(clipboardText), image: null };
    }

    if (normalized === "clipboard_write" || normalized === "clipboardwrite") {
      const text = typeof args.text === "string" ? args.text : "";
      if (deps.writeClipboardText) {
        deps.writeClipboardText(text);
        return {
          ok: true,
          text: `Copied ${formatByteSize(Buffer.byteLength(text, "utf8"))} to clipboard.`,
          image: null,
        };
      }
      const electron = await loadElectronModule();
      if (!electron) return fail("failed", "Clipboard is unavailable outside Electron.");
      electron.clipboard.writeText(text);
      return {
        ok: true,
        text: `Copied ${formatByteSize(Buffer.byteLength(text, "utf8"))} to clipboard.`,
        image: null,
      };
    }

    if (normalized === "get_idle_time" || normalized === "getidletime") {
      if (deps.getSystemIdleTime) {
        return { ok: true, text: String(deps.getSystemIdleTime()), image: null };
      }
      const electron = await loadElectronModule();
      if (!electron) return fail("failed", "Idle time is unavailable outside Electron.");
      return { ok: true, text: String(electron.powerMonitor.getSystemIdleTime()), image: null };
    }

    if (normalized === "activate_app" || normalized === "activateapp") {
      const appName = typeof args.app === "string" ? args.app.trim() : "";
      if (!appName) return fail("failed", "Missing 'app' argument.");
      try {
        if (platform === "darwin") {
          await execAppleScript(
            `tell application "${escapeAppleScriptString(appName)}" to activate`,
          );
        } else if (platform === "win32") {
          await execPowerShell(PS_ACTIVATE_APP_SCRIPT, [appName]);
        } else {
          await runLinuxWithFallback(execLinux, [
            ["wmctrl", ["-a", appName]],
            ["xdotool", ["search", "--name", appName, "windowactivate"]],
          ]);
        }
        return { ok: true, text: `Activated application "${appName}".`, image: null };
      } catch (error) {
        return fail("failed", causeMessage(error));
      }
    }

    if (normalized === "key_press" || normalized === "keypress" || normalized === "hotkey") {
      const rawKey = typeof args.key === "string" ? args.key.trim() : "";
      if (!rawKey) return fail("failed", "Missing 'key' argument.");
      const rawModifiers = Array.isArray(args.modifiers)
        ? args.modifiers.filter((item): item is string => typeof item === "string")
        : [];
      const { key, modifiers } = parseKeyCombo(rawKey, rawModifiers);
      try {
        if (platform === "darwin") {
          await execAppleScript(toMacKeyScript(key, modifiers));
        } else if (platform === "win32") {
          await execPowerShell(PS_SEND_KEYS_SCRIPT, [toWindowsSendKeys(key, modifiers)]);
        } else {
          const combo = toXdotoolKey(key, modifiers);
          const ydotoolArgs = toYdotoolKeyArgs(key, modifiers);
          const attempts: Array<readonly [string, readonly string[]]> = [
            ["xdotool", ["key", "--clearmodifiers", combo]],
          ];
          if (ydotoolArgs !== null) {
            attempts.push(["ydotool", ["key", ...ydotoolArgs]]);
          }
          await runLinuxWithFallback(execLinux, attempts);
        }
        return { ok: true, text: `Sent keystroke "${rawKey}".`, image: null };
      } catch (error) {
        return fail("failed", `Could not send keystroke: ${causeMessage(error)}`);
      }
    }

    if (normalized === "type_text" || normalized === "typetext" || normalized === "type") {
      const text = typeof args.text === "string" ? args.text : "";
      if (!text) return fail("failed", "Missing 'text' argument.");
      try {
        if (platform === "darwin") {
          // AppleScript `keystroke` drops Unicode/emojis and breaks on embedded newlines; use CGEvent Unicode typing for those.
          if (/[^\x20-\x7e]/u.test(text)) {
            await execJxa(JXA_TYPE_UNICODE_SCRIPT, [text]);
          } else {
            await execAppleScript(
              `tell application "System Events" to keystroke "${escapeAppleScriptString(text)}"`,
            );
          }
        } else if (platform === "win32") {
          await execPowerShell(PS_SEND_KEYS_SCRIPT, [escapeSendKeysLiteral(text)]);
        } else {
          await runLinuxWithFallback(execLinux, [
            ["xdotool", ["type", "--clearmodifiers", "--delay", "12", "--", text]],
            ["ydotool", ["type", "--", text]],
          ]);
        }
        return { ok: true, text: `Typed ${text.length} characters.`, image: null };
      } catch (error) {
        return fail("failed", `Could not type text: ${causeMessage(error)}`);
      }
    }

    if (normalized === "mouse_move" || normalized === "mousemove" || normalized === "move") {
      const x = readFiniteNumber(args.x);
      const y = readFiniteNumber(args.y);
      if (x === null || y === null) return fail("failed", "Missing numeric 'x' and 'y' arguments.");
      try {
        let result = "";
        if (platform === "darwin") {
          result = await execJxa(JXA_MOUSE_MOVE_SCRIPT, [String(x), String(y)]);
        } else if (platform === "win32") {
          result = await execPowerShell(PS_MOUSE_MOVE_SCRIPT, [
            String(Math.round(x)),
            String(Math.round(y)),
          ]);
        } else {
          const rx = String(Math.round(x));
          const ry = String(Math.round(y));
          await runLinuxWithFallback(execLinux, [
            ["xdotool", ["mousemove", "--sync", rx, ry]],
            ["ydotool", ["mousemove", "--absolute", "-x", rx, "-y", ry]],
          ]);
        }
        return { ok: true, text: result || `Moved mouse to (${x}, ${y}).`, image: null };
      } catch (error) {
        return fail("failed", `Could not move mouse: ${causeMessage(error)}`);
      }
    }

    if (
      normalized === "mouse_click" ||
      normalized === "mouseclick" ||
      normalized === "click" ||
      normalized === "double_click" ||
      normalized === "right_click"
    ) {
      const x = readFiniteNumber(args.x);
      const y = readFiniteNumber(args.y);
      if (x === null || y === null) return fail("failed", "Missing numeric 'x' and 'y' arguments.");
      const button =
        normalized === "right_click"
          ? "right"
          : typeof args.button === "string"
            ? args.button.toLowerCase()
            : "left";
      const clicks =
        normalized === "double_click" ? 2 : Math.max(1, readFiniteNumber(args.clicks) ?? 1);
      try {
        let result = "";
        if (platform === "darwin") {
          result = await execJxa(JXA_MOUSE_CLICK_SCRIPT, [
            String(x),
            String(y),
            button,
            String(clicks),
          ]);
        } else if (platform === "win32") {
          result = await execPowerShell(PS_MOUSE_CLICK_SCRIPT, [
            String(Math.round(x)),
            String(Math.round(y)),
            button,
            String(clicks),
          ]);
        } else {
          const rx = String(Math.round(x));
          const ry = String(Math.round(y));
          const xButton = button === "right" ? "3" : button === "middle" ? "2" : "1";
          const yButton = button === "right" ? "0xC1" : button === "middle" ? "0xC2" : "0xC0";
          try {
            await execLinux("xdotool", [
              "mousemove",
              "--sync",
              rx,
              ry,
              "click",
              "--repeat",
              String(clicks),
              xButton,
            ]);
          } catch {
            await execLinux("ydotool", ["mousemove", "--absolute", "-x", rx, "-y", ry]);
            await execLinux("ydotool", ["click", "--repeat", String(clicks), yButton]);
          }
        }
        return {
          ok: true,
          text: result || `Clicked ${button} button (${clicks}x) at (${x}, ${y}).`,
          image: null,
        };
      } catch (error) {
        return fail("failed", `Could not click mouse: ${causeMessage(error)}`);
      }
    }

    if (normalized === "mouse_drag" || normalized === "mousedrag" || normalized === "drag") {
      const fromX = readFiniteNumber(args.fromX ?? args.startX ?? args.x);
      const fromY = readFiniteNumber(args.fromY ?? args.startY ?? args.y);
      const toX = readFiniteNumber(args.toX ?? args.endX);
      const toY = readFiniteNumber(args.toY ?? args.endY);
      if (fromX === null || fromY === null || toX === null || toY === null) {
        return fail("failed", "Missing numeric drag coordinates (fromX, fromY, toX, toY).");
      }
      try {
        let result = "";
        if (platform === "darwin") {
          result = await execJxa(JXA_MOUSE_DRAG_SCRIPT, [
            String(fromX),
            String(fromY),
            String(toX),
            String(toY),
          ]);
        } else if (platform === "win32") {
          result = await execPowerShell(PS_MOUSE_DRAG_SCRIPT, [
            String(Math.round(fromX)),
            String(Math.round(fromY)),
            String(Math.round(toX)),
            String(Math.round(toY)),
          ]);
        } else {
          const rx1 = String(Math.round(fromX));
          const ry1 = String(Math.round(fromY));
          const rx2 = String(Math.round(toX));
          const ry2 = String(Math.round(toY));
          try {
            await execLinux("xdotool", [
              "mousemove",
              "--sync",
              rx1,
              ry1,
              "mousedown",
              "1",
              "mousemove",
              "--sync",
              rx2,
              ry2,
              "mouseup",
              "1",
            ]);
          } catch {
            // Wayland fallback via ydotool (0x40 = left button down, 0x80 = left button up).
            await execLinux("ydotool", ["mousemove", "--absolute", "-x", rx1, "-y", ry1]);
            await execLinux("ydotool", ["click", "0x40"]);
            await execLinux("ydotool", ["mousemove", "--absolute", "-x", rx2, "-y", ry2]);
            await execLinux("ydotool", ["click", "0x80"]);
          }
        }
        return {
          ok: true,
          text: result || `Dragged from (${fromX}, ${fromY}) to (${toX}, ${toY}).`,
          image: null,
        };
      } catch (error) {
        return fail("failed", `Could not drag mouse: ${causeMessage(error)}`);
      }
    }

    if (normalized === "mouse_scroll" || normalized === "mousescroll" || normalized === "scroll") {
      const x = readFiniteNumber(args.x);
      const y = readFiniteNumber(args.y);
      const deltaY = readFiniteNumber(args.deltaY ?? args.dy) ?? 0;
      const deltaX = readFiniteNumber(args.deltaX ?? args.dx) ?? 0;
      try {
        let result = "";
        if (platform === "darwin") {
          result = await execJxa(JXA_MOUSE_SCROLL_SCRIPT, [
            x === null ? "" : String(x),
            y === null ? "" : String(y),
            String(deltaY),
            String(deltaX),
          ]);
        } else if (platform === "win32") {
          result = await execPowerShell(PS_MOUSE_SCROLL_SCRIPT, [
            x === null ? "" : String(Math.round(x)),
            y === null ? "" : String(Math.round(y)),
            String(Math.round(deltaY)),
            String(Math.round(deltaX)),
          ]);
        } else {
          const xdotoolArgs: string[] = [];
          if (x !== null && y !== null) {
            xdotoolArgs.push("mousemove", "--sync", String(Math.round(x)), String(Math.round(y)));
          }
          if (deltaY !== 0) {
            xdotoolArgs.push(
              "click",
              "--repeat",
              String(Math.max(1, Math.round(Math.abs(deltaY)))),
              deltaY > 0 ? "4" : "5",
            );
          }
          if (deltaX !== 0) {
            xdotoolArgs.push(
              "click",
              "--repeat",
              String(Math.max(1, Math.round(Math.abs(deltaX)))),
              deltaX > 0 ? "7" : "6",
            );
          }
          if (xdotoolArgs.length > 0) {
            try {
              await execLinux("xdotool", xdotoolArgs);
            } catch {
              // Wayland fallback via ydotool wheel scrolling.
              if (x !== null && y !== null) {
                await execLinux("ydotool", [
                  "mousemove",
                  "--absolute",
                  "-x",
                  String(Math.round(x)),
                  "-y",
                  String(Math.round(y)),
                ]);
              }
              if (deltaX !== 0 || deltaY !== 0) {
                await execLinux("ydotool", [
                  "mousemove",
                  "--wheel",
                  "-x",
                  String(Math.round(deltaX)),
                  "-y",
                  String(Math.round(deltaY)),
                ]);
              }
            }
          }
        }
        return {
          ok: true,
          text: result || `Scrolled by (${deltaX}, ${deltaY}).`,
          image: null,
        };
      } catch (error) {
        return fail("failed", `Could not scroll: ${causeMessage(error)}`);
      }
    }

    if (normalized === "list_windows" || normalized === "listwindows" || normalized === "windows") {
      const appFilter = typeof args.app === "string" ? args.app.trim() : "";
      try {
        let result = "[]";
        if (platform === "darwin") {
          result = await execJxa(JXA_LIST_WINDOWS_SCRIPT, [appFilter]);
        } else if (platform === "win32") {
          result = await execPowerShell(PS_LIST_WINDOWS_SCRIPT, [appFilter]);
        } else {
          const raw = await runLinuxWithFallback(execLinux, [["wmctrl", ["-lGp"]]]);
          result = parseWmctrlWindows(raw, appFilter);
        }
        return { ok: true, text: capHeadTailText(result || "[]"), image: null };
      } catch (error) {
        return fail("failed", `Could not list windows: ${causeMessage(error)}`);
      }
    }

    if (
      normalized === "read_structured_tree" ||
      normalized === "readstructuredtree" ||
      normalized === "accessibility_tree" ||
      normalized === "ui_tree"
    ) {
      const app = typeof args.app === "string" ? args.app.trim() : "";
      const query = typeof args.query === "string" ? args.query.trim() : "";
      const maxElements = readFiniteNumber(args.maxElements) ?? 120;
      try {
        let result = "{}";
        if (platform === "darwin") {
          result = await execJxa(JXA_READ_STRUCTURED_TREE_SCRIPT, [
            app,
            query,
            String(maxElements),
          ]);
        } else if (platform === "win32") {
          result = await execPowerShell(PS_READ_STRUCTURED_TREE_SCRIPT, [
            app,
            query,
            String(maxElements),
          ]);
        } else {
          result = await runLinuxWithFallback(execLinux, [
            ["python3", ["-c", LINUX_ATSPI_TREE_SCRIPT, app, query, String(maxElements)]],
          ]);
        }
        return { ok: true, text: capHeadTailText(result || "{}"), image: null };
      } catch (error) {
        return fail("failed", `Could not read UI tree: ${causeMessage(error)}`);
      }
    }

    const known = COMPUTER_TOOL_CATALOG.map((entry) => entry.name).join(", ");
    void home;
    return fail(
      "failed",
      `Computer Use action "${tool}" is not supported by the built-in Electron runner. Supported actions: ${known}.`,
    );
  } finally {
    releaseAwake?.();
  }
}

export async function executeClientComputerCommand(
  command: OpenBotClientComputerCommand,
  deps: ClientComputerRunnerDeps,
): Promise<ClientComputerExecutionResponse> {
  if (deps.approvalContext?.requireApproval) {
    const decision = deps.approveCommand
      ? await deps.approveCommand({
          agentName: deps.approvalContext.agentName,
          serverName: deps.approvalContext.serverName,
          command,
        })
      : await requestClientComputerApproval({
          agentName: deps.approvalContext.agentName,
          serverName: deps.approvalContext.serverName,
          command,
        });
    if (decision === "deny") {
      return fail("denied", "The action was denied by the user.");
    }
  }

  const platform = deps.platform;
  const env = deps.env ?? process.env;
  const home = deps.home ?? NodeOS.homedir();
  const shell = deps.shell ?? env.SHELL ?? env.ComSpec ?? "";
  const resolvePath = (input: string) => resolveComputerPath(input, home, platform);

  switch (command.kind) {
    case "run": {
      const cwd =
        command.cwd === null || command.cwd.trim() === "" ? home : resolvePath(command.cwd);
      try {
        const info = await NodeFSP.stat(cwd);
        if (!info.isDirectory()) {
          return fail("failed", `${cwd} is not a folder.`);
        }
      } catch (error) {
        return ioFailure(error, cwd);
      }

      const timeoutMs = Math.min(
        MAX_RUN_TIMEOUT_MS,
        Math.max(
          1_000,
          Number.isFinite(command.timeoutMs) ? command.timeoutMs : DEFAULT_RUN_TIMEOUT_MS,
        ),
      );
      try {
        const outcome = await runShellCommand(
          platform,
          shell,
          env,
          command.command,
          cwd,
          timeoutMs,
        );
        if (outcome.timedOut) {
          const text = capHeadTailText(
            `The command did not finish in ${Math.round(timeoutMs / 1000)} seconds and was stopped.\n${outcome.output.trim() ? outcome.output : "(no output)"}`,
          );
          return fail("timeout", text);
        }
        const status = outcome.signal
          ? `The command was ended by ${outcome.signal}.`
          : `Exit code: ${outcome.code ?? "unknown"}`;
        const text = capHeadTailText(
          `${status}\n${outcome.output.trim() ? outcome.output : "(no output)"}`,
        );
        return { ok: true, text, image: null };
      } catch (error) {
        return ioFailure(error, shell || "shell");
      }
    }

    case "read_file": {
      const filePath = resolvePath(command.path);
      try {
        const info = await NodeFSP.stat(filePath);
        if (info.isDirectory()) {
          return fail("failed", `${filePath} is a folder. Use list_directory.`);
        }
        if (!info.isFile()) {
          return fail("failed", `${filePath} is not a regular file.`);
        }
        if (
          IMAGE_EXTENSIONS.has(NodePath.extname(filePath).toLowerCase()) &&
          info.size <= IMAGE_FILE_LIMIT_BYTES
        ) {
          const readImage = deps.readImageFile ?? defaultReadImageFile;
          const image = await readImage(filePath);
          if (image) {
            const dims =
              image.width > 0 && image.height > 0 ? ` (${image.width}x${image.height})` : "";
            return {
              ok: true,
              text: `Picture ${filePath}, ${formatByteSize(info.size)}${dims}`,
              image: image.base64,
            };
          }
        }
        const { bytes, more } = await readStartOfFile(filePath);
        if (isLikelyBinary(bytes)) {
          return {
            ok: true,
            text: `${filePath} is a binary file (${formatByteSize(Math.max(info.size, bytes.length))}). It was not read.`,
            image: null,
          };
        }
        const cleaned = cleanControlText(bytes.toString("utf8"));
        if (!more) {
          return { ok: true, text: cleaned, image: null };
        }
        const total = info.size > bytes.length ? ` of ${formatByteSize(info.size)}` : "";
        return {
          ok: true,
          text: `${cleaned}\n[Only the first ${formatByteSize(bytes.length)}${total} were read.]`,
          image: null,
        };
      } catch (error) {
        return ioFailure(error, filePath);
      }
    }

    case "write_file": {
      const filePath = resolvePath(command.path);
      try {
        await NodeFSP.mkdir(NodePath.dirname(filePath), { recursive: true });
        if (command.append) {
          await NodeFSP.appendFile(filePath, command.text, "utf8");
        } else {
          await NodeFSP.writeFile(filePath, command.text, "utf8");
        }
        const bytes = Buffer.byteLength(command.text, "utf8");
        return {
          ok: true,
          text: `${command.append ? "Added" : "Wrote"} ${formatByteSize(bytes)} to ${filePath}.`,
          image: null,
        };
      } catch (error) {
        return ioFailure(error, filePath);
      }
    }

    case "list_directory": {
      const directory = resolvePath(command.path);
      try {
        const entries = await NodeFSP.readdir(directory, { withFileTypes: true });
        const sorted = [...entries]
          .sort((left, right) => {
            const folderDelta = Number(right.isDirectory()) - Number(left.isDirectory());
            return folderDelta || left.name.localeCompare(right.name);
          })
          .slice(0, DIRECTORY_ENTRY_LIMIT);
        const lines = await Promise.all(
          sorted.map(async (entry) => {
            if (entry.isDirectory()) return `${entry.name}/`;
            if (entry.isSymbolicLink()) return `${entry.name}@`;
            try {
              const info = await NodeFSP.stat(NodePath.join(directory, entry.name));
              return `${entry.name}  ${formatByteSize(info.size)}`;
            } catch {
              return entry.name;
            }
          }),
        );
        const more =
          entries.length > sorted.length
            ? `\n[${entries.length - sorted.length} more entries left out]`
            : "";
        return {
          ok: true,
          text: capHeadTailText(
            `${directory} (${entries.length} entries)\n${lines.join("\n")}${more}`,
          ),
          image: null,
        };
      } catch (error) {
        return ioFailure(error, directory);
      }
    }

    case "open": {
      const raw = command.target.trim();
      if (!raw) return fail("failed", "Missing target to open.");
      try {
        if (isWebTarget(raw)) {
          if (deps.openExternal) {
            await deps.openExternal(raw);
          } else {
            const electron = await loadElectronModule();
            if (!electron) return fail("failed", "Electron shell is unavailable.");
            await electron.shell.openExternal(raw);
          }
          return { ok: true, text: `Opened ${raw}.`, image: null };
        }
        const resolved = resolvePath(raw);
        if (deps.openPath) {
          const errMsg = await deps.openPath(resolved);
          if (errMsg) return fail("failed", errMsg);
        } else {
          const electron = await loadElectronModule();
          if (!electron) return fail("failed", "Electron shell is unavailable.");
          const errMsg = await electron.shell.openPath(resolved);
          if (errMsg) return fail("failed", errMsg);
        }
        return { ok: true, text: `Opened ${resolved}.`, image: null };
      } catch (error) {
        return ioFailure(error, raw);
      }
    }

    case "screenshot": {
      try {
        const image = deps.captureScreenshot
          ? await deps.captureScreenshot()
          : await defaultCaptureScreenshot(platform);
        const dims = image.width > 0 && image.height > 0 ? ` (${image.width}x${image.height})` : "";
        return {
          ok: true,
          text: `Screenshot of the main display${dims}`,
          image: image.base64,
        };
      } catch (error) {
        return fail("failed", causeMessage(error));
      }
    }

    case "rename": {
      const name = command.name.trim();
      if (!name) return fail("failed", "Device name cannot be empty.");
      return { ok: true, text: `Renamed device to ${name}.`, image: null };
    }

    case "computer_tools": {
      const requested = command.tool?.trim().toLowerCase() ?? null;
      if (requested) {
        const matched = COMPUTER_TOOL_CATALOG.find((entry) => entry.name === requested);
        if (!matched) {
          return fail("not-found", `Unknown computer tool "${command.tool}".`);
        }
        return {
          ok: true,
          text: `${matched.name}: ${matched.description}\nParameters: ${matched.parameters}`,
          image: null,
        };
      }
      const summary = COMPUTER_TOOL_CATALOG.map(
        (entry) => `- ${entry.name}: ${entry.description} (params: ${entry.parameters})`,
      ).join("\n");
      return {
        ok: true,
        text: `Available Electron desktop computer tools:\n${summary}`,
        image: null,
      };
    }

    case "computer_use":
      return runComputerUseAction(command.tool, command.arguments, platform, home, deps);
  }
}
