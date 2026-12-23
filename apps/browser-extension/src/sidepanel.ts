// oxlint-disable effecttsgo/global-date, effecttsgo/crypto-random-uuid -- Standalone Chrome MV3 side panel runs outside the Effect runtime.
import {
  X_PAGE_RULES_DEFAULT,
  decodeXPageRules,
} from "../../../packages/contracts/src/openbotBrowserExtensionX.ts";
import {
  type ChatAttachmentPayload,
  type ComposerAttachment,
  discardPendingAttachment,
  extractClipboardFiles,
  formatAttachmentSize,
  toChatAttachmentPayload,
  uploadComposerAttachment,
  validateComposerAttachment,
} from "./attachments.ts";
import {
  DICTATION_MESSAGE,
  DICTATION_WAVE_BAR_COUNT,
  type DictationPhase,
  type DictationTarget,
  MICROPHONE_GRANTED_MESSAGE,
  type WebSpeechDictationSession,
  appendVoiceTranscript,
  decodeDictationEvent,
  decodeDictationStopResponse,
  formatDictationDuration,
  getWebSpeechRecognitionCtor,
  isDictationErrorResult,
  startWebSpeechDictation,
} from "./dictation.ts";
import {
  PENDING_SIGN_IN_KEY,
  type PendingExternalSignIn,
  readPendingExternalSignIn,
} from "./external-auth.ts";
import { type AskChoice, type BrowserAsk, isDynamicRecord, isString } from "./protocol.ts";
import {
  OpenBotRpcClient,
  type RpcAgentTask,
  type RpcAgentTaskMessage,
  type RpcBotSummary,
  type RpcChannelPage,
  type RpcChannelSummary,
  type RpcConnectionStatus,
  type RpcSidebarPin,
  decodeAgentTaskMessages,
  decodeAgentTasks,
  decodeBotList,
  decodeChannelList,
  decodeChannelPage,
  decodeSidebarPins,
} from "./rpc-client.ts";
import {
  type BotAccessMode,
  type BotBusyMessageMode,
  type BotRuntimeMode,
  type BotTaskLimit,
  OPENBOT_AVATAR_HUES,
  type OpenBotAvatarHue,
  type SidePanelRoute,
  activeChannelWorkerNames,
  buildCreateBotPayload,
  buildCreateChannelPayload,
  buildUpdateBotPayload,
  filterBotsForQuery,
  filterChannelsForQuery,
  formatOutboxAge,
  formatOutboxCountdown,
  isOpenBotAvatarHue,
  openTasksForBot,
  parseHomeQuery,
  resolvePinnedItems,
  visibleChannelMessages,
} from "./sidepanel-state.ts";
import {
  ASKS_KEY,
  CONFIG_KEY,
  type ExtensionConfig,
  type ExtensionStatus,
  SITES_KEY,
  STATUS_KEY,
  X_RULES_KEY,
  normalizeServerUrl,
  readAllowedSites,
  readAsks,
  readConfig,
  readStatus,
  takeChatToOpen,
} from "./storage.ts";
import { type XTarget, resolveXAgent, xSend, xServerFailed, xStatus } from "./x-agent.ts";
import {
  OPEN_X_CHAT_MESSAGE,
  OUTBOX_FLUSH_MESSAGE,
  PANEL_PORT,
  PANEL_WINDOW_MESSAGE,
  X_PANEL_MESSAGE,
  type XSendResult,
  type XStatusAnswer,
  decodeXRequest,
} from "./x-messages.ts";
import { OUTBOX_KEY, type QueuedPost, readOutbox } from "./x-outbox.ts";

const backBtn = document.getElementById("sp-back-btn") as HTMLButtonElement;
const titleEl = document.getElementById("sp-title") as HTMLHeadingElement;
const subtitleEl = document.getElementById("sp-subtitle") as HTMLParagraphElement;
const statusPill = document.getElementById("sp-status-pill") as HTMLSpanElement;
const settingsBtn = document.getElementById("sp-settings-btn") as HTMLButtonElement;
const pendingSignInSection = document.getElementById("sp-pending-signin") as HTMLElement;
const pendingSignInDetail = document.getElementById("sp-pending-signin-detail") as HTMLSpanElement;
const pendingSignInDismissBtn = document.getElementById(
  "sp-pending-signin-dismiss",
) as HTMLButtonElement;
const pendingSignInApproveBtn = document.getElementById(
  "sp-pending-signin-approve",
) as HTMLButtonElement;
const asksSection = document.getElementById("sp-asks") as HTMLElement;
const asksList = document.getElementById("sp-asks-list") as HTMLDivElement;
const bannerSection = document.getElementById("sp-banner") as HTMLElement;
const bannerText = document.getElementById("sp-banner-text") as HTMLSpanElement;
const bannerSettingsBtn = document.getElementById("sp-banner-settings") as HTMLButtonElement;

const viewHome = document.getElementById("view-home") as HTMLElement;
const viewChannel = document.getElementById("view-channel") as HTMLElement;
const viewBot = document.getElementById("view-bot") as HTMLElement;
const viewNewBot = document.getElementById("view-new-bot") as HTMLElement;
const viewNewChannel = document.getElementById("view-new-channel") as HTMLElement;
const viewBotSettings = document.getElementById("view-bot-settings") as HTMLElement;
const viewSettings = document.getElementById("view-settings") as HTMLElement;

const outboxSection = document.getElementById("sp-outbox") as HTMLElement;
const outboxHead = document.getElementById("sp-outbox-head") as HTMLButtonElement;
const outboxCount = document.getElementById("sp-outbox-count") as HTMLSpanElement;
const outboxTitle = document.getElementById("sp-outbox-title") as HTMLSpanElement;
const outboxBody = document.getElementById("sp-outbox-body") as HTMLDivElement;
const outboxList = document.getElementById("sp-outbox-list") as HTMLUListElement;
const outboxFoot = document.getElementById("sp-outbox-foot") as HTMLParagraphElement;
const outboxSendBtn = document.getElementById("sp-outbox-send") as HTMLButtonElement;

const homePinsSection = document.getElementById("home-pins-section") as HTMLDivElement;
const homePins = document.getElementById("home-pins") as HTMLDivElement;
const homeNewChannelBtn = document.getElementById("home-new-channel") as HTMLButtonElement;
const homeChannels = document.getElementById("home-channels") as HTMLUListElement;
const homeNewBotBtn = document.getElementById("home-new-bot") as HTMLButtonElement;
const homeBots = document.getElementById("home-bots") as HTMLUListElement;
const homeSearchForm = document.getElementById("home-search-form") as HTMLFormElement;
const homeSearchInput = document.getElementById("home-search-input") as HTMLInputElement;

const channelRecipient = document.getElementById("channel-recipient") as HTMLSelectElement;
const channelWorkers = document.getElementById("channel-workers") as HTMLSpanElement;
const channelMessages = document.getElementById("channel-messages") as HTMLDivElement;
const channelError = document.getElementById("channel-error") as HTMLDivElement;
const channelAttachmentsEl = document.getElementById("channel-attachments") as HTMLDivElement;
const channelFileInput = document.getElementById("channel-file-input") as HTMLInputElement;
const channelAttachBtn = document.getElementById("channel-attach-btn") as HTMLButtonElement;
const channelForm = document.getElementById("channel-form") as HTMLFormElement;
const channelDictationStrip = document.getElementById("channel-dictation-strip") as HTMLDivElement;
const channelDictationTime = document.getElementById("channel-dictation-time") as HTMLSpanElement;
const channelDictationWave = document.getElementById("channel-dictation-wave") as HTMLDivElement;
const channelDictationCancelBtn = document.getElementById(
  "channel-dictation-cancel",
) as HTMLButtonElement;
const channelInput = document.getElementById("channel-input") as HTMLTextAreaElement;
const channelMicBtn = document.getElementById("channel-mic-btn") as HTMLButtonElement;
const channelSendBtn = document.getElementById("channel-send") as HTMLButtonElement;

const botThreadSelect = document.getElementById("bot-thread-select") as HTMLSelectElement;
const botNewThreadBtn = document.getElementById("bot-new-thread") as HTMLButtonElement;
const botSettingsBtn = document.getElementById("bot-settings-btn") as HTMLButtonElement;
const botStopTaskBtn = document.getElementById("bot-stop-task") as HTMLButtonElement;
const botProgress = document.getElementById("bot-progress") as HTMLDivElement;
const botMessages = document.getElementById("bot-messages") as HTMLDivElement;
const botError = document.getElementById("bot-error") as HTMLDivElement;
const botAttachmentsEl = document.getElementById("bot-attachments") as HTMLDivElement;
const botFileInput = document.getElementById("bot-file-input") as HTMLInputElement;
const botAttachBtn = document.getElementById("bot-attach-btn") as HTMLButtonElement;
const botForm = document.getElementById("bot-form") as HTMLFormElement;
const botDictationStrip = document.getElementById("bot-dictation-strip") as HTMLDivElement;
const botDictationTime = document.getElementById("bot-dictation-time") as HTMLSpanElement;
const botDictationWave = document.getElementById("bot-dictation-wave") as HTMLDivElement;
const botDictationCancelBtn = document.getElementById("bot-dictation-cancel") as HTMLButtonElement;
const botInput = document.getElementById("bot-input") as HTMLTextAreaElement;
const botMicBtn = document.getElementById("bot-mic-btn") as HTMLButtonElement;
const botSendBtn = document.getElementById("bot-send") as HTMLButtonElement;

const newBotForm = document.getElementById("new-bot-form") as HTMLFormElement;
const newBotError = document.getElementById("new-bot-error") as HTMLDivElement;
const newBotName = document.getElementById("new-bot-name") as HTMLInputElement;
const newBotTitle = document.getElementById("new-bot-title") as HTMLInputElement;
const newBotDuties = document.getElementById("new-bot-duties") as HTMLTextAreaElement;
const newBotHuesEl = document.getElementById("new-bot-hues") as HTMLDivElement;
const newBotRuntimeMode = document.getElementById("new-bot-runtime-mode") as HTMLSelectElement;
const newBotCancelBtn = document.getElementById("new-bot-cancel") as HTMLButtonElement;
const newBotSubmitBtn = document.getElementById("new-bot-submit") as HTMLButtonElement;

