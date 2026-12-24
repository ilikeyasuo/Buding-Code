import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OpenBotBot } from "@t3tools/contracts/openbot";
import type {
  OpenBotAccessAction,
  OpenBotAgentAccessLevel,
  OpenBotAgentAccessRole,
  OpenBotApprovalAutomationAction,
} from "@t3tools/contracts/openbotRuntime";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg, useMessages } from "gt-react-native";
import { Fragment, useState } from "react";
import { TextInput, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSection } from "../settings/components/SettingsSection";
import { SettingsSwitchRow } from "../settings/components/SettingsSwitchRow";
import { reportOpenBotFailure } from "./openbotHelpers";

function createRoleId(): string {
  return `role-${Date.now().toString(36)}`;
}

const PLAN_LIMIT_PRESETS = [0, 1, 3, 5, 10, 20] as const;
const ACCESS_LEVELS: readonly OpenBotAgentAccessLevel[] = ["none", "view", "chat", "manage"];

const ACCESS_LABELS: Readonly<Record<OpenBotAgentAccessLevel, string>> = {
  none: msg("None"),
  view: msg("View"),
  chat: msg("Chat"),
  manage: msg("Manage"),
};

type AutoApproveChoice = "inherit" | "allow" | "ask";

function toAutoApproveChoice(value: boolean | undefined): AutoApproveChoice {
  if (value === true) return "allow";
  if (value === false) return "ask";
  return "inherit";
}

function fromAutoApproveChoice(choice: AutoApproveChoice): boolean | null {
  if (choice === "allow") return true;
  if (choice === "ask") return false;
  return null;
}

export function ApprovalAutomationView({
  environmentId,
  bots,
}: {
  readonly environmentId: EnvironmentId;
  readonly bots: readonly OpenBotBot[];
}) {
  const m = useMessages();
  const snapshotResult = useAtomValue(
    serverEnvironment.openbotApprovalAutomation({ environmentId, input: {} }),
  );
  const canManage = useAtomValue(
    serverEnvironment.openbotApprovalAutomationAction.permissionAtom(environmentId),
  );
  const runAction = useAtomCommand(serverEnvironment.openbotApprovalAutomationAction, {
    reportFailure: false,
  });
  const [busy, setBusy] = useState(false);

  if (AsyncResult.isFailure(snapshotResult)) {
    return (
      <SettingsSection title={m(msg("Approval automation & finish check"))}>
        <View className="px-4 py-3">
          <Text className="text-xs text-foreground-muted">
            {m(msg("Could not load approval automation settings."))}
          </Text>
        </View>
      </SettingsSection>
    );
  }
  if (!AsyncResult.isSuccess(snapshotResult)) {
    return (
      <SettingsSection title={m(msg("Approval automation & finish check"))}>
        <View className="px-4 py-3">
          <Text className="text-xs text-foreground-muted">{m(msg("Loading…"))}</Text>
        </View>
      </SettingsSection>
    );
  }

  const snapshot = snapshotResult.value;

  const exec = async (input: OpenBotApprovalAutomationAction) => {
    setBusy(true);
    const res = await runAction({ environmentId, input }).finally(() => setBusy(false));
    if (res._tag !== "Success") {
      reportOpenBotFailure(m(msg("Approval automation")), res);
    }
  };

  return (
    <View className="gap-4">
      <SettingsSection title={m(msg("Global defaults"))}>
        <SettingsSwitchRow
          label={m(msg("Auto-approve tool requests by default"))}
          subtitle={m(msg("Applies to bots without an explicit per-bot override."))}
          value={snapshot.defaultAutoApprove}
          disabled={!canManage || busy}
          onValueChange={(defaultAutoApprove) =>
            void exec({ _tag: "setDefault", defaultAutoApprove })
          }
        />
        <View className="ml-4 h-px bg-border-subtle" />
        <SettingsSwitchRow
          label={m(msg("Finish check"))}
          subtitle={m(msg("Verify whether an agent finished its task before concluding a turn."))}
          value={snapshot.finishCheckEnabled}
          disabled={!canManage || busy}
          onValueChange={(enabled) => void exec({ _tag: "setFinishCheck", enabled })}
        />
        <View className="ml-4 h-px bg-border-subtle" />
        <View className="gap-2 px-4 py-3">
          <Text className="text-sm text-foreground">{m(msg("Plan continuation limit"))}</Text>
          <Text className="text-xs text-foreground-muted">
            {m(msg("Maximum automatic follow-up steps allowed to finish an active plan."))}
          </Text>
          <View className="flex-row flex-wrap gap-1.5">
            {PLAN_LIMIT_PRESETS.map((limit) => (
              <Button
                key={limit}
                size="compact"
                tone={snapshot.planContinuationLimit === limit ? "primary" : "secondary"}
                disabled={!canManage || busy}
                label={limit === 0 ? m(msg("Off")) : String(limit)}
                onPress={() => void exec({ _tag: "setPlanContinuationLimit", limit })}
              />
            ))}
          </View>
        </View>
      </SettingsSection>

      {bots.length > 0 ? (
        <SettingsSection title={m(msg("Per-bot auto-approve overrides"))}>
          {bots.map((bot, index) => {
            const selected = toAutoApproveChoice(snapshot.autoApproveOverrides[bot.id]);
            return (
              <Fragment key={bot.id}>
                {index > 0 ? <View className="ml-4 h-px bg-border-subtle" /> : null}
                <View className="gap-2 px-4 py-3">
                  <Text className="font-t3-medium text-sm text-foreground">{bot.name}</Text>
                  <SegmentedControl
                    selected={selected}
                    onSelect={(choice) => {
                      if (!canManage || busy) return;
                      void exec({
                        _tag: "setAgent",
                        agentId: bot.id,
                        autoApprove: fromAutoApproveChoice(choice),
                      });
                    }}
                    options={[
                      { value: "inherit", label: m(msg("Inherit")) },
                      { value: "allow", label: m(msg("Auto")) },
                      { value: "ask", label: m(msg("Ask")) },
                    ]}
                  />
                </View>
              </Fragment>
            );
          })}
        </SettingsSection>
      ) : null}
    </View>
  );
}

