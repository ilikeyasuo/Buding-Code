// oxlint-disable effecttsgo/global-date, effecttsgo/global-timers, effecttsgo/crypto-random-uuid, effecttsgo/global-fetch -- Standalone Chrome MV3 extension runs outside the Effect runtime.
import {
  BrowserCommandError,
  TabHeld,
  detachAll,
  installExecutor,
  listSharedChromeTabs,
  runCommand,
  runOutsideHolds,
} from "./executor.ts";
import {
  type AskChoice,
  type AskKind,
  type BrowserAsk,
  CLIENT_BROWSER_COMMAND_TIMEOUT_MS,
  CLIENT_BROWSER_LIMITS,
  CLIENT_BROWSER_ROUTES,
  type ClientBrowserResultPayload,
  type OverlayLabels,
  type PendingBrowserCommand,
  decodePendingCommand,
  isDynamicRecord,
  isString,
  isWebUrl,
} from "./protocol.ts";
import {
  OPENBOT_GROUP_TITLE,
  addAllowedSite,
  readAllowedSites,
  readAsks,
  readConfig,
  readSharingGroupId,
  readStatus,
  writeAsks,
  writeConfig,
  writeSharingGroupId,
  writeStatus,
} from "./storage.ts";

const HEARTBEAT_ALARM = "buding-client-browser-heartbeat";
const LONG_POLL_WAIT_MS = 20_000;
const CHANGE_DEBOUNCE_MS = 400;
const ASK_WAIT_MS = 35_000;
const DEADLINE_MARGIN_MS = 5_000;
const DOWNLOAD_GUARD_MS = 30_000;
const DOWNLOAD_START_MS = 500;
const DOWNLOAD_LINK_START_MS = 3_000;
const ASK_NOTIFICATION_PREFIX = "buding-browser-ask-";
const GROUP_COLOR = "pink";
const MIN_RETRY_MS = 1_500;
const MAX_RETRY_MS = 20_000;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function siteOf(url: string): string | null {
  return isWebUrl(url) && URL.canParse(url) ? new URL(url).origin : null;
}

interface DownloadGuard {
  command: PendingBrowserCommand;
  until: number;
  allowed: number;
  outcomes: Promise<string>[] | null;
}

async function findSharedGroup(saved: number | null): Promise<number | null> {
  if (saved !== null) {
    const group = await chrome.tabGroups.get(saved).catch(() => null);
    if (group) return group.id;
  }
  return (await chrome.tabGroups.query({ title: OPENBOT_GROUP_TITLE }))[0]?.id ?? null;
}

async function sharedGroupId(): Promise<number | null> {
  const saved = await readSharingGroupId();
  const groupId = await findSharedGroup(saved);
  if (groupId !== saved) await writeSharingGroupId(groupId);
  return groupId;
}

async function addTabToOpenBotGroup(tabId: number): Promise<void> {
  const tab = await chrome.tabs.get(tabId);
  if (tab.groupId !== chrome.tabGroups.TAB_GROUP_ID_NONE) return;
  const [inWindow] = await chrome.tabGroups.query({
    title: OPENBOT_GROUP_TITLE,
    windowId: tab.windowId,
  });
  const next = inWindow
    ? await chrome.tabs.group({ tabIds: [tabId], groupId: inWindow.id })
    : await chrome.tabs.group({ tabIds: [tabId], createProperties: { windowId: tab.windowId } });
  await chrome.tabGroups.update(next, { title: OPENBOT_GROUP_TITLE, color: GROUP_COLOR });
  await writeSharingGroupId(next);
}

export class ClientBrowserBridge {
  private readonly waitingAsks = new Map<string, (choice: AskChoice | "timeout") => void>();
  private readonly inFlight = new Set<string>();
  private readonly deadlines = new Map<string, number>();
  private readonly downloadGuards = new Map<string, DownloadGuard>();
  private commandQueue: Promise<unknown> = Promise.resolve();
  private pollLoopActive = false;
  private pollAbort: AbortController | null = null;
  private changeTimer: ReturnType<typeof setTimeout> | undefined;
  private retryDelayMs = MIN_RETRY_MS;
  private listeningForDownloads = false;
  private downloadDecisions = 0;
  private downloadListenerTimer: ReturnType<typeof setTimeout> | undefined;