const newChannelForm = document.getElementById("new-channel-form") as HTMLFormElement;
const newChannelError = document.getElementById("new-channel-error") as HTMLDivElement;
const newChannelName = document.getElementById("new-channel-name") as HTMLInputElement;
const newChannelTitle = document.getElementById("new-channel-title") as HTMLInputElement;
const newChannelInstructions = document.getElementById(
  "new-channel-instructions",
) as HTMLTextAreaElement;
const newChannelMemberSearch = document.getElementById(
  "new-channel-member-search",
) as HTMLInputElement;
const newChannelMembersEl = document.getElementById("new-channel-members") as HTMLDivElement;
const newChannelLead = document.getElementById("new-channel-lead") as HTMLSelectElement;
const newChannelCancelBtn = document.getElementById("new-channel-cancel") as HTMLButtonElement;
const newChannelSubmitBtn = document.getElementById("new-channel-submit") as HTMLButtonElement;

const botSettingsForm = document.getElementById("bot-settings-form") as HTMLFormElement;
const botSettingsError = document.getElementById("bot-settings-error") as HTMLDivElement;
const botSettingsName = document.getElementById("bot-settings-name") as HTMLInputElement;
const botSettingsTitle = document.getElementById("bot-settings-title") as HTMLInputElement;
const botSettingsHuesEl = document.getElementById("bot-settings-hues") as HTMLDivElement;
const botSettingsRuntimeMode = document.getElementById(
  "bot-settings-runtime-mode",
) as HTMLSelectElement;
const botSettingsAccess = document.getElementById("bot-settings-access") as HTMLSelectElement;
const botSettingsBusyMode = document.getElementById("bot-settings-busy-mode") as HTMLSelectElement;
const botSettingsTaskLimit = document.getElementById(
  "bot-settings-task-limit",
) as HTMLSelectElement;
const botSettingsFastMode = document.getElementById("bot-settings-fast-mode") as HTMLInputElement;
const botSettingsInstructionsMeta = document.getElementById(
  "bot-settings-instructions-meta",
) as HTMLParagraphElement;
const botSettingsInstructions = document.getElementById(
  "bot-settings-instructions",
) as HTMLTextAreaElement;
const botSettingsCancelBtn = document.getElementById("bot-settings-cancel") as HTMLButtonElement;
const botSettingsSubmitBtn = document.getElementById("bot-settings-submit") as HTMLButtonElement;

const settingsExtId = document.getElementById("settings-ext-id") as HTMLParagraphElement;
const settingsCopyExtIdBtn = document.getElementById("settings-copy-ext-id") as HTMLButtonElement;
const settingsConfigForm = document.getElementById("settings-config-form") as HTMLFormElement;
const settingsServerUrl = document.getElementById("settings-server-url") as HTMLInputElement;
const settingsAuthToken = document.getElementById("settings-auth-token") as HTMLInputElement;
const settingsToggleToken = document.getElementById("settings-toggle-token") as HTMLButtonElement;
const settingsDisconnect = document.getElementById("settings-disconnect") as HTMLButtonElement;
const settingsSharingToggle = document.getElementById(
  "settings-sharing-toggle",
) as HTMLButtonElement;
const settingsSharingMeta = document.getElementById(
  "settings-sharing-meta",
) as HTMLParagraphElement;
const settingsSitesList = document.getElementById("settings-sites-list") as HTMLUListElement;
const settingsRefreshXRules = document.getElementById(
  "settings-refresh-x-rules",
) as HTMLButtonElement;
const settingsXRulesMeta = document.getElementById("settings-x-rules-meta") as HTMLParagraphElement;
const settingsXAgent = document.getElementById("settings-x-agent") as HTMLSelectElement;

const rpc = new OpenBotRpcClient();

let route: SidePanelRoute = { kind: "home" };
let config: ExtensionConfig = {
  serverUrl: "",
  authToken: "",
  sessionId: "",
  sharingEnabled: true,
  xAgentId: "",
};
let bridgeStatus: ExtensionStatus = {
  state: "",
  chromeKey: "",
  lastSyncAt: "",
  lastError: "",
  activeCommands: 0,
  tabs: [],
};
let rpcStatus: RpcConnectionStatus = { phase: "disconnected", error: "" };
let pendingSignIn: PendingExternalSignIn | null = null;
let asks: BrowserAsk[] = [];
let allowedSites: string[] = [];
let outboxPosts: QueuedPost[] = [];
let outboxExpanded = false;
let outboxFlushing = false;
let xRulesMention = X_PAGE_RULES_DEFAULT.mention;
let xRulesHashText = "";

let bots: RpcBotSummary[] = [];
let channels: RpcChannelSummary[] = [];
let pins: RpcSidebarPin[] = [];
let agentTasks: RpcAgentTask[] = [];
let activeChannelPage: RpcChannelPage | null = null;
let unsubscribeChannel: (() => void) | null = null;
let activeBotMessages: RpcAgentTaskMessage[] = [];
let loadingBotMessagesFor: string | null = null;
let channelSending = false;
let botSending = false;
let settingsHydrated = false;
let lastConnectedCredentials = "";
let disconnectedCredentials: string | null = null;

// Composer attachment state for channel and bot chat screens.
let channelAttachments: ComposerAttachment[] = [];
let botAttachments: ComposerAttachment[] = [];

// Voice dictation state shared across channel and bot composers.
let dictationPhase: DictationPhase = "idle";
let dictationTarget: DictationTarget | null = null;
let dictationMode: "offscreen" | "web-speech" = "offscreen";
let dictationSeconds = 0;
let dictationLevels: number[] = new Array<number>(DICTATION_WAVE_BAR_COUNT).fill(0);
let dictationGeneration = 0;
let serverSpeechUnavailable = false;
let webSpeechSession: WebSpeechDictationSession | null = null;
let webSpeechTimer: number | undefined;

const CHANNEL_PLACEHOLDER = channelInput.placeholder;
const BOT_PLACEHOLDER = botInput.placeholder;

function dictationElements(target: DictationTarget) {
  return target === "channel"
    ? {
        strip: channelDictationStrip,
        time: channelDictationTime,
        wave: channelDictationWave,
        input: channelInput,
        micBtn: channelMicBtn,
        errorEl: channelError,
        placeholder: CHANNEL_PLACEHOLDER,
      }
    : {
        strip: botDictationStrip,
        time: botDictationTime,
        wave: botDictationWave,
        input: botInput,
        micBtn: botMicBtn,
        errorEl: botError,
        placeholder: BOT_PLACEHOLDER,
      };
}

function renderDictationComposer(target: DictationTarget, uploading: boolean): void {
  const els = dictationElements(target);
  const activeHere = dictationTarget === target;
  const recording = activeHere && dictationPhase === "recording";
  const transcribing = activeHere && dictationPhase === "transcribing";
  const starting = activeHere && dictationPhase === "starting";

  els.strip.classList.toggle("hidden", !recording);
  els.input.classList.toggle("hidden", recording);
  els.input.readOnly = transcribing;
  els.input.placeholder = transcribing ? "Transcribing…" : els.placeholder;

  if (recording) {
    els.time.textContent = formatDictationDuration(dictationSeconds);
    els.wave.replaceChildren();
    for (let i = 0; i < dictationLevels.length; i += 1) {
      const bar = document.createElement("span");
      bar.className = "sp-dictation-bar";
      const level = dictationLevels[i] ?? 0;
      const heightPx = Math.round(3 + 17 * Math.min(1, level * 1.4));
      bar.style.height = `${heightPx}px`;
      bar.style.opacity = String(Math.min(1, (i + 1) / 5));
      els.wave.append(bar);
    }
  }

  const canDictate =
    (rpcStatus.phase === "connected" && Boolean(config.serverUrl && config.authToken)) ||
    getWebSpeechRecognitionCtor() !== null;
  els.micBtn.dataset.active = recording ? "true" : "false";
  els.micBtn.setAttribute("aria-pressed", recording ? "true" : "false");
  els.micBtn.setAttribute(
    "aria-label",
    recording ? "Stop voice dictation" : "Start voice dictation",
  );
  els.micBtn.disabled =
    starting ||
    transcribing ||
    uploading ||
    (!activeHere && dictationPhase !== "idle") ||
    (!recording && !canDictate);
}

function insertDictatedText(target: DictationTarget, text: string): void {
  const els = dictationElements(target);
  els.input.value = appendVoiceTranscript(els.input.value, text);
  els.input.focus();
}

function stopWebSpeechTimer(): void {
  if (webSpeechTimer !== undefined) {
    window.clearInterval(webSpeechTimer);
    webSpeechTimer = undefined;
  }
}

function resetDictationState(): void {
  stopWebSpeechTimer();
  webSpeechSession = null;
  dictationPhase = "idle";
  dictationTarget = null;
  dictationSeconds = 0;
  dictationLevels = new Array<number>(DICTATION_WAVE_BAR_COUNT).fill(0);
}

function cancelDictation(): void {
  if (dictationPhase === "idle") return;
  dictationGeneration += 1;
  const mode = dictationMode;
  if (mode === "web-speech") {
    webSpeechSession?.cancel();
  } else {
    void chrome.runtime
      .sendMessage({ kind: DICTATION_MESSAGE, action: "cancel" })
      .catch(() => undefined);
  }
  resetDictationState();
  render();
}

function startWebSpeechFallback(target: DictationTarget, generation: number): boolean {
  const ctor = getWebSpeechRecognitionCtor();
  if (!ctor) return false;
  const els = dictationElements(target);
  dictationMode = "web-speech";
  dictationTarget = target;
  dictationSeconds = 0;
  dictationLevels = new Array<number>(DICTATION_WAVE_BAR_COUNT).fill(0.18);
  dictationPhase = "recording";
  render();

  const startedAt = Date.now();
  webSpeechTimer = window.setInterval(() => {
    if (generation !== dictationGeneration || dictationPhase !== "recording") return;
    dictationSeconds = Math.floor((Date.now() - startedAt) / 1_000);
    const pulse = 0.25 + (dictationSeconds % 3) * 0.2;
    dictationLevels = [...dictationLevels.slice(1), pulse];
    render();
  }, 1_000);

  try {
    webSpeechSession = startWebSpeechDictation({
      ctor,
      onTranscript: (text) => {
        if (generation !== dictationGeneration) return;
        insertDictatedText(target, text);
      },
      onError: (code, message) => {
        if (generation !== dictationGeneration) return;
        if (code === "permission-denied") {
          void chrome.runtime
            .sendMessage({ kind: DICTATION_MESSAGE, action: "openMicrophonePermission" })
            .catch(() => undefined);
        }
        showInlineError(els.errorEl, message);
      },
      onEnd: () => {
        if (generation !== dictationGeneration) return;
        resetDictationState();
        render();
      },
    });
    return true;
  } catch {
    resetDictationState();
    render();
    return false;
  }
}