export function AgentRbacAccessView({
  environmentId,
  bots,
}: {
  readonly environmentId: EnvironmentId;
  readonly bots: readonly OpenBotBot[];
}) {
  const m = useMessages();
  const snapshotResult = useAtomValue(
    serverEnvironment.openbotAccess({ environmentId, input: {} }),
  );
  const canManage = useAtomValue(
    serverEnvironment.openbotAccessAction.permissionAtom(environmentId),
  );
  const runAction = useAtomCommand(serverEnvironment.openbotAccessAction, {
    reportFailure: false,
  });

  const [busy, setBusy] = useState(false);
  const [newRoleName, setNewRoleName] = useState("");
  const [newRoleMembers, setNewRoleMembers] = useState("");

  if (AsyncResult.isFailure(snapshotResult)) {
    return (
      <SettingsSection title={m(msg("Agent access (RBAC)"))}>
        <View className="px-4 py-3">
          <Text className="text-xs text-foreground-muted">
            {m(msg("Could not load agent access rules."))}
          </Text>
        </View>
      </SettingsSection>
    );
  }
  if (!AsyncResult.isSuccess(snapshotResult)) {
    return (
      <SettingsSection title={m(msg("Agent access (RBAC)"))}>
        <View className="px-4 py-3">
          <Text className="text-xs text-foreground-muted">{m(msg("Loading…"))}</Text>
        </View>
      </SettingsSection>
    );
  }

  const snapshot = snapshotResult.value;
  const everyone: Record<string, OpenBotAgentAccessLevel> = { ...snapshot.everyone };
  const roles: readonly OpenBotAgentAccessRole[] = snapshot.roles ?? [];

  const save = async (
    nextEveryone: Record<string, OpenBotAgentAccessLevel>,
    nextRoles: readonly OpenBotAgentAccessRole[],
  ) => {
    setBusy(true);
    const input: OpenBotAccessAction = {
      _tag: "saveAccess",
      serverId: snapshot.serverId,
      revision: snapshot.revision,
      everyone: nextEveryone,
      roles: [...nextRoles],
    };
    const res = await runAction({ environmentId, input }).finally(() => setBusy(false));
    if (res._tag !== "Success") {
      reportOpenBotFailure(m(msg("Agent access")), res);
      return false;
    }
    return true;
  };

  const handleCreateRole = async () => {
    const trimmedName = newRoleName.trim();
    if (!trimmedName) return;
    const memberIds = newRoleMembers
      .split(",")
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0);
    const id = createRoleId();
    const nextRole: OpenBotAgentAccessRole = {
      id,
      name: trimmedName,
      memberIds,
      agents: {},
    };
    const ok = await save(everyone, [...roles, nextRole]);
    if (ok) {
      setNewRoleName("");
      setNewRoleMembers("");
    }
  };

  const updateRoleAgentLevel = (
    role: OpenBotAgentAccessRole,
    agentId: string,
    level: OpenBotAgentAccessLevel,
  ) => {
    const nextRoles = roles.map((entry) =>
      entry.id === role.id ? { ...entry, agents: { ...entry.agents, [agentId]: level } } : entry,
    );
    void save(everyone, nextRoles);
  };

  const deleteRole = (role: OpenBotAgentAccessRole) => {
    Dialog.confirm({
      title: m(msg("Delete access role?")),
      message: role.name,
      confirmText: m(msg("Delete")),
      destructive: true,
      onConfirm: () => {
        void save(
          everyone,
          roles.filter((entry) => entry.id !== role.id),
        );
      },
    });
  };

  return (
    <View className="gap-4">
      <SettingsSection title={m(msg("Default access for everyone"))}>
        {bots.length === 0 ? (
          <View className="px-4 py-3">
            <Text className="text-xs text-foreground-muted">{m(msg("No bots configured."))}</Text>
          </View>
        ) : (
          bots.map((bot, index) => {
            const level: OpenBotAgentAccessLevel = everyone[bot.id] ?? "manage";
            const mine: OpenBotAgentAccessLevel = snapshot.mine[bot.id] ?? level;
            return (
              <Fragment key={bot.id}>
                {index > 0 ? <View className="ml-4 h-px bg-border-subtle" /> : null}
                <View className="gap-2 px-4 py-3">
                  <View className="flex-row items-center justify-between gap-2">
                    <Text className="font-t3-medium text-sm text-foreground">{bot.name}</Text>
                    <Text className="text-xs text-foreground-muted">
                      {m(msg`You: ${{ level: m(ACCESS_LABELS[mine]) }}`)}
                    </Text>
                  </View>
                  <SegmentedControl
                    selected={level}
                    onSelect={(nextLevel) => {
                      if (!canManage || busy) return;
                      void save({ ...everyone, [bot.id]: nextLevel }, roles);
                    }}
                    options={ACCESS_LEVELS.map((opt) => ({
                      value: opt,
                      label: m(ACCESS_LABELS[opt]),
                    }))}
                  />
                </View>
              </Fragment>
            );
          })
        )}
      </SettingsSection>

      <SettingsSection title={m(msg("Access roles"))}>
        {roles.length === 0 ? (
          <View className="px-4 py-3">
            <Text className="text-xs text-foreground-muted">
              {m(msg("No custom roles configured yet."))}
            </Text>
          </View>
        ) : (
          roles.map((role, index) => (
            <Fragment key={role.id}>
              {index > 0 ? <View className="ml-4 h-px bg-border-subtle" /> : null}
              <View className="gap-2.5 px-4 py-3">
                <View className="flex-row items-center justify-between gap-2">
                  <View className="min-w-0 flex-1">
                    <Text className="font-t3-semibold text-sm text-foreground">{role.name}</Text>
                    <Text className="text-xs text-foreground-muted" numberOfLines={2}>
                      {role.memberIds.length > 0
                        ? m(msg`Members: ${{ members: role.memberIds.join(", ") }}`)
                        : m(msg("No members assigned"))}
                    </Text>
                  </View>
                  {canManage ? (
                    <Button
                      size="compact"
                      tone="danger"
                      disabled={busy}
                      label={m(msg("Delete"))}
                      onPress={() => deleteRole(role)}
                    />
                  ) : null}
                </View>
                {bots.map((bot) => {
                  const roleLevel: OpenBotAgentAccessLevel = role.agents[bot.id] ?? "none";
                  return (
                    <View key={bot.id} className="gap-1">
                      <Text className="text-xs text-foreground-muted">{bot.name}</Text>
                      <SegmentedControl
                        selected={roleLevel}
                        onSelect={(nextLevel) => {
                          if (!canManage || busy) return;
                          updateRoleAgentLevel(role, bot.id, nextLevel);
                        }}
                        options={ACCESS_LEVELS.map((opt) => ({
                          value: opt,
                          label: m(ACCESS_LABELS[opt]),
                        }))}
                      />
                    </View>
                  );
                })}
              </View>
            </Fragment>
          ))
        )}

        {canManage ? (
          <View className="gap-2 border-t border-border-subtle px-4 py-3">
            <Text className="text-xs font-t3-medium text-foreground">{m(msg("Add role"))}</Text>
            <TextInput
              value={newRoleName}
              onChangeText={setNewRoleName}
              editable={!busy}
              placeholder={m(msg("Role name (e.g. Operators)"))}
              className="min-h-10 rounded-xl border border-border-subtle bg-screen px-3 py-2 text-xs text-foreground"
            />
            <TextInput
              value={newRoleMembers}
              onChangeText={setNewRoleMembers}
              autoCapitalize="none"
              autoCorrect={false}
              editable={!busy}
              placeholder={m(msg("Member IDs (comma-separated)"))}
              className="min-h-10 rounded-xl border border-border-subtle bg-screen px-3 py-2 text-xs text-foreground"
            />
            <Button
              size="compact"
              tone="primary"
              disabled={busy || !newRoleName.trim()}
              label={m(msg("Create role"))}
              onPress={() => void handleCreateRole()}
            />
          </View>
        ) : null}
      </SettingsSection>
    </View>
  );
}

