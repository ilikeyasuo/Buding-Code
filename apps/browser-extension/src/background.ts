// oxlint-disable effecttsgo/global-date, effecttsgo/global-fetch, effecttsgo/crypto-random-uuid -- Standalone Chrome MV3 service worker runs outside the Effect runtime.
import {
  OPENBOT_BROWSER_EXTENSION_X_RULES_PATH,
  X_PAGE_RULES_DEFAULT,
  type XPageRules,
  type XReplyPayload,
  decodeXPageRules,
  xPageRulesHash,
} from "../../../packages/contracts/src/openbotBrowserExtensionX.ts";
import { ClientBrowserBridge } from "./bridge.ts";
import {
  DICTATION_MESSAGE,
  DICTATION_OFFSCREEN_MESSAGE,
  type DictationStartResponse,
  type DictationStopResponse,
  MICROPHONE_PAGE,
  OFFSCREEN_PAGE,
  decodeBase64ToBytes,
  decodeDictationRequest,
  isDictationErrorResult,
  isDictationOffscreenStopResult,
  transcribePcm16OnServer,
} from "./dictation.ts";
import {
  EXTERNAL_PING_TYPE,
  clearPendingExternalSignIn,
  decodeExternalExtensionRequest,
  isAllowedExternalSignInOrigin,
  readPendingExternalSignIn,
  writePendingExternalSignIn,
} from "./external-auth.ts";
import { installPanelWindows, openPanel, openPanelWindow } from "./panel-window.ts";
import { ASK_CHOICES, type AskChoice, isBoolean, isDynamicRecord, isString } from "./protocol.ts";
import {
  X_LABELS_KEY,
  X_RULES_KEY,
  openXChat,
  readActiveServerId,
  readConfig,
  readSavedServers,
  removeAllowedSite,
  removeSavedServer,
  selectSavedServer,
  signOutSavedServer,
  upsertSavedServer,
  writeConfig,
} from "./storage.ts";
import {
  DEFAULT_X_LABELS,
  OPEN_X_CHAT_MESSAGE,
  OUTBOX_FLUSH_MESSAGE,
  PANEL_PORT,
  PANEL_WINDOW_MESSAGE,
  X_MESSAGE,
  X_PANEL_MESSAGE,
  type XLabels,
  type XRequest,
  decodeXLabels,
  decodeXRequest,
  decodeXSendResult,
  decodeXStatus,
} from "./x-messages.ts";
import { type QueuedPost, readOutbox, retryWait, stillSendable, writeOutbox } from "./x-outbox.ts";

void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => undefined);
installPanelWindows();

const PANEL_PAGE = "sidepanel.html";
const OUTBOX_ALARM = "openbot-x-outbox";
const UPDATE_ALARM_PREFIX = "openbot-update:";
const X_SENT_NOTIFICATION = "openbot-x-sent-";
const ASK_NOTIFICATION_PREFIX = "buding-browser-ask-";
const RULES_CHECK_MS = 60 * 60 * 1_000;

let creatingOffscreen: Promise<void> | null = null;

async function hasOffscreenDocument(): Promise<boolean> {
  if (typeof chrome.runtime.getContexts === "function") {
    const offscreenUrl = chrome.runtime.getURL(OFFSCREEN_PAGE);
    const contexts = await chrome.runtime
      .getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"], documentUrls: [offscreenUrl] })
      .catch(() => []);
    return contexts.length > 0;
  }
  if (typeof chrome.offscreen?.hasDocument === "function") {
    return chrome.offscreen.hasDocument().catch(() => false);
  }
  return false;
}

async function ensureOffscreenDocument(): Promise<void> {
  if (await hasOffscreenDocument()) return;
  if (!creatingOffscreen) {
    creatingOffscreen = chrome.offscreen
      .createDocument({
        url: OFFSCREEN_PAGE,
        reasons: ["USER_MEDIA"],
        justification: "Capture microphone audio and level metering for voice dictation.",
      })
      .finally(() => {
        creatingOffscreen = null;
      });
  }
  await creatingOffscreen;
}