async function startDictation(target: DictationTarget): Promise<void> {
  if (dictationPhase !== "idle") return;
  const generation = ++dictationGeneration;
  const els = dictationElements(target);
  showInlineError(els.errorEl, "");

  const serverReady =
    !serverSpeechUnavailable &&
    rpcStatus.phase === "connected" &&
    Boolean(config.serverUrl && config.authToken);

  if (!serverReady) {
    if (!startWebSpeechFallback(target, generation)) {
      showInlineError(
        els.errorEl,
        "Connect to Buding-Code server or use a browser supporting Web Speech to dictate.",
      );
    }
    return;
  }

  dictationMode = "offscreen";
  dictationTarget = target;
  dictationSeconds = 0;
  dictationLevels = new Array<number>(DICTATION_WAVE_BAR_COUNT).fill(0);
  dictationPhase = "starting";
  render();

  const response = await chrome.runtime
    .sendMessage({ kind: DICTATION_MESSAGE, action: "start" })
    .catch(() => null);
  if (generation !== dictationGeneration) return;

  if (isDynamicRecord(response) && response.ok === true) {
    dictationPhase = "recording";
    render();
    return;
  }

  if (isDictationErrorResult(response) && response.code === "unavailable") {
    serverSpeechUnavailable = true;
    if (startWebSpeechFallback(target, generation)) return;
  }

  resetDictationState();
  showInlineError(
    els.errorEl,
    isDictationErrorResult(response) ? response.error : "Could not start voice dictation.",
  );
  render();
}

async function stopDictation(): Promise<void> {
  if (dictationPhase !== "recording" || !dictationTarget) return;
  const target = dictationTarget;
  const els = dictationElements(target);
  const generation = dictationGeneration;

  if (dictationMode === "web-speech") {
    dictationPhase = "transcribing";
    stopWebSpeechTimer();
    render();
    webSpeechSession?.stop();
    return;
  }

  dictationPhase = "transcribing";
  render();

  const raw = await chrome.runtime
    .sendMessage({ kind: DICTATION_MESSAGE, action: "stop" })
    .catch(() => null);
  if (generation !== dictationGeneration) return;

  const decoded = decodeDictationStopResponse(raw);
  resetDictationState();

  if (decoded?.ok) {
    insertDictatedText(target, decoded.text);
  } else if (decoded) {
    if (decoded.code === "unavailable") {
      serverSpeechUnavailable = true;
      const hint = getWebSpeechRecognitionCtor()
        ? `${decoded.error} Click the microphone again to use browser speech recognition.`
        : decoded.error;
      showInlineError(els.errorEl, hint);
    } else {
      showInlineError(els.errorEl, decoded.error);
    }
  } else {
    showInlineError(els.errorEl, "Voice transcription failed.");
  }
  render();
}

function toggleDictation(target: DictationTarget): void {
  if (dictationPhase === "recording" && dictationTarget === target) {
    void stopDictation();
    return;
  }
  if (dictationPhase === "idle") {
    void startDictation(target);
  }
}

// Form states for Create Bot, Create Channel, and Bot Settings screens.
let newBotHue: OpenBotAvatarHue | null = 215;
let newBotBusy = false;

let newChannelSelectedMemberIds = new Set<string>();
let newChannelBusy = false;

let botSettingsHue: OpenBotAvatarHue | null = null;
let botSettingsExpectedInstructions = "";
let botSettingsInstructionsLoaded = false;
let botSettingsInstructionsFor: string | null = null;
let botSettingsBusy = false;

function clearAttachments(
  list: ComposerAttachment[],
  discardRemote: boolean,
): ComposerAttachment[] {
  for (const item of list) {
    if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
    if (discardRemote && item.id) {
      discardPendingAttachment(item.id, (tag, payload) => rpc.call(tag, payload));
    }
  }
  return [];
}

function clearWorkspaceData(): void {
  unsubscribeChannel?.();
  unsubscribeChannel = null;
  channelAttachments = clearAttachments(channelAttachments, false);
  botAttachments = clearAttachments(botAttachments, false);
  bots = [];
  channels = [];
  pins = [];
  agentTasks = [];
  activeChannelPage = null;
  activeBotMessages = [];
  loadingBotMessagesFor = null;
  lastConnectedCredentials = "";
}

const PHASE_LABELS: Record<RpcConnectionStatus["phase"], string> = {
  connected: "Connected",
  connecting: "Connecting",
  "auth-limited": "Bridge Only",
  error: "Error",
  disconnected: "Offline",
};

function avatarBg(hue: number | null | undefined, customColor?: string | null): string {
  if (customColor && customColor.startsWith("#")) return customColor;
  const resolved = typeof hue === "number" && Number.isFinite(hue) ? hue : 270;
  return `hsl(${resolved} 68% 48%)`;
}

function showInlineError(el: HTMLDivElement, message: string): void {
  el.textContent = message;
  el.classList.toggle("hidden", !message);
}

function renderHueSwatches(
  container: HTMLDivElement,
  selected: OpenBotAvatarHue | null,
  onSelect: (hue: OpenBotAvatarHue) => void,
): void {
  container.replaceChildren();
  for (const hue of OPENBOT_AVATAR_HUES) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "sp-hue-swatch";
    btn.style.background = avatarBg(hue);
    btn.setAttribute("role", "radio");
    btn.setAttribute("aria-label", `Color ${hue}`);
    btn.setAttribute("aria-checked", selected === hue ? "true" : "false");
    btn.addEventListener("click", () => onSelect(hue));
    container.append(btn);
  }
}

function renderAttachmentStrip(
  container: HTMLDivElement,
  items: readonly ComposerAttachment[],
  onRemove: (localId: string) => void,
): void {
  container.replaceChildren();
  if (items.length === 0) {
    container.classList.add("hidden");
    return;
  }
  container.classList.remove("hidden");
  for (const item of items) {
    const chip = document.createElement("div");
    chip.className = item.status === "error" ? "sp-att-chip sp-att-chip-error" : "sp-att-chip";

    if (item.type === "image" && item.previewUrl) {
      const img = document.createElement("img");
      img.className = "sp-att-thumb";
      img.src = item.previewUrl;
      img.alt = item.name;
      chip.append(img);
    }

    const meta = document.createElement("div");
    meta.className = "sp-att-meta";

    const name = document.createElement("span");
    name.className = "sp-att-name";
    name.textContent = item.name;

    const sub = document.createElement("span");
    sub.className = "sp-att-sub";
    sub.textContent =
      item.status === "uploading"
        ? "Uploading…"
        : item.status === "error"
          ? (item.error ?? "Failed")
          : formatAttachmentSize(item.sizeBytes);

    meta.append(name, sub);

    const removeBtn = document.createElement("button");
    removeBtn.type = "button";
    removeBtn.className = "sp-att-remove";
    removeBtn.setAttribute("aria-label", `Remove ${item.name}`);
    removeBtn.textContent = "×";
    removeBtn.addEventListener("click", () => onRemove(item.localId));

    chip.append(meta, removeBtn);
    container.append(chip);
  }
}

function addComposerFiles(target: "channel" | "bot", files: readonly File[]): void {
  if (files.length === 0) return;
  const errorEl = target === "channel" ? channelError : botError;
  if (rpcStatus.phase !== "connected" || !config.serverUrl) {
    showInlineError(errorEl, "Connect to Buding-Code before attaching files.");
    return;
  }
  showInlineError(errorEl, "");

  for (const file of files) {
    const currentList = target === "channel" ? channelAttachments : botAttachments;
    const validated = validateComposerAttachment(file, currentList.length);
    if (!validated.ok) {
      showInlineError(errorEl, validated.error);
      continue;
    }

    const localId = crypto.randomUUID();
    const previewUrl = validated.type === "image" ? URL.createObjectURL(file) : null;
    const entry: ComposerAttachment = {
      localId,
      id: null,
      type: validated.type,
      name: validated.name,
      mimeType: validated.mimeType,
      sizeBytes: validated.sizeBytes,
      previewUrl,
      status: "uploading",
      error: null,
    };

    if (target === "channel") {
      channelAttachments = [...channelAttachments, entry];
      renderChannelView();
    } else {
      botAttachments = [...botAttachments, entry];
      renderBotView();
    }

    void uploadComposerAttachment({
      file,
      validated,
      serverUrl: config.serverUrl,
      rpcCall: (tag, payload) => rpc.call(tag, payload),
    }).then(
      (uploaded) => {
        const list = target === "channel" ? channelAttachments : botAttachments;
        const stillPresent = list.some((item) => item.localId === localId);
        if (!stillPresent) {
          discardPendingAttachment(uploaded.id, (tag, payload) => rpc.call(tag, payload));
          return;
        }
        const nextList = list.map((item) =>
          item.localId === localId
            ? { ...item, id: uploaded.id, status: "ready" as const, error: null }
            : item,
        );
        if (target === "channel") {
          channelAttachments = nextList;
          renderChannelView();
        } else {
          botAttachments = nextList;
          renderBotView();
        }
      },
      (error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        const list = target === "channel" ? channelAttachments : botAttachments;
        const nextList = list.map((item) =>
          item.localId === localId ? { ...item, status: "error" as const, error: message } : item,
        );
        if (target === "channel") {
          channelAttachments = nextList;
          showInlineError(channelError, message);
          renderChannelView();
        } else {
          botAttachments = nextList;
          showInlineError(botError, message);
          renderBotView();
        }
      },
    );
  }
}

function removeComposerAttachment(target: "channel" | "bot", localId: string): void {
  const list = target === "channel" ? channelAttachments : botAttachments;
  const found = list.find((item) => item.localId === localId);
  if (found) {
    if (found.previewUrl) URL.revokeObjectURL(found.previewUrl);
    if (found.id) {
      discardPendingAttachment(found.id, (tag, payload) => rpc.call(tag, payload));
    }
  }
  const next = list.filter((item) => item.localId !== localId);
  if (target === "channel") {
    channelAttachments = next;
    renderChannelView();
  } else {
    botAttachments = next;
    renderBotView();
  }
}

