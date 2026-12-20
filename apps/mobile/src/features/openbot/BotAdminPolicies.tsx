import { useAtomValue } from "@effect/atom-react";
import {
  OPENBOT_ADMIN_POLICY_LIMITS,
  type EnvironmentId,
  type OpenBotAdminPoliciesAction,
  type OpenBotAgentPolicyOverrides,
  type OpenBotBot,
  type OpenBotChannelSummary,
  type OpenBotNotificationMode,
  type OpenBotServerAuditEntry,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { msg, useMessages } from "gt-react-native";
import { useState } from "react";
import { Switch, TextInput, View } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSection } from "../settings/components/SettingsSection";
import { reportOpenBotFailure } from "./openbotHelpers";

type TriStateOverride = "inherit" | "allow" | "deny";

function booleanToTriState(value: boolean | undefined): TriStateOverride {
  if (value === true) return "allow";
  if (value === false) return "deny";
  return "inherit";
}

function nextTriState(current: TriStateOverride): TriStateOverride {
  if (current === "inherit") return "allow";
  if (current === "allow") return "deny";
  return "inherit";
}

function triStateToBoolean(value: TriStateOverride): boolean | undefined {
  if (value === "allow") return true;
  if (value === "deny") return false;
  return undefined;
}

function cleanAgentOverrides(
  overrides: OpenBotAgentPolicyOverrides,
): OpenBotAgentPolicyOverrides | null {
  const cleaned: OpenBotAgentPolicyOverrides = {
    ...(overrides.allowComputerUse !== undefined
      ? { allowComputerUse: overrides.allowComputerUse }
      : {}),
    ...(overrides.allowNewChat !== undefined ? { allowNewChat: overrides.allowNewChat } : {}),
    ...(overrides.allowExternalMessaging !== undefined
      ? { allowExternalMessaging: overrides.allowExternalMessaging }
      : {}),
    ...(overrides.browserProfileId !== undefined && overrides.browserProfileId !== null
      ? { browserProfileId: overrides.browserProfileId }
      : {}),
    ...(overrides.voiceId !== undefined && overrides.voiceId !== null
      ? { voiceId: overrides.voiceId }
      : {}),
    ...(overrides.accentColor !== undefined && overrides.accentColor !== null
      ? { accentColor: overrides.accentColor }
      : {}),
  };
  return Object.keys(cleaned).length > 0 ? cleaned : null;
}

function parseBoundedInt(raw: string, min: number, max: number): number | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isFinite(parsed)) return null;
  return Math.min(max, Math.max(min, parsed));
}

function formatAuditTime(raw: string): string {
  const parsed = Date.parse(raw);
  if (Number.isNaN(parsed)) return raw;
  return new Date(parsed).toLocaleString();
}

export function BotAdminPolicies({
  environmentId,
  bots,
  channels,
}: {
  readonly environmentId: EnvironmentId;
  readonly bots: readonly OpenBotBot[];
  readonly channels: readonly OpenBotChannelSummary[];
}) {
  const [open, setOpen] = useState(false);
  const m = useMessages();
  return (
    <SettingsSection title={m(msg("Admin Policies"))}>
      <View className="gap-3 px-4 py-3">
        <Button
          size="compact"
          tone="secondary"
          label={open ? m(msg("Collapse")) : m(msg("Open"))}
          onPress={() => setOpen(!open)}
        />
        {open ? (
          <AdminPoliciesContent environmentId={environmentId} bots={bots} channels={channels} />
        ) : null}
      </View>
    </SettingsSection>
  );
}

interface PoliciesDraft {
  readonly sharedPersonality: string;
  readonly sharedInstructions: string;
  readonly timezone: string;
  readonly maxTurnsPerRun: string;
  readonly maxAgents: string;
  readonly browsingMemoryEnabled: boolean;
  readonly notificationMode: OpenBotNotificationMode;
  readonly notificationSound: boolean;
}

