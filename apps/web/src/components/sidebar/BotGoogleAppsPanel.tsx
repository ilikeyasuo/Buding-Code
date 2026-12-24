import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  OPENBOT_GOOGLE_APPS,
  type OpenBotGoogleApp,
  type OpenBotGoogleAppPermission,
  type OpenBotGoogleAppsAccount,
  type OpenBotGoogleAppsAgentPermissions,
  type OpenBotGoogleAppsAgentPolicy,
  type OpenBotGoogleAppsUsage,
} from "@t3tools/contracts/openbotGoogleApps";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useNavigate } from "@tanstack/react-router";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import {
  AlertTriangleIcon,
  CalendarIcon,
  CheckCircle2Icon,
  CoinsIcon,
  ExternalLinkIcon,
  FileSpreadsheetIcon,
  FileTextIcon,
  HardDriveIcon,
  KeyRoundIcon,
  MailIcon,
  PresentationIcon,
  RotateCcwIcon,
  SaveIcon,
  ShieldIcon,
  Trash2Icon,
} from "lucide-react";
import { useState } from "react";

import { requestConfirmDialog } from "../../confirmDialog";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { WorkspaceQueryFailure } from "./WorkspaceReadOnlyBanner";

const GOOGLE_APP_LABELS: Readonly<Record<OpenBotGoogleApp, string>> = {
  gmail: msg("Gmail"),
  calendar: msg("Google Calendar"),
  drive: msg("Google Drive"),
  docs: msg("Google Docs"),
  sheets: msg("Google Sheets"),
  slides: msg("Google Slides"),
};

const PERMISSION_LABELS: Readonly<Record<OpenBotGoogleAppPermission, string>> = {
  none: msg("No access"),
  read: msg("Read"),
  write: msg("Read & write"),
};

const DEFAULT_AGENT_PERMISSIONS: OpenBotGoogleAppsAgentPermissions = {
  gmail: "none",
  calendar: "none",
  drive: "none",
  docs: "none",
  sheets: "none",
  slides: "none",
};

function isGoogleAppPermission(value: string): value is OpenBotGoogleAppPermission {
  return value === "none" || value === "read" || value === "write";
}

function formatResetDate(resetsAt: number): string {
  if (!Number.isFinite(resetsAt) || resetsAt <= 0) return "";
  return new Date(resetsAt).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}

function googleAppIcon(app: OpenBotGoogleApp) {
  switch (app) {
    case "gmail":
      return <MailIcon className="size-3.5 text-muted-foreground" aria-hidden />;
    case "calendar":
      return <CalendarIcon className="size-3.5 text-muted-foreground" aria-hidden />;
    case "drive":
      return <HardDriveIcon className="size-3.5 text-muted-foreground" aria-hidden />;
    case "docs":
      return <FileTextIcon className="size-3.5 text-muted-foreground" aria-hidden />;
    case "sheets":
      return <FileSpreadsheetIcon className="size-3.5 text-muted-foreground" aria-hidden />;
    case "slides":
      return <PresentationIcon className="size-3.5 text-muted-foreground" aria-hidden />;
  }
}

function accountStatusVariant(status: OpenBotGoogleAppsAccount["status"]) {
  switch (status) {
    case "connected":
      return "success" as const;
    case "expired":
      return "warning" as const;
    case "error":
      return "error" as const;
  }
}

