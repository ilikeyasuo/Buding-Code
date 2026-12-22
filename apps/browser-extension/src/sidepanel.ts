// oxlint-disable effecttsgo/global-date, effecttsgo/crypto-random-uuid -- Standalone Chrome MV3 side panel runs outside the Effect runtime.
import {
  X_PAGE_RULES_DEFAULT,
  decodeXPageRules,
} from "../../../packages/contracts/src/openbotBrowserExtensionX.ts";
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
  type SidePanelRoute,
  activeChannelWorkerNames,
  filterBotsForQuery,
  filterChannelsForQuery,
  formatOutboxAge,
  formatOutboxCountdown,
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
const asksSection = document.getElementById("sp-asks") as HTMLElement;
const asksList = document.getElementById("sp-asks-list") as HTMLDivElement;
const bannerSection = document.getElementById("sp-banner") as HTMLElement;
const bannerText = document.getElementById("sp-banner-text") as HTMLSpanElement;
const bannerSettingsBtn = document.getElementById("sp-banner-settings") as HTMLButtonElement;

const viewHome = document.getElementById("view-home") as HTMLElement;
const viewChannel = document.getElementById("view-channel") as HTMLElement;
const viewBot = document.getElementById("view-bot") as HTMLElement;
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
const homeChannels = document.getElementById("home-channels") as HTMLUListElement;
const homeBots = document.getElementById("home-bots") as HTMLUListElement;
const homeSearchForm = document.getElementById("home-search-form") as HTMLFormElement;
const homeSearchInput = document.getElementById("home-search-input") as HTMLInputElement;

const channelRecipient = document.getElementById("channel-recipient") as HTMLSelectElement;
const channelWorkers = document.getElementById("channel-workers") as HTMLSpanElement;
const channelMessages = document.getElementById("channel-messages") as HTMLDivElement;
const channelError = document.getElementById("channel-error") as HTMLDivElement;
const channelForm = document.getElementById("channel-form") as HTMLFormElement;
const channelInput = document.getElementById("channel-input") as HTMLTextAreaElement;
const channelSendBtn = document.getElementById("channel-send") as HTMLButtonElement;

const botThreadSelect = document.getElementById("bot-thread-select") as HTMLSelectElement;
const botNewThreadBtn = document.getElementById("bot-new-thread") as HTMLButtonElement;
const botStopTaskBtn = document.getElementById("bot-stop-task") as HTMLButtonElement;
const botProgress = document.getElementById("bot-progress") as HTMLDivElement;
const botMessages = document.getElementById("bot-messages") as HTMLDivElement;
const botError = document.getElementById("bot-error") as HTMLDivElement;
const botForm = document.getElementById("bot-form") as HTMLFormElement;
const botInput = document.getElementById("bot-input") as HTMLTextAreaElement;
const botSendBtn = document.getElementById("bot-send") as HTMLButtonElement;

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

function clearWorkspaceData(): void {
  unsubscribeChannel?.();
  unsubscribeChannel = null;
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

function setRoute(next: SidePanelRoute): void {
  const prevChannelId = route.kind === "channel" ? route.channelId : null;
  const nextChannelId = next.kind === "channel" ? next.channelId : null;
  route = next;

  if (prevChannelId !== nextChannelId) {
    unsubscribeChannel?.();
    unsubscribeChannel = null;
    activeChannelPage = null;
    channelError.textContent = "";
    channelError.classList.add("hidden");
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
          channelError.textContent = error.message;
          channelError.classList.remove("hidden");
        },
      );
    }
  }

  if (next.kind === "bot") {
    botError.textContent = "";
    botError.classList.add("hidden");
    const tasks = openTasksForBot(agentTasks, next.agentId);
    const chosenTaskId = next.draftThread ? null : (next.taskId ?? tasks[0]?.id ?? null);
    route = { ...next, taskId: chosenTaskId };
    if (chosenTaskId) {
      void loadBotTaskMessages(next.agentId, chosenTaskId);
    } else {
      activeBotMessages = [];
    }
  }

  render();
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
    botError.textContent = error instanceof Error ? error.message : String(error);
    botError.classList.remove("hidden");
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
    li.textContent =
      rpcStatus.phase === "connected" ? "No channels match." : "Connect to load channels.";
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
    li.textContent =
      rpcStatus.phase === "connected" ? "No agents found." : "Connect to load agents.";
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

  channelSendBtn.disabled = channelSending || rpcStatus.phase !== "connected";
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

  botSendBtn.disabled = botSending || rpcStatus.phase !== "connected";
}

