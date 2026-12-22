// oxlint-disable effecttsgo/node-builtin-import -- Desktop browser window bounds persistence writes JSON to stateDir.
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as Electron from "electron";
import { msg } from "gt-i18n";

import { m } from "../i18n/messages.ts";
import {
  OPENBOT_BROWSER_CHROME_ACTION_CHANNEL,
  OPENBOT_BROWSER_CHROME_STATE_CHANNEL,
} from "../ipc/channels.ts";
import { holdBackgroundThrottlingOff } from "../window/backgroundThrottling.ts";
import {
  hidePanelFromWindowSwitchers,
  keepPanelStationary,
  keepPanelThroughAppHide,
} from "../window/BotPanelLevel.ts";
import { createNonGlassWindow } from "./windowAppearance.ts";

export interface OpenBotBrowserBounds {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export type OpenBotBrowserControllerRole = "agent" | "human" | "none";

export interface OpenBotBrowserSessionDescriptor {
  readonly environmentId?: string | null;
  readonly tabId?: string | null;
  readonly botId?: string | null;
  readonly botName?: string | null;
  readonly profileId?: string | null;
  readonly profileName?: string | null;
  readonly url?: string | null;
  readonly title?: string | null;
  readonly controller?: OpenBotBrowserControllerRole;
  readonly takeoverActive?: boolean;
  readonly bounds?: OpenBotBrowserBounds;
}

export interface OpenBotBrowserWindowState {
  readonly pipOpen: boolean;
  readonly windowOpen: boolean;
  readonly environmentId: string | null;
  readonly tabId: string | null;
  readonly botId: string | null;
  readonly botName: string | null;
  readonly profileId: string | null;
  readonly profileName: string | null;
  readonly url: string | null;
  readonly title: string | null;
  readonly controller: OpenBotBrowserControllerRole;
  readonly takeoverActive: boolean;
  readonly canGoBack: boolean;
  readonly canGoForward: boolean;
  readonly loading: boolean;
  readonly pipBounds: OpenBotBrowserBounds | null;
  readonly windowBounds: OpenBotBrowserBounds | null;
}

export type OpenBotBrowserWindowEvent =
  | { readonly type: "state"; readonly state: OpenBotBrowserWindowState }
  | { readonly type: "dock"; readonly source: "pip" | "window"; readonly tabId: string | null }
  | {
      readonly type: "takeover";
      readonly source: "pip" | "window";
      readonly tabId: string | null;
    }
  | {
      readonly type: "handback";
      readonly source: "pip" | "window";
      readonly tabId: string | null;
    }
  | {
      readonly type: "navigate";
      readonly source: "pip" | "window";
      readonly url: string;
      readonly tabId: string | null;
    }
  | {
      readonly type: "closed";
      readonly source: "pip" | "window";
      readonly tabId: string | null;
    };

export const BROWSER_PIP_MIN_WIDTH = 300;
export const BROWSER_PIP_MIN_HEIGHT = 220;
const BROWSER_PIP_DEFAULT_WIDTH = 440;
const BROWSER_PIP_DEFAULT_HEIGHT = 320;
const BROWSER_PIP_DISPLAY_MARGIN = 16;

export const DETACHED_BROWSER_MIN_WIDTH = 480;
export const DETACHED_BROWSER_MIN_HEIGHT = 360;
const DETACHED_BROWSER_DEFAULT_WIDTH = 1200;
const DETACHED_BROWSER_DEFAULT_HEIGHT = 820;

const PIP_CHROME_HEIGHT = 40;
const WINDOW_CHROME_HEIGHT = 48;
const DARK_WINDOW_BG = "#111415";
const BROWSER_BOUNDS_STATE_FILE = "openbot-browser-window-bounds.json";
const BOUNDS_PERSIST_DEBOUNCE_MS = 250;

function isValidBounds(value: unknown): value is OpenBotBrowserBounds {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.x === "number" &&
    Number.isFinite(candidate.x) &&
    typeof candidate.y === "number" &&
    Number.isFinite(candidate.y) &&
    typeof candidate.width === "number" &&
    Number.isFinite(candidate.width) &&
    candidate.width > 0 &&
    typeof candidate.height === "number" &&
    Number.isFinite(candidate.height) &&
    candidate.height > 0
  );
}

export interface PersistedBrowserWindowBounds {
  readonly pipBounds: OpenBotBrowserBounds | null;
  readonly windowBounds: OpenBotBrowserBounds | null;
}

export function decodePersistedBrowserWindowBounds(raw: string): PersistedBrowserWindowBounds {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed !== "object" || parsed === null) {
      return { pipBounds: null, windowBounds: null };
    }
    const record = parsed as Record<string, unknown>;
    return {
      pipBounds: isValidBounds(record.pipBounds) ? record.pipBounds : null,
      windowBounds: isValidBounds(record.windowBounds) ? record.windowBounds : null,
    };
  } catch {
    return { pipBounds: null, windowBounds: null };
  }
}

function rectanglesIntersect(left: OpenBotBrowserBounds, right: OpenBotBrowserBounds): boolean {
  return (
    left.x < right.x + right.width &&
    left.x + left.width > right.x &&
    left.y < right.y + right.height &&
    left.y + left.height > right.y
  );
}

export function constrainBrowserPictureInPictureBounds(
  savedBounds: OpenBotBrowserBounds | undefined,
  mainWindowBounds: OpenBotBrowserBounds,
  workAreas: readonly OpenBotBrowserBounds[],
): OpenBotBrowserBounds {
  const fallbackWorkArea = workAreas[0] ?? mainWindowBounds;
  const mainCenter = {
    x: mainWindowBounds.x + mainWindowBounds.width / 2,
    y: mainWindowBounds.y + mainWindowBounds.height / 2,
  };
  const mainWorkArea =
    workAreas.find(
      (area) =>
        mainCenter.x >= area.x &&
        mainCenter.x <= area.x + area.width &&
        mainCenter.y >= area.y &&
        mainCenter.y <= area.y + area.height,
    ) ?? fallbackWorkArea;
  const target = savedBounds
    ? (workAreas.find((area) => rectanglesIntersect(savedBounds, area)) ?? mainWorkArea)
    : mainWorkArea;
  const width = Math.min(
    target.width,
    Math.max(BROWSER_PIP_MIN_WIDTH, savedBounds?.width ?? BROWSER_PIP_DEFAULT_WIDTH),
  );
  const height = Math.min(
    target.height,
    Math.max(BROWSER_PIP_MIN_HEIGHT, savedBounds?.height ?? BROWSER_PIP_DEFAULT_HEIGHT),
  );
  const defaultX = target.x + target.width - width - BROWSER_PIP_DISPLAY_MARGIN;
  const defaultY = target.y + target.height - height - BROWSER_PIP_DISPLAY_MARGIN;
  return {
    x: Math.round(
      Math.min(target.x + target.width - width, Math.max(target.x, savedBounds?.x ?? defaultX)),
    ),
    y: Math.round(
      Math.min(target.y + target.height - height, Math.max(target.y, savedBounds?.y ?? defaultY)),
    ),
    width: Math.round(width),
    height: Math.round(height),
  };
}

