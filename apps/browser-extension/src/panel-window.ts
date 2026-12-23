export const PANEL_PAGE = "sidepanel.html";
export const PANEL_WINDOW_SIZE = { width: 420, height: 720 } as const;
const ALL_WINDOWS = {
  windowTypes: ["normal", "popup", "panel", "app"],
} satisfies chrome.windows.Filter;

const windowTypes = new Map<number, chrome.windows.WindowType>();
let focusedWindowId: number | null = null;
let openingPanelWindow: Promise<void> | null = null;

function remember(window: chrome.windows.Window): chrome.windows.WindowType | null {
  if (!window.type) return null;
  if (window.id !== undefined) windowTypes.set(window.id, window.type);
  return window.type;
}

async function windowType(windowId: number): Promise<chrome.windows.WindowType | null> {
  const known = windowTypes.get(windowId);
  if (known) return known;
  const win = await chrome.windows.get(windowId, ALL_WINDOWS).catch(() => null);
  return win ? remember(win) : null;
}

export async function fitPanelToTab(tabId: number, windowId: number): Promise<void> {
  const type = await windowType(windowId);
  if (type === null) return;
  if (type !== "normal") {
    await chrome.sidePanel.setOptions({ tabId, enabled: false });
    return;
  }
  const options = await chrome.sidePanel.getOptions({ tabId });
  if (options.enabled === false) {
    await chrome.sidePanel.setOptions({ tabId, enabled: true, path: PANEL_PAGE });
  }
}

async function fitPanelToOpenWindows(): Promise<void> {
  for (const win of await chrome.windows.getAll({ ...ALL_WINDOWS, populate: true })) {
    const type = remember(win);
    if (win.focused && win.id !== undefined) focusedWindowId ??= win.id;
    if (type === "normal") continue;
    for (const tab of win.tabs ?? []) {
      if (tab.id !== undefined) {
        await chrome.sidePanel.setOptions({ tabId: tab.id, enabled: false }).catch(() => undefined);
      }
    }
  }
}

async function focusOpenPanelWindow(url: string): Promise<boolean> {
  for (const tab of await chrome.tabs.query({ url: [url] })) {
    if ((await windowType(tab.windowId)) !== "popup") continue;
    await chrome.windows.update(tab.windowId, { focused: true });
    return true;
  }
  return false;
}

async function showPanelWindow(): Promise<void> {
  const url = chrome.runtime.getURL(PANEL_PAGE);
  if (await focusOpenPanelWindow(url).catch(() => false)) return;
  await chrome.windows.create({ url, type: "popup", focused: true, ...PANEL_WINDOW_SIZE });
}

export function openPanelWindow(): Promise<void> {
  openingPanelWindow ??= showPanelWindow().finally(() => {
    openingPanelWindow = null;
  });
  return openingPanelWindow;
}

async function openPanelAfterLookup(preferredWindowId?: number): Promise<void> {
  if (preferredWindowId !== undefined && Number.isSafeInteger(preferredWindowId)) {
    const type = await windowType(preferredWindowId);
    if (type === "normal") {
      const opened = await chrome.sidePanel.open({ windowId: preferredWindowId }).then(
        () => true,
        () => false,
      );
      if (opened) return;
    }
  }
  const focused = await chrome.windows.getLastFocused(ALL_WINDOWS).catch(() => null);
  if (focused?.id !== undefined && remember(focused) === "normal") {
    const opened = await chrome.sidePanel.open({ windowId: focused.id }).then(
      () => true,
      () => false,
    );
    if (opened) return;
  }
  await openPanelWindow();
}

export function openPanel(preferredWindowId?: number): void {
  const windowId = preferredWindowId ?? focusedWindowId;
  if (windowId !== null && windowTypes.get(windowId) === "normal") {
    void chrome.sidePanel.open({ windowId }).catch(() => openPanelWindow().catch(() => undefined));
    return;
  }
  void openPanelAfterLookup(preferredWindowId).catch(() => undefined);
}

export function installPanelWindows(): void {
  chrome.windows.onCreated.addListener((win) => void remember(win), ALL_WINDOWS);
  chrome.windows.onRemoved.addListener(
    (windowId) => void windowTypes.delete(windowId),
    ALL_WINDOWS,
  );
  chrome.windows.onFocusChanged.addListener((windowId) => {
    if (windowId !== chrome.windows.WINDOW_ID_NONE) focusedWindowId = windowId;
  }, ALL_WINDOWS);
  chrome.tabs.onCreated.addListener((tab) => {
    if (tab.id !== undefined) void fitPanelToTab(tab.id, tab.windowId).catch(() => undefined);
  });
  chrome.tabs.onAttached.addListener(
    (tabId, info) => void fitPanelToTab(tabId, info.newWindowId).catch(() => undefined),
  );
  chrome.action.onClicked.addListener(() => void openPanelWindow().catch(() => undefined));
  void fitPanelToOpenWindows().catch(() => undefined);
}

export function resetPanelWindowStateForTests(): void {
  windowTypes.clear();
  focusedWindowId = null;
  openingPanelWindow = null;
}