async function closeOffscreenDocument(): Promise<void> {
  if (!(await hasOffscreenDocument())) return;
  await chrome.offscreen.closeDocument().catch(() => undefined);
}

async function openMicrophonePermissionTab(): Promise<void> {
  const url = chrome.runtime.getURL(MICROPHONE_PAGE);
  const existing = await chrome.tabs.query({ url: [url] }).catch(() => []);
  const tab = existing[0];
  if (tab?.id !== undefined) {
    await chrome.tabs.update(tab.id, { active: true }).catch(() => undefined);
    await chrome.windows.update(tab.windowId, { focused: true }).catch(() => undefined);
    return;
  }
  await chrome.tabs.create({ url, active: true }).catch(() => undefined);
}

async function handleDictationStart(): Promise<DictationStartResponse> {
  try {
    await ensureOffscreenDocument();
  } catch (error) {
    return {
      ok: false,
      code: "unavailable",
      error:
        error instanceof Error && error.message
          ? error.message
          : "Offscreen audio capture is unavailable.",
    };
  }
  const answer = await chrome.runtime
    .sendMessage({ kind: DICTATION_OFFSCREEN_MESSAGE, action: "start" })
    .catch(() => null);
  if (isDynamicRecord(answer) && answer.ok === true) {
    return { ok: true };
  }
  if (isDictationErrorResult(answer)) {
    await closeOffscreenDocument();
    if (answer.code === "needs-permission-tab") {
      await openMicrophonePermissionTab();
    }
    return answer;
  }
  await closeOffscreenDocument();
  return {
    ok: false,
    code: "failed",
    error: "Could not start voice dictation.",
  };
}

async function handleDictationStop(): Promise<DictationStopResponse> {
  const answer = await chrome.runtime
    .sendMessage({ kind: DICTATION_OFFSCREEN_MESSAGE, action: "stop" })
    .catch(() => null);
  await closeOffscreenDocument();
  if (isDictationErrorResult(answer)) {
    return answer;
  }
  if (!isDictationOffscreenStopResult(answer)) {
    return {
      ok: false,
      code: "failed",
      error: "Could not finalize audio capture.",
    };
  }
  const config = await readConfig();
  const pcm16 = decodeBase64ToBytes(answer.pcm16Base64);
  return transcribePcm16OnServer({
    serverUrl: config.serverUrl,
    authToken: config.authToken,
    pcm16,
  });
}

async function handleDictationCancel(): Promise<{ readonly ok: true }> {
  if (await hasOffscreenDocument()) {
    await chrome.runtime
      .sendMessage({ kind: DICTATION_OFFSCREEN_MESSAGE, action: "cancel" })
      .catch(() => undefined);
    await closeOffscreenDocument();
  }
  return { ok: true };
}

const bridge = new ClientBrowserBridge();
bridge.start();

const panels = new Set<chrome.runtime.Port>();
const panelWindows = new Map<chrome.runtime.Port, number>();

chrome.runtime.onConnect.addListener((port) => {
  if (
    port.name !== PANEL_PORT ||
    !port.sender?.url?.startsWith(chrome.runtime.getURL(PANEL_PAGE))
  ) {
    return;
  }
  panels.add(port);
  port.onMessage.addListener((message) => {
    if (!isString(message) || !message.startsWith(PANEL_WINDOW_MESSAGE)) return;
    const windowId = Number(message.slice(PANEL_WINDOW_MESSAGE.length));
    if (Number.isSafeInteger(windowId)) panelWindows.set(port, windowId);
  });
  port.onDisconnect.addListener(() => {
    panels.delete(port);
    panelWindows.delete(port);
  });
});

async function installUpdateWhenIdle(version: string): Promise<void> {
  if (version === chrome.runtime.getManifest().version) return;
  if (panels.size > 0 || flushing !== null) {
    await chrome.alarms.create(`${UPDATE_ALARM_PREFIX}${version}`, { delayInMinutes: 1 });
    return;
  }
  chrome.runtime.reload();
}

