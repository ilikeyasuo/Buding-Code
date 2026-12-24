import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  OpenBotMessagingConnection,
  OpenBotMessagingPlatform,
} from "@t3tools/contracts/openbotIntegrations";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg, useGT, useMessages } from "gt-react";

import { cn } from "../../lib/utils";
import { serverEnvironment } from "../../state/server";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { openOpenBotWorkspaceModal } from "./OpenBotWorkspaceModalsHost";

const BRIDGE_PLATFORM_LABELS = {
  slack: msg("Slack"),
  discord: msg("Discord"),
  telegram: msg("Telegram"),
  whatsapp: msg("WhatsApp"),
  "whatsapp-agent": msg("WhatsApp"),
} as const satisfies Record<OpenBotMessagingPlatform, string>;

function bridgeDotClass(conn: OpenBotMessagingConnection): string {
  if (!conn.enabled) return "bg-muted-foreground/50";
  if (conn.state === "error" || conn.error) return "bg-destructive";
  if (
    conn.state === "connected" &&
    conn.socketModeStatus !== "error" &&
    conn.gatewayStatus !== "error" &&
    conn.whatsappStatus !== "error" &&
    conn.whatsappAgentStatus !== "error"
  ) {
    if (
      conn.socketModeStatus === "reconnecting" ||
      conn.gatewayStatus === "reconnecting" ||
      conn.whatsappStatus === "reconnecting" ||
      conn.whatsappAgentStatus === "reconnecting"
    ) {
      return "bg-warning";
    }
    return "bg-success";
  }
  return "bg-warning";
}

function bridgeStatusLabel(conn: OpenBotMessagingConnection, gt: ReturnType<typeof useGT>): string {
  if (!conn.enabled) return gt`Paused`;
  if (conn.state === "error" || conn.error) return gt`Error`;
  if (conn.state === "connected") return gt`Connected`;
  return gt`Disconnected`;
}

export function ExternalBridgeBadges({
  environmentId,
  channelId,
  botId,
  compact = false,
  interactive = false,
}: {
  readonly environmentId: EnvironmentId;
  readonly channelId?: string | undefined;
  readonly botId?: string | undefined;
  readonly compact?: boolean | undefined;
  readonly interactive?: boolean | undefined;
}) {
  const gt = useGT();
  const messages = useMessages();
  const messagingResult = useAtomValue(
    serverEnvironment.openbotMessaging({ environmentId, input: {} }),
  );
  const snapshot = AsyncResult.getOrElse(messagingResult, () => null);
  if (!snapshot || snapshot.connections.length === 0) return null;

  const matched = snapshot.connections.filter((conn) => {
    if (channelId && conn.channelId === channelId) return true;
    if (botId && conn.botId === botId) return true;
    return false;
  });
  if (matched.length === 0) return null;

  const limit = compact ? 2 : 3;
  const shown = matched.slice(0, limit);
  const overflow = matched.length - shown.length;

  return (
    <span className="inline-flex shrink-0 items-center gap-1">
      {shown.map((conn) => {
        const platformName = messages(BRIDGE_PLATFORM_LABELS[conn.platform]);
        const status = bridgeStatusLabel(conn, gt);
        const tooltipLabel = `${platformName} (${conn.name}) · ${status}`;
        const content = (
          <>
            <span
              aria-hidden
              className={cn("size-1.5 shrink-0 rounded-full", bridgeDotClass(conn))}
            />
            <span className="max-w-20 truncate">{platformName}</span>
          </>
        );
        if (interactive) {
          return (
            <SharedTooltipTrigger
              key={conn.id}
              label={tooltipLabel}
              render={
                <button
                  type="button"
                  aria-label={gt`Bridged to ${{ platform: platformName }} (${{ status }}). Open connectors`}
                  onClick={(event) => {
                    event.stopPropagation();
                    openOpenBotWorkspaceModal("integrations", { integrationsTab: "messaging" });
                  }}
                  className="inline-flex items-center gap-1 rounded-md border border-border/70 bg-muted/60 px-1.5 py-0.5 text-2xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                />
              }
            >
              {content}
            </SharedTooltipTrigger>
          );
        }
        return (
          <SharedTooltipTrigger
            key={conn.id}
            label={tooltipLabel}
            render={
              <span className="inline-flex items-center gap-1 rounded-md border border-border/60 bg-muted/50 px-1 py-px text-3xs font-medium text-muted-foreground" />
            }
          >
            {content}
          </SharedTooltipTrigger>
        );
      })}
      {overflow > 0 ? (
        <SharedTooltipTrigger
          label={gt`${{ count: overflow }} more bridged channels`}
          render={
            <span className="inline-flex items-center rounded-md border border-border/60 bg-muted/50 px-1 py-px text-3xs font-medium text-muted-foreground tabular-nums" />
          }
        >
          +{overflow}
        </SharedTooltipTrigger>
      ) : null}
    </span>
  );
}