function takeReadyAttachments(target: "channel" | "bot"): ChatAttachmentPayload[] {
  const list = target === "channel" ? channelAttachments : botAttachments;
  const ready = list
    .filter((item) => item.status === "ready")
    .map((item) => toChatAttachmentPayload(item))
    .filter((item): item is ChatAttachmentPayload => item !== null);
  for (const item of list) {
    if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
  }
  if (target === "channel") {
    channelAttachments = [];
  } else {
    botAttachments = [];
  }
  return ready;
}

function setRoute(next: SidePanelRoute): void {
  if (dictationPhase !== "idle") {
    cancelDictation();
  }
  const prevChannelId = route.kind === "channel" ? route.channelId : null;
  const nextChannelId = next.kind === "channel" ? next.channelId : null;
  const prevBotId = route.kind === "bot" ? route.agentId : null;
  const nextBotId = next.kind === "bot" ? next.agentId : null;
  route = next;

  if (prevChannelId !== nextChannelId) {
    channelAttachments = clearAttachments(channelAttachments, true);
    unsubscribeChannel?.();
    unsubscribeChannel = null;
    activeChannelPage = null;
    showInlineError(channelError, "");
    if (nextChannelId) {
      unsubscribeChannel = rpc.subscribe(
        "openbot.channel.subscribe",
        { channelId: nextChannelId },
        (value) => {
          const decoded = decodeChannelPage(value);
          if (!decoded || route.kind !== "channel" || route.channelId !== nextChannelId) return;
          activeChannelPage = decoded;
          renderChannelView();
        },
        (error) => {
          showInlineError(channelError, error.message);
        },
      );
    }
  }

  if (prevBotId !== nextBotId) {
    botAttachments = clearAttachments(botAttachments, true);
  }

  if (next.kind === "bot") {
    showInlineError(botError, "");
    const tasks = openTasksForBot(agentTasks, next.agentId);
    const chosenTaskId = next.draftThread ? null : (next.taskId ?? tasks[0]?.id ?? null);
    route = { ...next, taskId: chosenTaskId };
    if (chosenTaskId) {
      void loadBotTaskMessages(next.agentId, chosenTaskId);
    } else {
      activeBotMessages = [];
    }
  } else if (next.kind === "new-bot") {
    newBotName.value = "";
    newBotTitle.value = "";
    newBotDuties.value = "";
    newBotHue = 215;
    newBotRuntimeMode.value = "full-access";
    newBotBusy = false;
    showInlineError(newBotError, "");
  } else if (next.kind === "new-channel") {
    newChannelName.value = "";
    newChannelTitle.value = "";
    newChannelInstructions.value = "";
    newChannelMemberSearch.value = "";
    newChannelSelectedMemberIds = new Set<string>();
    newChannelBusy = false;
    showInlineError(newChannelError, "");
  } else if (next.kind === "bot-settings") {
    hydrateBotSettingsForm(next.agentId);
  }

  render();
}

function hydrateBotSettingsForm(agentId: string): void {
  const bot = bots.find((entry) => entry.id === agentId);
  showInlineError(botSettingsError, "");
  botSettingsBusy = false;
  botSettingsName.value = bot?.name ?? "";
  botSettingsTitle.value = bot?.title ?? "";
  botSettingsHue =
    bot?.avatarHue !== null && bot?.avatarHue !== undefined && isOpenBotAvatarHue(bot.avatarHue)
      ? bot.avatarHue
      : null;
  botSettingsRuntimeMode.value = bot?.runtimeMode ?? "full-access";
  botSettingsAccess.value = bot?.access ?? "full";
  botSettingsBusyMode.value = bot?.busyMessageMode ?? "";
  botSettingsTaskLimit.value = bot?.taskLimit ? String(bot.taskLimit) : "";
  botSettingsFastMode.checked = bot?.fastMode === true;

  botSettingsExpectedInstructions = "";
  botSettingsInstructionsLoaded = false;
  botSettingsInstructionsFor = agentId;
  botSettingsInstructions.value = "";
  botSettingsInstructionsMeta.textContent = "Loading standing instructions…";

  if (rpcStatus.phase === "connected") {
    void rpc.call("openbot.bots.readInstructions", { botId: agentId }).then(
      (res) => {
        if (botSettingsInstructionsFor !== agentId) return;
        if (isDynamicRecord(res) && isString(res.text)) {
          botSettingsExpectedInstructions = res.text;
          botSettingsInstructions.value = res.text;
          botSettingsInstructionsLoaded = true;
          const fileName = isString(res.fileName) ? res.fileName : "AGENTS.md";
          botSettingsInstructionsMeta.textContent =
            res.exists === true ? `Loaded from ${fileName}` : `${fileName} will be created on save`;
        } else {
          botSettingsInstructionsMeta.textContent = "No instructions file found.";
        }
      },
      (error: unknown) => {
        if (botSettingsInstructionsFor !== agentId) return;
        botSettingsInstructionsMeta.textContent =
          error instanceof Error ? error.message : "Could not load instructions.";
      },
    );
  } else {
    botSettingsInstructionsMeta.textContent = "Connect to load instructions.";
  }
}

async function loadBotTaskMessages(agentId: string, taskId: string): Promise<void> {
  if (rpcStatus.phase !== "connected") return;
  const key = `${agentId}:${taskId}`;
  loadingBotMessagesFor = key;
  try {
    const res = await rpc.call("openbot.agentTasks.action", {
      _tag: "threadMessages",
      agentId,
      taskId,
    });
    if (loadingBotMessagesFor !== key) return;
    activeBotMessages = decodeAgentTaskMessages(res);
    renderBotView();
  } catch (error) {
    if (loadingBotMessagesFor !== key) return;
    showInlineError(botError, error instanceof Error ? error.message : String(error));
  }
}

function xTarget(): XTarget | null {
  if (rpcStatus.phase !== "connected") return null;
  return {
    bots: () => bots,
    preferredBotId: () => config.xAgentId,
    startTask: async ({ agentId, brief, clientMessageId }) => {
      const res = await rpc.call("openbot.agentTasks.action", {
        _tag: "start",
        agentId,
        brief,
        origin: "user",
        clientMessageId,
        idempotencyKey: clientMessageId,
      });
      const task = isDynamicRecord(res) && isDynamicRecord(res.task) ? res.task : null;
      return { taskId: task && isString(task.id) ? task.id : null };
    },
  };
}

function renderTopbar(): void {
  const current = route;
  backBtn.classList.toggle("hidden", current.kind === "home");
  statusPill.className = `sp-pill sp-pill-${rpcStatus.phase}`;
  statusPill.textContent = PHASE_LABELS[rpcStatus.phase];

  if (current.kind === "home") {
    titleEl.textContent = "Buding-Code";
    subtitleEl.textContent = config.serverUrl || "Configure server in Settings";
  } else if (current.kind === "settings") {
    titleEl.textContent = "Settings";
    subtitleEl.textContent = config.serverUrl || "Extension & X Integration";
  } else if (current.kind === "new-bot") {
    titleEl.textContent = "Create Agent";
    subtitleEl.textContent = "New OpenBot agent";
  } else if (current.kind === "new-channel") {
    titleEl.textContent = "Create Channel";
    subtitleEl.textContent = "Multi-agent channel";
  } else if (current.kind === "bot-settings") {
    const bot = bots.find((entry) => entry.id === current.agentId);
    titleEl.textContent = bot ? `${bot.name} Settings` : "Agent Settings";
    subtitleEl.textContent = bot?.title || "Profile & permissions";
  } else if (current.kind === "channel") {
    const ch = channels.find((entry) => entry.id === current.channelId);
    titleEl.textContent = ch ? `# ${ch.name}` : "Channel";
    subtitleEl.textContent = ch ? `${ch.members.length} members` : "";
  } else {
    const bot = bots.find((entry) => entry.id === current.agentId);
    const task = current.taskId
      ? agentTasks.find((entry) => entry.id === current.taskId)
      : undefined;
    titleEl.textContent = bot?.name ?? "Agent";
    subtitleEl.textContent = current.draftThread
      ? "New thread"
      : (task?.title ?? (bot?.title || "Direct chat"));
  }
}

function renderPendingSignIn(): void {
  if (!pendingSignIn) {
    pendingSignInSection.classList.add("hidden");
    return;
  }
  pendingSignInDetail.textContent = `${pendingSignIn.senderOrigin} wants to connect this extension to ${pendingSignIn.serverUrl}.`;
  pendingSignInSection.classList.remove("hidden");
}

function renderBanner(): void {
  if (route.kind === "settings") {
    bannerSection.classList.add("hidden");
    return;
  }
  if (!config.serverUrl || !config.authToken) {
    bannerText.textContent = "Connect to your Buding-Code server to chat with agents.";
    bannerSection.classList.remove("hidden");
    return;
  }
  if (rpcStatus.error) {
    bannerText.textContent = rpcStatus.error;
    bannerSection.classList.remove("hidden");
    return;
  }
  bannerSection.classList.add("hidden");
}

function renderAsks(): void {
  asksList.replaceChildren();
  if (asks.length === 0) {
    asksSection.classList.add("hidden");
    return;
  }
  asksSection.classList.remove("hidden");
  for (const ask of asks) {
    const card = document.createElement("article");
    card.className = "sp-ask-card";

    const head = document.createElement("div");
    head.className = "sp-ask-head";
    head.textContent = `${ask.agentName} · ${ask.kind} (${ask.site})`;

    const detail = document.createElement("div");
    detail.className = "sp-ask-detail";
    detail.textContent = ask.detail ? `${ask.action}: ${ask.detail}` : ask.action;

    const actions = document.createElement("div");
    actions.className = "sp-row";
    const sendChoice = (choice: AskChoice) => {
      void chrome.runtime.sendMessage({ type: "answerAsk", id: ask.id, choice });
    };

    const denyBtn = document.createElement("button");
    denyBtn.type = "button";
    denyBtn.className = "sp-btn sp-btn-secondary sp-btn-sm";
    denyBtn.textContent = "Deny";
    denyBtn.addEventListener("click", () => sendChoice("deny"));
    actions.append(denyBtn);

    if (ask.kind === "site") {
      const alwaysBtn = document.createElement("button");
      alwaysBtn.type = "button";
      alwaysBtn.className = "sp-btn sp-btn-secondary sp-btn-sm";
      alwaysBtn.textContent = "Always allow";
      alwaysBtn.addEventListener("click", () => sendChoice("always"));
      actions.append(alwaysBtn);
    }

    const onceBtn = document.createElement("button");
    onceBtn.type = "button";
    onceBtn.className = "sp-btn sp-btn-primary sp-btn-sm";
    onceBtn.textContent = "Allow once";
    onceBtn.addEventListener("click", () => sendChoice("once"));
    actions.append(onceBtn);

    card.append(head, detail, actions);
    asksList.append(card);
  }
}