function containsCenter(area: OpenBotBrowserBounds, bounds: OpenBotBrowserBounds): boolean {
  const x = bounds.x + bounds.width / 2;
  const y = bounds.y + bounds.height / 2;
  return x >= area.x && x <= area.x + area.width && y >= area.y && y <= area.y + area.height;
}

function fitIntoDetachedArea(
  bounds: OpenBotBrowserBounds,
  area: OpenBotBrowserBounds,
): OpenBotBrowserBounds {
  const width = Math.min(area.width, Math.max(DETACHED_BROWSER_MIN_WIDTH, bounds.width));
  const height = Math.min(area.height, Math.max(DETACHED_BROWSER_MIN_HEIGHT, bounds.height));
  return {
    x: Math.round(Math.min(area.x + area.width - width, Math.max(area.x, bounds.x))),
    y: Math.round(Math.min(area.y + area.height - height, Math.max(area.y, bounds.y))),
    width: Math.round(width),
    height: Math.round(height),
  };
}

export function detachedBrowserWindowBounds(
  savedBounds: OpenBotBrowserBounds | undefined,
  mainWindowBounds: OpenBotBrowserBounds,
  workAreas: readonly OpenBotBrowserBounds[],
): OpenBotBrowserBounds {
  const savedArea = savedBounds && workAreas.find((area) => rectanglesIntersect(savedBounds, area));
  if (savedBounds && savedArea) return fitIntoDetachedArea(savedBounds, savedArea);
  const mainArea =
    workAreas.find((area) => containsCenter(area, mainWindowBounds)) ??
    workAreas[0] ??
    mainWindowBounds;
  const otherArea = workAreas.find((area) => area !== mainArea);
  if (otherArea) return { ...otherArea };
  const width = Math.min(mainArea.width, DETACHED_BROWSER_DEFAULT_WIDTH);
  const height = Math.min(mainArea.height, DETACHED_BROWSER_DEFAULT_HEIGHT);
  return {
    x: Math.round(mainArea.x + (mainArea.width - width) / 2),
    y: Math.round(mainArea.y + (mainArea.height - height) / 2),
    width: Math.round(width),
    height: Math.round(height),
  };
}

export function partitionForBrowserProfile(profileId: string | null | undefined): string {
  const trimmed = profileId?.trim();
  if (!trimmed || trimmed === "shared") return "persist:openbot-browser-shared";
  if (trimmed === "incognito") return "openbot-browser-incognito";
  const safe = trimmed.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 80);
  return `persist:openbot-browser-profile-${safe || "default"}`;
}

/** True only for standalone OpenBot partitions; Preview-managed `t3code-preview-*` sessions own their own permission handlers in `BrowserSession.ts`. */
export function isOpenBotDedicatedBrowserPartition(partition: string): boolean {
  return (
    partition.startsWith("persist:openbot-browser-") || partition === "openbot-browser-incognito"
  );
}

// Strict permission allowlist for untrusted web pages inside OpenBot PiP / detached browser views.
// Denies camera, microphone, geolocation, notifications, openExternal, usb/hid/serial, and local-fonts.
const ALLOWED_OPENBOT_BROWSER_PERMISSIONS: ReadonlySet<string> = new Set([
  "clipboard-sanitized-write",
  "fullscreen",
  "pointerLock",
  "loopback-network",
]);

export function canCheckOpenBotBrowserPermission(permission: string): boolean {
  return ALLOWED_OPENBOT_BROWSER_PERMISSIONS.has(permission);
}

export function canRequestOpenBotBrowserPermission(
  permission: string,
  details?: { readonly isMainFrame?: boolean },
): boolean {
  if (details && details.isMainFrame === false) return false;
  return ALLOWED_OPENBOT_BROWSER_PERMISSIONS.has(permission);
}

const guardedBrowserSessions = new WeakSet<Electron.Session>();

export function installOpenBotBrowserSessionPermissions(targetSession: Electron.Session): void {
  if (guardedBrowserSessions.has(targetSession)) return;
  guardedBrowserSessions.add(targetSession);
  if (typeof targetSession.setPermissionRequestHandler === "function") {
    targetSession.setPermissionRequestHandler((_webContents, permission, callback, details) => {
      callback(
        canRequestOpenBotBrowserPermission(permission, {
          isMainFrame:
            typeof details === "object" && details !== null && "isMainFrame" in details
              ? Boolean((details as { isMainFrame?: unknown }).isMainFrame)
              : true,
        }),
      );
    });
  }
  if (typeof targetSession.setPermissionCheckHandler === "function") {
    targetSession.setPermissionCheckHandler((_webContents, permission) =>
      canCheckOpenBotBrowserPermission(permission),
    );
  }
}

export async function syncBrowserPartitionCookies(
  sourcePartition: string,
  targetPartition: string,
): Promise<number> {
  if (!sourcePartition || !targetPartition || sourcePartition === targetPartition) return 0;
  if (typeof Electron.session?.fromPartition !== "function") return 0;
  try {
    const sourceSession = Electron.session.fromPartition(sourcePartition);
    const targetSession = Electron.session.fromPartition(targetPartition);
    const cookies = await sourceSession.cookies.get({});
    let synced = 0;
    for (const cookie of cookies) {
      const domain = cookie.domain?.replace(/^\./u, "");
      if (!domain) continue;
      const scheme = cookie.secure ? "https" : "http";
      const path = cookie.path || "/";
      const details: Electron.CookiesSetDetails = {
        url: `${scheme}://${domain}${path}`,
        name: cookie.name,
        value: cookie.value,
        path,
        ...(cookie.secure !== undefined ? { secure: cookie.secure } : {}),
        ...(cookie.httpOnly !== undefined ? { httpOnly: cookie.httpOnly } : {}),
        ...(cookie.domain?.startsWith(".") ? { domain: cookie.domain } : {}),
        ...(cookie.expirationDate !== undefined ? { expirationDate: cookie.expirationDate } : {}),
        ...(cookie.sameSite && cookie.sameSite !== "unspecified"
          ? { sameSite: cookie.sameSite }
          : {}),
      };
      try {
        await targetSession.cookies.set(details);
        synced += 1;
      } catch {
        // Skip cookies rejected by Chromium's host-only/secure rules.
      }
    }
    return synced;
  } catch {
    return 0;
  }
}

