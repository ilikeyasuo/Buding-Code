// oxlint-disable effecttsgo/node-builtin-import -- Wayland xdg-desktop-portal screenshot reads temporary file returned by D-Bus URI.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeURL from "node:url";
import type {
  DesktopScreenAskDraft,
  DesktopScreenAskFloatingReplyInput,
  DesktopScreenAskRepliesUpdate,
} from "@t3tools/contracts/ipc";
import { Message, MessageFlag, MessageType, Variant, sessionBus, type MessageBus } from "dbus-next";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Electron from "electron";
import { msg } from "gt-i18n";

import { makeComponentLogger } from "../app/DesktopObservability.ts";
import { m } from "../i18n/messages.ts";
import {
  OPENBOT_SCREEN_ASK_FLOATING_ACTION_CHANNEL,
  OPENBOT_SCREEN_ASK_FLOATING_REPLIES_CHANNEL,
  OPENBOT_SCREEN_ASK_OVERLAY_ACTION_CHANNEL,
  OPENBOT_SCREEN_ASK_OVERLAY_FREEZE_CHANNEL,
} from "../ipc/channels.ts";
import { MAC_PERMISSION_SETTINGS_URLS } from "../permissions/MacPermission.ts";
import {
  macHotkeyHeldByAnotherApp,
  releaseMacShortcutLock,
  reserveMacShortcutLock,
} from "./macHotkeyProbe.ts";
import { createNonGlassWindow } from "./windowAppearance.ts";

const SCREEN_ASK_SHORTCUT_STATE_FILE = "screen-ask-shortcut.json";
const LOWER_32_BITS = 0xffff_ffffn;
const { logWarning: logScreenAskWarning } = makeComponentLogger("desktop-screen-ask");

const ScreenAskShortcutSchema = Schema.fromJsonString(
  Schema.Struct({
    accelerator: Schema.NullOr(Schema.String),
  }),
);
const decodeScreenAskShortcut = Schema.decodeEffect(ScreenAskShortcutSchema);
const encodeScreenAskShortcut = Schema.encodeEffect(ScreenAskShortcutSchema);

export function isLinuxWaylandSession(
  platform: NodeJS.Platform | undefined,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (platform !== "linux") return false;
  return (
    Boolean(env.WAYLAND_DISPLAY?.trim()) || env.XDG_SESSION_TYPE?.trim().toLowerCase() === "wayland"
  );
}

export function matchesLower32BitDisplayId(displayId: number, sourceDisplayId: string): boolean {
  if (!/^\d{1,10}$/u.test(sourceDisplayId) || !Number.isInteger(displayId) || displayId < 0) {
    return false;
  }
  const lowerBits = BigInt(sourceDisplayId);
  if (lowerBits > LOWER_32_BITS) return false;
  return Number((BigInt(displayId) & ~LOWER_32_BITS) | lowerBits) === displayId;
}

export function matchScreenDisplaySource<T extends { readonly display_id: string }>(
  sources: readonly T[],
  displayId: number,
  options?: { readonly fallbackSingle?: boolean },
): T | null {
  const exact = sources.find((source) => source.display_id === String(displayId));
  if (exact) return exact;
  const lower32 = sources.find((source) =>
    matchesLower32BitDisplayId(displayId, source.display_id),
  );
  if (lower32) return lower32;
  return options?.fallbackSingle ? (sources[0] ?? null) : null;
}

export function getScreenAskShortcut(): string | null {
  return registeredAccelerator;
}

export const readScreenAskShortcut = Effect.fn("desktop.screenAsk.readShortcut")(function* (
  stateDir: string,
): Effect.fn.Return<string | null, never, FileSystem.FileSystem | Path.Path> {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const filePath = path.join(stateDir, SCREEN_ASK_SHORTCUT_STATE_FILE);
  return yield* fileSystem.readFileString(filePath).pipe(
    Effect.flatMap((raw) => decodeScreenAskShortcut(raw)),
    Effect.map((parsed) => parsed.accelerator),
    Effect.orElseSucceed(() => null),
  );
});

export const writeScreenAskShortcut = Effect.fn("desktop.screenAsk.writeShortcut")(function* (
  stateDir: string,
  accelerator: string | null,
): Effect.fn.Return<void, never, FileSystem.FileSystem | Path.Path> {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const filePath = path.join(stateDir, SCREEN_ASK_SHORTCUT_STATE_FILE);
  yield* Effect.gen(function* () {
    const encoded = yield* encodeScreenAskShortcut({ accelerator });
    yield* fileSystem.makeDirectory(stateDir, { recursive: true });
    yield* fileSystem.writeFileString(filePath, `${encoded}\n`);
  }).pipe(
    Effect.catch((error) =>
      logScreenAskWarning("failed to persist screen ask shortcut", {
        filePath,
        error: String(error),
      }),
    ),
  );
});

