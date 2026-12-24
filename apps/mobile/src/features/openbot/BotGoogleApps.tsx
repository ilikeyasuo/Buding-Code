import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OpenBotBot } from "@t3tools/contracts/openbot";
import {
  OPENBOT_GOOGLE_APPS,
  type OpenBotGoogleApp,
  type OpenBotGoogleAppPermission,
  type OpenBotGoogleAppsAction,
  type OpenBotGoogleAppsAgentPermissions,
} from "@t3tools/contracts/openbotGoogleApps";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg, useMessages } from "gt-react-native";
import { Fragment, useState } from "react";
import { TextInput, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { tryOpenWebLink } from "../../lib/openExternalUrl";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSection } from "../settings/components/SettingsSection";
import { SettingsSwitchRow } from "../settings/components/SettingsSwitchRow";
import { reportOpenBotFailure } from "./openbotHelpers";

const APP_LABELS: Readonly<Record<OpenBotGoogleApp, string>> = {
  gmail: msg("Gmail"),
  calendar: msg("Calendar"),
  drive: msg("Drive"),
  docs: msg("Docs"),
  sheets: msg("Sheets"),
  slides: msg("Slides"),
};

const PERM_LABELS: Readonly<Record<OpenBotGoogleAppPermission, string>> = {
  none: msg("None"),
  read: msg("Read"),
  write: msg("Write"),
};

const PERMISSION_VALUES: readonly OpenBotGoogleAppPermission[] = ["none", "read", "write"];

function parseIntInRange(raw: string, min: number, max: number): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isFinite(parsed)) return null;
  return Math.min(max, Math.max(min, parsed));
}

