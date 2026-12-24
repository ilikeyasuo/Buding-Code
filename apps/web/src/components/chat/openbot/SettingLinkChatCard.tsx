import { useAtomValue } from "@effect/atom-react";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  isOpenBotSettingLinkId,
  OPENBOT_SETTING_LINK_ROUTES,
  type OpenBotSettingLinkId,
} from "@t3tools/contracts/openbotSettingLinks";
import { useNavigate } from "@tanstack/react-router";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { T, useGT } from "gt-react";
import { ChevronRightIcon, CoinsIcon, SettingsIcon } from "lucide-react";
import { Fragment } from "react";

import { useEnvironments } from "../../../state/environments";
import { serverEnvironment } from "../../../state/server";
import { readEnvironmentScope } from "../../../state/session";
import { openBotDialog } from "../../BotDialog";
import { openBotMemoriesDialog } from "../../settings/BotMemoriesDialog";
import { useBotDirectMessages } from "../../sidebar/botDirectMessages";
import {
  openOpenBotWorkspaceModal,
  type OpenBotWorkspaceModal,
} from "../../sidebar/OpenBotWorkspaceModalsHost";
import { Button } from "../../ui/button";
import { toastManager } from "../../ui/toast";
import { OpenBotChatCard } from "./OpenBotChatCard";
import type { OpenBotSettingLinkCardData } from "./parseOpenBotChatCards";

export interface SettingLinkChatCardProps {
  readonly data: OpenBotSettingLinkCardData;
  readonly environmentId?: EnvironmentId | undefined;
  readonly botId?: string | null | undefined;
  readonly agentName?: string | null | undefined;
  readonly channelId?: string | null | undefined;
}

const EMPTY_BOTS_ATOM = Atom.make<null>(null).pipe(Atom.withLabel("openbot-setting-link-no-bots"));

const ADMIN_ONLY_REMOTE_AGENT_SETTINGS: ReadonlySet<string> = new Set([
  "agent.access",
  "agent.computer-use",
  "agent.local-scripts",
  "agent.folders",
  "agent.busy-message",
  "agent.browser-profile",
  "agent.starts-new-chats",
  "agent.plan-card",
  "agent.builtin-memory",
  "agent.backup-models",
]);

interface ResolvedSettingTarget {
  readonly title: string;
  readonly path: ReadonlyArray<string>;
  readonly route?: string;
  readonly modal?: OpenBotWorkspaceModal;
  readonly isAgentSetting?: boolean;
  readonly isCreditsExplainer?: boolean;
}

/** Exact Web route & DOM anchor targets for every OpenBotSettingLinkId (closes contract anchor gaps). */
const SETTING_LINK_WEB_ROUTES: Readonly<Partial<Record<OpenBotSettingLinkId, string>>> = {
  "general.agent-steps": "/settings/chat#openbot-show-agent-steps",
  "general.compact-message-actions": "/settings/chat#openbot-compact-message-actions",
  "appearance.interface-size": "/settings/appearance#openbot-interface-size",
  "appearance.chat-color": "/settings/appearance#openbot-own-chat-color",
  "appearance.bubble-style": "/settings/appearance#openbot-chat-bubble-style",
  "appearance.chat-background": "/settings/appearance#openbot-chat-background",
  "appearance.chat-backdrop": "/settings/appearance#openbot-chat-backdrop",
  "appearance.logo-color": "/settings/appearance#openbot-logo-color",
  "notifications.desktop": "/settings/general#thread-notifications",
  "notifications.preview": "/settings/general#in-app-notifications",
  "notifications.task-sound": "/settings/general#bot-notifications",
  "notifications.action-sounds": "/settings/general#bot-notifications",
  "voice.codex-live": "/settings/voice#speech-models",
  "app.launch-at-login": "/settings/general#desktop",
  "app.restore-workspace": "/settings/general#openbot-restore-last-workspace",
  "computer-use.permissions": "/settings/remote-control#mac-automation-permissions",
  "credits.explainer": "/usage#credits-billing",
  "agent.access": "/settings/platform#server-rbac-access",
  "agent.busy-message": "/settings/platform#server-agent-defaults",
  "agent.notification-level": "/settings/general#bot-notifications",
  "agent.browser-profile": "/settings/browser#browser",
};

