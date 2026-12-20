import { useAtomValue } from "@effect/atom-react";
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
import { msg, useMessages } from "gt-react-native";
import { Fragment, useState } from "react";
import { Pressable, TextInput, View } from "react-native";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { ListRow } from "../../components/ui/ListRow";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { useHardwareBack } from "../../lib/backHandler";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSection } from "../settings/components/SettingsSection";
import { SettingsSwitchRow } from "../settings/components/SettingsSwitchRow";
import { BotArchivedThreads } from "./BotArchivedThreads";
import {
  AgentRbacAccessView,
  ApprovalAutomationView,
  ServerSafeModeView,
} from "./BotPoliciesWave2Sections";
import { BotSafeModeBanner } from "./BotSafeModeBanner";
import { reportOpenBotFailure } from "./openbotHelpers";

type AdminPoliciesView =
  | "defaults"
  | "archivedThreads"
  | "approvalAutomation"
  | "rbac"
  | "safeMode"
  | "notifications"
  | "agents"
  | "audit";

type TriStateOverride = "inherit" | "allow" | "deny";

function booleanToTriState(value: boolean | undefined): TriStateOverride {
  if (value === true) return "allow";
  if (value === false) return "deny";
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
  return <AdminPoliciesContent environmentId={environmentId} bots={bots} channels={channels} />;
}

