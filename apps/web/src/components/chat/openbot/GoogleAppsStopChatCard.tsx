import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { OPENBOT_GOOGLE_APPS, type OpenBotGoogleApp } from "@t3tools/contracts/openbotGoogleApps";
import { useNavigate } from "@tanstack/react-router";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import {
  AlertTriangleIcon,
  ArrowUpCircleIcon,
  CoinsIcon,
  RefreshCwIcon,
  SettingsIcon,
} from "lucide-react";
import { useState } from "react";

import { serverEnvironment } from "../../../state/server";
import { useAtomCommand } from "../../../state/use-atom-command";
import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import { toastManager } from "../../ui/toast";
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
  const runGoogleApps = useAtomCommand(serverEnvironment.openbotGoogleAppsAction);
  const [dismissed, setDismissed] = useSuggestionDismissed(cardKey);
  const [raisedLocally, setRaisedLocally] = useState(false);
  const [busy, setBusy] = useState(false);

  if (dismissed) return null;

  const liveUsage = liveSnapshot?.usage ?? null;
  const liveCleared =
    liveUsage !== null &&
    (data.stop === "credits" ? liveUsage.stopped !== "credits" : liveUsage.stopped !== "limit");
  const phase: "stopped" | "thanks" = raisedLocally || liveCleared ? "thanks" : "stopped";

  const appName = messages(GOOGLE_APP_NAMES[data.app]);
  const effectiveResetsAt = liveUsage?.resetsAt ?? data.resetsAt;
  const resetDate = formatResetDate(effectiveResetsAt);
  const effectiveLimitCredits = liveUsage !== null ? liveUsage.limitCredits : data.limitCredits;
  const liveTotalCalls =
    liveUsage !== null
      ? OPENBOT_GOOGLE_APPS.reduce((sum, app) => sum + liveUsage.calls[app], 0)
      : undefined;
  const liveAllowance =
    liveUsage !== null && liveUsage.limitCredits !== null
      ? liveUsage.freeCalls + liveUsage.limitCredits * liveUsage.callsPerCredit
      : undefined;
  const effectiveCallsUsed = liveTotalCalls ?? data.callsUsed;
  const effectiveAllowance = liveAllowance ?? data.allowance;
  const hasUsageNumbers =
    typeof effectiveCallsUsed === "number" &&
    typeof effectiveAllowance === "number" &&
    effectiveAllowance > 0;
  const pct = hasUsageNumbers
    ? Math.min(100, Math.round((effectiveCallsUsed / effectiveAllowance) * 100))
    : null;

  const handleRaiseLimit = async () => {
    if (typeof effectiveLimitCredits !== "number") {
      void navigate({ to: "/settings/channels", hash: "google-apps" });
      return;
    }
    const nextLimit = Math.min(100_000, effectiveLimitCredits + 50);
    setBusy(true);
    const result = await runGoogleApps({
      environmentId,
      input: {
        _tag: "setLimit",
        limitCredits: nextLimit,
      },
    });
    setBusy(false);
    if (result._tag === "Success") {
      setRaisedLocally(true);
      toastManager.add({
        type: "success",
        title: gt`Google Apps limit raised`,
      });
    }
  };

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
      : data.stop === "credits"
        ? {
            kind: "error",
            text: resetDate
              ? gt`Out of Google Apps credits. Allowance resets on ${{ date: resetDate }}.`
              : gt`Out of Google Apps credits.`,
          }
        : {
            kind: "note",
            text: resetDate
              ? gt`Allowance resets on ${{ date: resetDate }}.`
              : gt`Raise the monthly or daily allowance to continue.`,
          };

  return (
    <OpenBotChatCard
      icon={<AlertTriangleIcon className="size-4 text-warning" />}
      eyebrow={<T>Google Apps allowance</T>}
      title={
        phase === "thanks" ? (
          <T>Allowance updated</T>
        ) : data.stop === "credits" ? (
          <T>Google Apps paused: out of credits</T>
        ) : (
          <T>
            <Var>{appName}</Var> paused at allowance limit
          </T>
        )
      }
      subtitle={
        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
          <Badge size="sm" variant={phase === "thanks" ? "success" : "warning"}>
            {appName}
          </Badge>
          {typeof effectiveLimitCredits === "number" ? (
            <Badge size="sm" variant="outline">
              <T>
                Cap: <Var>{effectiveLimitCredits}</Var> credits
              </T>
            </Badge>
          ) : null}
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
        {phase === "stopped" && canManage && data.stop === "credits" ? (
          <Button
            type="button"
            size="xs"
            variant="default"
            disabled={busy}
            onClick={() => void navigate({ to: "/usage" })}
          >
            <CoinsIcon className="size-3" aria-hidden />
            <T>Buy credits</T>
          </Button>
        ) : null}
        {phase === "stopped" && canManage && data.stop === "limit" ? (
          <Button
            type="button"
            size="xs"
            variant="default"
            disabled={busy}
            onClick={() => void handleRaiseLimit()}
          >
            <ArrowUpCircleIcon className="size-3" aria-hidden />
            <T>Raise limit</T>
          </Button>
        ) : null}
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