function renderOutbox(): void {
  if (outboxPosts.length === 0) {
    outboxSection.classList.add("hidden");
    return;
  }
  outboxSection.classList.remove("hidden");
  outboxCount.textContent = String(outboxPosts.length);
  outboxTitle.textContent = outboxFlushing
    ? "Sending queued X replies…"
    : `${outboxPosts.length} queued X ${outboxPosts.length === 1 ? "reply" : "replies"}`;
  outboxHead.setAttribute("aria-expanded", outboxExpanded ? "true" : "false");
  outboxBody.classList.toggle("hidden", !outboxExpanded);
  outboxSendBtn.disabled = outboxFlushing || rpcStatus.phase !== "connected";

  const now = Date.now();
  outboxList.replaceChildren();
  for (const post of outboxPosts) {
    const li = document.createElement("li");
    li.className = "sp-outbox-row";
    const target = post.payload.posts[post.payload.replyTo];
    const snippet = target?.text || post.payload.message || "X post";

    const info = document.createElement("div");
    info.className = "sp-outbox-post";

    const handle = document.createElement("span");
    handle.className = "sp-outbox-handle";
    handle.textContent = target?.handle || target?.authorName || "X post";

    const text = document.createElement("span");
    text.className = "sp-outbox-snippet";
    text.textContent = post.error ? `${snippet} (${post.error})` : snippet;

    info.append(handle, text);

    const age = document.createElement("span");
    age.className = "sp-muted-note";
    age.textContent = formatOutboxAge(post.createdAt, now);

    li.append(info, age);
    outboxList.append(li);
  }
  outboxFoot.textContent = formatOutboxCountdown(outboxPosts, now);
}

function renderHomeView(): void {
  renderOutbox();
  const connected = rpcStatus.phase === "connected";
  homeNewChannelBtn.disabled = !connected;
  homeNewBotBtn.disabled = !connected;

  const query = homeSearchInput.value;
  const pinned = query.trim() ? [] : resolvePinnedItems(pins, bots, channels);

  homePins.replaceChildren();
  if (pinned.length > 0) {
    homePinsSection.classList.remove("hidden");
    for (const item of pinned) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "sp-pin-btn";
      if (item.kind === "channel") {
        btn.textContent = `# ${item.channel.name}`;
        btn.addEventListener("click", () =>
          setRoute({ kind: "channel", channelId: item.channel.id }),
        );
      } else {
        btn.textContent = item.bot.name;
        btn.addEventListener("click", () =>
          setRoute({ kind: "bot", agentId: item.bot.id, taskId: null, draftThread: false }),
        );
      }
      homePins.append(btn);
    }
  } else {
    homePinsSection.classList.add("hidden");
  }

  const filteredChannels = filterChannelsForQuery(channels, query);
  homeChannels.replaceChildren();
  if (filteredChannels.length === 0) {
    const li = document.createElement("li");
    li.className = "sp-muted-note";
    li.textContent = connected ? "No channels match." : "Connect to load channels.";
    homeChannels.append(li);
  } else {
    for (const ch of filteredChannels) {
      const li = document.createElement("li");
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "sp-row-btn";
      btn.addEventListener("click", () => setRoute({ kind: "channel", channelId: ch.id }));

      const avatar = document.createElement("span");
      avatar.className = "sp-avatar sp-avatar-channel";
      avatar.textContent = "#";

      const main = document.createElement("span");
      main.className = "sp-row-main";

      const top = document.createElement("span");
      top.className = "sp-row-top";

      const name = document.createElement("span");
      name.className = "sp-row-name";
      name.textContent = ch.name;
      top.append(name);

      if (ch.unreadCount > 0) {
        const badge = document.createElement("span");
        badge.className = "sp-badge";
        badge.textContent = String(Math.min(ch.unreadCount, 99));
        top.append(badge);
      }

      const sub = document.createElement("span");
      sub.className = "sp-row-sub";
      sub.textContent =
        ch.activeTasks > 0
          ? "Working…"
          : ch.lastMessage
            ? `${ch.lastMessage.authorName}: ${ch.lastMessage.text}`
            : `${ch.members.length} members`;

      main.append(top, sub);
      btn.append(avatar, main);
      li.append(btn);
      homeChannels.append(li);
    }
  }

  const filteredBots = filterBotsForQuery(bots, query);
  homeBots.replaceChildren();
  if (filteredBots.length === 0) {
    const li = document.createElement("li");
    li.className = "sp-muted-note";
    li.textContent = connected ? "No agents found." : "Connect to load agents.";
    homeBots.append(li);
  } else {
    for (const bot of filteredBots) {
      const li = document.createElement("li");
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "sp-row-btn";
      btn.addEventListener("click", () =>
        setRoute({ kind: "bot", agentId: bot.id, taskId: null, draftThread: false }),
      );

      const avatar = document.createElement("span");
      avatar.className = "sp-avatar";
      avatar.style.background = avatarBg(bot.avatarHue, bot.avatarColor);
      avatar.textContent = (bot.name.trim()[0] ?? "A").toUpperCase();

      const main = document.createElement("span");
      main.className = "sp-row-main";

      const top = document.createElement("span");
      top.className = "sp-row-top";

      const name = document.createElement("span");
      name.className = "sp-row-name";
      name.textContent = bot.name;
      top.append(name);

      const openCount = openTasksForBot(agentTasks, bot.id).filter(
        (task) => task.state === "running" || task.state === "queued",
      ).length;
      if (openCount > 0) {
        const badge = document.createElement("span");
        badge.className = "sp-badge";
        badge.textContent = `${openCount} active`;
        top.append(badge);
      }

      const sub = document.createElement("span");
      sub.className = "sp-row-sub";
      sub.textContent = bot.title || "OpenBot agent";

      main.append(top, sub);
      btn.append(avatar, main);
      li.append(btn);
      homeBots.append(li);
    }
  }
}

function renderChannelView(): void {
  const current = route;
  if (current.kind !== "channel") return;
  const page = activeChannelPage;
  const ch = channels.find((entry) => entry.id === current.channelId);

  const selectedValue = channelRecipient.value;
  channelRecipient.replaceChildren();
  const autoOption = document.createElement("option");
  autoOption.value = "";
  autoOption.textContent = "Auto (mentions / lead)";
  channelRecipient.append(autoOption);

  const memberIds =
    page?.channel.members.map((m) => m.agentId) ?? ch?.members.map((m) => m.agentId) ?? [];
  for (const agentId of memberIds) {
    const bot = bots.find((entry) => entry.id === agentId);
    const opt = document.createElement("option");
    opt.value = agentId;
    opt.textContent = bot ? `@${bot.name}` : agentId;
    channelRecipient.append(opt);
  }
  if (memberIds.includes(selectedValue)) {
    channelRecipient.value = selectedValue;
  }

  const workers = page ? activeChannelWorkerNames(page, bots) : [];
  if (workers.length > 0) {
    channelWorkers.textContent = `${workers.join(", ")} working…`;
    channelWorkers.classList.remove("hidden");
  } else {
    channelWorkers.textContent = "";
    channelWorkers.classList.add("hidden");
  }

  channelMessages.replaceChildren();
  if (!page) {
    const empty = document.createElement("div");
    empty.className = "sp-empty";
    empty.textContent = "Loading channel messages…";
    channelMessages.append(empty);
  } else {
    const entries = visibleChannelMessages(page);
    if (entries.length === 0) {
      const empty = document.createElement("div");
      empty.className = "sp-empty";
      empty.textContent = "No messages yet. Send a message to start the conversation.";
      channelMessages.append(empty);
    } else {
      for (const entry of entries) {
        const own = entry.author.kind === "member" && entry.own !== false;
        const wrap = document.createElement("div");
        wrap.className = own ? "sp-msg-wrap sp-msg-wrap-own" : "sp-msg-wrap sp-msg-wrap-other";

        if (!own) {
          const author = document.createElement("span");
          author.className = "sp-msg-author";
          author.textContent = entry.author.name;
          wrap.append(author);
        }

        const bubble = document.createElement("div");
        const streaming = entry.message.status === "streaming";
        bubble.className = own
          ? "sp-bubble sp-bubble-own"
          : streaming
            ? "sp-bubble sp-bubble-other sp-bubble-streaming"
            : "sp-bubble sp-bubble-other";
        bubble.textContent = streaming ? `${entry.message.text} ▍` : entry.message.text;
        wrap.append(bubble);
        channelMessages.append(wrap);
      }
      channelMessages.scrollTop = channelMessages.scrollHeight;
    }
  }

  renderAttachmentStrip(channelAttachmentsEl, channelAttachments, (localId) =>
    removeComposerAttachment("channel", localId),
  );
  const uploading = channelAttachments.some((item) => item.status === "uploading");
  renderDictationComposer("channel", uploading);
  const dictating = dictationTarget === "channel" && dictationPhase !== "idle";
  channelAttachBtn.disabled = rpcStatus.phase !== "connected" || dictating;
  channelSendBtn.disabled =
    channelSending || uploading || dictating || rpcStatus.phase !== "connected";
}

