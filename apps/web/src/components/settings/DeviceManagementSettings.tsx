import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { useNavigate } from "@tanstack/react-router";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  DEFAULT_ENTERPRISE_QUOTA_LIMITS,
  DEFAULT_PERSONAL_QUOTA_LIMITS,
  type DeviceConnectionKind,
  type DeviceEdition,
  type DeviceManagementAction,
  type DeviceManagementSnapshot,
  type DeviceQuotaMetric,
  type DeviceRemoteAccessPolicy,
  type ManagedDeviceRecord,
  type ManagedLoginClientSurface,
  type ManagedLoginSession,
} from "@t3tools/contracts/deviceManagement";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  BotIcon,
  Building2Icon,
  CheckIcon,
  GlobeIcon,
  LaptopIcon,
  MessageSquareIcon,
  MonitorSmartphoneIcon,
  PencilIcon,
  RefreshCwIcon,
  ServerIcon,
  Settings2Icon,
  ShieldCheckIcon,
  SlidersHorizontalIcon,
  SmartphoneIcon,
  TerminalIcon,
  Trash2Icon,
  UnplugIcon,
  UserIcon,
  UsersIcon,
  XIcon,
} from "lucide-react";
import type { ReactNode } from "react";
import { useState } from "react";

import { cn } from "../../lib/utils";
import { useEnvironments, usePrimaryEnvironment } from "../../state/environments";
import { formatEnvironmentQueryError } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem } from "../ui/sidebar";
import { toastManager } from "../ui/toast";
import { ToggleGroup, ToggleGroupItem } from "../ui/toggle-group";
import { FoldedSettingsSection } from "./FoldedSettingsSection";
import { useSettingsScope } from "./SettingsScopeContext";
import { SettingsPageContainer, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

export interface DeviceManagementSettingsViewProps {
  readonly snapshot: DeviceManagementSnapshot;
  readonly busy?: boolean;
  readonly canManage?: boolean;
  readonly error?: string | null;
  readonly onAction?: (action: DeviceManagementAction) => void | Promise<void>;
  readonly onOpenServerSettings?: () => void;
}

export interface DeviceManagementSettingsProps {
  readonly environmentId: EnvironmentId;
  readonly snapshot?: DeviceManagementSnapshot | null;
  readonly busy?: boolean;
  readonly canManage?: boolean;
  readonly error?: string | null;
  readonly onAction?: (action: DeviceManagementAction) => void | Promise<void>;
  readonly onOpenServerSettings?: () => void;
}

interface QuotaDraftState {
  readonly computersLimit: string;
  readonly loginDevicesLimit: string;
  readonly botsLimit: string;
  readonly remoteControlDevicesLimit: string;
  readonly imBridgesLimit: string;
}

function isDeviceEdition(value: string): value is DeviceEdition {
  return value === "personal" || value === "enterprise";
}

function isAccessPolicy(value: string): value is DeviceRemoteAccessPolicy {
  return (
    value === "full_control" || value === "view_only" || value === "cli_only" || value === "denied"
  );
}

function formatPlatformLabel(platform: string, gt: ReturnType<typeof useGT>): string {
  switch (platform) {
    case "darwin":
      return "macOS";
    case "win32":
      return "Windows";
    case "linux":
      return "Linux";
    default:
      return platform || gt`Unknown`;
  }
}

function formatConnectionLabel(kind: DeviceConnectionKind, gt: ReturnType<typeof useGT>): string {
  switch (kind) {
    case "local":
      return gt`Local`;
    case "tailscale":
      return "Tailscale";
    case "p2p":
      return "P2P";
    case "relay":
      return gt`Relay`;
  }
}

function formatSurfaceLabel(
  surface: ManagedLoginClientSurface,
  gt: ReturnType<typeof useGT>,
): string {
  switch (surface) {
    case "desktop":
      return gt`Desktop`;
    case "web":
      return gt`Web`;
    case "mobile":
      return gt`Mobile`;
    case "cli":
      return "CLI";
  }
}

function formatAccessPolicyLabel(
  policy: DeviceRemoteAccessPolicy,
  gt: ReturnType<typeof useGT>,
): string {
  switch (policy) {
    case "full_control":
      return gt`Full control`;
    case "view_only":
      return gt`View only`;
    case "cli_only":
      return gt`CLI only`;
    case "denied":
      return gt`Denied`;
  }
}

function formatTimestamp(raw: string): string {
  const parsed = Date.parse(raw);
  if (Number.isNaN(parsed)) return raw;
  return new Date(parsed).toLocaleString();
}

function quotaDraftFromSnapshot(snapshot: DeviceManagementSnapshot): QuotaDraftState {
  const toText = (limit: number | null) => (limit === null ? "" : String(limit));
  return {
    computersLimit: toText(snapshot.quotas.computers.limit),
    loginDevicesLimit: toText(snapshot.quotas.loginDevices.limit),
    botsLimit: toText(snapshot.quotas.bots.limit),
    remoteControlDevicesLimit: toText(snapshot.quotas.remoteControlDevices.limit),
    imBridgesLimit: toText(snapshot.quotas.imBridges.limit),
  };
}

function parseQuotaDraftField(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isFinite(parsed) || parsed < 0) return null;
  return parsed;
}

function SurfaceIcon({ surface }: { readonly surface: ManagedLoginClientSurface }) {
  switch (surface) {
    case "desktop":
      return <LaptopIcon className="size-4 text-muted-foreground" aria-hidden />;
    case "web":
      return <GlobeIcon className="size-4 text-muted-foreground" aria-hidden />;
    case "mobile":
      return <SmartphoneIcon className="size-4 text-muted-foreground" aria-hidden />;
    case "cli":
      return <TerminalIcon className="size-4 text-muted-foreground" aria-hidden />;
  }
}

