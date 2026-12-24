import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  OpenBotAgentAccessLevel,
  OpenBotAgentAccessRole,
} from "@t3tools/contracts/openbotRuntime";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import {
  CheckCircle2Icon,
  LockIcon,
  PlusIcon,
  SaveIcon,
  ShieldAlertIcon,
  ShieldCheckIcon,
  Trash2Icon,
  UsersIcon,
} from "lucide-react";
import { useState } from "react";

import { requestConfirmDialog } from "../../confirmDialog";
import { formatEnvironmentQueryError } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

interface NamedBot {
  readonly id: string;
  readonly name: string;
}

const ACCESS_LEVEL_LABELS: Readonly<Record<OpenBotAgentAccessLevel, string>> = {
  none: msg("No access"),
  view: msg("View"),
  chat: msg("Chat"),
  manage: msg("Manage"),
};

function isAccessLevel(value: string): value is OpenBotAgentAccessLevel {
  return value === "none" || value === "view" || value === "chat" || value === "manage";
}

function autoApproveToChoice(value: boolean | undefined): "inherit" | "allow" | "ask" {
  if (value === true) return "allow";
  if (value === false) return "ask";
  return "inherit";
}

function choiceToAutoApprove(value: string): boolean | null {
  if (value === "allow") return true;
  if (value === "ask") return false;
  return null;
}