function parseSettingsRoute(
  rawRoute: string | undefined,
): { readonly to: string; readonly hash?: string } | null {
  if (!rawRoute) return null;
  const trimmed = rawRoute.trim();
  const hashIndex = trimmed.indexOf("#");
  const pathname = (hashIndex >= 0 ? trimmed.slice(0, hashIndex) : trimmed).replace(/\/+$/u, "");
  const rawHash = hashIndex >= 0 ? trimmed.slice(hashIndex + 1).trim() : "";
  if (rawHash && !/^[a-z0-9_-]+$/iu.test(rawHash)) return null;
  if (pathname === "/usage") {
    return rawHash ? { to: "/usage", hash: rawHash } : { to: "/usage" };
  }
  if (!pathname.startsWith("/settings/")) return null;
  if (!/^\/settings\/[a-z0-9-]+$/u.test(pathname)) return null;
  const hash =
    pathname === "/settings/browser" && rawHash === "browser-profiles" ? "browser" : rawHash;
  return hash ? { to: pathname, hash } : { to: pathname };
}

function sectionLabelForRoute(route: string, gt: ReturnType<typeof useGT>): string {
  const pathname = route.split("#")[0] ?? route;
  switch (pathname) {
    case "/usage":
      return gt`Credits & usage`;
    case "/settings/appearance":
      return gt`Appearance`;
    case "/settings/chat":
      return gt`Chat`;
    case "/settings/browser":
      return gt`Browser`;
    case "/settings/voice":
      return gt`Voice`;
    case "/settings/devices":
      return gt`Devices`;
    case "/settings/maintenance":
      return gt`Maintenance`;
    case "/settings/remote-control":
      return gt`Remote control`;
    case "/settings/about":
      return gt`About`;
    case "/settings/providers":
      return gt`Providers`;
    case "/settings/bots":
      return gt`Bots`;
    case "/settings/skills":
      return gt`Skills`;
    case "/settings/scheduled-tasks":
      return gt`Scheduled tasks`;
    case "/settings/platform":
      return gt`Workspace & policies`;
    case "/settings/channels":
      return gt`Channels`;
    case "/settings/access":
      return gt`Access`;
    case "/settings/secrets":
      return gt`Secrets`;
    case "/settings/tools":
      return gt`Tools`;
    default:
      return gt`General`;
  }
}

function canonicalTitleForSettingId(
  id: OpenBotSettingLinkId,
  gt: ReturnType<typeof useGT>,
): string {
  switch (id) {
    case "general.send-shortcut":
      return gt`Send shortcut`;
    case "general.sort-chats":
      return gt`Sort chats`;
    case "general.agent-steps":
      return gt`Show agent steps`;
    case "general.compact-message-actions":
      return gt`Compact message actions`;
    case "general.external-links":
      return gt`External links`;
    case "appearance.theme":
      return gt`Theme`;
    case "appearance.language":
      return gt`Language`;
    case "appearance.interface-size":
      return gt`Interface size`;
    case "appearance.interface-font":
      return gt`Interface font`;
    case "appearance.code-font":
      return gt`Code font`;
    case "appearance.chat-color":
      return gt`Chat color`;
    case "appearance.bubble-style":
      return gt`Bubble style`;
    case "appearance.chat-background":
      return gt`Chat background`;
    case "appearance.chat-backdrop":
      return gt`Chat backdrop`;
    case "appearance.logo-color":
      return gt`Logo color`;
    case "proactivity.enabled":
      return gt`Follow-ups & proactivity`;
    case "notifications.desktop":
      return gt`Desktop notifications`;
    case "notifications.preview":
      return gt`Notification previews`;
    case "notifications.task-sound":
      return gt`Notification sound`;
    case "notifications.action-sounds":
      return gt`Action sounds`;
    case "voice.dictation":
      return gt`Voice dictation`;
    case "voice.dictation-language":
      return gt`Dictation language`;
    case "voice.read-replies":
      return gt`Read replies aloud`;
    case "voice.speech-voice":
      return gt`Speech voice`;
    case "voice.speech-speed":
      return gt`Speech speed`;
    case "voice.talk-key":
      return gt`Talk key`;
    case "voice.codex-live":
      return gt`Live voice mode`;
    case "voice.server":
      return gt`Speech server`;
    case "phones.devices":
      return gt`Devices`;
    case "app.launch-at-login":
      return gt`Launch at login`;
    case "app.restore-workspace":
      return gt`Restore workspace`;
    case "app.fast-server-connection":
      return gt`Fast server connection`;
    case "app.keep-awake":
      return gt`Keep awake`;
    case "app.keep-awake-on-battery":
      return gt`Keep awake on battery`;
    case "island.show":
      return gt`Dynamic Island`;
    case "dock.show":
      return gt`Agent Dock`;
    case "dock.agents":
      return gt`Agent Dock shortcuts`;
    case "computer-use.permissions":
      return gt`Computer Use permissions`;
    case "updates.track":
      return gt`Update channel`;
    case "updates.auto-install":
      return gt`Automatic updates`;
    case "credits.explainer":
      return gt`Credits & usage`;
    case "agent.model":
      return gt`Model`;
    case "agent.backup-models":
      return gt`Backup models`;
    case "agent.chat-color":
      return gt`Chat color`;
    case "agent.instructions":
      return gt`Instructions`;
    case "agent.memories":
      return gt`Memories`;
    case "agent.skills":
      return gt`Skills`;
    case "agent.routines":
      return gt`Routines`;
    case "agent.notification-level":
      return gt`Notification level`;
    case "agent.access":
      return gt`Access`;
    case "agent.computer-use":
      return gt`Computer Use`;
    case "agent.local-scripts":
      return gt`Local scripts`;
    case "agent.folders":
      return gt`Folders`;
    case "agent.busy-message":
      return gt`Busy message`;
    case "agent.browser-profile":
      return gt`Browser profile`;
    case "agent.new-chat":
      return gt`New chat`;
    case "agent.starts-new-chats":
      return gt`Starts new chats`;
    case "agent.plan-card":
      return gt`Quick acknowledgement`;
    case "agent.builtin-memory":
      return gt`Built-in memory`;
  }
}