const BROWSER_PAGE_GUARDS_FALLBACK_SCRIPT = `(() => {
  if (globalThis.__openbotBrowserPageGuarded) return;
  globalThis.__openbotBrowserPageGuarded = true;
  try {
    if (typeof globalThis.print === "function") {
      Object.defineProperty(globalThis, "print", { value: () => undefined, configurable: true, writable: true });
    }
  } catch {}
  try {
    const navProto = globalThis.Navigator && globalThis.Navigator.prototype;
    if (navProto) {
      for (const name of ["setAppBadge", "clearAppBadge"]) {
        if (typeof navProto[name] === "function") {
          Object.defineProperty(navProto, name, { value: () => Promise.resolve(), configurable: true, writable: true });
        }
      }
    }
  } catch {}
  try {
    const credProto = globalThis.CredentialsContainer && globalThis.CredentialsContainer.prototype;
    const origGet = credProto && credProto.get;
    if (typeof origGet === "function") {
      Object.defineProperty(credProto, "get", {
        value: function(options) {
          if (options && options.publicKey && options.mediation !== "conditional") {
            return Promise.reject(new DOMException("The operation either timed out or was not allowed.", "NotAllowedError"));
          }
          return origGet.apply(this, arguments);
        },
        configurable: true,
        writable: true,
      });
    }
  } catch {}
})();`;

export function normalizeBrowserNavigationUrl(raw: string | null | undefined): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  if (/^https?:\/\//iu.test(trimmed)) {
    try {
      return new URL(trimmed).href;
    } catch {
      return null;
    }
  }
  if (/^[a-z0-9.-]+\.[a-z]{2,}(?:\/.*)?$/iu.test(trimmed)) {
    try {
      return new URL(`https://${trimmed}`).href;
    } catch {
      return null;
    }
  }
  return null;
}

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function buildChromeHtml(mode: "pip" | "window"): string {
  const isPip = mode === "pip";
  const labels = {
    browser: m(msg("Browser")),
    openbotBrowser: m(msg("OpenBot Browser")),
    takeOver: m(msg("Take over")),
    handBack: m(msg("Hand back")),
    openWindowTitle: m(msg("Open independent window")),
    window: m(msg("Window")),
    returnToDockTitle: m(msg("Return to dock")),
    dock: m(msg("Dock")),
    close: m(msg("Close")),
    back: m(msg("Back")),
    forward: m(msg("Forward")),
    reload: m(msg("Reload")),
    enterUrlPlaceholder: m(msg("Enter URL…")),
    pipTitle: m(msg("Picture-in-Picture")),
    pip: m(msg("PiP")),
  };
  const html = `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<meta name="color-scheme" content="dark" />
<style>
  * { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
    width: 100%;
    height: 100%;
    overflow: hidden;
    background: #14171a;
    color: #f4f6f8;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    font-size: 12px;
    user-select: none;
  }
  #bar {
    height: ${isPip ? PIP_CHROME_HEIGHT : WINDOW_CHROME_HEIGHT}px;
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 0 10px;
    border-bottom: 1px solid rgba(255,255,255,0.1);
    ${isPip ? "-webkit-app-region: drag;" : ""}
  }
  .nodrag { -webkit-app-region: no-drag; }
  .pill {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 2px 8px;
    border-radius: 999px;
    background: rgba(255,255,255,0.08);
    font-size: 11px;
    font-weight: 500;
    white-space: nowrap;
    max-width: 150px;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .dot {
    width: 7px;
    height: 7px;
    border-radius: 999px;
    background: #22c55e;
    flex-shrink: 0;
  }
  .dot.agent { background: #38bdf8; }
  .dot.takeover { background: #f59e0b; }
  .title {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: #cbd5e1;
  }
  form#nav {
    display: flex;
    align-items: center;
    gap: 4px;
    flex: 1;
    min-width: 0;
  }
  input#url {
    flex: 1;
    min-width: 0;
    height: 28px;
    border-radius: 8px;
    border: 1px solid rgba(255,255,255,0.14);
    background: rgba(0,0,0,0.35);
    color: #f8fafc;
    padding: 0 10px;
    font-size: 12px;
    outline: none;
  }
  input#url:focus { border-color: #60a5fa; }
  button {
    height: 26px;
    padding: 0 8px;
    border-radius: 7px;
    border: 1px solid rgba(255,255,255,0.14);
    background: rgba(255,255,255,0.06);
    color: #f1f5f9;
    font-size: 11px;
    font-weight: 500;
    cursor: pointer;
    white-space: nowrap;
  }
  button:hover { background: rgba(255,255,255,0.14); }
  button:disabled { opacity: 0.4; cursor: default; }
  button.primary { background: #2563eb; border-color: #3b82f6; color: #fff; }
  button.warn { background: rgba(245, 158, 11, 0.2); border-color: rgba(245, 158, 11, 0.5); color: #fcd34d; }
</style>
</head>
<body>
  <div id="bar">
    ${
      isPip
        ? `
      <span class="pill"><span id="dot" class="dot"></span><span id="bot">OpenBot</span></span>
      <span id="title" class="title">${escapeHtml(labels.browser)}</span>
      <button id="takeover" class="nodrag" type="button">${escapeHtml(labels.takeOver)}</button>
      <button id="handback" class="nodrag primary" type="button" style="display:none">${escapeHtml(labels.handBack)}</button>
      <button id="popout" class="nodrag" type="button" title="${escapeHtml(labels.openWindowTitle)}">${escapeHtml(labels.window)}</button>
      <button id="dock" class="nodrag" type="button" title="${escapeHtml(labels.returnToDockTitle)}">${escapeHtml(labels.dock)}</button>
      <button id="close" class="nodrag" type="button" title="${escapeHtml(labels.close)}">✕</button>
    `
        : `
      <button id="back" type="button" title="${escapeHtml(labels.back)}">←</button>
      <button id="forward" type="button" title="${escapeHtml(labels.forward)}">→</button>
      <button id="reload" type="button" title="${escapeHtml(labels.reload)}">↻</button>
      <form id="nav">
        <input id="url" type="text" placeholder="${escapeHtml(labels.enterUrlPlaceholder)}" autocomplete="off" spellcheck="false" />
      </form>
      <span class="pill"><span id="dot" class="dot"></span><span id="bot">OpenBot</span></span>
      <button id="takeover" type="button">${escapeHtml(labels.takeOver)}</button>
      <button id="handback" class="primary" type="button" style="display:none">${escapeHtml(labels.handBack)}</button>
      <button id="pip" type="button" title="${escapeHtml(labels.pipTitle)}">${escapeHtml(labels.pip)}</button>
      <button id="dock" type="button" title="${escapeHtml(labels.returnToDockTitle)}">${escapeHtml(labels.dock)}</button>
    `
    }
  </div>
  <script>
    const bridge = window.__openbotBrowserBridge;
    function emit(action, value) {
      bridge?.sendChromeAction(action, value);
    }
    const $ = (id) => document.getElementById(id);
    $("takeover")?.addEventListener("click", () => emit("takeover"));
    $("handback")?.addEventListener("click", () => emit("handback"));
    $("dock")?.addEventListener("click", () => emit("dock"));
    $("close")?.addEventListener("click", () => emit("close"));
    $("popout")?.addEventListener("click", () => emit("window"));
    $("pip")?.addEventListener("click", () => emit("pip"));
    $("back")?.addEventListener("click", () => emit("back"));
    $("forward")?.addEventListener("click", () => emit("forward"));
    $("reload")?.addEventListener("click", () => emit("reload"));
    $("nav")?.addEventListener("submit", (e) => {
      e.preventDefault();
      const input = $("url");
      if (input && input.value.trim()) emit("navigate", input.value.trim());
    });
    function applyState(state) {
      if (!state || typeof state !== "object") return;
      const bot = $("bot");
      if (bot) bot.textContent = state.botName || state.profileName || ${JSON.stringify(labels.openbotBrowser)};
      const dot = $("dot");
      if (dot) {
        dot.className = "dot" + (state.takeoverActive ? " takeover" : state.controller === "agent" ? " agent" : "");
      }
      const title = $("title");
      if (title) title.textContent = state.title || state.url || ${JSON.stringify(labels.browser)};
      const urlInput = $("url");
      if (urlInput && document.activeElement !== urlInput && typeof state.url === "string") {
        urlInput.value = state.url;
      }
      const back = $("back");
      if (back) back.disabled = !state.canGoBack;
      const forward = $("forward");
      if (forward) forward.disabled = !state.canGoForward;
      const takeoverBtn = $("takeover");
      const handbackBtn = $("handback");
      if (takeoverBtn && handbackBtn) {
        if (state.takeoverActive || state.controller === "human") {
          takeoverBtn.style.display = "none";
          handbackBtn.style.display = "inline-block";
        } else {
          takeoverBtn.style.display = "inline-block";
          handbackBtn.style.display = "none";
        }
      }
    }
    bridge?.onChromeState(applyState);
  </script>
</body>
</html>`;
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
}