export function OpenBotApprovalAutomationSection({
  environmentId,
  bots,
}: {
  readonly environmentId: EnvironmentId;
  readonly bots: readonly NamedBot[];
}) {
  const gt = useGT();
  const messages = useMessages();
  const setting = useSearchableSetting();
  const snapshotResult = useAtomValue(
    serverEnvironment.openbotApprovalAutomation({ environmentId, input: {} }),
  );
  const canManage = useAtomValue(
    serverEnvironment.openbotApprovalAutomationAction.permissionAtom(environmentId),
  );
  const runAction = useAtomCommand(serverEnvironment.openbotApprovalAutomationAction);

  const [busy, setBusy] = useState(false);
  const [planLimitDraft, setPlanLimitDraft] = useState<string | null>(null);

  const snapshot = AsyncResult.getOrElse(snapshotResult, () => null);
  const queryError = AsyncResult.isFailure(snapshotResult)
    ? formatEnvironmentQueryError(snapshotResult.cause, messages)
    : null;

  const disabled = !canManage || busy || !snapshot;
  const planLimitValue = planLimitDraft ?? String(snapshot?.planContinuationLimit ?? 0);

  const dispatch = async (
    input: Parameters<typeof runAction>[0]["input"],
    successTitle: string,
  ) => {
    setBusy(true);
    const result = await runAction({ environmentId, input });
    setBusy(false);
    if (result._tag === "Success") {
      toastManager.add({ type: "success", title: successTitle });
    }
  };

  const commitPlanLimit = async () => {
    const raw = planLimitValue.trim();
    setPlanLimitDraft(null);
    const parsed = Number.parseInt(raw, 10);
    if (!Number.isFinite(parsed) || parsed < 0 || parsed > 20) return;
    if (snapshot && parsed === snapshot.planContinuationLimit) return;
    await dispatch(
      { _tag: "setPlanContinuationLimit", limit: parsed },
      gt`Updated plan continuation limit`,
    );
  };

  const agentIds = new Set<string>([
    ...bots.map((bot) => bot.id),
    ...Object.keys(snapshot?.autoApproveOverrides ?? {}),
  ]);
  const botNameById = new Map(bots.map((bot) => [bot.id, bot.name]));
  const rows = [...agentIds]
    .map((id) => ({ id, name: botNameById.get(id) ?? id }))
    .toSorted((left, right) => left.name.localeCompare(right.name));

  const choiceLabel = (value: string) => {
    if (value === "allow") return gt`Auto-approve`;
    if (value === "ask") return gt`Always ask`;
    return gt`Inherit default`;
  };

  return (
    <SettingsSection
      {...setting("approval-automation")}
      id="approval-automation"
      icon={<CheckCircle2Icon className="size-4 text-muted-foreground" aria-hidden />}
      description={
        <T>
          Configure automatic approval defaults, per-bot overrides, post-turn finish checks, and
          automatic plan continuation limits.
        </T>
      }
    >
      {queryError ? (
        <p role="alert" className="px-4 py-2 text-xs text-destructive">
          {queryError}
        </p>
      ) : null}

      <div className="divide-y divide-border/60">
        <SettingsRow
          title={<T>Default auto-approve</T>}
          description={
            <T>Automatically approve routine tool requests unless overridden for a specific bot.</T>
          }
          control={
            <Switch
              checked={snapshot?.defaultAutoApprove ?? false}
              disabled={disabled}
              aria-label={gt`Default auto-approve`}
              onCheckedChange={(checked) =>
                void dispatch(
                  { _tag: "setDefault", defaultAutoApprove: Boolean(checked) },
                  gt`Updated default auto-approve policy`,
                )
              }
            />
          }
        />

        <SettingsRow
          title={<T>Finish check</T>}
          description={
            <T>Verify that requested deliverables are complete before a bot finishes its turn.</T>
          }
          control={
            <Switch
              checked={snapshot?.finishCheckEnabled ?? false}
              disabled={disabled}
              aria-label={gt`Enable finish check`}
              onCheckedChange={(checked) =>
                void dispatch(
                  { _tag: "setFinishCheck", enabled: Boolean(checked) },
                  gt`Updated finish check setting`,
                )
              }
            />
          }
        />

        <SettingsRow
          title={<T>Plan continuation limit</T>}
          description={
            <T>
              Maximum automatic continuation steps when executing a multi-step plan (0 disables
              auto-continuation, max 20).
            </T>
          }
          control={
            <Input
              size="sm"
              type="number"
              min={0}
              max={20}
              className="w-24"
              disabled={disabled}
              aria-label={gt`Plan continuation limit`}
              value={planLimitValue}
              onChange={(event) => setPlanLimitDraft(event.target.value)}
              onBlur={() => void commitPlanLimit()}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  void commitPlanLimit();
                }
              }}
            />
          }
        />

        {rows.length > 0 ? (
          <div className="space-y-2 px-4 py-3">
            <div className="text-xs font-medium text-foreground">
              <T>Per-bot approval overrides</T>
            </div>
            <div className="space-y-1.5">
              {rows.map((agent) => {
                const choice = autoApproveToChoice(snapshot?.autoApproveOverrides[agent.id]);
                return (
                  <div
                    key={agent.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border/60 px-3 py-2 text-xs"
                  >
                    <span className="truncate font-medium text-foreground">{agent.name}</span>
                    <Select
                      value={choice}
                      disabled={disabled}
                      onValueChange={(value) => {
                        if (!value) return;
                        void dispatch(
                          {
                            _tag: "setAgent",
                            agentId: agent.id,
                            autoApprove: choiceToAutoApprove(value),
                          },
                          gt`Updated approval override for ${{ agent: agent.name }}`,
                        );
                      }}
                    >
                      <SelectTrigger
                        size="xs"
                        aria-label={gt`Auto-approve override for ${{ agent: agent.name }}`}
                      >
                        <SelectValue>{(selected: string) => choiceLabel(selected)}</SelectValue>
                      </SelectTrigger>
                      <SelectPopup>
                        <SelectItem value="inherit">{gt`Inherit default`}</SelectItem>
                        <SelectItem value="allow">{gt`Auto-approve`}</SelectItem>
                        <SelectItem value="ask">{gt`Always ask`}</SelectItem>
                      </SelectPopup>
                    </Select>
                  </div>
                );
              })}
            </div>
          </div>
        ) : null}
      </div>
    </SettingsSection>
  );
}