function renderBotView(): void {
  const current = route;
  if (current.kind !== "bot") return;
  const tasks = openTasksForBot(agentTasks, current.agentId);
  const currentTask = current.taskId
    ? (tasks.find((entry) => entry.id === current.taskId) ?? null)
    : null;

  botThreadSelect.replaceChildren();
  const newOpt = document.createElement("option");
  newOpt.value = "";
  newOpt.textContent = "New thread";
  botThreadSelect.append(newOpt);
  for (const task of tasks) {
    const opt = document.createElement("option");
    opt.value = task.id;
    const statusTag = task.state === "running" || task.state === "queued" ? ` (${task.state})` : "";
    opt.textContent = `${task.title}${statusTag}`;
    botThreadSelect.append(opt);
  }
  botThreadSelect.value = current.draftThread || !currentTask ? "" : currentTask.id;

  const isRunning = currentTask?.state === "running" || currentTask?.state === "queued";
  botStopTaskBtn.classList.toggle("hidden", !isRunning);
  botSettingsBtn.disabled = rpcStatus.phase !== "connected";

  if (currentTask && (isRunning || currentTask.error)) {
    botProgress.textContent = currentTask.error
      ? `Error: ${currentTask.error}`
      : currentTask.progress || `Agent is ${currentTask.state}…`;
    botProgress.classList.remove("hidden");
  } else {
    botProgress.textContent = "";
    botProgress.classList.add("hidden");
  }

  botMessages.replaceChildren();
  if (current.draftThread || !currentTask) {
    const empty = document.createElement("div");
    empty.className = "sp-empty";
    empty.textContent = "Start a new thread with this agent below.";
    botMessages.append(empty);
  } else if (activeBotMessages.length === 0) {
    const empty = document.createElement("div");
    empty.className = "sp-empty";
    empty.textContent = isRunning
      ? "Waiting for agent response…"
      : "No messages in this thread yet.";
    botMessages.append(empty);
  } else {
    for (const msg of activeBotMessages) {
      const own = msg.role === "user";
      const wrap = document.createElement("div");
      wrap.className = own ? "sp-msg-wrap sp-msg-wrap-own" : "sp-msg-wrap sp-msg-wrap-other";
      const bubble = document.createElement("div");
      bubble.className = own ? "sp-bubble sp-bubble-own" : "sp-bubble sp-bubble-other";
      bubble.textContent = msg.text;
      wrap.append(bubble);
      botMessages.append(wrap);
    }
    botMessages.scrollTop = botMessages.scrollHeight;
  }

  renderAttachmentStrip(botAttachmentsEl, botAttachments, (localId) =>
    removeComposerAttachment("bot", localId),
  );
  const uploading = botAttachments.some((item) => item.status === "uploading");
  renderDictationComposer("bot", uploading);
  const dictating = dictationTarget === "bot" && dictationPhase !== "idle";
  botAttachBtn.disabled = rpcStatus.phase !== "connected" || dictating;
  botSendBtn.disabled = botSending || uploading || dictating || rpcStatus.phase !== "connected";
}

function renderNewBotView(): void {
  renderHueSwatches(newBotHuesEl, newBotHue, (hue) => {
    newBotHue = hue;
    renderNewBotView();
  });
  newBotSubmitBtn.disabled =
    newBotBusy || rpcStatus.phase !== "connected" || newBotName.value.trim().length === 0;
}

function renderNewChannelView(): void {
  const key = newChannelMemberSearch.value.trim().toLowerCase();
  const visibleBots = bots.filter(
    (bot) =>
      !bot.hiddenAt &&
      (!key || bot.name.toLowerCase().includes(key) || bot.title.toLowerCase().includes(key)),
  );

  newChannelMembersEl.replaceChildren();
  if (visibleBots.length === 0) {
    const empty = document.createElement("p");
    empty.className = "sp-muted-note";
    empty.textContent = bots.length === 0 ? "Create an agent first." : "No matching agents.";
    newChannelMembersEl.append(empty);
  } else {
    for (const bot of visibleBots) {
      const label = document.createElement("label");
      label.className = "sp-member-item";

      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.checked = newChannelSelectedMemberIds.has(bot.id);
      checkbox.addEventListener("change", () => {
        if (checkbox.checked) newChannelSelectedMemberIds.add(bot.id);
        else newChannelSelectedMemberIds.delete(bot.id);
        renderNewChannelView();
      });

      const avatar = document.createElement("span");
      avatar.className = "sp-avatar";
      avatar.style.background = avatarBg(bot.avatarHue, bot.avatarColor);
      avatar.textContent = (bot.name.trim()[0] ?? "A").toUpperCase();

      const main = document.createElement("span");
      main.className = "sp-row-main";

      const name = document.createElement("span");
      name.className = "sp-row-name";
      name.textContent = bot.name;

      const sub = document.createElement("span");
      sub.className = "sp-row-sub";
      sub.textContent = bot.title || "OpenBot agent";

      main.append(name, sub);
      label.append(checkbox, avatar, main);
      newChannelMembersEl.append(label);
    }
  }

  const prevLead = newChannelLead.value;
  const selectedIds = [...newChannelSelectedMemberIds];
  newChannelLead.replaceChildren();
  if (selectedIds.length === 0) {
    const opt = document.createElement("option");
    opt.value = "";
    opt.textContent = "Select members first";
    newChannelLead.append(opt);
  } else {
    for (const id of selectedIds) {
      const bot = bots.find((entry) => entry.id === id);
      const opt = document.createElement("option");
      opt.value = id;
      opt.textContent = bot?.name ?? id;
      newChannelLead.append(opt);
    }
    newChannelLead.value = selectedIds.includes(prevLead) ? prevLead : (selectedIds[0] ?? "");
  }

  newChannelSubmitBtn.disabled =
    newChannelBusy ||
    rpcStatus.phase !== "connected" ||
    newChannelName.value.trim().length === 0 ||
    selectedIds.length === 0;
}

function renderBotSettingsView(): void {
  renderHueSwatches(botSettingsHuesEl, botSettingsHue, (hue) => {
    botSettingsHue = hue;
    renderBotSettingsView();
  });
  botSettingsSubmitBtn.disabled =
    botSettingsBusy || rpcStatus.phase !== "connected" || botSettingsName.value.trim().length === 0;
}

function renderSettingsView(): void {
  settingsExtId.textContent = `Extension ID: ${chrome.runtime.id}`;
  if (!settingsHydrated) {
    settingsServerUrl.value = config.serverUrl;
    settingsAuthToken.value = config.authToken;
    settingsHydrated = true;
  }

  const hasCreds = Boolean(config.serverUrl && config.authToken);
  settingsSharingToggle.disabled = !hasCreds;
  settingsSharingToggle.textContent = config.sharingEnabled ? "Pause" : "Resume";
  settingsDisconnect.disabled = !hasCreds && bridgeStatus.state === "disconnected";
  settingsSharingMeta.textContent = `${bridgeStatus.tabs.length} shared ${bridgeStatus.tabs.length === 1 ? "tab" : "tabs"} · Bridge: ${bridgeStatus.state || "disconnected"}`;

  settingsSitesList.replaceChildren();
  if (allowedSites.length === 0) {
    const li = document.createElement("li");
    li.className = "sp-muted-note";
    li.textContent = "No always-allowed sites yet.";
    settingsSitesList.append(li);
  } else {
    for (const origin of allowedSites) {
      const li = document.createElement("li");
      li.className = "sp-site-row";
      const span = document.createElement("span");
      span.textContent = origin;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "sp-btn sp-btn-ghost sp-btn-sm";
      btn.textContent = "Revoke";
      btn.addEventListener("click", () => {
        void chrome.runtime.sendMessage({ type: "removeAllowedSite", origin });
      });
      li.append(span, btn);
      settingsSitesList.append(li);
    }
  }

  const resolved = resolveXAgent(bots, config.xAgentId);
  settingsXRulesMeta.textContent = `Mention: @${xRulesMention}${xRulesHashText ? ` · Hash ${xRulesHashText.slice(0, 8)}` : " · Built-in selectors"}${resolved ? ` · Active agent: ${resolved.name}` : ""}`;

  settingsXAgent.replaceChildren();
  const autoOpt = document.createElement("option");
  autoOpt.value = "";
  autoOpt.textContent = "Auto-detect OpenBot X Desk agent";
  settingsXAgent.append(autoOpt);
  for (const bot of bots.filter((entry) => !entry.hiddenAt)) {
    const opt = document.createElement("option");
    opt.value = bot.id;
    opt.textContent = bot.name;
    settingsXAgent.append(opt);
  }
  settingsXAgent.value = config.xAgentId;
}

function render(): void {
  renderTopbar();
  renderPendingSignIn();
  renderBanner();
  renderAsks();

  viewHome.classList.toggle("hidden", route.kind !== "home");
  viewChannel.classList.toggle("hidden", route.kind !== "channel");
  viewBot.classList.toggle("hidden", route.kind !== "bot");
  viewNewBot.classList.toggle("hidden", route.kind !== "new-bot");
  viewNewChannel.classList.toggle("hidden", route.kind !== "new-channel");
  viewBotSettings.classList.toggle("hidden", route.kind !== "bot-settings");
  viewSettings.classList.toggle("hidden", route.kind !== "settings");

  if (route.kind === "home") renderHomeView();
  else if (route.kind === "channel") renderChannelView();
  else if (route.kind === "bot") renderBotView();
  else if (route.kind === "new-bot") renderNewBotView();
  else if (route.kind === "new-channel") renderNewChannelView();
  else if (route.kind === "bot-settings") renderBotSettingsView();
  else renderSettingsView();
}

async function openPendingXChat(): Promise<void> {
  const target = await takeChatToOpen();
  if (!target) return;
  setRoute({
    kind: "bot",
    agentId: target.agentId,
    taskId: target.taskId,
    draftThread: false,
  });
}

async function hydrateStorage(): Promise<void> {
  const [nextConfig, nextStatus, nextAsks, nextSites, nextOutbox, nextPendingSignIn, rulesEntry] =
    await Promise.all([
      readConfig(),
      readStatus(),
      readAsks(),
      readAllowedSites(),
      readOutbox(),
      readPendingExternalSignIn(),
      chrome.storage.local.get(X_RULES_KEY),
    ]);
  config = nextConfig;
  bridgeStatus = nextStatus;
  asks = nextAsks;
  allowedSites = nextSites;
  outboxPosts = nextOutbox;
  pendingSignIn = nextPendingSignIn;

  const storedRules = rulesEntry[X_RULES_KEY];
  if (isDynamicRecord(storedRules)) {
    const decoded = decodeXPageRules(storedRules.rules);
    xRulesMention = decoded?.mention ?? X_PAGE_RULES_DEFAULT.mention;
    xRulesHashText = isString(storedRules.hash) ? storedRules.hash : "";
  } else {
    xRulesMention = X_PAGE_RULES_DEFAULT.mention;
    xRulesHashText = "";
  }

  const credKey = `${config.serverUrl}|${config.authToken}`;
  if (disconnectedCredentials !== null) {
    if (credKey === disconnectedCredentials) {
      render();
      return;
    }
    disconnectedCredentials = null;
  }
  if (credKey !== lastConnectedCredentials) {
    lastConnectedCredentials = credKey;
    if (config.serverUrl && config.authToken) {
      settingsHydrated = false;
      void rpc.connect(config.serverUrl, config.authToken);
    } else {
      clearWorkspaceData();
      rpc.disconnect();
    }
  }
  render();
}