function resolveSettingTarget(
  settingId: string,
  gt: ReturnType<typeof useGT>,
  agentName?: string | null,
  explicitRoute?: string,
): ResolvedSettingTarget {
  const normalized = settingId.trim().toLowerCase();
  const settingsRoot = gt`Settings`;
  const botsRoot = gt`Bots`;
  const agentLabel = agentName?.trim() || botsRoot;

  if (normalized === "credits.explainer") {
    return {
      title: gt`Credits & usage`,
      path: [gt`Usage`, gt`Credits`],
      route: "/usage#credits-billing",
      isCreditsExplainer: true,
    };
  }

  if (isOpenBotSettingLinkId(normalized)) {
    const webOverride = SETTING_LINK_WEB_ROUTES[normalized];
    const canonicalRoute = webOverride ?? OPENBOT_SETTING_LINK_ROUTES[normalized];
    const effectiveRoute =
      webOverride ?? (parseSettingsRoute(explicitRoute) ? explicitRoute! : canonicalRoute);
    const section = sectionLabelForRoute(effectiveRoute, gt);
    const title = canonicalTitleForSettingId(normalized, gt);
    const isAgentSetting = normalized.startsWith("agent.");
    const path = isAgentSetting ? [agentLabel, gt`Bot settings`] : [settingsRoot, section];
    return {
      title,
      path,
      route: effectiveRoute,
      isAgentSetting,
    };
  }

  if (parseSettingsRoute(explicitRoute)) {
    const section = sectionLabelForRoute(explicitRoute!, gt);
    return {
      title: section,
      path: [settingsRoot, section],
      route: explicitRoute!,
    };
  }

  if (normalized.startsWith("agent.")) {
    const sub = normalized.slice("agent.".length);
    switch (sub) {
      case "browser-profile":
      case "browser":
        return {
          title: gt`Browser profile`,
          path: [agentLabel, gt`Bot settings`, gt`Browser`],
          route: "/settings/browser#browser",
          isAgentSetting: true,
        };
      case "computer-use":
        return {
          title: gt`Computer use`,
          path: [agentLabel, gt`Bot settings`, gt`Remote control`],
          route: "/settings/remote-control#remote-control",
          isAgentSetting: true,
        };
      case "skills":
        return {
          title: gt`Skills`,
          path: [agentLabel, gt`Bot settings`, gt`Skills`],
          route: "/settings/skills#skills",
          isAgentSetting: true,
        };
      case "routines":
        return {
          title: gt`Routines & schedule`,
          path: [agentLabel, gt`Schedule`],
          modal: "schedule",
          isAgentSetting: true,
        };
      case "memories":
      case "builtin-memory":
        return {
          title: gt`Memories`,
          path: [agentLabel, gt`Bot settings`, gt`Memories`],
          route: "/settings/bots#bots",
          isAgentSetting: true,
        };
      default:
        return {
          title: gt`Bot settings`,
          path: [agentLabel, gt`Bot settings`],
          route: "/settings/bots#bots",
          isAgentSetting: true,
        };
    }
  }

  switch (normalized) {
    case "appearance":
    case "theme":
      return {
        title: gt`Appearance`,
        path: [settingsRoot, gt`Appearance`],
        route: "/settings/appearance#appearance",
      };
    case "browser":
      return {
        title: gt`Browser`,
        path: [settingsRoot, gt`Browser`],
        route: "/settings/browser#browser",
      };
    case "browser-profiles":
    case "browser.profiles":
      return {
        title: gt`Browser profiles`,
        path: [settingsRoot, gt`Browser`],
        route: "/settings/browser#browser",
      };
    case "bot-notifications":
    case "notifications":
      return {
        title: gt`Notifications`,
        path: [settingsRoot, gt`General`, gt`Notifications`],
        route: "/settings/general#bot-notifications",
      };
    case "bots":
    case "agents":
      return {
        title: gt`Bots`,
        path: [settingsRoot, botsRoot],
        route: "/settings/bots#bots",
      };
    case "channels":
      return {
        title: gt`Channels`,
        path: [settingsRoot, gt`Channels`],
        route: "/settings/channels#external-channels",
      };
    case "google-apps":
    case "google.apps":
    case "google_apps":
      return {
        title: gt`Google Apps`,
        path: [settingsRoot, gt`Channels`, gt`Google Apps`],
        route: "/settings/channels#google-apps",
      };
    case "voice":
    case "speech":
      return {
        title: gt`Voice`,
        path: [settingsRoot, gt`Voice`],
        route: "/settings/voice#read-aloud",
      };
    case "skills":
      return {
        title: gt`Skills`,
        path: [settingsRoot, gt`Skills`],
        route: "/settings/skills#skills",
      };
    case "providers":
    case "models":
      return {
        title: gt`Providers`,
        path: [settingsRoot, gt`Providers`],
        route: "/settings/providers",
      };
    case "connections":
    case "servers":
      return {
        title: gt`Connections`,
        path: [settingsRoot, gt`Connections`],
        route: "/settings/connections",
      };
    case "integrations":
      return {
        title: gt`Integrations`,
        path: [settingsRoot, gt`Integrations`],
        route: "/settings/integrations",
      };
    case "keybindings":
    case "shortcuts":
      return {
        title: gt`Keybindings`,
        path: [settingsRoot, gt`Keybindings`],
        route: "/settings/keybindings",
      };
    case "scheduled-tasks":
    case "routines":
    case "schedule":
      return {
        title: gt`Scheduled tasks`,
        path: [settingsRoot, gt`Scheduled tasks`],
        route: "/settings/scheduled-tasks#scheduled-tasks",
      };
    case "access":
    case "permissions":
      return {
        title: gt`Access`,
        path: [settingsRoot, gt`Access`],
        route: "/settings/access",
      };
    case "secrets":
      return {
        title: gt`Secrets`,
        path: [settingsRoot, gt`Secrets`],
        route: "/settings/secrets",
      };
    case "vault":
      return {
        title: gt`Vault`,
        path: [settingsRoot, gt`Secrets`, gt`Vault`],
        route: "/settings/secrets#openbot-vault",
      };
    case "remote-control":
      return {
        title: gt`Remote control`,
        path: [settingsRoot, gt`Remote control`],
        route: "/settings/remote-control#remote-control",
      };
    case "devices":
      return {
        title: gt`Devices`,
        path: [settingsRoot, gt`Devices`],
        route: "/settings/devices#devices",
      };
    case "device-management":
      return {
        title: gt`Account & devices`,
        path: [settingsRoot, gt`Account & devices`],
        route: "/settings/device-management",
      };
    case "diagnostics":
      return {
        title: gt`Diagnostics`,
        path: [settingsRoot, gt`Diagnostics`],
        route: "/settings/diagnostics",
      };
    case "storage":
      return {
        title: gt`Storage`,
        path: [settingsRoot, gt`Storage`],
        route: "/settings/storage",
      };
    case "tools":
      return {
        title: gt`Tools`,
        path: [settingsRoot, gt`Tools`],
        route: "/settings/tools",
      };
    case "mcp":
      return {
        title: gt`MCP access`,
        path: [settingsRoot, gt`Tools`, gt`MCP access`],
        route: "/settings/tools#mcp-access",
      };
    case "plugins":
      return {
        title: gt`Plugins`,
        path: [settingsRoot, gt`Tools`, gt`Plugins`],
        route: "/settings/tools#openbot-plugins",
      };
    case "chat":
      return {
        title: gt`Chat`,
        path: [settingsRoot, gt`Chat`],
        route: "/settings/chat",
      };
    case "marketplace":
      return {
        title: gt`Marketplace`,
        path: [botsRoot, gt`Marketplace`],
        modal: "marketplace",
      };
    case "email":
      return {
        title: gt`Email`,
        path: [botsRoot, gt`Email`],
        modal: "email",
      };
    case "workflows":
      return {
        title: gt`Workflows`,
        path: [botsRoot, gt`Workflows`],
        modal: "workflows",
      };
    default:
      return {
        title: gt`General settings`,
        path: [settingsRoot, gt`General`],
        route: "/settings/general",
      };
  }
}