  private readonly holdDownload = (
    item: chrome.downloads.DownloadItem,
    suggest: () => void,
  ): true | undefined => {
    const guard = this.guardOf(item);
    if (!guard) {
      suggest();
      return undefined;
    }
    const name = item.filename.split(/[\\/]/u).pop() || item.finalUrl || item.url;
    const page = isWebUrl(item.referrer) ? item.referrer : item.finalUrl || item.url;
    let decision: Promise<void>;
    if (guard.allowed > 0) {
      guard.allowed -= 1;
      decision = Promise.resolve();
    } else {
      decision = this.allow(guard.command, "download", page, name);
    }
    this.downloadDecisions += 1;
    const outcome = decision
      .then(
        () => {
          suggest();
          return `The person allowed the download of ${name}.`;
        },
        async (error: unknown) => {
          await chrome.downloads.cancel(item.id).catch(() => undefined);
          suggest();
          const code = error instanceof BrowserCommandError ? error.code : "failed";
          return `The download of ${name} did not start: ${
            code === "denied"
              ? "the person denied it"
              : code === "timeout"
                ? "the person did not answer"
                : "it failed"
          }.`;
        },
      )
      .finally(() => this.endDownloadDecision());
    guard.outcomes?.push(outcome);
    return true;
  };

  start(): void {
    installExecutor();
    void writeAsks([]).catch(() => undefined);
    void this.updateBadge().catch(() => undefined);
    void chrome.alarms
      .create(HEARTBEAT_ALARM, { delayInMinutes: 1, periodInMinutes: 1 })
      .catch(() => undefined);

    chrome.tabs.onUpdated.addListener((_tabId, change) => {
      if (change.groupId !== undefined || change.url || change.title) {
        this.schedulePresenceSync();
      }
    });
    chrome.tabs.onRemoved.addListener(() => this.schedulePresenceSync());
    chrome.tabs.onActivated.addListener(() => this.schedulePresenceSync());
    chrome.alarms.onAlarm.addListener((alarm) => {
      if (alarm.name === HEARTBEAT_ALARM) {
        void this.ensureConnected().catch(() => undefined);
      }
    });

    void this.ensureConnected().catch(() => undefined);
  }

  async connect(options?: {
    readonly serverUrl?: string;
    readonly authToken?: string;
    readonly sharingEnabled?: boolean;
  }): Promise<void> {
    if (options) {
      await writeConfig({
        ...(options.serverUrl !== undefined ? { serverUrl: options.serverUrl } : {}),
        ...(options.authToken !== undefined ? { authToken: options.authToken } : {}),
        ...(options.sharingEnabled !== undefined ? { sharingEnabled: options.sharingEnabled } : {}),
      });
    }
    this.stopPollLoop();
    this.retryDelayMs = MIN_RETRY_MS;
    await this.ensureConnected();
  }

  async setSharingEnabled(enabled: boolean): Promise<void> {
    const config = await writeConfig({ sharingEnabled: enabled });
    if (!enabled) {
      this.stopPollLoop();
      await detachAll().catch(() => undefined);
      if (config.serverUrl && config.authToken) {
        await this.postRegister(config, false, []).catch(() => undefined);
      }
      await writeStatus({
        state: config.serverUrl && config.authToken ? "paused" : "disconnected",
        lastError: "",
        activeCommands: this.inFlight.size,
      });
      await this.updateBadge();
      return;
    }
    this.retryDelayMs = MIN_RETRY_MS;
    await this.ensureConnected();
  }

  async disconnect(): Promise<void> {
    const config = await readConfig();
    this.stopPollLoop();
    await detachAll().catch(() => undefined);
    for (const [id, finish] of this.waitingAsks) {
      this.waitingAsks.delete(id);
      finish("deny");
    }
    await writeAsks([]);
    if (config.serverUrl && config.authToken) {
      await this.apiPost(config, CLIENT_BROWSER_ROUTES.disconnect, {
        sessionId: config.sessionId,
      }).catch(() => undefined);
    }
    await writeConfig({ sharingEnabled: false });
    await writeStatus({
      state: "disconnected",
      chromeKey: "",
      lastError: "",
      activeCommands: 0,
      tabs: [],
    });
    await this.updateBadge();
  }