function GoogleAppsUsageMeter({
  usage,
  canManage,
  busy,
  onSetLimit,
  onSetDailyLimit,
  onResetUsage,
}: {
  readonly usage: OpenBotGoogleAppsUsage;
  readonly canManage: boolean;
  readonly busy: boolean;
  readonly onSetLimit: (limitCredits: number | null) => Promise<void>;
  readonly onSetDailyLimit: (dailyLimit: number) => Promise<void>;
  readonly onResetUsage: () => Promise<void>;
}) {
  const gt = useGT();
  const messages = useMessages();
  const [monthlyLimitDraft, setMonthlyLimitDraft] = useState<string | null>(null);
  const [dailyLimitDraft, setDailyLimitDraft] = useState<string | null>(null);

  const totalCalls = OPENBOT_GOOGLE_APPS.reduce((sum, app) => sum + usage.calls[app], 0);
  const freeUsed = Math.min(totalCalls, usage.freeCalls);
  const paidCalls = Math.max(0, totalCalls - usage.freeCalls);
  const maxAllowanceCalls =
    usage.limitCredits === null
      ? Math.max(usage.freeCalls, totalCalls, 1)
      : Math.max(usage.freeCalls + usage.limitCredits * usage.callsPerCredit, 1);
  const monthlyPct = Math.min(100, Math.round((totalCalls / maxAllowanceCalls) * 100));
  const freeSegmentPct = Math.min(100, Math.round((freeUsed / maxAllowanceCalls) * 100));
  const paidSegmentPct = Math.min(
    Math.max(0, 100 - freeSegmentPct),
    Math.round((paidCalls / maxAllowanceCalls) * 100),
  );
  const dailyPct = Math.min(
    100,
    Math.round((usage.dailyUsed / Math.max(usage.dailyLimit, 1)) * 100),
  );
  const maxAppCalls = Math.max(1, ...OPENBOT_GOOGLE_APPS.map((app) => usage.calls[app]));
  const limitEnabled = usage.limitCredits !== null;
  const monthlyInputValue = monthlyLimitDraft ?? String(usage.limitCredits ?? 100);
  const dailyInputValue = dailyLimitDraft ?? String(usage.dailyLimit);
  const resetDateLabel = formatResetDate(usage.resetsAt);

  const commitMonthlyLimit = async () => {
    const parsed = Number.parseInt(monthlyInputValue.trim(), 10);
    setMonthlyLimitDraft(null);
    if (!Number.isFinite(parsed) || parsed < 0 || parsed > 100_000) return;
    if (parsed === usage.limitCredits) return;
    await onSetLimit(parsed);
  };

  const commitDailyLimit = async () => {
    const parsed = Number.parseInt(dailyInputValue.trim(), 10);
    setDailyLimitDraft(null);
    if (!Number.isFinite(parsed) || parsed < 1 || parsed > 100_000) return;
    if (parsed === usage.dailyLimit) return;
    await onSetDailyLimit(parsed);
  };

  return (
    <div className="space-y-3 rounded-lg border border-border/70 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="text-xs font-medium text-foreground">
            <T>Usage &amp; allowance limits</T>
          </div>
          <p className="text-2xs text-muted-foreground">
            {resetDateLabel ? (
              <T>
                Month <Var>{usage.month}</Var> · <Var>{usage.freeCalls}</Var> free calls ·{" "}
                <Var>{usage.callsPerCredit}</Var> calls/credit · Resets <Var>{resetDateLabel}</Var>
              </T>
            ) : (
              <T>
                Month <Var>{usage.month}</Var> · <Var>{usage.freeCalls}</Var> free calls ·{" "}
                <Var>{usage.callsPerCredit}</Var> calls/credit
              </T>
            )}
          </p>
        </div>
        {canManage ? (
          <Button size="xs" variant="ghost" disabled={busy} onClick={() => void onResetUsage()}>
            <RotateCcwIcon className="size-3" aria-hidden />
            <T>Reset usage</T>
          </Button>
        ) : null}
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1.5 rounded-md border border-border/60 p-2.5">
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="font-medium text-foreground">
              <T>Monthly calls</T>
            </span>
            <span className="font-mono text-2xs text-muted-foreground tabular-nums">
              {usage.limitCredits === null ? (
                <T>
                  <Var>{totalCalls}</Var> / <Var>{usage.freeCalls}</Var> free (unlimited cap)
                </T>
              ) : (
                <T>
                  <Var>{totalCalls}</Var> / <Var>{maxAllowanceCalls}</Var>
                </T>
              )}
            </span>
          </div>
          <div
            className="flex h-2 w-full overflow-hidden rounded-full bg-muted"
            role="progressbar"
            aria-label={gt`Monthly Google Apps calls`}
            aria-valuenow={monthlyPct}
            aria-valuemin={0}
            aria-valuemax={100}
          >
            {freeSegmentPct > 0 ? (
              <div
                className="h-full bg-primary transition-all"
                style={{ width: `${freeSegmentPct}%` }}
              />
            ) : null}
            {paidSegmentPct > 0 ? (
              <div
                className="h-full bg-warning transition-all"
                style={{ width: `${paidSegmentPct}%` }}
              />
            ) : null}
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 text-2xs text-muted-foreground">
            <span className="flex items-center gap-2">
              <span>
                <T>
                  Free: <Var>{freeUsed}</Var> / <Var>{usage.freeCalls}</Var>
                </T>
              </span>
              <span>·</span>
              <span>
                <T>
                  Paid credits: <Var>{usage.paidCredits}</Var>
                </T>
              </span>
            </span>
            {usage.stopped ? (
              <Badge size="sm" variant="warning">
                {usage.stopped === "credits" ? <T>Out of credits</T> : <T>Limit reached</T>}
              </Badge>
            ) : null}
          </div>
        </div>

        <div className="space-y-1.5 rounded-md border border-border/60 p-2.5">
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="font-medium text-foreground">
              <T>Daily calls</T>
            </span>
            <span className="font-mono text-2xs text-muted-foreground tabular-nums">
              {usage.dailyUsed} / {usage.dailyLimit}
            </span>
          </div>
          <div
            className="h-2 w-full overflow-hidden rounded-full bg-muted"
            role="progressbar"
            aria-label={gt`Daily Google Apps calls`}
            aria-valuenow={dailyPct}
            aria-valuemin={0}
            aria-valuemax={100}
          >
            <div
              className="h-full rounded-full bg-info transition-all"
              style={{ width: `${dailyPct}%` }}
            />
          </div>
          <div className="text-2xs text-muted-foreground">
            <T>
              UTC day: <Var>{usage.dailyDay}</Var>
            </T>
          </div>
        </div>
      </div>

      <div className="grid gap-2 sm:grid-cols-3">
        {OPENBOT_GOOGLE_APPS.map((app) => {
          const count = usage.calls[app];
          const pct = Math.min(100, Math.round((count / maxAppCalls) * 100));
          return (
            <div key={app} className="space-y-1 rounded-md border border-border/50 px-2.5 py-2">
              <div className="flex items-center justify-between gap-1.5 text-xs">
                <span className="flex items-center gap-1.5 font-medium">
                  {googleAppIcon(app)}
                  {messages(GOOGLE_APP_LABELS[app])}
                </span>
                <span className="font-mono text-2xs text-muted-foreground tabular-nums">
                  {count}
                </span>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                <div className="h-full rounded-full bg-primary/80" style={{ width: `${pct}%` }} />
              </div>
            </div>
          );
        })}
      </div>

      <div className="grid gap-3 border-t border-border/60 pt-2.5 sm:grid-cols-2">
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="text-xs font-medium text-foreground">
              <T>Monthly credit cap</T>
            </div>
            <div className="text-2xs text-muted-foreground">
              <T>Stop Google Apps calls after this many paid credits.</T>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <Switch
              checked={limitEnabled}
              disabled={!canManage || busy}
              aria-label={gt`Enable monthly credit cap`}
              onCheckedChange={(checked) => void onSetLimit(checked ? 100 : null)}
            />
            {limitEnabled ? (
              <Input
                size="sm"
                type="number"
                min={0}
                max={100_000}
                className="w-24"
                disabled={!canManage || busy}
                aria-label={gt`Monthly credit limit`}
                value={monthlyInputValue}
                onChange={(event) => setMonthlyLimitDraft(event.target.value)}
                onBlur={() => void commitMonthlyLimit()}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    void commitMonthlyLimit();
                  }
                }}
              />
            ) : null}
          </div>
        </div>

        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="text-xs font-medium text-foreground">
              <T>Daily call limit</T>
            </div>
            <div className="text-2xs text-muted-foreground">
              <T>Maximum combined Google API calls per UTC day.</T>
            </div>
          </div>
          <Input
            size="sm"
            type="number"
            min={1}
            max={100_000}
            className="w-24"
            disabled={!canManage || busy}
            aria-label={gt`Daily call limit`}
            value={dailyInputValue}
            onChange={(event) => setDailyLimitDraft(event.target.value)}
            onBlur={() => void commitDailyLimit()}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                void commitDailyLimit();
              }
            }}
          />
        </div>
      </div>
    </div>
  );
}

