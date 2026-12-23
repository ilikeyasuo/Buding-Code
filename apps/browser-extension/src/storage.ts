// oxlint-disable effecttsgo/crypto-random-uuid, effecttsgo/global-date -- Standalone Chrome MV3 extension runs outside the Effect runtime.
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
export const SERVERS_KEY = "buding.client-browser.servers.v1";
export const ACTIVE_SERVER_KEY = "buding.client-browser.active-server.v1";
export const STATUS_KEY = "buding.client-browser.status.v1";
export const SITES_KEY = "buding.client-browser.sites.v1";
export const ASKS_KEY = "buding.client-browser.asks.v1";
export const SHARING_GROUP_KEY = "buding.client-browser.group.v1";
export const X_RULES_KEY = "openbot.x-rules.v1";
export const X_LABELS_KEY = "openbot.x-labels.v1";
export const X_CHATS_KEY = "openbot.x-chats.v1";
export const OPEN_CHAT_KEY = "openbot.open-chat.v1";

export const OPENBOT_GROUP_TITLE = "OpenBot";
const X_CHATS_KEPT = 20;

export interface SavedServer {
  readonly id: string;
  readonly name: string;
  readonly serverUrl: string;
  readonly authToken: string;
  readonly accountLabel: string;
  readonly xAgentId: string;
  readonly addedAt: number;
  readonly lastConnectedAt: number | null;
}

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
  readonly xAgentId: string;
}

export interface XChatTarget {
  readonly agentId: string;
  readonly taskId: string | null;
}

export interface ExtensionStatus {
  readonly state: BridgeConnectionState | (string & {});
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
  "run_script",
]);

const VALID_ASK_KINDS = new Set<string>(ASK_KINDS);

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
        xAgentId: record && isString(record.xAgentId) ? record.xAgentId : "",
      },
    });
  }
  return {
    serverUrl: record && isString(record.serverUrl) ? record.serverUrl : "",
    authToken: record && isString(record.authToken) ? record.authToken : "",
    sessionId,
    sharingEnabled: record && isBoolean(record.sharingEnabled) ? record.sharingEnabled : true,
    xAgentId: record && isString(record.xAgentId) ? record.xAgentId : "",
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
    xAgentId: patch.xAgentId !== undefined ? patch.xAgentId.trim() : current.xAgentId,
  };
  await chrome.storage.local.set({
    [CONFIG_KEY]: {
      serverUrl: next.serverUrl,
      authToken: next.authToken,
      sessionId: next.sessionId,
      sharingEnabled: next.sharingEnabled,
      xAgentId: next.xAgentId,
    },
  });
  return next;
}