function AdminPoliciesContent({
  environmentId,
  bots,
  channels,
}: {
  readonly environmentId: EnvironmentId;
  readonly bots: readonly OpenBotBot[];
  readonly channels: readonly OpenBotChannelSummary[];
}) {
  const m = useMessages();
  const snapshotResult = useAtomValue(
    serverEnvironment.openbotAdminPolicies({ environmentId, input: {} }),
  );
  const browserProfiles =
    AsyncResult.getOrElse(
      useAtomValue(serverEnvironment.openbotBrowserProfiles({ environmentId, input: {} })),
      () => null,
    )?.profiles ?? [];
  const canManage = useAtomValue(
    serverEnvironment.openbotAdminPoliciesAction.permissionAtom(environmentId),
  );
  const runAction = useAtomCommand(serverEnvironment.openbotAdminPoliciesAction, {
    reportFailure: false,
  });

  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState<PoliciesDraft | null>(null);
  const [newScopeKey, setNewScopeKey] = useState("");
  const [newScopeMode, setNewScopeMode] = useState<OpenBotNotificationMode>("mentions");
  const [newScopeSound, setNewScopeSound] = useState(true);
  const [expandedAgentId, setExpandedAgentId] = useState<string | null>(null);
  const [agentMetaDrafts, setAgentMetaDrafts] = useState<
    Record<string, { browserProfileId: string; voiceId: string; accentColor: string }>
  >({});
  const [auditSearch, setAuditSearch] = useState("");
  const [loadedAudit, setLoadedAudit] = useState<readonly OpenBotServerAuditEntry[] | null>(null);

  if (AsyncResult.isFailure(snapshotResult)) {
    return (
      <Text className="text-xs text-foreground-muted">
        {m(msg("Could not load admin policies."))}
      </Text>
    );
  }
  if (!AsyncResult.isSuccess(snapshotResult)) {
    return <Text className="text-xs text-foreground-muted">{m(msg("Loading…"))}</Text>;
  }

  const snapshot = snapshotResult.value;
  const policies = snapshot.policies;
  const committed: PoliciesDraft = {
    sharedPersonality: policies.sharedPersonality,
    sharedInstructions: policies.sharedInstructions,
    timezone: policies.timezone ?? "",
    maxTurnsPerRun: policies.maxTurnsPerRun === null ? "" : String(policies.maxTurnsPerRun),
    maxAgents: policies.maxAgents === null ? "" : String(policies.maxAgents),
    browsingMemoryEnabled: policies.browsingMemoryEnabled,
    notificationMode: policies.notificationDefaults.mode,
    notificationSound: policies.notificationDefaults.sound,
  };
  const current = draft ?? committed;
  const dirty =
    draft !== null &&
    (draft.sharedPersonality !== committed.sharedPersonality ||
      draft.sharedInstructions !== committed.sharedInstructions ||
      draft.timezone !== committed.timezone ||
      draft.maxTurnsPerRun !== committed.maxTurnsPerRun ||
      draft.maxAgents !== committed.maxAgents ||
      draft.browsingMemoryEnabled !== committed.browsingMemoryEnabled ||
      draft.notificationMode !== committed.notificationMode ||
      draft.notificationSound !== committed.notificationSound);

  const updateDraft = (patch: Partial<PoliciesDraft>) => {
    setDraft({ ...current, ...patch });
  };

  const dispatch = async (title: string, input: OpenBotAdminPoliciesAction) => {
    setBusy(true);
    const result = await runAction({ environmentId, input });
    setBusy(false);
    if (result._tag !== "Success") {
      reportOpenBotFailure(title, result);
      return null;
    }
    return result.value;
  };

  const handleSavePolicies = async () => {
    const trimmedTz = current.timezone.trim();
    const res = await dispatch(m(msg("Could not save admin policies")), {
      _tag: "updatePolicies",
      patch: {
        sharedPersonality: current.sharedPersonality,
        sharedInstructions: current.sharedInstructions,
        timezone: trimmedTz.length > 0 ? trimmedTz : null,
        maxTurnsPerRun: parseBoundedInt(
          current.maxTurnsPerRun,
          1,
          OPENBOT_ADMIN_POLICY_LIMITS.maxTurnsPerRun,
        ),
        maxAgents: parseBoundedInt(current.maxAgents, 1, OPENBOT_ADMIN_POLICY_LIMITS.maxAgents),
        browsingMemoryEnabled: current.browsingMemoryEnabled,
        notificationDefaults: {
          mode: current.notificationMode,
          sound: current.notificationSound,
        },
      },
    });
    if (res) setDraft(null);
  };

  const modeLabel = (mode: OpenBotNotificationMode) => {
    switch (mode) {
      case "all":
        return m(msg("All"));
      case "mentions":
        return m(msg("Mentions"));
      case "muted":
        return m(msg("Muted"));
    }
  };

  const triStateLabel = (value: TriStateOverride) => {
    switch (value) {
      case "allow":
        return m(msg("Allow"));
      case "deny":
        return m(msg("Deny"));
      case "inherit":
        return m(msg("Inherit"));
    }
  };

  const exceptions = Object.entries(policies.notificationExceptions);
  const scopeQuickPicks: ReadonlyArray<{ readonly key: string; readonly label: string }> = [
    ...channels.map((channel) => ({ key: `channel:${channel.id}`, label: `#${channel.name}` })),
    ...bots.map((bot) => ({ key: `agent:${bot.id}`, label: bot.name })),
  ];

  const agentRows: ReadonlyArray<{ readonly id: string; readonly name: string }> = [
    ...bots.map((bot) => ({ id: bot.id, name: bot.name })),
    ...Object.keys(policies.agentAccessMatrix)
      .filter((id) => !bots.some((bot) => bot.id === id))
      .map((id) => ({ id, name: id })),
  ];

  const auditEntries = loadedAudit ?? snapshot.recentAudit;
  const normalizedAuditSearch = auditSearch.trim().toLowerCase();
  const visibleAudit = auditEntries.filter((entry) => {
    if (!normalizedAuditSearch) return true;
    return `${entry.actor} ${entry.action} ${entry.target} ${entry.summary} ${entry.outcome}`
      .toLowerCase()
      .includes(normalizedAuditSearch);
  });

  const handleClearAudit = () => {
    Dialog.confirm({
      title: m(msg("Clear audit log?")),
      message: m(msg("This removes all recorded server audit entries.")),
      confirmText: m(msg("Clear")),
      destructive: true,
      onConfirm: () => {
        void dispatch(m(msg("Could not clear audit log")), { _tag: "clearAudit" }).then((res) => {
          if (res) setLoadedAudit([]);
        });
      },
    });
  };

  return (
    <View className="gap-4">
      <View className="gap-2.5 rounded-lg border border-border/60 p-3">
        <Text className="text-xs font-semibold text-foreground">
          {m(msg("Host Admin Policies"))}
        </Text>

        <View className="gap-1">
          <Text className="text-xs text-foreground-muted">{m(msg("Shared personality"))}</Text>
          <TextInput
            value={current.sharedPersonality}
            onChangeText={(sharedPersonality) => updateDraft({ sharedPersonality })}
            placeholder={m(msg("Tone and personality shared by all bots…"))}
            multiline
            editable={canManage && !busy}
            className="min-h-16 rounded-lg border border-border px-3 py-2 text-sm text-foreground"
          />
        </View>

        <View className="gap-1">
          <Text className="text-xs text-foreground-muted">{m(msg("Shared instructions"))}</Text>
          <TextInput
            value={current.sharedInstructions}
            onChangeText={(sharedInstructions) => updateDraft({ sharedInstructions })}
            placeholder={m(msg("Standing instructions applied to all bots…"))}
            multiline
            editable={canManage && !busy}
            className="min-h-16 rounded-lg border border-border px-3 py-2 text-sm text-foreground"
          />
        </View>

        <View className="gap-1">
          <Text className="text-xs text-foreground-muted">
            {`${m(msg("Timezone override"))} (${m(msg("host"))}: ${snapshot.systemTimezone})`}
          </Text>
          <TextInput
            value={current.timezone}
            onChangeText={(timezone) => updateDraft({ timezone })}
            placeholder={snapshot.systemTimezone}
            autoCapitalize="none"
            autoCorrect={false}
            editable={canManage && !busy}
            className="rounded-lg border border-border px-3 py-2 text-sm text-foreground"
          />
        </View>

        <View className="flex-row gap-2">
          <View className="flex-1 gap-1">
            <Text className="text-xs text-foreground-muted">{m(msg("Max turns / run"))}</Text>
            <TextInput
              value={current.maxTurnsPerRun}
              onChangeText={(maxTurnsPerRun) => updateDraft({ maxTurnsPerRun })}
              placeholder={m(msg("Default"))}
              keyboardType="number-pad"
              editable={canManage && !busy}
              className="rounded-lg border border-border px-3 py-2 text-sm text-foreground"
            />
          </View>
          <View className="flex-1 gap-1">
            <Text className="text-xs text-foreground-muted">{m(msg("Max agents"))}</Text>
            <TextInput
              value={current.maxAgents}
              onChangeText={(maxAgents) => updateDraft({ maxAgents })}
              placeholder={m(msg("Unlimited"))}
              keyboardType="number-pad"
              editable={canManage && !busy}
              className="rounded-lg border border-border px-3 py-2 text-sm text-foreground"
            />
          </View>
        </View>

        <View className="flex-row items-center justify-between">
          <Text className="text-xs text-foreground">{m(msg("Browsing memory enabled"))}</Text>
          <Switch
            value={current.browsingMemoryEnabled}
            disabled={!canManage || busy}
            onValueChange={(browsingMemoryEnabled) => updateDraft({ browsingMemoryEnabled })}
          />
        </View>

        <View className="gap-1.5">
          <Text className="text-xs text-foreground-muted">{m(msg("Notification defaults"))}</Text>
          <View className="flex-row flex-wrap gap-1.5">
            {(["all", "mentions", "muted"] as const).map((mode) => (
              <Button
                key={mode}
                size="compact"
                tone={current.notificationMode === mode ? "primary" : "secondary"}
                disabled={!canManage || busy}
                label={modeLabel(mode)}
                onPress={() => updateDraft({ notificationMode: mode })}
              />
            ))}
          </View>
          <View className="flex-row items-center justify-between">
            <Text className="text-xs text-foreground">{m(msg("Notification sound"))}</Text>
            <Switch
              value={current.notificationSound}
              disabled={!canManage || busy}
              onValueChange={(notificationSound) => updateDraft({ notificationSound })}
            />
          </View>
        </View>

        {canManage && dirty ? (
          <View className="flex-row gap-2 pt-1">
            <Button
              size="compact"
              tone="primary"
              disabled={busy}
              label={m(msg("Save policies"))}
              onPress={() => void handleSavePolicies()}
            />
            <Button
              size="compact"
              tone="secondary"
              disabled={busy}
              label={m(msg("Reset"))}
              onPress={() => setDraft(null)}
            />
          </View>
        ) : null}
      </View>

      <View className="gap-2 rounded-lg border border-border/60 p-3">
        <Text className="text-xs font-semibold text-foreground">
          {m(msg("Notification Exceptions"))}
        </Text>
        {exceptions.length === 0 ? (
          <Text className="text-xs text-foreground-muted">
            {m(msg("No notification exceptions."))}
          </Text>
        ) : (
          exceptions.map(([scopeKey, rule]) => (
            <View
              key={scopeKey}
              className="flex-row items-center justify-between gap-2 rounded-md border border-border/50 px-2.5 py-2"
            >
              <View className="min-w-0 flex-1">
                <Text className="text-xs font-medium text-foreground" numberOfLines={1}>
                  {scopeKey}
                </Text>
                <Text className="text-xs text-foreground-muted">
                  {`${modeLabel(rule.mode)} · ${rule.sound ? m(msg("Sound on")) : m(msg("Sound off"))}`}
                </Text>
              </View>
              {canManage ? (
                <Button
                  size="compact"
                  tone="danger"
                  disabled={busy}
                  label={m(msg("Remove"))}
                  onPress={() => {
                    void dispatch(m(msg("Could not remove exception")), {
                      _tag: "removeNotificationException",
                      scopeKey,
                    });
                  }}
                />
              ) : null}
            </View>
          ))
        )}

        {canManage ? (
          <View className="gap-2 border-t border-border/50 pt-2">
            <TextInput
              value={newScopeKey}
              onChangeText={setNewScopeKey}
              placeholder={m(msg("Scope key (e.g. channel:id or agent:id)"))}
              autoCapitalize="none"
              autoCorrect={false}
              className="rounded-lg border border-border px-3 py-2 text-sm text-foreground"
            />
            {scopeQuickPicks.length > 0 ? (
              <View className="flex-row flex-wrap gap-1.5">
                {scopeQuickPicks.slice(0, 8).map((item) => (
                  <Button
                    key={item.key}
                    size="compact"
                    tone={newScopeKey === item.key ? "primary" : "secondary"}
                    label={item.label}
                    onPress={() => setNewScopeKey(item.key)}
                  />
                ))}
              </View>
            ) : null}
            <View className="flex-row flex-wrap gap-1.5">
              {(["all", "mentions", "muted"] as const).map((mode) => (
                <Button
                  key={mode}
                  size="compact"
                  tone={newScopeMode === mode ? "primary" : "secondary"}
                  label={modeLabel(mode)}
                  onPress={() => setNewScopeMode(mode)}
                />
              ))}
            </View>
            <View className="flex-row items-center justify-between">
              <Text className="text-xs text-foreground">{m(msg("Play sound"))}</Text>
              <Switch value={newScopeSound} onValueChange={setNewScopeSound} />
            </View>
            <Button
              size="compact"
              tone="primary"
              disabled={busy || newScopeKey.trim().length === 0}
              label={m(msg("Save exception"))}
              onPress={() => {
                const scopeKey = newScopeKey.trim();
                if (!scopeKey) return;
                void dispatch(m(msg("Could not save exception")), {
                  _tag: "setNotificationException",
                  scopeKey,
                  rule: { mode: newScopeMode, sound: newScopeSound },
                }).then((res) => {
                  if (res) setNewScopeKey("");
                });
              }}
            />
          </View>
        ) : null}
      </View>

      <View className="gap-2 rounded-lg border border-border/60 p-3">
        <Text className="text-xs font-semibold text-foreground">
          {m(msg("Per-Agent Access Overrides"))}
        </Text>
        {agentRows.length === 0 ? (
          <Text className="text-xs text-foreground-muted">{m(msg("No bots configured."))}</Text>
        ) : (
          agentRows.map((agent) => {
            const overrides = policies.agentAccessMatrix[agent.id];
            const computerUse = booleanToTriState(overrides?.allowComputerUse);
            const newChat = booleanToTriState(overrides?.allowNewChat);
            const extMessaging = booleanToTriState(overrides?.allowExternalMessaging);
            const isExpanded = expandedAgentId === agent.id;
            const metaDraft = agentMetaDrafts[agent.id] ?? {
              browserProfileId: overrides?.browserProfileId ?? "",
              voiceId: overrides?.voiceId ?? "",
              accentColor: overrides?.accentColor ?? "",
            };

            const cycleOverride = (
              field: "allowComputerUse" | "allowNewChat" | "allowExternalMessaging",
              currentTri: TriStateOverride,
            ) => {
              const nextBool = triStateToBoolean(nextTriState(currentTri));
              const merged: OpenBotAgentPolicyOverrides = {
                ...overrides,
                ...(nextBool === undefined ? { [field]: undefined } : { [field]: nextBool }),
              };
              void dispatch(m(msg("Could not update agent overrides")), {
                _tag: "setAgentOverrides",
                agentId: agent.id,
                overrides: cleanAgentOverrides(merged),
              });
            };

            return (
              <View key={agent.id} className="gap-2 rounded-md border border-border/50 p-2.5">
                <View className="flex-row items-center justify-between gap-2">
                  <Text
                    className="min-w-0 flex-1 text-xs font-medium text-foreground"
                    numberOfLines={1}
                  >
                    {agent.name}
                  </Text>
                  <View className="flex-row gap-1.5">
                    <Button
                      size="compact"
                      tone="secondary"
                      label={isExpanded ? m(msg("Hide runtime")) : m(msg("Runtime"))}
                      onPress={() => setExpandedAgentId(isExpanded ? null : agent.id)}
                    />
                    {canManage && overrides ? (
                      <Button
                        size="compact"
                        tone="secondary"
                        disabled={busy}
                        label={m(msg("Reset"))}
                        onPress={() => {
                          void dispatch(m(msg("Could not reset overrides")), {
                            _tag: "setAgentOverrides",
                            agentId: agent.id,
                            overrides: null,
                          });
                        }}
                      />
                    ) : null}
                  </View>
                </View>

                <View className="flex-row flex-wrap gap-1.5">
                  <Button
                    size="compact"
                    tone={computerUse === "inherit" ? "secondary" : "primary"}
                    disabled={!canManage || busy}
                    label={`${m(msg("Computer Use"))}: ${triStateLabel(computerUse)}`}
                    onPress={() => cycleOverride("allowComputerUse", computerUse)}
                  />
                  <Button
                    size="compact"
                    tone={newChat === "inherit" ? "secondary" : "primary"}
                    disabled={!canManage || busy}
                    label={`${m(msg("New Chat"))}: ${triStateLabel(newChat)}`}
                    onPress={() => cycleOverride("allowNewChat", newChat)}
                  />
                  <Button
                    size="compact"
                    tone={extMessaging === "inherit" ? "secondary" : "primary"}
                    disabled={!canManage || busy}
                    label={`${m(msg("External Messaging"))}: ${triStateLabel(extMessaging)}`}
                    onPress={() => cycleOverride("allowExternalMessaging", extMessaging)}
                  />
                </View>

                {isExpanded ? (
                  <View className="gap-2 border-t border-border/50 pt-2">
                    <Text className="text-[11px] text-foreground-muted">
                      {m(msg("Browser profile"))}
                    </Text>
                    <View className="flex-row flex-wrap gap-1.5">
                      {[
                        { value: "", label: m(msg("Inherit default")) },
                        { value: "shared", label: m(msg("Shared")) },
                        { value: "agent", label: m(msg("Dedicated per bot")) },
                        ...browserProfiles.map((profile) => ({
                          value: profile.id,
                          label: profile.name,
                        })),
                      ].map((option) => (
                        <Button
                          key={option.value || "__inherit"}
                          size="compact"
                          tone={
                            metaDraft.browserProfileId === option.value ? "primary" : "secondary"
                          }
                          disabled={!canManage || busy}
                          label={option.label}
                          onPress={() =>
                            setAgentMetaDrafts((prev) => ({
                              ...prev,
                              [agent.id]: { ...metaDraft, browserProfileId: option.value },
                            }))
                          }
                        />
                      ))}
                    </View>
                    <TextInput
                      value={metaDraft.voiceId}
                      onChangeText={(voiceId) =>
                        setAgentMetaDrafts((prev) => ({
                          ...prev,
                          [agent.id]: { ...metaDraft, voiceId },
                        }))
                      }
                      placeholder={m(msg("Voice ID (inherit default)"))}
                      autoCapitalize="none"
                      autoCorrect={false}
                      editable={canManage && !busy}
                      className="rounded-lg border border-border px-3 py-1.5 text-xs text-foreground"
                    />
                    <TextInput
                      value={metaDraft.accentColor}
                      onChangeText={(accentColor) =>
                        setAgentMetaDrafts((prev) => ({
                          ...prev,
                          [agent.id]: { ...metaDraft, accentColor },
                        }))
                      }
                      placeholder={m(msg("Accent color (e.g. #2563eb)"))}
                      autoCapitalize="none"
                      autoCorrect={false}
                      editable={canManage && !busy}
                      className="rounded-lg border border-border px-3 py-1.5 text-xs text-foreground"
                    />
                    {canManage ? (
                      <Button
                        size="compact"
                        tone="primary"
                        disabled={busy}
                        label={m(msg("Save runtime overrides"))}
                        onPress={() => {
                          const merged: OpenBotAgentPolicyOverrides = {
                            ...overrides,
                            browserProfileId: metaDraft.browserProfileId.trim() || null,
                            voiceId: metaDraft.voiceId.trim() || null,
                            accentColor: metaDraft.accentColor.trim() || null,
                          };
                          void dispatch(m(msg("Could not update runtime overrides")), {
                            _tag: "setAgentOverrides",
                            agentId: agent.id,
                            overrides: cleanAgentOverrides(merged),
                          });
                        }}
                      />
                    ) : null}
                  </View>
                ) : null}
              </View>
            );
          })
        )}
      </View>

      <View className="gap-2 rounded-lg border border-border/60 p-3">
        <View className="flex-row items-center justify-between gap-2">
          <Text className="text-xs font-semibold text-foreground">
            {`${m(msg("Server Audit Log"))} (${snapshot.auditCount})`}
          </Text>
          <View className="flex-row gap-1.5">
            <Button
              size="compact"
              tone="secondary"
              disabled={busy}
              label={m(msg("Refresh"))}
              onPress={() => {
                void dispatch(m(msg("Could not load audit log")), {
                  _tag: "listAudit",
                  limit: 100,
                }).then((res) => {
                  if (res?._tag === "audit") setLoadedAudit(res.entries);
                });
              }}
            />
            {canManage ? (
              <Button
                size="compact"
                tone="danger"
                disabled={busy}
                label={m(msg("Clear"))}
                onPress={handleClearAudit}
              />
            ) : null}
          </View>
        </View>
        <TextInput
          value={auditSearch}
          onChangeText={setAuditSearch}
          placeholder={m(msg("Filter audit entries…"))}
          autoCapitalize="none"
          autoCorrect={false}
          className="rounded-lg border border-border px-3 py-1.5 text-xs text-foreground"
        />
        {visibleAudit.length === 0 ? (
          <Text className="text-xs text-foreground-muted">{m(msg("No audit entries."))}</Text>
        ) : (
          visibleAudit.slice(0, 40).map((entry) => (
            <View key={entry.id} className="gap-0.5 rounded-md border border-border/50 px-2.5 py-2">
              <View className="flex-row items-center justify-between gap-2">
                <Text
                  className="min-w-0 flex-1 text-xs font-medium text-foreground"
                  numberOfLines={1}
                >
                  {`${entry.action} · ${entry.target}`}
                </Text>
                <Text
                  className={
                    entry.outcome === "succeeded"
                      ? "text-xs text-foreground-muted"
                      : "text-xs font-medium text-danger"
                  }
                >
                  {entry.outcome}
                </Text>
              </View>
              {entry.summary.length > 0 ? (
                <Text className="text-xs text-foreground-muted">{entry.summary}</Text>
              ) : null}
              <Text className="text-xs text-foreground-muted">
                {`${entry.actor} · ${formatAuditTime(entry.at)}`}
              </Text>
            </View>
          ))
        )}
      </View>
    </View>
  );
}