export interface ScreenAskCaptureBounds {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface ScreenAskCapturePayload {
  readonly imageBase64: string;
  readonly mimeType: string;
  readonly windowTitle: string | null;
  readonly draft?: string | null;
  readonly bounds?: ScreenAskCaptureBounds | null;
}

export interface ScreenAskWindowOptions {
  readonly preloadPath?: string;
  readonly platform?: NodeJS.Platform;
  readonly appId?: string;
  readonly onPermissionMissing?: () => void;
  readonly preferAgentDock?: boolean;
  readonly onRouteToAgentDock?: (input: DesktopScreenAskFloatingReplyInput) => void;
}

interface ScreenAskWindowCandidate {
  readonly id: string;
  readonly name: string;
}

interface FrozenDisplayFrame {
  readonly display: Electron.Display;
  readonly image: Electron.NativeImage;
  readonly previewDataUrl: string;
  readonly windowTitle: string | null;
}

type OverlayAction =
  | { readonly kind: "cancel" }
  | { readonly kind: "full" }
  | { readonly kind: "window"; readonly sourceId: string }
  | { readonly kind: "select"; readonly bounds: ScreenAskCaptureBounds };

interface FloatingReplySession {
  readonly window: Electron.BrowserWindow;
  readonly serverId: string;
  readonly agentId: string;
  readonly messageId: string;
  readonly cleanup: () => void;
  ready: boolean;
  pendingUpdate: DesktopScreenAskRepliesUpdate | null;
}

const MAX_WINDOW_PICKER_ITEMS = 8;
const SCREEN_ASK_DRAFT_LIFETIME_MS = 60_000;
const FLOATING_REPLY_WIDTH = 424;
const FLOATING_REPLY_HEIGHT = 384;
const FLOATING_REPLY_GAP = 14;
const OVERLAY_BLUR_GRACE_MS = 250;
const OVERLAY_BLUR_SETTLE_MS = 80;
const OVERLAY_FREEZE_JPEG_QUALITY = 88;

let registeredAccelerator: string | null = null;
let registeredLockFd: number | null = null;
let overlayWindows: Electron.BrowserWindow[] = [];
let overlayCleanup: (() => void) | null = null;
let openingOverlay = false;
let savedDraft: DesktopScreenAskDraft | null = null;
let draftExpiryTimer: ReturnType<typeof setTimeout> | null = null;
let floatingReply: FloatingReplySession | null = null;

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function clearDraftExpiryTimer(): void {
  if (draftExpiryTimer !== null) {
    clearTimeout(draftExpiryTimer);
    draftExpiryTimer = null;
  }
}

export function rememberScreenAskDraft(
  draft: DesktopScreenAskDraft,
  lifetimeMs = SCREEN_ASK_DRAFT_LIFETIME_MS,
): void {
  clearDraftExpiryTimer();
  const text = draft.text.trim();
  if (!text) {
    savedDraft = null;
    return;
  }
  savedDraft = {
    serverId: draft.serverId,
    agentId: draft.agentId,
    text,
  };
  // oxlint-disable-next-line effecttsgo/global-timers -- 60s Screen Ask draft expiry matching OpenBot.
  draftExpiryTimer = setTimeout(() => {
    draftExpiryTimer = null;
    savedDraft = null;
  }, lifetimeMs);
  draftExpiryTimer.unref?.();
}

export function getScreenAskDraft(): DesktopScreenAskDraft | null {
  return savedDraft;
}

export function clearScreenAskDraft(): void {
  clearDraftExpiryTimer();
  savedDraft = null;
}

export function computeFloatingReplyBounds(
  workArea: ScreenAskCaptureBounds,
  selection: ScreenAskCaptureBounds,
  panelSize = { width: FLOATING_REPLY_WIDTH, height: FLOATING_REPLY_HEIGHT },
): ScreenAskCaptureBounds {
  const width = Math.min(panelSize.width, Math.max(280, workArea.width - 16));
  const height = Math.min(panelSize.height, Math.max(220, workArea.height - 16));
  const rightX = selection.x + selection.width + FLOATING_REPLY_GAP;
  const leftX = selection.x - width - FLOATING_REPLY_GAP;
  const x =
    rightX + width <= workArea.x + workArea.width
      ? rightX
      : leftX >= workArea.x
        ? leftX
        : Math.max(workArea.x, Math.min(workArea.x + workArea.width - width, selection.x));
  const y = Math.max(workArea.y, Math.min(workArea.y + workArea.height - height, selection.y));
  return {
    x: Math.round(x),
    y: Math.round(y),
    width: Math.round(width),
    height: Math.round(height),
  };
}

function parseOverlayAction(value: unknown): OverlayAction | null {
  if (typeof value !== "object" || value === null) return null;
  const record = value as {
    kind?: unknown;
    sourceId?: unknown;
    bounds?: { x?: unknown; y?: unknown; width?: unknown; height?: unknown };
  };
  if (record.kind === "cancel") return { kind: "cancel" };
  if (record.kind === "full") return { kind: "full" };
  if (record.kind === "window" && typeof record.sourceId === "string" && record.sourceId.trim()) {
    return { kind: "window", sourceId: record.sourceId };
  }
  if (record.kind === "select" && typeof record.bounds === "object" && record.bounds !== null) {
    const { x, y, width, height } = record.bounds;
    if (
      typeof x === "number" &&
      typeof y === "number" &&
      typeof width === "number" &&
      typeof height === "number" &&
      Number.isFinite(x) &&
      Number.isFinite(y) &&
      Number.isFinite(width) &&
      Number.isFinite(height) &&
      width > 0 &&
      height > 0
    ) {
      return { kind: "select", bounds: { x, y, width, height } };
    }
  }
  return null;
}

function buildOverlayHtml(options: {
  readonly hudHint: string;
  readonly fullScreenLabel: string;
  readonly cancelLabel: string;
  readonly windowsLabel: string;
  readonly windows: readonly ScreenAskWindowCandidate[];
  readonly hasFreezeFrame: boolean;
}): string {
  const windowButtons = options.windows
    .map((entry) => {
      const label = entry.name.length > 28 ? `${entry.name.slice(0, 27)}…` : entry.name;
      return `<button type="button" class="pill" data-action="window" data-window-id="${escapeHtml(entry.id)}" title="${escapeHtml(entry.name)}">${escapeHtml(label)}</button>`;
    })
    .join("");

  const windowBar =
    options.windows.length > 0
      ? `<div id="window-bar"><span class="bar-label">${escapeHtml(options.windowsLabel)}</span>${windowButtons}</div>`
      : "";

  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
  html, body {
    margin: 0;
    padding: 0;
    width: 100%;
    height: 100%;
    overflow: hidden;
    background: ${options.hasFreezeFrame ? "#000" : "rgba(15, 23, 42, 0.24)"};
    cursor: crosshair;
    user-select: none;
    -webkit-user-select: none;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  }
  #freeze {
    position: fixed;
    inset: 0;
    width: 100%;
    height: 100%;
    object-fit: fill;
    pointer-events: none;
    display: none;
  }
  #scrim {
    position: fixed;
    inset: 0;
    background: rgba(15, 23, 42, 0.2);
    pointer-events: none;
  }
  #toolbar {
    position: fixed;
    top: 18px;
    left: 50%;
    transform: translateX(-50%);
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 8px;
    max-width: calc(100vw - 32px);
    z-index: 10;
  }
  #hud {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    padding: 6px 12px;
    border-radius: 999px;
    background: rgba(15, 23, 42, 0.9);
    color: #f8fafc;
    font-size: 12px;
    font-weight: 500;
    letter-spacing: 0.01em;
    box-shadow: 0 8px 24px rgba(0, 0, 0, 0.32);
    white-space: nowrap;
  }
  #window-bar {
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    align-items: center;
    gap: 6px;
    padding: 6px 10px;
    border-radius: 12px;
    background: rgba(15, 23, 42, 0.86);
    box-shadow: 0 8px 24px rgba(0, 0, 0, 0.28);
  }
  .bar-label {
    color: #94a3b8;
    font-size: 11px;
    font-weight: 500;
    padding-right: 2px;
  }
  .pill {
    border: 1px solid rgba(148, 163, 184, 0.35);
    background: rgba(30, 41, 59, 0.92);
    color: #f8fafc;
    border-radius: 999px;
    padding: 3px 9px;
    font-size: 11px;
    font-weight: 500;
    cursor: pointer;
    white-space: nowrap;
  }
  .pill:hover {
    background: rgba(56, 189, 248, 0.26);
    border-color: #38bdf8;
  }
  #selection {
    position: fixed;
    display: none;
    border: 2px solid #38bdf8;
    background: rgba(56, 189, 248, 0.12);
    box-shadow: 0 0 0 9999px rgba(15, 23, 42, 0.38);
    pointer-events: none;
    box-sizing: border-box;
    z-index: 5;
  }
  #dims {
    position: absolute;
    bottom: -24px;
    right: 0;
    padding: 2px 6px;
    border-radius: 4px;
    background: rgba(15, 23, 42, 0.9);
    color: #f8fafc;
    font-size: 11px;
    font-variant-numeric: tabular-nums;
  }
