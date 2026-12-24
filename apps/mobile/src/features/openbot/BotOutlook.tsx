import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  OPENBOT_OUTLOOK_APPS,
  type OpenBotOutlookAction,
  type OpenBotOutlookApp,
} from "@t3tools/contracts/openbotOutlook";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg, useMessages } from "gt-react-native";
import { useState } from "react";
import { TextInput, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { tryOpenWebLink } from "../../lib/openExternalUrl";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSection } from "../settings/components/SettingsSection";
import { reportOpenBotFailure } from "./openbotHelpers";

const APP_LABELS: Readonly<Record<OpenBotOutlookApp, string>> = {
  mail: msg("Mail"),
  calendar: msg("Calendar"),
};

export function BotOutlookPanel({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const m = useMessages();
  const snapshotResult = useAtomValue(
    serverEnvironment.openbotOutlook({ environmentId, input: {} }),
  );
  const canManage = useAtomValue(
    serverEnvironment.openbotOutlookAction.permissionAtom(environmentId),
  );
  const runAction = useAtomCommand(serverEnvironment.openbotOutlookAction, {
    reportFailure: false,
  });

  const [busy, setBusy] = useState(false);
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [redirectUri, setRedirectUri] = useState("");
  const [tenantId, setTenantId] = useState("common");
  const [oauthApps, setOauthApps] = useState<readonly OpenBotOutlookApp[]>(["mail", "calendar"]);
  const [oauthState, setOauthState] = useState("");
  const [oauthCode, setOauthCode] = useState("");

  const [tokenEmail, setTokenEmail] = useState("");
  const [tokenDisplayName, setTokenDisplayName] = useState("");
  const [tokenAccess, setTokenAccess] = useState("");
  const [tokenRefresh, setTokenRefresh] = useState("");

  if (AsyncResult.isFailure(snapshotResult)) {
    return (
      <SettingsSection title={m(msg("Outlook Mail & Calendar"))}>
        <View className="px-4 py-3">
          <Text className="text-xs text-foreground-muted">
            {m(msg("Could not load Outlook settings."))}
          </Text>
        </View>
      </SettingsSection>
    );
  }
  if (!AsyncResult.isSuccess(snapshotResult)) {
    return (
      <SettingsSection title={m(msg("Outlook Mail & Calendar"))}>
        <View className="px-4 py-3">
          <Text className="text-xs text-foreground-muted">{m(msg("Loading…"))}</Text>
        </View>
      </SettingsSection>
    );
  }

  const snapshot = snapshotResult.value;

  const exec = async (input: OpenBotOutlookAction) => {
    setBusy(true);
    const res = await runAction({ environmentId, input }).finally(() => setBusy(false));
    if (res._tag !== "Success") {
      reportOpenBotFailure(m(msg("Outlook")), res);
      return null;
    }
    return res.value;
  };

  const toggleApp = (app: OpenBotOutlookApp) => {
    setOauthApps((prev) =>
      prev.includes(app)
        ? prev.length > 1
          ? prev.filter((item) => item !== app)
          : prev
        : [...prev, app],
    );
  };

  const handleSaveOAuthConfig = async () => {
    await exec({
      _tag: "setOAuthConfig",
      clientId: clientId.trim() || snapshot.oauthConfig.clientId,
      ...(clientSecret.trim() ? { clientSecret: clientSecret.trim() } : {}),
      ...(redirectUri.trim() ? { redirectUri: redirectUri.trim() } : {}),
      ...(tenantId.trim() ? { tenantId: tenantId.trim() } : {}),
    });
    setClientSecret("");
  };

  const handleStartOAuth = async () => {
    const res = await exec({
      _tag: "startOAuth",
      apps: [...oauthApps],
      ...(redirectUri.trim() ? { redirectUri: redirectUri.trim() } : {}),
    });
    if (res && res._tag === "oauthStarted") {
      setOauthState(res.state);
      void tryOpenWebLink(res.authUrl);
    }
  };

  const handleCompleteOAuth = async () => {
    if (!oauthCode.trim() || !oauthState.trim()) return;
    const res = await exec({
      _tag: "completeOAuth",
      code: oauthCode.trim(),
      state: oauthState.trim(),
      ...(redirectUri.trim() ? { redirectUri: redirectUri.trim() } : {}),
    });
    if (res) {
      setOauthCode("");
      setOauthState("");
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
    }
  };

  return (
    <View className="gap-4">
      {snapshot.pendingSendConfirmations.length > 0 ? (
        <SettingsSection title={m(msg("Pending send approvals"))}>
          <View className="gap-2.5 px-4 py-3">
            {snapshot.pendingSendConfirmations.map((confirmation) => (
              <View
                key={confirmation.id}
                className="gap-1.5 rounded-xl border border-warning bg-card p-3"
              >
                <Text className="text-sm font-medium text-foreground">
                  {confirmation.subject || m(msg("(No subject)"))}
                </Text>
                <Text className="text-xs text-foreground-muted">
                  {`${m(msg("To:"))} ${confirmation.to.join(", ")}`}
                </Text>
                {confirmation.cc.length > 0 ? (
                  <Text className="text-xs text-foreground-muted">
                    {`${m(msg("Cc:"))} ${confirmation.cc.join(", ")}`}
                  </Text>
                ) : null}
                {confirmation.bodyPreview ? (
                  <Text className="text-xs text-foreground">{confirmation.bodyPreview}</Text>
                ) : null}
                <View className="flex-row flex-wrap gap-2 pt-1">
                  <Button
                    size="compact"
                    tone="primary"
                    label={m(msg("Approve & send"))}
                    disabled={!canManage || busy}
                    onPress={() =>
                      void exec({
                        _tag: "respondSendConfirmation",
                        confirmationId: confirmation.id,
                        decision: "send",
                      })
                    }
                  />
                  <Button
                    size="compact"
                    tone="danger"
                    label={m(msg("Deny"))}
                    disabled={!canManage || busy}
                    onPress={() =>
                      void exec({
                        _tag: "respondSendConfirmation",
                        confirmationId: confirmation.id,
                        decision: "cancel",
                      })
                    }
                  />
                </View>
              </View>
            ))}
          </View>
        </SettingsSection>
      ) : null}

      <SettingsSection title={m(msg("Connected Outlook accounts"))}>
        <View className="gap-2.5 px-4 py-3">
          {snapshot.accounts.length === 0 ? (
            <Text className="text-xs text-foreground-muted">
              {m(msg("No Outlook accounts connected yet."))}
            </Text>
          ) : (
            snapshot.accounts.map((account) => (
              <View
                key={account.id}
                className="gap-1.5 rounded-xl border border-border bg-card p-3"
              >
                <Text className="text-sm font-medium text-foreground">
                  {account.displayName
                    ? `${account.displayName} (${account.email})`
                    : account.email}
                </Text>
                <Text className="text-xs text-foreground-muted">
                  {`${account.status} · ${account.apps.map((app) => m(APP_LABELS[app])).join(", ")}`}
                </Text>
                {account.lastError ? (
                  <Text className="text-xs text-danger">{account.lastError}</Text>
                ) : null}
                <View className="flex-row flex-wrap gap-2 pt-1">
                  {account.hasRefreshToken ? (
                    <Button
                      size="compact"
                      tone="secondary"
                      label={m(msg("Refresh token"))}
                      disabled={!canManage || busy}
                      onPress={() => void exec({ _tag: "refreshToken", accountId: account.id })}
                    />
                  ) : null}
                  <Button
                    size="compact"
                    tone="danger"
                    label={m(msg("Disconnect"))}
                    disabled={!canManage || busy}
                    onPress={() => {
                      Dialog.confirm({
                        title: m(msg("Disconnect Outlook account?")),
                        message: account.email,
                        confirmText: m(msg("Disconnect")),
                        destructive: true,
                        onConfirm: () =>
                          void exec({ _tag: "disconnectAccount", accountId: account.id }),
                      });
                    }}
                  />
                </View>
              </View>
            ))
          )}
        </View>
      </SettingsSection>

      <SettingsSection title={m(msg("Microsoft OAuth"))}>
        <View className="gap-2.5 px-4 py-3">
          <View className="flex-row flex-wrap gap-1.5">
            {OPENBOT_OUTLOOK_APPS.map((app) => (
              <Button
                key={app}
                size="compact"
                tone={oauthApps.includes(app) ? "primary" : "secondary"}
                label={m(APP_LABELS[app])}
                onPress={() => toggleApp(app)}
              />
            ))}
          </View>
          <TextInput
            value={clientId}
            onChangeText={setClientId}
            placeholder={
              snapshot.oauthConfig.clientId
                ? m(msg`Client ID (${{ id: snapshot.oauthConfig.clientId }})`)
                : m(msg("Azure App Client ID"))
            }
            autoCapitalize="none"
            className="rounded-lg border border-border bg-background px-3 py-2 text-xs text-foreground"
          />
          <TextInput
            value={clientSecret}
            onChangeText={setClientSecret}
            placeholder={
              snapshot.oauthConfig.hasClientSecret
                ? m(msg("Client secret (saved; enter to replace)"))
                : m(msg("Client secret (optional for PKCE)"))
            }
            secureTextEntry
            autoCapitalize="none"
            className="rounded-lg border border-border bg-background px-3 py-2 text-xs text-foreground"
          />
          <TextInput
            value={tenantId}
            onChangeText={setTenantId}
            placeholder={m(msg`Tenant ID (${{ tenant: snapshot.oauthConfig.tenantId }})`)}
            autoCapitalize="none"
            className="rounded-lg border border-border bg-background px-3 py-2 text-xs text-foreground"
          />
          <TextInput
            value={redirectUri}
            onChangeText={setRedirectUri}
            placeholder={snapshot.oauthConfig.redirectUri ?? m(msg("Redirect URI (optional)"))}
            autoCapitalize="none"
            className="rounded-lg border border-border bg-background px-3 py-2 text-xs text-foreground"
          />
          <View className="flex-row flex-wrap gap-2">
            <Button
              size="compact"
              tone="secondary"
              label={m(msg("Save OAuth config"))}
              disabled={!canManage || busy}
              onPress={() => void handleSaveOAuthConfig()}
            />
            <Button
              size="compact"
              tone="primary"
              label={m(msg("Sign in with Microsoft"))}
              disabled={!canManage || busy || !snapshot.oauthConfig.clientId}
              onPress={() => void handleStartOAuth()}
            />
          </View>

          {oauthState || snapshot.pendingOAuthCount > 0 ? (
            <View className="gap-2 border-t border-border-subtle pt-2">
              <TextInput
                value={oauthState}
                onChangeText={setOauthState}
                placeholder={m(msg("OAuth state"))}
                autoCapitalize="none"
                className="rounded-lg border border-border bg-background px-3 py-2 text-xs text-foreground"
              />
              <TextInput
                value={oauthCode}
                onChangeText={setOauthCode}
                placeholder={m(msg("Authorization code"))}
                autoCapitalize="none"
                className="rounded-lg border border-border bg-background px-3 py-2 text-xs text-foreground"
              />
              <Button
                size="compact"
                tone="primary"
                label={m(msg("Complete OAuth"))}
                disabled={!canManage || busy || !oauthCode.trim() || !oauthState.trim()}
                onPress={() => void handleCompleteOAuth()}
              />
            </View>
          ) : null}
        </View>
      </SettingsSection>

      <SettingsSection title={m(msg("Connect with access token"))}>
        <View className="gap-2.5 px-4 py-3">
          <TextInput
            value={tokenEmail}
            onChangeText={setTokenEmail}
            placeholder={m(msg("Email address"))}
            autoCapitalize="none"
            keyboardType="email-address"
            className="rounded-lg border border-border bg-background px-3 py-2 text-xs text-foreground"
          />
          <TextInput
            value={tokenDisplayName}
            onChangeText={setTokenDisplayName}
            placeholder={m(msg("Display name (optional)"))}
            className="rounded-lg border border-border bg-background px-3 py-2 text-xs text-foreground"
          />
          <TextInput
            value={tokenAccess}
            onChangeText={setTokenAccess}
            placeholder={m(msg("Microsoft Graph access token"))}
            secureTextEntry
            autoCapitalize="none"
            className="rounded-lg border border-border bg-background px-3 py-2 text-xs text-foreground"
          />
          <TextInput
            value={tokenRefresh}
            onChangeText={setTokenRefresh}
            placeholder={m(msg("Refresh token (optional)"))}
            secureTextEntry
            autoCapitalize="none"
            className="rounded-lg border border-border bg-background px-3 py-2 text-xs text-foreground"
          />
          <Button
            size="compact"
            tone="primary"
            label={m(msg("Connect account"))}
            disabled={!canManage || busy || !tokenEmail.trim() || !tokenAccess.trim()}
            onPress={() => void handleConnectToken()}
          />
        </View>
      </SettingsSection>
    </View>
  );
}