// Wire RPC subscriptions.
rpc.subscribe("openbot.bots.subscribe", {}, (value) => {
  bots = decodeBotList(value);
  render();
});

rpc.subscribe("openbot.channels.subscribe", {}, (value) => {
  channels = decodeChannelList(value);
  render();
});

rpc.subscribe("openbot.sidebar.pins", {}, (value) => {
  pins = decodeSidebarPins(value);
  render();
});

rpc.subscribe("openbot.agentTasks", {}, (value) => {
  agentTasks = decodeAgentTasks(value);
  if (route.kind === "bot" && route.taskId) {
    void loadBotTaskMessages(route.agentId, route.taskId);
  }
  render();
});

rpc.onStatus((next) => {
  const becameConnected = rpcStatus.phase !== "connected" && next.phase === "connected";
  rpcStatus = next;
  if (becameConnected) {
    serverSpeechUnavailable = false;
    void chrome.runtime.sendMessage({ kind: OUTBOX_FLUSH_MESSAGE }).catch(() => undefined);
    void openPendingXChat();
  }
  render();
});

// UI event handlers.
backBtn.addEventListener("click", () => {
  if (route.kind === "bot-settings") {
    setRoute({ kind: "bot", agentId: route.agentId, taskId: null, draftThread: false });
  } else {
    setRoute({ kind: "home" });
  }
});
settingsBtn.addEventListener("click", () =>
  setRoute(route.kind === "settings" ? { kind: "home" } : { kind: "settings" }),
);
bannerSettingsBtn.addEventListener("click", () => setRoute({ kind: "settings" }));

pendingSignInApproveBtn.addEventListener("click", () => {
  disconnectedCredentials = null;
  lastConnectedCredentials = "";
  void chrome.runtime.sendMessage({ type: "approvePendingSignIn" }).then(() => {
    settingsHydrated = false;
    void hydrateStorage();
  });
});

pendingSignInDismissBtn.addEventListener("click", () => {
  void chrome.runtime.sendMessage({ type: "dismissPendingSignIn" }).then(() => {
    void hydrateStorage();
  });
});

homeNewBotBtn.addEventListener("click", () => setRoute({ kind: "new-bot" }));
homeNewChannelBtn.addEventListener("click", () => setRoute({ kind: "new-channel" }));

outboxHead.addEventListener("click", () => {
  outboxExpanded = !outboxExpanded;
  renderOutbox();
});

outboxSendBtn.addEventListener("click", () => {
  if (outboxFlushing) return;
  outboxFlushing = true;
  renderOutbox();
  void chrome.runtime
    .sendMessage({ kind: OUTBOX_FLUSH_MESSAGE })
    .catch(() => undefined)
    .finally(() => {
      outboxFlushing = false;
      void readOutbox().then((posts) => {
        outboxPosts = posts;
        renderOutbox();
      });
    });
});

homeSearchInput.addEventListener("input", () => renderHomeView());

homeSearchForm.addEventListener("submit", (event) => {
  event.preventDefault();
  const query = homeSearchInput.value;
  const parsed = parseHomeQuery(query);
  const matchingBots = filterBotsForQuery(bots, query);
  const matchingChannels = filterChannelsForQuery(channels, query);
  if (parsed.mentionPrefix !== null && matchingBots[0]) {
    const targetBot = matchingBots[0];
    homeSearchInput.value = "";
    if (parsed.mentionMessage) {
      setRoute({ kind: "bot", agentId: targetBot.id, taskId: null, draftThread: true });
      botInput.value = parsed.mentionMessage;
      botForm.requestSubmit();
    } else {
      setRoute({ kind: "bot", agentId: targetBot.id, taskId: null, draftThread: false });
    }
    return;
  }
  if (matchingBots.length === 1 && matchingChannels.length === 0 && matchingBots[0]) {
    homeSearchInput.value = "";
    setRoute({ kind: "bot", agentId: matchingBots[0].id, taskId: null, draftThread: false });
  } else if (matchingChannels.length === 1 && matchingBots.length === 0 && matchingChannels[0]) {
    homeSearchInput.value = "";
    setRoute({ kind: "channel", channelId: matchingChannels[0].id });
  }
});

// Channel composer & attachments.
channelAttachBtn.addEventListener("click", () => channelFileInput.click());
channelMicBtn.addEventListener("click", () => toggleDictation("channel"));
channelDictationCancelBtn.addEventListener("click", () => cancelDictation());
channelFileInput.addEventListener("change", () => {
  const files = channelFileInput.files ? Array.from(channelFileInput.files) : [];
  channelFileInput.value = "";
  addComposerFiles("channel", files);
});
channelInput.addEventListener("paste", (event) => {
  const files = extractClipboardFiles(event.clipboardData);
  if (files.length === 0) return;
  event.preventDefault();
  addComposerFiles("channel", files);
});
channelInput.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.shiftKey) {
    event.preventDefault();
    channelForm.requestSubmit();
  }
});

channelForm.addEventListener("submit", (event) => {
  event.preventDefault();
  if (route.kind !== "channel" || channelSending) return;
  if (channelAttachments.some((item) => item.status === "uploading")) return;
  const text = channelInput.value.trim();
  const hasReadyAttachments = channelAttachments.some((item) => item.status === "ready");
  if (!text && !hasReadyAttachments) return;
  channelSending = true;
  showInlineError(channelError, "");
  renderChannelView();
  const channelId = route.channelId;
  const recipientAgentId = channelRecipient.value || null;
  const attachments = takeReadyAttachments("channel");
  void rpc
    .call("openbot.channel.send", {
      channelId,
      text,
      recipientAgentId,
      replyToMessageId: null,
      attachments,
    })
    .then(
      () => {
        channelInput.value = "";
      },
      (error: unknown) => {
        showInlineError(channelError, error instanceof Error ? error.message : String(error));
      },
    )
    .finally(() => {
      channelSending = false;
      renderChannelView();
    });
});

// Bot composer & attachments.
botThreadSelect.addEventListener("change", () => {
  if (route.kind !== "bot") return;
  const selected = botThreadSelect.value;
  setRoute({
    kind: "bot",
    agentId: route.agentId,
    taskId: selected || null,
    draftThread: selected === "",
  });
});

botNewThreadBtn.addEventListener("click", () => {
  if (route.kind !== "bot") return;
  setRoute({ kind: "bot", agentId: route.agentId, taskId: null, draftThread: true });
  botInput.focus();
});

botSettingsBtn.addEventListener("click", () => {
  if (route.kind !== "bot") return;
  setRoute({ kind: "bot-settings", agentId: route.agentId });
});

botStopTaskBtn.addEventListener("click", () => {
  if (route.kind !== "bot" || !route.taskId) return;
  void rpc
    .call("openbot.agentTasks.action", {
      _tag: "stop",
      agentId: route.agentId,
      taskId: route.taskId,
    })
    .catch((error: unknown) => {
      showInlineError(botError, error instanceof Error ? error.message : String(error));
    });
});

botAttachBtn.addEventListener("click", () => botFileInput.click());
botMicBtn.addEventListener("click", () => toggleDictation("bot"));
botDictationCancelBtn.addEventListener("click", () => cancelDictation());
botFileInput.addEventListener("change", () => {
  const files = botFileInput.files ? Array.from(botFileInput.files) : [];
  botFileInput.value = "";
  addComposerFiles("bot", files);
});
botInput.addEventListener("paste", (event) => {
  const files = extractClipboardFiles(event.clipboardData);
  if (files.length === 0) return;
  event.preventDefault();
  addComposerFiles("bot", files);
});
botInput.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.shiftKey) {
    event.preventDefault();
    botForm.requestSubmit();
  }
});

botForm.addEventListener("submit", (event) => {
  event.preventDefault();
  if (route.kind !== "bot" || botSending) return;
  if (botAttachments.some((item) => item.status === "uploading")) return;
  const text = botInput.value.trim();
  const hasReadyAttachments = botAttachments.some((item) => item.status === "ready");
  if (!text && !hasReadyAttachments) return;
  botSending = true;
  showInlineError(botError, "");
  renderBotView();

  const agentId = route.agentId;
  const existingTaskId = route.draftThread ? null : route.taskId;
  const clientMessageId = crypto.randomUUID();
  const attachments = takeReadyAttachments("bot");
  const effectiveText =
    text || `Attached: ${attachments.map((item) => item.name).join(", ") || "file"}`;

  const action = existingTaskId
    ? {
        _tag: "message",
        agentId,
        taskId: existingTaskId,
        text: effectiveText,
        ...(attachments.length > 0 ? { attachments } : {}),
        clientMessageId,
        idempotencyKey: clientMessageId,
      }
    : {
        _tag: "start",
        agentId,
        brief: effectiveText,
        origin: "user",
        ...(attachments.length > 0 ? { attachments } : {}),
        clientMessageId,
        idempotencyKey: clientMessageId,
      };

  void rpc
    .call("openbot.agentTasks.action", action)
    .then(
      (res) => {
        botInput.value = "";
        const createdTask = isDynamicRecord(res) && isDynamicRecord(res.task) ? res.task : null;
        const nextTaskId =
          createdTask && isString(createdTask.id) ? createdTask.id : existingTaskId;
        if (nextTaskId && route.kind === "bot" && route.agentId === agentId) {
          route = { kind: "bot", agentId, taskId: nextTaskId, draftThread: false };
          void loadBotTaskMessages(agentId, nextTaskId);
        }
      },
      (error: unknown) => {
        showInlineError(botError, error instanceof Error ? error.message : String(error));
      },
    )
    .finally(() => {
      botSending = false;
      renderBotView();
    });
});

