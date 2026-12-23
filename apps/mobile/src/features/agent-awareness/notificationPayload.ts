function dataFromNotificationResponse(response: unknown): Record<string, unknown> | null {
  if (typeof response !== "object" || response === null) {
    return null;
  }
  const notification = (response as { readonly notification?: unknown }).notification;
  if (typeof notification !== "object" || notification === null) {
    return null;
  }
  const request = (notification as { readonly request?: unknown }).request;
  if (typeof request !== "object" || request === null) {
    return null;
  }
  const content = (request as { readonly content?: unknown }).content;
  if (typeof content !== "object" || content === null) {
    return null;
  }
  const data = (content as { readonly data?: unknown }).data;
  return typeof data === "object" && data !== null ? (data as Record<string, unknown>) : null;
}

function identifierFromNotificationResponse(response: unknown): string | null {
  if (typeof response !== "object" || response === null) {
    return null;
  }
  const notification = (response as { readonly notification?: unknown }).notification;
  if (typeof notification !== "object" || notification === null) {
    return null;
  }
  const request = (notification as { readonly request?: unknown }).request;
  if (typeof request !== "object" || request === null) {
    return null;
  }
  const identifier = (request as { readonly identifier?: unknown }).identifier;
  return typeof identifier === "string" ? identifier : null;
}

const OPENBOT_SECTIONS = new Set([
  "search",
  "followUps",
  "tasks",
  "dashboard",
  "workflows",
  "schedule",
  "library",
  "crm",
  "remoteDesktop",
  "computerUse",
  "browserProfiles",
  "vault",
  "email",
  "extensions",
  "integrations",
  "marketplace",
  "notifications",
  "policies",
  "archivedThreads",
  "transfer",
  "wrapped",
]);

function encodeThreadDeepLink(input: {
  readonly environmentId: string;
  readonly threadId: string;
}): string | null {
  if (input.environmentId.length === 0 || input.threadId.length === 0) {
    return null;
  }
  try {
    return `/threads/${encodeURIComponent(input.environmentId)}/${encodeURIComponent(input.threadId)}`;
  } catch {
    return null;
  }
}

function encodeOpenBotChannelDeepLink(input: {
  readonly environmentId: string;
  readonly channelId: string;
}): string | null {
  if (input.environmentId.length === 0 || input.channelId.length === 0) {
    return null;
  }
  try {
    return `/settings/bots/channel/${encodeURIComponent(input.environmentId)}/${encodeURIComponent(input.channelId)}`;
  } catch {
    return null;
  }
}

function encodeOpenBotBotDeepLink(input: {
  readonly environmentId: string;
  readonly botId: string;
}): string | null {
  if (input.environmentId.length === 0 || input.botId.length === 0) {
    return null;
  }
  try {
    return `/settings/bots/bot/${encodeURIComponent(input.environmentId)}/${encodeURIComponent(input.botId)}`;
  } catch {
    return null;
  }
}

function encodeOpenBotSectionDeepLink(input: {
  readonly environmentId: string;
  readonly section: string;
  readonly focusTaskId?: string;
}): string | null {
  if (input.environmentId.length === 0 || !OPENBOT_SECTIONS.has(input.section)) {
    return null;
  }
  try {
    const base = `/settings/bots/section/${encodeURIComponent(input.environmentId)}/${encodeURIComponent(input.section)}`;
    return input.focusTaskId && input.focusTaskId.length > 0
      ? `${base}?focusTaskId=${encodeURIComponent(input.focusTaskId)}`
      : base;
  } catch {
    return null;
  }
}

function normalizeNotificationDeepLink(value: string): string | null {
  if (value.trim() !== value || value.startsWith("//") || value.includes("#")) {
    return null;
  }

  if (value.startsWith("openbot://")) {
    const stripped = value.slice("openbot://".length);
    const queryIdx = stripped.indexOf("?");
    const pathname = (queryIdx === -1 ? stripped : stripped.slice(0, queryIdx)).replace(/\/+$/, "");
    const query = new URLSearchParams(queryIdx === -1 ? "" : stripped.slice(queryIdx + 1));
    const parts = pathname.split("/");
    try {
      if (parts[0] === "channels" && parts.length === 3) {
        return encodeOpenBotChannelDeepLink({
          environmentId: decodeURIComponent(parts[1] ?? ""),
          channelId: decodeURIComponent(parts[2] ?? ""),
        });
      }
      if ((parts[0] === "bots" || parts[0] === "agents") && parts.length === 3) {
        return encodeOpenBotBotDeepLink({
          environmentId: decodeURIComponent(parts[1] ?? ""),
          botId: decodeURIComponent(parts[2] ?? ""),
        });
      }
      if (parts[0] === "sections" && parts.length === 3) {
        return encodeOpenBotSectionDeepLink({
          environmentId: decodeURIComponent(parts[1] ?? ""),
          section: decodeURIComponent(parts[2] ?? ""),
          focusTaskId: query.get("focusTaskId") ?? undefined,
        });
      }
      if (parts[0] === "sections" && parts.length === 2) {
        return encodeOpenBotSectionDeepLink({
          environmentId: query.get("environmentId")?.trim() || "default",
          section: decodeURIComponent(parts[1] ?? ""),
          focusTaskId: query.get("focusTaskId") ?? undefined,
        });
      }
    } catch {
      return null;
    }
    return null;
  }

  const queryIdx = value.indexOf("?");
  const pathname = queryIdx === -1 ? value : value.slice(0, queryIdx);
  const parts = pathname.split("/");

  if (parts.length === 4 && parts[0] === "" && parts[1] === "threads") {
    if (queryIdx !== -1) return null;
    try {
      return encodeThreadDeepLink({
        environmentId: decodeURIComponent(parts[2] ?? ""),
        threadId: decodeURIComponent(parts[3] ?? ""),
      });
    } catch {
      return null;
    }
  }

  if (parts[0] === "" && parts[1] === "settings" && parts[2] === "bots") {
    try {
      if (parts[3] === "channel" && parts.length === 6 && queryIdx === -1) {
        return encodeOpenBotChannelDeepLink({
          environmentId: decodeURIComponent(parts[4] ?? ""),
          channelId: decodeURIComponent(parts[5] ?? ""),
        });
      }
      if (parts[3] === "bot" && parts.length === 6 && queryIdx === -1) {
        return encodeOpenBotBotDeepLink({
          environmentId: decodeURIComponent(parts[4] ?? ""),
          botId: decodeURIComponent(parts[5] ?? ""),
        });
      }
      if (parts[3] === "section" && parts.length === 6) {
        const query = new URLSearchParams(queryIdx === -1 ? "" : value.slice(queryIdx + 1));
        return encodeOpenBotSectionDeepLink({
          environmentId: decodeURIComponent(parts[4] ?? ""),
          section: decodeURIComponent(parts[5] ?? ""),
          focusTaskId: query.get("focusTaskId") ?? undefined,
        });
      }
    } catch {
      return null;
    }
  }

  return null;
}