  answerAsk(id: string, choice: AskChoice): void {
    const finish = this.waitingAsks.get(id);
    if (finish) finish(choice);
  }

  async refreshTabs(): Promise<void> {
    const tabs = await listSharedChromeTabs();
    await writeStatus({ tabs });
    const config = await readConfig();
    if (config.serverUrl && config.authToken && config.sharingEnabled) {
      await this.syncPresence().catch(() => undefined);
    }
  }

  private stopPollLoop(): void {
    this.pollLoopActive = false;
    this.pollAbort?.abort();
    this.pollAbort = null;
  }

  private schedulePresenceSync(): void {
    clearTimeout(this.changeTimer);
    this.changeTimer = setTimeout(() => {
      void this.syncPresence().catch(() => undefined);
    }, CHANGE_DEBOUNCE_MS);
  }

  private async ensureConnected(): Promise<void> {
    const config = await readConfig();
    const tabs = await listSharedChromeTabs();
    if (!config.serverUrl || !config.authToken) {
      this.stopPollLoop();
      await writeStatus({
        state: "disconnected",
        chromeKey: "",
        lastError: "",
        tabs,
      });
      await this.updateBadge();
      return;
    }
    if (!config.sharingEnabled) {
      this.stopPollLoop();
      await writeStatus({
        state: "paused",
        lastError: "",
        tabs,
      });
      await this.updateBadge();
      return;
    }
    await writeStatus({ state: "connecting", lastError: "", tabs });
    await this.updateBadge();
    try {
      await this.postRegister(config, true, tabs);
      if (!this.pollLoopActive) {
        void this.runPollLoop();
      }
    } catch (error) {
      await writeStatus({
        state: "error",
        lastError: error instanceof Error ? error.message : String(error),
        tabs,
      });
      await this.updateBadge();
    }
  }

  private async syncPresence(): Promise<void> {
    const config = await readConfig();
    const tabs = await listSharedChromeTabs();
    await writeStatus({ tabs });
    if (!config.serverUrl || !config.authToken || !config.sharingEnabled) return;
    await this.postRegister(config, true, tabs);
  }

  private async postRegister(
    config: Awaited<ReturnType<typeof readConfig>>,
    sharing: boolean,
    tabs: Awaited<ReturnType<typeof listSharedChromeTabs>>,
  ): Promise<void> {
    const data = await this.apiPost(config, CLIENT_BROWSER_ROUTES.register, {
      sessionId: config.sessionId,
      sharing,
      tabs,
    });
    const session = isDynamicRecord(data) && isDynamicRecord(data.session) ? data.session : null;
    const chromeKey = session && isString(session.chromeKey) ? session.chromeKey : "";
    await writeStatus({
      state: sharing ? "connected" : "paused",
      chromeKey,
      lastSyncAt: new Date().toISOString(),
      lastError: "",
      activeCommands: this.inFlight.size,
      tabs,
    });
    await this.updateBadge();
  }