export function OpenBotRbacAndSafeModeSection({
  environmentId,
  bots,
}: {
  readonly environmentId: EnvironmentId;
  readonly bots: readonly NamedBot[];
}) {
  const gt = useGT();
  const messages = useMessages();
  const setting = useSearchableSetting();
  const accessResult = useAtomValue(serverEnvironment.openbotAccess({ environmentId, input: {} }));
  const canManage = useAtomValue(
    serverEnvironment.openbotAccessAction.permissionAtom(environmentId),
  );
  const runAction = useAtomCommand(serverEnvironment.openbotAccessAction);

  const [busy, setBusy] = useState(false);
  const [safeModeReason, setSafeModeReason] = useState("");
  const [safeModeDetail, setSafeModeDetail] = useState("");
  const [draftState, setDraftState] = useState<{
    readonly baseRevision: number;
    readonly everyone: Record<string, OpenBotAgentAccessLevel>;
    readonly roles: OpenBotAgentAccessRole[];
  } | null>(null);
  const [roleMemberDrafts, setRoleMemberDrafts] = useState<Readonly<Record<string, string>>>({});
  const [newRoleName, setNewRoleName] = useState("");
  const [newRoleMembers, setNewRoleMembers] = useState("");

  const parseMemberIds = (raw: string): string[] =>
    raw
      .split(",")
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0);

  const snapshot = AsyncResult.getOrElse(accessResult, () => null);
  const queryError = AsyncResult.isFailure(accessResult)
    ? formatEnvironmentQueryError(accessResult.cause, messages)
    : null;

  const activeDraft =
    snapshot && draftState && draftState.baseRevision === snapshot.revision ? draftState : null;
  const everyoneMap: Record<string, OpenBotAgentAccessLevel> = activeDraft?.everyone ?? {
    ...snapshot?.everyone,
  };
  const roles: OpenBotAgentAccessRole[] =
    activeDraft?.roles ??
    (snapshot?.roles ?? []).map((role) => ({
      ...role,
      memberIds: [...role.memberIds],
      agents: { ...role.agents },
    }));
  const isDirty = activeDraft !== null || Object.keys(roleMemberDrafts).length > 0;

  const botNameById = new Map(bots.map((bot) => [bot.id, bot.name]));
  const allAgentIds = new Set<string>([
    ...bots.map((bot) => bot.id),
    ...Object.keys(everyoneMap),
    ...Object.keys(snapshot?.mine ?? {}),
    ...roles.flatMap((role) => Object.keys(role.agents)),
  ]);
  const agentList = [...allAgentIds]
    .map((id) => ({ id, name: botNameById.get(id) ?? id }))
    .toSorted((left, right) => left.name.localeCompare(right.name));

  const updateDraft = (
    updater: (current: {
      readonly everyone: Record<string, OpenBotAgentAccessLevel>;
      readonly roles: OpenBotAgentAccessRole[];
    }) => {
      readonly everyone: Record<string, OpenBotAgentAccessLevel>;
      readonly roles: OpenBotAgentAccessRole[];
    },
  ) => {
    if (!snapshot) return;
    const next = updater({ everyone: everyoneMap, roles });
    setDraftState({
      baseRevision: snapshot.revision,
      everyone: next.everyone,
      roles: next.roles,
    });
  };

  const handleSaveAccess = async () => {
    if (!snapshot || !canManage) return;
    const resolvedRoles = roles.map((role) =>
      roleMemberDrafts[role.id] !== undefined
        ? { ...role, memberIds: parseMemberIds(roleMemberDrafts[role.id]!) }
        : role,
    );
    setBusy(true);
    const result = await runAction({
      environmentId,
      input: {
        _tag: "saveAccess",
        serverId: snapshot.serverId,
        revision: snapshot.revision,
        everyone: everyoneMap,
        roles: resolvedRoles,
      },
    });
    setBusy(false);
    if (result._tag === "Success") {
      setDraftState(null);
      setRoleMemberDrafts({});
      toastManager.add({ type: "success", title: gt`Saved agent access matrix` });
    }
  };

  const handleAddRole = () => {
    const trimmed = newRoleName.trim();
    if (!trimmed) return;
    const baseId = trimmed
      .toLowerCase()
      .replace(/[^a-z0-9]+/gu, "-")
      .replace(/^-+|-+$/gu, "");
    const roleId =
      baseId && !roles.some((role) => role.id === baseId)
        ? baseId
        : `role-${roles.length + 1}-${Date.now().toString(36).slice(-4)}`;
    const memberIds = newRoleMembers
      .split(",")
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0);
    updateDraft((current) => ({
      everyone: current.everyone,
      roles: [
        ...current.roles,
        {
          id: roleId,
          name: trimmed,
          memberIds,
          agents: {},
        },
      ],
    }));
    setNewRoleName("");
    setNewRoleMembers("");
  };

  const handleEnterSafeMode = async () => {
    if (!canManage) return;
    const reason = safeModeReason.trim() || gt`Manual emergency lockdown`;
    const confirmed = await Promise.resolve(
      requestConfirmDialog(
        gt`Enter Server Safe Mode? Automated bot runs and privileged actions will be paused until you exit Safe Mode.`,
        { variant: "destructive" },
      ),
    );
    if (!confirmed) return;
    setBusy(true);
    const result = await runAction({
      environmentId,
      input: {
        _tag: "enterSafeMode",
        reason,
        ...(safeModeDetail.trim() ? { detail: safeModeDetail.trim() } : {}),
      },
    });
    setBusy(false);
    if (result._tag === "Success") {
      setSafeModeReason("");
      setSafeModeDetail("");
      toastManager.add({ type: "warning", title: gt`Entered Server Safe Mode` });
    }
  };

  const handleExitSafeMode = async () => {
    if (!canManage) return;
    setBusy(true);
    const result = await runAction({
      environmentId,
      input: { _tag: "exitSafeMode" },
    });
    setBusy(false);
    if (result._tag === "Success") {
      toastManager.add({ type: "success", title: gt`Exited Server Safe Mode` });
    }
  };

  const accessLevelLabel = (value: string) =>
    isAccessLevel(value) ? messages(ACCESS_LEVEL_LABELS[value]) : value;

  return (
    <SettingsSection
      {...setting("server-safe-mode")}
      id="server-safe-mode"
      icon={<LockIcon className="size-4 text-muted-foreground" aria-hidden />}
      description={
        <T>
          Manage per-member and per-role agent access (No access, View, Chat, Manage) and trigger
          emergency Server Safe Mode.
        </T>
      }
    >
      {queryError ? (
        <p role="alert" className="px-4 py-2 text-xs text-destructive">
          {queryError}
        </p>
      ) : null}

      <div className="space-y-4 px-4 py-3">
        <div
          className={
            snapshot?.safeMode.active
              ? "space-y-2.5 rounded-lg border border-warning/50 bg-warning/10 p-3 text-xs"
              : "space-y-2.5 rounded-lg border border-border/70 p-3 text-xs"
          }
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              {snapshot?.safeMode.active ? (
                <ShieldAlertIcon className="size-4 text-warning" aria-hidden />
              ) : (
                <ShieldCheckIcon className="size-4 text-success" aria-hidden />
              )}
              <div>
                <div className="font-semibold text-foreground">
                  <T>Server Safe Mode</T>
                </div>
                <p className="text-2xs text-muted-foreground">
                  {snapshot?.safeMode.active ? (
                    <T>
                      Safe Mode is active. Privileged automation and background runs are paused.
                    </T>
                  ) : (
                    <T>
                      Normal operation. Enter Safe Mode to immediately pause automated bot runs.
                    </T>
                  )}
                </p>
              </div>
            </div>
            <Badge size="sm" variant={snapshot?.safeMode.active ? "warning" : "success"}>
              {snapshot?.safeMode.active ? <T>Safe Mode active</T> : <T>Normal</T>}
            </Badge>
          </div>

          {snapshot?.safeMode.active ? (
            <div className="space-y-2 rounded-md border border-warning/40 bg-background/70 p-2.5">
              {snapshot.safeMode.reason ? (
                <div className="space-y-0.5 text-2xs">
                  <div className="font-medium text-foreground">
                    <T>
                      Reason: <Var>{snapshot.safeMode.reason.reason}</Var>
                    </T>
                  </div>
                  {snapshot.safeMode.reason.detail ? (
                    <p className="text-muted-foreground">{snapshot.safeMode.reason.detail}</p>
                  ) : null}
                  <p className="text-muted-foreground">
                    <T>
                      Entered at{" "}
                      <Var>{new Date(snapshot.safeMode.reason.enteredAt).toLocaleString()}</Var>
                    </T>
                  </p>
                </div>
              ) : null}
              {canManage ? (
                <Button
                  type="button"
                  size="xs"
                  variant="default"
                  disabled={busy}
                  onClick={() => void handleExitSafeMode()}
                >
                  <T>Exit Safe Mode</T>
                </Button>
              ) : null}
            </div>
          ) : canManage ? (
            <div className="flex flex-wrap items-center gap-2">
              <Input
                size="sm"
                className="min-w-44 flex-1"
                value={safeModeReason}
                disabled={busy}
                aria-label={gt`Safe Mode reason`}
                placeholder={gt`Reason (e.g. Investigating runaway routine)`}
                onChange={(event) => setSafeModeReason(event.target.value)}
              />
              <Input
                size="sm"
                className="min-w-40 flex-1"
                value={safeModeDetail}
                disabled={busy}
                aria-label={gt`Safe Mode details`}
                placeholder={gt`Details (optional)`}
                onChange={(event) => setSafeModeDetail(event.target.value)}
              />
              <Button
                type="button"
                size="xs"
                variant="destructive-outline"
                disabled={busy}
                onClick={() => void handleEnterSafeMode()}
              >
                <ShieldAlertIcon className="size-3.5" aria-hidden />
                <T>Enter Safe Mode</T>
              </Button>
            </div>
          ) : null}
        </div>

        <div id="server-rbac-access" className="space-y-3 rounded-lg border border-border/70 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
              <UsersIcon className="size-3.5 text-muted-foreground" aria-hidden />
              <T>Agent access control (RBAC)</T>
              {snapshot ? (
                <Badge size="sm" variant="outline">
                  <T>
                    rev <Var>{snapshot.revision}</Var>
                  </T>
                </Badge>
              ) : null}
            </div>
            {canManage && isDirty ? (
              <div className="flex items-center gap-1.5">
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => {
                    setDraftState(null);
                    setRoleMemberDrafts({});
                  }}
                >
                  <T>Discard</T>
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant="default"
                  disabled={busy}
                  onClick={() => void handleSaveAccess()}
                >
                  <SaveIcon className="size-3" aria-hidden />
                  <T>Save access</T>
                </Button>
              </div>
            ) : null}
          </div>

          <div className="space-y-2">
            <div className="text-2xs font-medium tracking-wide text-muted-foreground uppercase">
              <T>Default access (Everyone)</T>
            </div>
            {agentList.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                <T>No bots registered on this host yet.</T>
              </p>
            ) : (
              <div className="grid gap-1.5 sm:grid-cols-2">
                {agentList.map((agent) => {
                  const level = everyoneMap[agent.id] ?? "manage";
                  return (
                    <div
                      key={agent.id}
                      className="flex items-center justify-between gap-2 rounded-md border border-border/60 px-2.5 py-1.5 text-xs"
                    >
                      <span className="truncate font-medium text-foreground">{agent.name}</span>
                      <Select
                        value={level}
                        disabled={!canManage || busy}
                        onValueChange={(value) => {
                          if (!value || !isAccessLevel(value)) return;
                          updateDraft((current) => ({
                            everyone: { ...current.everyone, [agent.id]: value },
                            roles: current.roles,
                          }));
                        }}
                      >
                        <SelectTrigger
                          size="xs"
                          aria-label={gt`Everyone access for ${{ agent: agent.name }}`}
                        >
                          <SelectValue>
                            {(selected: string) => accessLevelLabel(selected)}
                          </SelectValue>
                        </SelectTrigger>
                        <SelectPopup>
                          <SelectItem value="none">{messages(ACCESS_LEVEL_LABELS.none)}</SelectItem>
                          <SelectItem value="view">{messages(ACCESS_LEVEL_LABELS.view)}</SelectItem>
                          <SelectItem value="chat">{messages(ACCESS_LEVEL_LABELS.chat)}</SelectItem>
                          <SelectItem value="manage">
                            {messages(ACCESS_LEVEL_LABELS.manage)}
                          </SelectItem>
                        </SelectPopup>
                      </Select>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <div className="space-y-2.5 border-t border-border/60 pt-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-2xs font-medium tracking-wide text-muted-foreground uppercase">
                <T>Custom roles &amp; member access</T>
              </div>
              {canManage ? (
                <div className="flex flex-wrap items-center gap-1.5">
                  <Input
                    size="sm"
                    className="w-36"
                    value={newRoleName}
                    disabled={busy}
                    aria-label={gt`New role name`}
                    placeholder={gt`Role name (e.g. Ops)`}
                    onChange={(event) => setNewRoleName(event.target.value)}
                  />
                  <Input
                    size="sm"
                    className="w-44"
                    value={newRoleMembers}
                    disabled={busy}
                    aria-label={gt`Role member IDs`}
                    placeholder={gt`Member IDs (comma-separated)`}
                    onChange={(event) => setNewRoleMembers(event.target.value)}
                  />
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={busy || !newRoleName.trim()}
                    onClick={handleAddRole}
                  >
                    <PlusIcon className="size-3" aria-hidden />
                    <T>Add role</T>
                  </Button>
                </div>
              ) : null}
            </div>

            {roles.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                <T>
                  No custom roles configured. Add a role to grant specific members chat or manage
                  access per bot.
                </T>
              </p>
            ) : (
              <div className="space-y-2">
                {roles.map((role, roleIndex) => (
                  <div
                    key={role.id}
                    className="space-y-2 rounded-md border border-border/60 p-2.5 text-xs"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                        <span className="font-semibold text-foreground">{role.name}</span>
                        <span className="font-mono text-2xs text-muted-foreground">{role.id}</span>
                      </div>
                      {canManage ? (
                        <Button
                          type="button"
                          size="xs"
                          variant="ghost-destructive"
                          disabled={busy}
                          aria-label={gt`Remove role ${{ role: role.name }}`}
                          onClick={() => {
                            setRoleMemberDrafts((prev) => {
                              if (!(role.id in prev)) return prev;
                              const next = { ...prev };
                              delete next[role.id];
                              return next;
                            });
                            updateDraft((current) => ({
                              everyone: current.everyone,
                              roles: current.roles.filter((item) => item.id !== role.id),
                            }));
                          }}
                        >
                          <Trash2Icon className="size-3.5" aria-hidden />
                        </Button>
                      ) : null}
                    </div>

                    <Input
                      size="sm"
                      disabled={!canManage || busy}
                      aria-label={gt`Members for role ${{ role: role.name }}`}
                      placeholder={gt`Member IDs (comma-separated)`}
                      value={roleMemberDrafts[role.id] ?? role.memberIds.join(", ")}
                      onChange={(event) => {
                        const raw = event.target.value;
                        setRoleMemberDrafts((prev) => ({ ...prev, [role.id]: raw }));
                        const memberIds = parseMemberIds(raw);
                        updateDraft((current) => ({
                          everyone: current.everyone,
                          roles: current.roles.map((entry, idx) =>
                            idx === roleIndex ? { ...entry, memberIds } : entry,
                          ),
                        }));
                      }}
                      onBlur={() => {
                        const raw = roleMemberDrafts[role.id];
                        if (raw === undefined) return;
                        const memberIds = parseMemberIds(raw);
                        updateDraft((current) => ({
                          everyone: current.everyone,
                          roles: current.roles.map((entry, idx) =>
                            idx === roleIndex ? { ...entry, memberIds } : entry,
                          ),
                        }));
                        setRoleMemberDrafts((prev) => {
                          if (!(role.id in prev)) return prev;
                          const next = { ...prev };
                          delete next[role.id];
                          return next;
                        });
                      }}
                    />

                    {agentList.length > 0 ? (
                      <div className="grid gap-1.5 sm:grid-cols-2">
                        {agentList.map((agent) => {
                          const level = role.agents[agent.id] ?? "none";
                          return (
                            <div
                              key={agent.id}
                              className="flex items-center justify-between gap-2 rounded border border-border/50 px-2 py-1"
                            >
                              <span className="truncate text-2xs font-medium text-foreground">
                                {agent.name}
                              </span>
                              <Select
                                value={level}
                                disabled={!canManage || busy}
                                onValueChange={(value) => {
                                  if (!value || !isAccessLevel(value)) return;
                                  updateDraft((current) => ({
                                    everyone: current.everyone,
                                    roles: current.roles.map((entry, idx) =>
                                      idx === roleIndex
                                        ? {
                                            ...entry,
                                            agents: { ...entry.agents, [agent.id]: value },
                                          }
                                        : entry,
                                    ),
                                  }));
                                }}
                              >
                                <SelectTrigger
                                  size="xs"
                                  aria-label={gt`${{ role: role.name }} access for ${{ agent: agent.name }}`}
                                >
                                  <SelectValue>
                                    {(selected: string) => accessLevelLabel(selected)}
                                  </SelectValue>
                                </SelectTrigger>
                                <SelectPopup>
                                  <SelectItem value="none">
                                    {messages(ACCESS_LEVEL_LABELS.none)}
                                  </SelectItem>
                                  <SelectItem value="view">
                                    {messages(ACCESS_LEVEL_LABELS.view)}
                                  </SelectItem>
                                  <SelectItem value="chat">
                                    {messages(ACCESS_LEVEL_LABELS.chat)}
                                  </SelectItem>
                                  <SelectItem value="manage">
                                    {messages(ACCESS_LEVEL_LABELS.manage)}
                                  </SelectItem>
                                </SelectPopup>
                              </Select>
                            </div>
                          );
                        })}
                      </div>
                    ) : null}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </SettingsSection>
  );
}
