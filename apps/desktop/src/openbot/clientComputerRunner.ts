// oxlint-disable effecttsgo/node-builtin-import -- Desktop main-process runner directly executes local filesystem and shell actions.

import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

import type {
  OpenBotClientComputerCommand,
  OpenBotClientComputerDisplay,
  OpenBotClientComputerFailureCode,
  OpenBotClientComputerPlatform,
} from "@t3tools/contracts";

const TEXT_LIMIT_BYTES = 150_000;
const OUTPUT_HEAD_BYTES = 70_000;
const OUTPUT_TAIL_BYTES = 70_000;
const BINARY_PROBE_BYTES = 8_000;
const DIRECTORY_ENTRY_LIMIT = 1_000;
const IMAGE_FILE_LIMIT_BYTES = 30_000_000;
const KILL_GRACE_MS = 2_000;
const STREAM_DRAIN_MS = 500;
const ERROR_LIMIT_CHARS = 2_000;
const DEFAULT_RUN_TIMEOUT_MS = 30_000;
const MAX_RUN_TIMEOUT_MS = 300_000;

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
  readonly getSystemIdleTime?: () => number;
  readonly acquireDisplayAwake?: () => () => void;
}

const COMPUTER_USE_AWAKE_IDLE_MS = 45_000;
let activeAwakeBlockerId: number | null = null;
let awakeReleaseTimer: ReturnType<typeof setTimeout> | null = null;

async function holdComputerUseDisplayAwake(): Promise<void> {
  if (awakeReleaseTimer !== null) {
    clearTimeout(awakeReleaseTimer);
    awakeReleaseTimer = null;
  }
  const electron = await loadElectronModule();
  if (!electron?.powerSaveBlocker) return;
  if (activeAwakeBlockerId === null || !electron.powerSaveBlocker.isStarted(activeAwakeBlockerId)) {
    activeAwakeBlockerId = electron.powerSaveBlocker.start("prevent-display-sleep");
  }
  // oxlint-disable-next-line effecttsgo/global-timers -- Auto-release display sleep blocker after computer-use inactivity.
  awakeReleaseTimer = setTimeout(() => {
    awakeReleaseTimer = null;
    void disposeClientComputerRunner();
  }, COMPUTER_USE_AWAKE_IDLE_MS);
  awakeReleaseTimer.unref?.();
}

