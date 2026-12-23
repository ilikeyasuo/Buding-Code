import type { OpenBotHubSection } from "../features/openbot/OpenBotSectionScreen.tsx";
import { type AppLink, parseAppLink } from "./appLinks.ts";

const OPENBOT_SECTIONS = new Set<OpenBotHubSection>([
  "search",
  "tasks",
  "followUps",
  "archivedThreads",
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
  "transfer",
  "wrapped",
]);

function nonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function asOpenBotSection(value: unknown): OpenBotHubSection | null {
  const s = nonEmptyString(value);
  return s !== null && OPENBOT_SECTIONS.has(s as OpenBotHubSection)
    ? (s as OpenBotHubSection)
    : null;
}

/**
 * The screen a tapped notification opens, from the relay's payload body (matching apps/mobile's
 * `extractAgentNotificationDeepLink`). Routes thread replies AND OpenBot channel/bot/task/section
 * notifications while rejecting unrelated settings or external URLs.
 */
export function notificationLinkFromBody(body: string): AppLink | null {
  let data: unknown;
  try {
    data = JSON.parse(body);
  } catch {
    return null;
  }
  if (typeof data !== "object" || data === null) return null;
  const record = data as Readonly<Record<string, unknown>>;
  const deepLink = record.deepLink;
  if (typeof deepLink === "string" && !deepLink.includes("#")) {
    const link = parseAppLink(deepLink);
    if (link?.kind === "thread" && !deepLink.includes("?")) return link;
    if (
      link?.kind === "openbot-channel" ||
      link?.kind === "openbot-bot" ||
      link?.kind === "openbot-section"
    ) {
      return link;
    }
  }

  const environmentId = nonEmptyString(record.environmentId);
  if (environmentId === null) return null;

  const channelId = nonEmptyString(record.channelId);
  if (channelId !== null) {
    return { kind: "openbot-channel", environmentId, channelId };
  }

  const section = asOpenBotSection(record.openbotSection) ?? asOpenBotSection(record.section);
  const taskId = nonEmptyString(record.taskId);
  if (section !== null) {
    return {
      kind: "openbot-section",
      environmentId,
      section,
      ...(taskId ? { focusTaskId: taskId } : undefined),
    };
  }

  const kind = nonEmptyString(record.kind) ?? nonEmptyString(record.type);
  if (
    taskId !== null ||
    kind === "openbot-task" ||
    kind === "task" ||
    kind === "approval" ||
    kind === "vault-approval"
  ) {
    return {
      kind: "openbot-section",
      environmentId,
      section: kind === "vault-approval" ? "vault" : "tasks",
      ...(taskId ? { focusTaskId: taskId } : undefined),
    };
  }

  const threadId = nonEmptyString(record.threadId);
  if (threadId !== null) {
    return { kind: "thread", environmentId, threadId };
  }

  const botId = nonEmptyString(record.botId) ?? nonEmptyString(record.agentId);
  if (botId !== null) {
    return { kind: "openbot-bot", environmentId, botId };
  }

  return null;
}

function optionalBoolean(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

export function notificationOpenBotAgentFromBody(body: string): {
  readonly environmentId: string;
  readonly botId: string;
  readonly hidden?: boolean;
} | null {
  let data: unknown;
  try {
    data = JSON.parse(body);
  } catch {
    return null;
  }
  if (typeof data !== "object" || data === null) return null;
  const record = data as Readonly<Record<string, unknown>>;
  const hidden =
    optionalBoolean(record.hidden) ??
    optionalBoolean(record.botHidden) ??
    optionalBoolean(record.agentHidden);
  const environmentId = nonEmptyString(record.environmentId);
  const botId = nonEmptyString(record.botId) ?? nonEmptyString(record.agentId);
  if (environmentId !== null && botId !== null) {
    return { environmentId, botId, ...(hidden !== undefined ? { hidden } : undefined) };
  }
  const link = notificationLinkFromBody(body);
  if (link?.kind === "openbot-bot") {
    return {
      environmentId: link.environmentId,
      botId: link.botId,
      ...(hidden !== undefined ? { hidden } : undefined),
    };
  }
  return null;
}
