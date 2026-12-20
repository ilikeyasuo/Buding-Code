export type OpenBotChatCardPayload =
  | OpenBotSkillSuggestionCardData
  | OpenBotMarketplaceSuggestionCardData
  | OpenBotRoutineCardData
  | OpenBotRoutineWebhookCardData
  | OpenBotDashboardPageCardData
  | OpenBotSettingLinkCardData
  | OpenBotChatVisualCardData
  | OpenBotMediaApprovalCardData
  | OpenBotServerInstallCardData
  | OpenBotGoogleAppsStopCardData;

export interface OpenBotSkillSuggestionCardData {
  readonly kind: "skill-suggestion";
  readonly action: "create" | "update" | "install";
  readonly skillId?: string;
  readonly versionId?: string;
  readonly version?: number;
  readonly suggestionId?: string;
  readonly skillName: string;
  readonly question: string;
  readonly description?: string;
  readonly instructions?: string;
  readonly botId?: string;
}

export interface OpenBotMarketplaceSuggestionCardData {
  readonly kind: "marketplace-suggestion";
  readonly itemKind: "agent" | "skill" | "plugin" | "app";
  readonly appId: string;
  readonly listingId?: string;
  readonly versionId?: string;
  readonly name: string;
  readonly description: string;
  readonly iconUrl?: string | null;
  readonly shareUrl?: string;
  readonly botId?: string;
}

export interface OpenBotRoutineCardData {
  readonly kind: "routine";
  readonly action: "created" | "updated";
  readonly routineId: string;
  readonly routineName: string;
  readonly scheduleLabel?: string;
  readonly cron?: string;
  readonly timezone?: string;
  readonly nextRunAt?: string | null;
  readonly active?: boolean;
  readonly agentId?: string;
  readonly channelId?: string;
}

export interface OpenBotRoutineWebhookCardData {
  readonly kind: "routine-webhook";
  readonly action: "created" | "updated";
  readonly routineId: string;
  readonly routineName: string;
  readonly url: string | null;
  readonly secret?: string | null;
  readonly urlToken?: string | null;
  readonly eventType?: string | null;
  readonly filters?: ReadonlyArray<string>;
  readonly connected?: boolean | null;
  readonly active?: boolean;
  readonly agentId?: string;
  readonly channelId?: string;
}

export interface OpenBotDashboardPageCardData {
  readonly kind: "dashboard-page";
  readonly action: "created" | "updated" | "shown" | "published";
  readonly pageId: string;
  readonly title: string;
  readonly publicUrl?: string | null;
  readonly protected?: boolean;
  readonly agentId?: string;
}

export interface OpenBotSettingLinkCardData {
  readonly kind: "setting-link";
  readonly settingId: string;
  readonly title?: string;
  readonly path?: ReadonlyArray<string>;
  readonly note?: string;
  readonly agentId?: string;
  readonly agentName?: string;
}

export interface OpenBotChatVisualCardData {
  readonly kind: "chat-visual";
  readonly title?: string;
  readonly html?: string;
  readonly src?: string;
  readonly height?: number;
  readonly remoteContent?: boolean;
}

export interface OpenBotMediaApprovalModelOption {
  readonly id: string;
  readonly name: string;
  readonly maker?: string;
  readonly aspects?: ReadonlyArray<string>;
  readonly resolutions?: ReadonlyArray<string>;
  readonly durations?: ReadonlyArray<number>;
  readonly audio?: boolean;
  readonly credits?: number;
}

export interface OpenBotMediaApprovalCardData {
  readonly kind: "media-approval";
  readonly requestId?: string;
  readonly mediaKind: "image" | "video" | "file";
  readonly prompt?: string;
  readonly fileName?: string;
  readonly mimeType?: string;
  readonly sizeBytes?: number;
  readonly destination?: string;
  readonly reason?: string;
  readonly model?: string;
  readonly aspect?: string | null;
  readonly resolution?: string | null;
  readonly duration?: number | null;
  readonly audio?: boolean;
  readonly costCredits?: number | null;
  readonly models?: ReadonlyArray<OpenBotMediaApprovalModelOption>;
  readonly agentName?: string;
}

export interface OpenBotServerInstallCardData {
  readonly kind: "server-install";
  readonly name: string | null;
  readonly command?: string;
  readonly url?: string;
  readonly step?: "waiting" | "starting" | "connected" | "offline" | "expired";
  readonly expiresAt?: number;
  readonly safetyNotice?: string;
}