async function remoteRules(force = false): Promise<XPageRules | null> {
  const saved = (await chrome.storage.local.get(X_RULES_KEY))[X_RULES_KEY];
  const stored = isDynamicRecord(saved) ? decodeXPageRules(saved.rules) : null;
  const checkedAt =
    isDynamicRecord(saved) && typeof saved.checkedAt === "number" ? saved.checkedAt : 0;
  if (!force && Date.now() - checkedAt < RULES_CHECK_MS) return stored;

  const config = await readConfig();
  if (!config.serverUrl || !config.authToken) return stored;

  try {
    const have = await xPageRulesHash(stored ?? X_PAGE_RULES_DEFAULT);
    const url = new URL(`${config.serverUrl}${OPENBOT_BROWSER_EXTENSION_X_RULES_PATH}`);
    url.searchParams.set("hash", have);
    const response = await fetch(url, {
      cache: "no-store",
      headers: {
        authorization: `Bearer ${config.authToken}`,
      },
    });
    const body = (await response.json()) as unknown;
    if (!response.ok || !isDynamicRecord(body) || !isString(body.hash)) return stored;
    let next = body.hash === have ? stored : null;
    if (body.rules !== null) {
      const decoded = decodeXPageRules(body.rules);
      if (!decoded || (await xPageRulesHash(decoded)) !== body.hash) return stored;
      next = decoded;
    }
    if (next && (await xPageRulesHash(next)) === (await xPageRulesHash(X_PAGE_RULES_DEFAULT))) {
      next = null;
    }
    await chrome.storage.local.set({
      [X_RULES_KEY]: {
        rules: next ? { mention: next.mention, selectors: { ...next.selectors } } : null,
        checkedAt: Date.now(),
        hash: body.hash,
      },
    });
    return next;
  } catch {
    return stored;
  }
}

async function savedLabels(): Promise<XLabels> {
  const stored = (await chrome.storage.local.get(X_LABELS_KEY))[X_LABELS_KEY];
  return decodeXLabels(stored) ?? DEFAULT_X_LABELS;
}

function postLine(post: QueuedPost): string {
  const target = post.payload.posts[post.payload.replyTo];
  const text = (post.payload.message || target?.text || "").replace(/\s+/gu, " ").trim();
  return text.length > 120 ? `${text.slice(0, 119)}…` : text;
}

async function notifyX(id: string, title: string, body: string, post: QueuedPost): Promise<void> {
  const line = postLine(post);
  await chrome.notifications
    .create(id, {
      type: "basic",
      iconUrl: chrome.runtime.getURL("icons/icon-128.png"),
      title,
      message: [body, line].filter(Boolean).join("\n"),
    })
    .catch(() => undefined);
}

async function askPanel<T>(request: XRequest, decode: (value: unknown) => T): Promise<T | null> {
  if (panels.size === 0) return null;
  const response = await chrome.runtime
    .sendMessage({ ...request, kind: X_PANEL_MESSAGE })
    .catch(() => undefined);
  return isDynamicRecord(response) ? decode(response) : null;
}

let outboxChange: Promise<unknown> = Promise.resolve();
let flushing: Promise<void> | null = null;

function changeOutbox<T>(change: () => Promise<T>): Promise<T> {
  const next = outboxChange.then(change);
  outboxChange = next.catch(() => undefined);
  return next;
}