function QuotaMetricCard({
  icon,
  label,
  metric,
}: {
  readonly icon: ReactNode;
  readonly label: ReactNode;
  readonly metric: DeviceQuotaMetric;
}) {
  const isUnlimited = metric.limit === null;
  const ratio =
    isUnlimited || metric.limit === 0
      ? 0
      : Math.min(100, Math.round((metric.used / metric.limit) * 100));
  const fillPercent = isUnlimited ? (metric.used > 0 ? 28 : 0) : ratio;
  const barTone = isUnlimited
    ? "bg-primary/65"
    : ratio >= 100
      ? "bg-destructive"
      : ratio >= 80
        ? "bg-warning"
        : "bg-primary";

  return (
    <div className="flex flex-col gap-2.5 rounded-lg border border-border/70 bg-card/60 p-3">
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
          {icon}
          <span className="truncate font-medium">{label}</span>
        </div>
        {isUnlimited ? (
          <Badge variant="secondary" size="sm">
            <T>Unlimited</T>
          </Badge>
        ) : null}
      </div>
      <div className="flex items-baseline gap-1 tabular-nums">
        <span className="text-lg font-semibold text-foreground">{metric.used}</span>
        <span className="text-xs text-muted-foreground">
          / {isUnlimited ? <T>Unlimited</T> : <Var>{metric.limit}</Var>}
        </span>
      </div>
      <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
        <div
          className={cn("h-full rounded-full transition-[width] duration-300", barTone)}
          style={{ width: `${fillPercent}%` }}
        />
      </div>
    </div>
  );
}

