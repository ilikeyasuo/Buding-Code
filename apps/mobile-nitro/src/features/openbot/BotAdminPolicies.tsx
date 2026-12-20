import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  AuthSettingsWriteScope,
  OPENBOT_ADMIN_POLICY_LIMITS,
  OPENBOT_MEMORY_REVIEW_INTERVALS,
  OPENBOT_SKILL_LEARNING_MODES,
  type EnvironmentId,
  type OpenBotAdminPoliciesAction,
  type OpenBotAgentPolicyOverrides,
  type OpenBotBot,
  type OpenBotChannelSummary,
  type OpenBotNotificationMode,
  type OpenBotServerAuditEntry,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { msg } from "gt-i18n";
import { Text, TextInput, View } from "nitro-ui-renderer";
import { useState } from "react";
import { useMessages } from "../../i18n/messages.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment, useEnvironmentScope } from "../../state/server.ts";
import { Button } from "../../ui/Button.tsx";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { SegmentedControl } from "../../ui/SegmentedControl.tsx";
import { useTheme } from "../../ui/theme.ts";
import { confirmAlert } from "../../ui/uikit.ts";
import { BotArchivedThreads } from "./BotArchivedThreads.tsx";
import {
  AgentRbacAndSafeModeSection,
  ApprovalAutomationSection,
} from "./BotPoliciesWave2Sections.tsx";
import { BotSafeModeBanner } from "./BotSafeModeBanner.tsx";
import { reportOpenBotFailure } from "./openbotHelpers.ts";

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
  const m = useMessages();
  return (
    <GroupedSection title={m(msg("Admin Policies"))}>
      <View layout={{ gap: 10, padding: 16 }}>
        <AdminPoliciesContent environmentId={environmentId} bots={bots} channels={channels} />
      </View>
    </GroupedSection>
  );
}