</style>
</head>
<body>
  <img id="freeze" alt="" draggable="false" />
  <div id="scrim"></div>
  <div id="toolbar">
    <div id="hud">
      <span>${escapeHtml(options.hudHint)}</span>
      <button type="button" class="pill" data-action="full">${escapeHtml(options.fullScreenLabel)}</button>
      <button type="button" class="pill" data-action="cancel">${escapeHtml(options.cancelLabel)}</button>
    </div>
    ${windowBar}
  </div>
  <div id="selection"><div id="dims"></div></div>
  <script>
    const bridge = window.__screenAskBridge;
    const freeze = document.getElementById("freeze");
    const toolbar = document.getElementById("toolbar");
    const sel = document.getElementById("selection");
    const dims = document.getElementById("dims");
    let startX = 0;
    let startY = 0;
    let dragging = false;
    let done = false;
    let freezeReady = Promise.resolve();

    function applyFreeze(dataUrl) {
      if (!freeze || typeof dataUrl !== "string" || !dataUrl) return;
      freeze.src = dataUrl;
      freeze.style.display = "block";
      freezeReady = typeof freeze.decode === "function"
        ? freeze.decode().catch(() => undefined)
        : Promise.resolve();
    }

    window.__waitFreezeReady = function() {
      return Promise.race([
        freezeReady,
        new Promise((resolve) => setTimeout(resolve, 150)),
      ]);
    };

    if (bridge && typeof bridge.onOverlayFreeze === "function") {
      bridge.onOverlayFreeze(applyFreeze);
    }

    function finish(action) {
      if (done) return;
      done = true;
      bridge?.sendOverlayAction(action);
    }

    window.addEventListener("contextmenu", (event) => {
      event.preventDefault();
      finish({ kind: "cancel" });
    });

    toolbar.addEventListener("mousedown", (event) => {
      event.stopPropagation();
    });

    toolbar.addEventListener("click", (event) => {
      event.stopPropagation();
      const target = event.target.closest("button[data-action]");
      if (!target) return;
      const action = target.getAttribute("data-action");
      if (action === "full") {
        finish({ kind: "full" });
      } else if (action === "cancel") {
        finish({ kind: "cancel" });
      } else if (action === "window") {
        const sourceId = target.getAttribute("data-window-id") || "";
        if (sourceId) {
          finish({ kind: "window", sourceId });
        }
      }
    });

    window.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        finish({ kind: "cancel" });
      } else if (event.key === "Enter") {
        event.preventDefault();
        finish({ kind: "full" });
      }
    });

    window.addEventListener("mousedown", (event) => {
      if (event.button !== 0) {
        finish({ kind: "cancel" });
        return;
      }
      dragging = true;
      startX = event.clientX;
      startY = event.clientY;
      sel.style.display = "block";
      sel.style.left = startX + "px";
      sel.style.top = startY + "px";
      sel.style.width = "0px";
      sel.style.height = "0px";
      dims.textContent = "";
    });

    window.addEventListener("mousemove", (event) => {
      if (!dragging) return;
      const x = Math.min(startX, event.clientX);
      const y = Math.min(startY, event.clientY);
      const w = Math.abs(event.clientX - startX);
      const h = Math.abs(event.clientY - startY);
      sel.style.left = x + "px";
      sel.style.top = y + "px";
      sel.style.width = w + "px";
      sel.style.height = h + "px";
      dims.textContent = Math.round(w) + " × " + Math.round(h);
    });

    window.addEventListener("mouseup", (event) => {
      if (!dragging) return;
      dragging = false;
      const x = Math.round(Math.min(startX, event.clientX));
      const y = Math.round(Math.min(startY, event.clientY));
      const w = Math.round(Math.abs(event.clientX - startX));
      const h = Math.round(Math.abs(event.clientY - startY));
      if (w < 8 || h < 8) {
        finish({ kind: "full" });
        return;
      }
      finish({ kind: "select", bounds: { x, y, width: w, height: h } });
    });
  </script>
</body>
</html>`;
}

function buildFloatingReplyHtml(title: string): string {
  const closeLabel = m(msg("Close"));
  const openChatLabel = m(msg("Open Chat"));
  const waitingLabel = m(msg("Waiting for reply…"));
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<meta name="color-scheme" content="dark" />
<style>
  * { box-sizing: border-box; }
  html, body {
    margin: 0; padding: 0; width: 100%; height: 100%;
    background: #14171a; color: #f8fafc;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    font-size: 13px; display: flex; flex-direction: column;
  }
  header {
    height: 38px; padding: 0 12px; display: flex; align-items: center; gap: 8px;
    border-bottom: 1px solid rgba(255,255,255,0.1);
    -webkit-app-region: drag;
  }
  header .title { flex: 1; font-weight: 600; font-size: 12px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  header button {
    -webkit-app-region: no-drag;
    border: 1px solid rgba(255,255,255,0.16); background: rgba(255,255,255,0.06);
    color: #f8fafc; border-radius: 6px; padding: 3px 8px; font-size: 11px; cursor: pointer;
  }
  main { flex: 1; overflow-y: auto; padding: 12px; display: flex; flex-direction: column; gap: 10px; }
  .msg { padding: 8px 10px; border-radius: 8px; line-height: 1.45; white-space: pre-wrap; word-break: break-word; }
  .msg.user { background: rgba(37, 99, 235, 0.22); border: 1px solid rgba(59, 130, 246, 0.35); align-self: flex-end; max-width: 90%; }
  .msg.assistant { background: rgba(255, 255, 255, 0.06); border: 1px solid rgba(255, 255, 255, 0.1); }
  .msg.system { color: #94a3b8; font-size: 12px; }
</style>
</head>
<body>
  <header>
    <span class="title">${escapeHtml(title)}</span>
    <button id="open-chat" type="button">${escapeHtml(openChatLabel)}</button>
    <button id="close" type="button">${escapeHtml(closeLabel)}</button>
  </header>
  <main id="messages"><div class="msg system">${escapeHtml(waitingLabel)}</div></main>
  <script>
    const bridge = window.__screenAskBridge;
    document.getElementById("open-chat")?.addEventListener("click", () => {
      bridge?.sendFloatingAction("open-chat");
    });
    document.getElementById("close")?.addEventListener("click", () => {
      bridge?.sendFloatingAction("close");
    });
    function applyReplies(update) {
      const container = document.getElementById("messages");
      if (!container) return;
      container.textContent = "";
      const list = Array.isArray(update?.replies) ? update.replies : [];
      if (list.length === 0) {
        const empty = document.createElement("div");
        empty.className = "msg system";
        empty.textContent = ${JSON.stringify(waitingLabel)};
        container.appendChild(empty);
        return;
      }
      for (const item of list) {
        const el = document.createElement("div");
        const role = typeof item?.role === "string" ? item.role.trim() : "";
        el.className = role ? "msg " + role : "msg";
        el.textContent = typeof item?.text === "string" ? item.text : "";
        container.appendChild(el);
      }
      container.scrollTop = container.scrollHeight;
    }
    if (bridge && typeof bridge.onFloatingReplies === "function") {
      bridge.onFloatingReplies(applyReplies);
    }
  </script>
</body>
</html>`;
}