function PoliciesBackBar({
  label,
  onPress,
}: {
  readonly label: string;
  readonly onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      className="flex-row items-center gap-1.5 self-start py-1 active:opacity-70"
    >
      <SymbolView
        name="chevron.left"
        size={15}
        tintColorClassName="accent-primary-text"
        weight="semibold"
      />
      <Text className="font-t3-medium text-sm text-primary-text">{label}</Text>
    </Pressable>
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
  const snapshotResult = useAtomValue(
    serverEnvironment.openbotAdminPolicies({ environmentId, input: {} }),
  );
  const accessSnapshot = AsyncResult.getOrElse(
    useAtomValue(serverEnvironment.openbotAccess({ environmentId, input: {} })),
    () => null,
  );
  const approvalAutomation = AsyncResult.getOrElse(
    useAtomValue(serverEnvironment.openbotApprovalAutomation({ environmentId, input: {} })),
    () => null,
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
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings);
  const runAction = useAtomCommand(serverEnvironment.openbotAdminPoliciesAction, {
    reportFailure: false,
  });

  const [activeView, setActiveView] = useState<AdminPoliciesView | null>(null);
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState<PoliciesDraft | null>(null);
  const [newScopeKey, setNewScopeKey] = useState("");
  const [newScopeMode, setNewScopeMode] = useState<OpenBotNotificationMode>("mentions");
  const [newScopeSound, setNewScopeSound] = useState(true);
  const [selectedAgentId, setSelectedAgentId] = useState<string | null>(null);
  const [agentMetaDrafts, setAgentMetaDrafts] = useState<
    Record<string, { browserProfileId: string; voiceId: string; accentColor: string }>
  >({});
  const [auditSearch, setAuditSearch] = useState("");
  const [loadedAudit, setLoadedAudit] = useState<readonly OpenBotServerAuditEntry[] | null>(null);

  useHardwareBack(activeView !== null || selectedAgentId !== null, () => {
    if (selectedAgentId !== null) {
      setSelectedAgentId(null);
      return true;
    }
    if (activeView !== null) {
      setActiveView(null);
      return true;
    }
    return false;
  });

  if (AsyncResult.isFailure(snapshotResult)) {
    return (
      <SettingsSection title={m(msg("Admin policies"))}>
        <View className="px-4 py-3">
          <Text className="text-xs text-foreground-muted">
            {m(msg("Could not load admin policies."))}
          </Text>
        </View>
      </SettingsSection>
    );
  }
  if (!AsyncResult.isSuccess(snapshotResult)) {
    return (
      <SettingsSection title={m(msg("Admin policies"))}>
        <View className="px-4 py-3">
          <Text className="text-xs text-foreground-muted">{m(msg("Loading…"))}</Text>
        </View>
      </SettingsSection>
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
        showAcpNotes: current.showAcpNotes,
        defaultLocale: current.defaultLocale.trim() || null,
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

  if (activeView === null) {
    return (
      <View className="gap-4">
        <BotSafeModeBanner environmentId={environmentId} />
        <SettingsSection title={m(msg("Admin policies"))}>
          <ListRow
            icon="slider.horizontal.3"
            label={m(msg("Agent defaults & limits"))}
            description={m(msg("Shared personality, instructions, limits & learning"))}
            detail={dirty ? m(msg("Unsaved")) : undefined}
            onPress={() => setActiveView("defaults")}
          />
          <View className="ml-4 h-px bg-border-subtle" />
          <ListRow
            icon="archivebox"
            label={m(msg("Auto-archive idle threads"))}
            description={m(msg("Archive policy, sweep & archived thread recovery"))}
            onPress={() => setActiveView("archivedThreads")}
          />
          <View className="ml-4 h-px bg-border-subtle" />
          <ListRow
            icon="checkmark.circle"
            label={m(msg("Approval automation & finish check"))}
            description={m(msg("Auto-approve defaults, finish checks & plan continuation"))}
            detail={
              approvalAutomation
                ? approvalAutomation.defaultAutoApprove
                  ? m(msg("Auto"))
                  : m(msg("Ask"))
                : undefined
            }
            onPress={() => setActiveView("approvalAutomation")}
          />
          <View className="ml-4 h-px bg-border-subtle" />
          <ListRow
            icon="person.fill.checkmark"
            label={m(msg("Agent access (RBAC)"))}
            description={m(msg("Per-member & role chat/manage permissions"))}
            detail={
              accessSnapshot?.roles !== undefined ? String(accessSnapshot.roles.length) : undefined
            }
            onPress={() => setActiveView("rbac")}
          />
          <View className="ml-4 h-px bg-border-subtle" />
          <ListRow
            icon="exclamationmark.shield"
            label={m(msg("Server Safe Mode"))}
            description={m(msg("Emergency pause for autonomous runs and bridges"))}
            detail={accessSnapshot?.safeMode.active ? m(msg("Active")) : m(msg("Normal"))}
            onPress={() => setActiveView("safeMode")}
          />
          <View className="ml-4 h-px bg-border-subtle" />
          <ListRow
            icon="bell.badge"
            label={m(msg("Notification exceptions"))}
            detail={String(exceptions.length)}
            onPress={() => setActiveView("notifications")}
          />
          <View className="ml-4 h-px bg-border-subtle" />
          <ListRow
            icon="person.2"
            label={m(msg("Per-agent access overrides"))}
            detail={String(agentRows.length)}
            onPress={() => {
              setSelectedAgentId(null);
              setActiveView("agents");
            }}
          />
          <View className="ml-4 h-px bg-border-subtle" />
          <ListRow
            icon="doc.text"
            label={m(msg("Server audit log"))}
            detail={String(snapshot.auditCount)}
            onPress={() => setActiveView("audit")}
          />
        </SettingsSection>
      </View>
    );
  }

  if (activeView === "archivedThreads") {
    return (
      <View className="gap-4">
        <PoliciesBackBar label={m(msg("Admin policies"))} onPress={() => setActiveView(null)} />
        <BotArchivedThreads environmentId={environmentId} />
      </View>
    );
  }

  if (activeView === "approvalAutomation") {
    return (
      <View className="gap-4">
        <PoliciesBackBar label={m(msg("Admin policies"))} onPress={() => setActiveView(null)} />
        <ApprovalAutomationView environmentId={environmentId} bots={bots} />
      </View>
    );
  }

  if (activeView === "rbac") {
    return (
      <View className="gap-4">
        <PoliciesBackBar label={m(msg("Admin policies"))} onPress={() => setActiveView(null)} />
        <AgentRbacAccessView environmentId={environmentId} bots={bots} />
      </View>
    );
  }

  if (activeView === "safeMode") {
    return (
      <View className="gap-4">
        <PoliciesBackBar label={m(msg("Admin policies"))} onPress={() => setActiveView(null)} />
        <ServerSafeModeView environmentId={environmentId} />
      </View>
    );
  }

  if (activeView === "defaults") {
    return (
      <View className="gap-4">
        <PoliciesBackBar label={m(msg("Admin policies"))} onPress={() => setActiveView(null)} />

        <SettingsSection title={m(msg("Host admin policies"))}>
          <View className="gap-3 px-4 py-3">
            <View className="gap-1">
              <Text className="text-xs text-foreground-muted">{m(msg("Shared personality"))}</Text>
              <TextInput
                value={current.sharedPersonality}
                onChangeText={(sharedPersonality) => updateDraft({ sharedPersonality })}
                placeholder={m(msg("Tone and personality shared by all bots…"))}
                multiline
                editable={canManage && !busy}
                className="min-h-16 rounded-xl border border-border-subtle bg-screen px-3 py-2 text-sm text-foreground"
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
                className="min-h-16 rounded-xl border border-border-subtle bg-screen px-3 py-2 text-sm text-foreground"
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
                className="min-h-10 rounded-xl border border-border-subtle bg-screen px-3 py-2 text-sm text-foreground"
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
                  className="min-h-10 rounded-xl border border-border-subtle bg-screen px-3 py-2 text-sm text-foreground"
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
                  className="min-h-10 rounded-xl border border-border-subtle bg-screen px-3 py-2 text-sm text-foreground"
                />
              </View>
            </View>
          </View>

          <View className="ml-4 h-px bg-border-subtle" />
          <SettingsSwitchRow
            label={m(msg("Browsing memory enabled"))}
            value={current.browsingMemoryEnabled}
            disabled={!canManage || busy}
            onValueChange={(browsingMemoryEnabled) => updateDraft({ browsingMemoryEnabled })}
          />
          <View className="ml-4 h-px bg-border-subtle" />
          <SettingsSwitchRow
            label={m(msg("Show ACP agent notes"))}
            subtitle={m(msg("Display internal ACP agent commentary notes in conversations."))}
            value={current.showAcpNotes}
            disabled={!canManage || busy}
            onValueChange={(showAcpNotes) => updateDraft({ showAcpNotes })}
          />
          <View className="ml-4 h-px bg-border-subtle" />
          <View className="gap-1 px-4 py-3">
            <Text className="text-xs text-foreground-muted">
              {m(msg("Default messaging locale"))}
            </Text>
            <TextInput
              value={current.defaultLocale}
              onChangeText={(defaultLocale) => updateDraft({ defaultLocale })}
              placeholder={m(msg("e.g. en, zh, ja (optional)"))}
              autoCapitalize="none"
              autoCorrect={false}
              editable={canManage && !busy}
              className="min-h-10 rounded-xl border border-border-subtle bg-screen px-3 py-2 text-sm text-foreground"
            />
          </View>
          <View className="ml-4 h-px bg-border-subtle" />

          <View className="gap-2 px-4 py-3">
            <Text className="text-xs text-foreground-muted">{m(msg("Notification defaults"))}</Text>
            <View
              pointerEvents={!canManage || busy ? "none" : "auto"}
              className={!canManage || busy ? "opacity-45" : undefined}
            >
              <SegmentedControl
                selected={current.notificationMode}
                onSelect={(mode) => {
                  if (canManage && !busy) updateDraft({ notificationMode: mode });
                }}
                options={(["all", "mentions", "muted"] as const).map((mode) => ({
                  value: mode,
                  label: modeLabel(mode),
                }))}
              />
            </View>
          </View>
          <View className="ml-4 h-px bg-border-subtle" />
          <SettingsSwitchRow
            label={m(msg("Notification sound"))}
            value={current.notificationSound}
            disabled={!canManage || busy}
            onValueChange={(notificationSound) => updateDraft({ notificationSound })}
          />

          {canManage && dirty ? (
            <View className="flex-row gap-2 border-t border-border-subtle px-4 py-3">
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
        </SettingsSection>

        {canConfigureSettings &&
        (learning != null || memoryReviewInterval != null || commitCoAuthor != null) ? (
          <SettingsSection title={m(msg("Memory & learning defaults"))}>
            {learning != null ? (
              <View className="gap-2 px-4 py-3">
                <Text className="text-sm text-foreground">{m(msg("Skill learning"))}</Text>
                <Text className="text-xs text-foreground-muted">
                  {m(
                    msg(
                      "During memory reviews, bots can learn reusable skills from private chats.",
                    ),
                  )}
                </Text>
                <SegmentedControl
                  selected={learning}
                  onSelect={(value) =>
                    void updateSettings({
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
              <View className="gap-2 border-t border-border-subtle px-4 py-3">
                <Text className="text-sm text-foreground">
                  {m(msg("Memory review interval (turns)"))}
                </Text>
                <Text className="text-xs text-foreground-muted">
                  {m(
                    msg(
                      "Applies to all bots on this server. After three turns, an idle chat is also reviewed after 15 minutes.",
                    ),
                  )}
                </Text>
                <SegmentedControl
                  selected={memoryReviewInterval}
                  onSelect={(value) =>
                    void updateSettings({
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
              <>
                <View className="ml-4 h-px bg-border-subtle" />
                <SettingsSwitchRow
                  label={m(msg("Git commit co-author"))}
                  subtitle={m(
                    msg("Add a Co-Authored-By trailer when bots commit changes on this server."),
                  )}
                  value={commitCoAuthor}
                  onValueChange={(value) =>
                    void updateSettings({
                      environmentId,
                      input: { patch: { openbotCommitCoAuthor: value } },
                    })
                  }
                />
              </>
            ) : null}
          </SettingsSection>
        ) : null}
      </View>
    );
  }

  if (activeView === "notifications") {
    return (
      <View className="gap-4">
        <PoliciesBackBar label={m(msg("Admin policies"))} onPress={() => setActiveView(null)} />

        <SettingsSection title={m(msg("Notification exceptions"))}>
          {exceptions.length === 0 ? (
            <View className="px-4 py-3">
              <Text className="text-xs text-foreground-muted">
                {m(msg("No notification exceptions."))}
              </Text>
            </View>
          ) : (
            exceptions.map(([scopeKey, rule], index) => (
              <Fragment key={scopeKey}>
                {index > 0 ? <View className="ml-4 h-px bg-border-subtle" /> : null}
                <View className="flex-row items-center justify-between gap-2 px-4 py-3">
                  <View className="min-w-0 flex-1">
                    <Text className="text-sm font-t3-medium text-foreground" numberOfLines={1}>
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
              </Fragment>
            ))
          )}
        </SettingsSection>

        {canManage ? (
          <SettingsSection title={m(msg("Add exception"))}>
            <View className="gap-2.5 px-4 py-3">
              <TextInput
                value={newScopeKey}
                onChangeText={setNewScopeKey}
                placeholder={m(msg("Scope key (e.g. channel:id or agent:id)"))}
                autoCapitalize="none"
                autoCorrect={false}
                className="min-h-10 rounded-xl border border-border-subtle bg-screen px-3 py-2 text-sm text-foreground"
              />
              {scopeQuickPicks.length > 0 ? (
                <Button
                  size="compact"
                  tone="secondary"
                  label={m(msg("Pick channel or bot"))}
                  onPress={() =>
                    void Dialog.choose(
                      m(msg("Pick channel or bot")),
                      scopeQuickPicks.map((item) => ({
                        text: item.label,
                        onPress: () => setNewScopeKey(item.key),
                      })),
                    )
                  }
                />
              ) : null}
              <SegmentedControl
                selected={newScopeMode}
                onSelect={setNewScopeMode}
                options={(["all", "mentions", "muted"] as const).map((mode) => ({
                  value: mode,
                  label: modeLabel(mode),
                }))}
              />
            </View>
            <View className="ml-4 h-px bg-border-subtle" />
            <SettingsSwitchRow
              label={m(msg("Play sound"))}
              value={newScopeSound}
              onValueChange={setNewScopeSound}
            />
            <View className="border-t border-border-subtle px-4 py-3">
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
          </SettingsSection>
        ) : null}
      </View>
    );
  }

  if (activeView === "agents") {
    const selectedAgent =
      selectedAgentId !== null ? (agentRows.find((a) => a.id === selectedAgentId) ?? null) : null;

    if (selectedAgent !== null) {
      const overrides = policies.agentAccessMatrix[selectedAgent.id];
      const computerUse = booleanToTriState(overrides?.allowComputerUse);
      const newChat = booleanToTriState(overrides?.allowNewChat);
      const extMessaging = booleanToTriState(overrides?.allowExternalMessaging);
      const metaDraft = agentMetaDrafts[selectedAgent.id] ?? {
        browserProfileId: overrides?.browserProfileId ?? "",
        voiceId: overrides?.voiceId ?? "",
        accentColor: overrides?.accentColor ?? "",
      };

      const setOverride = (
        field: "allowComputerUse" | "allowNewChat" | "allowExternalMessaging",
        nextTri: TriStateOverride,
      ) => {
        const nextBool = triStateToBoolean(nextTri);
        const merged: OpenBotAgentPolicyOverrides = {
          ...overrides,
          ...(nextBool === undefined ? { [field]: undefined } : { [field]: nextBool }),
        };
        void dispatch(m(msg("Could not update agent overrides")), {
          _tag: "setAgentOverrides",
          agentId: selectedAgent.id,
          overrides: cleanAgentOverrides(merged),
        });
      };

      const browserProfileOptions = [
        { value: "", label: m(msg("Inherit default")) },
        { value: "shared", label: m(msg("Shared")) },
        { value: "agent", label: m(msg("Dedicated per bot")) },
        ...browserProfiles.map((profile) => ({
          value: profile.id,
          label: profile.name,
        })),
      ];
      const currentBrowserProfileLabel =
        browserProfileOptions.find((opt) => opt.value === metaDraft.browserProfileId)?.label ??
        metaDraft.browserProfileId;

      return (
        <View className="gap-4">
          <PoliciesBackBar
            label={m(msg("Per-agent access overrides"))}
            onPress={() => setSelectedAgentId(null)}
          />

          <SettingsSection title={selectedAgent.name}>
            <View
              pointerEvents={!canManage || busy ? "none" : "auto"}
              className={!canManage || busy ? "gap-3 px-4 py-3 opacity-45" : "gap-3 px-4 py-3"}
            >
              <View className="gap-1.5">
                <Text className="text-xs text-foreground-muted">{m(msg("Computer Use"))}</Text>
                <SegmentedControl
                  selected={computerUse}
                  onSelect={(val) => {
                    if (canManage && !busy) setOverride("allowComputerUse", val);
                  }}
                  options={(["inherit", "allow", "deny"] as const).map((val) => ({
                    value: val,
                    label: triStateLabel(val),
                  }))}
                />
              </View>
              <View className="gap-1.5">
                <Text className="text-xs text-foreground-muted">{m(msg("New Chat"))}</Text>
                <SegmentedControl
                  selected={newChat}
                  onSelect={(val) => {
                    if (canManage && !busy) setOverride("allowNewChat", val);
                  }}
                  options={(["inherit", "allow", "deny"] as const).map((val) => ({
                    value: val,
                    label: triStateLabel(val),
                  }))}
                />
              </View>
              <View className="gap-1.5">
                <Text className="text-xs text-foreground-muted">
                  {m(msg("External Messaging"))}
                </Text>
                <SegmentedControl
                  selected={extMessaging}
                  onSelect={(val) => {
                    if (canManage && !busy) setOverride("allowExternalMessaging", val);
                  }}
                  options={(["inherit", "allow", "deny"] as const).map((val) => ({
                    value: val,
                    label: triStateLabel(val),
                  }))}
                />
              </View>
            </View>
          </SettingsSection>

          <SettingsSection title={m(msg("Runtime overrides"))}>
            <ListRow
              icon="safari"
              label={m(msg("Browser profile"))}
              detail={currentBrowserProfileLabel}
              disabled={!canManage || busy}
              onPress={() =>
                void Dialog.choose(
                  m(msg("Browser profile")),
                  browserProfileOptions.map((option) => ({
                    text: option.label,
                    onPress: () =>
                      setAgentMetaDrafts((prev) => ({
                        ...prev,
                        [selectedAgent.id]: { ...metaDraft, browserProfileId: option.value },
                      })),
                  })),
                )
              }
            />
            <View className="gap-2.5 border-t border-border-subtle px-4 py-3">
              <TextInput
                value={metaDraft.voiceId}
                onChangeText={(voiceId) =>
                  setAgentMetaDrafts((prev) => ({
                    ...prev,
                    [selectedAgent.id]: { ...metaDraft, voiceId },
                  }))
                }
                placeholder={m(msg("Voice ID (inherit default)"))}
                autoCapitalize="none"
                autoCorrect={false}
                editable={canManage && !busy}
                className="min-h-10 rounded-xl border border-border-subtle bg-screen px-3 py-2 text-sm text-foreground"
              />
              <TextInput
                value={metaDraft.accentColor}
                onChangeText={(accentColor) =>
                  setAgentMetaDrafts((prev) => ({
                    ...prev,
                    [selectedAgent.id]: { ...metaDraft, accentColor },
                  }))
                }
                placeholder={m(msg("Accent color (e.g. #2563eb)"))}
                autoCapitalize="none"
                autoCorrect={false}
                editable={canManage && !busy}
                className="min-h-10 rounded-xl border border-border-subtle bg-screen px-3 py-2 text-sm text-foreground"
              />
              {canManage ? (
                <View className="flex-row flex-wrap gap-2">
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
                        agentId: selectedAgent.id,
                        overrides: cleanAgentOverrides(merged),
                      });
                    }}
                  />
                  {overrides ? (
                    <Button
                      size="compact"
                      tone="secondary"
                      disabled={busy}
                      label={m(msg("Reset"))}
                      onPress={() => {
                        void dispatch(m(msg("Could not reset overrides")), {
                          _tag: "setAgentOverrides",
                          agentId: selectedAgent.id,
                          overrides: null,
                        });
                      }}
                    />
                  ) : null}
                </View>
              ) : null}
            </View>
          </SettingsSection>
        </View>
      );
    }

    return (
      <View className="gap-4">
        <PoliciesBackBar label={m(msg("Admin policies"))} onPress={() => setActiveView(null)} />

        <SettingsSection title={m(msg("Per-agent access overrides"))}>
          {agentRows.length === 0 ? (
            <View className="px-4 py-3">
              <Text className="text-xs text-foreground-muted">{m(msg("No bots configured."))}</Text>
            </View>
          ) : (
            agentRows.map((agent, index) => {
              const overrides = policies.agentAccessMatrix[agent.id];
              const overrideCount = overrides ? Object.keys(overrides).length : 0;
              return (
                <Fragment key={agent.id}>
                  {index > 0 ? <View className="ml-4 h-px bg-border-subtle" /> : null}
                  <ListRow
                    icon="robot"
                    label={agent.name}
                    detail={
                      overrideCount > 0 ? `${overrideCount} ${m(msg("custom"))}` : m(msg("Default"))
                    }
                    onPress={() => setSelectedAgentId(agent.id)}
                  />
                </Fragment>
              );
            })
          )}
        </SettingsSection>
      </View>
    );
  }

  return (
    <View className="gap-4">
      <PoliciesBackBar label={m(msg("Admin policies"))} onPress={() => setActiveView(null)} />

      <SettingsSection title={`${m(msg("Server audit log"))} (${snapshot.auditCount})`}>
        <View className="gap-2.5 border-b border-border-subtle px-4 py-3">
          <View className="flex-row flex-wrap gap-2">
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
          <TextInput
            value={auditSearch}
            onChangeText={setAuditSearch}
            placeholder={m(msg("Filter audit entries…"))}
            autoCapitalize="none"
            autoCorrect={false}
            className="min-h-10 rounded-xl border border-border-subtle bg-screen px-3 py-2 text-sm text-foreground"
          />
        </View>
        {visibleAudit.length === 0 ? (
          <View className="px-4 py-3">
            <Text className="text-xs text-foreground-muted">{m(msg("No audit entries."))}</Text>
          </View>
        ) : (
          visibleAudit.slice(0, 40).map((entry, index) => (
            <Fragment key={entry.id}>
              {index > 0 ? <View className="ml-4 h-px bg-border-subtle" /> : null}
              <View className="gap-0.5 px-4 py-3">
                <View className="flex-row items-center justify-between gap-2">
                  <Text
                    className="min-w-0 flex-1 text-xs font-t3-medium text-foreground"
                    numberOfLines={1}
                  >
                    {`${entry.action} · ${entry.target}`}
                  </Text>
                  <Text
                    className={
                      entry.outcome === "succeeded"
                        ? "text-xs text-foreground-muted"
                        : "text-xs font-t3-medium text-danger"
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
            </Fragment>
          ))
        )}
      </SettingsSection>
    </View>
  );
}