export function ServerSafeModeView({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const m = useMessages();
  const snapshotResult = useAtomValue(
    serverEnvironment.openbotAccess({ environmentId, input: {} }),
  );
  const canManage = useAtomValue(
    serverEnvironment.openbotAccessAction.permissionAtom(environmentId),
  );
  const runAction = useAtomCommand(serverEnvironment.openbotAccessAction, {
    reportFailure: false,
  });

  const [busy, setBusy] = useState(false);
  const [reason, setReason] = useState("");
  const [detail, setDetail] = useState("");

  if (AsyncResult.isFailure(snapshotResult)) {
    return (
      <SettingsSection title={m(msg("Server Safe Mode"))}>
        <View className="px-4 py-3">
          <Text className="text-xs text-foreground-muted">
            {m(msg("Could not load Safe Mode status."))}
          </Text>
        </View>
      </SettingsSection>
    );
  }
  if (!AsyncResult.isSuccess(snapshotResult)) {
    return (
      <SettingsSection title={m(msg("Server Safe Mode"))}>
        <View className="px-4 py-3">
          <Text className="text-xs text-foreground-muted">{m(msg("Loading…"))}</Text>
        </View>
      </SettingsSection>
    );
  }

  const { safeMode } = snapshotResult.value;

  const enterSafeMode = () => {
    const trimmedReason = reason.trim() || m(msg("Emergency pause from mobile"));
    Dialog.confirm({
      title: m(msg("Enter Server Safe Mode?")),
      message: m(msg("Pauses automated bot runs, routines, and external channel bridges.")),
      confirmText: m(msg("Enter Safe Mode")),
      destructive: true,
      onConfirm: () => {
        setBusy(true);
        void runAction({
          environmentId,
          input: {
            _tag: "enterSafeMode",
            reason: trimmedReason,
            ...(detail.trim() ? { detail: detail.trim() } : {}),
          },
        })
          .finally(() => setBusy(false))
          .then((res) => {
            if (res._tag !== "Success") {
              reportOpenBotFailure(m(msg("Server Safe Mode")), res);
            } else {
              setReason("");
              setDetail("");
            }
          });
      },
    });
  };

  const exitSafeMode = () => {
    Dialog.confirm({
      title: m(msg("Exit Server Safe Mode?")),
      message: m(msg("Resumes normal server operation.")),
      confirmText: m(msg("Exit Safe Mode")),
      onConfirm: () => {
        setBusy(true);
        void runAction({ environmentId, input: { _tag: "exitSafeMode" } })
          .finally(() => setBusy(false))
          .then((res) => {
            if (res._tag !== "Success") {
              reportOpenBotFailure(m(msg("Server Safe Mode")), res);
            }
          });
      },
    });
  };

  return (
    <SettingsSection title={m(msg("Server Safe Mode"))}>
      <View className="gap-3 px-4 py-3">
        <Text className="text-sm font-t3-medium text-foreground">
          {safeMode.active ? m(msg("Status: Active")) : m(msg("Status: Normal"))}
        </Text>
        <Text className="text-xs text-foreground-muted">
          {safeMode.active
            ? safeMode.reason?.reason || m(msg("Safe Mode is currently active."))
            : m(
                msg(
                  "Emergency kill switch that halts background routines and autonomous deliveries until cleared.",
                ),
              )}
        </Text>
        {safeMode.active && safeMode.reason?.detail ? (
          <Text className="text-xs text-foreground-muted">{safeMode.reason.detail}</Text>
        ) : null}
        {safeMode.active && safeMode.reason?.enteredAt ? (
          <Text className="text-xs text-foreground-muted">
            {m(msg`Entered ${{ time: new Date(safeMode.reason.enteredAt).toLocaleString() }}`)}
          </Text>
        ) : null}

        {canManage ? (
          safeMode.active ? (
            <Button
              size="compact"
              tone="primary"
              disabled={busy}
              label={m(msg("Exit Safe Mode"))}
              onPress={exitSafeMode}
            />
          ) : (
            <View className="gap-2">
              <TextInput
                value={reason}
                onChangeText={setReason}
                editable={!busy}
                placeholder={m(msg("Reason (optional)"))}
                className="min-h-10 rounded-xl border border-border-subtle bg-screen px-3 py-2 text-xs text-foreground"
              />
              <TextInput
                value={detail}
                onChangeText={setDetail}
                editable={!busy}
                placeholder={m(msg("Additional details (optional)"))}
                className="min-h-10 rounded-xl border border-border-subtle bg-screen px-3 py-2 text-xs text-foreground"
              />
              <Button
                size="compact"
                tone="danger"
                disabled={busy}
                label={m(msg("Enter Safe Mode"))}
                onPress={enterSafeMode}
              />
            </View>
          )
        ) : null}
      </View>
    </SettingsSection>
  );
}