function getTargetDisplay(): Electron.Display {
  try {
    const cursor = Electron.screen.getCursorScreenPoint();
    return Electron.screen.getDisplayNearestPoint(cursor);
  } catch {
    return Electron.screen.getPrimaryDisplay();
  }
}

async function listCapturableWindows(): Promise<readonly ScreenAskWindowCandidate[]> {
  try {
    const sources = await Electron.desktopCapturer.getSources({
      types: ["window"],
      thumbnailSize: { width: 1, height: 1 },
    });
    const seen = new Set<string>();
    const results: ScreenAskWindowCandidate[] = [];
    for (const source of sources) {
      const name = source.name.trim();
      if (!name || seen.has(name)) continue;
      seen.add(name);
      results.push({ id: source.id, name });
      if (results.length >= MAX_WINDOW_PICKER_ITEMS) break;
    }
    return results;
  } catch {
    return [];
  }
}

function encodeFreezePreviewDataUrl(image: Electron.NativeImage): string {
  if (typeof image.toJPEG === "function") {
    const jpeg = image.toJPEG(OVERLAY_FREEZE_JPEG_QUALITY);
    if (jpeg.length > 0) {
      return `data:image/jpeg;base64,${jpeg.toString("base64")}`;
    }
  }
  return image.toDataURL();
}

const PORTAL_DESTINATION = "org.freedesktop.portal.Desktop";
const PORTAL_PATH = "/org/freedesktop/portal/desktop";
const PORTAL_REQUEST_INTERFACE = "org.freedesktop.portal.Request";
const PORTAL_SCREENSHOT_INTERFACE = "org.freedesktop.portal.Screenshot";
const DBUS_SERVICE = "org.freedesktop.DBus";
const PORTAL_CALL_TIMEOUT_MS = 5_000;
const PORTAL_RESPONSE_TIMEOUT_MS = 30_000;
const PORTAL_MAX_SCREENSHOT_BYTES = 256 * 1024 * 1024;

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    // oxlint-disable-next-line effecttsgo/global-timers -- Bounded D-Bus portal screenshot timeout.
    const timer = setTimeout(() => reject(new Error(`Timed out waiting for ${label}`)), timeoutMs);
    timer.unref?.();
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

async function readPortalScreenshotUri(uri: string): Promise<Buffer | null> {
  const filePath = NodeURL.fileURLToPath(uri);
  try {
    const file = await NodeFSP.open(filePath, "r");
    try {
      const stats = await file.stat();
      if (!stats.isFile() || stats.size <= 0 || stats.size > PORTAL_MAX_SCREENSHOT_BYTES) {
        return null;
      }
      return await file.readFile();
    } finally {
      await file.close();
    }
  } finally {
    await NodeFSP.rm(filePath, { force: true }).catch(() => undefined);
  }
}

export async function takeWaylandPortalScreenshotBuffer(
  appId: string,
  options?: {
    readonly createBus?: () => MessageBus;
    readonly readUri?: (uri: string) => Promise<Buffer | null>;
    readonly responseTimeoutMs?: number;
  },
): Promise<Buffer | null> {
  let bus: MessageBus | null = null;
  try {
    bus = options?.createBus ? options.createBus() : sessionBus();
    bus.on("error", () => undefined);

    const quietCall = (message: ConstructorParameters<typeof Message>[0]) =>
      withTimeout(bus!.call(new Message(message)), PORTAL_CALL_TIMEOUT_MS, message.member ?? "dbus")
        .then(() => undefined)
        .catch(() => undefined);

    await quietCall({
      destination: DBUS_SERVICE,
      path: "/org/freedesktop/DBus",
      interface: DBUS_SERVICE,
      member: "StartServiceByName",
      signature: "su",
      body: [PORTAL_DESTINATION, 0],
    });

    const ownerReply = await withTimeout(
      bus.call(
        new Message({
          destination: DBUS_SERVICE,
          path: "/org/freedesktop/DBus",
          interface: DBUS_SERVICE,
          member: "GetNameOwner",
          signature: "s",
          body: [PORTAL_DESTINATION],
        }),
      ),
      PORTAL_CALL_TIMEOUT_MS,
      "GetNameOwner",
    );
    const sender =
      Array.isArray(ownerReply?.body) && typeof ownerReply.body[0] === "string"
        ? ownerReply.body[0]
        : null;
    const uniqueName = typeof ownerReply?.destination === "string" ? ownerReply.destination : null;
    if (!sender || !uniqueName) return null;

    await quietCall({
      destination: sender,
      path: PORTAL_PATH,
      interface: "org.freedesktop.host.portal.Registry",
      member: "Register",
      signature: "sa{sv}",
      body: [appId, {}],
    });

    const token = `openbot_${NodeCrypto.randomUUID().replaceAll("-", "")}`;
    const namespace = `${PORTAL_PATH}/request/${uniqueName.slice(1).replaceAll(".", "_")}`;
    let handle = `${namespace}/${token}`;

    await withTimeout(
      bus.call(
        new Message({
          destination: DBUS_SERVICE,
          path: "/org/freedesktop/DBus",
          interface: DBUS_SERVICE,
          member: "AddMatch",
          signature: "s",
          body: [
            `type='signal',sender='${sender}',interface='${PORTAL_REQUEST_INTERFACE}',member='Response',path_namespace='${namespace}'`,
          ],
        }),
      ),
      PORTAL_CALL_TIMEOUT_MS,
      "AddMatch",
    );

    const pendingResponses = new Map<string, unknown>();
    let deliverResponse: ((body: unknown) => void) | undefined;
    const onMessage = (message: Message) => {
      if (message.type !== MessageType.SIGNAL || message.sender !== sender) return;
      if (message.interface !== PORTAL_REQUEST_INTERFACE || message.member !== "Response") return;
      if (deliverResponse && message.path === handle) {
        deliverResponse(message.body);
      } else if (pendingResponses.size < 8 && typeof message.path === "string") {
        pendingResponses.set(message.path, message.body);
      }
    };
    bus.on("message", onMessage);

    let answered = false;
    try {
      const screenshotReply = await withTimeout(
        bus.call(
          new Message({
            destination: sender,
            path: PORTAL_PATH,
            interface: PORTAL_SCREENSHOT_INTERFACE,
            member: "Screenshot",
            signature: "sa{sv}",
            body: [
              "",
              {
                handle_token: new Variant("s", token),
                interactive: new Variant("b", false),
                modal: new Variant("b", false),
              },
            ],
          }),
        ),
        PORTAL_CALL_TIMEOUT_MS,
        "Screenshot",
      );
      if (Array.isArray(screenshotReply?.body) && typeof screenshotReply.body[0] === "string") {
        handle = screenshotReply.body[0];
      }

      const responseBody = await withTimeout(
        new Promise<unknown>((resolve) => {
          deliverResponse = resolve;
          if (pendingResponses.has(handle)) {
            resolve(pendingResponses.get(handle));
          }
        }),
        options?.responseTimeoutMs ?? PORTAL_RESPONSE_TIMEOUT_MS,
        "portal screenshot response",
      );
      answered = true;

      if (!Array.isArray(responseBody) || responseBody.length < 2) return null;
      const [status, results] = responseBody as [unknown, unknown];
      if (status !== 0 || typeof results !== "object" || results === null) return null;
      const uriVariant = (results as Record<string, unknown>).uri as
        | { value?: unknown }
        | string
        | undefined;
      const uri =
        typeof uriVariant === "string"
          ? uriVariant
          : typeof uriVariant?.value === "string"
            ? uriVariant.value
            : null;
      if (!uri) return null;
      const reader = options?.readUri ?? readPortalScreenshotUri;
      return await reader(uri);
    } finally {
      bus.removeListener("message", onMessage);
      if (!answered) {
        try {
          bus.send(
            new Message({
              destination: sender,
              path: handle,
              interface: PORTAL_REQUEST_INTERFACE,
              member: "Close",
              flags: MessageFlag.NO_REPLY_EXPECTED,
            }),
          );
        } catch {}
      }
    }
  } catch {
    return null;
  } finally {
    try {
      bus?.disconnect();
    } catch {}
  }
}