  private async runPollLoop(): Promise<void> {
    if (this.pollLoopActive) return;
    this.pollLoopActive = true;
    try {
      while (this.pollLoopActive) {
        const config = await readConfig();
        if (!config.serverUrl || !config.authToken || !config.sharingEnabled) {
          break;
        }
        const controller = new AbortController();
        this.pollAbort = controller;
        try {
          const data = await this.apiPost(
            config,
            CLIENT_BROWSER_ROUTES.poll,
            {
              sessionId: config.sessionId,
              waitMs: LONG_POLL_WAIT_MS,
              ...(this.inFlight.size > 0 ? { excludeRequestIds: [...this.inFlight] } : {}),
            },
            controller.signal,
          );
          this.retryDelayMs = MIN_RETRY_MS;
          const commandsRaw =
            isDynamicRecord(data) && Array.isArray(data.commands) ? data.commands : [];
          await writeStatus({
            state: "connected",
            lastSyncAt: new Date().toISOString(),
            lastError: "",
            activeCommands: this.inFlight.size,
          });
          await this.updateBadge();
          for (const raw of commandsRaw) {
            const parsed = decodePendingCommand(raw);
            if (!parsed || this.inFlight.has(parsed.requestId)) continue;
            this.dispatchCommand(config, parsed);
          }
        } catch (error) {
          if (controller.signal.aborted || !this.pollLoopActive) break;
          const message = error instanceof Error ? error.message : String(error);
          const isAuthFailure = message.includes("HTTP 401") || message.includes("HTTP 403");
          await writeStatus({
            state: "error",
            lastError: message,
            activeCommands: this.inFlight.size,
          });
          await this.updateBadge();
          if (isAuthFailure) {
            // Stop spinning on invalid/revoked token until user updates credentials.
            break;
          }
          await sleep(this.retryDelayMs);
          this.retryDelayMs = Math.min(this.retryDelayMs * 2, MAX_RETRY_MS);
          // Re-register on reconnect after transient drop
          const tabs = await listSharedChromeTabs();
          await this.postRegister(config, true, tabs).catch(() => undefined);
        } finally {
          if (this.pollAbort === controller) this.pollAbort = null;
        }
      }
    } finally {
      this.pollLoopActive = false;
    }
  }

  private dispatchCommand(
    config: Awaited<ReturnType<typeof readConfig>>,
    pending: PendingBrowserCommand,
  ): void {
    this.inFlight.add(pending.requestId);
    void writeStatus({ activeCommands: this.inFlight.size }).catch(() => undefined);
    void this.executeAndReport(config, pending).finally(() => {
      this.inFlight.delete(pending.requestId);
      void writeStatus({ activeCommands: this.inFlight.size }).catch(() => undefined);
    });
  }

  private async executeAndReport(
    config: Awaited<ReturnType<typeof readConfig>>,
    pending: PendingBrowserCommand,
  ): Promise<void> {
    const deadline = Date.now() + CLIENT_BROWSER_COMMAND_TIMEOUT_MS - DEADLINE_MARGIN_MS;
    this.deadlines.set(pending.requestId, deadline);
    const labels: OverlayLabels = {
      working: pending.agentName ? `${pending.agentName} is working` : "Working",
      takeOver: "Take over",
      userControl: "You have control",
      done: "Done",
    };

    const runQueued = (): Promise<ClientBrowserResultPayload> => {
      const work = this.commandQueue.then(async (): Promise<ClientBrowserResultPayload> => {
        if (Date.now() >= deadline) {
          return {
            requestId: pending.requestId,
            sessionId: pending.sessionId,
            ok: false,
            code: "timeout",
            error: "The command timed out before Chrome could execute it.",
          };
        }
        return this.executeSingle(pending, labels);
      });
      this.commandQueue = work.catch(() => undefined);
      return work;
    };

    let payload: ClientBrowserResultPayload;
    try {
      payload = await runOutsideHolds(pending.command, deadline, runQueued);
    } catch (error) {
      payload = {
        requestId: pending.requestId,
        sessionId: pending.sessionId,
        ok: false,
        code: error instanceof BrowserCommandError ? error.code : "failed",
        error: (error instanceof Error ? error.message : String(error)).slice(
          0,
          CLIENT_BROWSER_LIMITS.error,
        ),
      };
    } finally {
      this.deadlines.delete(pending.requestId);
    }

    await this.apiPost(config, CLIENT_BROWSER_ROUTES.result, payload).catch(() => undefined);
    this.schedulePresenceSync();
  }

  private async executeSingle(
    pending: PendingBrowserCommand,
    labels: OverlayLabels,
  ): Promise<ClientBrowserResultPayload> {
    const fail = (
      code: BrowserCommandError["code"],
      error: string,
    ): ClientBrowserResultPayload => ({
      requestId: pending.requestId,
      sessionId: pending.sessionId,
      ok: false,
      code,
      error: error.slice(0, CLIENT_BROWSER_LIMITS.error),
    });
    try {
      const currentConfig = await readConfig();
      if (!currentConfig.sharingEnabled) {
        return fail("not-shared", "Tab sharing is paused in the Buding-Code browser extension.");
      }
      const result = await runCommand(pending.command, {
        groupId: await sharedGroupId(),
        allow: (kind, url, detail) => this.allow(pending, kind, url, detail),
        addToGroup: addTabToOpenBotGroup,
        watchDownloads: (url, allowed, action) =>
          this.watchDownloads(pending, url, allowed, action),
        labels,
      });
      return {
        requestId: pending.requestId,
        sessionId: pending.sessionId,
        ok: true,
        result,
      };
    } catch (error) {
      if (error instanceof TabHeld) throw error;
      if (error instanceof BrowserCommandError) return fail(error.code, error.message);
      return fail("failed", error instanceof Error ? error.message : String(error));
    }
  }