export async function readStatus(): Promise<ExtensionStatus> {
  const stored = (await chrome.storage.local.get(STATUS_KEY))[STATUS_KEY];
  if (!isDynamicRecord(stored)) {
    return {
      state: "",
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
  const state = isString(stored.state) ? stored.state : "";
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

function decodeXChatTarget(value: unknown): XChatTarget | null {
  if (!isDynamicRecord(value) || !isString(value.agentId) || !value.agentId.trim()) return null;
  return {
    agentId: value.agentId,
    taskId: isString(value.taskId) && value.taskId.trim() ? value.taskId : null,
  };
}

export async function saveXChat(postId: string, chat: XChatTarget): Promise<void> {
  const stored = (await chrome.storage.local.get(X_CHATS_KEY))[X_CHATS_KEY];
  const existing: Array<{ readonly postId: string; readonly chat: XChatTarget }> = isDynamicRecord(
    stored,
  )
    ? Object.entries(stored).flatMap(([id, entry]) => {
        const parsed = decodeXChatTarget(entry);
        return parsed ? [{ postId: id, chat: parsed }] : [];
      })
    : [];
  const kept = existing.filter((entry) => entry.postId !== postId).slice(-(X_CHATS_KEPT - 1));
  const next: Record<string, { agentId: string; taskId: string | null }> = {};
  for (const entry of [...kept, { postId, chat }]) {
    next[entry.postId] = { agentId: entry.chat.agentId, taskId: entry.chat.taskId };
  }
  await chrome.storage.local.set({ [X_CHATS_KEY]: next });
}

export async function openXChat(postId: string): Promise<XChatTarget | null> {
  const stored = (await chrome.storage.local.get(X_CHATS_KEY))[X_CHATS_KEY];
  if (!isDynamicRecord(stored)) return null;
  const chat = decodeXChatTarget(stored[postId]);
  const kept: Record<string, { agentId: string; taskId: string | null }> = {};
  for (const [id, entry] of Object.entries(stored)) {
    if (id === postId) continue;
    const parsed = decodeXChatTarget(entry);
    if (parsed) kept[id] = { agentId: parsed.agentId, taskId: parsed.taskId };
  }
  await chrome.storage.local.set({ [X_CHATS_KEY]: kept });
  if (chat) {
    await chrome.storage.local.set({
      [OPEN_CHAT_KEY]: { agentId: chat.agentId, taskId: chat.taskId },
    });
  }
  return chat;
}

export async function takeChatToOpen(): Promise<XChatTarget | null> {
  const value = (await chrome.storage.local.get(OPEN_CHAT_KEY))[OPEN_CHAT_KEY];
  await chrome.storage.local.remove(OPEN_CHAT_KEY);
  return decodeXChatTarget(value);
}

export function deriveServerName(serverUrl: string): string {
  const normalized = normalizeServerUrl(serverUrl);
  if (!normalized) return "Buding-Code";
  const parsed = new URL(normalized);
  return parsed.host || normalized;
}

function decodeSavedServer(value: unknown): SavedServer | null {
  if (!isDynamicRecord(value) || !isString(value.id) || !isString(value.serverUrl)) return null;
  const serverUrl = normalizeServerUrl(value.serverUrl);
  if (!serverUrl) return null;
  const name =
    isString(value.name) && value.name.trim() ? value.name.trim() : deriveServerName(serverUrl);
  return {
    id: value.id,
    name,
    serverUrl,
    authToken: isString(value.authToken) ? value.authToken.trim() : "",
    accountLabel: isString(value.accountLabel) ? value.accountLabel.trim() : "",
    xAgentId: isString(value.xAgentId) ? value.xAgentId.trim() : "",
    addedAt: isNumber(value.addedAt) ? value.addedAt : Date.now(),
    lastConnectedAt: isNumber(value.lastConnectedAt) ? value.lastConnectedAt : null,
  };
}

function serializeSavedServer(server: SavedServer) {
  return {
    id: server.id,
    name: server.name,
    serverUrl: server.serverUrl,
    authToken: server.authToken,
    accountLabel: server.accountLabel,
    xAgentId: server.xAgentId,
    addedAt: server.addedAt,
    lastConnectedAt: server.lastConnectedAt,
  };
}

export async function readActiveServerId(): Promise<string | null> {
  const stored = (await chrome.storage.local.get(ACTIVE_SERVER_KEY))[ACTIVE_SERVER_KEY];
  return isString(stored) && stored.trim() ? stored.trim() : null;
}

export async function writeActiveServerId(serverId: string | null): Promise<void> {
  if (!serverId) {
    await chrome.storage.local.remove(ACTIVE_SERVER_KEY);
    return;
  }
  await chrome.storage.local.set({ [ACTIVE_SERVER_KEY]: serverId });
}

export async function writeSavedServers(servers: readonly SavedServer[]): Promise<void> {
  await chrome.storage.local.set({
    [SERVERS_KEY]: servers.map(serializeSavedServer),
  });
}

export async function readSavedServers(): Promise<SavedServer[]> {
  const raw = await chrome.storage.local.get([SERVERS_KEY, CONFIG_KEY, ACTIVE_SERVER_KEY]);
  const stored = raw[SERVERS_KEY];
  if (Array.isArray(stored)) {
    const decoded: SavedServer[] = [];
    const seenUrls = new Set<string>();
    for (const entry of stored) {
      const server = decodeSavedServer(entry);
      if (server && !seenUrls.has(server.serverUrl)) {
        seenUrls.add(server.serverUrl);
        decoded.push(server);
      }
    }
    return decoded;
  }
  // One-time migration from legacy single-server CONFIG_KEY.
  const cfg = isDynamicRecord(raw[CONFIG_KEY]) ? raw[CONFIG_KEY] : null;
  const legacyUrl = cfg && isString(cfg.serverUrl) ? normalizeServerUrl(cfg.serverUrl) : "";
  if (!legacyUrl) return [];
  const migrated: SavedServer = {
    id: crypto.randomUUID(),
    name: deriveServerName(legacyUrl),
    serverUrl: legacyUrl,
    authToken: cfg && isString(cfg.authToken) ? cfg.authToken.trim() : "",
    accountLabel: "",
    xAgentId: cfg && isString(cfg.xAgentId) ? cfg.xAgentId.trim() : "",
    addedAt: Date.now(),
    lastConnectedAt: null,
  };
  await writeSavedServers([migrated]);
  await writeActiveServerId(migrated.id);
  return [migrated];
}

export async function upsertSavedServer(input: {
  readonly serverUrl: string;
  readonly authToken?: string;
  readonly name?: string;
  readonly accountLabel?: string;
  readonly xAgentId?: string;
  readonly setActive?: boolean;
  readonly sharingEnabled?: boolean;
}): Promise<{ readonly server: SavedServer; readonly servers: readonly SavedServer[] } | null> {
  const serverUrl = normalizeServerUrl(input.serverUrl);
  if (!serverUrl) return null;
  const existing = await readSavedServers();
  const match = existing.find((entry) => entry.serverUrl === serverUrl);
  const now = Date.now();
  const nextServer: SavedServer = match
    ? {
        ...match,
        name: input.name !== undefined && input.name.trim() ? input.name.trim() : match.name,
        authToken: input.authToken !== undefined ? input.authToken.trim() : match.authToken,
        accountLabel:
          input.accountLabel !== undefined ? input.accountLabel.trim() : match.accountLabel,
        xAgentId: input.xAgentId !== undefined ? input.xAgentId.trim() : match.xAgentId,
      }
    : {
        id: crypto.randomUUID(),
        name: input.name && input.name.trim() ? input.name.trim() : deriveServerName(serverUrl),
        serverUrl,
        authToken: input.authToken?.trim() ?? "",
        accountLabel: input.accountLabel?.trim() ?? "",
        xAgentId: input.xAgentId?.trim() ?? "",
        addedAt: now,
        lastConnectedAt: null,
      };
  const nextList = match
    ? existing.map((entry) => (entry.id === match.id ? nextServer : entry))
    : [...existing, nextServer];
  await writeSavedServers(nextList);
  const makeActive = input.setActive !== false;
  if (makeActive) {
    await writeActiveServerId(nextServer.id);
    await writeConfig({
      serverUrl: nextServer.serverUrl,
      authToken: nextServer.authToken,
      xAgentId: nextServer.xAgentId,
      ...(input.sharingEnabled !== undefined ? { sharingEnabled: input.sharingEnabled } : {}),
    });
  }
  return { server: nextServer, servers: nextList };
}

export async function selectSavedServer(serverId: string): Promise<SavedServer | null> {
  const servers = await readSavedServers();
  const target = servers.find((entry) => entry.id === serverId);
  if (!target) return null;
  await writeActiveServerId(target.id);
  await writeConfig({
    serverUrl: target.serverUrl,
    authToken: target.authToken,
    xAgentId: target.xAgentId,
  });
  return target;
}

export async function signOutSavedServer(serverId: string): Promise<SavedServer | null> {
  const servers = await readSavedServers();
  const target = servers.find((entry) => entry.id === serverId);
  if (!target) return null;
  const updated: SavedServer = { ...target, authToken: "" };
  await writeSavedServers(servers.map((entry) => (entry.id === serverId ? updated : entry)));
  const activeId = await readActiveServerId();
  if (activeId === serverId) {
    await writeConfig({
      serverUrl: updated.serverUrl,
      authToken: "",
      sharingEnabled: false,
    });
  }
  return updated;
}

export async function removeSavedServer(serverId: string): Promise<{
  readonly servers: readonly SavedServer[];
  readonly activeServer: SavedServer | null;
}> {
  const servers = await readSavedServers();
  const remaining = servers.filter((entry) => entry.id !== serverId);
  await writeSavedServers(remaining);
  const activeId = await readActiveServerId();
  if (activeId !== serverId) {
    const active = remaining.find((entry) => entry.id === activeId) ?? null;
    return { servers: remaining, activeServer: active };
  }
  const fallback = remaining.find((entry) => Boolean(entry.authToken)) ?? remaining[0] ?? null;
  await writeActiveServerId(fallback?.id ?? null);
  await writeConfig({
    serverUrl: fallback?.serverUrl ?? "",
    authToken: fallback?.authToken ?? "",
    xAgentId: fallback?.xAgentId ?? "",
    ...(fallback?.authToken ? {} : { sharingEnabled: false }),
  });
  return { servers: remaining, activeServer: fallback };
}

export async function markServerConnected(serverUrl: string): Promise<void> {
  const normalized = normalizeServerUrl(serverUrl);
  if (!normalized) return;
  const servers = await readSavedServers();
  const match = servers.find((entry) => entry.serverUrl === normalized);
  if (!match) return;
  const now = Date.now();
  await writeSavedServers(
    servers.map((entry) => (entry.id === match.id ? { ...entry, lastConnectedAt: now } : entry)),
  );
}
