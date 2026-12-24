import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OpenBotBot } from "@t3tools/contracts/openbot";
import type {
  OpenBotAccessAction,
  OpenBotAgentAccessLevel,
  OpenBotAgentAccessRole,
  OpenBotApprovalAutomationAction,
} from "@t3tools/contracts/openbotRuntime";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg } from "gt-i18n";
import { Text, TextInput, View } from "nitro-ui-renderer";
import { useState } from "react";

import { useMessages } from "../../i18n/messages.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { Button } from "../../ui/Button.tsx";
import { SegmentedControl } from "../../ui/SegmentedControl.tsx";
import { useTheme } from "../../ui/theme.ts";
import { confirmAlert } from "../../ui/uikit.ts";
import { reportOpenBotFailure } from "./openbotHelpers.ts";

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

export function ApprovalAutomationSection({
  environmentId,
  bots,
}: {
  readonly environmentId: EnvironmentId;
  readonly bots: readonly OpenBotBot[];
}) {
  const m = useMessages();
  const theme = useTheme();
  const snapshotResult = useAtomValue(
    serverEnvironment.openbotApprovalAutomation({ environmentId, input: {} }),
  );
  const canManage = useAtomValue(
    serverEnvironment.openbotApprovalAutomationAction.permissionAtom(environmentId),
  );
  const [busy, setBusy] = useState(false);

  if (AsyncResult.isFailure(snapshotResult)) {
    return (
      <Text color={theme.secondary} fontSize={12}>
        {m(msg("Could not load approval automation settings."))}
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

  const exec = async (input: OpenBotApprovalAutomationAction) => {
    setBusy(true);
    const res = await runAtomCommand(
      appAtomRegistry,
      serverEnvironment.openbotApprovalAutomationAction,
      { environmentId, input },
    ).finally(() => setBusy(false));
    if (res._tag !== "Success") {
      reportOpenBotFailure(m(msg("Approval automation")), res, m);
    }
  };

  return (
    <View layout={{ gap: 10, padding: 10 }} style={{ background: theme.subtle, cornerRadius: 10 }}>
      <Text color={theme.foreground} fontSize={13} fontWeight="semibold">
        {m(msg("Approval automation & finish check"))}
      </Text>

      <View
        layout={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}
      >
        <Text color={theme.foreground} fontSize={13} layout={{ flex: 1 }}>
          {m(msg("Auto-approve tool requests by default"))}
        </Text>
        <Button
          compact
          tone={snapshot.defaultAutoApprove ? "primary" : "secondary"}
          disabled={!canManage || busy}
          label={snapshot.defaultAutoApprove ? m(msg("On")) : m(msg("Off"))}
          onPress={() =>
            void exec({ _tag: "setDefault", defaultAutoApprove: !snapshot.defaultAutoApprove })
          }
        />
      </View>

      <View
        layout={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}
      >
        <Text color={theme.foreground} fontSize={13} layout={{ flex: 1 }}>
          {m(msg("Finish check"))}
        </Text>
        <Button
          compact
          tone={snapshot.finishCheckEnabled ? "primary" : "secondary"}
          disabled={!canManage || busy}
          label={snapshot.finishCheckEnabled ? m(msg("On")) : m(msg("Off"))}
          onPress={() =>
            void exec({ _tag: "setFinishCheck", enabled: !snapshot.finishCheckEnabled })
          }
        />
      </View>

      <View layout={{ gap: 6 }}>
        <Text color={theme.secondary} fontSize={12}>
          {m(msg("Plan continuation limit"))}
        </Text>
        <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
          {PLAN_LIMIT_PRESETS.map((limit) => (
            <Button
              key={limit}
              compact
              tone={snapshot.planContinuationLimit === limit ? "primary" : "secondary"}
              disabled={!canManage || busy}
              label={limit === 0 ? m(msg("Off")) : String(limit)}
              onPress={() => void exec({ _tag: "setPlanContinuationLimit", limit })}
            />
          ))}
        </View>
      </View>

      {bots.length > 0 ? (
        <View layout={{ gap: 6 }}>
          <Text color={theme.secondary} fontSize={12}>
            {m(msg("Per-bot auto-approve overrides"))}
          </Text>
          {bots.map((bot) => {
            const selected = toAutoApproveChoice(snapshot.autoApproveOverrides[bot.id]);
            return (
              <View key={bot.id} layout={{ gap: 4 }}>
                <Text color={theme.foreground} fontSize={12} fontWeight="medium">
                  {bot.name}
                </Text>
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
            );
          })}
        </View>
      ) : null}
    </View>
  );
}

export function AgentRbacAndSafeModeSection({
  environmentId,
  bots,
}: {
  readonly environmentId: EnvironmentId;
  readonly bots: readonly OpenBotBot[];
}) {
  const m = useMessages();
  const theme = useTheme();
  const snapshotResult = useAtomValue(
    serverEnvironment.openbotAccess({ environmentId, input: {} }),
  );
  const canManage = useAtomValue(
    serverEnvironment.openbotAccessAction.permissionAtom(environmentId),
  );

  const [busy, setBusy] = useState(false);
  const [inputRev, setInputRev] = useState(0);
  const [newRoleName, setNewRoleName] = useState("");
  const [newRoleMembers, setNewRoleMembers] = useState("");
  const [safeReason, setSafeReason] = useState("");
  const [safeDetail, setSafeDetail] = useState("");

  if (AsyncResult.isFailure(snapshotResult)) {
    return (
      <Text color={theme.secondary} fontSize={12}>
        {m(msg("Could not load agent access rules."))}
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
  const everyone: Record<string, OpenBotAgentAccessLevel> = { ...snapshot.everyone };
  const roles: readonly OpenBotAgentAccessRole[] = snapshot.roles ?? [];
  const { safeMode } = snapshot;

  const exec = async (input: OpenBotAccessAction) => {
    setBusy(true);
    const res = await runAtomCommand(appAtomRegistry, serverEnvironment.openbotAccessAction, {
      environmentId,
      input,
    }).finally(() => setBusy(false));
    if (res._tag !== "Success") {
      reportOpenBotFailure(m(msg("Agent access")), res, m);
      return false;
    }
    return true;
  };

  const saveAccess = (
    nextEveryone: Record<string, OpenBotAgentAccessLevel>,
    nextRoles: readonly OpenBotAgentAccessRole[],
  ) =>
    exec({
      _tag: "saveAccess",
      serverId: snapshot.serverId,
      revision: snapshot.revision,
      everyone: nextEveryone,
      roles: [...nextRoles],
    });

  const handleCreateRole = async () => {
    const trimmedName = newRoleName.trim();
    if (!trimmedName) return;
    const memberIds = newRoleMembers
      .split(",")
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0);
    const nextRole: OpenBotAgentAccessRole = {
      id: createRoleId(),
      name: trimmedName,
      memberIds,
      agents: {},
    };
    const ok = await saveAccess(everyone, [...roles, nextRole]);
    if (ok) {
      setNewRoleName("");
      setNewRoleMembers("");
      setInputRev((rev) => rev + 1);
    }
  };

  const handleEnterSafeMode = async () => {
    const confirmed = await confirmAlert({
      title: m(msg("Enter Server Safe Mode?")),
      message: m(msg("Pauses automated bot runs, routines, and external channel bridges.")),
      confirmTitle: m(msg("Enter Safe Mode")),
      destructive: true,
    });
    if (!confirmed) return;
    const ok = await exec({
      _tag: "enterSafeMode",
      reason: safeReason.trim() || m(msg("Emergency pause from mobile")),
      ...(safeDetail.trim() ? { detail: safeDetail.trim() } : {}),
    });
    if (ok) {
      setSafeReason("");
      setSafeDetail("");
      setInputRev((rev) => rev + 1);
    }
  };

  const handleExitSafeMode = async () => {
    const confirmed = await confirmAlert({
      title: m(msg("Exit Server Safe Mode?")),
      message: m(msg("Resumes normal server operation.")),
      confirmTitle: m(msg("Exit Safe Mode")),
    });
    if (!confirmed) return;
    await exec({ _tag: "exitSafeMode" });
  };

  return (
    <View layout={{ gap: 12 }}>
      <View layout={{ gap: 8, padding: 10 }} style={{ background: theme.subtle, cornerRadius: 10 }}>
        <Text color={theme.foreground} fontSize={13} fontWeight="semibold">
          {m(msg("Server Safe Mode"))}
        </Text>
        <Text color={safeMode.active ? theme.danger : theme.secondary} fontSize={12}>
          {safeMode.active ? m(msg("Status: Active")) : m(msg("Status: Normal"))}
        </Text>
        {safeMode.active && safeMode.reason ? (
          <Text color={theme.foreground} fontSize={12} numberOfLines={0}>
            {safeMode.reason.detail
              ? `${safeMode.reason.reason}: ${safeMode.reason.detail}`
              : safeMode.reason.reason}
          </Text>
        ) : null}
        {canManage ? (
          safeMode.active ? (
            <Button
              compact
              tone="primary"
              disabled={busy}
              label={m(msg("Exit Safe Mode"))}
              onPress={() => void handleExitSafeMode()}
            />
          ) : (
            <View layout={{ gap: 6 }}>
              <View
                layout={{ paddingLeft: 10, paddingRight: 10, paddingTop: 4, paddingBottom: 4 }}
                style={{ background: theme.screen, cornerRadius: 8 }}
              >
                <TextInput
                  key={`sm-reason-${inputRev}`}
                  defaultValue={safeReason}
                  placeholder={m(msg("Reason (optional)"))}
                  onTextChanged={(e) => setSafeReason(e.text)}
                  layout={{ minHeight: 28 }}
                />
              </View>
              <View
                layout={{ paddingLeft: 10, paddingRight: 10, paddingTop: 4, paddingBottom: 4 }}
                style={{ background: theme.screen, cornerRadius: 8 }}
              >
                <TextInput
                  key={`sm-detail-${inputRev}`}
                  defaultValue={safeDetail}
                  placeholder={m(msg("Additional details (optional)"))}
                  onTextChanged={(e) => setSafeDetail(e.text)}
                  layout={{ minHeight: 28 }}
                />
              </View>
              <Button
                compact
                tone="danger"
                disabled={busy}
                label={m(msg("Enter Safe Mode"))}
                onPress={() => void handleEnterSafeMode()}
              />
            </View>
          )
        ) : null}
      </View>

      <View layout={{ gap: 8, padding: 10 }} style={{ background: theme.subtle, cornerRadius: 10 }}>
        <Text color={theme.foreground} fontSize={13} fontWeight="semibold">
          {m(msg("Agent access (RBAC)"))}
        </Text>
        <Text color={theme.secondary} fontSize={12}>
          {m(msg("Default access for everyone"))}
        </Text>
        {bots.length === 0 ? (
          <Text color={theme.secondary} fontSize={12}>
            {m(msg("No bots configured."))}
          </Text>
        ) : (
          bots.map((bot) => {
            const level: OpenBotAgentAccessLevel = everyone[bot.id] ?? "manage";
            const mine: OpenBotAgentAccessLevel = snapshot.mine[bot.id] ?? level;
            return (
              <View key={bot.id} layout={{ gap: 4 }}>
                <View
                  layout={{
                    flexDirection: "row",
                    justifyContent: "space-between",
                    alignItems: "center",
                  }}
                >
                  <Text color={theme.foreground} fontSize={12} fontWeight="medium">
                    {bot.name}
                  </Text>
                  <Text color={theme.secondary} fontSize={11}>
                    {m(msg`You: ${{ level: m(ACCESS_LABELS[mine]) }}`)}
                  </Text>
                </View>
                <SegmentedControl
                  selected={level}
                  onSelect={(nextLevel) => {
                    if (!canManage || busy) return;
                    void saveAccess({ ...everyone, [bot.id]: nextLevel }, roles);
                  }}
                  options={ACCESS_LEVELS.map((opt) => ({
                    value: opt,
                    label: m(ACCESS_LABELS[opt]),
                  }))}
                />
              </View>
            );
          })
        )}

        <Text color={theme.secondary} fontSize={12} layout={{ paddingTop: 4 }}>
          {m(msg("Access roles"))}
        </Text>
        {roles.length === 0 ? (
          <Text color={theme.secondary} fontSize={12}>
            {m(msg("No custom roles configured yet."))}
          </Text>
        ) : (
          roles.map((role) => (
            <View
              key={role.id}
              layout={{ gap: 6, padding: 8 }}
              style={{ background: theme.screen, cornerRadius: 8 }}
            >
              <View
                layout={{
                  flexDirection: "row",
                  justifyContent: "space-between",
                  alignItems: "center",
                  gap: 8,
                }}
              >
                <View layout={{ flex: 1, gap: 2 }}>
                  <Text color={theme.foreground} fontSize={13} fontWeight="semibold">
                    {role.name}
                  </Text>
                  <Text color={theme.secondary} fontSize={11} numberOfLines={2}>
                    {role.memberIds.length > 0
                      ? m(msg`Members: ${{ members: role.memberIds.join(", ") }}`)
                      : m(msg("No members assigned"))}
                  </Text>
                </View>
                {canManage ? (
                  <Button
                    compact
                    tone="danger"
                    disabled={busy}
                    label={m(msg("Delete"))}
                    onPress={() =>
                      void confirmAlert({
                        title: m(msg("Delete access role?")),
                        message: role.name,
                        confirmTitle: m(msg("Delete")),
                        destructive: true,
                      }).then((confirmed) => {
                        if (confirmed) {
                          void saveAccess(
                            everyone,
                            roles.filter((entry) => entry.id !== role.id),
                          );
                        }
                      })
                    }
                  />
                ) : null}
              </View>
              {bots.map((bot) => {
                const roleLevel: OpenBotAgentAccessLevel = role.agents[bot.id] ?? "none";
                return (
                  <View key={bot.id} layout={{ gap: 4 }}>
                    <Text color={theme.secondary} fontSize={11}>
                      {bot.name}
                    </Text>
                    <SegmentedControl
                      selected={roleLevel}
                      onSelect={(nextLevel) => {
                        if (!canManage || busy) return;
                        void saveAccess(
                          everyone,
                          roles.map((entry) =>
                            entry.id === role.id
                              ? { ...entry, agents: { ...entry.agents, [bot.id]: nextLevel } }
                              : entry,
                          ),
                        );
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
          ))
        )}

        {canManage ? (
          <View layout={{ gap: 6, paddingTop: 4 }}>
            <View
              layout={{ paddingLeft: 10, paddingRight: 10, paddingTop: 4, paddingBottom: 4 }}
              style={{ background: theme.screen, cornerRadius: 8 }}
            >
              <TextInput
                key={`rbac-name-${inputRev}`}
                defaultValue={newRoleName}
                placeholder={m(msg("Role name (e.g. Operators)"))}
                onTextChanged={(e) => setNewRoleName(e.text)}
                layout={{ minHeight: 28 }}
              />
            </View>
            <View
              layout={{ paddingLeft: 10, paddingRight: 10, paddingTop: 4, paddingBottom: 4 }}
              style={{ background: theme.screen, cornerRadius: 8 }}
            >
              <TextInput
                key={`rbac-members-${inputRev}`}
                defaultValue={newRoleMembers}
                placeholder={m(msg("Member IDs (comma-separated)"))}
                onTextChanged={(e) => setNewRoleMembers(e.text)}
                layout={{ minHeight: 28 }}
              />
            </View>
            <Button
              compact
              tone="primary"
              disabled={busy || !newRoleName.trim()}
              label={m(msg("Create role"))}
              onPress={() => void handleCreateRole()}
            />
          </View>
        ) : null}
      </View>
    </View>
  );
}
