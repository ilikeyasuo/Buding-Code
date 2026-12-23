// oxlint-disable effecttsgo/node-builtin-import -- Desktop main-process selection reader invokes OS accessibility/selection helpers directly.

import * as NodeChildProcess from "node:child_process";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Electron from "electron";
import { msg } from "gt-i18n";

import { makeComponentLogger } from "../app/DesktopObservability.ts";
import { m } from "../i18n/messages.ts";
import {
  OPENBOT_SELECTION_SPEECH_POPUP_ACTION_CHANNEL,
  OPENBOT_SELECTION_SPEECH_POPUP_STATE_CHANNEL,
} from "../ipc/channels.ts";
import {
  macHotkeyHeldByAnotherApp,
  releaseMacShortcutLock,
  reserveMacShortcutLock,
} from "./macHotkeyProbe.ts";
import {
  createMacSelectionReader,
  type OsSelectionAnchor,
  readLinuxPrimarySelection,
  readWindowsSelectionText,
  watchSelectedText,
} from "./selectedTextWatcher.ts";
import { createNonGlassWindow } from "./windowAppearance.ts";

const SELECTION_SPEECH_STATE_FILE = "selection-speech.json";
const MAX_SELECTION_CHARS = 12_000;
const EXEC_TIMEOUT_MS = 2_000;
let sentinelSequence = 0;

const DEFAULT_SELECTION_SPEECH_ACCELERATOR = "CommandOrControl+Shift+R";

const SECRET_LABEL =
  "[A-Za-z0-9_.-]{0,64}(?:password|passwd|passphrase|secret|token|credential|authorization|cookie|api[_-]?key|private[_-]?key|signing[_-]?key)[A-Za-z0-9_.-]{0,64}";
