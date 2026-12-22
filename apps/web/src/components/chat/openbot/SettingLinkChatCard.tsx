import { useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { ChevronRightIcon, SettingsIcon } from "lucide-react";
import { Fragment } from "react";

import {
  openOpenBotWorkspaceModal,
  type OpenBotWorkspaceModal,
} from "../../sidebar/OpenBotWorkspaceModalsHost";
import { Button } from "../../ui/button";
import { OpenBotChatCard } from "./OpenBotChatCard";
import type { OpenBotSettingLinkCardData } from "./parseOpenBotChatCards";

export interface SettingLinkChatCardProps {
  readonly data: OpenBotSettingLinkCardData;
  readonly agentName?: string | null | undefined;
}

interface ResolvedSettingTarget {
  readonly title: string;
  readonly path: ReadonlyArray<string>;
  readonly route?: string;
  readonly modal?: OpenBotWorkspaceModal;
}

function resolveSettingTarget(
  settingId: string,
  gt: ReturnType<typeof useGT>,
  agentName?: string | null,
): ResolvedSettingTarget {
  const normalized = settingId.trim().toLowerCase();
  const settingsRoot = gt`Settings`;
  const botsRoot = gt`Bots`;
  const agentLabel = agentName?.trim() || botsRoot;

  if (normalized.startsWith("agent.")) {
    const sub = normalized.slice("agent.".length);
    switch (sub) {
      case "browser-profile":
      case "browser":
        return {
          title: gt`Browser profile`,
          path: [settingsRoot, gt`Browser`],
          route: "/settings/browser",
        };
      case "computer-use":
        return {
          title: gt`Computer use`,
          path: [settingsRoot, gt`Remote control`],
          route: "/settings/remote-control",
        };
      case "skills":
        return {
          title: gt`Skills`,
          path: [settingsRoot, gt`Skills`],
          route: "/settings/skills",
        };
      case "routines":
        return {
          title: gt`Routines & schedule`,
          path: [agentLabel, gt`Schedule`],
          modal: "schedule",
        };
      case "memories":
      case "builtin-memory":
        return {
          title: gt`Memories`,
          path: [settingsRoot, agentLabel, gt`Memories`],
          route: "/settings/bots",
        };
      case "access":
      case "folders":
      case "backup-models":
      case "busy-message":
      case "local-scripts":
      case "plan-card":
      case "starts-new-chats":
        return {
          title: gt`Bot settings`,
          path: [settingsRoot, agentLabel],
          route: "/settings/bots",
        };
      default:
        return {
          title: gt`Bot settings`,
          path: [settingsRoot, agentLabel],
          route: "/settings/bots",
        };
    }
  }

  switch (normalized) {
    case "appearance":
    case "theme":
      return {
        title: gt`Appearance`,
        path: [settingsRoot, gt`Appearance`],
        route: "/settings/appearance",
      };
    case "browser":
      return {
        title: gt`Browser`,
        path: [settingsRoot, gt`Browser`],
        route: "/settings/browser",
      };
    case "browser-profiles":
    case "browser.profiles":
      return {
        title: gt`Browser profiles`,
        path: [settingsRoot, gt`Browser`],
        route: "/settings/browser",
      };
    case "bot-notifications":
    case "notifications":
      return {
        title: gt`Notifications`,
        path: [settingsRoot, gt`General`, gt`Notifications`],
        route: "/settings/general",
      };
    case "bots":
    case "agents":
      return {
        title: gt`Bots`,
        path: [settingsRoot, botsRoot],
        route: "/settings/bots",
      };
    case "channels":
      return {
        title: gt`Channels`,
        path: [settingsRoot, gt`Channels`],
        route: "/settings/channels",
      };
    case "google-apps":
    case "google.apps":
    case "google_apps":
      return {
        title: gt`Google Apps`,
        path: [settingsRoot, gt`Channels`, gt`Google Apps`],
        route: "/settings/channels",
      };
    case "voice":
    case "speech":
      return {
        title: gt`Voice`,
        path: [settingsRoot, gt`Voice`],
        route: "/settings/voice",
      };
    case "skills":
      return {
        title: gt`Skills`,
        path: [settingsRoot, gt`Skills`],
        route: "/settings/skills",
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
        route: "/settings/scheduled-tasks",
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
        path: [settingsRoot, gt`Secrets`],
        route: "/settings/secrets",
      };
    case "remote-control":
      return {
        title: gt`Remote control`,
        path: [settingsRoot, gt`Remote control`],
        route: "/settings/remote-control",
      };
    case "devices":
      return {
        title: gt`Devices`,
        path: [settingsRoot, gt`Devices`],
        route: "/settings/devices",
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
    case "plugins":
      return {
        title: gt`Tools`,
        path: [settingsRoot, gt`Tools`],
        route: "/settings/tools",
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

export function SettingLinkChatCard({ data, agentName }: SettingLinkChatCardProps) {
  const gt = useGT();
  const navigate = useNavigate();
  const resolved = resolveSettingTarget(data.settingId, gt, data.agentName ?? agentName);
  const title = data.title ?? resolved.title;
  const path = data.path && data.path.length > 0 ? data.path : resolved.path;

  const handleOpen = () => {
    if (resolved.modal) {
      openOpenBotWorkspaceModal(resolved.modal);
      return;
    }
    if (resolved.route) {
      void navigate({ to: resolved.route as "/settings/general" });
    }
  };

  return (
    <OpenBotChatCard
      icon={<SettingsIcon className="size-4" />}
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
        <Button type="button" size="sm" variant="default" onClick={handleOpen}>
          <T context="verb, opens a settings page">Open</T>
        </Button>
      }
      status={data.note ? { kind: "note", text: data.note } : undefined}
    />
  );
}
