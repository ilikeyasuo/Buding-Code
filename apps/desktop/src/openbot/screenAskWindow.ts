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
}

interface ScreenAskWindowCandidate {
  readonly id: string;
  readonly name: string;
}

const MAX_WINDOW_PICKER_ITEMS = 8;

let registeredAccelerator: string | null = null;
let overlayWindows: Electron.BrowserWindow[] = [];

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function buildOverlayHtml(options: {
  readonly hudHint: string;
  readonly fullScreenLabel: string;
  readonly cancelLabel: string;
  readonly windowsLabel: string;
  readonly windows: readonly ScreenAskWindowCandidate[];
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
    background: rgba(15, 23, 42, 0.24);
    cursor: crosshair;
    user-select: none;
    -webkit-user-select: none;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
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
    background: rgba(56, 189, 248, 0.14);
    box-shadow: 0 0 0 9999px rgba(15, 23, 42, 0.36);
    pointer-events: none;
    box-sizing: border-box;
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
  const windowCandidates = await listCapturableWindows();
  const html = buildOverlayHtml({
    hudHint: m(msg("Drag to select region · Enter for full screen · Esc to cancel")),
    fullScreenLabel: m(msg("Full screen")),
    cancelLabel: m(msg("Cancel")),
    windowsLabel: m(msg("Capture window:")),
    windows: windowCandidates,
  });
  const dataUrl = `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;

  let settled = false;
  const created: Array<{ win: Electron.BrowserWindow; display: Electron.Display }> = [];

  for (const display of displays) {
    const win = new Electron.BrowserWindow({
      x: display.bounds.x,
      y: display.bounds.y,
      width: display.bounds.width,
      height: display.bounds.height,
      frame: false,
      transparent: true,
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
    created.push({ win, display });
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

      // oxlint-disable-next-line effecttsgo/global-timers -- Wait briefly so the compositor clears all overlays before desktopCapturer grabs the screen or window.
      setTimeout(() => {
        const task =
          parsed.kind === "window"
            ? captureScreenWindow(parsed.sourceId)
            : captureScreenRegion(parsed.kind === "select" ? parsed.bounds : undefined, display);
        void task
          .then((payload) => {
            if (payload) {
              onCaptured(payload);
            }
          })
          .catch(() => {});
      }, 90);
    });
  }

  await Promise.all(created.map(({ win }) => win.loadURL(dataUrl)));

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
  closeScreenAskOverlay();
}