  private guardSite(site: string, command: PendingBrowserCommand): DownloadGuard {
    const guard = this.downloadGuards.get(site) ?? {
      command,
      until: 0,
      allowed: 0,
      outcomes: null,
    };
    guard.command = command;
    guard.until = Date.now() + DOWNLOAD_GUARD_MS;
    this.downloadGuards.set(site, guard);
    this.listenForDownloads();
    return guard;
  }

  private listenForDownloads(): void {
    if (!this.listeningForDownloads) {
      chrome.downloads.onDeterminingFilename.addListener(this.holdDownload);
    }
    this.listeningForDownloads = true;
    this.stopListeningForDownloadsAfter(DOWNLOAD_GUARD_MS);
  }

  private stopListeningForDownloadsAfter(delay: number): void {
    clearTimeout(this.downloadListenerTimer);
    this.downloadListenerTimer = setTimeout(() => this.stopListeningForDownloadsIfIdle(), delay);
  }

  private stopListeningForDownloadsIfIdle(): void {
    if (this.downloadDecisions > 0) return;
    const openUntil = Math.max(0, ...[...this.downloadGuards.values()].map((g) => g.until));
    const now = Date.now();
    if (openUntil > now) {
      this.stopListeningForDownloadsAfter(openUntil - now);
      return;
    }
    chrome.downloads.onDeterminingFilename.removeListener(this.holdDownload);
    this.listeningForDownloads = false;
  }

  private endDownloadDecision(): void {
    this.downloadDecisions -= 1;
    this.stopListeningForDownloadsIfIdle();
  }

  private guardOf(item: chrome.downloads.DownloadItem): DownloadGuard | null {
    for (const url of [item.referrer, item.finalUrl, item.url]) {
      const site = siteOf(url);
      const guard = site ? this.downloadGuards.get(site) : undefined;
      if (guard && guard.until > Date.now()) return guard;
    }
    return null;
  }

  private async watchDownloads<T>(
    command: PendingBrowserCommand,
    url: string,
    allowed: boolean,
    action: () => Promise<T>,
  ): Promise<{ value: T; downloads: string[] }> {
    const site = siteOf(url);
    if (!site) return { value: await action(), downloads: [] };
    const guard = this.guardSite(site, command);
    const outcomes: Promise<string>[] = [];
    guard.allowed = allowed ? 1 : 0;
    guard.outcomes = outcomes;
    try {
      const deadline = Date.now() + (allowed ? DOWNLOAD_LINK_START_MS : DOWNLOAD_START_MS);
      const value = await action();
      while (outcomes.length === 0 && Date.now() < deadline) await sleep(100);
      return { value, downloads: await Promise.all(outcomes) };
    } finally {
      if (guard.outcomes === outcomes) guard.outcomes = null;
      guard.allowed = 0;
    }
  }