export interface OpenBotGoogleAppsStopCardData {
  readonly kind: "google-apps-stop";
  readonly stop: "limit" | "credits";
  readonly app: "gmail" | "calendar" | "drive";
  readonly message?: string;
  readonly resetsAt?: number;
  readonly limitCredits?: number | null;
  readonly callsUsed?: number;
  readonly allowance?: number;
}

export interface ParsedOpenBotMessageCards {
  readonly text: string;
  readonly cards: ReadonlyArray<OpenBotChatCardPayload>;
}

const CARD_FENCE_RE =
  /```(openbot-card|openbot-action|openbot-visual|html-preview|html_preview|html-render|html_render|chat-visual)\s*\n([\s\S]*?)```/giu;
const CARD_COMMENT_RE = /<!--\s*openbot(?:-|:)card\s*:\s*(\{[\s\S]*?\})\s*-->/giu;

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function asStringArray(value: unknown): ReadonlyArray<string> | undefined {
  if (!Array.isArray(value)) return undefined;
  const items = value
    .map((entry) => (typeof entry === "string" ? entry.trim() : ""))
    .filter((entry) => entry.length > 0);
  return items.length > 0 ? items : undefined;
}

function asFiniteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function asBoolean(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

function parseMediaModels(
  value: unknown,
): ReadonlyArray<OpenBotMediaApprovalModelOption> | undefined {
  if (!Array.isArray(value)) return undefined;
  const models: OpenBotMediaApprovalModelOption[] = [];
  for (const raw of value) {
    const record = asRecord(raw);
    if (!record) continue;
    const id = asNonEmptyString(record.id);
    const name = asNonEmptyString(record.name);
    if (!id || !name) continue;
    const durations = Array.isArray(record.durations)
      ? record.durations.filter(
          (entry): entry is number => typeof entry === "number" && Number.isFinite(entry),
        )
      : undefined;
    const maker = asNonEmptyString(record.maker);
    const aspects = asStringArray(record.aspects);
    const resolutions = asStringArray(record.resolutions);
    const audio = asBoolean(record.audio);
    const credits = asFiniteNumber(record.credits);
    models.push({
      id,
      name,
      ...(maker !== undefined ? { maker } : {}),
      ...(aspects !== undefined ? { aspects } : {}),
      ...(resolutions !== undefined && resolutions.length > 0 ? { resolutions } : {}),
      ...(durations !== undefined && durations.length > 0 ? { durations } : {}),
      ...(audio !== undefined ? { audio } : {}),
      ...(credits !== undefined ? { credits } : {}),
    });
  }
  return models.length > 0 ? models : undefined;
}

export function normalizeOpenBotCardPayload(raw: unknown): OpenBotChatCardPayload | null {
  const record = asRecord(raw);
  if (!record) return null;
  const kind = asNonEmptyString(record.kind ?? record.type)?.toLowerCase();
  if (!kind) return null;

  if (kind === "skill-suggestion" || kind === "skill_suggestion") {
    const skillName = asNonEmptyString(record.skillName ?? record.name);
    if (!skillName) return null;
    const rawAction = asNonEmptyString(record.action)?.toLowerCase();
    const action =
      rawAction === "update" ? "update" : rawAction === "install" ? "install" : "create";
    const question =
      asNonEmptyString(record.question ?? record.description) ??
      (action === "update"
        ? `Update the ${skillName} skill with the latest workflow.`
        : `Save ${skillName} as a reusable skill.`);
    const skillId = asNonEmptyString(record.skillId);
    const versionId = asNonEmptyString(record.versionId);
    const version = asFiniteNumber(record.version);
    const suggestionId = asNonEmptyString(record.suggestionId);
    const description = asNonEmptyString(record.description);
    const instructions = asNonEmptyString(record.instructions);
    const botId = asNonEmptyString(record.botId ?? record.agentId);
    return {
      kind: "skill-suggestion",
      action,
      skillName,
      question,
      ...(skillId !== undefined ? { skillId } : {}),
      ...(versionId !== undefined ? { versionId } : {}),
      ...(version !== undefined ? { version } : {}),
      ...(suggestionId !== undefined ? { suggestionId } : {}),
      ...(description !== undefined ? { description } : {}),
      ...(instructions !== undefined ? { instructions } : {}),
      ...(botId !== undefined ? { botId } : {}),
    };
  }

  if (kind === "marketplace-suggestion" || kind === "marketplace_suggestion") {
    const appId = asNonEmptyString(record.appId ?? record.slug ?? record.listingId ?? record.id);
    const name = asNonEmptyString(record.name ?? record.title) ?? appId;
    if (!appId || !name) return null;
    const rawItemKind = asNonEmptyString(record.itemKind ?? record.category)?.toLowerCase();
    const itemKind =
      rawItemKind === "agent" ||
      rawItemKind === "skill" ||
      rawItemKind === "plugin" ||
      rawItemKind === "app"
        ? rawItemKind
        : "plugin";
    const listingId = asNonEmptyString(record.listingId);
    const versionId = asNonEmptyString(record.versionId);
    const shareUrl = asNonEmptyString(record.shareUrl ?? record.url);
    const botId = asNonEmptyString(record.botId ?? record.agentId);
    const iconUrl =
      record.iconUrl === null ? null : (asNonEmptyString(record.iconUrl) ?? undefined);
    return {
      kind: "marketplace-suggestion",
      itemKind,
      appId,
      name,
      description: asNonEmptyString(record.description ?? record.tagline) ?? "",
      ...(listingId !== undefined ? { listingId } : {}),
      ...(versionId !== undefined ? { versionId } : {}),
      ...(iconUrl !== undefined ? { iconUrl } : {}),
      ...(shareUrl !== undefined ? { shareUrl } : {}),
      ...(botId !== undefined ? { botId } : {}),
    };
  }

  if (kind === "routine" || kind === "routine-schedule" || kind === "routine_schedule") {
    const routineId = asNonEmptyString(record.routineId ?? record.id);
    const routineName = asNonEmptyString(record.routineName ?? record.name);
    if (!routineId || !routineName) return null;
    const action =
      asNonEmptyString(record.action)?.toLowerCase() === "updated" ? "updated" : "created";
    const scheduleLabel = asNonEmptyString(record.scheduleLabel ?? record.schedule);
    const cron = asNonEmptyString(record.cron);
    const timezone = asNonEmptyString(record.timezone);
    const nextRunAt =
      record.nextRunAt === null ? null : (asNonEmptyString(record.nextRunAt) ?? undefined);
    const active = asBoolean(record.active);
    const agentId = asNonEmptyString(record.agentId ?? record.botId);
    const channelId = asNonEmptyString(record.channelId);
    return {
      kind: "routine",
      action,
      routineId,
      routineName,
      ...(scheduleLabel !== undefined ? { scheduleLabel } : {}),
      ...(cron !== undefined ? { cron } : {}),
      ...(timezone !== undefined ? { timezone } : {}),
      ...(nextRunAt !== undefined ? { nextRunAt } : {}),
      ...(active !== undefined ? { active } : {}),
      ...(agentId !== undefined ? { agentId } : {}),
      ...(channelId !== undefined ? { channelId } : {}),
    };
  }

  if (kind === "routine-webhook" || kind === "routine_webhook") {
    const routineId = asNonEmptyString(record.routineId ?? record.id);
    const routineName = asNonEmptyString(record.routineName ?? record.name);
    if (!routineId || !routineName) return null;
    const action =
      asNonEmptyString(record.action)?.toLowerCase() === "updated" ? "updated" : "created";
    const url = asNonEmptyString(record.url ?? record.webhookUrl) ?? null;
    const secret = record.secret === null ? null : (asNonEmptyString(record.secret) ?? undefined);
    const urlToken =
      record.urlToken === null ? null : (asNonEmptyString(record.urlToken) ?? undefined);
    const eventType =
      record.eventType === null ? null : (asNonEmptyString(record.eventType) ?? undefined);
    const filters = asStringArray(record.filters);
    const connected = record.connected === null ? null : (asBoolean(record.connected) ?? undefined);
    const active = asBoolean(record.active);
    const agentId = asNonEmptyString(record.agentId ?? record.botId);
    const channelId = asNonEmptyString(record.channelId);
    return {
      kind: "routine-webhook",
      action,
      routineId,
      routineName,
      url,
      ...(secret !== undefined ? { secret } : {}),
      ...(urlToken !== undefined ? { urlToken } : {}),
      ...(eventType !== undefined ? { eventType } : {}),
      ...(filters !== undefined ? { filters } : {}),
      ...(connected !== undefined ? { connected } : {}),
      ...(active !== undefined ? { active } : {}),
      ...(agentId !== undefined ? { agentId } : {}),
      ...(channelId !== undefined ? { channelId } : {}),
    };
  }

  if (kind === "dashboard-page" || kind === "dashboard_page") {
    const pageId = asNonEmptyString(record.pageId ?? record.id);
    const title = asNonEmptyString(record.title ?? record.name);
    if (!pageId || !title) return null;
    const rawAction = asNonEmptyString(record.action)?.toLowerCase();
    const action =
      rawAction === "updated" || rawAction === "shown" || rawAction === "published"
        ? rawAction
        : "created";
    const publicUrl =
      record.publicUrl === null
        ? null
        : (asNonEmptyString(record.publicUrl ?? record.url) ?? undefined);
    const isProtected = asBoolean(record.protected);
    const agentId = asNonEmptyString(record.agentId ?? record.botId);
    return {
      kind: "dashboard-page",
      action,
      pageId,
      title,
      ...(publicUrl !== undefined ? { publicUrl } : {}),
      ...(isProtected !== undefined ? { protected: isProtected } : {}),
      ...(agentId !== undefined ? { agentId } : {}),
    };
  }

  if (kind === "setting-link" || kind === "setting_link") {
    const settingId = asNonEmptyString(record.settingId ?? record.id);
    if (!settingId) return null;
    const title = asNonEmptyString(record.title);
    const path = asStringArray(record.path);
    const note = asNonEmptyString(record.note);
    const agentId = asNonEmptyString(record.agentId ?? record.botId);
    const agentName = asNonEmptyString(record.agentName);
    return {
      kind: "setting-link",
      settingId,
      ...(title !== undefined ? { title } : {}),
      ...(path !== undefined ? { path } : {}),
      ...(note !== undefined ? { note } : {}),
      ...(agentId !== undefined ? { agentId } : {}),
      ...(agentName !== undefined ? { agentName } : {}),
    };
  }

  if (
    kind === "chat-visual" ||
    kind === "chat_visual" ||
    kind === "html-preview" ||
    kind === "html_preview" ||
    kind === "html-render" ||
    kind === "html_render"
  ) {
    const html = asNonEmptyString(record.html ?? record.content);
    const src = asNonEmptyString(record.src ?? record.url);
    if (!html && !src) return null;
    const title = asNonEmptyString(record.title);
    const height = asFiniteNumber(record.height);
    const remoteContent = asBoolean(record.remoteContent);
    return {
      kind: "chat-visual",
      ...(title !== undefined ? { title } : {}),
      ...(html !== undefined ? { html } : {}),
      ...(src !== undefined ? { src } : {}),
      ...(height !== undefined ? { height } : {}),
      ...(remoteContent !== undefined ? { remoteContent } : {}),
    };
  }

  if (kind === "media-approval" || kind === "media_approval") {
    const rawMediaKind = asNonEmptyString(record.mediaKind ?? record.mediaType)?.toLowerCase();
    const mediaKind = rawMediaKind === "image" || rawMediaKind === "video" ? rawMediaKind : "file";
    const prompt = asNonEmptyString(record.prompt);
    const fileName = asNonEmptyString(record.fileName ?? record.name);
    if (!prompt && !fileName) return null;
    const requestId = asNonEmptyString(record.requestId ?? record.id);
    const mimeType = asNonEmptyString(record.mimeType);
    const sizeBytes = asFiniteNumber(record.sizeBytes);
    const destination = asNonEmptyString(record.destination);
    const reason = asNonEmptyString(record.reason);
    const model = asNonEmptyString(record.model);
    const aspect = record.aspect === null ? null : (asNonEmptyString(record.aspect) ?? undefined);
    const resolution =
      record.resolution === null ? null : (asNonEmptyString(record.resolution) ?? undefined);
    const duration =
      record.duration === null ? null : (asFiniteNumber(record.duration) ?? undefined);
    const audio = asBoolean(record.audio);
    const costCredits =
      record.costCredits === null ? null : (asFiniteNumber(record.costCredits) ?? undefined);
    const models = parseMediaModels(record.models);
    const agentName = asNonEmptyString(record.agentName);
    return {
      kind: "media-approval",
      mediaKind,
      ...(requestId !== undefined ? { requestId } : {}),
      ...(prompt !== undefined ? { prompt } : {}),
      ...(fileName !== undefined ? { fileName } : {}),
      ...(mimeType !== undefined ? { mimeType } : {}),
      ...(sizeBytes !== undefined ? { sizeBytes } : {}),
      ...(destination !== undefined ? { destination } : {}),
      ...(reason !== undefined ? { reason } : {}),
      ...(model !== undefined ? { model } : {}),
      ...(aspect !== undefined ? { aspect } : {}),
      ...(resolution !== undefined ? { resolution } : {}),
      ...(duration !== undefined ? { duration } : {}),
      ...(audio !== undefined ? { audio } : {}),
      ...(costCredits !== undefined ? { costCredits } : {}),
      ...(models !== undefined ? { models } : {}),
      ...(agentName !== undefined ? { agentName } : {}),
    };
  }

  if (kind === "server-install" || kind === "server_install") {
    const command = asNonEmptyString(record.command);
    const name = asNonEmptyString(record.name) ?? null;
    const rawStep = asNonEmptyString(record.step)?.toLowerCase();
    const step =
      rawStep === "waiting" ||
      rawStep === "starting" ||
      rawStep === "connected" ||
      rawStep === "offline" ||
      rawStep === "expired"
        ? rawStep
        : undefined;
    if (!command && !name && !step) return null;
    const url = asNonEmptyString(record.url);
    const expiresAt = asFiniteNumber(record.expiresAt);
    const safetyNotice = asNonEmptyString(record.safetyNotice);
    return {
      kind: "server-install",
      name,
      ...(command !== undefined ? { command } : {}),
      ...(url !== undefined ? { url } : {}),
      ...(step !== undefined ? { step } : {}),
      ...(expiresAt !== undefined ? { expiresAt } : {}),
      ...(safetyNotice !== undefined ? { safetyNotice } : {}),
    };
  }

  if (
    kind === "google-apps-stop" ||
    kind === "google_apps_stop" ||
    kind === "google-apps-stop-card" ||
    kind === "google_apps_stop_card"
  ) {
    const rawStop = asNonEmptyString(record.stop)?.toLowerCase();
    const stop = rawStop === "credits" ? "credits" : rawStop === "limit" ? "limit" : null;
    const rawApp = asNonEmptyString(record.app)?.toLowerCase();
    const app = rawApp === "gmail" || rawApp === "calendar" || rawApp === "drive" ? rawApp : null;
    if (!stop || !app) return null;
    const message = asNonEmptyString(record.message);
    const resetsAt = asFiniteNumber(record.resetsAt);
    const limitCredits =
      record.limitCredits === null ? null : (asFiniteNumber(record.limitCredits) ?? undefined);
    const callsUsed = asFiniteNumber(record.callsUsed);
    const allowance = asFiniteNumber(record.allowance);
    return {
      kind: "google-apps-stop",
      stop,
      app,
      ...(message !== undefined ? { message } : {}),
      ...(resetsAt !== undefined ? { resetsAt } : {}),
      ...(limitCredits !== undefined ? { limitCredits } : {}),
      ...(callsUsed !== undefined ? { callsUsed } : {}),
      ...(allowance !== undefined ? { allowance } : {}),
    };
  }

  return null;
}

function parseJsonCards(rawJson: string): ReadonlyArray<OpenBotChatCardPayload> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return [];
  }
  const list = Array.isArray(parsed) ? parsed : [parsed];
  const cards: OpenBotChatCardPayload[] = [];
  for (const item of list) {
    const normalized = normalizeOpenBotCardPayload(item);
    if (normalized) cards.push(normalized);
  }
  return cards;
}

