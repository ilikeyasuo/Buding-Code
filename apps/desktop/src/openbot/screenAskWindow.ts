import type {
  DesktopScreenAskDraft,
  DesktopScreenAskFloatingReplyInput,
  DesktopScreenAskRepliesUpdate,
} from "@t3tools/contracts";
import * as Electron from "electron";
import { msg } from "gt-i18n";

import { m } from "../i18n/messages.ts";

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

interface ScreenAskWindowCandidate {
  readonly id: string;
  readonly name: string;
}

interface FrozenDisplayFrame {
  readonly display: Electron.Display;
  readonly image: Electron.NativeImage;
  readonly dataUrl: string;
  readonly windowTitle: string | null;
}

interface FloatingReplySession {
  readonly window: Electron.BrowserWindow;
  readonly serverId: string;
  readonly agentId: string;
  readonly messageId: string;
  ready: boolean;
  pendingUpdate: DesktopScreenAskRepliesUpdate | null;
}

const MAX_WINDOW_PICKER_ITEMS = 8;
const SCREEN_ASK_DRAFT_LIFETIME_MS = 60_000;
const FLOATING_REPLY_WIDTH = 424;
const FLOATING_REPLY_HEIGHT = 384;
const FLOATING_REPLY_GAP = 14;

let registeredAccelerator: string | null = null;
let overlayWindows: Electron.BrowserWindow[] = [];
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

