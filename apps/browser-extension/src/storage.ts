// oxlint-disable effecttsgo/crypto-random-uuid -- Standalone Chrome MV3 extension runs outside the Effect runtime.
import {
  ASK_KINDS,
  type AskKind,
  type BrowserAsk,
  type ClientBrowserCommand,
  type ClientTab,
  isBoolean,
  isDynamicRecord,
  isNumber,
  isString,
} from "./protocol.ts";

export const CONFIG_KEY = "buding.client-browser.config.v1";
export const STATUS_KEY = "buding.client-browser.status.v1";
export const SITES_KEY = "buding.client-browser.sites.v1";
export const ASKS_KEY = "buding.client-browser.asks.v1";
export const SHARING_GROUP_KEY = "buding.client-browser.group.v1";

export const OPENBOT_GROUP_TITLE = "OpenBot";

export type BridgeConnectionState =
  | "disconnected"
  | "connecting"
  | "connected"
  | "paused"
  | "error";

export interface ExtensionConfig {
  readonly serverUrl: string;
  readonly authToken: string;
  readonly sessionId: string;
  readonly sharingEnabled: boolean;
}

export interface ExtensionStatus {
  readonly state: BridgeConnectionState;
  readonly chromeKey: string;
  readonly lastSyncAt: string;
  readonly lastError: string;
  readonly activeCommands: number;
  readonly tabs: readonly ClientTab[];
}

const VALID_ACTIONS = new Set<string>([
  "list_tabs",
  "open",
  "open_tab",
  "navigate",
  "snapshot",
  "screenshot",
  "click",
  "type",
  "press",
  "press_key",
  "scroll",
  "wait_for",
  "close_tab",
  "evaluate",
]);

const VALID_ASK_KINDS = new Set<string>(ASK_KINDS);

const VALID_STATES = new Set<string>([
  "disconnected",
  "connecting",
  "connected",
  "paused",
  "error",
]);

export function normalizeServerUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/u, "");
  if (!trimmed || !URL.canParse(trimmed)) return "";
  const parsed = new URL(trimmed);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return "";
  return parsed.origin + parsed.pathname.replace(/\/+$/u, "");
}

export async function readConfig(): Promise<ExtensionConfig> {
  const stored = (await chrome.storage.local.get(CONFIG_KEY))[CONFIG_KEY];
  const record = isDynamicRecord(stored) ? stored : null;
  let sessionId = record && isString(record.sessionId) ? record.sessionId.trim() : "";
  if (!sessionId) {
    sessionId = `chrome-${crypto.randomUUID()}`;
    await chrome.storage.local.set({
      [CONFIG_KEY]: {
        serverUrl: record && isString(record.serverUrl) ? record.serverUrl : "",
        authToken: record && isString(record.authToken) ? record.authToken : "",
        sessionId,
        sharingEnabled: record && isBoolean(record.sharingEnabled) ? record.sharingEnabled : true,
      },
    });
  }
  return {
    serverUrl: record && isString(record.serverUrl) ? record.serverUrl : "",
    authToken: record && isString(record.authToken) ? record.authToken : "",
    sessionId,
    sharingEnabled: record && isBoolean(record.sharingEnabled) ? record.sharingEnabled : true,
  };
}

export async function writeConfig(patch: Partial<ExtensionConfig>): Promise<ExtensionConfig> {
  const current = await readConfig();
  const next: ExtensionConfig = {
    serverUrl:
      patch.serverUrl !== undefined ? normalizeServerUrl(patch.serverUrl) : current.serverUrl,
    authToken: patch.authToken !== undefined ? patch.authToken.trim() : current.authToken,
    sessionId: patch.sessionId !== undefined ? patch.sessionId.trim() : current.sessionId,
    sharingEnabled:
      patch.sharingEnabled !== undefined ? patch.sharingEnabled : current.sharingEnabled,
  };
  await chrome.storage.local.set({
    [CONFIG_KEY]: {
      serverUrl: next.serverUrl,
      authToken: next.authToken,
      sessionId: next.sessionId,
      sharingEnabled: next.sharingEnabled,
    },
  });
  return next;
}