export function BotGoogleAppsPanel({
  environmentId,
  bots,
}: {
  readonly environmentId: EnvironmentId;
  readonly bots: ReadonlyArray<OpenBotBot>;
}) {
  const m = useMessages();
  const snapshotResult = useAtomValue(
    serverEnvironment.openbotGoogleApps({ environmentId, input: {} }),
  );
  const canManage = useAtomValue(
    serverEnvironment.openbotGoogleAppsAction.permissionAtom(environmentId),
  );
  const runAction = useAtomCommand(serverEnvironment.openbotGoogleAppsAction, {
    reportFailure: false,
  });

  const [busy, setBusy] = useState(false);
  const [oauthClientId, setOauthClientId] = useState("");
  const [oauthClientSecret, setOauthClientSecret] = useState("");
  const [oauthRedirectUri, setOauthRedirectUri] = useState("");
  const [oauthApps, setOauthApps] = useState<readonly OpenBotGoogleApp[]>([...OPENBOT_GOOGLE_APPS]);
  const [oauthState, setOauthState] = useState("");
  const [oauthCode, setOauthCode] = useState("");

  const [tokenEmail, setTokenEmail] = useState("");
  const [tokenAccess, setTokenAccess] = useState("");
  const [tokenRefresh, setTokenRefresh] = useState("");

  const [dailyLimitDraft, setDailyLimitDraft] = useState("");
  const [creditLimitDraft, setCreditLimitDraft] = useState("");
  const [selectedBotId, setSelectedBotId] = useState<string | null>(null);

  if (AsyncResult.isFailure(snapshotResult)) {
    return (
      <SettingsSection title={m(msg("Google Apps"))}>
        <View className="px-4 py-3">
          <Text className="text-xs text-foreground-muted">
            {m(msg("Could not load Google Apps settings."))}
          </Text>
        </View>
      </SettingsSection>
    );
  }
  if (!AsyncResult.isSuccess(snapshotResult)) {
    return (
      <SettingsSection title={m(msg("Google Apps"))}>
        <View className="px-4 py-3">
          <Text className="text-xs text-foreground-muted">{m(msg("Loading…"))}</Text>
        </View>
      </SettingsSection>
    );
  }

  const snapshot = snapshotResult.value;
  const usage = snapshot.usage;
  const totalMonthlyCalls =
    usage.calls.gmail +
    usage.calls.calendar +
    usage.calls.drive +
    usage.calls.docs +
    usage.calls.sheets +
    usage.calls.slides;

  const exec = async (input: OpenBotGoogleAppsAction) => {
    setBusy(true);
    const res = await runAction({ environmentId, input }).finally(() => setBusy(false));
    if (res._tag !== "Success") {
      reportOpenBotFailure(m(msg("Google Apps")), res);
      return null;
    }
    return res.value;
  };

  const toggleOAuthApp = (app: OpenBotGoogleApp) => {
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
      void tryOpenWebLink(res.authUrl);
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
    }
  };

  const handleConnectToken = async () => {
    if (!tokenEmail.trim() || !tokenAccess.trim()) return;
    const res = await exec({
      _tag: "connectToken",
      email: tokenEmail.trim(),
      accessToken: tokenAccess.trim(),
      ...(tokenRefresh.trim() ? { refreshToken: tokenRefresh.trim() } : {}),
      apps: [...oauthApps],
    });
    if (res) {
      setTokenEmail("");
      setTokenAccess("");
      setTokenRefresh("");
    }
  };

  const updateAgentPolicy = async (
    agentId: string,
    enabled: boolean,
    apps: OpenBotGoogleAppsAgentPermissions,
    dailyLimit: number | null,
    allowedAccountIds: readonly string[],
  ) => {
    await exec({
      _tag: "setAgentPolicy",
      agentId,
      enabled,
      apps,
      dailyLimit,
      allowedAccountIds: [...allowedAccountIds],
    });
  };

  return (
    <View className="gap-4">
      {snapshot.stopCard ? (
        <SettingsSection title={m(msg("Allowance limit reached"))}>
          <View className="gap-2 rounded-xl border border-danger/40 bg-danger/10 px-4 py-3">
            <Text className="font-t3-semibold text-xs text-danger-foreground">
              {`${m(APP_LABELS[snapshot.stopCard.app])} · ${snapshot.stopCard.callsUsed}/${snapshot.stopCard.allowance}`}
            </Text>
            <Text className="text-xs text-foreground">{snapshot.stopCard.message}</Text>
            <Text className="text-xs text-foreground-muted">
              {m(
                msg`Resets ${{ date: new Date(snapshot.stopCard.resetsAt).toLocaleDateString() }}`,
              )}
            </Text>
            {canManage ? (
              <View className="flex-row flex-wrap gap-2 pt-1">
                <Button
                  size="compact"
                  tone="secondary"
                  disabled={busy}
                  label={m(msg("Reset usage"))}
                  onPress={() => void exec({ _tag: "resetUsage" })}
                />
              </View>
            ) : null}
          </View>
        </SettingsSection>
      ) : null}

      <SettingsSection title={m(msg("Usage & allowance"))}>
        <View className="gap-2.5 px-4 py-3">
          <Text className="text-sm font-t3-medium text-foreground">
            {m(msg`Today: ${{ used: usage.dailyUsed }} / ${{ limit: usage.dailyLimit }} calls`)}
          </Text>
          <Text className="text-xs text-foreground-muted">
            {m(
              msg`Month (${{ month: usage.month }}): ${{ total: totalMonthlyCalls }} calls (${{ free: usage.freeCalls }} free · ${{ paid: usage.paidCredits }} credits)`,
            )}
          </Text>
          <Text className="text-xs text-foreground-muted">
            {m(
              msg`Gmail ${{ gmail: usage.calls.gmail }} · Calendar ${{ calendar: usage.calls.calendar }} · Drive ${{ drive: usage.calls.drive }} · Docs ${{ docs: usage.calls.docs }} · Sheets ${{ sheets: usage.calls.sheets }} · Slides ${{ slides: usage.calls.slides }}`,
            )}
          </Text>
          <Text className="text-xs text-foreground-muted">
            {usage.limitCredits === null
              ? m(msg("Monthly credit limit: Unlimited"))
              : m(msg`Monthly credit limit: ${{ limit: usage.limitCredits }}`)}
          </Text>

          {canManage ? (
            <View className="gap-2 pt-1">
              <View className="flex-row items-center gap-2">
                <TextInput
                  value={dailyLimitDraft}
                  onChangeText={setDailyLimitDraft}
                  keyboardType="number-pad"
                  editable={!busy}
                  placeholder={m(msg`Daily limit (${{ current: usage.dailyLimit }})`)}
                  className="min-h-10 flex-1 rounded-xl border border-border-subtle bg-screen px-3 py-2 text-xs text-foreground"
                />
                <Button
                  size="compact"
                  tone="secondary"
                  disabled={busy || parseIntInRange(dailyLimitDraft, 1, 100_000) === null}
                  label={m(msg("Set daily"))}
                  onPress={() => {
                    const dailyLimit = parseIntInRange(dailyLimitDraft, 1, 100_000);
                    if (dailyLimit === null) return;
                    void exec({ _tag: "setDailyLimit", dailyLimit }).then((ok) => {
                      if (ok) setDailyLimitDraft("");
                    });
                  }}
                />
              </View>
              <View className="flex-row items-center gap-2">
                <TextInput
                  value={creditLimitDraft}
                  onChangeText={setCreditLimitDraft}
                  keyboardType="number-pad"
                  editable={!busy}
                  placeholder={m(msg("Monthly credit limit (blank = unlimited)"))}
                  className="min-h-10 flex-1 rounded-xl border border-border-subtle bg-screen px-3 py-2 text-xs text-foreground"
                />
                <Button
                  size="compact"
                  tone="secondary"
                  disabled={busy}
                  label={m(msg("Set cap"))}
                  onPress={() => {
                    const limitCredits =
                      creditLimitDraft.trim().length === 0
                        ? null
                        : parseIntInRange(creditLimitDraft, 0, 100_000);
                    if (creditLimitDraft.trim().length > 0 && limitCredits === null) return;
                    void exec({ _tag: "setLimit", limitCredits }).then((ok) => {
                      if (ok) setCreditLimitDraft("");
                    });
                  }}
                />
              </View>
              <View className="flex-row justify-end">
                <Button
                  size="compact"
                  tone="text"
                  disabled={busy}
                  label={m(msg("Reset usage counters"))}
                  onPress={() =>
                    Dialog.confirm({
                      title: m(msg("Reset Google Apps usage?")),
                      message: m(
                        msg("Clears daily and monthly counters and any active stop card."),
                      ),
                      confirmText: m(msg("Reset")),
                      onConfirm: () => {
                        void exec({ _tag: "resetUsage" });
                      },
                    })
                  }
                />
              </View>
            </View>
          ) : null}
        </View>
      </SettingsSection>

      <SettingsSection title={m(msg("Connected accounts"))}>
        {snapshot.accounts.length === 0 ? (
          <View className="px-4 py-3">
            <Text className="text-xs text-foreground-muted">
              {m(msg("No Google accounts connected yet."))}
            </Text>
          </View>
        ) : (
          snapshot.accounts.map((account, index) => (
            <Fragment key={account.id}>
              {index > 0 ? <View className="ml-4 h-px bg-border-subtle" /> : null}
              <View className="gap-1.5 px-4 py-3">
                <View className="flex-row items-center justify-between gap-2">
                  <View className="min-w-0 flex-1">
                    <Text className="font-t3-medium text-sm text-foreground" numberOfLines={1}>
                      {account.displayName
                        ? `${account.displayName} (${account.email})`
                        : account.email}
                    </Text>
                    <Text className="text-xs text-foreground-muted">
                      {`${account.status} · ${account.apps.map((app) => m(APP_LABELS[app])).join(", ")}`}
                    </Text>
                    {account.lastError ? (
                      <Text className="text-xs text-danger-foreground">{account.lastError}</Text>
                    ) : null}
                  </View>
                  {canManage ? (
                    <Button
                      size="compact"
                      tone="danger"
                      disabled={busy}
                      label={m(msg("Disconnect"))}
                      onPress={() =>
                        Dialog.confirm({
                          title: m(msg("Disconnect Google account?")),
                          message: account.email,
                          confirmText: m(msg("Disconnect")),
                          destructive: true,
                          onConfirm: () => {
                            void exec({ _tag: "disconnectAccount", accountId: account.id });
                          },
                        })
                      }
                    />
                  ) : null}
                </View>
              </View>
            </Fragment>
          ))
        )}
      </SettingsSection>

      {canManage ? (
        <SettingsSection title={m(msg("Connect Google account"))}>
          <View className="gap-3 px-4 py-3">
            <View className="gap-1.5">
              <Text className="text-xs text-foreground-muted">{m(msg("Apps to authorize"))}</Text>
              <View className="flex-row flex-wrap gap-2">
                {OPENBOT_GOOGLE_APPS.map((app) => (
                  <Button
                    key={app}
                    size="compact"
                    tone={oauthApps.includes(app) ? "primary" : "secondary"}
                    disabled={busy}
                    label={m(APP_LABELS[app])}
                    onPress={() => toggleOAuthApp(app)}
                  />
                ))}
              </View>
            </View>

            <View className="gap-2 border-t border-border-subtle pt-2.5">
              <Text className="text-xs font-t3-medium text-foreground">
                {m(msg("OAuth client setup"))}
              </Text>
              <Text className="text-xs text-foreground-muted">
                {snapshot.oauthConfig.clientId
                  ? m(msg`Client ID configured: ${{ clientId: snapshot.oauthConfig.clientId }}`)
                  : m(msg("Configure a Google OAuth client ID before starting OAuth."))}
              </Text>
              <TextInput
                value={oauthClientId}
                onChangeText={setOauthClientId}
                autoCapitalize="none"
                autoCorrect={false}
                editable={!busy}
                placeholder={snapshot.oauthConfig.clientId ?? m(msg("Google OAuth Client ID"))}
                className="min-h-10 rounded-xl border border-border-subtle bg-screen px-3 py-2 text-xs text-foreground"
              />
              <TextInput
                value={oauthClientSecret}
                onChangeText={setOauthClientSecret}
                autoCapitalize="none"
                autoCorrect={false}
                secureTextEntry
                editable={!busy}
                placeholder={
                  snapshot.oauthConfig.hasClientSecret
                    ? m(msg("Client secret saved (enter to replace)"))
                    : m(msg("Client secret (optional for PKCE)"))
                }
                className="min-h-10 rounded-xl border border-border-subtle bg-screen px-3 py-2 text-xs text-foreground"
              />
              <TextInput
                value={oauthRedirectUri}
                onChangeText={setOauthRedirectUri}
                autoCapitalize="none"
                autoCorrect={false}
                editable={!busy}
                placeholder={snapshot.oauthConfig.redirectUri ?? m(msg("Redirect URI (optional)"))}
                className="min-h-10 rounded-xl border border-border-subtle bg-screen px-3 py-2 text-xs text-foreground"
              />
              <View className="flex-row flex-wrap gap-2">
                <Button
                  size="compact"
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
                    }).then((ok) => {
                      if (ok) setOauthClientSecret("");
                    })
                  }
                />
                <Button
                  size="compact"
                  tone="primary"
                  disabled={busy || (!snapshot.oauthConfig.clientId && !oauthClientId.trim())}
                  label={m(msg("Sign in with Google"))}
                  onPress={() => void handleStartOAuth()}
                />
              </View>
            </View>

            {oauthState || snapshot.pendingOAuthCount > 0 ? (
              <View className="gap-2 border-t border-border-subtle pt-2.5">
                <Text className="text-xs font-t3-medium text-foreground">
                  {m(msg("Complete OAuth manually"))}
                </Text>
                <TextInput
                  value={oauthState}
                  onChangeText={setOauthState}
                  autoCapitalize="none"
                  autoCorrect={false}
                  editable={!busy}
                  placeholder={m(msg("OAuth state"))}
                  className="min-h-10 rounded-xl border border-border-subtle bg-screen px-3 py-2 text-xs text-foreground"
                />
                <TextInput
                  value={oauthCode}
                  onChangeText={setOauthCode}
                  autoCapitalize="none"
                  autoCorrect={false}
                  editable={!busy}
                  placeholder={m(msg("Authorization code"))}
                  className="min-h-10 rounded-xl border border-border-subtle bg-screen px-3 py-2 text-xs text-foreground"
                />
                <Button
                  size="compact"
                  tone="primary"
                  disabled={busy || !oauthState.trim() || !oauthCode.trim()}
                  label={m(msg("Complete authorization"))}
                  onPress={() => void handleCompleteOAuth()}
                />
              </View>
            ) : null}

            <View className="gap-2 border-t border-border-subtle pt-2.5">
              <Text className="text-xs font-t3-medium text-foreground">
                {m(msg("Connect with access token"))}
              </Text>
              <TextInput
                value={tokenEmail}
                onChangeText={setTokenEmail}
                autoCapitalize="none"
                autoCorrect={false}
                keyboardType="email-address"
                editable={!busy}
                placeholder={m(msg("Google account email"))}
                className="min-h-10 rounded-xl border border-border-subtle bg-screen px-3 py-2 text-xs text-foreground"
              />
              <TextInput
                value={tokenAccess}
                onChangeText={setTokenAccess}
                autoCapitalize="none"
                autoCorrect={false}
                secureTextEntry
                editable={!busy}
                placeholder={m(msg("OAuth access token"))}
                className="min-h-10 rounded-xl border border-border-subtle bg-screen px-3 py-2 text-xs text-foreground"
              />
              <TextInput
                value={tokenRefresh}
                onChangeText={setTokenRefresh}
                autoCapitalize="none"
                autoCorrect={false}
                secureTextEntry
                editable={!busy}
                placeholder={m(msg("Refresh token (optional)"))}
                className="min-h-10 rounded-xl border border-border-subtle bg-screen px-3 py-2 text-xs text-foreground"
              />
              <Button
                size="compact"
                tone="secondary"
                disabled={busy || !tokenEmail.trim() || !tokenAccess.trim()}
                label={m(msg("Connect token"))}
                onPress={() => void handleConnectToken()}
              />
            </View>
          </View>
        </SettingsSection>
      ) : null}

      {bots.length > 0 ? (
        <SettingsSection title={m(msg("Per-bot permissions"))}>
          {bots.map((bot, index) => {
            const policy = snapshot.agentPolicies.find((entry) => entry.agentId === bot.id);
            const enabled = policy?.enabled ?? false;
            const apps: OpenBotGoogleAppsAgentPermissions = policy?.apps ?? {
              gmail: "none",
              calendar: "none",
              drive: "none",
              docs: "none",
              sheets: "none",
              slides: "none",
            };
            const isExpanded = selectedBotId === bot.id;
            const agentUsage = usage.perAgentCalls[bot.id];
            return (
              <Fragment key={bot.id}>
                {index > 0 ? <View className="ml-4 h-px bg-border-subtle" /> : null}
                <View className="gap-2 px-4 py-3">
                  <View className="flex-row items-center justify-between gap-2">
                    <View className="min-w-0 flex-1">
                      <Text className="font-t3-medium text-sm text-foreground">{bot.name}</Text>
                      <Text className="text-xs text-foreground-muted">
                        {enabled
                          ? OPENBOT_GOOGLE_APPS.map(
                              (app) => `${m(APP_LABELS[app])}: ${m(PERM_LABELS[apps[app]])}`,
                            ).join(" · ")
                          : m(msg("Disabled"))}
                      </Text>
                      {agentUsage ? (
                        <Text className="text-xs text-foreground-muted">
                          {m(
                            msg`Calls: ${{ summary: OPENBOT_GOOGLE_APPS.map((app) => `${m(APP_LABELS[app])} ${agentUsage[app]}`).join(", ") }}`,
                          )}
                        </Text>
                      ) : null}
                    </View>
                    <Button
                      size="compact"
                      tone="secondary"
                      label={isExpanded ? m(msg("Done")) : m(msg("Edit"))}
                      onPress={() => setSelectedBotId(isExpanded ? null : bot.id)}
                    />
                  </View>
                  {isExpanded ? (
                    <View className="gap-2.5 pt-1">
                      <SettingsSwitchRow
                        label={m(msg("Enable Google Apps for bot"))}
                        value={enabled}
                        disabled={!canManage || busy}
                        onValueChange={(nextEnabled) =>
                          void updateAgentPolicy(
                            bot.id,
                            nextEnabled,
                            apps,
                            policy?.dailyLimit ?? null,
                            policy?.allowedAccountIds ?? [],
                          )
                        }
                      />
                      {OPENBOT_GOOGLE_APPS.map((app) => (
                        <View key={app} className="gap-1">
                          <Text className="text-xs text-foreground-muted">
                            {m(APP_LABELS[app])}
                          </Text>
                          <SegmentedControl
                            selected={apps[app]}
                            onSelect={(perm) => {
                              if (!canManage || busy) return;
                              void updateAgentPolicy(
                                bot.id,
                                true,
                                { ...apps, [app]: perm },
                                policy?.dailyLimit ?? null,
                                policy?.allowedAccountIds ?? [],
                              );
                            }}
                            options={PERMISSION_VALUES.map((perm) => ({
                              value: perm,
                              label: m(PERM_LABELS[perm]),
                            }))}
                          />
                        </View>
                      ))}
                      {policy && canManage ? (
                        <Button
                          size="compact"
                          tone="text"
                          disabled={busy}
                          label={m(msg("Remove bot policy"))}
                          onPress={() => void exec({ _tag: "removeAgentPolicy", agentId: bot.id })}
                        />
                      ) : null}
                    </View>
                  ) : null}
                </View>
              </Fragment>
            );
          })}
        </SettingsSection>
      ) : null}
    </View>
  );
}