async function captureWaylandPortalImage(appId: string): Promise<Electron.NativeImage | null> {
  try {
    const png = await takeWaylandPortalScreenshotBuffer(appId);
    if (!png || png.length === 0) return null;
    const image = Electron.nativeImage.createFromBuffer(png);
    return image.isEmpty() ? null : image;
  } catch {
    return null;
  }
}

async function captureFreezeFrames(
  displays: readonly Electron.Display[],
  options?: { readonly platform?: NodeJS.Platform; readonly appId?: string },
): Promise<Map<number, FrozenDisplayFrame>> {
  const frames = new Map<number, FrozenDisplayFrame>();
  try {
    if (isLinuxWaylandSession(options?.platform)) {
      const portalImage = await captureWaylandPortalImage(
        options?.appId ?? "com.budcode.app.desktop",
      );
      if (portalImage) {
        const target = displays[0] ?? getTargetDisplay();
        const previewDataUrl = encodeFreezePreviewDataUrl(portalImage);
        if (previewDataUrl) {
          frames.set(target.id, {
            display: target,
            image: portalImage,
            previewDataUrl,
            windowTitle: null,
          });
          return frames;
        }
      }
    }
    const maxW = Math.max(
      1,
      ...displays.map((d) => Math.round(d.size.width * (d.scaleFactor || 1))),
    );
    const maxH = Math.max(
      1,
      ...displays.map((d) => Math.round(d.size.height * (d.scaleFactor || 1))),
    );
    const sources = await Electron.desktopCapturer.getSources({
      types: ["screen"],
      thumbnailSize: { width: maxW, height: maxH },
    });
    for (const display of displays) {
      const matched = matchScreenDisplaySource(sources, display.id, {
        fallbackSingle: displays.length === 1,
      });
      if (!matched || matched.thumbnail.isEmpty()) continue;
      const previewDataUrl = encodeFreezePreviewDataUrl(matched.thumbnail);
      if (!previewDataUrl) continue;
      frames.set(display.id, {
        display,
        image: matched.thumbnail,
        previewDataUrl,
        windowTitle: matched.name || null,
      });
    }
  } catch {
    // Fall back to live post-dismissal capture if pre-capture fails.
  }
  return frames;
}

function cropFromFrozenFrame(
  frame: FrozenDisplayFrame,
  bounds?: ScreenAskCaptureBounds,
): ScreenAskCapturePayload | null {
  let image = frame.image;
  if (bounds && bounds.width > 0 && bounds.height > 0) {
    const imgSize = image.getSize();
    const scaleX = imgSize.width / Math.max(1, frame.display.size.width);
    const scaleY = imgSize.height / Math.max(1, frame.display.size.height);
    const cropX = Math.max(0, Math.min(imgSize.width - 1, Math.round(bounds.x * scaleX)));
    const cropY = Math.max(0, Math.min(imgSize.height - 1, Math.round(bounds.y * scaleY)));
    const cropW = Math.max(1, Math.min(imgSize.width - cropX, Math.round(bounds.width * scaleX)));
    const cropH = Math.max(1, Math.min(imgSize.height - cropY, Math.round(bounds.height * scaleY)));
    image = image.crop({ x: cropX, y: cropY, width: cropW, height: cropH });
  }
  const png = image.toPNG();
  if (png.length === 0) return null;
  return {
    imageBase64: png.toString("base64"),
    mimeType: "image/png",
    windowTitle: frame.windowTitle,
    draft: savedDraft?.text ?? null,
    bounds: bounds
      ? {
          x: frame.display.bounds.x + bounds.x,
          y: frame.display.bounds.y + bounds.y,
          width: bounds.width,
          height: bounds.height,
        }
      : frame.display.bounds,
  };
}

