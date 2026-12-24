import type { SourceControlProviderKind } from "@t3tools/contracts/sourceControl";
import { openBotMarketLink, openBotMarketPath } from "@t3tools/shared/openbotLinks";

import type { OpenBotHubSection } from "../features/openbot/OpenBotSectionScreen.tsx";
import { promptLinkSearchFromQuery } from "../features/prompt-links/prompt-link-model.ts";
import type { ServerSettingsPage, SettingsRoutes } from "../routes.ts";

/**
 * Where a link opens. apps/mobile's paths (Stack.tsx), mapped onto Nitro's tabs: threads and
 * workflow runs in Chats, pull requests and issues in PRs, settings pages in Settings.
 */
export type AppLink =
  | { readonly kind: "chats" }
  | { readonly kind: "usage" }
  | { readonly kind: "workflows" }
  | { readonly kind: "workflow-run"; readonly environmentId: string; readonly runId: string }
  | { readonly kind: "new-chat"; readonly promptSearch?: string }
  | {
      readonly kind: "thread";
      readonly environmentId: string;
      readonly threadId: string;
      readonly promptSearch?: string;
    }
  | { readonly kind: "thread-review"; readonly environmentId: string; readonly threadId: string }
  | {
      readonly kind: "thread-device";
      readonly environmentId: string;
      readonly threadId: string;
      readonly deviceKey?: string;
    }
  | {
      readonly kind: "thread-terminal";
      readonly environmentId: string;
      readonly threadId: string;
      readonly terminalId?: string;
    }
  | { readonly kind: "thread-files"; readonly environmentId: string; readonly threadId: string }
  | {
      readonly kind: "thread-file";
      readonly environmentId: string;
      readonly threadId: string;
      readonly path: string;
    }
  | {
      readonly kind: "thread-browser";
      readonly environmentId: string;
      readonly threadId: string;
      readonly tabId?: string;
    }
  | { readonly kind: "thread-git"; readonly environmentId: string; readonly threadId: string }
  | {
      readonly kind: "thread-git-commit";
      readonly environmentId: string;
      readonly threadId: string;
    }
  | {
      readonly kind: "thread-git-branches";
      readonly environmentId: string;
      readonly threadId: string;
    }
  | {
      readonly kind: "thread-mcp-app";
      readonly environmentId: string;
      readonly threadId: string;
      readonly itemId: string;
      readonly conversationThreadId?: string;
      readonly revision?: string;
      readonly title?: string;
    }
  | {
      readonly kind: "pull-request";
      readonly environmentId: string;
      readonly projectId: string;
      readonly repository: string;
      readonly number: number;
      readonly host?: string;
    }
  | {
      readonly kind: "issue";
      readonly environmentId: string;
      readonly projectId: string;
      readonly tracker: string;
      readonly scope: string;
      readonly issueKey: string;
      readonly host?: string;
    }
  | { readonly kind: "openbot-channel"; readonly environmentId: string; readonly channelId: string }
  | { readonly kind: "openbot-bot"; readonly environmentId: string; readonly botId: string }
  | {
      readonly kind: "openbot-section";
      readonly environmentId?: string;
      readonly section: OpenBotHubSection;
      readonly focusTaskId?: string;
      readonly openbot?: string;
    }
  | { readonly kind: "settings"; readonly screen: SettingsLinkScreen };

export type SettingsLinkScreen =
  | { readonly name: "Settings" }
  | { readonly name: "Environments" }
  | { readonly name: "Environment"; readonly environmentId: string }
  | { readonly name: "AccessClient"; readonly clientKey: string }
  | { readonly name: "AddEnvironment"; readonly pairingUrl?: string }
  | { readonly name: "ServerSettings"; readonly page: ServerSettingsPage }
  | { readonly name: "OpenBot"; readonly openbot: string }
  | { readonly name: "ScheduledTaskNew"; readonly environmentId?: string }
  | {
      readonly name: "SourceControlProvider";
      readonly environmentId: string;
      readonly kind: SourceControlProviderKind;
    }
  | {
      readonly name: Exclude<
        keyof SettingsRoutes,
        | "Environment"
        | "AccessEnvironment"
        | "AccessClient"
        | "PairingLink"
        | "AddEnvironment"
        | "ServerSettings"
        | "ProviderEnvironments"
        | "Provider"
        | "ProviderSecret"
        | "ProviderVariable"
        | "AddProvider"
        | "AddProviderEnvironments"
        | "AddProviderAgent"
        | "AddProviderDetails"
        | "AddProviderSecret"
        | "AddProviderVariable"
        | "AddProviderSignIn"
        | "SourceControlProvider"
        | "VoiceModels"
        | "CloudVoice"
        | "ScheduledTask"
        | "ScheduledTaskBranch"
        | "ScheduledTaskThread"
        | "ToolsServer"
        | "McpServer"
        | "McpServerVariable"
        | "Project"
        | "LicenseDetail"
        | "OverflowChats"
        | "OverflowBots"
        | "OverflowPullRequests"
        | "OverflowIssues"
        | "OverflowUsage"
      >;
    };

