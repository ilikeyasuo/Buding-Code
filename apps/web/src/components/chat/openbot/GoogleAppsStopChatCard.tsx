import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OpenBotGoogleApp } from "@t3tools/contracts/openbotGoogleApps";
import { useNavigate } from "@tanstack/react-router";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import { AlertTriangleIcon, RefreshCwIcon, SettingsIcon } from "lucide-react";
import { useState } from "react";

import { serverEnvironment } from "../../../state/server";
import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import { OpenBotChatCard, type OpenBotCardStatus, useSuggestionDismissed } from "./OpenBotChatCard";
import type { OpenBotGoogleAppsStopCardData } from "./parseOpenBotChatCards";

const GOOGLE_APP_NAMES: Readonly<Record<OpenBotGoogleApp, string>> = {
  gmail: msg("Gmail"),
  calendar: msg("Google Calendar"),
  drive: msg("Google Drive"),
  docs: msg("Google Docs"),
  sheets: msg("Google Sheets"),
  slides: msg("Google Slides"),
};

export interface GoogleAppsStopChatCardProps {
  readonly environmentId: EnvironmentId;
  readonly cardKey: string;
  readonly data: OpenBotGoogleAppsStopCardData;
  readonly onReply?: ((replyText: string) => Promise<boolean> | boolean) | undefined;
}

function formatResetDate(resetsAt: number | undefined): string | null {
  if (typeof resetsAt !== "number" || !Number.isFinite(resetsAt) || resetsAt <= 0) return null;
  return new Date(resetsAt).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}

export function GoogleAppsStopChatCard({
  environmentId,
  cardKey,
  data,
  onReply,
}: GoogleAppsStopChatCardProps) {
  const gt = useGT();
  const messages = useMessages();
  const navigate = useNavigate();
  const canManage = useAtomValue(
    serverEnvironment.openbotGoogleAppsAction.permissionAtom(environmentId),
  );
  const googleAppsResult = useAtomValue(
    serverEnvironment.openbotGoogleApps({ environmentId, input: {} }),
  );
  const liveSnapshot = AsyncResult.isSuccess(googleAppsResult) ? googleAppsResult.value : null;
  const [dismissed, setDismissed] = useSuggestionDismissed(cardKey);
  const [busy, setBusy] = useState(false);

  if (dismissed) return null;

  const liveUsage = liveSnapshot?.usage ?? null;
  const liveCleared = liveUsage !== null && liveUsage.stopped !== "limit";
  const phase: "stopped" | "thanks" = liveCleared ? "thanks" : "stopped";

  const appName = messages(GOOGLE_APP_NAMES[data.app]);
  const effectiveResetsAt = liveUsage?.resetsAt ?? data.resetsAt;
  const resetDate = formatResetDate(effectiveResetsAt);
  const effectiveCallsUsed = liveUsage?.dailyUsed ?? data.callsUsed;
  const effectiveAllowance = liveUsage?.dailyLimit ?? data.allowance;
  const hasUsageNumbers =
    typeof effectiveCallsUsed === "number" &&
    typeof effectiveAllowance === "number" &&
    effectiveAllowance > 0;
  const pct = hasUsageNumbers
    ? Math.min(100, Math.round((effectiveCallsUsed / effectiveAllowance) * 100))
    : null;

  const handleTryAgain = async () => {
    if (!onReply) {
      setDismissed(true);
      return;
    }
    setBusy(true);
    const sent = await onReply(gt`Please try the ${{ app: appName }} step again.`);
    setBusy(false);
    if (sent) setDismissed(true);
  };

  const status: OpenBotCardStatus =
    phase === "thanks"
      ? {
          kind: "done",
          text: gt`${{ app: appName }} is ready again.`,
        }
      : {
          kind: "note",
          text: resetDate
            ? gt`Daily limit resets on ${{ date: resetDate }}.`
            : gt`Raise the daily call limit in Settings to continue.`,
        };

  return (
    <OpenBotChatCard
      icon={<AlertTriangleIcon className="size-4 text-warning" />}
      eyebrow={<T>Google Apps limit</T>}
      title={
        phase === "thanks" ? (
          <T>Limit updated</T>
        ) : (
          <T>
            <Var>{appName}</Var> paused at daily limit
          </T>
        )
      }
      subtitle={
        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
          <Badge size="sm" variant={phase === "thanks" ? "success" : "warning"}>
            {appName}
          </Badge>
        </div>
      }
      headerActions={
        <Button
          type="button"
          size="xs"
          variant="ghost"
          onClick={() => void navigate({ to: "/settings/channels", hash: "google-apps" })}
        >
          <SettingsIcon className="size-3" aria-hidden />
          <T>Settings</T>
        </Button>
      }
      status={status}
    >
      {data.message ? <p className="text-xs text-muted-foreground">{data.message}</p> : null}

      {hasUsageNumbers && pct !== null ? (
        <div className="space-y-1">
          <div className="flex items-center justify-between text-2xs text-muted-foreground tabular-nums">
            <span>
              <T>Calls used</T>
            </span>
            <span>
              {effectiveCallsUsed} / {effectiveAllowance}
            </span>
          </div>
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
            <div className="h-full rounded-full bg-warning" style={{ width: `${pct}%` }} />
          </div>
        </div>
      ) : null}

      <div className="flex flex-wrap items-center justify-end gap-1.5">
        <Button
          type="button"
          size="xs"
          variant="ghost"
          disabled={busy}
          onClick={() => setDismissed(true)}
        >
          {phase === "thanks" ? <T>Done</T> : canManage ? <T>Skip</T> : <T>OK</T>}
        </Button>
        {phase === "thanks" && onReply ? (
          <Button
            type="button"
            size="xs"
            variant="default"
            disabled={busy}
            onClick={() => void handleTryAgain()}
          >
            <RefreshCwIcon className="size-3" aria-hidden />
            <T>Try again</T>
          </Button>
        ) : null}
      </div>
    </OpenBotChatCard>
  );
}
