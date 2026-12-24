import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  OPENBOT_OUTLOOK_APPS,
  type OpenBotOutlookAction,
  type OpenBotOutlookApp,
} from "@t3tools/contracts/openbotOutlook";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg } from "gt-i18n";
import { Text, TextInput, View } from "nitro-ui-renderer";
import { useState } from "react";

import { useMessages } from "../../i18n/messages.ts";
import { openUrl } from "../../platform/native.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { Button } from "../../ui/Button.tsx";
import { useTheme } from "../../ui/theme.ts";
import { confirm } from "../../ui/uikit.ts";
import { reportOpenBotFailure } from "./openbotHelpers.ts";

const APP_LABELS: Readonly<Record<OpenBotOutlookApp, string>> = {
  mail: msg("Mail"),
  calendar: msg("Calendar"),
};

export function BotOutlookPanel({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const m = useMessages();
  const theme = useTheme();
  const snapshotResult = useAtomValue(
    serverEnvironment.openbotOutlook({ environmentId, input: {} }),
  );
  const canManage = useAtomValue(
    serverEnvironment.openbotOutlookAction.permissionAtom(environmentId),
  );

  const [busy, setBusy] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [inputRev, setInputRev] = useState(0);
  const [oauthClientId, setOauthClientId] = useState("");
  const [oauthClientSecret, setOauthClientSecret] = useState("");
  const [oauthRedirectUri, setOauthRedirectUri] = useState("");
  const [oauthTenantId, setOauthTenantId] = useState("");
  const [oauthApps, setOauthApps] = useState<readonly OpenBotOutlookApp[]>(["mail", "calendar"]);
  const [oauthState, setOauthState] = useState("");
  const [oauthCode, setOauthCode] = useState("");

  const [tokenEmail, setTokenEmail] = useState("");
  const [tokenDisplayName, setTokenDisplayName] = useState("");
  const [tokenAccess, setTokenAccess] = useState("");
  const [tokenRefresh, setTokenRefresh] = useState("");

  if (AsyncResult.isFailure(snapshotResult)) {
    return (
      <Text color={theme.secondary} fontSize={12}>
        {m(msg("Could not load Outlook settings."))}
      </Text>
    );
  }
  if (!AsyncResult.isSuccess(snapshotResult)) {
    return (
      <Text color={theme.secondary} fontSize={12}>
        {m(msg("Loading…"))}
      </Text>
    );
  }

  const snapshot = snapshotResult.value;

  const exec = async (input: OpenBotOutlookAction) => {
    setBusy(true);
    const res = await runAtomCommand(appAtomRegistry, serverEnvironment.openbotOutlookAction, {
      environmentId,
      input,
    }).finally(() => setBusy(false));
    if (res._tag !== "Success") {
      reportOpenBotFailure(m(msg("Outlook")), res, m);
      return null;
    }
    return res.value;
  };

  const toggleOAuthApp = (app: OpenBotOutlookApp) => {
    setOauthApps((prev) =>
      prev.includes(app)
        ? prev.length > 1
          ? prev.filter((item) => item !== app)
          : prev
        : [...prev, app],
    );
  };

  const handleStartOAuth = async () => {
    const res = await exec({
      _tag: "startOAuth",
      apps: [...oauthApps],
      ...(oauthRedirectUri.trim() ? { redirectUri: oauthRedirectUri.trim() } : {}),
    });
    if (res && res._tag === "oauthStarted") {
      setOauthState(res.state);
      openUrl(res.authUrl);
    }
  };

  const handleCompleteOAuth = async () => {
    if (!oauthCode.trim() || !oauthState.trim()) return;
    const res = await exec({
      _tag: "completeOAuth",
      code: oauthCode.trim(),
      state: oauthState.trim(),
      ...(oauthRedirectUri.trim() ? { redirectUri: oauthRedirectUri.trim() } : {}),
    });
    if (res) {
      setOauthCode("");
      setOauthState("");
      setInputRev((rev) => rev + 1);
    }
  };

  const handleConnectToken = async () => {
    if (!tokenEmail.trim() || !tokenAccess.trim()) return;
    const res = await exec({
      _tag: "connectToken",
      email: tokenEmail.trim(),
      ...(tokenDisplayName.trim() ? { displayName: tokenDisplayName.trim() } : {}),
      accessToken: tokenAccess.trim(),
      ...(tokenRefresh.trim() ? { refreshToken: tokenRefresh.trim() } : {}),
      apps: [...oauthApps],
    });
    if (res) {
      setTokenEmail("");
      setTokenDisplayName("");
      setTokenAccess("");
      setTokenRefresh("");
      setInputRev((rev) => rev + 1);
    }
  };

  return (
    <View layout={{ gap: 8, padding: 10 }} style={{ background: theme.subtle, cornerRadius: 10 }}>
      <View
        layout={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
        }}
      >
        <View layout={{ flex: 1, gap: 2 }}>
          <Text color={theme.foreground} fontSize={14} fontWeight="semibold">
            {m(msg("Outlook Mail & Calendar"))}
          </Text>
          <Text color={theme.secondary} fontSize={12}>
            {snapshot.accounts.length > 0
              ? m(
                  msg`${{ count: snapshot.accounts.length }} connected${snapshot.pendingSendConfirmations.length > 0 ? ` · ${snapshot.pendingSendConfirmations.length} pending` : ""}`,
                )
              : m(msg("Microsoft 365 Mail & Calendar"))}
          </Text>
        </View>
        <Button
          compact
          tone="secondary"
          label={expanded ? m(msg("Hide")) : m(msg("Manage"))}
          onPress={() => setExpanded((prev) => !prev)}
        />
      </View>

      {snapshot.pendingSendConfirmations.length > 0 ? (
        <View layout={{ gap: 8 }}>
          <Text color={theme.primaryText} fontSize={12} fontWeight="semibold">
            {m(
              msg`Pending send confirmations (${{ count: snapshot.pendingSendConfirmations.length }})`,
            )}
          </Text>
          {snapshot.pendingSendConfirmations.map((item) => (
            <View
              key={item.id}
              layout={{ gap: 6, padding: 10 }}
              style={{ background: theme.screen, cornerRadius: 8 }}
            >
              <Text color={theme.foreground} fontSize={13} fontWeight="semibold" numberOfLines={2}>
                {item.subject || m(msg("(No subject)"))}
              </Text>
              <Text color={theme.secondary} fontSize={11} numberOfLines={2}>
                {`${m(msg("To:"))} ${item.to.join(", ")}${item.cc.length > 0 ? ` · ${m(msg("Cc:"))} ${item.cc.join(", ")}` : ""}${item.bcc.length > 0 ? ` · ${m(msg("Bcc:"))} ${item.bcc.join(", ")}` : ""}`}
              </Text>
              {item.bodyPreview ? (
                <Text color={theme.foreground} fontSize={12} numberOfLines={4}>
                  {item.bodyPreview}
                </Text>
              ) : null}
              {canManage ? (
                <View layout={{ flexDirection: "row", gap: 8 }}>
                  <Button
                    compact
                    tone="primary"
                    disabled={busy}
                    label={m(msg("Approve"))}
                    onPress={() =>
                      void exec({
                        _tag: "respondSendConfirmation",
                        confirmationId: item.id,
                        decision: "send",
                      })
                    }
                  />
                  <Button
                    compact
                    tone="danger"
                    disabled={busy}
                    label={m(msg("Deny"))}
                    onPress={() =>
                      void exec({
                        _tag: "respondSendConfirmation",
                        confirmationId: item.id,
                        decision: "cancel",
                      })
                    }
                  />
                </View>
              ) : null}
            </View>
          ))}
        </View>
      ) : null}

      {expanded ? (
        <View layout={{ gap: 10, paddingTop: 4 }}>
          <View layout={{ gap: 6 }}>
            <Text color={theme.secondary} fontSize={12} fontWeight="medium">
              {m(msg("Connected accounts"))}
            </Text>
            {snapshot.accounts.length === 0 ? (
              <Text color={theme.secondary} fontSize={12}>
                {m(msg("No Outlook accounts connected yet."))}
              </Text>
            ) : (
              snapshot.accounts.map((account) => (
                <View
                  key={account.id}
                  layout={{ gap: 6, padding: 8 }}
                  style={{ background: theme.screen, cornerRadius: 8 }}
                >
                  <View layout={{ gap: 2 }}>
                    <Text color={theme.foreground} fontSize={13} numberOfLines={1}>
                      {account.displayName
                        ? `${account.displayName} (${account.email})`
                        : account.email}
                    </Text>
                    <Text color={theme.secondary} fontSize={11}>
                      {`${account.status} · ${account.apps.map((app) => m(APP_LABELS[app])).join(", ")}`}
                    </Text>
                    {account.lastError ? (
                      <Text color={theme.danger} fontSize={11}>
                        {account.lastError}
                      </Text>
                    ) : null}
                  </View>
                  {canManage ? (
                    <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                      {account.hasRefreshToken ? (
                        <Button
                          compact
                          tone="secondary"
                          disabled={busy}
                          label={m(msg("Refresh token"))}
                          onPress={() => void exec({ _tag: "refreshToken", accountId: account.id })}
                        />
                      ) : null}
                      <Button
                        compact
                        tone="danger"
                        disabled={busy}
                        label={m(msg("Disconnect"))}
                        onPress={() =>
                          void confirm({
                            title: m(msg("Disconnect Outlook account?")),
                            message: account.email,
                            confirmText: m(msg("Disconnect")),
                            destructive: true,
                          }).then((ok) => {
                            if (ok) void exec({ _tag: "disconnectAccount", accountId: account.id });
                          })
                        }
                      />
                    </View>
                  ) : null}
                </View>
              ))
            )}
          </View>

          {canManage ? (
            <View layout={{ gap: 8 }}>
              <Text color={theme.secondary} fontSize={12} fontWeight="medium">
                {m(msg("Connect Outlook account"))}
              </Text>
              <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                {OPENBOT_OUTLOOK_APPS.map((app) => (
                  <Button
                    key={app}
                    compact
                    tone={oauthApps.includes(app) ? "primary" : "secondary"}
                    disabled={busy}
                    label={m(APP_LABELS[app])}
                    onPress={() => toggleOAuthApp(app)}
                  />
                ))}
              </View>
              <View
                layout={{ paddingLeft: 10, paddingRight: 10, paddingTop: 4, paddingBottom: 4 }}
                style={{ background: theme.screen, cornerRadius: 8 }}
              >
                <TextInput
                  key={`ol-cid-${inputRev}`}
                  defaultValue={oauthClientId}
                  placeholder={snapshot.oauthConfig.clientId ?? m(msg("Azure App Client ID"))}
                  onTextChanged={(e) => setOauthClientId(e.text)}
                  layout={{ minHeight: 28 }}
                />
              </View>
              <View
                layout={{ paddingLeft: 10, paddingRight: 10, paddingTop: 4, paddingBottom: 4 }}
                style={{ background: theme.screen, cornerRadius: 8 }}
              >
                <TextInput
                  key={`ol-csec-${inputRev}`}
                  defaultValue={oauthClientSecret}
                  placeholder={
                    snapshot.oauthConfig.hasClientSecret
                      ? m(msg("Client secret saved (enter to replace)"))
                      : m(msg("Client secret (optional for PKCE)"))
                  }
                  onTextChanged={(e) => setOauthClientSecret(e.text)}
                  layout={{ minHeight: 28 }}
                />
              </View>
              <View
                layout={{ paddingLeft: 10, paddingRight: 10, paddingTop: 4, paddingBottom: 4 }}
                style={{ background: theme.screen, cornerRadius: 8 }}
              >
                <TextInput
                  key={`ol-tenant-${inputRev}`}
                  defaultValue={oauthTenantId}
                  placeholder={snapshot.oauthConfig.tenantId || m(msg("Tenant ID (e.g. common)"))}
                  onTextChanged={(e) => setOauthTenantId(e.text)}
                  layout={{ minHeight: 28 }}
                />
              </View>
              <View
                layout={{ paddingLeft: 10, paddingRight: 10, paddingTop: 4, paddingBottom: 4 }}
                style={{ background: theme.screen, cornerRadius: 8 }}
              >
                <TextInput
                  key={`ol-redir-${inputRev}`}
                  defaultValue={oauthRedirectUri}
                  placeholder={
                    snapshot.oauthConfig.redirectUri ?? m(msg("Redirect URI (optional)"))
                  }
                  onTextChanged={(e) => setOauthRedirectUri(e.text)}
                  layout={{ minHeight: 28 }}
                />
              </View>
              <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                <Button
                  compact
                  tone="secondary"
                  disabled={busy}
                  label={m(msg("Save OAuth config"))}
                  onPress={() =>
                    void exec({
                      _tag: "setOAuthConfig",
                      clientId: oauthClientId.trim() || snapshot.oauthConfig.clientId,
                      ...(oauthClientSecret.trim()
                        ? { clientSecret: oauthClientSecret.trim() }
                        : {}),
                      ...(oauthRedirectUri.trim() ? { redirectUri: oauthRedirectUri.trim() } : {}),
                      ...(oauthTenantId.trim() ? { tenantId: oauthTenantId.trim() } : {}),
                    }).then((ok) => {
                      if (ok) {
                        setOauthClientSecret("");
                        setInputRev((rev) => rev + 1);
                      }
                    })
                  }
                />
                <Button
                  compact
                  tone="primary"
                  disabled={busy || (!snapshot.oauthConfig.clientId && !oauthClientId.trim())}
                  label={m(msg("Sign in with Microsoft"))}
                  onPress={() => void handleStartOAuth()}
                />
              </View>

              {oauthState || snapshot.pendingOAuthCount > 0 ? (
                <View layout={{ gap: 6 }}>
                  <Text color={theme.foreground} fontSize={12} fontWeight="medium">
                    {m(msg("Complete OAuth manually"))}
                  </Text>
                  <View
                    layout={{ paddingLeft: 10, paddingRight: 10, paddingTop: 4, paddingBottom: 4 }}
                    style={{ background: theme.screen, cornerRadius: 8 }}
                  >
                    <TextInput
                      key={`ol-state-${inputRev}`}
                      defaultValue={oauthState}
                      placeholder={m(msg("OAuth state"))}
                      onTextChanged={(e) => setOauthState(e.text)}
                      layout={{ minHeight: 28 }}
                    />
                  </View>
                  <View
                    layout={{ paddingLeft: 10, paddingRight: 10, paddingTop: 4, paddingBottom: 4 }}
                    style={{ background: theme.screen, cornerRadius: 8 }}
                  >
                    <TextInput
                      key={`ol-code-${inputRev}`}
                      defaultValue={oauthCode}
                      placeholder={m(msg("Authorization code"))}
                      onTextChanged={(e) => setOauthCode(e.text)}
                      layout={{ minHeight: 28 }}
                    />
                  </View>
                  <Button
                    compact
                    tone="primary"
                    disabled={busy || !oauthState.trim() || !oauthCode.trim()}
                    label={m(msg("Complete authorization"))}
                    onPress={() => void handleCompleteOAuth()}
                  />
                </View>
              ) : null}

              <View layout={{ gap: 6 }}>
                <Text color={theme.foreground} fontSize={12} fontWeight="medium">
                  {m(msg("Connect with access token"))}
                </Text>
                <View
                  layout={{ paddingLeft: 10, paddingRight: 10, paddingTop: 4, paddingBottom: 4 }}
                  style={{ background: theme.screen, cornerRadius: 8 }}
                >
                  <TextInput
                    key={`ol-email-${inputRev}`}
                    defaultValue={tokenEmail}
                    placeholder={m(msg("Outlook account email"))}
                    onTextChanged={(e) => setTokenEmail(e.text)}
                    layout={{ minHeight: 28 }}
                  />
                </View>
                <View
                  layout={{ paddingLeft: 10, paddingRight: 10, paddingTop: 4, paddingBottom: 4 }}
                  style={{ background: theme.screen, cornerRadius: 8 }}
                >
                  <TextInput
                    key={`ol-name-${inputRev}`}
                    defaultValue={tokenDisplayName}
                    placeholder={m(msg("Display name (optional)"))}
                    onTextChanged={(e) => setTokenDisplayName(e.text)}
                    layout={{ minHeight: 28 }}
                  />
                </View>
                <View
                  layout={{ paddingLeft: 10, paddingRight: 10, paddingTop: 4, paddingBottom: 4 }}
                  style={{ background: theme.screen, cornerRadius: 8 }}
                >
                  <TextInput
                    key={`ol-at-${inputRev}`}
                    defaultValue={tokenAccess}
                    placeholder={m(msg("OAuth access token"))}
                    onTextChanged={(e) => setTokenAccess(e.text)}
                    layout={{ minHeight: 28 }}
                  />
                </View>
                <View
                  layout={{ paddingLeft: 10, paddingRight: 10, paddingTop: 4, paddingBottom: 4 }}
                  style={{ background: theme.screen, cornerRadius: 8 }}
                >
                  <TextInput
                    key={`ol-rt-${inputRev}`}
                    defaultValue={tokenRefresh}
                    placeholder={m(msg("Refresh token (optional)"))}
                    onTextChanged={(e) => setTokenRefresh(e.text)}
                    layout={{ minHeight: 28 }}
                  />
                </View>
                <Button
                  compact
                  tone="secondary"
                  disabled={busy || !tokenEmail.trim() || !tokenAccess.trim()}
                  label={m(msg("Connect token"))}
                  onPress={() => void handleConnectToken()}
                />
              </View>
            </View>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}