async function captureScreenWindow(sourceId: string): Promise<ScreenAskCapturePayload | null> {
  const sources = await Electron.desktopCapturer.getSources({
    types: ["window"],
    thumbnailSize: { width: 2560, height: 1600 },
  });
  const matched = sources.find((source) => source.id === sourceId) ?? null;
  if (!matched || matched.thumbnail.isEmpty()) {
    return null;
  }
  const png = matched.thumbnail.toPNG();
  if (png.length === 0) return null;
  return {
    imageBase64: png.toString("base64"),
    mimeType: "image/png",
    windowTitle: matched.name || null,
    draft: savedDraft?.text ?? null,
  };
}

function getMacScreenRecordingStatus(platform?: NodeJS.Platform): string {
  if (platform !== "darwin") return "granted";
  try {
    return typeof Electron.systemPreferences?.getMediaAccessStatus === "function"
      ? Electron.systemPreferences.getMediaAccessStatus("screen")
      : "granted";
  } catch {
    return "granted";
  }
}

function notifyScreenRecordingPermissionMissing(options?: ScreenAskWindowOptions): void {
  closeScreenAskOverlay();
  if (options?.onPermissionMissing) {
    options.onPermissionMissing();
    return;
  }
  void Electron.shell
    ?.openExternal?.(MAC_PERMISSION_SETTINGS_URLS["screen-recording"])
    .catch(() => undefined);
}

async function ensureMacScreenRecordingPermission(
  options?: ScreenAskWindowOptions,
): Promise<boolean> {
  if (options?.platform !== "darwin") return true;
  let status = getMacScreenRecordingStatus("darwin");
  if (status === "granted") return true;
  if (status === "not-determined") {
    try {
      await Electron.desktopCapturer.getSources({
        types: ["screen"],
        thumbnailSize: { width: 1, height: 1 },
      });
    } catch {}
    status = getMacScreenRecordingStatus("darwin");
    if (status === "granted") return true;
  }
  notifyScreenRecordingPermissionMissing(options);
  return false;
}

export async function captureScreenRegion(
  bounds?: ScreenAskCaptureBounds,
  targetDisplay?: Electron.Display,
  platform?: NodeJS.Platform,
  appId?: string,
): Promise<ScreenAskCapturePayload | null> {
  if (getMacScreenRecordingStatus(platform) !== "granted") {
    return null;
  }
  const display = targetDisplay ?? getTargetDisplay();
  let image: Electron.NativeImage | null = null;
  let windowTitle: string | null = null;

  if (isLinuxWaylandSession(platform)) {
    image = await captureWaylandPortalImage(appId ?? "com.budcode.app.desktop");
  }

  if (!image) {
    const scaleFactor = display.scaleFactor || 1;
    const fullWidth = Math.max(1, Math.round(display.size.width * scaleFactor));
    const fullHeight = Math.max(1, Math.round(display.size.height * scaleFactor));

    const sources = await Electron.desktopCapturer.getSources({
      types: ["screen"],
      thumbnailSize: { width: fullWidth, height: fullHeight },
    });

    const matched = matchScreenDisplaySource(sources, display.id, { fallbackSingle: true });
    if (!matched || matched.thumbnail.isEmpty()) {
      return null;
    }
    image = matched.thumbnail;
    windowTitle = matched.name || null;
  }

  if (bounds && bounds.width > 0 && bounds.height > 0) {
    const imgSize = image.getSize();
    const scaleX = imgSize.width / Math.max(1, display.size.width);
    const scaleY = imgSize.height / Math.max(1, display.size.height);
    const cropX = Math.max(0, Math.min(imgSize.width - 1, Math.round(bounds.x * scaleX)));
    const cropY = Math.max(0, Math.min(imgSize.height - 1, Math.round(bounds.y * scaleY)));
    const cropW = Math.max(1, Math.min(imgSize.width - cropX, Math.round(bounds.width * scaleX)));
    const cropH = Math.max(1, Math.min(imgSize.height - cropY, Math.round(bounds.height * scaleY)));
    image = image.crop({ x: cropX, y: cropY, width: cropW, height: cropH });
  }

  const png = image.toPNG();
  if (png.length === 0) return null;

  return {
    imageBase64: png.toString("base64"),
    mimeType: "image/png",
    windowTitle,
    draft: savedDraft?.text ?? null,
    bounds: bounds
      ? {
          x: display.bounds.x + bounds.x,
          y: display.bounds.y + bounds.y,
          width: bounds.width,
          height: bounds.height,
        }
      : display.bounds,
  };
}

export function setScreenAskShortcut(
  accelerator: string | null,
  onTriggered: () => void,
  options?: { readonly platform?: NodeJS.Platform; readonly stateDir?: string },
): { readonly registered: boolean; readonly accelerator: string | null } {
  const normalized = accelerator?.trim() ? accelerator.trim() : null;

  if (registeredAccelerator !== null) {
    try {
      Electron.globalShortcut.unregister(registeredAccelerator);
    } catch {}
    registeredAccelerator = null;
  }
  releaseMacShortcutLock(registeredLockFd);
  registeredLockFd = null;

  if (normalized === null) {
    return { registered: false, accelerator: null };
  }

  let lockFd: number | null = null;
  let registered = false;
  try {
    if (
      typeof Electron.globalShortcut.isRegistered === "function" &&
      Electron.globalShortcut.isRegistered(normalized)
    ) {
      return { registered: false, accelerator: null };
    }
    if (options?.platform === "darwin") {
      // Lockfile lives in os.tmpdir() so dev, prod, and multi-instance launches share the same lock.
      const lock = reserveMacShortcutLock(normalized, {
        platform: "darwin",
      });
      if (lock.taken) {
        return { registered: false, accelerator: null };
      }
      lockFd = lock.fd;
      if (macHotkeyHeldByAnotherApp(normalized, { platform: "darwin" })) {
        return { registered: false, accelerator: null };
      }
    }
    const ok = Electron.globalShortcut.register(normalized, () => {
      onTriggered();
    });
    if (ok) {
      registered = true;
      registeredAccelerator = normalized;
      registeredLockFd = lockFd;
      return { registered: true, accelerator: normalized };
    }
    return { registered: false, accelerator: null };
  } catch {
    return { registered: false, accelerator: null };
  } finally {
    if (!registered && lockFd !== null) {
      releaseMacShortcutLock(lockFd);
    }
  }
}

function closeScreenAskOverlay(): void {
  const cleanup = overlayCleanup;
  overlayCleanup = null;
  cleanup?.();
  const active = overlayWindows;
  overlayWindows = [];
  for (const win of active) {
    if (!win.isDestroyed()) {
      win.hide();
      win.destroy();
    }
  }
}

export function closeScreenAskFloatingReply(): void {
  const current = floatingReply;
  floatingReply = null;
  current?.cleanup();
  if (current && !current.window.isDestroyed()) {
    current.window.destroy();
  }
}