function flushOutbox(force = false): Promise<void> {
  flushing ??= (async () => {
    try {
      const now = Date.now();
      const stored = await readOutbox();
      const labels = await savedLabels();
      const queued: QueuedPost[] = [];
      for (const post of stored) {
        if (stillSendable(post, now)) {
          queued.push(post);
        } else {
          await notifyX(
            `openbot-x-dropped-${post.id}`,
            labels.droppedTitle,
            labels.droppedBody,
            post,
          );
        }
      }
      const kept: QueuedPost[] = [];
      for (const post of queued) {
        if (!force && post.nextAt > now) {
          kept.push(post);
          continue;
        }
        const answer = await askPanel(
          { kind: X_MESSAGE, action: "send", payload: post.payload, clientMessageId: post.id },
          decodeXSendResult,
        );
        if (answer?.ok) {
          await notifyX(
            `${X_SENT_NOTIFICATION}${post.id}`,
            labels.sentTitle,
            post.attempts > 0 ? labels.sentBody : "",
            post,
          );
          continue;
        }
        const attempts = post.attempts + 1;
        const reached = answer === null ? false : answer.ok ? true : answer.reached;
        kept.push({
          ...post,
          attempts,
          nextAt: Date.now() + retryWait(attempts),
          error:
            answer && !answer.ok
              ? answer.error
              : "Open the Buding-Code side panel to deliver queued X replies.",
          reachedAt: post.reachedAt ?? (reached ? Date.now() : null),
        });
      }
      const next = await changeOutbox(async () => {
        const added = (await readOutbox()).filter(
          (post) => !stored.some((entry) => entry.id === post.id),
        );
        const all = [...kept, ...added];
        await writeOutbox(all);
        return all;
      });
      const due = Math.min(...next.map((post) => post.nextAt));
      if (Number.isFinite(due)) {
        await chrome.alarms.create(OUTBOX_ALARM, { when: Math.max(due, Date.now() + 1_000) });
      } else {
        await chrome.alarms.clear(OUTBOX_ALARM);
      }
    } finally {
      flushing = null;
    }
  })();
  return flushing;
}

async function queuePost(payload: XReplyPayload): Promise<void> {
  const post: QueuedPost = {
    id: crypto.randomUUID(),
    payload,
    createdAt: Date.now(),
    attempts: 0,
    nextAt: Date.now(),
    error: null,
    reachedAt: null,
  };
  await changeOutbox(async () => writeOutbox([...(await readOutbox()), post]));
  if (flushing) await flushing;
  await flushOutbox();
}

async function loadPageScriptsInOpenTabs(): Promise<void> {
  for (const script of chrome.runtime.getManifest().content_scripts ?? []) {
    const tabs = await chrome.tabs.query({ url: script.matches }).catch(() => []);
    for (const tab of tabs) {
      if (tab.id === undefined || tab.discarded) continue;
      const target = { tabId: tab.id };
      if (script.css?.length) {
        await chrome.scripting.insertCSS({ target, files: script.css }).catch(() => undefined);
      }
      if (script.js?.length) {
        await chrome.scripting.executeScript({ target, files: script.js }).catch(() => undefined);
      }
    }
  }
}

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === OUTBOX_ALARM) {
    void flushOutbox();
  } else if (alarm.name.startsWith(UPDATE_ALARM_PREFIX)) {
    void installUpdateWhenIdle(alarm.name.slice(UPDATE_ALARM_PREFIX.length)).catch(() => undefined);
  }
});

chrome.runtime.onUpdateAvailable.addListener(
  (details) => void installUpdateWhenIdle(details.version).catch(() => undefined),
);

chrome.notifications.onClicked.addListener((id) => {
  if (id.startsWith(X_SENT_NOTIFICATION)) {
    openPanel();
    void openXChat(id.slice(X_SENT_NOTIFICATION.length)).then(() => {
      for (const port of panels) port.postMessage(OPEN_X_CHAT_MESSAGE);
    });
  } else if (id.startsWith(ASK_NOTIFICATION_PREFIX)) {
    openPanel();
  }
  void chrome.notifications.clear(id).catch(() => undefined);
});

chrome.runtime.onInstalled.addListener((details) => {
  void bridge.refreshTabs().catch(() => undefined);
  void flushOutbox(true);
  if (details.reason === "install" || details.reason === "update") {
    void loadPageScriptsInOpenTabs();
  }
});

chrome.runtime.onStartup.addListener(() => {
  void bridge.connect().catch(() => undefined);
  void flushOutbox(true);
});