export async function disposeClientComputerRunner(): Promise<void> {
  if (awakeReleaseTimer !== null) {
    clearTimeout(awakeReleaseTimer);
    awakeReleaseTimer = null;
  }
  if (activeAwakeBlockerId === null) return;
  const blockerId = activeAwakeBlockerId;
  activeAwakeBlockerId = null;
  const electron = await loadElectronModule();
  if (electron?.powerSaveBlocker?.isStarted(blockerId)) {
    electron.powerSaveBlocker.stop(blockerId);
  }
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
    description: "Bring an application to the foreground on macOS.",
    parameters: '{"app": "string"}',
  },
  {
    name: "key_press",
    description: "Send a keystroke or shortcut via System Events on macOS.",
    parameters: '{"key": "string", "modifiers"?: ["command"|"shift"|"option"|"control"]}',
  },
  {
    name: "type_text",
    description: "Type arbitrary text into the active input on macOS.",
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
  return "linux";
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

async function defaultCaptureScreenshot(): Promise<ClientComputerCapturedImage> {
  const electron = await loadElectronModule();
  if (!electron) {
    throw new Error("Electron desktopCapturer is unavailable in this environment.");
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
  const size = matched.thumbnail.getSize();
  const pngBuffer = matched.thumbnail.toPNG();
  return {
    base64: pngBuffer.toString("base64"),
    width: size.width,
    height: size.height,
  };
}

async function defaultReadImageFile(filePath: string): Promise<ClientComputerCapturedImage | null> {
  const electron = await loadElectronModule();
  if (electron) {
    const image = electron.nativeImage.createFromPath(filePath);
    if (!image.isEmpty()) {
      const size = image.getSize();
      return {
        base64: image.toPNG().toString("base64"),
        width: size.width,
        height: size.height,
      };
    }
  }
  const raw = await NodeFSP.readFile(filePath);
  if (raw.length === 0) return null;
  return {
    base64: raw.toString("base64"),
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

async function runComputerUseAction(
  tool: string,
  args: Record<string, unknown>,
  platform: NodeJS.Platform,
  home: string,
  deps: ClientComputerRunnerDeps,
): Promise<ClientComputerExecutionResponse> {
  const execAppleScript = deps.runAppleScript ?? runAppleScript;
  const execJxa = deps.runJxaScript ?? runJxaScript;
  const releaseAwake = deps.acquireDisplayAwake ? deps.acquireDisplayAwake() : null;
  if (!deps.acquireDisplayAwake) {
    await holdComputerUseDisplayAwake();
  }

  try {
    const normalized = tool.trim().toLowerCase();
    if (normalized === "screenshot") {
      try {
        const capture = deps.captureScreenshot ?? defaultCaptureScreenshot;
        const image = await capture();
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
      if (platform !== "darwin") {
        return fail(
          "failed",
          `activate_app is currently supported on macOS only (platform: ${platform}).`,
        );
      }
      try {
        await execAppleScript(`tell application "${escapeAppleScriptString(appName)}" to activate`);
        return { ok: true, text: `Activated application "${appName}".`, image: null };
      } catch (error) {
        return fail("failed", causeMessage(error));
      }
    }

    if (normalized === "key_press" || normalized === "keypress" || normalized === "hotkey") {
      const key = typeof args.key === "string" ? args.key.trim() : "";
      if (!key) return fail("failed", "Missing 'key' argument.");
      if (platform !== "darwin") {
        return fail(
          "failed",
          `${normalized} requires a native desktop automation driver on ${platform}.`,
        );
      }
      const modifiers = Array.isArray(args.modifiers)
        ? args.modifiers.filter((item): item is string => typeof item === "string")
        : [];
      const mappedModifiers = modifiers
        .map((mod) => {
          const lower = mod.toLowerCase();
          if (lower === "command" || lower === "cmd" || lower === "meta") return "command down";
          if (lower === "shift") return "shift down";
          if (lower === "option" || lower === "alt") return "option down";
          if (lower === "control" || lower === "ctrl") return "control down";
          return null;
        })
        .filter((item) => item !== null);
      const usingClause =
        mappedModifiers.length > 0 ? ` using {${mappedModifiers.join(", ")}}` : "";
      try {
        await execAppleScript(
          `tell application "System Events" to keystroke "${escapeAppleScriptString(key)}"${usingClause}`,
        );
        return { ok: true, text: `Sent keystroke "${key}".`, image: null };
      } catch (error) {
        return fail(
          "failed",
          `Could not send keystroke (grant Accessibility permission on macOS): ${causeMessage(error)}`,
        );
      }
    }

    if (normalized === "type_text" || normalized === "typetext" || normalized === "type") {
      const text = typeof args.text === "string" ? args.text : "";
      if (!text) return fail("failed", "Missing 'text' argument.");
      if (platform !== "darwin") {
        return fail(
          "failed",
          `type_text requires a native desktop automation driver on ${platform}.`,
        );
      }
      try {
        await execAppleScript(
          `tell application "System Events" to keystroke "${escapeAppleScriptString(text)}"`,
        );
        return { ok: true, text: `Typed ${text.length} characters.`, image: null };
      } catch (error) {
        return fail(
          "failed",
          `Could not type text (grant Accessibility permission on macOS): ${causeMessage(error)}`,
        );
      }
    }

    if (normalized === "mouse_move" || normalized === "mousemove" || normalized === "move") {
      const x = readFiniteNumber(args.x);
      const y = readFiniteNumber(args.y);
      if (x === null || y === null) return fail("failed", "Missing numeric 'x' and 'y' arguments.");
      if (platform !== "darwin") {
        return fail(
          "failed",
          `mouse_move requires a native desktop automation driver on ${platform}.`,
        );
      }
      try {
        const result = await execJxa(JXA_MOUSE_MOVE_SCRIPT, [String(x), String(y)]);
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
      if (platform !== "darwin") {
        return fail(
          "failed",
          `mouse_click requires a native desktop automation driver on ${platform}.`,
        );
      }
      const button =
        normalized === "right_click"
          ? "right"
          : typeof args.button === "string"
            ? args.button.toLowerCase()
            : "left";
      const clicks =
        normalized === "double_click" ? 2 : Math.max(1, readFiniteNumber(args.clicks) ?? 1);
      try {
        const result = await execJxa(JXA_MOUSE_CLICK_SCRIPT, [
          String(x),
          String(y),
          button,
          String(clicks),
        ]);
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
      if (platform !== "darwin") {
        return fail(
          "failed",
          `mouse_drag requires a native desktop automation driver on ${platform}.`,
        );
      }
      try {
        const result = await execJxa(JXA_MOUSE_DRAG_SCRIPT, [
          String(fromX),
          String(fromY),
          String(toX),
          String(toY),
        ]);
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
      if (platform !== "darwin") {
        return fail(
          "failed",
          `mouse_scroll requires a native desktop automation driver on ${platform}.`,
        );
      }
      const x = readFiniteNumber(args.x);
      const y = readFiniteNumber(args.y);
      const deltaY = readFiniteNumber(args.deltaY ?? args.dy) ?? 0;
      const deltaX = readFiniteNumber(args.deltaX ?? args.dx) ?? 0;
      try {
        const result = await execJxa(JXA_MOUSE_SCROLL_SCRIPT, [
          x === null ? "" : String(x),
          y === null ? "" : String(y),
          String(deltaY),
          String(deltaX),
        ]);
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
      if (platform !== "darwin") {
        return fail(
          "failed",
          `list_windows requires a native desktop automation driver on ${platform}.`,
        );
      }
      const appFilter = typeof args.app === "string" ? args.app.trim() : "";
      try {
        const result = await execJxa(JXA_LIST_WINDOWS_SCRIPT, [appFilter]);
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
      if (platform !== "darwin") {
        return fail(
          "failed",
          `read_structured_tree requires a native desktop automation driver on ${platform}.`,
        );
      }
      const app = typeof args.app === "string" ? args.app.trim() : "";
      const query = typeof args.query === "string" ? args.query.trim() : "";
      const maxElements = readFiniteNumber(args.maxElements) ?? 120;
      try {
        const result = await execJxa(JXA_READ_STRUCTURED_TREE_SCRIPT, [
          app,
          query,
          String(maxElements),
        ]);
        return { ok: true, text: capHeadTailText(result || "{}"), image: null };
      } catch (error) {
        return fail(
          "failed",
          `Could not read UI tree (grant Accessibility permission on macOS): ${causeMessage(error)}`,
        );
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
        const capture = deps.captureScreenshot ?? defaultCaptureScreenshot;
        const image = await capture();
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