// New Bot view handlers.
newBotName.addEventListener("input", () => renderNewBotView());
newBotCancelBtn.addEventListener("click", () => setRoute({ kind: "home" }));
newBotForm.addEventListener("submit", (event) => {
  event.preventDefault();
  if (newBotBusy) return;
  const built = buildCreateBotPayload({
    name: newBotName.value,
    title: newBotTitle.value,
    duties: newBotDuties.value,
    avatarHue: newBotHue,
    runtimeMode: newBotRuntimeMode.value as BotRuntimeMode,
  });
  if (!built.ok) {
    showInlineError(newBotError, built.error);
    return;
  }
  newBotBusy = true;
  showInlineError(newBotError, "");
  renderNewBotView();
  void rpc
    .call("openbot.bots.create", built.payload)
    .then(
      (created) => {
        const createdId = isDynamicRecord(created) && isString(created.id) ? created.id : "";
        if (createdId) {
          setRoute({ kind: "bot", agentId: createdId, taskId: null, draftThread: true });
        } else {
          setRoute({ kind: "home" });
        }
      },
      (error: unknown) => {
        showInlineError(newBotError, error instanceof Error ? error.message : String(error));
      },
    )
    .finally(() => {
      newBotBusy = false;
      renderNewBotView();
    });
});

// New Channel view handlers.
newChannelName.addEventListener("input", () => renderNewChannelView());
newChannelMemberSearch.addEventListener("input", () => renderNewChannelView());
newChannelCancelBtn.addEventListener("click", () => setRoute({ kind: "home" }));
newChannelForm.addEventListener("submit", (event) => {
  event.preventDefault();
  if (newChannelBusy) return;
  const built = buildCreateChannelPayload({
    name: newChannelName.value,
    title: newChannelTitle.value,
    instructions: newChannelInstructions.value,
    memberIds: [...newChannelSelectedMemberIds],
    leadAgentId: newChannelLead.value || null,
  });
  if (!built.ok) {
    showInlineError(newChannelError, built.error);
    return;
  }
  newChannelBusy = true;
  showInlineError(newChannelError, "");
  renderNewChannelView();
  void rpc
    .call("openbot.channel.save", built.payload)
    .then(
      (created) => {
        const channelId = isDynamicRecord(created) && isString(created.id) ? created.id : "";
        if (channelId) {
          setRoute({ kind: "channel", channelId });
        } else {
          setRoute({ kind: "home" });
        }
      },
      (error: unknown) => {
        showInlineError(newChannelError, error instanceof Error ? error.message : String(error));
      },
    )
    .finally(() => {
      newChannelBusy = false;
      renderNewChannelView();
    });
});

// Bot Settings view handlers.
botSettingsName.addEventListener("input", () => renderBotSettingsView());
botSettingsCancelBtn.addEventListener("click", () => {
  if (route.kind === "bot-settings") {
    setRoute({ kind: "bot", agentId: route.agentId, taskId: null, draftThread: false });
  } else {
    setRoute({ kind: "home" });
  }
});
botSettingsForm.addEventListener("submit", (event) => {
  event.preventDefault();
  if (route.kind !== "bot-settings" || botSettingsBusy) return;
  const agentId = route.agentId;
  const parsedTaskLimit = Number(botSettingsTaskLimit.value);
  const taskLimit: BotTaskLimit | null =
    parsedTaskLimit === 1 || parsedTaskLimit === 2 || parsedTaskLimit === 3 || parsedTaskLimit === 4
      ? parsedTaskLimit
      : null;
  const busyMessageMode: BotBusyMessageMode | null =
    botSettingsBusyMode.value === "queue" || botSettingsBusyMode.value === "steer"
      ? botSettingsBusyMode.value
      : null;

  const built = buildUpdateBotPayload({
    botId: agentId,
    name: botSettingsName.value,
    title: botSettingsTitle.value,
    avatarHue: botSettingsHue,
    runtimeMode: botSettingsRuntimeMode.value as BotRuntimeMode,
    access: botSettingsAccess.value as BotAccessMode,
    busyMessageMode,
    taskLimit,
    fastMode: botSettingsFastMode.checked,
  });
  if (!built.ok) {
    showInlineError(botSettingsError, built.error);
    return;
  }

  botSettingsBusy = true;
  showInlineError(botSettingsError, "");
  renderBotSettingsView();

  const instructionsChanged =
    botSettingsInstructionsLoaded &&
    botSettingsInstructions.value !== botSettingsExpectedInstructions;

  void (async () => {
    await rpc.call("openbot.bots.update", built.payload);
    if (instructionsChanged) {
      const saved = await rpc.call("openbot.bots.saveInstructions", {
        botId: agentId,
        text: botSettingsInstructions.value,
        expected: botSettingsExpectedInstructions,
      });
      if (isDynamicRecord(saved) && isString(saved.text)) {
        botSettingsExpectedInstructions = saved.text;
      }
    }
    setRoute({ kind: "bot", agentId, taskId: null, draftThread: false });
  })()
    .catch((error: unknown) => {
      showInlineError(botSettingsError, error instanceof Error ? error.message : String(error));
    })
    .finally(() => {
      botSettingsBusy = false;
      renderBotSettingsView();
    });
});

// Settings view handlers.
settingsCopyExtIdBtn.addEventListener("click", () => {
  void navigator.clipboard
    .writeText(chrome.runtime.id)
    .then(() => {
      settingsCopyExtIdBtn.textContent = "Copied";
      window.setTimeout(() => {
        settingsCopyExtIdBtn.textContent = "Copy ID";
      }, 1_500);
    })
    .catch(() => undefined);
});

settingsToggleToken.addEventListener("click", () => {
  const hidden = settingsAuthToken.type === "password";
  settingsAuthToken.type = hidden ? "text" : "password";
  settingsToggleToken.textContent = hidden ? "Hide" : "Show";
});

settingsConfigForm.addEventListener("submit", (event) => {
  event.preventDefault();
  const normalized = normalizeServerUrl(settingsServerUrl.value);
  const token = settingsAuthToken.value.trim();
  if (!normalized || !token) return;
  disconnectedCredentials = null;
  lastConnectedCredentials = "";
  void chrome.runtime
    .sendMessage({
      type: "connect",
      serverUrl: normalized,
      authToken: token,
      sharingEnabled: config.sharingEnabled,
    })
    .then(() => {
      settingsHydrated = false;
      void hydrateStorage();
    });
});

settingsDisconnect.addEventListener("click", () => {
  disconnectedCredentials = `${config.serverUrl}|${config.authToken}`;
  clearWorkspaceData();
  rpc.disconnect();
  void chrome.runtime.sendMessage({ type: "disconnect" }).then(() => {
    void hydrateStorage();
  });
});

settingsSharingToggle.addEventListener("click", () => {
  void chrome.runtime.sendMessage({
    type: "setSharing",
    enabled: !config.sharingEnabled,
  });
});

settingsRefreshXRules.addEventListener("click", () => {
  settingsRefreshXRules.disabled = true;
  void chrome.runtime
    .sendMessage({ type: "refreshXRules" })
    .catch(() => undefined)
    .finally(() => {
      settingsRefreshXRules.disabled = false;
      void hydrateStorage();
    });
});

settingsXAgent.addEventListener("change", () => {
  void chrome.runtime.sendMessage({
    type: "setXAgentId",
    agentId: settingsXAgent.value,
  });
});

// Keep long-lived port open so background knows the Side Panel is active.
let closed = false;
function connectPort(): void {
  if (closed) return;
  const port = chrome.runtime.connect({ name: PANEL_PORT });
  void chrome.windows
    .getCurrent()
    .then((win) => {
      if (win.id !== undefined) port.postMessage(`${PANEL_WINDOW_MESSAGE}${win.id}`);
    })
    .catch(() => undefined);
  port.onMessage.addListener((message) => {
    if (message === OPEN_X_CHAT_MESSAGE && rpcStatus.phase === "connected") {
      void openPendingXChat();
    }
  });
  port.onDisconnect.addListener(() => {
    if (!closed) window.setTimeout(connectPort, 1_000);
  });
}
connectPort();

// Handle dictation level/permission events and X status & send requests routed from background.ts.
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!sender.tab && isDynamicRecord(message) && message.kind === MICROPHONE_GRANTED_MESSAGE) {
    showInlineError(channelError, "");
    showInlineError(botError, "");
    return undefined;
  }
  const dictationEvent = !sender.tab ? decodeDictationEvent(message) : null;
  if (dictationEvent) {
    if (dictationPhase === "recording" && dictationMode === "offscreen" && dictationTarget) {
      if (dictationEvent.event === "max-duration") {
        void stopDictation();
      } else {
        dictationSeconds = dictationEvent.seconds;
        dictationLevels = [...dictationLevels.slice(1), dictationEvent.level];
        renderDictationComposer(dictationTarget, false);
      }
    }
    return undefined;
  }
  const request = decodeXRequest(message, X_PANEL_MESSAGE);
  if (!request || sender.tab || request.action === "rules") return undefined;
  const target = xTarget();
  const work: Promise<XStatusAnswer | XSendResult> =
    request.action === "status"
      ? Promise.resolve(
          target
            ? xStatus(target)
            : rpcStatus.phase === "error" || rpcStatus.phase === "auth-limited"
              ? xServerFailed(rpcStatus.error ? new Error(rpcStatus.error) : null)
              : !config.serverUrl || !config.authToken
                ? {
                    ready: false,
                    reason: "signed-out",
                    hint: "Connect Buding-Code in the side panel settings.",
                  }
                : { ready: false, reason: "panel-connecting" },
        )
      : target
        ? xSend(target, request.payload, request.clientMessageId ?? crypto.randomUUID())
        : Promise.resolve({
            ok: false,
            error: "Side panel is not connected to Buding-Code server.",
            reached: false,
          });
  void work.then(sendResponse, () =>
    sendResponse({ ok: false, error: "Failed to deliver X post.", reached: true }),
  );
  return true;
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  if (
    CONFIG_KEY in changes ||
    STATUS_KEY in changes ||
    ASKS_KEY in changes ||
    SITES_KEY in changes ||
    OUTBOX_KEY in changes ||
    X_RULES_KEY in changes ||
    PENDING_SIGN_IN_KEY in changes
  ) {
    void hydrateStorage();
  }
});

// Tick outbox countdown once per second only when posts are queued.
window.setInterval(() => {
  if (outboxPosts.length > 0 && route.kind === "home") {
    renderOutbox();
  }
}, 1_000);

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && dictationPhase === "recording") {
    event.preventDefault();
    cancelDictation();
  }
});

window.addEventListener("pagehide", () => {
  closed = true;
  cancelDictation();
  channelAttachments = clearAttachments(channelAttachments, true);
  botAttachments = clearAttachments(botAttachments, true);
  unsubscribeChannel?.();
  rpc.dispose();
});

void hydrateStorage();