interface PoliciesDraft {
  readonly sharedPersonality: string;
  readonly sharedInstructions: string;
  readonly timezone: string;
  readonly maxTurnsPerRun: string;
  readonly maxAgents: string;
  readonly browsingMemoryEnabled: boolean;
  readonly showAcpNotes: boolean;
  readonly defaultLocale: string;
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
  const theme = useTheme();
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
  const canConfigureSettings = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const learning = useAtomValue(
    serverEnvironment.settingsValueAtom(environmentId),
    (s) => s?.openbotSkillLearning,
  );
  const memoryReviewInterval = useAtomValue(
    serverEnvironment.settingsValueAtom(environmentId),
    (s) => s?.openbotMemoryReviewInterval,
  );
  const commitCoAuthor = useAtomValue(
    serverEnvironment.settingsValueAtom(environmentId),
    (s) => s?.openbotCommitCoAuthor,
  );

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
      <Text color={theme.secondary} fontSize={13}>
        {m(msg("Could not load admin policies."))}
      </Text>
    );
  }
  if (!AsyncResult.isSuccess(snapshotResult)) {
    return (
      <Text color={theme.secondary} fontSize={13}>
        {m(msg("Loading…"))}
      </Text>
    );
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
    showAcpNotes: policies.showAcpNotes ?? false,
    defaultLocale: policies.defaultLocale ?? "",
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
      draft.showAcpNotes !== committed.showAcpNotes ||
      draft.defaultLocale !== committed.defaultLocale ||
      draft.notificationMode !== committed.notificationMode ||
      draft.notificationSound !== committed.notificationSound);

  const updateDraft = (patch: Partial<PoliciesDraft>) => {
    setDraft({ ...current, ...patch });
  };

  const dispatch = async (title: string, input: OpenBotAdminPoliciesAction) => {
    setBusy(true);
    const result = await runAtomCommand(
      appAtomRegistry,
      serverEnvironment.openbotAdminPoliciesAction,
      { environmentId, input },
    );
    setBusy(false);
    if (result._tag !== "Success") {
      reportOpenBotFailure(title, result, m);
      return null;
    }
    return result.value;
  };

  const handleSavePolicies = async () => {
    const trimmedTz = current.timezone.trim();
    const trimmedLocale = current.defaultLocale.trim();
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
        showAcpNotes: current.showAcpNotes,
        defaultLocale: trimmedLocale.length > 0 ? trimmedLocale : null,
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

  const handleClearAudit = async () => {
    const confirmed = await confirmAlert({
      title: m(msg("Clear audit log?")),
      message: m(msg("This removes all recorded server audit entries.")),
      confirmTitle: m(msg("Clear")),
      destructive: true,
    });
    if (!confirmed) return;
    const res = await dispatch(m(msg("Could not clear audit log")), { _tag: "clearAudit" });
    if (res) setLoadedAudit([]);
  };

  return (
    <View layout={{ gap: 12 }}>
      <BotSafeModeBanner environmentId={environmentId} />
      <ApprovalAutomationSection environmentId={environmentId} bots={bots} />
      <AgentRbacAndSafeModeSection environmentId={environmentId} bots={bots} />
      <View layout={{ gap: 8, padding: 10 }} style={{ background: theme.subtle, cornerRadius: 10 }}>
        <Text color={theme.foreground} fontSize={13} fontWeight="semibold">
          {m(msg("Host Admin Policies"))}
        </Text>

        <View layout={{ gap: 4 }}>
          <Text color={theme.secondary} fontSize={12}>
            {m(msg("Shared personality"))}
          </Text>
          <TextInput
            defaultValue={current.sharedPersonality}
            placeholder={m(msg("Tone and personality shared by all bots…"))}
            multiline
            onTextChanged={(event) => updateDraft({ sharedPersonality: event.text })}
            layout={{ minHeight: 56 }}
          />
        </View>

        <View layout={{ gap: 4 }}>
          <Text color={theme.secondary} fontSize={12}>
            {m(msg("Shared instructions"))}
          </Text>
          <TextInput
            defaultValue={current.sharedInstructions}
            placeholder={m(msg("Standing instructions applied to all bots…"))}
            multiline
            onTextChanged={(event) => updateDraft({ sharedInstructions: event.text })}
            layout={{ minHeight: 56 }}
          />
        </View>

        <View layout={{ gap: 4 }}>
          <Text color={theme.secondary} fontSize={12}>
            {`${m(msg("Timezone override"))} (${m(msg("host"))}: ${snapshot.systemTimezone})`}
          </Text>
          <TextInput
            defaultValue={current.timezone}
            placeholder={snapshot.systemTimezone}
            onTextChanged={(event) => updateDraft({ timezone: event.text })}
            layout={{ minHeight: 34 }}
          />
        </View>

        <View layout={{ flexDirection: "row", gap: 8 }}>
          <View layout={{ flex: 1, gap: 4 }}>
            <Text color={theme.secondary} fontSize={12}>
              {m(msg("Max turns / run"))}
            </Text>
            <TextInput
              defaultValue={current.maxTurnsPerRun}
              placeholder={m(msg("Default"))}
              onTextChanged={(event) => updateDraft({ maxTurnsPerRun: event.text })}
              layout={{ minHeight: 34 }}
            />
          </View>
          <View layout={{ flex: 1, gap: 4 }}>
            <Text color={theme.secondary} fontSize={12}>
              {m(msg("Max agents"))}
            </Text>
            <TextInput
              defaultValue={current.maxAgents}
              placeholder={m(msg("Unlimited"))}
              onTextChanged={(event) => updateDraft({ maxAgents: event.text })}
              layout={{ minHeight: 34 }}
            />
          </View>
        </View>

        <View
          layout={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}
        >
          <Text color={theme.foreground} fontSize={13}>
            {m(msg("Browsing memory enabled"))}
          </Text>
          <Button
            compact
            tone={current.browsingMemoryEnabled ? "primary" : "secondary"}
            disabled={!canManage || busy}
            label={current.browsingMemoryEnabled ? m(msg("On")) : m(msg("Off"))}
            onPress={() => updateDraft({ browsingMemoryEnabled: !current.browsingMemoryEnabled })}
          />
        </View>

        <View
          layout={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}
        >
          <Text color={theme.foreground} fontSize={13}>
            {m(msg("Show ACP notes"))}
          </Text>
          <Button
            compact
            tone={current.showAcpNotes ? "primary" : "secondary"}
            disabled={!canManage || busy}
            label={current.showAcpNotes ? m(msg("On")) : m(msg("Off"))}
            onPress={() => updateDraft({ showAcpNotes: !current.showAcpNotes })}
          />
        </View>

        <View layout={{ gap: 4 }}>
          <Text color={theme.secondary} fontSize={12}>
            {m(msg("Default locale (e.g. en, es, fr)"))}
          </Text>
          <TextInput
            defaultValue={current.defaultLocale}
            placeholder={m(msg("System default"))}
            onTextChanged={(event) => updateDraft({ defaultLocale: event.text })}
            layout={{ minHeight: 34 }}
          />
        </View>

        <View layout={{ gap: 6 }}>
          <Text color={theme.secondary} fontSize={12}>
            {m(msg("Notification defaults"))}
          </Text>
          <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
            {(["all", "mentions", "muted"] as const).map((mode) => (
              <Button
                key={mode}
                compact
                tone={current.notificationMode === mode ? "primary" : "secondary"}
                disabled={!canManage || busy}
                label={modeLabel(mode)}
                onPress={() => updateDraft({ notificationMode: mode })}
              />
            ))}
          </View>
          <View
            layout={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}
          >
            <Text color={theme.foreground} fontSize={13}>
              {m(msg("Notification sound"))}
            </Text>
            <Button
              compact
              tone={current.notificationSound ? "primary" : "secondary"}
              disabled={!canManage || busy}
              label={current.notificationSound ? m(msg("On")) : m(msg("Off"))}
              onPress={() => updateDraft({ notificationSound: !current.notificationSound })}
            />
          </View>
        </View>

        {canManage && dirty ? (
          <View layout={{ flexDirection: "row", gap: 8 }}>
            <Button
              compact
              tone="primary"
              disabled={busy}
              label={m(msg("Save policies"))}
              onPress={() => void handleSavePolicies()}
            />
            <Button
              compact
              tone="secondary"
              disabled={busy}
              label={m(msg("Reset"))}
              onPress={() => setDraft(null)}
            />
          </View>
        ) : null}
      </View>

      {canConfigureSettings &&
      (learning != null || memoryReviewInterval != null || commitCoAuthor != null) ? (
        <View
          layout={{ gap: 10, padding: 10 }}
          style={{ background: theme.subtle, cornerRadius: 10 }}
        >
          <Text color={theme.foreground} fontSize={13} fontWeight="semibold">
            {m(msg("Memory & learning defaults"))}
          </Text>
          {learning != null ? (
            <View layout={{ gap: 6 }}>
              <Text fontSize={13} color={theme.foreground} numberOfLines={0}>
                {m(msg("Skill learning"))}
              </Text>
              <Text fontSize={12} color={theme.secondary} numberOfLines={0}>
                {m(
                  msg("During memory reviews, bots can learn reusable skills from private chats."),
                )}
              </Text>
              <SegmentedControl
                selected={learning}
                onSelect={(value) =>
                  void runAtomCommand(appAtomRegistry, serverEnvironment.updateSettings, {
                    environmentId,
                    input: { patch: { openbotSkillLearning: value } },
                  })
                }
                options={OPENBOT_SKILL_LEARNING_MODES.map((value) => ({
                  value,
                  label:
                    value == "automatic"
                      ? m(msg("Automatic"))
                      : value == "ask"
                        ? m(msg("Ask first"))
                        : m(msg("Off")),
                }))}
              />
            </View>
          ) : null}
          {memoryReviewInterval != null ? (
            <View layout={{ gap: 6 }}>
              <Text fontSize={13} color={theme.foreground}>
                {m(msg("Memory review interval (turns)"))}
              </Text>
              <Text fontSize={12} color={theme.secondary} numberOfLines={0}>
                {m(
                  msg(
                    "Applies to all bots on this server. After three turns, an idle chat is also reviewed after 15 minutes.",
                  ),
                )}
              </Text>
              <SegmentedControl
                selected={memoryReviewInterval}
                onSelect={(value) =>
                  void runAtomCommand(appAtomRegistry, serverEnvironment.updateSettings, {
                    environmentId,
                    input: { patch: { openbotMemoryReviewInterval: value } },
                  })
                }
                options={OPENBOT_MEMORY_REVIEW_INTERVALS.map((value) => ({
                  value,
                  label: value == 0 ? m(msg("Off")) : String(value),
                }))}
              />
            </View>
          ) : null}
          {commitCoAuthor != null ? (
            <View layout={{ gap: 6 }}>
              <Text fontSize={13} color={theme.foreground}>
                {m(msg("Git commit co-author"))}
              </Text>
              <Text fontSize={12} color={theme.secondary} numberOfLines={0}>
                {m(msg("Add a Co-Authored-By trailer when bots commit changes on this server."))}
              </Text>
              <SegmentedControl
                selected={commitCoAuthor ? "on" : "off"}
                onSelect={(value) =>
                  void runAtomCommand(appAtomRegistry, serverEnvironment.updateSettings, {
                    environmentId,
                    input: { patch: { openbotCommitCoAuthor: value === "on" } },
                  })
                }
                options={[
                  { value: "on", label: m(msg("On")) },
                  { value: "off", label: m(msg("Off")) },
                ]}
              />
            </View>
          ) : null}
        </View>
      ) : null}

      <View layout={{ gap: 8, padding: 10 }} style={{ background: theme.subtle, cornerRadius: 10 }}>
        <Text color={theme.foreground} fontSize={13} fontWeight="semibold">
          {m(msg("Notification Exceptions"))}
        </Text>
        {exceptions.length === 0 ? (
          <Text color={theme.secondary} fontSize={12}>
            {m(msg("No notification exceptions."))}
          </Text>
        ) : (
          exceptions.map(([scopeKey, rule]) => (
            <View
              key={scopeKey}
              layout={{
                flexDirection: "row",
                justifyContent: "space-between",
                alignItems: "center",
                gap: 8,
              }}
            >
              <View layout={{ flex: 1, gap: 2 }}>
                <Text color={theme.foreground} fontSize={13} numberOfLines={1}>
                  {scopeKey}
                </Text>
                <Text color={theme.secondary} fontSize={12}>
                  {`${modeLabel(rule.mode)} · ${rule.sound ? m(msg("Sound on")) : m(msg("Sound off"))}`}
                </Text>
              </View>
              {canManage ? (
                <Button
                  compact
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
          <View layout={{ gap: 8 }}>
            <TextInput
              defaultValue={newScopeKey}
              placeholder={m(msg("Scope key (e.g. channel:id or agent:id)"))}
              onTextChanged={(event) => setNewScopeKey(event.text)}
              layout={{ minHeight: 34 }}
            />
            {scopeQuickPicks.length > 0 ? (
              <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                {scopeQuickPicks.slice(0, 8).map((item) => (
                  <Button
                    key={item.key}
                    compact
                    tone={newScopeKey === item.key ? "primary" : "secondary"}
                    label={item.label}
                    onPress={() => setNewScopeKey(item.key)}
                  />
                ))}
              </View>
            ) : null}
            <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
              {(["all", "mentions", "muted"] as const).map((mode) => (
                <Button
                  key={mode}
                  compact
                  tone={newScopeMode === mode ? "primary" : "secondary"}
                  label={modeLabel(mode)}
                  onPress={() => setNewScopeMode(mode)}
                />
              ))}
            </View>
            <View
              layout={{
                flexDirection: "row",
                justifyContent: "space-between",
                alignItems: "center",
              }}
            >
              <Text color={theme.foreground} fontSize={13}>
                {m(msg("Play sound"))}
              </Text>
              <Button
                compact
                tone={newScopeSound ? "primary" : "secondary"}
                label={newScopeSound ? m(msg("On")) : m(msg("Off"))}
                onPress={() => setNewScopeSound((prev) => !prev)}
              />
            </View>
            <Button
              compact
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

      <View layout={{ gap: 8, padding: 10 }} style={{ background: theme.subtle, cornerRadius: 10 }}>
        <Text color={theme.foreground} fontSize={13} fontWeight="semibold">
          {m(msg("Per-Agent Access Overrides"))}
        </Text>
        {agentRows.length === 0 ? (
          <Text color={theme.secondary} fontSize={12}>
            {m(msg("No bots configured."))}
          </Text>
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
              <View key={agent.id} layout={{ gap: 6, paddingTop: 6 }}>
                <View
                  layout={{
                    flexDirection: "row",
                    justifyContent: "space-between",
                    alignItems: "center",
                    gap: 8,
                  }}
                >
                  <Text
                    color={theme.foreground}
                    fontSize={13}
                    fontWeight="medium"
                    numberOfLines={1}
                  >
                    {agent.name}
                  </Text>
                  <View layout={{ flexDirection: "row", gap: 6 }}>
                    <Button
                      compact
                      tone="secondary"
                      label={isExpanded ? m(msg("Hide runtime")) : m(msg("Runtime"))}
                      onPress={() => setExpandedAgentId(isExpanded ? null : agent.id)}
                    />
                    {canManage && overrides ? (
                      <Button
                        compact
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

                <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                  <Button
                    compact
                    tone={computerUse === "inherit" ? "secondary" : "primary"}
                    disabled={!canManage || busy}
                    label={`${m(msg("Computer Use"))}: ${triStateLabel(computerUse)}`}
                    onPress={() => cycleOverride("allowComputerUse", computerUse)}
                  />
                  <Button
                    compact
                    tone={newChat === "inherit" ? "secondary" : "primary"}
                    disabled={!canManage || busy}
                    label={`${m(msg("New Chat"))}: ${triStateLabel(newChat)}`}
                    onPress={() => cycleOverride("allowNewChat", newChat)}
                  />
                  <Button
                    compact
                    tone={extMessaging === "inherit" ? "secondary" : "primary"}
                    disabled={!canManage || busy}
                    label={`${m(msg("External Messaging"))}: ${triStateLabel(extMessaging)}`}
                    onPress={() => cycleOverride("allowExternalMessaging", extMessaging)}
                  />
                </View>

                {isExpanded ? (
                  <View layout={{ gap: 6, paddingTop: 4 }}>
                    <Text fontSize={11} color={theme.secondary}>
                      {m(msg("Browser profile"))}
                    </Text>
                    <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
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
                          compact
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
                      defaultValue={metaDraft.voiceId}
                      placeholder={m(msg("Voice ID (inherit default)"))}
                      onTextChanged={(event) =>
                        setAgentMetaDrafts((prev) => ({
                          ...prev,
                          [agent.id]: { ...metaDraft, voiceId: event.text },
                        }))
                      }
                      layout={{ minHeight: 34 }}
                    />
                    <TextInput
                      defaultValue={metaDraft.accentColor}
                      placeholder={m(msg("Accent color (e.g. #2563eb)"))}
                      onTextChanged={(event) =>
                        setAgentMetaDrafts((prev) => ({
                          ...prev,
                          [agent.id]: { ...metaDraft, accentColor: event.text },
                        }))
                      }
                      layout={{ minHeight: 34 }}
                    />
                    {canManage ? (
                      <Button
                        compact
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

      <BotArchivedThreads environmentId={environmentId} bots={bots} embedded />

      <View layout={{ gap: 8, padding: 10 }} style={{ background: theme.subtle, cornerRadius: 10 }}>
        <View
          layout={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}
        >
          <Text color={theme.foreground} fontSize={13} fontWeight="semibold">
            {`${m(msg("Server Audit Log"))} (${snapshot.auditCount})`}
          </Text>
          <View layout={{ flexDirection: "row", gap: 6 }}>
            <Button
              compact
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
                compact
                tone="danger"
                disabled={busy}
                label={m(msg("Clear"))}
                onPress={() => void handleClearAudit()}
              />
            ) : null}
          </View>
        </View>
        <TextInput
          defaultValue={auditSearch}
          placeholder={m(msg("Filter audit entries…"))}
          onTextChanged={(event) => setAuditSearch(event.text)}
          layout={{ minHeight: 34 }}
        />
        {visibleAudit.length === 0 ? (
          <Text color={theme.secondary} fontSize={12}>
            {m(msg("No audit entries."))}
          </Text>
        ) : (
          visibleAudit.slice(0, 40).map((entry) => (
            <View key={entry.id} layout={{ gap: 2, paddingTop: 4 }}>
              <View
                layout={{
                  flexDirection: "row",
                  justifyContent: "space-between",
                  alignItems: "center",
                  gap: 8,
                }}
              >
                <Text color={theme.foreground} fontSize={12} fontWeight="medium" numberOfLines={1}>
                  {`${entry.action} · ${entry.target}`}
                </Text>
                <Text
                  color={entry.outcome === "succeeded" ? theme.done : theme.danger}
                  fontSize={11}
                >
                  {entry.outcome}
                </Text>
              </View>
              {entry.summary.length > 0 ? (
                <Text color={theme.secondary} fontSize={12}>
                  {entry.summary}
                </Text>
              ) : null}
              <Text color={theme.tertiary} fontSize={11}>
                {`${entry.actor} · ${formatAuditTime(entry.at)}`}
              </Text>
            </View>
          ))
        )}
      </View>
    </View>
  );
}