export async function readStatus(): Promise<ExtensionStatus> {
  const stored = (await chrome.storage.local.get(STATUS_KEY))[STATUS_KEY];
  if (!isDynamicRecord(stored)) {
    return {
      state: "disconnected",
      chromeKey: "",
      lastSyncAt: "",
      lastError: "",
      activeCommands: 0,
      tabs: [],
    };
  }
  const tabs: ClientTab[] = Array.isArray(stored.tabs)
    ? stored.tabs.flatMap((entry): ClientTab[] => {
        if (!isDynamicRecord(entry)) return [];
        if (!isString(entry.id) || !isString(entry.url) || !isString(entry.title)) return [];
        return [
          {
            id: entry.id,
            url: entry.url,
            title: entry.title,
            ...(isBoolean(entry.active) ? { active: entry.active } : {}),
            ...(isNumber(entry.windowId) ? { windowId: entry.windowId } : {}),
          },
        ];
      })
    : [];
  const state =
    isString(stored.state) && VALID_STATES.has(stored.state)
      ? (stored.state as BridgeConnectionState)
      : "disconnected";
  return {
    state,
    chromeKey: isString(stored.chromeKey) ? stored.chromeKey : "",
    lastSyncAt: isString(stored.lastSyncAt) ? stored.lastSyncAt : "",
    lastError: isString(stored.lastError) ? stored.lastError : "",
    activeCommands: isNumber(stored.activeCommands) ? stored.activeCommands : 0,
    tabs,
  };
}

export async function writeStatus(patch: Partial<ExtensionStatus>): Promise<ExtensionStatus> {
  const current = await readStatus();
  const next: ExtensionStatus = {
    state: patch.state ?? current.state,
    chromeKey: patch.chromeKey ?? current.chromeKey,
    lastSyncAt: patch.lastSyncAt ?? current.lastSyncAt,
    lastError: patch.lastError ?? current.lastError,
    activeCommands: patch.activeCommands ?? current.activeCommands,
    tabs: patch.tabs ?? current.tabs,
  };
  await chrome.storage.local.set({
    [STATUS_KEY]: {
      state: next.state,
      chromeKey: next.chromeKey,
      lastSyncAt: next.lastSyncAt,
      lastError: next.lastError,
      activeCommands: next.activeCommands,
      tabs: next.tabs.map((tab) => ({
        id: tab.id,
        url: tab.url,
        title: tab.title,
        ...(tab.active !== undefined ? { active: tab.active } : {}),
        ...(tab.windowId !== undefined ? { windowId: tab.windowId } : {}),
      })),
    },
  });
  return next;
}

export async function readAllowedSites(): Promise<string[]> {
  const stored = (await chrome.storage.local.get(SITES_KEY))[SITES_KEY];
  if (!isDynamicRecord(stored)) return [];
  return Object.entries(stored).flatMap(([origin, grant]) => (grant === "always" ? [origin] : []));
}

export async function addAllowedSite(origin: string): Promise<void> {
  const stored = (await chrome.storage.local.get(SITES_KEY))[SITES_KEY];
  const next: Record<string, string> = {};
  if (isDynamicRecord(stored)) {
    for (const [key, value] of Object.entries(stored)) {
      if (value === "always") next[key] = "always";
    }
  }
  next[origin] = "always";
  await chrome.storage.local.set({ [SITES_KEY]: next });
}

export async function removeAllowedSite(origin: string): Promise<void> {
  const sites = await readAllowedSites();
  const kept: Record<string, string> = {};
  for (const site of sites) {
    if (site !== origin) kept[site] = "always";
  }
  await chrome.storage.local.set({ [SITES_KEY]: kept });
}

export async function readAsks(): Promise<BrowserAsk[]> {
  const stored = (await chrome.storage.local.get(ASKS_KEY))[ASKS_KEY];
  if (!Array.isArray(stored)) return [];
  return stored.flatMap((entry): BrowserAsk[] => {
    if (!isDynamicRecord(entry)) return [];
    const { id, agentName, site, kind, action, detail } = entry;
    if (!isString(id) || !isString(agentName) || !isString(site) || !isString(detail)) return [];
    if (!isString(kind) || !VALID_ASK_KINDS.has(kind)) return [];
    if (!isString(action) || !VALID_ACTIONS.has(action)) return [];
    return [
      {
        id,
        agentName,
        site,
        kind: kind as AskKind,
        action: action as ClientBrowserCommand["kind"],
        detail,
      },
    ];
  });
}

export async function writeAsks(asks: readonly BrowserAsk[]): Promise<void> {
  if (asks.length === 0) {
    await chrome.storage.local.remove(ASKS_KEY);
    return;
  }
  await chrome.storage.local.set({
    [ASKS_KEY]: asks.map((ask) => ({
      id: ask.id,
      agentName: ask.agentName,
      site: ask.site,
      kind: ask.kind,
      action: ask.action,
      detail: ask.detail,
    })),
  });
}

export async function readSharingGroupId(): Promise<number | null> {
  const stored = (await chrome.storage.local.get(SHARING_GROUP_KEY))[SHARING_GROUP_KEY];
  return isDynamicRecord(stored) && isNumber(stored.groupId) ? stored.groupId : null;
}

export async function writeSharingGroupId(groupId: number | null): Promise<void> {
  await chrome.storage.local.set({ [SHARING_GROUP_KEY]: { groupId } });
}