void flushOutbox();

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const fromExtension = Boolean(sender.url?.startsWith(chrome.runtime.getURL("")));

  // Content script requests from x.com / twitter.com tabs.
  const xRequest = decodeXRequest(message, X_MESSAGE);
  if (xRequest && sender.tab) {
    if (xRequest.action === "rules") {
      void remoteRules().then(
        (rules) =>
          sendResponse({
            rules: rules ? { mention: rules.mention, selectors: { ...rules.selectors } } : null,
          }),
        () => sendResponse({ rules: null }),
      );
      return true;
    }
    if (xRequest.action === "status") {
      void (async () => {
        const config = await readConfig();
        if (!config.serverUrl || !config.authToken) {
          sendResponse({
            ready: false,
            reason: "signed-out",
            hint: "Connect Buding-Code in the browser extension first.",
          });
          return;
        }
        const panelStatus = await askPanel(xRequest, decodeXStatus);
        if (panelStatus) {
          if (panelStatus.labels) {
            await chrome.storage.local
              .set({ [X_LABELS_KEY]: { ...panelStatus.labels } })
              .catch(() => undefined);
          }
          sendResponse(panelStatus);
          return;
        }
        sendResponse({
          ready: false,
          reason: "panel-connecting",
          hint: "Open the Buding-Code side panel to enable X replies.",
        });
      })();
      return true;
    }
    void queuePost(xRequest.payload).catch(() => undefined);
    sendResponse({ queued: true });
    return undefined;
  }

  if (!fromExtension || !isDynamicRecord(message)) return undefined;

  const dictationRequest = decodeDictationRequest(message, DICTATION_MESSAGE);
  if (dictationRequest) {
    if (dictationRequest.action === "start") {
      void handleDictationStart().then(sendResponse, () =>
        sendResponse({
          ok: false,
          code: "failed",
          error: "Could not start voice dictation.",
        }),
      );
      return true;
    }
    if (dictationRequest.action === "stop") {
      void handleDictationStop().then(sendResponse, () =>
        sendResponse({
          ok: false,
          code: "failed",
          error: "Voice transcription failed.",
        }),
      );
      return true;
    }
    if (dictationRequest.action === "cancel") {
      void handleDictationCancel().then(sendResponse, () => sendResponse({ ok: true }));
      return true;
    }
    if (dictationRequest.action === "openMicrophonePermission") {
      void openMicrophonePermissionTab().then(
        () => sendResponse({ ok: true }),
        () => sendResponse({ ok: false }),
      );
      return true;
    }
  }

  if (message.kind === OUTBOX_FLUSH_MESSAGE) {
    void flushOutbox(true).then(
      () => sendResponse({ ok: true }),
      () => sendResponse({ ok: false }),
    );
    return true;
  }

  if (!isString(message.type)) return undefined;

  switch (message.type) {
    case "connect": {
      const serverUrl = isString(message.serverUrl) ? message.serverUrl : undefined;
      const authToken = isString(message.authToken) ? message.authToken : undefined;
      const serverName = isString(message.serverName) ? message.serverName : undefined;
      const accountLabel = isString(message.accountLabel) ? message.accountLabel : undefined;
      const sharingEnabled = isBoolean(message.sharingEnabled) ? message.sharingEnabled : true;
      void (async () => {
        if (serverUrl !== undefined) {
          await upsertSavedServer({
            serverUrl,
            ...(authToken !== undefined ? { authToken } : {}),
            ...(serverName !== undefined ? { name: serverName } : {}),
            ...(accountLabel !== undefined ? { accountLabel } : {}),
            sharingEnabled,
            setActive: true,
          });
        }
        await bridge.connect({
          ...(serverUrl !== undefined ? { serverUrl } : {}),
          ...(authToken !== undefined ? { authToken } : {}),
          sharingEnabled,
        });
        void remoteRules(true).catch(() => undefined);
        sendResponse({ ok: true });
      })().catch((error: unknown) =>
        sendResponse({
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        }),
      );
      return true;
    }
    case "selectServer": {
      if (!isString(message.serverId)) return undefined;
      void (async () => {
        const selected = await selectSavedServer(message.serverId as string);
        if (!selected) {
          sendResponse({ ok: false, error: "Server not found." });
          return;
        }
        if (selected.authToken) {
          const cfg = await readConfig();
          await bridge.connect({
            serverUrl: selected.serverUrl,
            authToken: selected.authToken,
            sharingEnabled: cfg.sharingEnabled,
          });
          void remoteRules(true).catch(() => undefined);
        } else {
          await bridge.disconnect();
        }
        sendResponse({ ok: true, server: selected });
      })().catch((error: unknown) =>
        sendResponse({
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        }),
      );
      return true;
    }
    case "signOutServer": {
      const serverId = isString(message.serverId) ? message.serverId : null;
      void (async () => {
        const targetId = serverId ?? (await readActiveServerId());
        const activeId = await readActiveServerId();
        if (targetId) {
          await signOutSavedServer(targetId);
        }
        if (!targetId || targetId === activeId) {
          await bridge.disconnect();
        }
        sendResponse({ ok: true });
      })().catch((error: unknown) =>
        sendResponse({
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        }),
      );
      return true;
    }
    case "removeServer": {
      if (!isString(message.serverId)) return undefined;
      void (async () => {
        const { activeServer } = await removeSavedServer(message.serverId as string);
        if (activeServer?.authToken) {
          const cfg = await readConfig();
          await bridge.connect({
            serverUrl: activeServer.serverUrl,
            authToken: activeServer.authToken,
            sharingEnabled: cfg.sharingEnabled,
          });
        } else {
          await bridge.disconnect();
        }
        sendResponse({ ok: true });
      })().catch((error: unknown) =>
        sendResponse({
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        }),
      );
      return true;
    }
    case "setSharing": {
      if (!isBoolean(message.enabled)) return undefined;
      void bridge.setSharingEnabled(message.enabled).then(
        () => sendResponse({ ok: true }),
        (error: unknown) =>
          sendResponse({
            ok: false,
            error: error instanceof Error ? error.message : String(error),
          }),
      );
      return true;
    }
    case "setXAgentId": {
      if (!isString(message.agentId)) return undefined;
      void (async () => {
        const cfg = await readConfig();
        await writeConfig({ xAgentId: message.agentId as string });
        if (cfg.serverUrl) {
          await upsertSavedServer({
            serverUrl: cfg.serverUrl,
            xAgentId: message.agentId as string,
            setActive: false,
          });
        }
        sendResponse({ ok: true });
      })().catch((error: unknown) =>
        sendResponse({
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        }),
      );
      return true;
    }
    case "refreshXRules": {
      void remoteRules(true).then(
        (rules) => sendResponse({ ok: true, rules }),
        (error: unknown) =>
          sendResponse({
            ok: false,
            error: error instanceof Error ? error.message : String(error),
          }),
      );
      return true;
    }
    case "openSidePanel": {
      const windowId =
        typeof message.windowId === "number" && Number.isSafeInteger(message.windowId)
          ? message.windowId
          : undefined;
      openPanel(windowId);
      sendResponse({ ok: true });
      return undefined;
    }
    case "openPopoutWindow": {
      void openPanelWindow().then(
        () => sendResponse({ ok: true }),
        (error: unknown) =>
          sendResponse({
            ok: false,
            error: error instanceof Error ? error.message : String(error),
          }),
      );
      return true;
    }
    case "disconnect": {
      void bridge.disconnect().then(
        () => sendResponse({ ok: true }),
        (error: unknown) =>
          sendResponse({
            ok: false,
            error: error instanceof Error ? error.message : String(error),
          }),
      );
      return true;
    }
    case "refreshTabs": {
      void bridge.refreshTabs().then(
        () => sendResponse({ ok: true }),
        (error: unknown) =>
          sendResponse({
            ok: false,
            error: error instanceof Error ? error.message : String(error),
          }),
      );
      return true;
    }
    case "answerAsk": {
      if (
        !isString(message.id) ||
        !isString(message.choice) ||
        !(ASK_CHOICES as readonly string[]).includes(message.choice)
      ) {
        return undefined;
      }
      bridge.answerAsk(message.id, message.choice as AskChoice);
      sendResponse({ ok: true });
      return undefined;
    }
    case "removeAllowedSite": {
      if (!isString(message.origin)) return undefined;
      void removeAllowedSite(message.origin).then(
        () => sendResponse({ ok: true }),
        (error: unknown) =>
          sendResponse({
            ok: false,
            error: error instanceof Error ? error.message : String(error),
          }),
      );
      return true;
    }
    case "approvePendingSignIn": {
      void (async () => {
        const pending = await readPendingExternalSignIn();
        if (!pending) {
          sendResponse({ ok: false, error: "No pending sign-in request." });
          return;
        }
        await clearPendingExternalSignIn();
        await upsertSavedServer({
          serverUrl: pending.serverUrl,
          authToken: pending.authToken,
          accountLabel: pending.senderOrigin,
          sharingEnabled: pending.sharingEnabled,
          setActive: true,
        });
        await bridge.connect({
          serverUrl: pending.serverUrl,
          authToken: pending.authToken,
          sharingEnabled: pending.sharingEnabled,
        });
        void remoteRules(true).catch(() => undefined);
        sendResponse({ ok: true });
      })().catch((error: unknown) =>
        sendResponse({
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        }),
      );
      return true;
    }
    case "dismissPendingSignIn": {
      void clearPendingExternalSignIn().then(
        () => sendResponse({ ok: true }),
        (error: unknown) =>
          sendResponse({
            ok: false,
            error: error instanceof Error ? error.message : String(error),
          }),
      );
      return true;
    }
    default:
      return undefined;
  }
});