function AgentGoogleAppsPolicyRow({
  agentId,
  agentName,
  policy,
  calls,
  canManage,
  busy,
  onSavePolicy,
  onRemovePolicy,
}: {
  readonly agentId: string;
  readonly agentName: string;
  readonly policy: OpenBotGoogleAppsAgentPolicy | undefined;
  readonly calls: OpenBotGoogleAppsUsage["calls"] | undefined;
  readonly canManage: boolean;
  readonly busy: boolean;
  readonly onSavePolicy: (next: {
    readonly agentId: string;
    readonly enabled: boolean;
    readonly apps: OpenBotGoogleAppsAgentPermissions;
    readonly dailyLimit: number | null;
  }) => Promise<void>;
  readonly onRemovePolicy: (agentId: string) => Promise<void>;
}) {
  const gt = useGT();
  const messages = useMessages();
  const enabled = policy?.enabled ?? false;
  const apps = policy?.apps ?? DEFAULT_AGENT_PERMISSIONS;
  const [dailyDraft, setDailyDraft] = useState<string | null>(null);
  const dailyValue = dailyDraft ?? (policy?.dailyLimit == null ? "" : String(policy.dailyLimit));
  const totalAgentCalls = OPENBOT_GOOGLE_APPS.reduce((sum, app) => sum + (calls?.[app] ?? 0), 0);

  const commitDailyLimit = async () => {
    const raw = dailyValue.trim();
    setDailyDraft(null);
    if (raw.length === 0) {
      if (policy && policy.dailyLimit !== null) {
        await onSavePolicy({ agentId, enabled, apps, dailyLimit: null });
      }
      return;
    }
    const parsed = Number.parseInt(raw, 10);
    if (!Number.isFinite(parsed) || parsed < 1 || parsed > 100_000) return;
    if (parsed === policy?.dailyLimit) return;
    await onSavePolicy({ agentId, enabled, apps, dailyLimit: parsed });
  };

  return (
    <div className="space-y-2 rounded-lg border border-border/70 p-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <Switch
            checked={enabled}
            disabled={!canManage || busy}
            aria-label={gt`Enable Google Apps for ${{ agent: agentName }}`}
            onCheckedChange={(checked) =>
              void onSavePolicy({
                agentId,
                enabled: Boolean(checked),
                apps,
                dailyLimit: policy?.dailyLimit ?? null,
              })
            }
          />
          <span className="truncate text-xs font-medium text-foreground">{agentName}</span>
          {totalAgentCalls > 0 ? (
            <Badge size="sm" variant="secondary">
              <T>
                <Var>{totalAgentCalls}</Var> calls
              </T>
            </Badge>
          ) : null}
        </div>
        <div className="flex items-center gap-1.5">
          <Input
            size="sm"
            type="number"
            min={1}
            max={100_000}
            className="w-24"
            disabled={!canManage || busy}
            aria-label={gt`Daily call limit for ${{ agent: agentName }}`}
            placeholder={gt`Daily cap`}
            value={dailyValue}
            onChange={(event) => setDailyDraft(event.target.value)}
            onBlur={() => void commitDailyLimit()}
          />
          {policy && canManage ? (
            <Button
              size="xs"
              variant="ghost"
              disabled={busy}
              aria-label={gt`Reset Google Apps policy for ${{ agent: agentName }}`}
              onClick={() => void onRemovePolicy(agentId)}
            >
              <RotateCcwIcon className="size-3" aria-hidden />
            </Button>
          ) : null}
        </div>
      </div>

      <div className="grid gap-2 sm:grid-cols-3">
        {OPENBOT_GOOGLE_APPS.map((app) => (
          <div key={app} className="space-y-1">
            <div className="flex items-center gap-1 text-2xs font-medium text-muted-foreground">
              {googleAppIcon(app)}
              <span>{messages(GOOGLE_APP_LABELS[app])}</span>
            </div>
            <Select
              value={apps[app]}
              disabled={!canManage || busy || !enabled}
              onValueChange={(value) => {
                if (!value || !isGoogleAppPermission(value)) return;
                void onSavePolicy({
                  agentId,
                  enabled,
                  apps: { ...apps, [app]: value },
                  dailyLimit: policy?.dailyLimit ?? null,
                });
              }}
            >
              <SelectTrigger
                size="xs"
                aria-label={gt`${{ app: messages(GOOGLE_APP_LABELS[app]) }} permission for ${{ agent: agentName }}`}
              >
                <SelectValue>
                  {(selected: string) =>
                    isGoogleAppPermission(selected)
                      ? messages(PERMISSION_LABELS[selected])
                      : selected
                  }
                </SelectValue>
              </SelectTrigger>
              <SelectPopup>
                <SelectItem value="none">{messages(PERMISSION_LABELS.none)}</SelectItem>
                <SelectItem value="read">{messages(PERMISSION_LABELS.read)}</SelectItem>
                <SelectItem value="write">{messages(PERMISSION_LABELS.write)}</SelectItem>
              </SelectPopup>
            </Select>
          </div>
        ))}
      </div>
    </div>
  );
}