function buildEmptyPageDataUrl(title: string): string {
  const html = `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<meta name="color-scheme" content="dark" />
<style>
  html, body {
    margin: 0; width: 100%; height: 100%;
    display: grid; place-items: center;
    background: #0f1114; color: #94a3b8;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    font-size: 13px;
  }
</style>
</head>
<body><div>${escapeHtml(title)}</div></body>
</html>`;
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
}

const managedBrowserWindows = new WeakSet<Electron.BrowserWindow>();

export function isOpenBotBrowserWindow(window: Electron.BrowserWindow): boolean {
  return managedBrowserWindows.has(window);
}

interface ManagedBrowserSurface {
  readonly mode: "pip" | "window";
  readonly window: Electron.BrowserWindow;
  contentView: Electron.WebContentsView;
  partition: string;
  cleanupLegacyCookieSync: (() => void) | null;
}

class OpenBotBrowserWindowController {
  #mainWindow: Electron.BrowserWindow | null = null;
  #platform: NodeJS.Platform = "darwin";
  #preloadPath: string | null = null;
  #pagePreloadPath: string | null = null;
  #resolvePreviewPartition:
    | ((profileId: string | null, environmentId?: string | null) => string | null)
    | null = null;
  #onEvent: ((event: OpenBotBrowserWindowEvent) => void) | null = null;
  #pip: ManagedBrowserSurface | null = null;
  #detached: ManagedBrowserSurface | null = null;
  #pipBounds: OpenBotBrowserBounds | null = null;
  #windowBounds: OpenBotBrowserBounds | null = null;
  #boundsStatePath: string | null = null;
  #persistTimer: ReturnType<typeof setTimeout> | null = null;
  #state: OpenBotBrowserWindowState = {
    pipOpen: false,
    windowOpen: false,
    environmentId: null,
    tabId: null,
    botId: null,
    botName: null,
    profileId: null,
    profileName: null,
    url: null,
    title: null,
    controller: "none",
    takeoverActive: false,
    canGoBack: false,
    canGoForward: false,
    loading: false,
    pipBounds: null,
    windowBounds: null,
  };

  configurePreload(preloadPath: string): void {
    this.#preloadPath = preloadPath;
  }

  configurePagePreload(pagePreloadPath: string): void {
    this.#pagePreloadPath = pagePreloadPath;
  }

  configurePreviewPartitionResolver(
    resolver: ((profileId: string | null, environmentId?: string | null) => string | null) | null,
  ): void {
    this.#resolvePreviewPartition = resolver;
  }

  #resolvePartition(profileId: string | null, environmentId: string | null): string {
    const livePreviewPartition = this.#resolvePreviewPartition?.(profileId, environmentId) ?? null;
    if (livePreviewPartition && livePreviewPartition.trim().length > 0) {
      return livePreviewPartition;
    }
    return partitionForBrowserProfile(profileId);
  }

  configurePersistence(stateDir: string): void {
    const nextPath = NodePath.join(stateDir, BROWSER_BOUNDS_STATE_FILE);
    if (this.#boundsStatePath === nextPath) return;
    this.#boundsStatePath = nextPath;
    try {
      const raw = NodeFS.readFileSync(nextPath, "utf8");
      const persisted = decodePersistedBrowserWindowBounds(raw);
      if (persisted.pipBounds && !this.#pipBounds) {
        this.#pipBounds = persisted.pipBounds;
      }
      if (persisted.windowBounds && !this.#windowBounds) {
        this.#windowBounds = persisted.windowBounds;
      }
      this.#state = {
        ...this.#state,
        pipBounds: this.#pipBounds,
        windowBounds: this.#windowBounds,
      };
    } catch {
      // No saved bounds yet or unreadable file; start fresh.
    }
  }

  #schedulePersistBounds(): void {
    if (!this.#boundsStatePath) return;
    if (this.#persistTimer !== null) {
      clearTimeout(this.#persistTimer);
    }
    // oxlint-disable-next-line effecttsgo/global-timers -- Debounce window move/resize persistence.
    this.#persistTimer = setTimeout(() => {
      this.#persistTimer = null;
      this.#flushPersistBounds();
    }, BOUNDS_PERSIST_DEBOUNCE_MS);
    this.#persistTimer.unref?.();
  }

  #flushPersistBounds(): void {
    if (this.#persistTimer !== null) {
      clearTimeout(this.#persistTimer);
      this.#persistTimer = null;
    }
    const targetPath = this.#boundsStatePath;
    if (!targetPath) return;
    const payload = `${JSON.stringify({
      version: 1,
      pipBounds: this.#pipBounds,
      windowBounds: this.#windowBounds,
    })}\n`;
    void NodeFSP.mkdir(NodePath.dirname(targetPath), { recursive: true })
      .then(() => NodeFSP.writeFile(targetPath, payload, "utf8"))
      .catch(() => undefined);
  }

  attachMainWindow(
    mainWindow: Electron.BrowserWindow | null,
    platform: NodeJS.Platform,
    onEvent: (event: OpenBotBrowserWindowEvent) => void,
  ): void {
    this.#platform = platform;
    this.#onEvent = onEvent;
    if (mainWindow && !mainWindow.isDestroyed() && this.#mainWindow !== mainWindow) {
      this.#mainWindow = mainWindow;
      mainWindow.once("closed", () => {
        if (this.#mainWindow === mainWindow) {
          this.#mainWindow = null;
          this.dispose();
        }
      });
    }
  }

  getState(): OpenBotBrowserWindowState {
    return this.#state;
  }

  openPip(descriptor: OpenBotBrowserSessionDescriptor): OpenBotBrowserWindowState {
    this.#applyDescriptor(descriptor);
    const existing = this.#pip;
    const partition = this.#resolvePartition(this.#state.profileId, this.#state.environmentId);

    if (existing && !existing.window.isDestroyed()) {
      if (existing.partition !== partition) {
        this.closePip(false);
      } else {
        this.#syncSurfaceUrl(existing, this.#state.url);
        this.#syncChrome(existing);
        existing.window.showInactive();
        existing.window.moveTop();
        this.#emitState();
        return this.#state;
      }
    }

    const workAreas = Electron.screen.getAllDisplays().map((display) => display.workArea);
    const mainBounds =
      this.#mainWindow && !this.#mainWindow.isDestroyed()
        ? this.#mainWindow.getBounds()
        : (workAreas[0] ?? { x: 0, y: 0, width: 1280, height: 800 });
    const bounds = constrainBrowserPictureInPictureBounds(
      descriptor.bounds ?? this.#pipBounds ?? undefined,
      mainBounds,
      workAreas,
    );

    const isMac = this.#platform === "darwin";
    const win = createNonGlassWindow(
      () =>
        new Electron.BrowserWindow({
          ...bounds,
          minWidth: BROWSER_PIP_MIN_WIDTH,
          minHeight: BROWSER_PIP_MIN_HEIGHT,
          frame: false,
          show: false,
          resizable: true,
          fullscreenable: false,
          maximizable: false,
          skipTaskbar: true,
          alwaysOnTop: true,
          backgroundColor: DARK_WINDOW_BG,
          title: this.#state.botName
            ? `${this.#state.botName} · Browser PiP`
            : "OpenBot Browser PiP",
          ...(isMac ? { type: "panel" as const } : {}),
          webPreferences: {
            ...(this.#preloadPath ? { preload: this.#preloadPath } : {}),
            contextIsolation: true,
            sandbox: true,
            nodeIntegration: false,
            webSecurity: true,
          },
        }),
    );
    managedBrowserWindows.add(win);
    win.setAlwaysOnTop(true, isMac ? "floating" : "normal");
    if (isMac) {
      win.setVisibleOnAllWorkspaces(true, {
        visibleOnFullScreen: true,
        skipTransformProcessType: true,
      });
      hidePanelFromWindowSwitchers(win);
      keepPanelThroughAppHide(win);
      keepPanelStationary(win);
    }

    const surface = this.#mountSurface("pip", win, partition, PIP_CHROME_HEIGHT);
    this.#pip = surface;
    this.#pipBounds = bounds;
    this.#state = { ...this.#state, pipOpen: true, pipBounds: bounds };
    this.#schedulePersistBounds();
    this.#syncBackgroundThrottling();

    win.on("move", () => {
      if (win.isDestroyed()) return;
      this.#pipBounds = win.getBounds();
      this.#state = { ...this.#state, pipBounds: this.#pipBounds };
      this.#schedulePersistBounds();
    });
    win.on("resize", () => {
      if (win.isDestroyed()) return;
      this.#pipBounds = win.getBounds();
      this.#state = { ...this.#state, pipBounds: this.#pipBounds };
      this.#schedulePersistBounds();
      this.#layoutContentView(surface, PIP_CHROME_HEIGHT);
    });
    win.once("closed", () => {
      this.#flushPersistBounds();
      if (this.#pip !== surface) return;
      this.#pip = null;
      this.#state = { ...this.#state, pipOpen: false };
      this.#syncBackgroundThrottling();
      this.#emit({ type: "closed", source: "pip", tabId: this.#state.tabId });
      this.#emitState();
    });

    win.showInactive();
    win.moveTop();
    this.#emitState();
    return this.#state;
  }

  dockPip(): OpenBotBrowserWindowState {
    const tabId = this.#state.tabId;
    this.closePip(false);
    this.#revealMainWindow();
    this.#emit({ type: "dock", source: "pip", tabId });
    this.#emitState();
    return this.#state;
  }

  closePip(emitClosed = true): OpenBotBrowserWindowState {
    const surface = this.#pip;
    this.#pip = null;
    if (surface && !surface.window.isDestroyed()) {
      surface.window.destroy();
    }
    this.#state = { ...this.#state, pipOpen: false };
    this.#syncBackgroundThrottling();
    if (emitClosed) {
      this.#emit({ type: "closed", source: "pip", tabId: this.#state.tabId });
    }
    this.#emitState();
    return this.#state;
  }

  openDetachedWindow(descriptor: OpenBotBrowserSessionDescriptor): OpenBotBrowserWindowState {
    this.#applyDescriptor(descriptor);
    const existing = this.#detached;
    const partition = this.#resolvePartition(this.#state.profileId, this.#state.environmentId);

    if (existing && !existing.window.isDestroyed()) {
      if (existing.partition !== partition) {
        this.closeDetachedWindow(false);
      } else {
        this.#syncSurfaceUrl(existing, this.#state.url);
        this.#syncChrome(existing);
        if (existing.window.isMinimized()) existing.window.restore();
        existing.window.show();
        existing.window.focus();
        this.#emitState();
        return this.#state;
      }
    }

    const workAreas = Electron.screen.getAllDisplays().map((display) => display.workArea);
    const mainBounds =
      this.#mainWindow && !this.#mainWindow.isDestroyed()
        ? this.#mainWindow.getBounds()
        : (workAreas[0] ?? { x: 0, y: 0, width: 1280, height: 800 });
    const bounds = detachedBrowserWindowBounds(
      descriptor.bounds ?? this.#windowBounds ?? undefined,
      mainBounds,
      workAreas,
    );

    const win = createNonGlassWindow(
      () =>
        new Electron.BrowserWindow({
          ...bounds,
          minWidth: DETACHED_BROWSER_MIN_WIDTH,
          minHeight: DETACHED_BROWSER_MIN_HEIGHT,
          show: false,
          backgroundColor: DARK_WINDOW_BG,
          autoHideMenuBar: true,
          title: this.#state.botName
            ? `${this.#state.botName} · OpenBot Browser`
            : this.#state.profileName
              ? `${this.#state.profileName} · OpenBot Browser`
              : "OpenBot Browser",
          webPreferences: {
            ...(this.#preloadPath ? { preload: this.#preloadPath } : {}),
            contextIsolation: true,
            sandbox: true,
            nodeIntegration: false,
            webSecurity: true,
          },
        }),
    );
    managedBrowserWindows.add(win);

    const surface = this.#mountSurface("window", win, partition, WINDOW_CHROME_HEIGHT);
    this.#detached = surface;
    this.#windowBounds = bounds;
    this.#state = { ...this.#state, windowOpen: true, windowBounds: bounds };
    this.#schedulePersistBounds();
    this.#syncBackgroundThrottling();

    win.on("move", () => {
      if (win.isDestroyed()) return;
      this.#windowBounds = win.getNormalBounds();
      this.#state = { ...this.#state, windowBounds: this.#windowBounds };
      this.#schedulePersistBounds();
    });
    win.on("resize", () => {
      if (win.isDestroyed()) return;
      this.#windowBounds = win.getNormalBounds();
      this.#state = { ...this.#state, windowBounds: this.#windowBounds };
      this.#schedulePersistBounds();
      this.#layoutContentView(surface, WINDOW_CHROME_HEIGHT);
    });
    win.once("closed", () => {
      this.#flushPersistBounds();
      if (this.#detached !== surface) return;
      this.#detached = null;
      this.#state = { ...this.#state, windowOpen: false };
      this.#syncBackgroundThrottling();
      this.#emit({ type: "closed", source: "window", tabId: this.#state.tabId });
      this.#emitState();
    });

    win.show();
    win.focus();
    this.#emitState();
    return this.#state;
  }

  focusDetachedWindow(): boolean {
    const surface = this.#detached;
    if (!surface || surface.window.isDestroyed()) return false;
    if (surface.window.isMinimized()) surface.window.restore();
    surface.window.show();
    surface.window.focus();
    return true;
  }

  closeDetachedWindow(emitClosed = true): OpenBotBrowserWindowState {
    const surface = this.#detached;
    this.#detached = null;
    if (surface && !surface.window.isDestroyed()) {
      surface.window.destroy();
    }
    this.#state = { ...this.#state, windowOpen: false };
    this.#syncBackgroundThrottling();
    if (emitClosed) {
      this.#emit({ type: "closed", source: "window", tabId: this.#state.tabId });
    }
    this.#emitState();
    return this.#state;
  }

  navigate(rawUrl: string): OpenBotBrowserWindowState {
    const normalized = normalizeBrowserNavigationUrl(rawUrl);
    if (!normalized) return this.#state;
    this.#state = { ...this.#state, url: normalized };
    if (this.#pip && !this.#pip.window.isDestroyed()) {
      this.#syncSurfaceUrl(this.#pip, normalized);
      this.#syncChrome(this.#pip);
    }
    if (this.#detached && !this.#detached.window.isDestroyed()) {
      this.#syncSurfaceUrl(this.#detached, normalized);
      this.#syncChrome(this.#detached);
    }
    this.#emitState();
    return this.#state;
  }

  updateSessionState(descriptor: OpenBotBrowserSessionDescriptor): OpenBotBrowserWindowState {
    const previousUrl = this.#state.url;
    const changed = this.#applyDescriptor(descriptor);
    const nextPartition = this.#resolvePartition(this.#state.profileId, this.#state.environmentId);
    const pipPartitionChanged =
      this.#pip !== null &&
      !this.#pip.window.isDestroyed() &&
      this.#pip.partition !== nextPartition;
    const detachedPartitionChanged =
      this.#detached !== null &&
      !this.#detached.window.isDestroyed() &&
      this.#detached.partition !== nextPartition;

    if (!changed && !pipPartitionChanged && !detachedPartitionChanged) {
      return this.#state;
    }
    if (this.#pip && !this.#pip.window.isDestroyed()) {
      if (this.#pip.partition !== nextPartition) {
        this.#switchSurfacePartition(this.#pip, nextPartition, PIP_CHROME_HEIGHT);
      } else if (this.#state.url && this.#state.url !== previousUrl) {
        this.#syncSurfaceUrl(this.#pip, this.#state.url);
      }
      this.#syncChrome(this.#pip);
    }
    if (this.#detached && !this.#detached.window.isDestroyed()) {
      if (this.#detached.partition !== nextPartition) {
        this.#switchSurfacePartition(this.#detached, nextPartition, WINDOW_CHROME_HEIGHT);
      } else if (this.#state.url && this.#state.url !== previousUrl) {
        this.#syncSurfaceUrl(this.#detached, this.#state.url);
      }
      this.#syncChrome(this.#detached);
    }
    this.#emitState();
    return this.#state;
  }

  dispose(): void {
    this.#flushPersistBounds();
    this.closePip(false);
    this.closeDetachedWindow(false);
  }

  #applyDescriptor(descriptor: OpenBotBrowserSessionDescriptor): boolean {
    const normalizedUrl =
      descriptor.url !== undefined ? normalizeBrowserNavigationUrl(descriptor.url) : undefined;
    const nextEnvironmentId =
      descriptor.environmentId !== undefined ? descriptor.environmentId : this.#state.environmentId;
    const nextTabId = descriptor.tabId !== undefined ? descriptor.tabId : this.#state.tabId;
    const nextBotId = descriptor.botId !== undefined ? descriptor.botId : this.#state.botId;
    const nextBotName = descriptor.botName !== undefined ? descriptor.botName : this.#state.botName;
    const nextProfileId =
      descriptor.profileId !== undefined ? descriptor.profileId : this.#state.profileId;
    const nextProfileName =
      descriptor.profileName !== undefined ? descriptor.profileName : this.#state.profileName;
    const nextUrl = normalizedUrl !== undefined ? normalizedUrl : this.#state.url;
    const nextTitle = descriptor.title !== undefined ? descriptor.title : this.#state.title;
    const nextController =
      descriptor.controller !== undefined ? descriptor.controller : this.#state.controller;
    const nextTakeoverActive =
      descriptor.takeoverActive !== undefined
        ? descriptor.takeoverActive
        : this.#state.takeoverActive;

    const changed =
      nextEnvironmentId !== this.#state.environmentId ||
      nextTabId !== this.#state.tabId ||
      nextBotId !== this.#state.botId ||
      nextBotName !== this.#state.botName ||
      nextProfileId !== this.#state.profileId ||
      nextProfileName !== this.#state.profileName ||
      nextUrl !== this.#state.url ||
      nextTitle !== this.#state.title ||
      nextController !== this.#state.controller ||
      nextTakeoverActive !== this.#state.takeoverActive;

    if (!changed) {
      return false;
    }

    this.#state = {
      ...this.#state,
      environmentId: nextEnvironmentId,
      tabId: nextTabId,
      botId: nextBotId,
      botName: nextBotName,
      profileId: nextProfileId,
      profileName: nextProfileName,
      url: nextUrl,
      title: nextTitle,
      controller: nextController,
      takeoverActive: nextTakeoverActive,
    };
    return true;
  }

  #createContentView(
    mode: "pip" | "window",
    window: Electron.BrowserWindow,
    partition: string,
    getSurface: () => ManagedBrowserSurface,
  ): {
    readonly contentView: Electron.WebContentsView;
    readonly cleanupLegacyCookieSync: (() => void) | null;
  } {
    const dedicatedPartition = isOpenBotDedicatedBrowserPartition(partition);
    if (dedicatedPartition && typeof Electron.session?.fromPartition === "function") {
      installOpenBotBrowserSessionPermissions(Electron.session.fromPartition(partition));
    }
    const contentView = new Electron.WebContentsView({
      webPreferences: {
        partition,
        ...(this.#pagePreloadPath ? { preload: this.#pagePreloadPath } : {}),
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        webSecurity: true,
      },
    });
    window.contentView.addChildView(contentView);

    const wc = contentView.webContents;
    if (dedicatedPartition && wc.session) {
      installOpenBotBrowserSessionPermissions(wc.session);
    }
    wc.setWindowOpenHandler(({ url }) => {
      const safe = normalizeBrowserNavigationUrl(url);
      if (safe) void wc.loadURL(safe).catch(() => undefined);
      return { action: "deny" };
    });
    wc.on("will-navigate", (event, targetUrl) => {
      if (!normalizeBrowserNavigationUrl(targetUrl)) {
        event.preventDefault();
      }
    });
    if (!this.#pagePreloadPath) {
      wc.on("dom-ready", () => {
        if (!wc.isDestroyed()) {
          void wc
            .executeJavaScript(BROWSER_PAGE_GUARDS_FALLBACK_SCRIPT, true)
            .catch(() => undefined);
        }
      });
    }

    let cleanupLegacyCookieSync: (() => void) | null = null;
    const legacyProfilePartition = partitionForBrowserProfile(this.#state.profileId);
    if (
      legacyProfilePartition !== partition &&
      this.#state.profileId !== "incognito" &&
      !partition.startsWith("t3code-preview-ephemeral-")
    ) {
      void syncBrowserPartitionCookies(legacyProfilePartition, partition);
      const onCloseSync = () => {
        void syncBrowserPartitionCookies(partition, legacyProfilePartition);
      };
      window.once("closed", onCloseSync);
      cleanupLegacyCookieSync = () => {
        if (!window.isDestroyed()) {
          window.removeListener("closed", onCloseSync);
        }
      };
    }

    const syncFromContent = () => {
      const surface = getSurface();
      if (surface.contentView !== contentView || wc.isDestroyed()) return;
      const currentUrl = wc.getURL();
      const safeUrl = normalizeBrowserNavigationUrl(currentUrl);
      const currentTitle = wc.getTitle().trim();
      this.#state = {
        ...this.#state,
        ...(safeUrl ? { url: safeUrl } : {}),
        ...(currentTitle ? { title: currentTitle } : {}),
        canGoBack: wc.navigationHistory.canGoBack(),
        canGoForward: wc.navigationHistory.canGoForward(),
        loading: wc.isLoading(),
      };
      if (!window.isDestroyed() && currentTitle) {
        window.setTitle(
          this.#state.botName ? `${currentTitle} · ${this.#state.botName}` : currentTitle,
        );
      }
      this.#syncChrome(surface);
      this.#emitState();
    };

    wc.on("did-start-loading", syncFromContent);
    wc.on("did-stop-loading", syncFromContent);
    wc.on("did-navigate", (_event, url) => {
      const surface = getSurface();
      if (surface.contentView !== contentView) return;
      syncFromContent();
      const safeUrl = normalizeBrowserNavigationUrl(url);
      if (safeUrl) {
        this.#emit({ type: "navigate", source: mode, url: safeUrl, tabId: this.#state.tabId });
      }
    });
    wc.on("did-navigate-in-page", syncFromContent);
    wc.on("page-title-updated", syncFromContent);

    return { contentView, cleanupLegacyCookieSync };
  }

  #switchSurfacePartition(
    surface: ManagedBrowserSurface,
    nextPartition: string,
    chromeHeight: number,
  ): void {
    if (surface.window.isDestroyed() || surface.partition === nextPartition) return;
    const previousView = surface.contentView;
    surface.cleanupLegacyCookieSync?.();
    surface.cleanupLegacyCookieSync = null;

    const { contentView, cleanupLegacyCookieSync } = this.#createContentView(
      surface.mode,
      surface.window,
      nextPartition,
      () => surface,
    );
    surface.contentView = contentView;
    surface.partition = nextPartition;
    surface.cleanupLegacyCookieSync = cleanupLegacyCookieSync;

    try {
      surface.window.contentView.removeChildView(previousView);
    } catch {
      // Ignore if already removed.
    }
    try {
      if (!previousView.webContents.isDestroyed()) {
        previousView.webContents.close();
      }
    } catch {
      // Ignore cleanup errors on disposed WebContentsView.
    }

    this.#layoutContentView(surface, chromeHeight);
    this.#syncSurfaceUrl(surface, this.#state.url);
  }

  #mountSurface(
    mode: "pip" | "window",
    window: Electron.BrowserWindow,
    partition: string,
    chromeHeight: number,
  ): ManagedBrowserSurface {
    let surface!: ManagedBrowserSurface;
    const { contentView, cleanupLegacyCookieSync } = this.#createContentView(
      mode,
      window,
      partition,
      () => surface,
    );
    surface = { mode, window, contentView, partition, cleanupLegacyCookieSync };
    this.#layoutContentView(surface, chromeHeight);

    window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    window.webContents.on("will-navigate", (event) => event.preventDefault());

    const onChromeAction = (event: Electron.IpcMainEvent, payload: unknown) => {
      if (
        event.sender !== window.webContents ||
        event.senderFrame !== window.webContents.mainFrame ||
        typeof payload !== "object" ||
        payload === null
      ) {
        return;
      }
      const record = payload as { action?: unknown; value?: unknown };
      if (typeof record.action !== "string") return;
      this.#handleChromeAction(
        surface,
        record.action,
        typeof record.value === "string" ? record.value : null,
      );
    };
    Electron.ipcMain.on(OPENBOT_BROWSER_CHROME_ACTION_CHANNEL, onChromeAction);
    window.once("closed", () => {
      Electron.ipcMain.removeListener(OPENBOT_BROWSER_CHROME_ACTION_CHANNEL, onChromeAction);
    });
    window.webContents.on("did-finish-load", () => {
      this.#syncChrome(surface);
    });

    void window.loadURL(buildChromeHtml(mode)).catch(() => undefined);
    this.#syncSurfaceUrl(surface, this.#state.url);
    return surface;
  }

  #layoutContentView(surface: ManagedBrowserSurface, chromeHeight: number): void {
    if (surface.window.isDestroyed() || surface.contentView.webContents.isDestroyed()) return;
    const { width, height } = surface.window.getContentBounds();
    surface.contentView.setBounds({
      x: 0,
      y: chromeHeight,
      width: Math.max(0, width),
      height: Math.max(0, height - chromeHeight),
    });
  }

  #syncSurfaceUrl(surface: ManagedBrowserSurface, url: string | null): void {
    const wc = surface.contentView.webContents;
    if (wc.isDestroyed()) return;
    if (url) {
      if (wc.getURL() !== url) {
        void wc.loadURL(url).catch(() => undefined);
      }
    } else if (!wc.getURL()) {
      const botName = this.#state.botName;
      const label = botName
        ? m(msg`Ready for ${{ botName }}`)
        : m(msg("Enter a URL above or start a browser task"));
      void wc.loadURL(buildEmptyPageDataUrl(label)).catch(() => undefined);
    }
  }

  #syncChrome(surface: ManagedBrowserSurface): void {
    if (surface.window.isDestroyed() || surface.window.webContents.isDestroyed()) return;
    surface.window.webContents.send(OPENBOT_BROWSER_CHROME_STATE_CHANNEL, {
      botName: this.#state.botName,
      profileName: this.#state.profileName,
      url: this.#state.url,
      title: this.#state.title,
      controller: this.#state.controller,
      takeoverActive: this.#state.takeoverActive,
      canGoBack: this.#state.canGoBack,
      canGoForward: this.#state.canGoForward,
    });
  }

  #handleChromeAction(surface: ManagedBrowserSurface, action: string, value: string | null): void {
    const wc = surface.contentView.webContents;

    switch (action) {
      case "takeover":
        this.#state = { ...this.#state, controller: "human" };
        this.#syncChrome(surface);
        this.#emit({ type: "takeover", source: surface.mode, tabId: this.#state.tabId });
        this.#emitState();
        return;
      case "handback":
        this.#state = { ...this.#state, controller: "agent", takeoverActive: false };
        this.#syncChrome(surface);
        this.#emit({ type: "handback", source: surface.mode, tabId: this.#state.tabId });
        this.#emitState();
        return;
      case "dock":
        if (surface.mode === "pip") {
          this.dockPip();
        } else {
          const tabId = this.#state.tabId;
          this.closeDetachedWindow(false);
          this.#revealMainWindow();
          this.#emit({ type: "dock", source: "window", tabId });
          this.#emitState();
        }
        return;
      case "close":
        if (surface.mode === "pip") this.closePip(true);
        else this.closeDetachedWindow(true);
        return;
      case "window":
        this.closePip(false);
        this.openDetachedWindow({});
        return;
      case "pip":
        this.closeDetachedWindow(false);
        this.openPip({});
        return;
      case "back":
        if (!wc.isDestroyed() && wc.navigationHistory.canGoBack()) {
          wc.navigationHistory.goBack();
        }
        return;
      case "forward":
        if (!wc.isDestroyed() && wc.navigationHistory.canGoForward()) {
          wc.navigationHistory.goForward();
        }
        return;
      case "reload":
        if (!wc.isDestroyed()) {
          if (wc.isLoading()) wc.stop();
          else wc.reload();
        }
        return;
      case "navigate":
        if (value) {
          const normalized = normalizeBrowserNavigationUrl(value);
          if (normalized) {
            this.navigate(normalized);
            this.#emit({
              type: "navigate",
              source: surface.mode,
              url: normalized,
              tabId: this.#state.tabId,
            });
          }
        }
        return;
    }
  }

  #syncBackgroundThrottling(): void {
    const main = this.#mainWindow;
    if (!main || main.isDestroyed() || main.webContents.isDestroyed()) return;
    holdBackgroundThrottlingOff(
      main.webContents,
      "openbot-browser-window",
      this.#pip !== null || this.#detached !== null,
    );
  }

  #revealMainWindow(): void {
    const main = this.#mainWindow;
    if (!main || main.isDestroyed()) return;
    if (main.isMinimized()) main.restore();
    main.show();
    main.focus();
  }

  #emitState(): void {
    this.#emit({ type: "state", state: this.#state });
  }

  #emit(event: OpenBotBrowserWindowEvent): void {
    this.#onEvent?.(event);
  }
}

const singleton = new OpenBotBrowserWindowController();

export function getOpenBotBrowserWindowController(): OpenBotBrowserWindowController {
  return singleton;
}

export function disposeOpenBotBrowserWindows(): void {
  singleton.dispose();
}