function buildOverlayHtml(options: {
  readonly hudHint: string;
  readonly fullScreenLabel: string;
  readonly cancelLabel: string;
  readonly windowsLabel: string;
  readonly windows: readonly ScreenAskWindowCandidate[];
  readonly freezeFrameDataUrl: string | null;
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

  const freezeBackground = options.freezeFrameDataUrl
    ? `<img id="freeze" src="${escapeHtml(options.freezeFrameDataUrl)}" alt="" draggable="false" />`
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
    background: ${options.freezeFrameDataUrl ? "#000" : "rgba(15, 23, 42, 0.24)"};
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
  ${freezeBackground}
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
    const toolbar = document.getElementById("toolbar");
    const sel = document.getElementById("selection");
    const dims = document.getElementById("dims");
    let startX = 0;
    let startY = 0;
    let dragging = false;
    let done = false;

    function finish(hash) {
      if (done) return;
      done = true;
      window.location.hash = hash;
    }

    toolbar.addEventListener("mousedown", (event) => {
      event.stopPropagation();
    });

    toolbar.addEventListener("click", (event) => {
      event.stopPropagation();
      const target = event.target.closest("button[data-action]");
      if (!target) return;
      const action = target.getAttribute("data-action");
      if (action === "full") {
        finish("#full");
      } else if (action === "cancel") {
        finish("#cancel");
      } else if (action === "window") {
        const windowId = target.getAttribute("data-window-id") || "";
        if (windowId) {
          finish("#window=" + encodeURIComponent(windowId));
        }
      }
    });

    window.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        finish("#cancel");
      } else if (event.key === "Enter") {
        event.preventDefault();
        finish("#full");
      }
    });

    window.addEventListener("mousedown", (event) => {
      if (event.button !== 0) {
        finish("#cancel");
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
        finish("#full");
        return;
      }
      finish("#select=" + x + "," + y + "," + w + "," + h);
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
    document.getElementById("open-chat")?.addEventListener("click", () => { window.location.hash = "#open-chat&t=" + Date.now(); });
    document.getElementById("close")?.addEventListener("click", () => { window.location.hash = "#close&t=" + Date.now(); });
    window.__applyScreenAskReplies = function(update) {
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
    };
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

async function captureFreezeFrames(
  displays: readonly Electron.Display[],
): Promise<Map<number, FrozenDisplayFrame>> {
  const frames = new Map<number, FrozenDisplayFrame>();
  try {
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
      const matched =
        sources.find((source) => source.display_id === String(display.id)) ??
        (displays.length === 1 ? sources[0] : null);
      if (!matched || matched.thumbnail.isEmpty()) continue;
      const dataUrl = matched.thumbnail.toDataURL();
      frames.set(display.id, {
        display,
        image: matched.thumbnail,
        dataUrl,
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

export async function captureScreenRegion(
  bounds?: ScreenAskCaptureBounds,
  targetDisplay?: Electron.Display,
): Promise<ScreenAskCapturePayload | null> {
  const display = targetDisplay ?? getTargetDisplay();
  const scaleFactor = display.scaleFactor || 1;
  const fullWidth = Math.max(1, Math.round(display.size.width * scaleFactor));
  const fullHeight = Math.max(1, Math.round(display.size.height * scaleFactor));

  const sources = await Electron.desktopCapturer.getSources({
    types: ["screen"],
    thumbnailSize: { width: fullWidth, height: fullHeight },
  });

  const matched =
    sources.find((source) => source.display_id === String(display.id)) ?? sources[0] ?? null;
  if (!matched || matched.thumbnail.isEmpty()) {
    return null;
  }

  let image = matched.thumbnail;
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
    windowTitle: matched.name || null,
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
): { readonly registered: boolean; readonly accelerator: string | null } {
  const normalized = accelerator?.trim() ? accelerator.trim() : null;

  if (registeredAccelerator !== null) {
    try {
      Electron.globalShortcut.unregister(registeredAccelerator);
    } catch {}
    registeredAccelerator = null;
  }

  if (normalized === null) {
    return { registered: false, accelerator: null };
  }

  try {
    const ok = Electron.globalShortcut.register(normalized, () => {
      onTriggered();
    });
    if (ok) {
      registeredAccelerator = normalized;
      return { registered: true, accelerator: normalized };
    }
    return { registered: false, accelerator: null };
  } catch {
    return { registered: false, accelerator: null };
  }
}

function closeScreenAskOverlay(): void {
  const active = overlayWindows;
  overlayWindows = [];
  for (const win of active) {
    if (!win.isDestroyed()) {
      win.hide();
      win.close();
    }
  }
}

export function closeScreenAskFloatingReply(): void {
  const current = floatingReply;
  floatingReply = null;
  if (current && !current.window.isDestroyed()) {
    current.window.destroy();
  }
}

export async function showScreenAskFloatingReply(
  input: DesktopScreenAskFloatingReplyInput,
  onFocusMainChat?: () => void,
): Promise<boolean> {
  closeScreenAskOverlay();
  closeScreenAskFloatingReply();
  clearScreenAskDraft();

  const display = Electron.screen.getDisplayMatching(input.selection);
  const panelBounds = computeFloatingReplyBounds(display.workArea, input.selection);
  const win = new Electron.BrowserWindow({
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
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.setAlwaysOnTop(true, "floating");
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  const session: FloatingReplySession = {
    window: win,
    serverId: input.serverId,
    agentId: input.agentId,
    messageId: input.messageId,
    ready: false,
    pendingUpdate: null,
  };
  floatingReply = session;
  win.once("closed", () => {
    if (floatingReply === session) floatingReply = null;
  });
  win.webContents.on("did-navigate-in-page", (_event, url) => {
    if (url.includes("#close")) {
      closeScreenAskFloatingReply();
    } else if (url.includes("#open-chat")) {
      onFocusMainChat?.();
      closeScreenAskFloatingReply();
    }
  });
  const html = buildFloatingReplyHtml(input.title || m(msg("Ask Screen")));
  await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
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
  void session.window.webContents
    .executeJavaScript(
      `window.__applyScreenAskReplies && window.__applyScreenAskReplies(${JSON.stringify(update)})`,
      false,
    )
    .catch(() => undefined);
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

function parseSelectionHash(hash: string):
  | { kind: "cancel" }
  | { kind: "full" }
  | { kind: "window"; sourceId: string }
  | {
      kind: "select";
      bounds: ScreenAskCaptureBounds;
    }
  | null {
  if (hash === "#cancel") return { kind: "cancel" };
  if (hash === "#full") return { kind: "full" };
  if (hash.startsWith("#window=")) {
    const raw = hash.slice("#window=".length);
    if (!raw) return null;
    try {
      const sourceId = decodeURIComponent(raw);
      return sourceId ? { kind: "window", sourceId } : null;
    } catch {
      return null;
    }
  }
  if (hash.startsWith("#select=")) {
    const parts = hash
      .slice("#select=".length)
      .split(",")
      .map((part) => Number(part));
    if (parts.length === 4 && parts.every((num) => Number.isFinite(num))) {
      const [x, y, width, height] = parts as [number, number, number, number];
      if (width > 0 && height > 0) {
        return { kind: "select", bounds: { x, y, width, height } };
      }
    }
  }
  return null;
}

export async function openScreenAskOverlay(
  onCaptured: (payload: ScreenAskCapturePayload) => void,
): Promise<void> {
  const live = overlayWindows.filter((win) => !win.isDestroyed());
  if (live.length > 0) {
    live[0]?.focus();
    return;
  }

  const allDisplays = Electron.screen.getAllDisplays();
  const focusedDisplay = getTargetDisplay();
  const displays = allDisplays.length > 0 ? allDisplays : [focusedDisplay];

  // Freeze-frame capture runs BEFORE showing overlay windows so selection operates on the exact screen state.
  const [frozenFrames, windowCandidates] = await Promise.all([
    captureFreezeFrames(displays),
    listCapturableWindows(),
  ]);

  let settled = false;
  const created: Array<{
    win: Electron.BrowserWindow;
    display: Electron.Display;
    dataUrl: string;
  }> = [];

  for (const display of displays) {
    const frozen = frozenFrames.get(display.id) ?? null;
    const html = buildOverlayHtml({
      hudHint: m(msg("Drag to select region · Enter for full screen · Esc to cancel")),
      fullScreenLabel: m(msg("Full screen")),
      cancelLabel: m(msg("Cancel")),
      windowsLabel: m(msg("Capture window:")),
      windows: windowCandidates,
      freezeFrameDataUrl: frozen?.dataUrl ?? null,
    });
    const win = new Electron.BrowserWindow({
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
      skipTaskbar: true,
      hasShadow: false,
      alwaysOnTop: true,
      show: false,
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    win.setAlwaysOnTop(true, "screen-saver");
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    created.push({
      win,
      display,
      dataUrl: `data:text/html;charset=utf-8,${encodeURIComponent(html)}`,
    });
  }

  overlayWindows = created.map((entry) => entry.win);

  for (const { win, display } of created) {
    win.once("closed", () => {
      overlayWindows = overlayWindows.filter((item) => item !== win && !item.isDestroyed());
    });

    win.webContents.on("did-navigate-in-page", (_event, url) => {
      if (settled) return;
      const hashIndex = url.indexOf("#");
      if (hashIndex < 0) return;
      const parsed = parseSelectionHash(url.slice(hashIndex));
      if (!parsed) return;
      settled = true;
      closeScreenAskOverlay();
      if (parsed.kind === "cancel") return;

      if (parsed.kind === "window") {
        void captureScreenWindow(parsed.sourceId)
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
          parsed.kind === "select" ? parsed.bounds : undefined,
        );
        if (payload) {
          onCaptured(payload);
          return;
        }
      }

      // oxlint-disable-next-line effecttsgo/global-timers -- Fallback wait if freeze-frame pre-capture was unavailable.
      setTimeout(() => {
        void captureScreenRegion(parsed.kind === "select" ? parsed.bounds : undefined, display)
          .then((payload) => {
            if (payload) onCaptured(payload);
          })
          .catch(() => {});
      }, 90);
    });
  }

  await Promise.all(created.map(({ win, dataUrl }) => win.loadURL(dataUrl)));

  let focusedWin: Electron.BrowserWindow | null = null;
  for (const { win, display } of created) {
    if (win.isDestroyed()) continue;
    win.show();
    if (display.id === focusedDisplay.id) {
      focusedWin = win;
    }
  }
  (focusedWin ?? created[0]?.win)?.focus();
}

export function disposeScreenAsk(): void {
  if (registeredAccelerator !== null) {
    try {
      Electron.globalShortcut.unregister(registeredAccelerator);
    } catch {}
    registeredAccelerator = null;
  }
  clearScreenAskDraft();
  closeScreenAskOverlay();
  closeScreenAskFloatingReply();
}