  private async allow(
    command: PendingBrowserCommand,
    kind: AskKind,
    url: string,
    detail: string,
  ): Promise<void> {
    if (!isWebUrl(url) || !URL.canParse(url)) {
      throw new BrowserCommandError("failed", "Agents can use only web pages (http and https).");
    }
    const site = new URL(url).origin;
    this.guardSite(site, command);
    if (kind === "site" && (await readAllowedSites()).includes(site)) return;
    const deadline = this.deadlines.get(command.requestId) ?? Number.POSITIVE_INFINITY;
    if (Date.now() >= deadline) {
      throw new BrowserCommandError("timeout", "The command timed out waiting for approval.");
    }
    const entry: BrowserAsk = {
      id: crypto.randomUUID(),
      agentName: command.agentName,
      site,
      kind,
      action: command.command.kind,
      detail: detail.slice(0, 300),
    };
    const choice = await this.promptUser(entry, Math.min(ASK_WAIT_MS, deadline - Date.now()));
    if ((choice === "once" || choice === "always") && Date.now() >= deadline) {
      throw new BrowserCommandError("timeout", "The command timed out waiting for approval.");
    }
    if (choice === "timeout") {
      throw new BrowserCommandError(
        "timeout",
        "The person did not answer the browser permission prompt in time.",
      );
    }
    if (choice === "deny") {
      throw new BrowserCommandError("denied", "The person denied this action in Chrome.");
    }
    if (choice === "always" && kind === "site") {
      await addAllowedSite(site);
    }
  }

  private promptUser(entry: BrowserAsk, waitMs: number): Promise<AskChoice | "timeout"> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => finish("timeout"), Math.max(1_000, waitMs));
      const finish = (choice: AskChoice | "timeout") => {
        if (!this.waitingAsks.delete(entry.id)) return;
        clearTimeout(timer);
        void chrome.notifications
          .clear(`${ASK_NOTIFICATION_PREFIX}${entry.id}`)
          .catch(() => undefined);
        void readAsks()
          .then((asks) => writeAsks(asks.filter((item) => item.id !== entry.id)))
          .catch(() => undefined)
          .finally(() => {
            void this.updateBadge().catch(() => undefined);
            resolve(choice);
          });
      };
      this.waitingAsks.set(entry.id, finish);
      void readAsks()
        .then((asks) => writeAsks([...asks, entry]))
        .then(() => this.updateBadge())
        .then(() =>
          chrome.notifications.create(`${ASK_NOTIFICATION_PREFIX}${entry.id}`, {
            type: "basic",
            iconUrl: chrome.runtime.getURL("icons/icon-128.png"),
            title: `${entry.agentName} requests Chrome access`,
            message: `${entry.kind}: ${entry.action} on ${entry.site}\nClick the extension icon to approve or deny.`,
            requireInteraction: true,
          }),
        )
        .catch(() => undefined);
    });
  }

  private async apiPost(
    config: Awaited<ReturnType<typeof readConfig>>,
    route: string,
    body: unknown,
    signal?: AbortSignal,
  ): Promise<unknown> {
    const url = `${config.serverUrl}${route}`;
    const response = await fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${config.authToken}`,
      },
      body: JSON.stringify(body),
      cache: "no-store",
      ...(signal ? { signal } : {}),
    });
    const text = await response.text();
    let parsed: unknown = null;
    if (text.length > 0) {
      try {
        parsed = JSON.parse(text) as unknown;
      } catch {
        parsed = null;
      }
    }
    if (!response.ok) {
      const serverMsg =
        isDynamicRecord(parsed) && isString(parsed.error) ? `: ${parsed.error}` : "";
      throw new Error(`HTTP ${response.status}${serverMsg}`);
    }
    return parsed;
  }

  private async updateBadge(): Promise<void> {
    if (this.waitingAsks.size > 0) {
      await chrome.action.setBadgeText({ text: "!" }).catch(() => undefined);
      await chrome.action.setBadgeBackgroundColor({ color: "#d97706" }).catch(() => undefined);
      return;
    }
    const status = await readStatus();
    if (status.state === "connected") {
      await chrome.action.setBadgeText({ text: "ON" }).catch(() => undefined);
      await chrome.action.setBadgeBackgroundColor({ color: "#16a34a" }).catch(() => undefined);
    } else if (status.state === "connecting") {
      await chrome.action.setBadgeText({ text: "..." }).catch(() => undefined);
      await chrome.action.setBadgeBackgroundColor({ color: "#2563eb" }).catch(() => undefined);
    } else if (status.state === "error") {
      await chrome.action.setBadgeText({ text: "ERR" }).catch(() => undefined);
      await chrome.action.setBadgeBackgroundColor({ color: "#dc2626" }).catch(() => undefined);
    } else {
      await chrome.action.setBadgeText({ text: "" }).catch(() => undefined);
    }
  }
}