function DeviceRowItem({
  device,
  edition,
  members,
  disabled,
  canManage,
  onAction,
}: {
  readonly device: ManagedDeviceRecord;
  readonly edition: DeviceEdition;
  readonly members: DeviceManagementSnapshot["members"];
  readonly disabled: boolean;
  readonly canManage: boolean;
  readonly onAction: (action: DeviceManagementAction) => void | Promise<void>;
}) {
  const gt = useGT();
  const [editingRename, setEditingRename] = useState(false);
  const [nameDraft, setNameDraft] = useState(device.name);
  const [roleDraft, setRoleDraft] = useState(device.roleTag);
  const [editingMembers, setEditingMembers] = useState(false);
  const [memberSelection, setMemberSelection] = useState<readonly string[]>(
    device.assignedMemberIds,
  );

  const memberLabelMap = new Map(members.map((member) => [member.userId, member.label]));
  const isEnterprise = edition === "enterprise";

  const startRename = () => {
    setNameDraft(device.name);
    setRoleDraft(device.roleTag);
    setEditingRename(true);
  };

  const commitRename = async () => {
    const trimmed = nameDraft.trim();
    if (trimmed.length === 0) return;
    await onAction({
      _tag: "renameDevice",
      deviceId: device.deviceId,
      name: trimmed,
      roleTag: roleDraft.trim(),
    });
    setEditingRename(false);
  };

  const startMemberEdit = () => {
    setMemberSelection(device.assignedMemberIds);
    setEditingMembers(true);
  };

  const toggleMember = (userId: string, checked: boolean) => {
    setMemberSelection((prev) =>
      checked ? [...new Set([...prev, userId])] : prev.filter((id) => id !== userId),
    );
  };

  const commitMembers = async () => {
    await onAction({
      _tag: "assignDeviceMembers",
      deviceId: device.deviceId,
      memberIds: [...memberSelection],
      accessPolicy: device.accessPolicy,
    });
    setEditingMembers(false);
  };

  return (
    <div className="flex flex-col gap-3 px-4 py-3.5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex min-w-0 flex-1 items-start gap-3">
          <div className="relative mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg border border-border/70 bg-muted/40">
            <LaptopIcon className="size-4 text-foreground" aria-hidden />
            <span
              className={cn(
                "absolute -end-0.5 -bottom-0.5 size-2.5 rounded-full ring-2 ring-background",
                device.online ? "bg-success" : "bg-muted-foreground/45",
              )}
              aria-hidden
            />
          </div>
          <div className="min-w-0 flex-1 space-y-1">
            {editingRename ? (
              <div className="flex flex-wrap items-center gap-2">
                <div className="w-48">
                  <Input
                    size="sm"
                    value={nameDraft}
                    disabled={disabled}
                    aria-label={gt`Device name`}
                    onChange={(event) => setNameDraft(event.target.value)}
                  />
                </div>
                <div className="w-32">
                  <Input
                    size="sm"
                    value={roleDraft}
                    disabled={disabled}
                    placeholder={gt`Role tag`}
                    aria-label={gt`Device role tag`}
                    onChange={(event) => setRoleDraft(event.target.value)}
                  />
                </div>
                <Button
                  size="xs"
                  disabled={disabled || nameDraft.trim().length === 0}
                  onClick={() => void commitRename()}
                >
                  <CheckIcon className="size-3" aria-hidden />
                  <T>Save</T>
                </Button>
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={disabled}
                  onClick={() => setEditingRename(false)}
                >
                  <XIcon className="size-3" aria-hidden />
                  <T>Cancel</T>
                </Button>
              </div>
            ) : (
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="truncate text-sm font-medium text-foreground">{device.name}</span>
                {device.isCurrentDevice ? (
                  <Badge variant="info" size="sm">
                    <T>Current device</T>
                  </Badge>
                ) : null}
                <Badge variant={device.online ? "success" : "secondary"} size="sm">
                  {device.online ? <T>Online</T> : <T>Offline</T>}
                </Badge>
                {device.roleTag ? (
                  <Badge variant="outline" size="sm">
                    {device.roleTag}
                  </Badge>
                ) : null}
              </div>
            )}

            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
              <span>{formatPlatformLabel(device.platform, gt)}</span>
              <span>{formatConnectionLabel(device.connectionKind, gt)}</span>
              {device.desktopReady ? (
                <span>
                  <T>Desktop ready</T>
                </span>
              ) : null}
              {device.cliReady ? (
                <span>
                  <T>CLI ready</T>
                </span>
              ) : null}
              {isEnterprise ? (
                <span>
                  <T>
                    Owner: <Var>{device.ownerLabel}</Var>
                  </T>
                </span>
              ) : null}
              <span>
                <T>
                  Last seen: <Var>{formatTimestamp(device.lastSeenAt)}</Var>
                </T>
              </span>
            </div>

            {isEnterprise ? (
              <div className="flex flex-wrap items-center gap-1.5 pt-1">
                <span className="text-xs text-muted-foreground">
                  <T>Assigned:</T>
                </span>
                {device.assignedMemberIds.length === 0 ? (
                  <Badge variant="secondary" size="sm">
                    <T>All org members</T>
                  </Badge>
                ) : (
                  device.assignedMemberIds.map((memberId) => (
                    <Badge key={memberId} variant="outline" size="sm">
                      {memberLabelMap.get(memberId) ?? memberId}
                    </Badge>
                  ))
                )}
              </div>
            ) : null}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 sm:justify-end">
          {isEnterprise ? (
            <div className="w-36">
              <Select
                value={device.accessPolicy}
                disabled={disabled || !canManage}
                onValueChange={(value) => {
                  if (typeof value === "string" && isAccessPolicy(value)) {
                    void onAction({
                      _tag: "assignDeviceMembers",
                      deviceId: device.deviceId,
                      memberIds: [...device.assignedMemberIds],
                      accessPolicy: value,
                    });
                  }
                }}
              >
                <SelectTrigger size="xs" aria-label={gt`Remote access policy`}>
                  <SelectValue>
                    {(value: string) =>
                      isAccessPolicy(value) ? formatAccessPolicyLabel(value, gt) : value
                    }
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  <SelectItem value="full_control">
                    <T>Full control</T>
                  </SelectItem>
                  <SelectItem value="view_only">
                    <T>View only</T>
                  </SelectItem>
                  <SelectItem value="cli_only">
                    <T>CLI only</T>
                  </SelectItem>
                  <SelectItem value="denied">
                    <T>Denied</T>
                  </SelectItem>
                </SelectPopup>
              </Select>
            </div>
          ) : null}

          {isEnterprise && canManage ? (
            <Button
              size="xs"
              variant="outline"
              disabled={disabled}
              onClick={() => (editingMembers ? setEditingMembers(false) : startMemberEdit())}
            >
              <UsersIcon className="size-3" aria-hidden />
              <T>Members</T>
            </Button>
          ) : null}

          {canManage && !editingRename ? (
            <Button size="xs" variant="ghost" disabled={disabled} onClick={startRename}>
              <PencilIcon className="size-3" aria-hidden />
              <T>Rename</T>
            </Button>
          ) : null}

          {canManage ? (
            <Button
              size="xs"
              variant="ghost"
              disabled={disabled || device.isCurrentDevice}
              aria-label={gt`Remove device`}
              onClick={() =>
                void onAction({
                  _tag: "removeDevice",
                  deviceId: device.deviceId,
                })
              }
            >
              <Trash2Icon className="size-3" aria-hidden />
              <T>Remove</T>
            </Button>
          ) : null}
        </div>
      </div>

      {isEnterprise && editingMembers ? (
        <div className="space-y-2.5 rounded-lg border border-border/70 bg-muted/25 p-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-foreground">
              <T>Assign team members with access to this computer</T>
            </span>
            <div className="flex items-center gap-1.5">
              <Button
                size="xs"
                variant="ghost"
                disabled={disabled}
                onClick={() => setMemberSelection([])}
              >
                <T>All members</T>
              </Button>
              <Button size="xs" disabled={disabled} onClick={() => void commitMembers()}>
                <CheckIcon className="size-3" aria-hidden />
                <T>Apply</T>
              </Button>
              <Button
                size="xs"
                variant="ghost"
                disabled={disabled}
                onClick={() => setEditingMembers(false)}
              >
                <T>Cancel</T>
              </Button>
            </div>
          </div>
          {members.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              <T>No organization members loaded yet.</T>
            </p>
          ) : (
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {members.map((member) => {
                const checked = memberSelection.includes(member.userId);
                return (
                  <label
                    key={member.userId}
                    className="flex cursor-pointer items-center justify-between gap-2 rounded-md border border-border/60 bg-background/70 px-2.5 py-2 text-xs"
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <Checkbox
                        checked={checked}
                        disabled={disabled}
                        onCheckedChange={(next) => toggleMember(member.userId, next === true)}
                      />
                      <span className="truncate font-medium text-foreground">{member.label}</span>
                    </span>
                    <Badge variant="secondary" size="sm">
                      {member.role}
                    </Badge>
                  </label>
                );
              })}
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}

function LoginSessionRow({
  session,
  disabled,
  canManage,
  onRevoke,
}: {
  readonly session: ManagedLoginSession;
  readonly disabled: boolean;
  readonly canManage: boolean;
  readonly onRevoke: (sessionId: string) => void | Promise<void>;
}) {
  const gt = useGT();
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
      <div className="flex min-w-0 items-center gap-3">
        <div className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-border/70 bg-muted/40">
          <SurfaceIcon surface={session.clientSurface} />
        </div>
        <div className="min-w-0 space-y-0.5">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="truncate text-sm font-medium text-foreground">
              {session.deviceName}
            </span>
            <Badge variant="outline" size="sm">
              {formatSurfaceLabel(session.clientSurface, gt)}
            </Badge>
            {session.current ? (
              <Badge variant="success" size="sm">
                <T>Current session</T>
              </Badge>
            ) : null}
          </div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
            {session.ipHint ? <span>{session.ipHint}</span> : null}
            <span>
              <T>
                Active: <Var>{formatTimestamp(session.lastActiveAt)}</Var>
              </T>
            </span>
          </div>
        </div>
      </div>

      {canManage ? (
        <Button
          size="xs"
          variant="outline"
          disabled={disabled}
          onClick={() => void onRevoke(session.sessionId)}
        >
          <UnplugIcon className="size-3" aria-hidden />
          <T>Revoke</T>
        </Button>
      ) : null}
    </div>
  );
}

function DeviceManagementSettingsView({
  snapshot,
  busy = false,
  canManage = true,
  error = null,
  onAction,
  onOpenServerSettings,
}: DeviceManagementSettingsViewProps) {
  const gt = useGT();
  const [localBusy, setLocalBusy] = useState(false);
  const [editingQuotas, setEditingQuotas] = useState(false);
  const [quotaDraft, setQuotaDraft] = useState<QuotaDraftState | null>(null);

  const isBusy = busy || localBusy;
  const isEnterprise = snapshot.edition === "enterprise";
  const activeQuotaDraft = quotaDraft ?? quotaDraftFromSnapshot(snapshot);

  const dispatchAction = async (action: DeviceManagementAction) => {
    if (!onAction) return;
    setLocalBusy(true);
    await onAction(action);
    setLocalBusy(false);
  };

  const handleSaveQuotas = async () => {
    await dispatchAction({
      _tag: "setEnterpriseQuotas",
      computersLimit: parseQuotaDraftField(activeQuotaDraft.computersLimit),
      loginDevicesLimit: parseQuotaDraftField(activeQuotaDraft.loginDevicesLimit),
      botsLimit: parseQuotaDraftField(activeQuotaDraft.botsLimit),
      remoteControlDevicesLimit: parseQuotaDraftField(activeQuotaDraft.remoteControlDevicesLimit),
      imBridgesLimit: parseQuotaDraftField(activeQuotaDraft.imBridgesLimit),
    });
    setEditingQuotas(false);
    setQuotaDraft(null);
  };

  const editionQuotaContent = (
    <div className="space-y-4 px-4 py-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm font-semibold text-foreground">
            {isEnterprise ? <T>Enterprise Edition</T> : <T>Personal Edition</T>}
          </span>
          <Badge variant="success" size="sm">
            <T>Active</T>
          </Badge>
          <span className="text-xs text-muted-foreground">{snapshot.validLabel}</span>
          {snapshot.orgName ? (
            <Badge variant="outline" size="sm">
              {snapshot.orgName}
            </Badge>
          ) : null}
          <Badge variant="secondary" size="sm">
            {snapshot.source === "relay" ? <T>Relay synced</T> : <T>Local fallback</T>}
          </Badge>
        </div>

        {isEnterprise && canManage ? (
          <Button
            size="xs"
            variant="outline"
            disabled={isBusy}
            onClick={() => {
              if (editingQuotas) {
                setEditingQuotas(false);
                setQuotaDraft(null);
              } else {
                setQuotaDraft(quotaDraftFromSnapshot(snapshot));
                setEditingQuotas(true);
              }
            }}
          >
            <SlidersHorizontalIcon className="size-3" aria-hidden />
            {editingQuotas ? <T>Close quota editor</T> : <T>Configure org quotas</T>}
          </Button>
        ) : null}
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <QuotaMetricCard
          icon={<LaptopIcon className="size-3.5 shrink-0" aria-hidden />}
          label={<T>Computers</T>}
          metric={snapshot.quotas.computers}
        />
        <QuotaMetricCard
          icon={<SmartphoneIcon className="size-3.5 shrink-0" aria-hidden />}
          label={<T>Login devices</T>}
          metric={snapshot.quotas.loginDevices}
        />
        <QuotaMetricCard
          icon={<BotIcon className="size-3.5 shrink-0" aria-hidden />}
          label={<T>Bots</T>}
          metric={snapshot.quotas.bots}
        />
        <QuotaMetricCard
          icon={<MonitorSmartphoneIcon className="size-3.5 shrink-0" aria-hidden />}
          label={<T>Remote control</T>}
          metric={snapshot.quotas.remoteControlDevices}
        />
        <QuotaMetricCard
          icon={<MessageSquareIcon className="size-3.5 shrink-0" aria-hidden />}
          label={<T>IM bridges</T>}
          metric={snapshot.quotas.imBridges}
        />
      </div>

      {isEnterprise && editingQuotas ? (
        <div className="space-y-3 rounded-lg border border-border/70 bg-muted/25 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="space-y-0.5">
              <h3 className="text-xs font-semibold text-foreground">
                <T>Organization Quota Limits</T>
              </h3>
              <p className="text-xs text-muted-foreground">
                <T>Leave any field blank for unlimited capacity.</T>
              </p>
            </div>
            <div className="flex items-center gap-1.5">
              <Button
                size="xs"
                variant="ghost"
                disabled={isBusy}
                onClick={() =>
                  setQuotaDraft({
                    computersLimit: "",
                    loginDevicesLimit: "",
                    botsLimit: "",
                    remoteControlDevicesLimit: "",
                    imBridgesLimit: "",
                  })
                }
              >
                <T>Set all unlimited</T>
              </Button>
              <Button size="xs" disabled={isBusy} onClick={() => void handleSaveQuotas()}>
                <CheckIcon className="size-3" aria-hidden />
                <T>Save quotas</T>
              </Button>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
            <div className="space-y-1">
              <span className="text-xs text-muted-foreground">
                <T>Computers</T>
              </span>
              <Input
                size="sm"
                type="number"
                min={0}
                value={activeQuotaDraft.computersLimit}
                disabled={isBusy}
                placeholder={gt`Unlimited`}
                onChange={(event) =>
                  setQuotaDraft({ ...activeQuotaDraft, computersLimit: event.target.value })
                }
              />
            </div>
            <div className="space-y-1">
              <span className="text-xs text-muted-foreground">
                <T>Login devices</T>
              </span>
              <Input
                size="sm"
                type="number"
                min={0}
                value={activeQuotaDraft.loginDevicesLimit}
                disabled={isBusy}
                placeholder={gt`Unlimited`}
                onChange={(event) =>
                  setQuotaDraft({ ...activeQuotaDraft, loginDevicesLimit: event.target.value })
                }
              />
            </div>
            <div className="space-y-1">
              <span className="text-xs text-muted-foreground">
                <T>Bots</T>
              </span>
              <Input
                size="sm"
                type="number"
                min={0}
                value={activeQuotaDraft.botsLimit}
                disabled={isBusy}
                placeholder={gt`Unlimited`}
                onChange={(event) =>
                  setQuotaDraft({ ...activeQuotaDraft, botsLimit: event.target.value })
                }
              />
            </div>
            <div className="space-y-1">
              <span className="text-xs text-muted-foreground">
                <T>Remote control</T>
              </span>
              <Input
                size="sm"
                type="number"
                min={0}
                value={activeQuotaDraft.remoteControlDevicesLimit}
                disabled={isBusy}
                placeholder={gt`Unlimited`}
                onChange={(event) =>
                  setQuotaDraft({
                    ...activeQuotaDraft,
                    remoteControlDevicesLimit: event.target.value,
                  })
                }
              />
            </div>
            <div className="space-y-1">
              <span className="text-xs text-muted-foreground">
                <T>IM bridges</T>
              </span>
              <Input
                size="sm"
                type="number"
                min={0}
                value={activeQuotaDraft.imBridgesLimit}
                disabled={isBusy}
                placeholder={gt`Unlimited`}
                onChange={(event) =>
                  setQuotaDraft({ ...activeQuotaDraft, imBridgesLimit: event.target.value })
                }
              />
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );

  const editionToggle = (
    <ToggleGroup
      value={[snapshot.edition]}
      disabled={isBusy || !canManage}
      onValueChange={(values) => {
        const next = values[0];
        if (typeof next === "string" && isDeviceEdition(next) && next !== snapshot.edition) {
          setEditingQuotas(false);
          setQuotaDraft(null);
          void dispatchAction({
            _tag: "setEdition",
            edition: next,
            ...(next === "enterprise" && snapshot.orgId ? { orgId: snapshot.orgId } : {}),
          });
        }
      }}
    >
      <ToggleGroupItem value="personal">
        <UserIcon className="size-3.5" aria-hidden />
        <T>Personal</T>
      </ToggleGroupItem>
      <ToggleGroupItem value="enterprise">
        <Building2Icon className="size-3.5" aria-hidden />
        <T>Enterprise</T>
      </ToggleGroupItem>
    </ToggleGroup>
  );

  return (
    <div className="space-y-6">
      {error ? (
        <div
          role="alert"
          className="rounded-lg border border-destructive/40 bg-destructive/10 px-4 py-3 text-xs text-destructive"
        >
          {error}
        </div>
      ) : null}

      <SettingsSection
        id="device-relay-node"
        title={<T>Current Relay Node</T>}
        icon={<ServerIcon className="size-4 text-muted-foreground" aria-hidden />}
        description={
          <T>Assigned relay edge routing remote control, tunnel traffic, and device fleet state.</T>
        }
        headerAction={
          <div className="flex items-center gap-1.5">
            <Button
              size="xs"
              variant="ghost"
              disabled={isBusy}
              onClick={() => void dispatchAction({ _tag: "refresh" })}
            >
              <RefreshCwIcon className="size-3" aria-hidden />
              <T>Refresh</T>
            </Button>
            {onOpenServerSettings ? (
              <Button size="xs" variant="outline" onClick={onOpenServerSettings}>
                <Settings2Icon className="size-3" aria-hidden />
                <T>Server settings</T>
              </Button>
            ) : null}
          </div>
        }
      >
        <div className="flex flex-col gap-3 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between">
          {snapshot.relayNode ? (
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <Badge variant="info" size="sm">
                  <T>Assigned relay</T>
                </Badge>
                <span className="text-sm font-semibold text-foreground">
                  {snapshot.relayNode.name === "Primary Relay" ? (
                    <T>Primary relay node</T>
                  ) : (
                    snapshot.relayNode.name
                  )}
                </span>
                {snapshot.relayNode.region ? (
                  <span className="text-xs text-muted-foreground">
                    ·{" "}
                    {snapshot.relayNode.region === "Auto-assigned" ? (
                      <T>Auto-assigned</T>
                    ) : (
                      snapshot.relayNode.region
                    )}
                  </span>
                ) : null}
                <Badge variant={snapshot.relayNode.healthy ? "success" : "warning"} size="sm">
                  {snapshot.relayNode.healthy ? <T>Healthy</T> : <T>Degraded</T>}
                </Badge>
                {snapshot.relayNode.latencyMs !== null ? (
                  <Badge variant="secondary" size="sm">
                    <T>
                      <Var>{Math.round(snapshot.relayNode.latencyMs)}</Var> ms
                    </T>
                  </Badge>
                ) : null}
              </div>
            </div>
          ) : (
            <div className="space-y-1">
              <div className="flex items-center gap-1.5">
                <Badge variant="secondary" size="sm">
                  <T>Local mode</T>
                </Badge>
                <span className="text-sm font-medium text-foreground">
                  <T>No relay node assigned</T>
                </span>
              </div>
              <p className="text-xs text-muted-foreground">
                <T>
                  Configure a relay node in Server settings to synchronize devices across networks.
                </T>
              </p>
            </div>
          )}

          {snapshot.availableRelayNodes.length > 1 ? (
            <div className="w-full sm:w-56">
              <Select
                value={snapshot.relayNode?.id ?? snapshot.availableRelayNodes[0]?.id ?? ""}
                disabled={isBusy || !canManage}
                onValueChange={(value) => {
                  if (typeof value === "string" && value.length > 0) {
                    void dispatchAction({ _tag: "selectRelayNode", relayNodeId: value });
                  }
                }}
              >
                <SelectTrigger size="sm" aria-label={gt`Switch relay node`}>
                  <SelectValue>
                    {(value: string) =>
                      snapshot.availableRelayNodes.find((node) => node.id === value)?.name ?? value
                    }
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  {snapshot.availableRelayNodes.map((node) => (
                    <SelectItem key={node.id} value={node.id}>
                      {node.name} ({node.region})
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </div>
          ) : null}
        </div>
      </SettingsSection>

      {snapshot.source === "relay" ? (
        <SettingsSection
          id="device-edition-quotas"
          title={<T>Edition & Quotas</T>}
          icon={
            isEnterprise ? (
              <Building2Icon className="size-4 text-muted-foreground" aria-hidden />
            ) : (
              <UserIcon className="size-4 text-muted-foreground" aria-hidden />
            )
          }
          description={
            <T>
              Switch between Personal and Enterprise device management modes and inspect live
              resource usage.
            </T>
          }
          headerAction={editionToggle}
        >
          {editionQuotaContent}
        </SettingsSection>
      ) : (
        <FoldedSettingsSection
          id="device-edition-quotas"
          title={<T>Edition & Quotas</T>}
          summary={gt`Local mode. No cloud relay quotas active.`}
          control={editionToggle}
        >
          {editionQuotaContent}
        </FoldedSettingsSection>
      )}

      <SettingsSection
        id="device-fleet"
        title={isEnterprise ? <T>Team Computers</T> : <T>My Computers</T>}
        icon={<ShieldCheckIcon className="size-4 text-muted-foreground" aria-hidden />}
        description={
          isEnterprise ? (
            <T>
              Manage organization hosts, assign team members, and enforce per-device remote access
              policies.
            </T>
          ) : (
            <T>
              Manage computers connected to your account, edit display names and role tags, or
              remove old hosts.
            </T>
          )
        }
      >
        {snapshot.devices.length === 0 ? (
          <p className="px-4 py-4 text-xs text-muted-foreground">
            <T>No computers registered yet.</T>
          </p>
        ) : (
          <div className="divide-y divide-border/60">
            {snapshot.devices.map((device) => (
              <DeviceRowItem
                key={device.deviceId}
                device={device}
                edition={snapshot.edition}
                members={snapshot.members}
                disabled={isBusy}
                canManage={canManage}
                onAction={dispatchAction}
              />
            ))}
          </div>
        )}
      </SettingsSection>

      <SettingsSection
        id="device-login-sessions"
        title={<T>Active Login Sessions</T>}
        icon={<MonitorSmartphoneIcon className="size-4 text-muted-foreground" aria-hidden />}
        description={
          <T>Desktop, web, mobile, and CLI sessions currently signed in to this device fleet.</T>
        }
      >
        {snapshot.loginSessions.length === 0 ? (
          <p className="px-4 py-4 text-xs text-muted-foreground">
            <T>No active login sessions recorded.</T>
          </p>
        ) : (
          <div className="divide-y divide-border/60">
            {snapshot.loginSessions.map((session) => (
              <LoginSessionRow
                key={session.sessionId}
                session={session}
                disabled={isBusy}
                canManage={canManage}
                onRevoke={(sessionId) => dispatchAction({ _tag: "revokeLoginSession", sessionId })}
              />
            ))}
          </div>
        )}
      </SettingsSection>
    </div>
  );
}

function createInitialFallbackSnapshot(
  environmentId: EnvironmentId,
  labels: {
    readonly validPersonal: string;
    readonly localHost: string;
    readonly localOwner: string;
  },
): DeviceManagementSnapshot {
  const now = new Date().toISOString();
  return {
    edition: "personal",
    editionStatus: "active",
    validLabel: labels.validPersonal,
    relayNode: null,
    availableRelayNodes: [],
    quotas: {
      computers: { used: 1, limit: DEFAULT_PERSONAL_QUOTA_LIMITS.computersLimit },
      loginDevices: { used: 1, limit: DEFAULT_PERSONAL_QUOTA_LIMITS.loginDevicesLimit },
      bots: { used: 0, limit: DEFAULT_PERSONAL_QUOTA_LIMITS.botsLimit },
      remoteControlDevices: {
        used: 1,
        limit: DEFAULT_PERSONAL_QUOTA_LIMITS.remoteControlDevicesLimit,
      },
      imBridges: { used: 0, limit: DEFAULT_PERSONAL_QUOTA_LIMITS.imBridgesLimit },
    },
    devices: [
      {
        deviceId: environmentId,
        name: labels.localHost,
        platform: "darwin",
        roleTag: "primary",
        ownerUserId: "local-owner",
        ownerLabel: labels.localOwner,
        orgId: null,
        assignedMemberIds: [],
        accessPolicy: "full_control",
        online: true,
        desktopReady: true,
        cliReady: true,
        connectionKind: "local",
        lastSeenAt: now,
        createdAt: now,
        isCurrentDevice: true,
      },
    ],
    loginSessions: [
      {
        sessionId: `session:${environmentId}`,
        deviceName: labels.localHost,
        clientSurface: "desktop",
        ipHint: "127.0.0.1",
        lastActiveAt: now,
        current: true,
      },
    ],
    orgId: null,
    orgName: null,
    members: [],
    source: "local",
  };
}

function reduceFallbackSnapshot(
  current: DeviceManagementSnapshot,
  action: DeviceManagementAction,
  labels: {
    readonly validPersonal: string;
    readonly validEnterprise: string;
  },
): DeviceManagementSnapshot {
  switch (action._tag) {
    case "refresh":
      return current;
    case "setEdition": {
      const limits =
        action.edition === "enterprise"
          ? DEFAULT_ENTERPRISE_QUOTA_LIMITS
          : DEFAULT_PERSONAL_QUOTA_LIMITS;
      return {
        ...current,
        edition: action.edition,
        validLabel: action.edition === "enterprise" ? labels.validEnterprise : labels.validPersonal,
        orgId: action.edition === "enterprise" ? (action.orgId ?? current.orgId) : null,
        quotas: {
          computers: { ...current.quotas.computers, limit: limits.computersLimit },
          loginDevices: { ...current.quotas.loginDevices, limit: limits.loginDevicesLimit },
          bots: { ...current.quotas.bots, limit: limits.botsLimit },
          remoteControlDevices: {
            ...current.quotas.remoteControlDevices,
            limit: limits.remoteControlDevicesLimit,
          },
          imBridges: { ...current.quotas.imBridges, limit: limits.imBridgesLimit },
        },
      };
    }
    case "selectRelayNode": {
      const nodes = current.availableRelayNodes.map((node) => ({
        ...node,
        assigned: node.id === action.relayNodeId,
      }));
      return {
        ...current,
        availableRelayNodes: nodes,
        relayNode: nodes.find((node) => node.assigned) ?? current.relayNode,
      };
    }
    case "renameDevice":
      return {
        ...current,
        devices: current.devices.map((device) =>
          device.deviceId === action.deviceId
            ? {
                ...device,
                name: action.name.trim(),
                roleTag: action.roleTag !== undefined ? action.roleTag.trim() : device.roleTag,
              }
            : device,
        ),
      };
    case "removeDevice": {
      const devices = current.devices.filter((device) => device.deviceId !== action.deviceId);
      return {
        ...current,
        devices,
        quotas: {
          ...current.quotas,
          computers: { ...current.quotas.computers, used: devices.length },
        },
      };
    }
    case "assignDeviceMembers":
      return {
        ...current,
        devices: current.devices.map((device) =>
          device.deviceId === action.deviceId
            ? {
                ...device,
                assignedMemberIds: [...action.memberIds],
                accessPolicy: action.accessPolicy,
              }
            : device,
        ),
      };
    case "setEnterpriseQuotas":
      return {
        ...current,
        quotas: {
          computers: {
            ...current.quotas.computers,
            limit:
              action.computersLimit !== undefined
                ? action.computersLimit
                : current.quotas.computers.limit,
          },
          loginDevices: {
            ...current.quotas.loginDevices,
            limit:
              action.loginDevicesLimit !== undefined
                ? action.loginDevicesLimit
                : current.quotas.loginDevices.limit,
          },
          bots: {
            ...current.quotas.bots,
            limit: action.botsLimit !== undefined ? action.botsLimit : current.quotas.bots.limit,
          },
          remoteControlDevices: {
            ...current.quotas.remoteControlDevices,
            limit:
              action.remoteControlDevicesLimit !== undefined
                ? action.remoteControlDevicesLimit
                : current.quotas.remoteControlDevices.limit,
          },
          imBridges: {
            ...current.quotas.imBridges,
            limit:
              action.imBridgesLimit !== undefined
                ? action.imBridgesLimit
                : current.quotas.imBridges.limit,
          },
        },
      };
    case "revokeLoginSession": {
      const loginSessions = current.loginSessions.filter(
        (session) => session.sessionId !== action.sessionId,
      );
      return {
        ...current,
        loginSessions,
        quotas: {
          ...current.quotas,
          loginDevices: { ...current.quotas.loginDevices, used: loginSessions.length },
        },
      };
    }
  }
}

function LiveDeviceManagementSettings({
  environmentId,
  busy = false,
  canManage: canManageProp,
  error: errorProp = null,
  onOpenServerSettings,
}: {
  readonly environmentId: EnvironmentId;
  readonly busy?: boolean;
  readonly canManage?: boolean;
  readonly error?: string | null;
  readonly onOpenServerSettings?: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const live = useAtomValue(serverEnvironment.deviceManagement({ environmentId, input: {} }));
  const canManagePermission = useAtomValue(
    serverEnvironment.deviceManagementAction.permissionAtom(environmentId),
  );
  const runAction = useAtomCommand(serverEnvironment.deviceManagementAction, {
    reportFailure: false,
  });
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionBusy, setActionBusy] = useState(false);

  const queryError = AsyncResult.isFailure(live)
    ? formatEnvironmentQueryError(live.cause, messages)
    : null;
  const liveSnapshot = AsyncResult.getOrElse(live, () => null);
  const effectiveError = errorProp ?? actionError ?? queryError;
  const effectiveCanManage = canManageProp ?? canManagePermission;

  const handleAction = async (action: DeviceManagementAction) => {
    setActionBusy(true);
    setActionError(null);
    const res = await runAction({ environmentId, input: action });
    setActionBusy(false);
    if (res._tag === "Failure" && !isAtomCommandInterrupted(res)) {
      const err = squashAtomCommandFailure(res as never);
      const message =
        err instanceof Error && err.message.trim().length > 0
          ? err.message
          : gt`Device management action failed.`;
      setActionError(message);
      toastManager.add({
        type: "error",
        title: gt`Device management update failed`,
        description: message,
      });
    }
  };

  if (!liveSnapshot) {
    return (
      <SettingsSection
        id="device-management"
        title={<T>Device Management</T>}
        icon={<ServerIcon className="size-4 text-muted-foreground" aria-hidden />}
      >
        {effectiveError ? (
          <div
            role="alert"
            className="mx-4 my-3 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive"
          >
            {effectiveError}
          </div>
        ) : (
          <p className="px-4 py-4 text-xs text-muted-foreground">
            <T>Loading device fleet status…</T>
          </p>
        )}
      </SettingsSection>
    );
  }

  return (
    <DeviceManagementSettingsView
      snapshot={liveSnapshot}
      busy={busy || actionBusy}
      canManage={effectiveCanManage}
      error={effectiveError}
      onAction={handleAction}
      {...(onOpenServerSettings ? { onOpenServerSettings } : {})}
    />
  );
}

function ControlledDeviceManagementSettings({
  environmentId,
  snapshot,
  busy = false,
  canManage = true,
  error = null,
  onAction,
  onOpenServerSettings,
}: DeviceManagementSettingsProps) {
  const gt = useGT();
  const validPersonal = gt`Active · Personal`;
  const validEnterprise = gt`Enterprise · Managed`;
  const localHost = gt`Local Host`;
  const localOwner = gt`Local Owner`;
  const [fallbackSnapshot, setFallbackSnapshot] = useState<DeviceManagementSnapshot>(() =>
    createInitialFallbackSnapshot(environmentId, {
      validPersonal,
      localHost,
      localOwner,
    }),
  );

  if (snapshot === null) {
    return (
      <SettingsSection
        id="device-management"
        title={<T>Device Management</T>}
        icon={<ServerIcon className="size-4 text-muted-foreground" aria-hidden />}
      >
        <p className="px-4 py-4 text-xs text-muted-foreground">
          <T>Loading device fleet status…</T>
        </p>
      </SettingsSection>
    );
  }

  const resolvedSnapshot = snapshot ?? fallbackSnapshot;
  const resolvedAction =
    onAction ??
    ((action: DeviceManagementAction) => {
      setFallbackSnapshot((prev) =>
        reduceFallbackSnapshot(prev, action, {
          validPersonal,
          validEnterprise,
        }),
      );
    });

  return (
    <DeviceManagementSettingsView
      snapshot={resolvedSnapshot}
      busy={busy}
      canManage={canManage}
      error={error}
      onAction={resolvedAction}
      {...(onOpenServerSettings ? { onOpenServerSettings } : {})}
    />
  );
}

function DeviceManagementSettings(props: DeviceManagementSettingsProps) {
  if (props.snapshot === undefined && props.onAction === undefined) {
    return (
      <LiveDeviceManagementSettings
        environmentId={props.environmentId}
        {...(props.busy !== undefined ? { busy: props.busy } : {})}
        {...(props.canManage !== undefined ? { canManage: props.canManage } : {})}
        {...(props.error !== undefined ? { error: props.error } : {})}
        {...(props.onOpenServerSettings
          ? { onOpenServerSettings: props.onOpenServerSettings }
          : {})}
      />
    );
  }
  return <ControlledDeviceManagementSettings {...props} />;
}

export function DeviceManagementSettingsPanel() {
  const navigate = useNavigate();
  const setting = useSearchableSetting();
  const { environment } = useSettingsScope();
  const connected =
    environment?.connection.phase === "connected" && environment.serverConfig !== null;

  return (
    <SettingsPageContainer>
      {connected ? (
        <div id={setting("device-management").id}>
          <DeviceManagementSettings
            key={environment.environmentId}
            environmentId={environment.environmentId}
            onOpenServerSettings={() => {
              void navigate({ to: "/settings/connections" });
            }}
          />
        </div>
      ) : (
        <SettingsSection {...setting("device-management")}>
          <p className="px-4 py-3 text-sm text-muted-foreground">
            <T>Connect an environment to manage your device fleet, quotas, and login sessions.</T>
          </p>
        </SettingsSection>
      )}
    </SettingsPageContainer>
  );
}

export function AccountDevicesSidebarButton({
  compactLabel = false,
}: {
  readonly compactLabel?: boolean;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const primaryEnvironment = usePrimaryEnvironment();
  const { environments } = useEnvironments();
  const [open, setOpen] = useState(false);

  const activeEnvironment =
    primaryEnvironment?.connection.phase === "connected" && primaryEnvironment.serverConfig !== null
      ? primaryEnvironment
      : (environments.find(
          (entry) => entry.connection.phase === "connected" && entry.serverConfig !== null,
        ) ?? null);

  if (activeEnvironment === null) return null;

  return (
    <>
      <SidebarMenu>
        <SidebarMenuItem>
          <SidebarMenuButton
            aria-label={compactLabel ? gt`Account & devices` : undefined}
            title={compactLabel ? gt`Account & devices` : undefined}
            onClick={() => setOpen(true)}
          >
            <MonitorSmartphoneIcon />
            <span className={compactLabel ? "truncate max-md:sr-only" : "truncate"}>
              <T>Account & devices</T>
            </span>
          </SidebarMenuButton>
        </SidebarMenuItem>
      </SidebarMenu>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogPopup className="max-w-4xl">
          <DialogHeader>
            <DialogTitle>
              <T>Account & devices</T>
            </DialogTitle>
            <DialogDescription>
              <T>Manage your computers, active login sessions, relay node, and account quotas.</T>
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <DeviceManagementSettings
              key={activeEnvironment.environmentId}
              environmentId={activeEnvironment.environmentId}
              onOpenServerSettings={() => {
                setOpen(false);
                void navigate({ to: "/settings/connections" });
              }}
            />
          </DialogPanel>
        </DialogPopup>
      </Dialog>
    </>
  );
}