function renderSettingsView(): void {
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
  renderBanner();
  renderAsks();

  viewHome.classList.toggle("hidden", route.kind !== "home");
  viewChannel.classList.toggle("hidden", route.kind !== "channel");
  viewBot.classList.toggle("hidden", route.kind !== "bot");
  viewSettings.classList.toggle("hidden", route.kind !== "settings");

  if (route.kind === "home") renderHomeView();
  else if (route.kind === "channel") renderChannelView();
  else if (route.kind === "bot") renderBotView();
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
  const [nextConfig, nextStatus, nextAsks, nextSites, nextOutbox, rulesEntry] = await Promise.all([
    readConfig(),
    readStatus(),
    readAsks(),
    readAllowedSites(),
    readOutbox(),
    chrome.storage.local.get(X_RULES_KEY),
  ]);
  config = nextConfig;
  bridgeStatus = nextStatus;
  asks = nextAsks;
  allowedSites = nextSites;
  outboxPosts = nextOutbox;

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
    void chrome.runtime.sendMessage({ kind: OUTBOX_FLUSH_MESSAGE }).catch(() => undefined);
    void openPendingXChat();
  }
  render();
});

// UI event handlers.
backBtn.addEventListener("click", () => setRoute({ kind: "home" }));
settingsBtn.addEventListener("click", () =>
  setRoute(route.kind === "settings" ? { kind: "home" } : { kind: "settings" }),
);
bannerSettingsBtn.addEventListener("click", () => setRoute({ kind: "settings" }));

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

channelInput.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.shiftKey) {
    event.preventDefault();
    channelForm.requestSubmit();
  }
});

channelForm.addEventListener("submit", (event) => {
  event.preventDefault();
  if (route.kind !== "channel" || channelSending) return;
  const text = channelInput.value.trim();
  if (!text) return;
  channelSending = true;
  channelError.textContent = "";
  channelError.classList.add("hidden");
  renderChannelView();
  const channelId = route.channelId;
  const recipientAgentId = channelRecipient.value || null;
  void rpc
    .call("openbot.channel.send", {
      channelId,
      text,
      recipientAgentId,
      replyToMessageId: null,
      attachments: [],
    })
    .then(
      () => {
        channelInput.value = "";
      },
      (error: unknown) => {
        channelError.textContent = error instanceof Error ? error.message : String(error);
        channelError.classList.remove("hidden");
      },
    )
    .finally(() => {
      channelSending = false;
      renderChannelView();
    });
});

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

botStopTaskBtn.addEventListener("click", () => {
  if (route.kind !== "bot" || !route.taskId) return;
  void rpc
    .call("openbot.agentTasks.action", {
      _tag: "stop",
      agentId: route.agentId,
      taskId: route.taskId,
    })
    .catch((error: unknown) => {
      botError.textContent = error instanceof Error ? error.message : String(error);
      botError.classList.remove("hidden");
    });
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
  const text = botInput.value.trim();
  if (!text) return;
  botSending = true;
  botError.textContent = "";
  botError.classList.add("hidden");
  renderBotView();

  const agentId = route.agentId;
  const existingTaskId = route.draftThread ? null : route.taskId;
  const clientMessageId = crypto.randomUUID();

  const action = existingTaskId
    ? {
        _tag: "message",
        agentId,
        taskId: existingTaskId,
        text,
        clientMessageId,
        idempotencyKey: clientMessageId,
      }
    : {
        _tag: "start",
        agentId,
        brief: text,
        origin: "user",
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
        botError.textContent = error instanceof Error ? error.message : String(error);
        botError.classList.remove("hidden");
      },
    )
    .finally(() => {
      botSending = false;
      renderBotView();
    });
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

// Handle X status & send requests routed from background.ts.
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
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
    X_RULES_KEY in changes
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

window.addEventListener("pagehide", () => {
  closed = true;
  unsubscribeChannel?.();
  rpc.dispose();
});

void hydrateStorage();