export function SettingLinkChatCard({
  data,
  environmentId,
  botId,
  agentName,
  channelId,
}: SettingLinkChatCardProps) {
  const gt = useGT();
  const navigate = useNavigate();
  const { open: openBotDm } = useBotDirectMessages();
  const { environments } = useEnvironments();
  const botsResult = useAtomValue(
    environmentId
      ? serverEnvironment.openbotBotsLive({ environmentId, input: {} })
      : EMPTY_BOTS_ATOM,
  );
  const resolved = resolveSettingTarget(
    data.settingId,
    gt,
    data.agentName ?? agentName,
    data.route,
  );
  const normalizedId = data.settingId.trim().toLowerCase();
  const isAgentSetting = Boolean(resolved.isAgentSetting);
  const effectiveBotId = botId ?? null;
  const isChannelContext = Boolean(channelId);
  const agentUnavailableInContext =
    isAgentSetting && (isChannelContext || (environmentId !== undefined && !effectiveBotId));

  const environment = environmentId
    ? (environments.find((entry) => entry.environmentId === environmentId) ?? null)
    : null;
  const isRemoteEnvironment =
    environment !== null && environment.entry.target._tag !== "PrimaryConnectionTarget";
  const canAdminister =
    environmentId !== undefined
      ? readEnvironmentScope(environmentId, AuthSettingsWriteScope)
      : true;
  const adminOnlyBlocked =
    isAgentSetting &&
    isRemoteEnvironment &&
    !canAdminister &&
    ADMIN_ONLY_REMOTE_AGENT_SETTINGS.has(normalizedId);

  const bots = botsResult && AsyncResult.isSuccess(botsResult) ? botsResult.value.bots : [];
  const targetBot = effectiveBotId
    ? (bots.find((candidate) => candidate.id === effectiveBotId) ?? null)
    : null;

  const title = data.title ?? resolved.title;
  const path = data.path && data.path.length > 0 ? data.path : resolved.path;

  const handleOpen = () => {
    if (agentUnavailableInContext) return;
    if (adminOnlyBlocked) {
      toastManager.add({
        type: "info",
        title: gt`Only server admins can change this setting.`,
      });
      return;
    }
    if (isAgentSetting && environmentId && targetBot) {
      if (normalizedId === "agent.new-chat") {
        void openBotDm(environmentId, targetBot, true);
        return;
      }
      if (normalizedId === "agent.memories") {
        openBotMemoriesDialog({ environmentId, bot: targetBot, initialTab: "active" });
        return;
      }
      if (normalizedId === "agent.builtin-memory") {
        openBotMemoriesDialog({ environmentId, bot: targetBot, initialTab: "settings" });
        return;
      }
      if (isOpenBotSettingLinkId(normalizedId)) {
        openBotDialog({
          kind: "edit",
          environmentId,
          bot: targetBot,
          focusSettingId: normalizedId,
        });
        return;
      }
      openBotDialog({ kind: "edit", environmentId, bot: targetBot });
      return;
    }
    if (resolved.modal) {
      openOpenBotWorkspaceModal(resolved.modal);
      return;
    }
    const parsed = parseSettingsRoute(resolved.route);
    if (parsed) {
      void navigate({
        to: parsed.to as "/settings/general",
        ...(parsed.hash ? { hash: parsed.hash } : {}),
      });
    }
  };

  const statusNote =
    data.note ??
    (agentUnavailableInContext
      ? gt`Open a direct message with this bot to change its settings.`
      : undefined);

  return (
    <OpenBotChatCard
      icon={
        resolved.isCreditsExplainer ? (
          <CoinsIcon className="size-4" />
        ) : (
          <SettingsIcon className="size-4" />
        )
      }
      title={title}
      subtitle={
        <span className="flex flex-wrap items-center gap-0.5">
          {path.map((segment, index) => {
            const breadcrumbKey = path.slice(0, index + 1).join("\u0000");
            return (
              <Fragment key={breadcrumbKey}>
                {index > 0 ? (
                  <ChevronRightIcon className="size-3 shrink-0 rtl:rotate-180" aria-hidden />
                ) : null}
                <span>{segment}</span>
              </Fragment>
            );
          })}
        </span>
      }
      headerActions={
        !agentUnavailableInContext ? (
          <Button type="button" size="sm" variant="default" onClick={handleOpen}>
            <T context="verb, opens a settings page">Open</T>
          </Button>
        ) : undefined
      }
      status={statusNote ? { kind: "note", text: statusNote } : undefined}
    />
  );
}