export async function showScreenAskFloatingReply(
  input: DesktopScreenAskFloatingReplyInput,
  onFocusMainChat?: () => void,
  options?: ScreenAskWindowOptions,
): Promise<boolean> {
  closeScreenAskOverlay();
  closeScreenAskFloatingReply();
  clearScreenAskDraft();

  if (options?.preferAgentDock) {
    options.onRouteToAgentDock?.(input);
    return false;
  }

  const isMac = options?.platform === "darwin";
  const display = Electron.screen.getDisplayMatching(input.selection);
  const panelBounds = computeFloatingReplyBounds(display.workArea, input.selection);
  const win = createNonGlassWindow(
    () =>
      new Electron.BrowserWindow({
        ...panelBounds,
        frame: false,
        resizable: true,
        movable: true,
        minimizable: false,
        maximizable: false,
        fullscreenable: false,
        skipTaskbar: true,
        alwaysOnTop: true,
        show: false,
        backgroundColor: "#14171a",
        webPreferences: {
          ...(options?.preloadPath ? { preload: options.preloadPath } : {}),
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
        },
      }),
  );
  win.setAlwaysOnTop(true, isMac ? "floating" : "normal");
  win.setVisibleOnAllWorkspaces(
    true,
    isMac ? { visibleOnFullScreen: true, skipTransformProcessType: true } : undefined,
  );
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", (event) => event.preventDefault());

  const onFloatingAction = (event: Electron.IpcMainEvent, action: unknown) => {
    if (event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame) {
      return;
    }
    if (action === "close") {
      closeScreenAskFloatingReply();
    } else if (action === "open-chat") {
      onFocusMainChat?.();
      closeScreenAskFloatingReply();
    }
  };
  Electron.ipcMain.on(OPENBOT_SCREEN_ASK_FLOATING_ACTION_CHANNEL, onFloatingAction);

  win.webContents.on("before-input-event", (event, keyInput) => {
    if (keyInput.type === "keyDown" && keyInput.key === "Escape") {
      event.preventDefault();
      closeScreenAskFloatingReply();
    }
  });

  const cleanup = () => {
    Electron.ipcMain.removeListener(OPENBOT_SCREEN_ASK_FLOATING_ACTION_CHANNEL, onFloatingAction);
  };

  const session: FloatingReplySession = {
    window: win,
    serverId: input.serverId,
    agentId: input.agentId,
    messageId: input.messageId,
    cleanup,
    ready: false,
    pendingUpdate: null,
  };
  floatingReply = session;
  win.once("closed", () => {
    cleanup();
    if (floatingReply === session) floatingReply = null;
  });

  const html = buildFloatingReplyHtml(input.title || m(msg("Ask Screen")));
  try {
    await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
  } catch (error) {
    closeScreenAskFloatingReply();
    throw error;
  }

  if (floatingReply !== session || win.isDestroyed()) {
    return false;
  }
  session.ready = true;
  if (session.pendingUpdate) {
    const queued = session.pendingUpdate;
    session.pendingUpdate = null;
    applyFloatingReplyUpdate(session, queued);
  }
  win.showInactive();
  return true;
}

function applyFloatingReplyUpdate(
  session: FloatingReplySession,
  update: DesktopScreenAskRepliesUpdate,
): void {
  if (session.window.isDestroyed()) return;
  session.window.webContents.send(OPENBOT_SCREEN_ASK_FLOATING_REPLIES_CHANNEL, update);
}

export function publishScreenAskReplies(update: DesktopScreenAskRepliesUpdate): void {
  const session = floatingReply;
  if (
    !session ||
    session.window.isDestroyed() ||
    session.serverId !== update.serverId ||
    session.agentId !== update.agentId ||
    session.messageId !== update.messageId
  ) {
    return;
  }
  if (!session.ready) {
    session.pendingUpdate = update;
    return;
  }
  applyFloatingReplyUpdate(session, update);
}