const OPENBOT_SECTION_SET = new Set<OpenBotHubSection>([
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

function asOpenBotSection(value: string | null | undefined): OpenBotHubSection | null {
  if (!value) return null;
  return OPENBOT_SECTION_SET.has(value as OpenBotHubSection) ? (value as OpenBotHubSection) : null;
}

const OPENBOT_SCHEME = /^openbot:\/*/i;

/** Custom schemes (`t3nitro`, `t3nitro-dev`, `budcode`, `budcode-dev`, `budcode-preview`, `t3code`, `t3code-dev`, `t3code-preview`) and hosted universal links. */
const APP_SCHEME = /^(?:t3nitro(?:-dev)?|(?:budcode|t3code)(?:-dev|-preview)?):\/*/i;
const HOSTED_UNIVERSAL_LINK = /^https:\/\/app\.t3\.codes(?:\/|$|\?|#)/i;
const IGNORED_LIFECYCLE_LINK =
  /:\/\/(?:expo-development-client|expo-sharing|incoming-share)(?:\/|$|\?|#)/i;

const SETTINGS_PAGES: Readonly<Record<string, SettingsLinkScreen>> = {
  "": { name: "Settings" },
  bots: { name: "OpenBot" },
  environments: { name: "Environments" },
  access: { name: "Access" },
  "environment-new": { name: "AddEnvironment" },
  notifications: { name: "Notifications" },
  appearance: { name: "Appearance" },
  "app-icon": { name: "AppIcon" },
  haptics: { name: "Haptics" },
  animations: { name: "Animations" },
  "quick-actions": { name: "QuickActions" },
  "thread-rows": { name: "ThreadRows" },
  navigation: { name: "NavigationTabs" },
  "navigation-tabs": { name: "NavigationTabs" },
  language: { name: "Language" },
  "project-grouping": { name: "General" },
  organization: { name: "General" },
  "follow-ups": { name: "Chat" },
  keyboard: { name: "Keyboard" },
  voice: { name: "Voice" },
  microphone: { name: "Voice" },
  "provider-accounts": { name: "Providers" },
  "new-threads": { name: "ServerSettings", page: "threads" },
  "agent-behavior": { name: "ServerSettings", page: "threads" },
  "thread-preferences": { name: "ServerSettings", page: "threads" },
  "source-control": { name: "ServerSettings", page: "source-control" },
  worktrees: { name: "ServerSettings", page: "worktrees" },
  maintenance: { name: "ServerSettings", page: "maintenance" },
  "scheduled-tasks": { name: "ScheduledTasks" },
  tools: { name: "Tools" },
  "home-widgets": { name: "HomeWidgets" },
  project: { name: "Projects" },
  about: { name: "About" },
  "client-storage": { name: "ClientStorage" },
  diagnostics: { name: "Diagnostics" },
  "support-log": { name: "SupportLog" },
  "rate-app": { name: "RateApp" },
  "open-source-licenses": { name: "Licenses" },
  legal: { name: "Legal" },
  labs: { name: "Labs" },
  archive: { name: "Archive" },
};

function decode(segment: string | undefined): string | null {
  if (segment === undefined || segment === "") return null;
  try {
    return decodeURIComponent(segment);
  } catch {
    return null;
  }
}

function decodePathSegments(segments: ReadonlyArray<string>): string | null {
  if (segments.length === 0) return null;
  const decoded: string[] = [];
  for (const segment of segments) {
    const part = decode(segment);
    if (part === null) return null;
    decoded.push(part);
  }
  return decoded.join("/");
}

function withHost<A extends object>(link: A, host: string | null): A & { readonly host?: string } {
  return host ? { ...link, host } : link;
}

/**
 * The screen `href` opens: a `t3nitro://`, `t3code://`, or `https://app.t3.codes/...` URL, or an
 * app path such as a notification's `/threads/<environmentId>/<threadId>`. `null` for unsupported URLs.
 */
export function parseAppLink(href: string): AppLink | null {
  const trimmed = href.trim();
  const routeOnly = trimmed.split(/[?#]/)[0] ?? "";
  if (IGNORED_LIFECYCLE_LINK.test(routeOnly)) return null;

  const market = openBotMarketLink(trimmed);
  if (market) return { kind: "settings", screen: { name: "OpenBot", openbot: market.link } };

  if (OPENBOT_SCHEME.test(trimmed)) {
    const rawRest = trimmed.replace(OPENBOT_SCHEME, "").split("#")[0] ?? "";
    const queryIdx = rawRest.indexOf("?");
    const obPath = (queryIdx === -1 ? rawRest : rawRest.slice(0, queryIdx)).replace(/\/+$/, "");
    const obQuery = new URLSearchParams(queryIdx === -1 ? "" : rawRest.slice(queryIdx + 1));
    const obSegments = obPath === "" ? [] : obPath.split("/");
    const head = obSegments[0];

    if (head === "channels" && obSegments.length === 3) {
      const environmentId = decode(obSegments[1]);
      const channelId = decode(obSegments[2]);
      if (environmentId && channelId) {
        return { kind: "openbot-channel", environmentId, channelId };
      }
      return null;
    }
    if ((head === "bots" || head === "agents") && obSegments.length === 3) {
      const environmentId = decode(obSegments[1]);
      const botId = decode(obSegments[2]);
      if (environmentId && botId) {
        return { kind: "openbot-bot", environmentId, botId };
      }
      return null;
    }
    if (head === "sections") {
      const focusTaskId = obQuery.get("focusTaskId")?.trim();
      if (obSegments.length === 3) {
        const environmentId = decode(obSegments[1]);
        const section = asOpenBotSection(decode(obSegments[2]));
        if (environmentId && section) {
          return {
            kind: "openbot-section",
            environmentId,
            section,
            ...(focusTaskId ? { focusTaskId } : undefined),
          };
        }
        return null;
      }
      if (obSegments.length === 2) {
        const section = asOpenBotSection(decode(obSegments[1]));
        const environmentId = obQuery.get("environmentId")?.trim();
        if (section) {
          return {
            kind: "openbot-section",
            ...(environmentId ? { environmentId } : undefined),
            section,
            ...(focusTaskId ? { focusTaskId } : undefined),
          };
        }
        return null;
      }
      return null;
    }
    if (head === "connect") {
      const pairingUrl = obQuery.get("pairingUrl")?.trim() || obQuery.get("url")?.trim() || trimmed;
      return { kind: "settings", screen: { name: "AddEnvironment", pairingUrl } };
    }
    if (head === "join") {
      const pairingUrl = obQuery.get("pairingUrl")?.trim() || obQuery.get("url")?.trim();
      if (pairingUrl) {
        return { kind: "settings", screen: { name: "AddEnvironment", pairingUrl } };
      }
      return { kind: "settings", screen: { name: "OpenBot", openbot: trimmed } };
    }
    if (head === "invite") {
      const pairingUrl = obQuery.get("pairingUrl")?.trim() || obQuery.get("url")?.trim();
      if (pairingUrl) {
        return { kind: "settings", screen: { name: "AddEnvironment", pairingUrl } };
      }
      const token = decode(obSegments[1])?.trim() || obQuery.get("token")?.trim() || "";
      if (!token) return null;
      return { kind: "settings", screen: { name: "OpenBot", openbot: trimmed } };
    }
    if (head === "near-signature") {
      const nonce = obQuery.get("nonce")?.trim() ?? "";
      const data = obQuery.get("data")?.trim() ?? "";
      if (!nonce || !data) return null;
      const environmentId = obQuery.get("environmentId")?.trim();
      return {
        kind: "openbot-section",
        ...(environmentId ? { environmentId } : undefined),
        section: "extensions",
        openbot: trimmed,
      };
    }
    if (head === "plugins" && obSegments.length >= 2) {
      const environmentId = obQuery.get("environmentId")?.trim();
      return {
        kind: "openbot-section",
        ...(environmentId ? { environmentId } : undefined),
        section: "extensions",
        openbot: `https://openbot.run/plugins/${obSegments.slice(1).join("/")}`,
      };
    }
    if (head === "templates" && obSegments.length >= 2) {
      const environmentId = obQuery.get("environmentId")?.trim();
      const templatePath = obSegments.slice(1).join("/");
      const agentUrl = `https://openbot.run/agents/${templatePath}`;
      const marketUrl = `https://openbot.run/marketplace/agents/${templatePath}`;
      const openbot = openBotMarketLink(agentUrl)
        ? agentUrl
        : openBotMarketLink(marketUrl)
          ? marketUrl
          : agentUrl;
      return {
        kind: "openbot-section",
        ...(environmentId ? { environmentId } : undefined),
        section: "marketplace",
        openbot,
      };
    }
    return null;
  }

  let rest: string;
  if (APP_SCHEME.test(trimmed)) {
    rest = trimmed.replace(APP_SCHEME, "");
  } else if (HOSTED_UNIVERSAL_LINK.test(trimmed)) {
    rest = trimmed.replace(/^https:\/\/app\.t3\.codes\/?/i, "");
  } else if (trimmed.startsWith("/") && !trimmed.startsWith("//")) {
    rest = trimmed.slice(1);
  } else {
    return null;
  }

  const preview = openBotMarketPath(rest);
  if (preview) return { kind: "settings", screen: { name: "OpenBot", openbot: preview.link } };
  rest = rest.split("#")[0] ?? "";
  const queryStart = rest.indexOf("?");
  const path = (queryStart === -1 ? rest : rest.slice(0, queryStart)).replace(/\/+$/, "");
  const query = new URLSearchParams(queryStart === -1 ? "" : rest.slice(queryStart + 1));
  const segments = path === "" ? [] : path.split("/");
  const host = query.get("host");

  switch (segments[0]) {
    case undefined:
      return { kind: "chats" };
    case "new": {
      if (segments.length !== 1 && !(segments.length === 2 && segments[1] === "project")) {
        return null;
      }
      const promptSearch = promptLinkSearchFromQuery(query);
      return promptSearch ? { kind: "new-chat", promptSearch } : { kind: "new-chat" };
    }
    case "workflows": {
      if (segments.length === 1) return { kind: "workflows" };
      const environmentId = decode(segments[1]);
      const runId = decode(segments[2]);
      if (!environmentId || !runId || segments.length !== 3) return null;
      return { kind: "workflow-run", environmentId, runId };
    }
    case "threads": {
      const environmentId = decode(segments[1]);
      const threadId = decode(segments[2]);
      if (!environmentId || !threadId) return { kind: "chats" };
      const sub = segments[3];
      if (sub === undefined) {
        const promptSearch = promptLinkSearchFromQuery(query, ["prompt"]);
        return promptSearch
          ? { kind: "thread", environmentId, threadId, promptSearch }
          : { kind: "thread", environmentId, threadId };
      }
      if (sub === "review" && segments.length === 4) {
        return { kind: "thread-review", environmentId, threadId };
      }
      if (sub === "terminal" && segments.length === 4) {
        const terminalId = query.get("terminalId");
        return terminalId
          ? { kind: "thread-terminal", environmentId, threadId, terminalId }
          : { kind: "thread-terminal", environmentId, threadId };
      }
      if ((sub === "device" || sub === "devices") && segments.length === 4) {
        const deviceKey = query.get("deviceKey");
        return deviceKey
          ? { kind: "thread-device", environmentId, threadId, deviceKey }
          : { kind: "thread-device", environmentId, threadId };
      }
      if (sub === "files") {
        if (segments.length === 4) {
          return { kind: "thread-files", environmentId, threadId };
        }
        const filePath = decodePathSegments(segments.slice(4));
        if (filePath !== null) {
          return { kind: "thread-file", environmentId, threadId, path: filePath };
        }
      }
      if (sub === "browser" && segments.length === 4) {
        const tabId = query.get("tabId");
        return tabId
          ? { kind: "thread-browser", environmentId, threadId, tabId }
          : { kind: "thread-browser", environmentId, threadId };
      }
      if (sub === "git") {
        if (segments.length === 4) {
          return { kind: "thread-git", environmentId, threadId };
        }
        if (segments[4] === "commit" && segments.length === 5) {
          return { kind: "thread-git-commit", environmentId, threadId };
        }
        if (segments[4] === "branches" && segments.length === 5) {
          return { kind: "thread-git-branches", environmentId, threadId };
        }
      }
      if (sub === "apps" && segments.length === 5) {
        const itemId = decode(segments[4]);
        if (itemId !== null) {
          const conversationThreadId = query.get("conversationThreadId");
          const revision = query.get("revision");
          const title = query.get("title");
          return {
            kind: "thread-mcp-app",
            environmentId,
            threadId,
            itemId,
            ...(conversationThreadId ? { conversationThreadId } : {}),
            ...(revision ? { revision } : {}),
            ...(title ? { title } : {}),
          };
        }
      }
      // Thread sub-pages without a dedicated screen still open the thread.
      return { kind: "thread", environmentId, threadId };
    }
    case "pull-requests": {
      const [environmentId, projectId, repository] = segments.slice(1, 4).map(decode);
      const number = Number(segments[4]);
      if (!environmentId || !projectId || !repository || !Number.isInteger(number) || number <= 0)
        return null;
      return withHost(
        { kind: "pull-request" as const, environmentId, projectId, repository, number },
        host,
      );
    }
    case "issues": {
      const [environmentId, projectId, tracker, scope, issueKey] = segments.slice(1, 6).map(decode);
      if (!environmentId || !projectId || !tracker || !scope || !issueKey) return null;
      return withHost(
        { kind: "issue" as const, environmentId, projectId, tracker, scope, issueKey },
        host,
      );
    }
    case "rate-app":
      return segments.length === 1 ? { kind: "settings", screen: { name: "RateApp" } } : null;
    case "connect-onboarding":
      return segments.length === 1
        ? { kind: "settings", screen: { name: "ConnectOnboarding" } }
        : null;
    case "connections":
    case "settings": {
      if (segments[0] === "connections") {
        if (segments.length === 1) return { kind: "settings", screen: { name: "Environments" } };
        if (segments[1] !== "new" || segments.length > 2) return null;
      } else if (segments[1] === "usage" && segments.length === 2) {
        return { kind: "usage" };
      } else if (segments[1] === "environments" && segments.length === 3) {
        const environmentId = decode(segments[2]);
        return environmentId
          ? { kind: "settings", screen: { name: "Environment", environmentId } }
          : null;
      } else if (segments[1] === "bots" && segments.length >= 4) {
        if (segments[2] === "channel" && segments.length === 5) {
          const environmentId = decode(segments[3]);
          const channelId = decode(segments[4]);
          return environmentId && channelId
            ? { kind: "openbot-channel", environmentId, channelId }
            : null;
        }
        if (segments[2] === "bot" && segments.length === 5) {
          const environmentId = decode(segments[3]);
          const botId = decode(segments[4]);
          return environmentId && botId ? { kind: "openbot-bot", environmentId, botId } : null;
        }
        if (segments[2] === "section") {
          const focusTaskId = query.get("focusTaskId")?.trim();
          const openbot = query.get("openbot")?.trim();
          if (segments.length === 5) {
            const environmentId = decode(segments[3]);
            const section = asOpenBotSection(decode(segments[4]));
            return environmentId && section
              ? {
                  kind: "openbot-section",
                  environmentId,
                  section,
                  ...(focusTaskId ? { focusTaskId } : undefined),
                  ...(openbot ? { openbot } : undefined),
                }
              : null;
          }
          if (segments.length === 4) {
            const section = asOpenBotSection(decode(segments[3]));
            const environmentId = query.get("environmentId")?.trim();
            return section
              ? {
                  kind: "openbot-section",
                  ...(environmentId ? { environmentId } : undefined),
                  section,
                  ...(focusTaskId ? { focusTaskId } : undefined),
                  ...(openbot ? { openbot } : undefined),
                }
              : null;
          }
        }
        return null;
      } else if (segments[1] === "voice" && segments[2] === "advanced" && segments.length === 3) {
        return { kind: "settings", screen: { name: "VoiceAdvanced" } };
      } else if (
        segments[1] === "scheduled-tasks" &&
        segments[2] === "new" &&
        segments.length === 3
      ) {
        const environmentId = query.get("environmentId")?.trim();
        return {
          kind: "settings",
          screen: environmentId
            ? { name: "ScheduledTaskNew", environmentId }
            : { name: "ScheduledTaskNew" },
        };
      }
      const page = segments[0] === "connections" ? "environment-new" : (segments[1] ?? "");
      // An own-key check, or `settings/constructor` would open a page named after Object's.
      const screen =
        segments.length <= 2 && Object.hasOwn(SETTINGS_PAGES, page)
          ? SETTINGS_PAGES[page]
          : undefined;
      if (!screen) return null;
      if (screen.name !== "AddEnvironment") return { kind: "settings", screen };
      // The form is only filled in; the user still reads the address and taps Add.
      const pairingUrl = query.get("pairingUrl")?.trim();
      return {
        kind: "settings",
        screen: pairingUrl ? { name: "AddEnvironment", pairingUrl } : { name: "AddEnvironment" },
      };
    }
    default:
      return null;
  }
}