chrome.runtime.onMessageExternal.addListener((message, sender, sendResponse) => {
  const decoded = decodeExternalExtensionRequest(message, sender);
  if (!decoded.ok) {
    sendResponse({ ok: false, error: decoded.error });
    return undefined;
  }

  const request = decoded.request;
  if (request.type === EXTERNAL_PING_TYPE) {
    void readConfig().then(
      (config) => {
        const connected = Boolean(config.serverUrl && config.authToken);
        const revealServerUrl =
          connected && isAllowedExternalSignInOrigin(request.senderOrigin, config.serverUrl);
        sendResponse({
          ok: true,
          extensionId: chrome.runtime.id,
          version: chrome.runtime.getManifest().version,
          connected,
          ...(revealServerUrl ? { serverUrl: config.serverUrl } : {}),
        });
      },
      () => sendResponse({ ok: false, error: "Failed to read extension status." }),
    );
    return true;
  }

  void (async () => {
    const existing = await readConfig();
    const savedServers = await readSavedServers();
    const sharingEnabled = request.sharingEnabled ?? existing.sharingEnabled;
    const switchingServer =
      Boolean(existing.serverUrl && existing.authToken) &&
      existing.serverUrl !== request.serverUrl &&
      !savedServers.some((entry) => entry.serverUrl === request.serverUrl && !entry.authToken);

    if (switchingServer) {
      await writePendingExternalSignIn({
        senderOrigin: request.senderOrigin,
        serverUrl: request.serverUrl,
        authToken: request.authToken,
        sharingEnabled,
        receivedAt: Date.now(),
      });
      openPanel(sender.tab?.windowId);
      sendResponse({ ok: true, status: "pending-approval" });
      return;
    }

    await clearPendingExternalSignIn();
    await upsertSavedServer({
      serverUrl: request.serverUrl,
      authToken: request.authToken,
      accountLabel: request.senderOrigin,
      sharingEnabled,
      setActive: true,
    });
    await bridge.connect({
      serverUrl: request.serverUrl,
      authToken: request.authToken,
      sharingEnabled,
    });
    void remoteRules(true).catch(() => undefined);
    sendResponse({ ok: true, status: "connected" });
  })().catch((error: unknown) =>
    sendResponse({
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    }),
  );
  return true;
});
