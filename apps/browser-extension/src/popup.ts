// oxlint-disable effecttsgo/global-date -- Standalone Chrome MV3 extension runs outside the Effect runtime.
import type { AskChoice, BrowserAsk, ClientTab } from "./protocol.ts";
import {
  ASKS_KEY,
  CONFIG_KEY,
  SITES_KEY,
  STATUS_KEY,
  normalizeServerUrl,
  readAllowedSites,
  readAsks,
  readConfig,
  readStatus,
} from "./storage.ts";

const statusPill = document.getElementById("status-pill") as HTMLSpanElement;
const openSidepanelBtn = document.getElementById("open-sidepanel-btn") as HTMLButtonElement | null;
const errorBanner = document.getElementById("error-banner") as HTMLElement;
const asksSection = document.getElementById("asks-section") as HTMLElement;
const asksList = document.getElementById("asks-list") as HTMLDivElement;
const configForm = document.getElementById("config-form") as HTMLFormElement;
const serverUrlInput = document.getElementById("server-url") as HTMLInputElement;
const authTokenInput = document.getElementById("auth-token") as HTMLInputElement;
const toggleTokenBtn = document.getElementById("toggle-token") as HTMLButtonElement;
const pauseBtn = document.getElementById("pause-btn") as HTMLButtonElement;
const disconnectBtn = document.getElementById("disconnect-btn") as HTMLButtonElement;
const metaChromeKey = document.getElementById("meta-chrome-key") as HTMLElement;
const metaLastSync = document.getElementById("meta-last-sync") as HTMLElement;
const tabsCount = document.getElementById("tabs-count") as HTMLSpanElement;
const tabsList = document.getElementById("tabs-list") as HTMLUListElement;
const refreshTabsBtn = document.getElementById("refresh-tabs-btn") as HTMLButtonElement;
const sitesSection = document.getElementById("sites-section") as HTMLElement;
const sitesList = document.getElementById("sites-list") as HTMLUListElement;

let inputsHydrated = false;

const STATE_LABELS: Partial<Record<string, string>> = {
  connected: "Connected",
  connecting: "Connecting",
  paused: "Paused",
  disconnected: "Disconnected",
  error: "Error",
};

function formatTime(iso: string): string {
  if (!iso) return "";
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return iso;
  return new Date(parsed).toLocaleTimeString();
}

function renderAsks(asks: readonly BrowserAsk[]): void {
  asksList.replaceChildren();
  if (asks.length === 0) {
    asksSection.classList.add("hidden");
    return;
  }
  asksSection.classList.remove("hidden");
  for (const ask of asks) {
    const card = document.createElement("article");
    card.className = "ask-card";

    const title = document.createElement("h3");
    title.className = "ask-title";
    title.textContent = `${ask.agentName} · ${ask.kind} (${ask.site})`;

    const detail = document.createElement("p");
    detail.className = "ask-detail";
    detail.textContent = ask.detail ? `${ask.action}: ${ask.detail}` : ask.action;

    const buttons = document.createElement("div");
    buttons.className = "ask-buttons";

    const sendChoice = (choice: AskChoice) => {
      void chrome.runtime.sendMessage({ type: "answerAsk", id: ask.id, choice });
    };

    const denyBtn = document.createElement("button");
    denyBtn.type = "button";
    denyBtn.className = "btn btn-secondary btn-sm";
    denyBtn.textContent = "Deny";
    denyBtn.addEventListener("click", () => sendChoice("deny"));
    buttons.append(denyBtn);

    if (ask.kind === "site") {
      const alwaysBtn = document.createElement("button");
      alwaysBtn.type = "button";
      alwaysBtn.className = "btn btn-secondary btn-sm";
      alwaysBtn.textContent = "Always allow";
      alwaysBtn.addEventListener("click", () => sendChoice("always"));
      buttons.append(alwaysBtn);
    }

    const onceBtn = document.createElement("button");
    onceBtn.type = "button";
    onceBtn.className = "btn btn-primary btn-sm";
    onceBtn.textContent = "Allow once";
    onceBtn.addEventListener("click", () => sendChoice("once"));
    buttons.append(onceBtn);

    card.append(title, detail, buttons);
    asksList.append(card);
  }
}