export function BotGoogleAppsPanel({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const messages = useMessages();
  const navigate = useNavigate();
  const snapshotResult = useAtomValue(
    serverEnvironment.openbotGoogleApps({ environmentId, input: {} }),
  );
  const botsResult = useAtomValue(serverEnvironment.openbotBotsLive({ environmentId, input: {} }));
  const canManage = useAtomValue(
    serverEnvironment.openbotGoogleAppsAction.permissionAtom(environmentId),
  );
  const runAction = useAtomCommand(serverEnvironment.openbotGoogleAppsAction);

  const [busy, setBusy] = useState(false);
  const [selectedApps, setSelectedApps] = useState<readonly OpenBotGoogleApp[]>([
    ...OPENBOT_GOOGLE_APPS,
  ]);
  const [oauthClientId, setOauthClientId] = useState<string | null>(null);
  const [oauthClientSecret, setOauthClientSecret] = useState("");
  const [oauthRedirectUri, setOauthRedirectUri] = useState<string | null>(null);
  const [pendingOAuth, setPendingOAuth] = useState<{
    readonly authUrl: string;
    readonly state: string;
    readonly redirectUri: string;
  } | null>(null);
  const [oauthCode, setOauthCode] = useState("");
  const [tokenEmail, setTokenEmail] = useState("");
  const [tokenDisplayName, setTokenDisplayName] = useState("");
  const [accessToken, setAccessToken] = useState("");
  const [refreshToken, setRefreshToken] = useState("");

  const bots = AsyncResult.getOrElse(botsResult, () => null)?.bots ?? [];

  const openExternal = (url: string) => {
    if (window.desktopBridge?.openExternal) {
      void window.desktopBridge.openExternal(url);
      return;
    }
    window.open(url, "_blank", "noopener,noreferrer");
  };

  if (AsyncResult.isFailure(snapshotResult)) {
    return <WorkspaceQueryFailure cause={snapshotResult.cause} />;
  }

  if (!AsyncResult.isSuccess(snapshotResult)) {
    return (
      <p className="text-sm text-muted-foreground">
        <T>Loading Google Apps status…</T>
      </p>
    );
  }

  const snapshot = snapshotResult.value;
  const effectiveClientId = oauthClientId ?? snapshot.oauthConfig.clientId ?? "";
  const effectiveRedirectUri = oauthRedirectUri ?? snapshot.oauthConfig.redirectUri ?? "";
  const policyByAgent = new Map(snapshot.agentPolicies.map((entry) => [entry.agentId, entry]));

  const toggleSelectedApp = (app: OpenBotGoogleApp) => {
    setSelectedApps((prev) =>
      prev.includes(app)
        ? prev.length > 1
          ? prev.filter((item) => item !== app)
          : prev
        : [...prev, app],
    );
  };

  const handleSaveOAuthConfig = async () => {
    setBusy(true);
    const result = await runAction({
      environmentId,
      input: {
        _tag: "setOAuthConfig",
        clientId: effectiveClientId.trim() || null,
        ...(oauthClientSecret.trim() ? { clientSecret: oauthClientSecret.trim() } : {}),
        redirectUri: effectiveRedirectUri.trim() || null,
      },
    });
    setBusy(false);
    if (result._tag === "Success") {
      setOauthClientId(null);
      setOauthClientSecret("");
      setOauthRedirectUri(null);
      toastManager.add({ type: "success", title: gt`Google OAuth configuration saved` });
    }
  };

  const handleStartOAuth = async () => {
    setBusy(true);
    const result = await runAction({
      environmentId,
      input: {
        _tag: "startOAuth",
        apps: [...selectedApps],
        ...(effectiveRedirectUri.trim() ? { redirectUri: effectiveRedirectUri.trim() } : {}),
      },
    });
    setBusy(false);
    if (result._tag === "Success" && result.value._tag === "oauthStarted") {
      setPendingOAuth({
        authUrl: result.value.authUrl,
        state: result.value.state,
        redirectUri: result.value.redirectUri,
      });
      openExternal(result.value.authUrl);
      toastManager.add({
        type: "info",
        title: gt`Google authorization opened in browser`,
      });
    }
  };

  const handleCompleteOAuth = async () => {
    if (!pendingOAuth || !oauthCode.trim()) return;
    setBusy(true);
    const result = await runAction({
      environmentId,
      input: {
        _tag: "completeOAuth",
        code: oauthCode.trim(),
        state: pendingOAuth.state,
        redirectUri: pendingOAuth.redirectUri,
      },
    });
    setBusy(false);
    if (result._tag === "Success") {
      setPendingOAuth(null);
      setOauthCode("");
      toastManager.add({ type: "success", title: gt`Google account connected` });
    }
  };

  const handleConnectToken = async () => {
    if (!tokenEmail.trim() || !accessToken.trim()) return;
    setBusy(true);
    const result = await runAction({
      environmentId,
      input: {
        _tag: "connectToken",
        email: tokenEmail.trim(),
        ...(tokenDisplayName.trim() ? { displayName: tokenDisplayName.trim() } : {}),
        accessToken: accessToken.trim(),
        ...(refreshToken.trim() ? { refreshToken: refreshToken.trim() } : {}),
        apps: [...selectedApps],
      },
    });
    setBusy(false);
    if (result._tag === "Success") {
      setTokenEmail("");
      setTokenDisplayName("");
      setAccessToken("");
      setRefreshToken("");
      toastManager.add({ type: "success", title: gt`Google account connected` });
    }
  };

  const handleDisconnectAccount = async (account: OpenBotGoogleAppsAccount) => {
    const confirmed = await Promise.resolve(
      requestConfirmDialog(gt`Disconnect Google account "${{ email: account.email }}"?`, {
        variant: "destructive",
      }),
    );
    if (!confirmed) return;
    setBusy(true);
    const result = await runAction({
      environmentId,
      input: { _tag: "disconnectAccount", accountId: account.id },
    });
    setBusy(false);
    if (result._tag === "Success") {
      toastManager.add({ type: "info", title: gt`Google account disconnected` });
    }
  };

  const handleSetLimit = async (limitCredits: number | null) => {
    setBusy(true);
    const result = await runAction({
      environmentId,
      input: { _tag: "setLimit", limitCredits },
    });
    setBusy(false);
    if (result._tag === "Success") {
      toastManager.add({ type: "success", title: gt`Updated Google Apps monthly limit` });
    }
  };

  const handleSetDailyLimit = async (dailyLimit: number) => {
    setBusy(true);
    const result = await runAction({
      environmentId,
      input: { _tag: "setDailyLimit", dailyLimit },
    });
    setBusy(false);
    if (result._tag === "Success") {
      toastManager.add({ type: "success", title: gt`Updated Google Apps daily limit` });
    }
  };

  const handleResetUsage = async () => {
    const confirmed = await Promise.resolve(
      requestConfirmDialog(gt`Reset Google Apps call usage counters for this host?`, {
        variant: "destructive",
      }),
    );
    if (!confirmed) return;
    setBusy(true);
    const result = await runAction({
      environmentId,
      input: { _tag: "resetUsage" },
    });
    setBusy(false);
    if (result._tag === "Success") {
      toastManager.add({ type: "info", title: gt`Google Apps usage counters reset` });
    }
  };

  const handleSaveAgentPolicy = async (next: {
    readonly agentId: string;
    readonly enabled: boolean;
    readonly apps: OpenBotGoogleAppsAgentPermissions;
    readonly dailyLimit: number | null;
  }) => {
    setBusy(true);
    const result = await runAction({
      environmentId,
      input: {
        _tag: "setAgentPolicy",
        agentId: next.agentId,
        enabled: next.enabled,
        apps: next.apps,
        dailyLimit: next.dailyLimit,
      },
    });
    setBusy(false);
    if (result._tag === "Success") {
      toastManager.add({ type: "success", title: gt`Updated Google Apps bot permissions` });
    }
  };

  const handleRemoveAgentPolicy = async (agentId: string) => {
    setBusy(true);
    const result = await runAction({
      environmentId,
      input: { _tag: "removeAgentPolicy", agentId },
    });
    setBusy(false);
    if (result._tag === "Success") {
      toastManager.add({ type: "info", title: gt`Reset Google Apps bot permissions` });
    }
  };

  const agentRows = [
    ...bots.map((bot) => ({ id: bot.id, name: bot.name })),
    ...snapshot.agentPolicies
      .filter((policy) => !bots.some((bot) => bot.id === policy.agentId))
      .map((policy) => ({ id: policy.agentId, name: policy.agentId })),
  ];

  return (
    <div className="space-y-4">
      {snapshot.stopCard ? (
        <div
          role="alert"
          className="flex flex-wrap items-start justify-between gap-3 rounded-lg border border-warning/50 bg-warning/10 p-3 text-xs"
        >
          <div className="flex min-w-0 flex-1 items-start gap-2">
            <AlertTriangleIcon className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
            <div className="min-w-0 space-y-0.5">
              <div className="font-medium text-foreground">
                {snapshot.stopCard.stop === "credits" ? (
                  <T>Google Apps paused: out of credits</T>
                ) : (
                  <T>
                    <Var>{messages(GOOGLE_APP_LABELS[snapshot.stopCard.app])}</Var> paused:
                    allowance limit reached
                  </T>
                )}
              </div>
              <p className="text-muted-foreground">{snapshot.stopCard.message}</p>
              <p className="font-mono text-2xs text-muted-foreground tabular-nums">
                <T>
                  Used <Var>{snapshot.stopCard.callsUsed}</Var> /{" "}
                  <Var>{snapshot.stopCard.allowance}</Var> calls
                </T>
              </p>
            </div>
          </div>
          {canManage && snapshot.stopCard.stop === "credits" ? (
            <Button
              size="xs"
              variant="default"
              disabled={busy}
              onClick={() => void navigate({ to: "/usage" })}
            >
              <CoinsIcon className="size-3" aria-hidden />
              <T>Buy credits</T>
            </Button>
          ) : null}
          {canManage && snapshot.stopCard.stop === "limit" ? (
            <Button
              size="xs"
              variant="outline"
              disabled={busy}
              onClick={() =>
                void handleSetLimit(
                  snapshot.usage.limitCredits === null ? 50 : snapshot.usage.limitCredits + 50,
                )
              }
            >
              <T>Raise limit (+50 credits)</T>
            </Button>
          ) : null}
        </div>
      ) : null}

      <div className="space-y-3 rounded-lg border border-border/70 p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
            <CheckCircle2Icon className="size-3.5 text-muted-foreground" aria-hidden />
            <T>Connected Google accounts</T>
            <Badge size="sm" variant="secondary">
              {snapshot.accounts.length}
            </Badge>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {OPENBOT_GOOGLE_APPS.map((app) => {
              const active = selectedApps.includes(app);
              return (
                <Button
                  key={app}
                  size="xs"
                  variant={active ? "secondary" : "ghost"}
                  disabled={!canManage || busy}
                  aria-pressed={active}
                  onClick={() => toggleSelectedApp(app)}
                >
                  {googleAppIcon(app)}
                  {messages(GOOGLE_APP_LABELS[app])}
                </Button>
              );
            })}
            <Button
              size="xs"
              variant="default"
              disabled={!canManage || busy || !snapshot.oauthConfig.clientId}
              onClick={() => void handleStartOAuth()}
            >
              <ExternalLinkIcon className="size-3" aria-hidden />
              <T>Connect with Google</T>
            </Button>
          </div>
        </div>

        {pendingOAuth ? (
          <div className="space-y-2 rounded-md border border-info/50 bg-info/8 p-2.5 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-medium text-foreground">
                <T>Finish Google OAuth sign-in</T>
              </span>
              <Button
                size="xs"
                variant="outline"
                onClick={() => openExternal(pendingOAuth.authUrl)}
              >
                <ExternalLinkIcon className="size-3" aria-hidden />
                <T>Reopen Google consent</T>
              </Button>
            </div>
            <p className="text-muted-foreground">
              <T>
                If the callback does not finish automatically, paste the authorization code returned
                by Google below.
              </T>
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <Input
                size="sm"
                className="min-w-0 flex-1"
                value={oauthCode}
                disabled={!canManage || busy}
                aria-label={gt`Google OAuth authorization code`}
                placeholder={gt`Paste authorization code`}
                onChange={(event) => setOauthCode(event.target.value)}
              />
              <Button
                size="xs"
                variant="default"
                disabled={!canManage || busy || !oauthCode.trim()}
                onClick={() => void handleCompleteOAuth()}
              >
                <T>Complete</T>
              </Button>
              <Button size="xs" variant="ghost" onClick={() => setPendingOAuth(null)}>
                <T>Cancel</T>
              </Button>
            </div>
          </div>
        ) : null}

        {snapshot.accounts.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            <T>
              No Google accounts connected yet. Configure your Google OAuth client or paste an
              access token below to enable Gmail, Calendar, Drive, Docs, Sheets, and Slides tools
              for your bots.
            </T>
          </p>
        ) : (
          <div className="space-y-2">
            {snapshot.accounts.map((account) => (
              <div
                key={account.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border/60 px-3 py-2 text-xs"
              >
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="truncate font-medium text-foreground">
                      {account.displayName
                        ? `${account.displayName} (${account.email})`
                        : account.email}
                    </span>
                    <Badge size="sm" variant={accountStatusVariant(account.status)}>
                      {account.status === "connected" ? (
                        <T>Connected</T>
                      ) : account.status === "expired" ? (
                        <T>Expired</T>
                      ) : (
                        <T>Error</T>
                      )}
                    </Badge>
                    {account.hasRefreshToken ? (
                      <Badge size="sm" variant="outline">
                        <T>Auto-refresh</T>
                      </Badge>
                    ) : null}
                  </div>
                  <div className="flex flex-wrap items-center gap-1">
                    {account.apps.map((app) => (
                      <Badge key={app} size="sm" variant="secondary">
                        {messages(GOOGLE_APP_LABELS[app])}
                      </Badge>
                    ))}
                  </div>
                  {account.lastError ? (
                    <p className="text-2xs text-destructive">{account.lastError}</p>
                  ) : null}
                </div>
                {canManage ? (
                  <Button
                    size="xs"
                    variant="ghost-destructive"
                    disabled={busy}
                    aria-label={gt`Disconnect ${{ email: account.email }}`}
                    onClick={() => void handleDisconnectAccount(account)}
                  >
                    <Trash2Icon className="size-3.5" aria-hidden />
                    <T>Disconnect</T>
                  </Button>
                ) : null}
              </div>
            ))}
          </div>
        )}

        <div className="grid gap-2 border-t border-border/60 pt-2.5 sm:grid-cols-2">
          <details className="rounded-md border border-border/60 p-2.5 text-xs">
            <summary className="flex cursor-pointer items-center gap-1.5 font-medium text-foreground select-none">
              <KeyRoundIcon className="size-3.5 text-muted-foreground" aria-hidden />
              <T>OAuth client setup</T>
              {snapshot.oauthConfig.clientId ? (
                <Badge size="sm" variant="success">
                  <T>Configured</T>
                </Badge>
              ) : null}
            </summary>
            <div className="mt-2.5 space-y-2">
              <Input
                size="sm"
                value={effectiveClientId}
                disabled={!canManage || busy}
                aria-label={gt`Google OAuth Client ID`}
                placeholder={gt`Google OAuth Client ID`}
                onChange={(event) => setOauthClientId(event.target.value)}
              />
              <Input
                size="sm"
                type="password"
                value={oauthClientSecret}
                disabled={!canManage || busy}
                aria-label={gt`Google OAuth Client Secret`}
                placeholder={
                  snapshot.oauthConfig.hasClientSecret
                    ? gt`Client secret saved (enter to replace)`
                    : gt`Google OAuth Client Secret (optional for PKCE)`
                }
                onChange={(event) => setOauthClientSecret(event.target.value)}
              />
              <Input
                size="sm"
                value={effectiveRedirectUri}
                disabled={!canManage || busy}
                aria-label={gt`OAuth Redirect URI`}
                placeholder={gt`Redirect URI (optional)`}
                onChange={(event) => setOauthRedirectUri(event.target.value)}
              />
              <Button
                size="xs"
                variant="outline"
                disabled={!canManage || busy}
                onClick={() => void handleSaveOAuthConfig()}
              >
                <SaveIcon className="size-3" aria-hidden />
                <T>Save OAuth config</T>
              </Button>
            </div>
          </details>

          <details className="rounded-md border border-border/60 p-2.5 text-xs">
            <summary className="flex cursor-pointer items-center gap-1.5 font-medium text-foreground select-none">
              <ShieldIcon className="size-3.5 text-muted-foreground" aria-hidden />
              <T>Connect with access token</T>
            </summary>
            <div className="mt-2.5 space-y-2">
              <Input
                size="sm"
                value={tokenEmail}
                disabled={!canManage || busy}
                aria-label={gt`Google account email`}
                placeholder={gt`Account email (e.g. user@gmail.com)`}
                onChange={(event) => setTokenEmail(event.target.value)}
              />
              <Input
                size="sm"
                value={tokenDisplayName}
                disabled={!canManage || busy}
                aria-label={gt`Display name`}
                placeholder={gt`Display name (optional)`}
                onChange={(event) => setTokenDisplayName(event.target.value)}
              />
              <Input
                size="sm"
                type="password"
                value={accessToken}
                disabled={!canManage || busy}
                aria-label={gt`Google OAuth access token`}
                placeholder={gt`Access token`}
                onChange={(event) => setAccessToken(event.target.value)}
              />
              <Input
                size="sm"
                type="password"
                value={refreshToken}
                disabled={!canManage || busy}
                aria-label={gt`Google OAuth refresh token`}
                placeholder={gt`Refresh token (optional)`}
                onChange={(event) => setRefreshToken(event.target.value)}
              />
              <Button
                size="xs"
                variant="outline"
                disabled={!canManage || busy || !tokenEmail.trim() || !accessToken.trim()}
                onClick={() => void handleConnectToken()}
              >
                <T>Connect token</T>
              </Button>
            </div>
          </details>
        </div>
      </div>

      <GoogleAppsUsageMeter
        usage={snapshot.usage}
        canManage={canManage}
        busy={busy}
        onSetLimit={handleSetLimit}
        onSetDailyLimit={handleSetDailyLimit}
        onResetUsage={handleResetUsage}
      />

      <div className="space-y-2.5 rounded-lg border border-border/70 p-3">
        <div className="flex items-center justify-between gap-2">
          <div>
            <div className="text-xs font-medium text-foreground">
              <T>Per-bot Google Apps permissions</T>
            </div>
            <p className="text-2xs text-muted-foreground">
              <T>
                Control Gmail, Calendar, Drive, Docs, Sheets, and Slides access (No access, Read, or
                Read &amp; write) individually for each bot.
              </T>
            </p>
          </div>
          <Badge size="sm" variant="secondary">
            {agentRows.length}
          </Badge>
        </div>

        {agentRows.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            <T>Create a bot first to configure per-bot Google Apps permissions.</T>
          </p>
        ) : (
          <div className="space-y-2">
            {agentRows.map((agent) => (
              <AgentGoogleAppsPolicyRow
                key={agent.id}
                agentId={agent.id}
                agentName={agent.name}
                policy={policyByAgent.get(agent.id)}
                calls={snapshot.usage.perAgentCalls[agent.id]}
                canManage={canManage}
                busy={busy}
                onSavePolicy={handleSaveAgentPolicy}
                onRemovePolicy={handleRemoveAgentPolicy}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