const BEARER_SECRET = /Bearer\s+[A-Za-z0-9._~+/=-]{8,}/giu;
const AUTH_HEADER_SECRET =
  /(authorization["']?\s*[=:]+\s*)[A-Za-z][A-Za-z0-9_-]{0,31}\s+[A-Za-z0-9._~+/=-]{8,}/giu;
const CREDENTIAL_ASSIGNMENT = new RegExp(
  String.raw`(["']?(?:${SECRET_LABEL})["']?\s*[=:]+\s*)(\[redacted\]|"[^"]*"|'[^']*'|[^\s,;)}\]]+)`,
  "giu",
);
const KNOWN_SECRET_PREFIXES =
  /(^|[^A-Za-z0-9_-])(?:(?:sk-ant|sk-|sk_|xai-|ghp_|gho_|ghu_|ghr_|ghs_|github_pat_|AKIA|xox[abeoprs]-|xapp-|glpat-|rk_live_|rk_test_)[A-Za-z0-9._-]{8,}|whsec_[A-Za-z0-9+/=._-]{8,}|AIza[A-Za-z0-9_-]{30,}|(?:npm|hf|gsk)_[A-Za-z0-9]{30,}|ASIA[A-Z0-9]{16}(?![A-Za-z0-9])|ya29\.[A-Za-z0-9_-]{20,}|oba1\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}|1\/\/0[A-Za-z0-9_-]{20,}|GOCSPX-[A-Za-z0-9_-]{20,}|(?:bot)?\d{6,12}:[A-Za-z0-9_-]{35}(?![A-Za-z0-9_-]))/g;
const WEBHOOK_URL_SECRET =
  /(https:\/\/(?:hooks\.slack\.com\/(?:services|workflows|triggers)\/|(?:(?:canary|ptb)\.)?discord(?:app)?\.com\/api\/(?:v\d+\/)?webhooks\/))(?!\[redacted\])[^\s"'<>?#)\]]+/giu;
const JSON_WEB_TOKEN =
  /(^|[^A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/g;
const PEM_PRIVATE_KEY =
  /-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY-----(?:[\s\S]{0,16384}?-----END [A-Z0-9 ]{0,40}PRIVATE KEY-----|(?:\\[rn]|\s)*[A-Za-z0-9+/=]{16,}[\s\S]*$)/gu;
const URL_PASSWORD =
  /(\b[a-z][a-z0-9+.-]{0,31}:\/\/[^\s:/?#@[\]"'<>]{0,256}:)[^\s/?#@"'<>]{1,256}(?=@)/giu;
const QUERY_SECRET =
  /([?&](?:key|code|ticket|sig|token)=)(?!\[redacted\])(?=[^&#\s"'<>)\]]{0,256}\d)[^&#\s"'<>)\]]{8,}/giu;

export function redactSelectionSecrets(value: string): string {
  return value
    .replace(PEM_PRIVATE_KEY, "[redacted]")
    .replace(WEBHOOK_URL_SECRET, "$1[redacted]")
    .replace(URL_PASSWORD, "$1[redacted]")
    .replace(QUERY_SECRET, "$1[redacted]")
    .replace(AUTH_HEADER_SECRET, "$1[redacted]")
    .replace(BEARER_SECRET, "Bearer [redacted]")
    .replace(CREDENTIAL_ASSIGNMENT, "$1[redacted]")
    .replace(KNOWN_SECRET_PREFIXES, "$1[redacted]")
    .replace(JSON_WEB_TOKEN, "$1[redacted]");
}

export interface SelectionSpeechConfig {
  readonly enabled: boolean;
  readonly accelerator: string | null;
}

export interface SelectionSpeechState extends SelectionSpeechConfig {
  readonly registered: boolean;
}

export interface SelectionSpeechTriggerPayload {
  readonly text: string;
  readonly fromFocusedApp: boolean;
}

const SelectionSpeechConfigSchema = Schema.fromJsonString(
  Schema.Struct({
    enabled: Schema.Boolean,
    accelerator: Schema.NullOr(Schema.String),
  }),
);
const decodeConfig = Schema.decodeEffect(SelectionSpeechConfigSchema);
const encodeConfig = Schema.encodeEffect(SelectionSpeechConfigSchema);

const { logWarning: logSelectionSpeechWarning } = makeComponentLogger("desktop-selection-speech");

const SELECTION_SPEECH_MIN_AUTO_DISMISS_MS = 15_000;
const SELECTION_SPEECH_MAX_AUTO_DISMISS_MS = 120_000;
const SELECTION_SPEECH_MS_PER_CHAR = 90;

let currentConfig: SelectionSpeechConfig = {
  enabled: false,
  accelerator: DEFAULT_SELECTION_SPEECH_ACCELERATOR,
};
let registeredAccelerator: string | null = null;
let registeredLockFd: number | null = null;
let triggerCallback: ((payload: SelectionSpeechTriggerPayload) => boolean | void) | null = null;
let popupActionCallback: ((action: SelectionSpeechPopupAction["action"]) => void) | null = null;
let activeReadAbort: AbortController | null = null;
let activePopup: SelectionSpeechPopup | null = null;
let activePopupNotifyAnchor: ((anchor: SelectionSpeechAnchor | null) => void) | null = null;
let activePopupIpcDetach: (() => void) | null = null;
let activePopupSafetyTimer: ReturnType<typeof setTimeout> | null = null;
let activePlatform: NodeJS.Platform | null = null;
let activeAutoDismissMs: number | undefined;
let activeOsWatcherStop: (() => void) | null = null;
const suspendedReasons = new Set<"lock" | "sleep">();
let powerListenersDetach: (() => void) | null = null;

function clearPopupSafetyTimer(): void {
  if (activePopupSafetyTimer !== null) {
    clearTimeout(activePopupSafetyTimer);
    activePopupSafetyTimer = null;
  }
}

function schedulePopupSafetyDismiss(textLength: number, overrideMs?: number): void {
  clearPopupSafetyTimer();
  const timeoutMs =
    overrideMs ??
    Math.min(
      SELECTION_SPEECH_MAX_AUTO_DISMISS_MS,
      Math.max(SELECTION_SPEECH_MIN_AUTO_DISMISS_MS, textLength * SELECTION_SPEECH_MS_PER_CHAR),
    );
  // oxlint-disable-next-line effecttsgo/global-timers -- Safety dismissal so the always-on-top pill never stays stuck if playback end IPC is missed.
  activePopupSafetyTimer = setTimeout(() => {
    activePopupSafetyTimer = null;
    dismissSelectionSpeechPopup();
  }, timeoutMs);
  activePopupSafetyTimer.unref?.();
}

function escapePopupHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function buildSelectionSpeechPopupHtml(): string {
  const labels = {
    reading: escapePopupHtml(m(msg("Reading…"))),
    read: escapePopupHtml(m(msg("Read"))),
    stop: escapePopupHtml(m(msg("Stop"))),
    dismiss: escapePopupHtml(m(msg("Dismiss"))),
  };
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'"><style>
html,body{margin:0;padding:0;width:100%;height:100%;overflow:hidden;background:transparent;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;user-select:none}
.pill{display:flex;align-items:center;gap:6px;height:100%;box-sizing:border-box;padding:0 8px 0 10px;border-radius:999px;background:rgba(20,23,26,0.94);color:#f4f6f8;border:1px solid rgba(255,255,255,0.16);font-size:12px;transition:opacity 180ms ease}
.pill.closing{opacity:0;pointer-events:none}
.dot{width:7px;height:7px;border-radius:50%;background:#38bdf8;flex-shrink:0}
.label{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;flex:1;min-width:0}
button{appearance:none;border:0;background:rgba(255,255,255,0.12);color:#f4f6f8;border-radius:999px;height:20px;padding:0 8px;font-size:11px;line-height:20px;cursor:pointer;flex-shrink:0}
button:hover{background:rgba(255,255,255,0.22)}
button.dismiss{width:20px;padding:0;text-align:center}
</style></head><body><div id="pill" class="pill"><span class="dot"></span><span id="label" class="label">${labels.reading}</span><button id="toggle" type="button">${labels.stop}</button><button id="dismiss" class="dismiss" type="button" aria-label="${labels.dismiss}" title="${labels.dismiss}">×</button></div><script>
(() => {
  const bridge = window.__openbotSelectionSpeechPopup;
  const pill = document.getElementById("pill");
  const label = document.getElementById("label");
  const toggleBtn = document.getElementById("toggle");
  const dismissBtn = document.getElementById("dismiss");
  let current = { id: 0, reading: true, closing: false };
  const render = (state) => {
    if (!state || typeof state !== "object") return;
    current = {
      id: typeof state.id === "number" ? state.id : current.id,
      reading: state.reading === true,
      closing: state.closing === true,
    };
    pill.classList.toggle("closing", current.closing);
    label.textContent = current.reading ? ${JSON.stringify(labels.reading)} : ${JSON.stringify(labels.read)};
    toggleBtn.textContent = current.reading ? ${JSON.stringify(labels.stop)} : ${JSON.stringify(labels.read)};
    if (current.closing && bridge) {
      setTimeout(() => bridge.sendAction({ id: current.id, action: "dismiss" }), 190);
    }
  };
  toggleBtn.addEventListener("click", () => {
    bridge?.sendAction({ id: current.id, action: current.reading ? "stop" : "play" });
  });
  dismissBtn.addEventListener("click", () => {
    bridge?.sendAction({ id: current.id, action: "dismiss" });
  });
  bridge?.onState(render);
})();
</script></body></html>`;
}

function attachPopupActionIpcListener(): void {
  if (activePopupIpcDetach || typeof Electron.ipcMain?.on !== "function") return;
  const handler = (event: Electron.IpcMainEvent, raw: unknown) => {
    const popup = activePopup;
    if (!popup || popup.rendererId === undefined) return;
    if (event.sender.id !== popup.rendererId || event.senderFrame !== event.sender.mainFrame) {
      return;
    }
    if (typeof raw !== "object" || raw === null) return;
    const candidate = raw as { id?: unknown; action?: unknown };
    if (typeof candidate.id !== "number") return;
    if (
      candidate.action !== "play" &&
      candidate.action !== "stop" &&
      candidate.action !== "dismiss" &&
      candidate.action !== "settings"
    ) {
      return;
    }
    const action: SelectionSpeechPopupAction = { id: candidate.id, action: candidate.action };
    const anchor = popup.action(action);
    if (action.action === "stop" || action.action === "dismiss") {
      clearPopupSafetyTimer();
      cancelActiveSelectionRead();
      if (action.action === "stop") {
        popup.finished();
        activePopupNotifyAnchor?.(null);
      }
      popupActionCallback?.(action.action);
      return;
    }
    if (action.action === "play" && anchor) {
      const deliver = (text: string) => {
        if (text.length === 0) {
          dismissSelectionSpeechPopup();
          return;
        }
        popup.reading();
        schedulePopupSafetyDismiss(text.length, activeAutoDismissMs);
        const delivered = triggerCallback?.({ text, fromFocusedApp: false });
        if (delivered === false) {
          dismissSelectionSpeechPopup();
        }
      };
      if (anchor.text && anchor.text.length > 0) {
        deliver(anchor.text);
        return;
      }
      if (anchor.current && !anchor.current()) {
        dismissSelectionSpeechPopup();
        return;
      }
      cancelActiveSelectionRead();
      if (!activePlatform) {
        dismissSelectionSpeechPopup();
        return;
      }
      const controller = new AbortController();
      activeReadAbort = controller;
      void readSelectedTextForPlatform(activePlatform, controller.signal, anchor)
        .then((text) => {
          if (activeReadAbort === controller) {
            activeReadAbort = null;
          }
          if (controller.signal.aborted || (anchor.current && !anchor.current())) {
            dismissSelectionSpeechPopup();
            return;
          }
          deliver(text);
        })
        .catch(() => {
          if (activeReadAbort === controller) {
            activeReadAbort = null;
          }
          dismissSelectionSpeechPopup();
        });
      return;
    }
    if (action.action === "settings" && anchor) {
      popupActionCallback?.("settings");
    }
  };
  Electron.ipcMain.on(OPENBOT_SELECTION_SPEECH_POPUP_ACTION_CHANNEL, handler);
  activePopupIpcDetach = () => {
    Electron.ipcMain.removeListener(OPENBOT_SELECTION_SPEECH_POPUP_ACTION_CHANNEL, handler);
    activePopupIpcDetach = null;
  };
}

function startOsSelectionWatcher(
  platform: NodeJS.Platform,
  changed: (anchor: SelectionSpeechAnchor | null) => void,
  customWatcher?: (changed: (anchor: OsSelectionAnchor | null) => void) => () => void,
): () => void {
  const forward = (anchor: OsSelectionAnchor | null) => {
    if (suspendedReasons.size > 0) {
      changed(null);
      return;
    }
    changed(anchor);
  };
  if (customWatcher) {
    return customWatcher(forward);
  }
  return watchSelectedText(
    {
      platform,
      hasAccessibility: (prompt) => {
        try {
          if (typeof Electron.systemPreferences?.isTrustedAccessibilityClient === "function") {
            return Electron.systemPreferences.isTrustedAccessibilityClient(prompt);
          }
        } catch {}
        return false;
      },
      hasPrimaryText: () =>
        readLinuxPrimarySelection()
          .then((text) => text.length > 0)
          .catch(() => false),
      screen: {
        screenToDipRect: (window, rect) =>
          typeof Electron.screen?.screenToDipRect === "function"
            ? Electron.screen.screenToDipRect(window, rect)
            : rect,
      },
    },
    forward,
  );
}

function stopOsSelectionWatcher(): void {
  activeOsWatcherStop?.();
  activeOsWatcherStop = null;
}

function ensureLiveSelectionSpeechPopup(
  platform: NodeJS.Platform,
  preloadPath?: string,
  customWatcher?: (changed: (anchor: OsSelectionAnchor | null) => void) => () => void,
): SelectionSpeechPopup | null {
  if (activePopup) return activePopup;
  if (
    typeof Electron.BrowserWindow !== "function" ||
    typeof Electron.screen?.getCursorScreenPoint !== "function" ||
    typeof Electron.screen?.getDisplayNearestPoint !== "function"
  ) {
    return null;
  }
  const popup = new SelectionSpeechPopup({
    screen: Electron.screen,
    createWindow: (bounds) => {
      const win = createNonGlassWindow(
        () =>
          new Electron.BrowserWindow({
            ...bounds,
            frame: false,
            transparent: true,
            resizable: false,
            movable: false,
            minimizable: false,
            maximizable: false,
            fullscreenable: false,
            focusable: false,
            skipTaskbar: true,
            alwaysOnTop: true,
            show: false,
            ...(platform === "darwin" ? { type: "panel" as const } : {}),
            webPreferences: {
              ...(preloadPath ? { preload: preloadPath } : {}),
              contextIsolation: true,
              sandbox: true,
              nodeIntegration: false,
            },
          }),
      );
      win.setAlwaysOnTop(true, platform === "darwin" ? "floating" : "normal");
      win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
      win.webContents.on("will-navigate", (event) => event.preventDefault());
      return win;
    },
    loadWindow: async (win) => {
      await win.loadURL(
        `data:text/html;charset=utf-8,${encodeURIComponent(buildSelectionSpeechPopupHtml())}`,
      );
    },
    sendState: (win, state) => {
      if (win.isDestroyed() || win.webContents.isDestroyed()) return false;
      win.webContents.send(OPENBOT_SELECTION_SPEECH_POPUP_STATE_CHANNEL, state);
      return true;
    },
    watch: (changed) => {
      activePopupNotifyAnchor = changed;
      stopOsSelectionWatcher();
      activeOsWatcherStop = startOsSelectionWatcher(platform, changed, customWatcher);
      return () => {
        stopOsSelectionWatcher();
        if (activePopupNotifyAnchor === changed) activePopupNotifyAnchor = null;
      };
    },
  });
  popup.enable();
  activePopup = popup;
  attachPopupActionIpcListener();
  return popup;
}

export function dismissSelectionSpeechPopup(): void {
  clearPopupSafetyTimer();
  activePopup?.finished();
  activePopupNotifyAnchor?.(null);
}

function execFileStdout(
  command: string,
  args: readonly string[],
  signal?: AbortSignal,
): Promise<string | null> {
  if (signal?.aborted) return Promise.resolve(null);
  return new Promise((resolve) => {
    const child = NodeChildProcess.execFile(
      command,
      [...args],
      { timeout: EXEC_TIMEOUT_MS, maxBuffer: 512 * 1024, signal },
      (error, stdout) => {
        if (error) {
          resolve(null);
          return;
        }
        resolve(stdout);
      },
    );
    const onAbort = () => {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill();
      }
      resolve(null);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    child.once("exit", () => {
      signal?.removeEventListener("abort", onAbort);
    });
  });
}

function normalizeSelectedText(raw: string | null): string {
  if (!raw) return "";
  const trimmed = raw.trim();
  if (trimmed.length === 0) return "";
  const redacted = redactSelectionSecrets(trimmed);
  return redacted.length > MAX_SELECTION_CHARS ? redacted.slice(0, MAX_SELECTION_CHARS) : redacted;
}

async function isMacFocusedElementSecure(signal?: AbortSignal): Promise<boolean> {
  const script = [
    'tell application "System Events"',
    "  set frontProc to first application process whose frontmost is true",
    "  try",
    '    set focusedEl to value of attribute "AXFocusedUIElement" of frontProc',
    '    set subroleVal to value of attribute "AXSubrole" of focusedEl',
    '    if subroleVal is "AXSecureTextField" then return "SECURE"',
    "  end try",
    "end tell",
    'return ""',
  ].join("\n");
  const result = await execFileStdout("osascript", ["-e", script], signal);
  return result?.trim() === "SECURE";
}

export interface ClipboardSnapshot {
  readonly text: string;
  readonly html: string;
  readonly rtf: string;
  readonly bookmarkTitle: string;
  readonly bookmarkUrl: string;
  readonly image: Electron.NativeImage | null;
  readonly formats: readonly string[];
  readonly extraBuffers: ReadonlyArray<{ readonly format: string; readonly buffer: Buffer }>;
}

const STANDARD_CLIPBOARD_FORMATS = new Set([
  "text/plain",
  "text/html",
  "text/rtf",
  "image/png",
  "image/jpeg",
]);

export interface ClipboardSnapshotReader {
  readonly readText?: () => string | Promise<string>;
  readonly readHTML?: () => string | Promise<string>;
  readonly readRTF?: () => string | Promise<string>;
  readonly readBookmark?: () => { readonly title: string; readonly url: string };
  readonly readImage?: () => Electron.NativeImage;
  readonly availableFormats?: () => string[];
  readonly readBuffer?: (format: string) => Buffer;
}

export interface ClipboardSnapshotWriter {
  readonly write?: (data: {
    readonly text?: string;
    readonly html?: string;
    readonly rtf?: string;
    readonly bookmark?: string;
    readonly image?: Electron.NativeImage;
  }) => void;
  readonly writeText?: (text: string) => void;
  readonly writeBuffer?: (format: string, buffer: Buffer) => void;
  readonly clear?: () => void;
}

export async function captureClipboardSnapshot(
  clipboard: ClipboardSnapshotReader = Electron.clipboard as unknown as ClipboardSnapshotReader,
): Promise<ClipboardSnapshot> {
  let text = "";
  let html = "";
  let rtf = "";
  let bookmarkTitle = "";
  let bookmarkUrl = "";
  let image: Electron.NativeImage | null = null;
  let formats: string[] = [];
  const extraBuffers: Array<{ readonly format: string; readonly buffer: Buffer }> = [];

  try {
    if (typeof clipboard.readText === "function") {
      text = (await Promise.resolve(clipboard.readText())) ?? "";
    }
  } catch {}
  try {
    if (typeof clipboard.readHTML === "function") {
      html = (await Promise.resolve(clipboard.readHTML())) ?? "";
    }
  } catch {}
  try {
    if (typeof clipboard.readRTF === "function") {
      rtf = (await Promise.resolve(clipboard.readRTF())) ?? "";
    }
  } catch {}
  try {
    if (typeof clipboard.readBookmark === "function") {
      const bm = clipboard.readBookmark();
      bookmarkTitle = bm?.title ?? "";
      bookmarkUrl = bm?.url ?? "";
    }
  } catch {}
  try {
    if (typeof clipboard.readImage === "function") {
      const img = clipboard.readImage();
      if (img && typeof img.isEmpty === "function" && !img.isEmpty()) {
        image = img;
      }
    }
  } catch {}
  try {
    if (typeof clipboard.availableFormats === "function") {
      formats = clipboard.availableFormats();
      if (typeof clipboard.readBuffer === "function") {
        for (const format of formats) {
          if (STANDARD_CLIPBOARD_FORMATS.has(format)) continue;
          try {
            const buf = clipboard.readBuffer(format);
            if (buf && buf.length > 0 && buf.length <= 2 * 1024 * 1024) {
              extraBuffers.push({ format, buffer: Buffer.from(buf) });
            }
          } catch {}
        }
      }
    }
  } catch {}

  return { text, html, rtf, bookmarkTitle, bookmarkUrl, image, formats, extraBuffers };
}

export function restoreClipboardSnapshot(
  snapshot: ClipboardSnapshot,
  clipboard: ClipboardSnapshotWriter = Electron.clipboard as unknown as ClipboardSnapshotWriter,
): void {
  const hasRichContent =
    snapshot.html.length > 0 ||
    snapshot.rtf.length > 0 ||
    snapshot.bookmarkUrl.length > 0 ||
    snapshot.image !== null;

  if (hasRichContent && typeof clipboard.write === "function") {
    clipboard.write({
      ...(snapshot.text.length > 0 ? { text: snapshot.text } : {}),
      ...(snapshot.html.length > 0 ? { html: snapshot.html } : {}),
      ...(snapshot.rtf.length > 0 ? { rtf: snapshot.rtf } : {}),
      ...(snapshot.bookmarkUrl.length > 0 ? { bookmark: snapshot.bookmarkTitle } : {}),
      ...(snapshot.image ? { image: snapshot.image } : {}),
    });
  } else if (snapshot.text.length > 0) {
    clipboard.writeText?.(snapshot.text);
  } else if (typeof clipboard.clear === "function") {
    clipboard.clear();
  } else {
    clipboard.writeText?.("");
  }

  if (typeof clipboard.writeBuffer === "function") {
    for (const entry of snapshot.extraBuffers) {
      try {
        clipboard.writeBuffer(entry.format, entry.buffer);
      } catch {}
    }
  }
}

export interface SelectionSpeechAnchor {
  readonly key: string;
  readonly text?: string;
  readonly bounds?: Electron.Rectangle | null;
  readonly current?: () => boolean;
}

export interface SelectionSpeechPopupState {
  readonly id: number;
  readonly reading: boolean;
  readonly closing?: boolean;
  readonly level?: number;
  readonly origin?: { readonly x: number; readonly y: number };
}

export interface SelectionSpeechPopupAction {
  readonly id: number;
  readonly action: "play" | "stop" | "settings" | "dismiss";
}

export const SELECTION_POPUP_BUTTON_SIZE = 32;
export const SELECTION_POPUP_WIDTH = 104;
export const SELECTION_POPUP_GROWTH = { width: 56, height: 12 } as const;
const SELECTION_POPUP_PLAYER_HEIGHT = SELECTION_POPUP_BUTTON_SIZE + SELECTION_POPUP_GROWTH.height;
const SELECTION_POPUP_GAP = 8;

export function computeSelectionPopupPlacement(
  screenApi: Pick<Electron.Screen, "getDisplayNearestPoint">,
  input: {
    readonly anchor: SelectionSpeechAnchor;
    readonly pointer: Electron.Point;
    readonly state: SelectionSpeechPopupState;
  },
  width = SELECTION_POPUP_WIDTH,
): { readonly bounds: Electron.Rectangle; readonly state: SelectionSpeechPopupState } {
  const rect = input.anchor.bounds ?? { ...input.pointer, width: 0, height: 0 };
  const near =
    input.pointer.x >= rect.x - SELECTION_POPUP_GAP &&
    input.pointer.x <= rect.x + rect.width + SELECTION_POPUP_GAP &&
    input.pointer.y >= rect.y - SELECTION_POPUP_GAP &&
    input.pointer.y <= rect.y + rect.height + SELECTION_POPUP_GAP;
  const center = near ? input.pointer.x : rect.x + rect.width / 2;
  const area = screenApi.getDisplayNearestPoint({
    x: Math.round(center),
    y: Math.round(rect.y),
  }).workArea;
  const bottom = rect.y + rect.height + SELECTION_POPUP_GAP;
  const spaceAbove = rect.y - SELECTION_POPUP_GAP - area.y;
  const below =
    spaceAbove < SELECTION_POPUP_PLAYER_HEIGHT + SELECTION_POPUP_GAP &&
    area.y + area.height - bottom > spaceAbove;
  const fitToScreen = (w: number, h: number): Electron.Rectangle => ({
    x: Math.round(
      Math.max(
        area.x + SELECTION_POPUP_GAP,
        Math.min(center - w / 2, area.x + area.width - w - SELECTION_POPUP_GAP),
      ),
    ),
    y: Math.round(
      Math.max(
        area.y + SELECTION_POPUP_GAP,
        Math.min(
          below ? bottom : rect.y - SELECTION_POPUP_GAP - h,
          area.y + area.height - h - SELECTION_POPUP_GAP,
        ),
      ),
    ),
    width: w,
    height: h,
  });
  const compact = fitToScreen(width, SELECTION_POPUP_BUTTON_SIZE);
  if (!input.state.reading) return { bounds: compact, state: input.state };
  const bounds = fitToScreen(width + SELECTION_POPUP_GROWTH.width, SELECTION_POPUP_PLAYER_HEIGHT);
  return {
    bounds,
    state: { ...input.state, origin: { x: compact.x - bounds.x, y: compact.y - bounds.y } },
  };
}

export interface SelectionSpeechPopupOptions {
  readonly screen: Pick<Electron.Screen, "getCursorScreenPoint" | "getDisplayNearestPoint">;
  readonly createWindow: (bounds: Electron.Rectangle) => Electron.BrowserWindow;
  readonly loadWindow: (window: Electron.BrowserWindow) => Promise<void>;
  readonly sendState: (window: Electron.BrowserWindow, state: SelectionSpeechPopupState) => boolean;
  readonly watch: (changed: (anchor: SelectionSpeechAnchor | null) => void) => () => void;
}

export class SelectionSpeechPopup {
  readonly #options: SelectionSpeechPopupOptions;
  #window: Electron.BrowserWindow | null = null;
  #width = SELECTION_POPUP_WIDTH;
  #nextId = 0;
  #lastKey: string | null = null;
  #playback: "idle" | "waiting" | "active" = "idle";
  #visible: {
    anchor: SelectionSpeechAnchor;
    pointer: Electron.Point;
    state: SelectionSpeechPopupState;
  } | null = null;
  #closeTimer: ReturnType<typeof setTimeout> | null = null;
  #unwatch: (() => void) | null = null;

  constructor(options: SelectionSpeechPopupOptions) {
    this.#options = options;
  }

  get rendererId(): number | undefined {
    return this.#window?.webContents.id;
  }

  enable(): void {
    this.#unwatch ??= this.#options.watch((anchor) => this.#update(anchor));
  }

  disable(): void {
    this.#unwatch?.();
    this.#unwatch = null;
    this.#lastKey = null;
    this.#playback = "idle";
    this.#visible = null;
    this.#cancelClose();
    if (this.#window && !this.#window.isDestroyed()) {
      this.#window.destroy();
    }
    this.#window = null;
    this.#width = SELECTION_POPUP_WIDTH;
  }

  ready(width: number): void {
    if (this.#width === width && this.#window?.isVisible()) return;
    this.#width = width;
    this.#present();
  }

  action({ id, action }: SelectionSpeechPopupAction): SelectionSpeechAnchor | null {
    if (action === "dismiss" && this.#closeTimer && id === this.#nextId) {
      this.#finishClose();
      return null;
    }
    const current = this.#visible;
    if (!current || current.state.id !== id || !this.#window?.isVisible()) return null;
    if (action === "settings" || action === "dismiss") {
      this.#hide();
      return action === "settings" ? current.anchor : null;
    }
    if (current.state.reading !== (action === "stop")) return null;
    return current.anchor;
  }

  reading(): void {
    this.#playback = this.#visible ? "active" : "waiting";
    if (!this.#visible) return;
    this.#visible.state = { ...this.#visible.state, id: ++this.#nextId, reading: true };
    this.#present();
  }

  publishLevel(level: number): boolean {
    if (!this.#visible?.state.reading) return this.#playback === "waiting";
    if (!this.#window?.isVisible()) return true;
    return this.#options.sendState(this.#window, { ...this.#visible.state, level });
  }

  finished(): void {
    this.#playback = "idle";
    if (this.#visible?.state.reading) this.#hide();
  }

  #hide(): void {
    const current = this.#visible;
    if (!current) return;
    this.#visible = null;
    const window = this.#window;
    if (!window || window.isDestroyed() || !window.isVisible()) return;
    if (
      current.state.reading &&
      this.#options.sendState(window, { id: ++this.#nextId, reading: true, closing: true })
    ) {
      window.setIgnoreMouseEvents(true);
      // oxlint-disable-next-line effecttsgo/global-timers -- Brief exit fade animation window matching OpenBot.
      this.#closeTimer = setTimeout(() => this.#finishClose(), 600);
    } else {
      window.hide();
    }
  }

  #cancelClose(): void {
    if (!this.#closeTimer) return;
    clearTimeout(this.#closeTimer);
    this.#closeTimer = null;
    if (this.#window && !this.#window.isDestroyed()) {
      this.#window.setIgnoreMouseEvents(false);
    }
  }

  #finishClose(): void {
    if (this.#window && !this.#window.isDestroyed()) {
      this.#window.hide();
    }
    this.#cancelClose();
  }

  #update(anchor: SelectionSpeechAnchor | null): void {
    const sameSelection = anchor?.key === this.#lastKey;
    this.#lastKey = anchor?.key ?? null;
    if (this.#playback === "active") return;
    if (!anchor) {
      this.#hide();
      return;
    }
    if (sameSelection && this.#playback === "idle") {
      if (!this.#visible) return;
      const previous = this.#visible.anchor.bounds;
      const next = anchor.bounds;
      if (
        previous?.x === next?.x &&
        previous?.y === next?.y &&
        previous?.width === next?.width &&
        previous?.height === next?.height
      ) {
        return;
      }
      this.#visible.anchor = anchor;
      this.#present();
      return;
    }
    const reading = this.#playback === "waiting";
    if (reading) this.#playback = "active";
    this.#visible = {
      anchor,
      pointer: this.#options.screen.getCursorScreenPoint(),
      state: { id: ++this.#nextId, reading },
    };
    if (this.#window && !this.#window.isDestroyed()) {
      this.#present();
      return;
    }
    const window = this.#options.createWindow(
      computeSelectionPopupPlacement(this.#options.screen, this.#visible, SELECTION_POPUP_WIDTH)
        .bounds,
    );
    this.#window = window;
    window.once("closed", () => {
      if (this.#window !== window) return;
      this.#window = null;
      this.#cancelClose();
      this.#visible = null;
      this.#lastKey = null;
    });
    window.webContents.once("render-process-gone", () => {
      if (!window.isDestroyed()) window.destroy();
    });
    void this.#options.loadWindow(window).then(
      () => {
        if (window === this.#window && !window.isDestroyed() && !window.isVisible()) {
          this.#present();
        }
      },
      () => {
        if (!window.isDestroyed()) window.destroy();
      },
    );
  }

  #present(): void {
    const window = this.#window;
    if (!window || window.isDestroyed() || !this.#visible || !this.#width) return;
    this.#cancelClose();
    const { bounds, state } = computeSelectionPopupPlacement(
      this.#options.screen,
      this.#visible,
      this.#width,
    );
    window.setBounds(bounds, false);
    if (!this.#options.sendState(window, state)) return;
    if (!window.isVisible()) window.showInactive();
  }
}

async function readMacSelectedText(signal?: AbortSignal, expectedKey?: string): Promise<string> {
  if (signal?.aborted) return "";
  try {
    if (
      typeof Electron.systemPreferences?.isTrustedAccessibilityClient === "function" &&
      !Electron.systemPreferences.isTrustedAccessibilityClient(false)
    ) {
      return "";
    }
  } catch {
    // Continue if Accessibility check is unavailable in mocked environments.
  }

  // Prefer direct Carbon/AX selection read when koffi Accessibility bindings are available.
  const nativeReader = createMacSelectionReader();
  if (nativeReader && signal) {
    try {
      const nativeText = normalizeSelectedText(await nativeReader.text(signal, expectedKey));
      if (nativeText.length > 0 || signal.aborted) return nativeText;
    } catch {
      // Fall through to AppleScript AX + clipboard-preserving Cmd+C fallback.
    }
  }

  if (await isMacFocusedElementSecure(signal)) return "";
  if (signal?.aborted) return "";

  const axScript = [
    'tell application "System Events"',
    "  set frontProc to first application process whose frontmost is true",
    "  try",
    '    set focusedEl to value of attribute "AXFocusedUIElement" of frontProc',
    "    try",
    '      if (value of attribute "AXSubrole" of focusedEl) is "AXSecureTextField" then return ""',
    "    end try",
    '    set selText to value of attribute "AXSelectedText" of focusedEl',
    "    if selText is not missing value then return selText as text",
    "  end try",
    "end tell",
    'return ""',
  ].join("\n");
  const axResult = normalizeSelectedText(
    await execFileStdout("osascript", ["-e", axScript], signal),
  );
  if (axResult.length > 0 || signal?.aborted) return axResult;

  // Non-destructive clipboard copy fallback preserving rich/non-text formats (HTML, RTF, images, bookmarks).
  const previousClipboard = await captureClipboardSnapshot(
    Electron.clipboard as unknown as ClipboardSnapshotReader,
  );
  sentinelSequence += 1;
  const sentinel = `__bud_sel_${sentinelSequence}__`;
  let copiedText: string | null = null;
  try {
    Electron.clipboard.writeText(sentinel);
    await execFileStdout(
      "osascript",
      ["-e", 'tell application "System Events" to keystroke "c" using {command down}'],
      signal,
    );
    if (signal?.aborted) return "";
    await Effect.runPromise(Effect.sleep("90 millis"), { signal }).catch(() => undefined);
    if (signal?.aborted) return "";
    const copied = await Promise.resolve(Electron.clipboard.readText());
    copiedText = copied;
    if (copied && copied !== sentinel) {
      return normalizeSelectedText(copied);
    }
    return "";
  } catch {
    return "";
  } finally {
    try {
      const latest = await Promise.resolve(Electron.clipboard.readText());
      // Restore only if the user did not copy something else in the meantime.
      if (latest === sentinel || (copiedText !== null && latest === copiedText)) {
        restoreClipboardSnapshot(
          previousClipboard,
          Electron.clipboard as unknown as ClipboardSnapshotWriter,
        );
      }
    } catch {
      // Ignore clipboard restore failures.
    }
  }
}

async function readLinuxSelectedText(signal?: AbortSignal): Promise<string> {
  if (signal?.aborted) return "";
  return normalizeSelectedText(await readLinuxPrimarySelection(signal));
}

async function readWindowsSelectedText(
  signal?: AbortSignal,
  expectedKey?: string,
): Promise<string> {
  if (signal?.aborted) return "";
  return normalizeSelectedText(await readWindowsSelectionText(signal, expectedKey));
}

async function readSelectedTextForPlatform(
  platform: NodeJS.Platform,
  signal?: AbortSignal,
  expected?: SelectionSpeechAnchor,
): Promise<string> {
  if (expected?.current && !expected.current()) return "";
  if (platform === "darwin") return readMacSelectedText(signal, expected?.key);
  if (platform === "linux") return readLinuxSelectedText(signal);
  if (platform === "win32") return readWindowsSelectedText(signal, expected?.key);
  return "";
}

function cancelActiveSelectionRead(): boolean {
  const controller = activeReadAbort;
  activeReadAbort = null;
  if (!controller) return false;
  controller.abort();
  return true;
}

function attachPowerLifecycleListeners(): void {
  if (powerListenersDetach || typeof Electron.powerMonitor?.on !== "function") return;
  const onLock = () => {
    suspendedReasons.add("lock");
    cancelActiveSelectionRead();
    dismissSelectionSpeechPopup();
  };
  const onUnlock = () => {
    suspendedReasons.delete("lock");
  };
  const onSuspend = () => {
    suspendedReasons.add("sleep");
    cancelActiveSelectionRead();
    dismissSelectionSpeechPopup();
  };
  const onResume = () => {
    suspendedReasons.delete("sleep");
  };
  Electron.powerMonitor.on("lock-screen", onLock);
  Electron.powerMonitor.on("unlock-screen", onUnlock);
  Electron.powerMonitor.on("suspend", onSuspend);
  Electron.powerMonitor.on("resume", onResume);
  powerListenersDetach = () => {
    Electron.powerMonitor.removeListener("lock-screen", onLock);
    Electron.powerMonitor.removeListener("unlock-screen", onUnlock);
    Electron.powerMonitor.removeListener("suspend", onSuspend);
    Electron.powerMonitor.removeListener("resume", onResume);
    powerListenersDetach = null;
  };
}

function unregisterSelectionSpeechShortcut(): void {
  if (registeredAccelerator) {
    try {
      if (typeof Electron.globalShortcut?.unregister === "function") {
        Electron.globalShortcut.unregister(registeredAccelerator);
      }
    } catch {
      // Ignore globalShortcut cleanup errors during shutdown or tests.
    }
    registeredAccelerator = null;
  }
  releaseMacShortcutLock(registeredLockFd);
  registeredLockFd = null;
}

export function getSelectionSpeechState(): SelectionSpeechState {
  return {
    enabled: currentConfig.enabled,
    accelerator: currentConfig.accelerator,
    registered: registeredAccelerator !== null,
  };
}

export function applySelectionSpeechShortcut(
  config: SelectionSpeechConfig,
  platform: NodeJS.Platform,
  onTrigger: (payload: SelectionSpeechTriggerPayload) => boolean | void,
  options?: {
    readonly stateDir?: string;
    readonly preloadPath?: string;
    readonly onPopupAction?: (action: SelectionSpeechPopupAction["action"]) => void;
    readonly autoDismissMs?: number;
    readonly watchSelectedText?: (
      changed: (anchor: OsSelectionAnchor | null) => void,
    ) => () => void;
  },
): SelectionSpeechState {
  cancelActiveSelectionRead();
  dismissSelectionSpeechPopup();
  unregisterSelectionSpeechShortcut();
  stopOsSelectionWatcher();
  triggerCallback = onTrigger;
  popupActionCallback = options?.onPopupAction ?? null;
  activePlatform = platform;
  activeAutoDismissMs = options?.autoDismissMs;

  const trimmed = config.accelerator?.trim() ?? "";
  const normalizedAccelerator = trimmed.length > 0 ? trimmed : null;
  currentConfig = {
    enabled: config.enabled,
    accelerator: normalizedAccelerator,
  };

  if (!currentConfig.enabled || !normalizedAccelerator) {
    activePopupIpcDetach?.();
    activePopup?.disable();
    activePopup = null;
    activePopupNotifyAnchor = null;
    return getSelectionSpeechState();
  }

  if (typeof Electron.globalShortcut?.register !== "function") {
    return getSelectionSpeechState();
  }

  let lockFd: number | null = null;
  let registered = false;
  try {
    if (
      typeof Electron.globalShortcut.isRegistered === "function" &&
      Electron.globalShortcut.isRegistered(normalizedAccelerator)
    ) {
      return getSelectionSpeechState();
    }
    if (platform === "darwin") {
      // Lockfile lives in os.tmpdir() so dev, prod, and multi-instance launches share the same lock.
      const lock = reserveMacShortcutLock(normalizedAccelerator, {
        platform: "darwin",
      });
      if (lock.taken) {
        return getSelectionSpeechState();
      }
      lockFd = lock.fd;
      if (macHotkeyHeldByAnotherApp(normalizedAccelerator, { platform: "darwin" })) {
        return getSelectionSpeechState();
      }
    }

    attachPowerLifecycleListeners();
    const popup = ensureLiveSelectionSpeechPopup(
      platform,
      options?.preloadPath,
      options?.watchSelectedText,
    );
    if (!popup && options?.watchSelectedText) {
      // When running headless/unit tests without BrowserWindow, still honor injected watcher lifecycle.
      activeOsWatcherStop = startOsSelectionWatcher(
        platform,
        () => undefined,
        options.watchSelectedText,
      );
    }

    const ok = Electron.globalShortcut.register(normalizedAccelerator, () => {
      if (suspendedReasons.size > 0) return;
      // Pressing the shortcut while an OS selection read is already in flight cancels it cleanly.
      if (cancelActiveSelectionRead()) {
        dismissSelectionSpeechPopup();
        return;
      }
      const focusedWindow = Electron.BrowserWindow.getFocusedWindow();
      if (focusedWindow && !focusedWindow.isDestroyed()) {
        triggerCallback?.({ text: "", fromFocusedApp: true });
        return;
      }
      const controller = new AbortController();
      activeReadAbort = controller;
      void readSelectedTextForPlatform(platform, controller.signal)
        .then((text) => {
          if (activeReadAbort === controller) {
            activeReadAbort = null;
          }
          if (controller.signal.aborted) {
            dismissSelectionSpeechPopup();
            return;
          }
          if (text.length === 0) {
            dismissSelectionSpeechPopup();
            triggerCallback?.({ text, fromFocusedApp: false });
            return;
          }
          if (popup && activePopupNotifyAnchor) {
            activePopupNotifyAnchor({ key: `${text.slice(0, 64)}:${text.length}`, text });
            popup.reading();
            schedulePopupSafetyDismiss(text.length, options?.autoDismissMs);
          }
          const delivered = triggerCallback?.({ text, fromFocusedApp: false });
          if (delivered === false) {
            dismissSelectionSpeechPopup();
          }
        })
        .catch(() => {
          if (activeReadAbort === controller) {
            activeReadAbort = null;
          }
          dismissSelectionSpeechPopup();
        });
    });
    if (ok) {
      registered = true;
      registeredAccelerator = normalizedAccelerator;
      registeredLockFd = lockFd;
    }
  } catch {
    registeredAccelerator = null;
  } finally {
    if (!registered) {
      stopOsSelectionWatcher();
      activePopupIpcDetach?.();
      activePopup?.disable();
      activePopup = null;
      activePopupNotifyAnchor = null;
      if (lockFd !== null) {
        releaseMacShortcutLock(lockFd);
      }
    }
  }

  return getSelectionSpeechState();
}

export function disposeSelectionSpeech(): void {
  clearPopupSafetyTimer();
  cancelActiveSelectionRead();
  unregisterSelectionSpeechShortcut();
  stopOsSelectionWatcher();
  activePopupIpcDetach?.();
  activePopup?.disable();
  activePopup = null;
  activePopupNotifyAnchor = null;
  powerListenersDetach?.();
  suspendedReasons.clear();
  triggerCallback = null;
  popupActionCallback = null;
}

export const readSelectionSpeechConfig = Effect.fn("desktop.selectionSpeech.readConfig")(function* (
  stateDir: string,
): Effect.fn.Return<SelectionSpeechConfig, never, FileSystem.FileSystem | Path.Path> {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const configPath = path.join(stateDir, SELECTION_SPEECH_STATE_FILE);
  return yield* fileSystem.readFileString(configPath).pipe(
    Effect.flatMap((raw) => decodeConfig(raw)),
    Effect.orElseSucceed(() => ({
      enabled: false,
      accelerator: DEFAULT_SELECTION_SPEECH_ACCELERATOR,
    })),
  );
});

export const writeSelectionSpeechConfig = Effect.fn("desktop.selectionSpeech.writeConfig")(
  function* (
    stateDir: string,
    config: SelectionSpeechConfig,
  ): Effect.fn.Return<void, never, FileSystem.FileSystem | Path.Path> {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const configPath = path.join(stateDir, SELECTION_SPEECH_STATE_FILE);
    yield* Effect.gen(function* () {
      const encoded = yield* encodeConfig(config);
      yield* fileSystem.makeDirectory(stateDir, { recursive: true });
      yield* fileSystem.writeFileString(configPath, `${encoded}\n`);
    }).pipe(
      Effect.catch((error) =>
        logSelectionSpeechWarning("failed to persist selection speech config", {
          configPath,
          error: String(error),
        }),
      ),
    );
  },
);