export async function openScreenAskOverlay(
  onCaptured: (payload: ScreenAskCapturePayload) => void,
  options?: ScreenAskWindowOptions,
): Promise<void> {
  const live = overlayWindows.filter((win) => !win.isDestroyed());
  if (live.length > 0) {
    live[0]?.focus();
    return;
  }
  if (openingOverlay) return;
  openingOverlay = true;

  try {
    const isMac = options?.platform === "darwin";
    // Check Screen Recording permission BEFORE capturing or creating any overlay window so we never block System Settings or macOS permission prompts.
    if (!(await ensureMacScreenRecordingPermission(options))) {
      return;
    }

    const allDisplays = Electron.screen.getAllDisplays();
    const focusedDisplay = getTargetDisplay();
    const displays = allDisplays.length > 0 ? allDisplays : [focusedDisplay];

    // Freeze-frame capture runs BEFORE showing overlay windows so selection operates on the exact screen state.
    const [frozenFrames, windowCandidates] = await Promise.all([
      captureFreezeFrames(displays, {
        ...(options?.platform !== undefined ? { platform: options.platform } : {}),
        ...(options?.appId !== undefined ? { appId: options.appId } : {}),
      }),
      listCapturableWindows(),
    ]);

    if (isMac && (getMacScreenRecordingStatus("darwin") !== "granted" || frozenFrames.size === 0)) {
      notifyScreenRecordingPermissionMissing(options);
      return;
    }

    let settled = false;
    let blurGuardActive = true;
    let blurGuardTimer: ReturnType<typeof setTimeout> | null = null;
    let blurTimer: ReturnType<typeof setTimeout> | null = null;
    const displayByWebContents = new Map<Electron.WebContents, Electron.Display>();
    const created: Array<{
      win: Electron.BrowserWindow;
      display: Electron.Display;
      frozen: FrozenDisplayFrame | null;
      dataUrl: string;
    }> = [];

    const handleAction = (display: Electron.Display, action: OverlayAction): void => {
      if (settled) return;
      settled = true;
      closeScreenAskOverlay();
      if (action.kind === "cancel") return;

      if (action.kind === "window") {
        void captureScreenWindow(action.sourceId)
          .then((payload) => {
            if (payload) onCaptured(payload);
          })
          .catch(() => {});
        return;
      }

      const frozen = frozenFrames.get(display.id);
      if (frozen) {
        const payload = cropFromFrozenFrame(
          frozen,
          action.kind === "select" ? action.bounds : undefined,
        );
        if (payload) {
          onCaptured(payload);
          return;
        }
      }

      // oxlint-disable-next-line effecttsgo/global-timers -- Fallback wait if freeze-frame pre-capture was unavailable.
      setTimeout(() => {
        void captureScreenRegion(
          action.kind === "select" ? action.bounds : undefined,
          display,
          options?.platform,
          options?.appId,
        )
          .then((payload) => {
            if (payload) onCaptured(payload);
          })
          .catch(() => {});
      }, 90);
    };

    const onOverlayAction = (event: Electron.IpcMainEvent, rawAction: unknown) => {
      const display = displayByWebContents.get(event.sender);
      if (!display || event.senderFrame !== event.sender.mainFrame) return;
      const action = parseOverlayAction(rawAction);
      if (!action) return;
      handleAction(display, action);
    };

    const clearBlurTimer = () => {
      if (blurGuardTimer !== null) {
        clearTimeout(blurGuardTimer);
        blurGuardTimer = null;
      }
      if (blurTimer !== null) {
        clearTimeout(blurTimer);
        blurTimer = null;
      }
    };

    Electron.ipcMain.on(OPENBOT_SCREEN_ASK_OVERLAY_ACTION_CHANNEL, onOverlayAction);
    overlayCleanup = () => {
      clearBlurTimer();
      Electron.ipcMain.removeListener(OPENBOT_SCREEN_ASK_OVERLAY_ACTION_CHANNEL, onOverlayAction);
    };

    for (const display of displays) {
      const frozen = frozenFrames.get(display.id) ?? null;
      const html = buildOverlayHtml({
        hudHint: m(msg("Drag to select region · Enter for full screen · Esc to cancel")),
        fullScreenLabel: m(msg("Full screen")),
        cancelLabel: m(msg("Cancel")),
        windowsLabel: m(msg("Capture window:")),
        windows: windowCandidates,
        hasFreezeFrame: frozen !== null,
      });
      const win = createNonGlassWindow(
        () =>
          new Electron.BrowserWindow({
            x: display.bounds.x,
            y: display.bounds.y,
            width: display.bounds.width,
            height: display.bounds.height,
            frame: false,
            transparent: !frozen,
            resizable: false,
            movable: false,
            minimizable: false,
            maximizable: false,
            fullscreenable: false,
            enableLargerThanScreen: true,
            hiddenInMissionControl: isMac,
            acceptFirstMouse: true,
            skipTaskbar: true,
            hasShadow: false,
            alwaysOnTop: true,
            show: false,
            ...(isMac ? { type: "panel" as const } : {}),
            webPreferences: {
              ...(options?.preloadPath ? { preload: options.preloadPath } : {}),
              contextIsolation: true,
              nodeIntegration: false,
              sandbox: true,
            },
          }),
      );
      win.setAlwaysOnTop(true, isMac ? "screen-saver" : "normal");
      if (isMac) {
        win.excludedFromShownWindowsMenu = true;
        win.setWindowButtonVisibility(false);
        win.setVisibleOnAllWorkspaces(true, {
          visibleOnFullScreen: true,
          skipTransformProcessType: true,
        });
      } else {
        win.setVisibleOnAllWorkspaces(true);
      }
      win.webContents.setZoomMode("isolated");
      win.webContents.setZoomFactor(1);
      win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
      win.webContents.on("will-navigate", (event) => event.preventDefault());
      displayByWebContents.set(win.webContents, display);
      created.push({
        win,
        display,
        frozen,
        dataUrl: `data:text/html;charset=utf-8,${encodeURIComponent(html)}`,
      });
    }

    overlayWindows = created.map((entry) => entry.win);

    for (const { win, display } of created) {
      win.once("closed", () => {
        overlayWindows = overlayWindows.filter((item) => item !== win && !item.isDestroyed());
        if (overlayWindows.length === 0) {
          const cleanup = overlayCleanup;
          overlayCleanup = null;
          cleanup?.();
        }
      });

      win.webContents.once("render-process-gone", () => {
        if (!settled) {
          settled = true;
          closeScreenAskOverlay();
        }
      });

      // Main-process Escape/Enter guard ensures the overlay can always be dismissed even if renderer JS stalls.
      win.webContents.on("before-input-event", (event, keyInput) => {
        if (keyInput.type !== "keyDown") return;
        if (keyInput.key === "Escape") {
          event.preventDefault();
          handleAction(display, { kind: "cancel" });
        } else if (keyInput.key === "Enter") {
          event.preventDefault();
          handleAction(display, { kind: "full" });
        }
      });

      win.on("blur", () => {
        if (settled || blurGuardActive) {
          return;
        }
        if (blurTimer !== null) {
          clearTimeout(blurTimer);
          blurTimer = null;
        }
        // oxlint-disable-next-line effecttsgo/global-timers -- Let focus settle across multi-monitor overlays before dismissing on app switch.
        blurTimer = setTimeout(() => {
          blurTimer = null;
          if (settled) return;
          const anyFocused = overlayWindows.some(
            (candidate) => !candidate.isDestroyed() && candidate.isFocused(),
          );
          if (!anyFocused) {
            handleAction(display, { kind: "cancel" });
          }
        }, OVERLAY_BLUR_SETTLE_MS);
      });
    }

    await Promise.all(
      created.map(async ({ win, frozen, dataUrl }) => {
        await win.loadURL(dataUrl);
        if (settled || win.isDestroyed()) return;
        if (frozen) {
          win.webContents.send(OPENBOT_SCREEN_ASK_OVERLAY_FREEZE_CHANNEL, frozen.previewDataUrl);
          await win.webContents
            .executeJavaScript("window.__waitFreezeReady && window.__waitFreezeReady()", false)
            .catch(() => undefined);
        }
      }),
    );

    if (settled) {
      closeScreenAskOverlay();
      return;
    }

    // oxlint-disable-next-line effecttsgo/global-timers -- Grace window during macOS menu-bar to overlay focus handoff.
    blurGuardTimer = setTimeout(() => {
      blurGuardTimer = null;
      blurGuardActive = false;
    }, OVERLAY_BLUR_GRACE_MS);
    if (isMac && typeof Electron.app?.focus === "function") {
      Electron.app.focus({ steal: true });
    }
    let focusedWin: Electron.BrowserWindow | null = null;
    for (const { win, display } of created) {
      if (win.isDestroyed()) continue;
      win.show();
      if (display.id === focusedDisplay.id) {
        focusedWin = win;
      }
    }
    (focusedWin ?? created[0]?.win)?.focus();
  } catch (error) {
    closeScreenAskOverlay();
    throw error;
  } finally {
    openingOverlay = false;
  }
}

export function disposeScreenAsk(): void {
  if (registeredAccelerator !== null) {
    try {
      Electron.globalShortcut.unregister(registeredAccelerator);
    } catch {}
    registeredAccelerator = null;
  }
  releaseMacShortcutLock(registeredLockFd);
  registeredLockFd = null;
  clearScreenAskDraft();
  closeScreenAskOverlay();
  closeScreenAskFloatingReply();
}