export function parseOpenBotMessageCards(rawText: string): ParsedOpenBotMessageCards {
  if (
    !rawText.includes("```") &&
    !rawText.includes("openbot-card") &&
    !rawText.includes("openbot:card")
  ) {
    return { text: rawText, cards: [] };
  }

  const cards: OpenBotChatCardPayload[] = [];

  let stripped = rawText.replace(CARD_FENCE_RE, (fullMatch, rawLang: string, rawBody: string) => {
    const lang = rawLang.toLowerCase();
    const body = rawBody.trim();
    if (!body) return fullMatch;

    if (
      lang === "html-preview" ||
      lang === "html_preview" ||
      lang === "html-render" ||
      lang === "html_render" ||
      lang === "chat-visual" ||
      lang === "openbot-visual"
    ) {
      if (body.startsWith("{")) {
        const jsonCards = parseJsonCards(body);
        if (jsonCards.length > 0) {
          cards.push(...jsonCards);
          return "";
        }
      }
      const titleMatch = /<title>([^<]{1,120})<\/title>/iu.exec(body);
      const extractedTitle = titleMatch?.[1]?.trim();
      cards.push({
        kind: "chat-visual",
        ...(extractedTitle ? { title: extractedTitle } : {}),
        html: body,
      });
      return "";
    }

    const parsed = parseJsonCards(body);
    if (parsed.length === 0) return fullMatch;
    cards.push(...parsed);
    return "";
  });

  stripped = stripped.replace(CARD_COMMENT_RE, (fullMatch, rawJson: string) => {
    const parsed = parseJsonCards(rawJson);
    if (parsed.length === 0) return fullMatch;
    cards.push(...parsed);
    return "";
  });

  if (cards.length === 0) {
    return { text: rawText, cards: [] };
  }

  return {
    text: stripped.replace(/\n{3,}/g, "\n\n").trim(),
    cards,
  };
}
