import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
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
import { msg } from "gt-i18n";
import { Text, TextInput, View } from "nitro-ui-renderer";
import { useState } from "react";

import { useMessages } from "../../i18n/messages.ts";
import { openUrl } from "../../platform/native.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { Button } from "../../ui/Button.tsx";
import { SegmentedControl } from "../../ui/SegmentedControl.tsx";
import { useTheme } from "../../ui/theme.ts";
import { confirm } from "../../ui/uikit.ts";
import { reportOpenBotFailure } from "./openbotHelpers.ts";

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
  const theme = useTheme();
  const snapshotResult = useAtomValue(
    serverEnvironment.openbotGoogleApps({ environmentId, input: {} }),
  );
  const canManage = useAtomValue(
    serverEnvironment.openbotGoogleAppsAction.permissionAtom(environmentId),
  );

  const [busy, setBusy] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [inputRev, setInputRev] = useState(0);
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
      <Text color={theme.secondary} fontSize={12}>
        {m(msg("Could not load Google Apps settings."))}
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
  const usage = snapshot.usage;
  const totalMonthlyCalls = OPENBOT_GOOGLE_APPS.reduce((sum, app) => sum + usage.calls[app], 0);

  const exec = async (input: OpenBotGoogleAppsAction) => {
    setBusy(true);
    const res = await runAtomCommand(appAtomRegistry, serverEnvironment.openbotGoogleAppsAction, {
      environmentId,
      input,
    }).finally(() => setBusy(false));
    if (res._tag !== "Success") {
      reportOpenBotFailure(m(msg("Google Apps")), res, m);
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
      accessToken: tokenAccess.trim(),
      ...(tokenRefresh.trim() ? { refreshToken: tokenRefresh.trim() } : {}),
      apps: [...oauthApps],
    });
    if (res) {
      setTokenEmail("");
      setTokenAccess("");
      setTokenRefresh("");
      setInputRev((rev) => rev + 1);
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
            {m(msg("Google Apps"))}
          </Text>
          <Text color={theme.secondary} fontSize={12}>
            {snapshot.accounts.length > 0
              ? m(
                  msg`${{ count: snapshot.accounts.length }} connected · ${{ used: usage.dailyUsed }}/${{ limit: usage.dailyLimit }} today`,
                )
              : m(msg("Gmail, Calendar, Drive, Docs, Sheets & Slides"))}
          </Text>
        </View>
        <Button
          compact
          tone="secondary"
          label={expanded ? m(msg("Hide")) : m(msg("Manage"))}
          onPress={() => setExpanded((prev) => !prev)}
        />
      </View>

      {snapshot.stopCard ? (
        <View
          layout={{ gap: 6, padding: 10 }}
          style={{ background: theme.dangerBackground, cornerRadius: 10 }}
        >
          <Text color={theme.danger} fontSize={12} fontWeight="semibold">
            {`${m(APP_LABELS[snapshot.stopCard.app])} · ${snapshot.stopCard.callsUsed}/${snapshot.stopCard.allowance}`}
          </Text>
          <Text color={theme.foreground} fontSize={12} numberOfLines={0}>
            {snapshot.stopCard.message}
          </Text>
          <Text color={theme.secondary} fontSize={11}>
            {m(msg`Resets ${{ date: new Date(snapshot.stopCard.resetsAt).toLocaleDateString() }}`)}
          </Text>
          {canManage ? (
            <Button
              compact
              tone="secondary"
              disabled={busy}
              label={m(msg("Reset usage"))}
              onPress={() => void exec({ _tag: "resetUsage" })}
            />
          ) : null}
        </View>
      ) : null}

      {expanded ? (
        <View layout={{ gap: 10, paddingTop: 4 }}>
          <View layout={{ gap: 4 }}>
            <Text color={theme.foreground} fontSize={13} fontWeight="medium">
              {m(msg`Today: ${{ used: usage.dailyUsed }} / ${{ limit: usage.dailyLimit }} calls`)}
            </Text>
            <Text color={theme.secondary} fontSize={12}>
              {m(
                msg`Month (${{ month: usage.month }}): ${{ total: totalMonthlyCalls }} calls (${{ free: usage.freeCalls }} free · ${{ paid: usage.paidCredits }} credits)`,
              )}
            </Text>
            <Text color={theme.secondary} fontSize={12} numberOfLines={0}>
              {OPENBOT_GOOGLE_APPS.map((app) => `${m(APP_LABELS[app])} ${usage.calls[app]}`).join(
                " · ",
              )}
            </Text>
            <Text color={theme.secondary} fontSize={12}>
              {usage.limitCredits === null
                ? m(msg("Monthly credit limit: Unlimited"))
                : m(msg`Monthly credit limit: ${{ limit: usage.limitCredits }}`)}
            </Text>
          </View>

          {canManage ? (
            <View layout={{ gap: 6 }}>
              <View layout={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                <View
                  layout={{
                    flex: 1,
                    paddingLeft: 10,
                    paddingRight: 10,
                    paddingTop: 4,
                    paddingBottom: 4,
                  }}
                  style={{ background: theme.screen, cornerRadius: 8 }}
                >
                  <TextInput
                    key={`ga-daily-${inputRev}`}
                    defaultValue={dailyLimitDraft}
                    placeholder={m(msg`Daily limit (${{ current: usage.dailyLimit }})`)}
                    onTextChanged={(e) => setDailyLimitDraft(e.text)}
                    layout={{ minHeight: 28 }}
                  />
                </View>
                <Button
                  compact
                  tone="secondary"
                  disabled={busy || parseIntInRange(dailyLimitDraft, 1, 100_000) === null}
                  label={m(msg("Set daily"))}
                  onPress={() => {
                    const dailyLimit = parseIntInRange(dailyLimitDraft, 1, 100_000);
                    if (dailyLimit === null) return;
                    void exec({ _tag: "setDailyLimit", dailyLimit }).then((ok) => {
                      if (ok) {
                        setDailyLimitDraft("");
                        setInputRev((rev) => rev + 1);
                      }
                    });
                  }}
                />
              </View>
              <View layout={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                <View
                  layout={{
                    flex: 1,
                    paddingLeft: 10,
                    paddingRight: 10,
                    paddingTop: 4,
                    paddingBottom: 4,
                  }}
                  style={{ background: theme.screen, cornerRadius: 8 }}
                >
                  <TextInput
                    key={`ga-cap-${inputRev}`}
                    defaultValue={creditLimitDraft}
                    placeholder={m(msg("Monthly credit limit (blank = unlimited)"))}
                    onTextChanged={(e) => setCreditLimitDraft(e.text)}
                    layout={{ minHeight: 28 }}
                  />
                </View>
                <Button
                  compact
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
                      if (ok) {
                        setCreditLimitDraft("");
                        setInputRev((rev) => rev + 1);
                      }
                    });
                  }}
                />
              </View>
              <Button
                compact
                tone="text"
                disabled={busy}
                label={m(msg("Reset usage counters"))}
                onPress={() =>
                  void confirm({
                    title: m(msg("Reset Google Apps usage?")),
                    message: m(msg("Clears daily and monthly counters and any active stop card.")),
                    confirmText: m(msg("Reset")),
                  }).then((ok) => {
                    if (ok) void exec({ _tag: "resetUsage" });
                  })
                }
              />
            </View>
          ) : null}

          <View layout={{ gap: 6 }}>
            <Text color={theme.secondary} fontSize={12} fontWeight="medium">
              {m(msg("Connected accounts"))}
            </Text>
            {snapshot.accounts.length === 0 ? (
              <Text color={theme.secondary} fontSize={12}>
                {m(msg("No Google accounts connected yet."))}
              </Text>
            ) : (
              snapshot.accounts.map((account) => (
                <View
                  key={account.id}
                  layout={{
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                    padding: 8,
                  }}
                  style={{ background: theme.screen, cornerRadius: 8 }}
                >
                  <View layout={{ flex: 1, gap: 2 }}>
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
                    <Button
                      compact
                      tone="danger"
                      disabled={busy}
                      label={m(msg("Disconnect"))}
                      onPress={() =>
                        void confirm({
                          title: m(msg("Disconnect Google account?")),
                          message: account.email,
                          confirmText: m(msg("Disconnect")),
                          destructive: true,
                        }).then((ok) => {
                          if (ok) void exec({ _tag: "disconnectAccount", accountId: account.id });
                        })
                      }
                    />
                  ) : null}
                </View>
              ))
            )}
          </View>

          {canManage ? (
            <View layout={{ gap: 8 }}>
              <Text color={theme.secondary} fontSize={12} fontWeight="medium">
                {m(msg("Connect Google account"))}
              </Text>
              <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                {OPENBOT_GOOGLE_APPS.map((app) => (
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
                  key={`ga-cid-${inputRev}`}
                  defaultValue={oauthClientId}
                  placeholder={snapshot.oauthConfig.clientId ?? m(msg("Google OAuth Client ID"))}
                  onTextChanged={(e) => setOauthClientId(e.text)}
                  layout={{ minHeight: 28 }}
                />
              </View>
              <View
                layout={{ paddingLeft: 10, paddingRight: 10, paddingTop: 4, paddingBottom: 4 }}
                style={{ background: theme.screen, cornerRadius: 8 }}
              >
                <TextInput
                  key={`ga-csec-${inputRev}`}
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
                  key={`ga-redir-${inputRev}`}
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
                  label={m(msg("Sign in with Google"))}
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
                      key={`ga-state-${inputRev}`}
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
                      key={`ga-code-${inputRev}`}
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
                    key={`ga-email-${inputRev}`}
                    defaultValue={tokenEmail}
                    placeholder={m(msg("Google account email"))}
                    onTextChanged={(e) => setTokenEmail(e.text)}
                    layout={{ minHeight: 28 }}
                  />
                </View>
                <View
                  layout={{ paddingLeft: 10, paddingRight: 10, paddingTop: 4, paddingBottom: 4 }}
                  style={{ background: theme.screen, cornerRadius: 8 }}
                >
                  <TextInput
                    key={`ga-at-${inputRev}`}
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
                    key={`ga-rt-${inputRev}`}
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

          {bots.length > 0 ? (
            <View layout={{ gap: 6 }}>
              <Text color={theme.secondary} fontSize={12} fontWeight="medium">
                {m(msg("Per-bot permissions"))}
              </Text>
              {bots.map((bot) => {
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
                const isBotExpanded = selectedBotId === bot.id;
                return (
                  <View
                    key={bot.id}
                    layout={{ gap: 6, padding: 8 }}
                    style={{ background: theme.screen, cornerRadius: 8 }}
                  >
                    <View
                      layout={{
                        flexDirection: "row",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 8,
                      }}
                    >
                      <View layout={{ flex: 1, gap: 2 }}>
                        <Text color={theme.foreground} fontSize={13} fontWeight="medium">
                          {bot.name}
                        </Text>
                        <Text color={theme.secondary} fontSize={11} numberOfLines={0}>
                          {enabled
                            ? OPENBOT_GOOGLE_APPS.map(
                                (app) => `${m(APP_LABELS[app])}: ${m(PERM_LABELS[apps[app]])}`,
                              ).join(" · ")
                            : m(msg("Disabled"))}
                        </Text>
                      </View>
                      <Button
                        compact
                        tone="secondary"
                        label={isBotExpanded ? m(msg("Done")) : m(msg("Edit"))}
                        onPress={() => setSelectedBotId(isBotExpanded ? null : bot.id)}
                      />
                    </View>
                    {isBotExpanded ? (
                      <View layout={{ gap: 8 }}>
                        <View
                          layout={{
                            flexDirection: "row",
                            alignItems: "center",
                            justifyContent: "space-between",
                          }}
                        >
                          <Text color={theme.foreground} fontSize={12}>
                            {m(msg("Enable Google Apps for bot"))}
                          </Text>
                          <Button
                            compact
                            tone={enabled ? "primary" : "secondary"}
                            disabled={!canManage || busy}
                            label={enabled ? m(msg("On")) : m(msg("Off"))}
                            onPress={() =>
                              void updateAgentPolicy(
                                bot.id,
                                !enabled,
                                apps,
                                policy?.dailyLimit ?? null,
                                policy?.allowedAccountIds ?? [],
                              )
                            }
                          />
                        </View>
                        {OPENBOT_GOOGLE_APPS.map((app) => (
                          <View key={app} layout={{ gap: 4 }}>
                            <Text color={theme.secondary} fontSize={11}>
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
                            compact
                            tone="text"
                            disabled={busy}
                            label={m(msg("Remove bot policy"))}
                            onPress={() =>
                              void exec({ _tag: "removeAgentPolicy", agentId: bot.id })
                            }
                          />
                        ) : null}
                      </View>
                    ) : null}
                  </View>
                );
              })}
            </View>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}
