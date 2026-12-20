import { useAtomValue } from "@effect/atom-react";
import {
  OPENBOT_OUTLOOK_APPS,
  type EnvironmentId,
  type OpenBotOutlookAccount,
  type OpenBotOutlookApp,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import {
  CalendarIcon,
  CheckCircle2Icon,
  CheckIcon,
  ExternalLinkIcon,
  KeyRoundIcon,
  MailIcon,
  RefreshCwIcon,
  SaveIcon,
  SendIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import { useState } from "react";

import { requestConfirmDialog } from "../../confirmDialog";
import { useClientSettings } from "../../hooks/useSettings";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { formatDateTimeTimestamp } from "../../timestampFormat";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { toastManager } from "../ui/toast";
import { WorkspaceQueryFailure } from "./WorkspaceReadOnlyBanner";

const OUTLOOK_APP_LABELS: Readonly<Record<OpenBotOutlookApp, string>> = {
  mail: msg("Outlook Mail"),
  calendar: msg("Outlook Calendar"),
};

function outlookAppIcon(app: OpenBotOutlookApp) {
  switch (app) {
    case "mail":
      return <MailIcon className="size-3.5 text-muted-foreground" aria-hidden />;
    case "calendar":
      return <CalendarIcon className="size-3.5 text-muted-foreground" aria-hidden />;
  }
}

function accountStatusVariant(status: OpenBotOutlookAccount["status"]) {
  switch (status) {
    case "connected":
      return "success" as const;
    case "expired":
      return "warning" as const;
    case "error":
      return "error" as const;
  }
}

export function BotOutlookPanel({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const messages = useMessages();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const snapshotResult = useAtomValue(
    serverEnvironment.openbotOutlook({ environmentId, input: {} }),
  );
  const canManage = useAtomValue(
    serverEnvironment.openbotOutlookAction.permissionAtom(environmentId),
  );
  const runAction = useAtomCommand(serverEnvironment.openbotOutlookAction);

  const [busy, setBusy] = useState(false);
  const [selectedApps, setSelectedApps] = useState<readonly OpenBotOutlookApp[]>([
    "mail",
    "calendar",
  ]);
  const [oauthClientId, setOauthClientId] = useState<string | null>(null);
  const [oauthClientSecret, setOauthClientSecret] = useState("");
  const [oauthRedirectUri, setOauthRedirectUri] = useState<string | null>(null);
  const [oauthTenantId, setOauthTenantId] = useState<string | null>(null);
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
        <T>Loading Outlook Mail &amp; Calendar status…</T>
      </p>
    );
  }

  const snapshot = snapshotResult.value;
  const effectiveClientId = oauthClientId ?? snapshot.oauthConfig.clientId ?? "";
  const effectiveRedirectUri = oauthRedirectUri ?? snapshot.oauthConfig.redirectUri ?? "";
  const effectiveTenantId = oauthTenantId ?? snapshot.oauthConfig.tenantId ?? "common";

  const toggleSelectedApp = (app: OpenBotOutlookApp) => {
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
        tenantId: effectiveTenantId.trim() || "common",
      },
    });
    setBusy(false);
    if (result._tag === "Success") {
      setOauthClientId(null);
      setOauthClientSecret("");
      setOauthRedirectUri(null);
      setOauthTenantId(null);
      toastManager.add({ type: "success", title: gt`Outlook OAuth configuration saved` });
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
      toastManager.add({ type: "info", title: gt`Microsoft authorization opened in browser` });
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
      toastManager.add({ type: "success", title: gt`Outlook account connected` });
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
      toastManager.add({ type: "success", title: gt`Outlook account connected` });
    }
  };

  const handleRefreshToken = async (account: OpenBotOutlookAccount) => {
    setBusy(true);
    const result = await runAction({
      environmentId,
      input: { _tag: "refreshToken", accountId: account.id },
    });
    setBusy(false);
    if (result._tag === "Success") {
      toastManager.add({ type: "success", title: gt`Outlook token refreshed` });
    }
  };

  const handleDisconnectAccount = async (account: OpenBotOutlookAccount) => {
    const confirmed = await Promise.resolve(
      requestConfirmDialog(gt`Disconnect Outlook account "${{ email: account.email }}"?`, {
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
      toastManager.add({ type: "info", title: gt`Outlook account disconnected` });
    }
  };

  const handleRespondSendConfirmation = async (
    confirmationId: string,
    decision: "send" | "cancel",
  ) => {
    setBusy(true);
    const result = await runAction({
      environmentId,
      input: { _tag: "respondSendConfirmation", confirmationId, decision },
    });
    setBusy(false);
    if (result._tag === "Success") {
      toastManager.add({
        type: decision === "send" ? "success" : "info",
        title:
          decision === "send" ? gt`Outlook draft approved and sent` : gt`Outlook send cancelled`,
      });
    }
  };

  return (
    <div className="space-y-4">
      {snapshot.pendingSendConfirmations.length > 0 ? (
        <div className="space-y-2 rounded-lg border border-warning/50 bg-warning/10 p-3 text-xs">
          <div className="flex items-center gap-2 font-medium text-foreground">
            <SendIcon className="size-3.5 text-warning" aria-hidden />
            <T>
              Pending Outlook send confirmations (
              <Var>{snapshot.pendingSendConfirmations.length}</Var>)
            </T>
          </div>
          <div className="space-y-2">
            {snapshot.pendingSendConfirmations.map((confirmation) => (
              <div
                key={confirmation.id}
                className="space-y-1.5 rounded-md border border-border/70 bg-background p-2.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="font-medium text-foreground">
                    {confirmation.subject || gt`(No subject)`}
                  </div>
                  <span className="text-2xs text-muted-foreground">
                    {formatDateTimeTimestamp(confirmation.createdAt, timestampFormat)}
                  </span>
                </div>
                <div className="text-2xs text-muted-foreground">
                  <T>
                    To: <Var>{confirmation.to.join(", ")}</Var>
                  </T>
                  {confirmation.cc.length > 0 ? (
                    <>
                      {" · "}
                      <T>
                        Cc: <Var>{confirmation.cc.join(", ")}</Var>
                      </T>
                    </>
                  ) : null}
                </div>
                {confirmation.bodyPreview ? (
                  <p className="rounded bg-muted/40 p-2 whitespace-pre-wrap text-foreground">
                    {confirmation.bodyPreview}
                  </p>
                ) : null}
                {canManage ? (
                  <div className="flex flex-wrap items-center gap-1.5 pt-1">
                    <Button
                      size="xs"
                      disabled={busy}
                      onClick={() => void handleRespondSendConfirmation(confirmation.id, "send")}
                    >
                      <CheckIcon className="size-3" aria-hidden />
                      <T>Approve &amp; send</T>
                    </Button>
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={busy}
                      onClick={() => void handleRespondSendConfirmation(confirmation.id, "cancel")}
                    >
                      <XIcon className="size-3" aria-hidden />
                      <T>Deny</T>
                    </Button>
                  </div>
                ) : null}
              </div>
            ))}
          </div>
        </div>
      ) : null}

      <div className="space-y-3 rounded-lg border border-border/70 p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="text-xs font-medium text-foreground">
              <T>Connected Outlook accounts</T>
            </div>
            <p className="text-2xs text-muted-foreground">
              <T>
                Connect Microsoft 365 or Outlook.com accounts for built-in Mail and Calendar MCP
                tools.
              </T>
            </p>
          </div>
          {!canManage ? (
            <Badge size="sm" variant="outline">
              <T>Read-only</T>
            </Badge>
          ) : null}
        </div>

        {snapshot.accounts.length === 0 ? (
          <p className="rounded-md border border-dashed p-3 text-center text-xs text-muted-foreground">
            <T>No Outlook accounts connected yet.</T>
          </p>
        ) : (
          <div className="divide-y rounded-md border">
            {snapshot.accounts.map((account) => (
              <div
                key={account.id}
                className="flex flex-wrap items-center justify-between gap-2 p-2.5 text-xs"
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <CheckCircle2Icon className="size-3.5 text-success" aria-hidden />
                    <span className="font-medium text-foreground">{account.email}</span>
                    {account.displayName ? (
                      <span className="text-muted-foreground">({account.displayName})</span>
                    ) : null}
                    <Badge size="sm" variant={accountStatusVariant(account.status)}>
                      {account.status === "connected" ? (
                        <T>Connected</T>
                      ) : account.status === "expired" ? (
                        <T>Expired</T>
                      ) : (
                        <T>Error</T>
                      )}
                    </Badge>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 text-2xs text-muted-foreground">
                    {account.apps.map((app) => (
                      <Badge key={app} size="sm" variant="outline">
                        {outlookAppIcon(app)}
                        {messages(OUTLOOK_APP_LABELS[app])}
                      </Badge>
                    ))}
                    {account.expiresAt ? (
                      <span>
                        <T>
                          Expires:{" "}
                          <Var>{formatDateTimeTimestamp(account.expiresAt, timestampFormat)}</Var>
                        </T>
                      </span>
                    ) : null}
                  </div>
                  {account.lastError ? (
                    <p className="text-2xs text-destructive">{account.lastError}</p>
                  ) : null}
                </div>

                {canManage ? (
                  <div className="flex items-center gap-1.5">
                    {account.hasRefreshToken ? (
                      <Button
                        size="xs"
                        variant="outline"
                        disabled={busy}
                        onClick={() => void handleRefreshToken(account)}
                      >
                        <RefreshCwIcon className="size-3" aria-hidden />
                        <T>Refresh</T>
                      </Button>
                    ) : null}
                    <Button
                      size="xs"
                      variant="ghost"
                      disabled={busy}
                      onClick={() => void handleDisconnectAccount(account)}
                    >
                      <Trash2Icon className="size-3" aria-hidden />
                      <T>Disconnect</T>
                    </Button>
                  </div>
                ) : null}
              </div>
            ))}
          </div>
        )}

        {canManage ? (
          <div className="space-y-3 border-t border-border/60 pt-3 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-2xs font-medium text-muted-foreground">
                <T>Scopes:</T>
              </span>
              {OPENBOT_OUTLOOK_APPS.map((app) => {
                const selected = selectedApps.includes(app);
                return (
                  <Button
                    key={app}
                    size="xs"
                    variant={selected ? "secondary" : "outline"}
                    disabled={busy}
                    onClick={() => toggleSelectedApp(app)}
                  >
                    {outlookAppIcon(app)}
                    {messages(OUTLOOK_APP_LABELS[app])}
                  </Button>
                );
              })}
              <Button
                size="xs"
                disabled={busy || !snapshot.oauthConfig.clientId}
                onClick={() => void handleStartOAuth()}
              >
                <ExternalLinkIcon className="size-3" aria-hidden />
                <T>Sign in with Microsoft</T>
              </Button>
            </div>

            {pendingOAuth ? (
              <div className="space-y-2 rounded-md border border-info/50 bg-info/8 p-3">
                <div className="font-medium text-foreground">
                  <T>Complete Microsoft OAuth</T>
                </div>
                <p className="text-2xs text-muted-foreground">
                  <T>
                    Finish signing in via the browser window or paste the authorization code below.
                  </T>
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  <div className="min-w-48 flex-1">
                    <Input
                      size="sm"
                      value={oauthCode}
                      placeholder={gt`Authorization code`}
                      onChange={(event) => setOauthCode(event.target.value)}
                    />
                  </div>
                  <Button
                    size="xs"
                    disabled={busy || !oauthCode.trim()}
                    onClick={() => void handleCompleteOAuth()}
                  >
                    <T>Complete</T>
                  </Button>
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={() => openExternal(pendingOAuth.authUrl)}
                  >
                    <ExternalLinkIcon className="size-3" aria-hidden />
                    <T>Reopen link</T>
                  </Button>
                  <Button size="xs" variant="ghost" onClick={() => setPendingOAuth(null)}>
                    <T>Cancel</T>
                  </Button>
                </div>
              </div>
            ) : null}

            <details className="rounded-md border border-border/70 px-3 py-2">
              <summary className="cursor-pointer font-medium text-muted-foreground">
                <T>Microsoft Azure OAuth configuration</T>
              </summary>
              <div className="mt-2.5 space-y-2">
                <div className="grid gap-2 sm:grid-cols-2">
                  <Input
                    size="sm"
                    value={effectiveClientId}
                    placeholder={gt`Azure Application (client) ID`}
                    onChange={(event) => setOauthClientId(event.target.value)}
                  />
                  <Input
                    size="sm"
                    type="password"
                    value={oauthClientSecret}
                    placeholder={
                      snapshot.oauthConfig.hasClientSecret
                        ? gt`Client secret configured (enter to replace)`
                        : gt`Client secret (optional for public clients)`
                    }
                    onChange={(event) => setOauthClientSecret(event.target.value)}
                  />
                </div>
                <div className="grid gap-2 sm:grid-cols-2">
                  <Input
                    size="sm"
                    value={effectiveTenantId}
                    placeholder={gt`Tenant ID (default: common)`}
                    onChange={(event) => setOauthTenantId(event.target.value)}
                  />
                  <Input
                    size="sm"
                    value={effectiveRedirectUri}
                    placeholder={gt`Redirect URI (optional)`}
                    onChange={(event) => setOauthRedirectUri(event.target.value)}
                  />
                </div>
                <Button
                  size="xs"
                  variant="outline"
                  disabled={busy}
                  onClick={() => void handleSaveOAuthConfig()}
                >
                  <SaveIcon className="size-3" aria-hidden />
                  <T>Save OAuth config</T>
                </Button>
              </div>
            </details>

            <details className="rounded-md border border-border/70 px-3 py-2">
              <summary className="cursor-pointer font-medium text-muted-foreground">
                <T>Or connect with an access token</T>
              </summary>
              <div className="mt-2.5 space-y-2">
                <div className="grid gap-2 sm:grid-cols-2">
                  <Input
                    size="sm"
                    value={tokenEmail}
                    placeholder={gt`Outlook email address`}
                    onChange={(event) => setTokenEmail(event.target.value)}
                  />
                  <Input
                    size="sm"
                    value={tokenDisplayName}
                    placeholder={gt`Display name (optional)`}
                    onChange={(event) => setTokenDisplayName(event.target.value)}
                  />
                </div>
                <Input
                  size="sm"
                  type="password"
                  value={accessToken}
                  placeholder={gt`Microsoft Graph access token`}
                  onChange={(event) => setAccessToken(event.target.value)}
                />
                <Input
                  size="sm"
                  type="password"
                  value={refreshToken}
                  placeholder={gt`Refresh token (optional)`}
                  onChange={(event) => setRefreshToken(event.target.value)}
                />
                <Button
                  size="xs"
                  variant="outline"
                  disabled={busy || !tokenEmail.trim() || !accessToken.trim()}
                  onClick={() => void handleConnectToken()}
                >
                  <KeyRoundIcon className="size-3" aria-hidden />
                  <T>Connect with token</T>
                </Button>
              </div>
            </details>
          </div>
        ) : null}
      </div>
    </div>
  );
}