function renderTabs(tabs: readonly ClientTab[]): void {
  tabsCount.textContent = String(tabs.length);
  tabsList.replaceChildren();
  if (tabs.length === 0) {
    const empty = document.createElement("li");
    empty.className = "empty-state";
    empty.textContent = "No http/https tabs currently shared.";
    tabsList.append(empty);
    return;
  }
  for (const tab of tabs) {
    const li = document.createElement("li");
    li.className = "tab-item";

    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "tab-btn";
    btn.addEventListener("click", () => {
      const id = Number(tab.id);
      if (!Number.isSafeInteger(id)) return;
      void chrome.tabs.update(id, { active: true });
      if (tab.windowId !== undefined) {
        void chrome.windows.update(tab.windowId, { focused: true }).catch(() => undefined);
      }
    });

    const title = document.createElement("span");
    title.className = "tab-title";
    title.textContent = tab.title || tab.url;

    const url = document.createElement("span");
    url.className = "tab-url";
    url.textContent = tab.url;

    btn.append(title, url);
    li.append(btn);

    if (tab.active) {
      const dot = document.createElement("span");
      dot.className = "tab-active-dot";
      dot.title = "Active tab";
      li.append(dot);
    }
    tabsList.append(li);
  }
}

function renderSites(sites: readonly string[]): void {
  sitesList.replaceChildren();
  if (sites.length === 0) {
    sitesSection.classList.add("hidden");
    return;
  }
  sitesSection.classList.remove("hidden");
  for (const origin of sites) {
    const li = document.createElement("li");
    li.className = "site-item";

    const label = document.createElement("span");
    label.className = "tab-url";
    label.textContent = origin;

    const removeBtn = document.createElement("button");
    removeBtn.type = "button";
    removeBtn.className = "btn btn-ghost btn-sm";
    removeBtn.textContent = "Revoke";
    removeBtn.addEventListener("click", () => {
      void chrome.runtime.sendMessage({ type: "removeAllowedSite", origin });
    });

    li.append(label, removeBtn);
    sitesList.append(li);
  }
}

async function render(): Promise<void> {
  const [config, status, asks, sites] = await Promise.all([
    readConfig(),
    readStatus(),
    readAsks(),
    readAllowedSites(),
  ]);

  if (!inputsHydrated) {
    serverUrlInput.value = config.serverUrl;
    authTokenInput.value = config.authToken;
    inputsHydrated = true;
  }

  statusPill.className = status.state ? `pill pill-${status.state}` : "pill";
  statusPill.textContent = STATE_LABELS[status.state] ?? status.state;

  if (status.lastError) {
    errorBanner.textContent = status.lastError;
    errorBanner.classList.remove("hidden");
  } else {
    errorBanner.textContent = "";
    errorBanner.classList.add("hidden");
  }

  metaChromeKey.textContent = status.chromeKey;
  metaLastSync.textContent = formatTime(status.lastSyncAt);

  const hasCredentials = Boolean(config.serverUrl && config.authToken);
  pauseBtn.disabled = !hasCredentials;
  pauseBtn.textContent = config.sharingEnabled ? "Pause" : "Resume";
  disconnectBtn.disabled =
    (status.state === "disconnected" || status.state === "") && !config.sharingEnabled;

  renderAsks(asks);
  renderTabs(status.tabs);
  renderSites(sites);
}

toggleTokenBtn.addEventListener("click", () => {
  const hidden = authTokenInput.type === "password";
  authTokenInput.type = hidden ? "text" : "password";
  toggleTokenBtn.textContent = hidden ? "Hide" : "Show";
});

configForm.addEventListener("submit", (event) => {
  event.preventDefault();
  const normalized = normalizeServerUrl(serverUrlInput.value);
  const token = authTokenInput.value.trim();
  if (!normalized) {
    errorBanner.textContent = "Enter a valid http:// or https:// Buding-Code server URL.";
    errorBanner.classList.remove("hidden");
    return;
  }
  if (!token) {
    errorBanner.textContent = "Enter an auth token.";
    errorBanner.classList.remove("hidden");
    return;
  }
  void chrome.runtime.sendMessage({
    type: "connect",
    serverUrl: normalized,
    authToken: token,
    sharingEnabled: true,
  });
});

pauseBtn.addEventListener("click", () => {
  void readConfig().then((config) =>
    chrome.runtime.sendMessage({
      type: "setSharing",
      enabled: !config.sharingEnabled,
    }),
  );
});

disconnectBtn.addEventListener("click", () => {
  void chrome.runtime.sendMessage({ type: "disconnect" });
});

refreshTabsBtn.addEventListener("click", () => {
  void chrome.runtime.sendMessage({ type: "refreshTabs" });
});

openSidepanelBtn?.addEventListener("click", () => {
  void chrome.windows
    .getCurrent()
    .then((win) =>
      win.id !== undefined
        ? chrome.sidePanel.open({ windowId: win.id })
        : chrome.runtime.sendMessage({ type: "openSidePanel" }),
    )
    .then(() => window.close())
    .catch(() => {
      void chrome.runtime.sendMessage({ type: "openSidePanel" });
    });
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  if (
    CONFIG_KEY in changes ||
    STATUS_KEY in changes ||
    ASKS_KEY in changes ||
    SITES_KEY in changes
  ) {
    void render();
  }
});

void chrome.runtime.sendMessage({ type: "refreshTabs" }).catch(() => undefined);
void render();