export function threadDeepLinkOnScreen(pathname: string): string | null {
  const threadMatch = /^\/threads\/([^/]+)\/([^/]+)(?:\/|$)/.exec(pathname);
  if (threadMatch?.[1] && threadMatch[2]) {
    return `/threads/${threadMatch[1]}/${threadMatch[2]}`;
  }
  const channelMatch = /^\/settings\/bots\/channel\/([^/]+)\/([^/]+)(?:\/|$)/.exec(pathname);
  if (channelMatch?.[1] && channelMatch[2]) {
    return `/settings/bots/channel/${channelMatch[1]}/${channelMatch[2]}`;
  }
  return null;
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

export function extractAgentNotificationDeepLink(response: unknown): string | null {
  const data = dataFromNotificationResponse(response);
  const deepLink = data?.deepLink;
  if (typeof deepLink === "string") {
    const normalizedDeepLink = normalizeNotificationDeepLink(deepLink);
    if (normalizedDeepLink) {
      return normalizedDeepLink;
    }
  }

  const environmentId = nonEmptyString(data?.environmentId);
  if (!environmentId) {
    return null;
  }

  const channelId = nonEmptyString(data?.channelId);
  if (channelId) {
    return encodeOpenBotChannelDeepLink({ environmentId, channelId });
  }

  const section = nonEmptyString(data?.openbotSection) ?? nonEmptyString(data?.section);
  const taskId = nonEmptyString(data?.taskId);
  if (section && OPENBOT_SECTIONS.has(section)) {
    return encodeOpenBotSectionDeepLink({
      environmentId,
      section,
      ...(taskId ? { focusTaskId: taskId } : undefined),
    });
  }

  const kind = nonEmptyString(data?.kind) ?? nonEmptyString(data?.type);
  if (
    taskId ||
    kind === "openbot-task" ||
    kind === "task" ||
    kind === "approval" ||
    kind === "vault-approval"
  ) {
    return encodeOpenBotSectionDeepLink({
      environmentId,
      section: kind === "vault-approval" ? "vault" : "tasks",
      ...(taskId ? { focusTaskId: taskId } : undefined),
    });
  }

  const threadId = nonEmptyString(data?.threadId);
  if (threadId) {
    return encodeThreadDeepLink({ environmentId, threadId });
  }

  const botId = nonEmptyString(data?.botId) ?? nonEmptyString(data?.agentId);
  if (botId) {
    return encodeOpenBotBotDeepLink({ environmentId, botId });
  }

  return null;
}

function optionalBoolean(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

export function extractAgentNotificationOpenBotAgent(response: unknown): {
  readonly environmentId: string;
  readonly botId: string;
  readonly hidden?: boolean;
} | null {
  const data = dataFromNotificationResponse(response);
  const hidden =
    optionalBoolean(data?.hidden) ??
    optionalBoolean(data?.botHidden) ??
    optionalBoolean(data?.agentHidden);
  const environmentId = nonEmptyString(data?.environmentId);
  const botId = nonEmptyString(data?.botId) ?? nonEmptyString(data?.agentId);
  if (environmentId && botId) {
    return { environmentId, botId, ...(hidden !== undefined ? { hidden } : undefined) };
  }
  const deepLink = extractAgentNotificationDeepLink(response);
  if (!deepLink) return null;
  const match = /^\/settings\/bots\/bot\/([^/]+)\/([^/?#]+)$/.exec(deepLink);
  if (!match?.[1] || !match[2]) return null;
  try {
    return {
      environmentId: decodeURIComponent(match[1]),
      botId: decodeURIComponent(match[2]),
      ...(hidden !== undefined ? { hidden } : undefined),
    };
  } catch {
    return null;
  }
}

export function routeAgentNotificationResponseOnce(input: {
  readonly handledResponseIds: Set<string>;
  readonly response: unknown;
  readonly navigate: (deepLink: string) => void;
}): void {
  const responseId = identifierFromNotificationResponse(input.response);
  if (responseId && input.handledResponseIds.has(responseId)) {
    return;
  }
  const deepLink = extractAgentNotificationDeepLink(input.response);
  if (deepLink) {
    input.navigate(deepLink);
  }
  if (responseId) {
    input.handledResponseIds.add(responseId);
  }
}
