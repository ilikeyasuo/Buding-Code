import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import {
  OPENBOT_ADMIN_POLICY_LIMITS,
  type EnvironmentId,
  type OpenBotAdminPoliciesSnapshot,
  type OpenBotAgentPolicyOverrides,
  type OpenBotNotificationRule,
  type OpenBotServerAuditEntry,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  BellIcon,
  PlusIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  SaveIcon,
  ScrollTextIcon,
  SearchIcon,
  ShieldIcon,
  Trash2Icon,
  UsersIcon,
} from "lucide-react";
import { useState } from "react";

import { requestConfirmDialog } from "../../confirmDialog";
import { useOpenBotEnvironments } from "../../state/botProjects";
import { formatEnvironmentQueryError } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../ui/table";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { ToggleGroup, ToggleGroupItem } from "../ui/toggle-group";
import {
  OpenBotApprovalAutomationSection,
  OpenBotRbacAndSafeModeSection,
} from "./OpenBotRuntimeGovernanceSections";
import { SettingsRow, SettingsSection } from "./settingsLayout";

export type OpenBotNotificationDefault = "all" | "mentions" | "muted";

export interface OpenBotAdminPoliciesValue {
  readonly sharedPersonality: string;
  readonly sharedInstructions: string;
  readonly timezoneOverride: string;
  readonly maxTurnsPerRun: number;
  readonly maxAgents: number | null;
  readonly browsingMemoryEnabled: boolean;
  readonly showAcpNotes: boolean;
  readonly defaultLocale: string;
  readonly notificationDefault: OpenBotNotificationDefault;
  readonly notificationSound: boolean;
}

const DEFAULT_OPENBOT_ADMIN_POLICIES: OpenBotAdminPoliciesValue = {
  sharedPersonality: "",
  sharedInstructions: "",
  timezoneOverride: "",
  maxTurnsPerRun: 25,
  maxAgents: null,
  browsingMemoryEnabled: true,
  showAcpNotes: false,
  defaultLocale: "",
  notificationDefault: "all",
  notificationSound: true,
};

export type OpenBotAuditOutcome = "allowed" | "denied" | "error" | "info";

export interface OpenBotAuditLogEntry {
  readonly id: string;
  readonly timestamp: string;
  readonly actor: string;
  readonly action: string;
  readonly target: string;
  readonly outcome: OpenBotAuditOutcome;
  readonly detail?: string | null;
}

export interface OpenBotNamedEntity {
  readonly id: string;
  readonly name: string;
}

export interface OpenBotAdminPoliciesSettingsProps {
  readonly environmentId?: EnvironmentId;
  readonly policies?: OpenBotAdminPoliciesValue;
  readonly notificationExceptions?: Readonly<Record<string, OpenBotNotificationRule>>;
  readonly agentAccessMatrix?: Readonly<Record<string, OpenBotAgentPolicyOverrides>>;
  readonly bots?: readonly OpenBotNamedEntity[];
  readonly channels?: readonly OpenBotNamedEntity[];
  readonly browserProfiles?: readonly OpenBotNamedEntity[];
  readonly auditEntries?: readonly OpenBotAuditLogEntry[];
  readonly busy?: boolean;
  readonly saving?: boolean;
  readonly canManage?: boolean;
  readonly onSavePolicies?: (
    next: OpenBotAdminPoliciesValue,
  ) => void | boolean | Promise<void | boolean>;
  readonly onSetNotificationException?: (
    scopeKey: string,
    rule: OpenBotNotificationRule,
  ) => void | boolean | Promise<void | boolean>;
  readonly onRemoveNotificationException?: (
    scopeKey: string,
  ) => void | boolean | Promise<void | boolean>;
  readonly onSetAgentOverrides?: (
    agentId: string,
    overrides: OpenBotAgentPolicyOverrides | null,
  ) => void | boolean | Promise<void | boolean>;
  readonly onRefreshAuditLog?: () => void | Promise<void>;
  readonly onClearAuditLog?: () => void | boolean | Promise<void | boolean>;
}

const EMPTY_AUDIT_ENTRIES: readonly OpenBotAuditLogEntry[] = [];
const EMPTY_ENTITIES: readonly OpenBotNamedEntity[] = [];
const EMPTY_NOTIFICATION_EXCEPTIONS: Readonly<Record<string, OpenBotNotificationRule>> = {};
const EMPTY_AGENT_ACCESS_MATRIX: Readonly<Record<string, OpenBotAgentPolicyOverrides>> = {};

const MIN_TURNS_PER_RUN = 1;
const MAX_TURNS_PER_RUN = OPENBOT_ADMIN_POLICY_LIMITS.maxTurnsPerRun;
const MIN_AGENTS = 1;
const MAX_AGENTS = OPENBOT_ADMIN_POLICY_LIMITS.maxAgents;
const CUSTOM_SCOPE_OPTION = "__custom__";

type TriStateOverride = "inherit" | "allow" | "deny";

function isNotificationDefault(value: string): value is OpenBotNotificationDefault {
  return value === "all" || value === "mentions" || value === "muted";
}

function isTriStateOverride(value: string): value is TriStateOverride {
  return value === "inherit" || value === "allow" || value === "deny";
}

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

function hasAnyAgentOverride(overrides: OpenBotAgentPolicyOverrides | undefined): boolean {
  if (!overrides) return false;
  return (
    overrides.allowComputerUse !== undefined ||
    overrides.allowNewChat !== undefined ||
    overrides.allowExternalMessaging !== undefined ||
    (overrides.browserProfileId !== undefined && overrides.browserProfileId !== null) ||
    (overrides.voiceId !== undefined && overrides.voiceId !== null) ||
    (overrides.accentColor !== undefined && overrides.accentColor !== null)
  );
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
  return hasAnyAgentOverride(cleaned) ? cleaned : null;
}

function samePolicies(left: OpenBotAdminPoliciesValue, right: OpenBotAdminPoliciesValue): boolean {
  return (
    left.sharedPersonality === right.sharedPersonality &&
    left.sharedInstructions === right.sharedInstructions &&
    left.timezoneOverride === right.timezoneOverride &&
    left.maxTurnsPerRun === right.maxTurnsPerRun &&
    left.maxAgents === right.maxAgents &&
    left.browsingMemoryEnabled === right.browsingMemoryEnabled &&
    left.showAcpNotes === right.showAcpNotes &&
    left.defaultLocale === right.defaultLocale &&
    left.notificationDefault === right.notificationDefault &&
    left.notificationSound === right.notificationSound
  );
}

function omitRecordKey<T>(record: Readonly<Record<string, T>>, key: string): Record<string, T> {
  return Object.fromEntries(Object.entries(record).filter(([entryKey]) => entryKey !== key));
}

function clampTurns(raw: string, fallback: number): number {
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(MAX_TURNS_PER_RUN, Math.max(MIN_TURNS_PER_RUN, parsed));
}

function parseMaxAgents(raw: string, fallback: number | null): number | null {
  if (raw.trim().length === 0) return null;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(MAX_AGENTS, Math.max(MIN_AGENTS, parsed));
}

function formatAuditTimestamp(raw: string): string {
  const parsed = Date.parse(raw);
  if (Number.isNaN(parsed)) return raw;
  return new Date(parsed).toLocaleString();
}

function AuditOutcomeBadge({ outcome }: { readonly outcome: OpenBotAuditOutcome }) {
  switch (outcome) {
    case "allowed":
      return (
        <Badge variant="success" size="sm">
          <T>Allowed</T>
        </Badge>
      );
    case "denied":
      return (
        <Badge variant="warning" size="sm">
          <T>Denied</T>
        </Badge>
      );
    case "error":
      return (
        <Badge variant="error" size="sm">
          <T>Error</T>
        </Badge>
      );
    case "info":
      return (
        <Badge variant="info" size="sm">
          <T>Info</T>
        </Badge>
      );
  }
}

function AgentAccessMatrixRow({
  agentId,
  agentName,
  overrides,
  browserProfiles,
  canManage,
  disabled,
  onSaveOverrides,
}: {
  readonly agentId: string;
  readonly agentName: string;
  readonly overrides: OpenBotAgentPolicyOverrides | undefined;
  readonly browserProfiles: readonly OpenBotNamedEntity[];
  readonly canManage: boolean;
  readonly disabled: boolean;
  readonly onSaveOverrides: (
    agentId: string,
    next: OpenBotAgentPolicyOverrides | null,
  ) => Promise<boolean>;
}) {
  const gt = useGT();
  const committedBrowserProfile = overrides?.browserProfileId ?? "";
  const committedVoiceId = overrides?.voiceId ?? "";
  const committedAccentColor = overrides?.accentColor ?? "";

  const [metaDraft, setMetaDraft] = useState<{
    readonly browserProfileId: string;
    readonly voiceId: string;
    readonly accentColor: string;
  } | null>(null);
  const [savingRow, setSavingRow] = useState(false);

  const browserProfileId = metaDraft?.browserProfileId ?? committedBrowserProfile;
  const voiceId = metaDraft?.voiceId ?? committedVoiceId;
  const accentColor = metaDraft?.accentColor ?? committedAccentColor;
  const metaDirty =
    metaDraft !== null &&
    (metaDraft.browserProfileId !== committedBrowserProfile ||
      metaDraft.voiceId !== committedVoiceId ||
      metaDraft.accentColor !== committedAccentColor);

  const customized = hasAnyAgentOverride(overrides);
  const rowDisabled = !canManage || disabled || savingRow;

  const triStateLabel = (value: string) => {
    switch (value) {
      case "allow":
        return gt`Allow`;
      case "deny":
        return gt`Deny`;
      default:
        return gt`Inherit`;
    }
  };

  const commitOverrides = async (next: OpenBotAgentPolicyOverrides | null) => {
    setSavingRow(true);
    const ok = await onSaveOverrides(agentId, next);
    setSavingRow(false);
    return ok;
  };

  const updatePermission = async (
    field: "allowComputerUse" | "allowNewChat" | "allowExternalMessaging",
    raw: string | null,
  ) => {
    if (!raw || !isTriStateOverride(raw)) return;
    const nextValue = triStateToBoolean(raw);
    const merged: OpenBotAgentPolicyOverrides = {
      ...overrides,
      ...(nextValue === undefined ? { [field]: undefined } : { [field]: nextValue }),
    };
    await commitOverrides(cleanAgentOverrides(merged));
  };

  const handleSaveMeta = async () => {
    const trimmedBrowser = browserProfileId.trim();
    const trimmedVoice = voiceId.trim();
    const trimmedAccent = accentColor.trim();
    const merged: OpenBotAgentPolicyOverrides = {
      ...overrides,
      browserProfileId: trimmedBrowser.length > 0 ? trimmedBrowser : null,
      voiceId: trimmedVoice.length > 0 ? trimmedVoice : null,
      accentColor: trimmedAccent.length > 0 ? trimmedAccent : null,
    };
    const ok = await commitOverrides(cleanAgentOverrides(merged));
    if (ok) setMetaDraft(null);
  };

  const handleReset = async () => {
    const ok = await commitOverrides(null);
    if (ok) setMetaDraft(null);
  };

  const updateMetaField = (
    field: "browserProfileId" | "voiceId" | "accentColor",
    value: string,
  ) => {
    setMetaDraft({
      browserProfileId,
      voiceId,
      accentColor,
      [field]: value,
    });
  };

  return (
    <div className="space-y-2.5 rounded-lg border border-border/70 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate text-xs font-medium text-foreground">{agentName}</span>
          {agentName !== agentId ? (
            <span className="truncate font-mono text-2xs text-muted-foreground">{agentId}</span>
          ) : null}
          <Badge size="sm" variant={customized ? "info" : "outline"}>
            {customized ? <T>Custom</T> : <T>Default</T>}
          </Badge>
        </div>
        {canManage && customized ? (
          <Button
            size="xs"
            variant="ghost"
            disabled={rowDisabled}
            onClick={() => void handleReset()}
          >
            <RotateCcwIcon className="size-3" aria-hidden />
            <T>Reset</T>
          </Button>
        ) : null}
      </div>

      <div className="grid gap-2 sm:grid-cols-3">
        <div className="space-y-1">
          <div className="text-2xs font-medium text-muted-foreground">
            <T>Computer Use</T>
          </div>
          <Select
            value={booleanToTriState(overrides?.allowComputerUse)}
            disabled={rowDisabled}
            onValueChange={(value) => void updatePermission("allowComputerUse", value)}
          >
            <SelectTrigger
              size="xs"
              aria-label={gt`Computer Use override for ${{ agent: agentName }}`}
            >
              <SelectValue>{(value: string) => triStateLabel(value)}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              <SelectItem value="inherit">
                <T>Inherit</T>
              </SelectItem>
              <SelectItem value="allow">
                <T>Allow</T>
              </SelectItem>
              <SelectItem value="deny">
                <T>Deny</T>
              </SelectItem>
            </SelectPopup>
          </Select>
        </div>

        <div className="space-y-1">
          <div className="text-2xs font-medium text-muted-foreground">
            <T>New Chat</T>
          </div>
          <Select
            value={booleanToTriState(overrides?.allowNewChat)}
            disabled={rowDisabled}
            onValueChange={(value) => void updatePermission("allowNewChat", value)}
          >
            <SelectTrigger size="xs" aria-label={gt`New Chat override for ${{ agent: agentName }}`}>
              <SelectValue>{(value: string) => triStateLabel(value)}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              <SelectItem value="inherit">
                <T>Inherit</T>
              </SelectItem>
              <SelectItem value="allow">
                <T>Allow</T>
              </SelectItem>
              <SelectItem value="deny">
                <T>Deny</T>
              </SelectItem>
            </SelectPopup>
          </Select>
        </div>

        <div className="space-y-1">
          <div className="text-2xs font-medium text-muted-foreground">
            <T>External Messaging</T>
          </div>
          <Select
            value={booleanToTriState(overrides?.allowExternalMessaging)}
            disabled={rowDisabled}
            onValueChange={(value) => void updatePermission("allowExternalMessaging", value)}
          >
            <SelectTrigger
              size="xs"
              aria-label={gt`External Messaging override for ${{ agent: agentName }}`}
            >
              <SelectValue>{(value: string) => triStateLabel(value)}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              <SelectItem value="inherit">
                <T>Inherit</T>
              </SelectItem>
              <SelectItem value="allow">
                <T>Allow</T>
              </SelectItem>
              <SelectItem value="deny">
                <T>Deny</T>
              </SelectItem>
            </SelectPopup>
          </Select>
        </div>
      </div>

      <details className="text-xs">
        <summary className="cursor-pointer text-muted-foreground select-none hover:text-foreground">
          <T>Runtime overrides (browser profile, voice, accent color)</T>
        </summary>
        <div className="mt-2 grid gap-2 sm:grid-cols-3">
          <div className="space-y-1">
            <div className="text-2xs font-medium text-muted-foreground">
              <T>Browser profile</T>
            </div>
            <Select
              value={browserProfileId || "__inherit__"}
              disabled={rowDisabled}
              onValueChange={(value) => {
                if (value === null) return;
                updateMetaField("browserProfileId", value === "__inherit__" ? "" : value);
              }}
            >
              <SelectTrigger
                size="xs"
                aria-label={gt`Browser Profile ID for ${{ agent: agentName }}`}
              >
                <SelectValue>
                  {(value: string) => {
                    if (value === "__inherit__" || value === "") return gt`Inherit default`;
                    if (value === "shared") return gt`Shared browser`;
                    if (value === "agent") return gt`Dedicated per bot`;
                    const match = browserProfiles.find((profile) => profile.id === value);
                    return match ? match.name : value;
                  }}
                </SelectValue>
              </SelectTrigger>
              <SelectPopup>
                <SelectItem value="__inherit__">{gt`Inherit default`}</SelectItem>
                <SelectItem value="shared">{gt`Shared browser`}</SelectItem>
                <SelectItem value="agent">{gt`Dedicated per bot`}</SelectItem>
                {browserProfiles.map((profile) => (
                  <SelectItem key={profile.id} value={profile.id}>
                    {profile.name}
                  </SelectItem>
                ))}
                {browserProfileId &&
                browserProfileId !== "shared" &&
                browserProfileId !== "agent" &&
                !browserProfiles.some((profile) => profile.id === browserProfileId) ? (
                  <SelectItem value={browserProfileId}>{browserProfileId}</SelectItem>
                ) : null}
              </SelectPopup>
            </Select>
          </div>
          <div className="space-y-1">
            <div className="text-2xs font-medium text-muted-foreground">
              <T>Voice ID</T>
            </div>
            <Input
              size="sm"
              value={voiceId}
              disabled={rowDisabled}
              aria-label={gt`Voice ID for ${{ agent: agentName }}`}
              placeholder={gt`Inherit default`}
              onChange={(event) => updateMetaField("voiceId", event.target.value)}
            />
          </div>
          <div className="space-y-1">
            <div className="text-2xs font-medium text-muted-foreground">
              <T>Accent Color</T>
            </div>
            <Input
              size="sm"
              value={accentColor}
              disabled={rowDisabled}
              aria-label={gt`Accent Color for ${{ agent: agentName }}`}
              placeholder={gt`e.g. #3b82f6`}
              onChange={(event) => updateMetaField("accentColor", event.target.value)}
            />
          </div>
        </div>
        {canManage && metaDirty ? (
          <div className="mt-2 flex items-center justify-end gap-1.5">
            <Button
              size="xs"
              variant="ghost"
              disabled={savingRow}
              onClick={() => setMetaDraft(null)}
            >
              <T>Cancel</T>
            </Button>
            <Button
              size="xs"
              variant="outline"
              disabled={rowDisabled}
              onClick={() => void handleSaveMeta()}
            >
              <SaveIcon className="size-3" aria-hidden />
              <T>Save overrides</T>
            </Button>
          </div>
        ) : null}
      </details>
    </div>
  );
}

function OpenBotAdminPoliciesSettings({
  policies,
  notificationExceptions,
  agentAccessMatrix,
  bots = EMPTY_ENTITIES,
  channels = EMPTY_ENTITIES,
  browserProfiles = EMPTY_ENTITIES,
  auditEntries = EMPTY_AUDIT_ENTRIES,
  busy = false,
  saving = false,
  canManage = true,
  onSavePolicies,
  onSetNotificationException,
  onRemoveNotificationException,
  onSetAgentOverrides,
  onRefreshAuditLog,
  onClearAuditLog,
}: OpenBotAdminPoliciesSettingsProps) {
  const gt = useGT();
  const [localSaved, setLocalSaved] = useState<OpenBotAdminPoliciesValue>(
    policies ?? DEFAULT_OPENBOT_ADMIN_POLICIES,
  );
  const [localExceptions, setLocalExceptions] = useState<
    Readonly<Record<string, OpenBotNotificationRule>>
  >(notificationExceptions ?? EMPTY_NOTIFICATION_EXCEPTIONS);
  const [localMatrix, setLocalMatrix] = useState<
    Readonly<Record<string, OpenBotAgentPolicyOverrides>>
  >(agentAccessMatrix ?? EMPTY_AGENT_ACCESS_MATRIX);
  const [draft, setDraft] = useState<OpenBotAdminPoliciesValue | null>(null);
  const [localSaving, setLocalSaving] = useState(false);
  const [exceptionBusy, setExceptionBusy] = useState(false);
  const [clearingAudit, setClearingAudit] = useState(false);
  const [auditSearch, setAuditSearch] = useState("");
  const [outcomeFilter, setOutcomeFilter] = useState<OpenBotAuditOutcome | "all">("all");

  const [selectedScopeOption, setSelectedScopeOption] = useState<string>("");
  const [customScopeKey, setCustomScopeKey] = useState("");
  const [newExceptionMode, setNewExceptionMode] = useState<OpenBotNotificationDefault>("muted");
  const [newExceptionSound, setNewExceptionSound] = useState(false);
  const [customAgentIdDraft, setCustomAgentIdDraft] = useState("");

  const committed = policies ?? localSaved;
  const current = draft ?? committed;
  const effectiveExceptions = notificationExceptions ?? localExceptions;
  const effectiveMatrix = agentAccessMatrix ?? localMatrix;
  const isDirty = draft !== null && !samePolicies(draft, committed);
  const isSaving = saving || localSaving;
  const controlsDisabled = !canManage || busy || isSaving;

  const updateDraft = (patch: Partial<OpenBotAdminPoliciesValue>) => {
    setDraft({ ...current, ...patch });
  };

  const handleSave = async () => {
    const normalized: OpenBotAdminPoliciesValue = {
      ...current,
      sharedPersonality: current.sharedPersonality.trim(),
      sharedInstructions: current.sharedInstructions.trim(),
      timezoneOverride: current.timezoneOverride.trim(),
      defaultLocale: current.defaultLocale.trim(),
      maxTurnsPerRun: Math.min(
        MAX_TURNS_PER_RUN,
        Math.max(MIN_TURNS_PER_RUN, Math.round(current.maxTurnsPerRun)),
      ),
      maxAgents:
        current.maxAgents === null
          ? null
          : Math.min(MAX_AGENTS, Math.max(MIN_AGENTS, Math.round(current.maxAgents))),
    };
    if (onSavePolicies) {
      setLocalSaving(true);
      const saved = await onSavePolicies(normalized);
      setLocalSaving(false);
      if (saved === false) return;
    } else {
      setLocalSaved(normalized);
    }
    setDraft(null);
  };

  const modeLabel = (mode: string) => {
    switch (mode) {
      case "all":
        return gt`All`;
      case "mentions":
        return gt`Mentions only`;
      case "muted":
        return gt`Muted`;
      default:
        return mode;
    }
  };

  const botNameById = new Map(bots.map((bot) => [bot.id, bot.name]));
  const channelNameById = new Map(channels.map((channel) => [channel.id, channel.name]));

  const describeScopeKey = (
    scopeKey: string,
  ): { readonly kind: "bot" | "channel" | "scope"; readonly label: string } => {
    if (scopeKey.startsWith("agent:")) {
      const id = scopeKey.slice("agent:".length);
      return { kind: "bot", label: botNameById.get(id) ?? id };
    }
    if (scopeKey.startsWith("channel:")) {
      const id = scopeKey.slice("channel:".length);
      const name = channelNameById.get(id);
      return { kind: "channel", label: name ? `#${name}` : id };
    }
    return { kind: "scope", label: scopeKey };
  };

  const scopeCandidates = [
    ...bots.map((bot) => ({
      value: `agent:${bot.id}`,
      label: gt`Bot: ${{ name: bot.name }}`,
    })),
    ...channels.map((channel) => ({
      value: `channel:${channel.id}`,
      label: gt`Channel: #${{ name: channel.name }}`,
    })),
  ].filter((candidate) => !(candidate.value in effectiveExceptions));

  const effectiveSelectedScope =
    selectedScopeOption === CUSTOM_SCOPE_OPTION ||
    scopeCandidates.some((candidate) => candidate.value === selectedScopeOption)
      ? selectedScopeOption
      : (scopeCandidates[0]?.value ?? CUSTOM_SCOPE_OPTION);

  const resolvedNewScopeKey =
    effectiveSelectedScope === CUSTOM_SCOPE_OPTION ? customScopeKey.trim() : effectiveSelectedScope;

  const handleSetException = async (scopeKey: string, rule: OpenBotNotificationRule) => {
    const trimmed = scopeKey.trim();
    if (trimmed.length === 0) return false;
    if (onSetNotificationException) {
      setExceptionBusy(true);
      const saved = await onSetNotificationException(trimmed, rule);
      setExceptionBusy(false);
      return saved !== false;
    }
    setLocalExceptions((prev) => ({ ...prev, [trimmed]: rule }));
    return true;
  };

  const handleRemoveException = async (scopeKey: string) => {
    if (onRemoveNotificationException) {
      setExceptionBusy(true);
      await onRemoveNotificationException(scopeKey);
      setExceptionBusy(false);
      return;
    }
    setLocalExceptions((prev) => omitRecordKey(prev, scopeKey));
  };

  const handleAddException = async () => {
    if (resolvedNewScopeKey.length === 0) return;
    const ok = await handleSetException(resolvedNewScopeKey, {
      mode: newExceptionMode,
      sound: newExceptionSound,
    });
    if (ok) {
      setCustomScopeKey("");
      setSelectedScopeOption("");
    }
  };

  const handleSaveAgentOverrides = async (
    agentId: string,
    overrides: OpenBotAgentPolicyOverrides | null,
  ): Promise<boolean> => {
    const trimmed = agentId.trim();
    if (trimmed.length === 0) return false;
    if (onSetAgentOverrides) {
      const saved = await onSetAgentOverrides(trimmed, overrides);
      return saved !== false;
    }
    setLocalMatrix((prev) => {
      if (overrides === null) {
        return omitRecordKey(prev, trimmed);
      }
      return { ...prev, [trimmed]: overrides };
    });
    return true;
  };

  const handleAddCustomAgentOverride = async () => {
    const trimmed = customAgentIdDraft.trim();
    if (trimmed.length === 0) return;
    const ok = await handleSaveAgentOverrides(trimmed, { allowComputerUse: false });
    if (ok) setCustomAgentIdDraft("");
  };

  const handleClearAudit = async () => {
    if (!onClearAuditLog) return;
    const message = `${gt`Clear the server audit log?`}\n${gt`This permanently deletes all recorded audit events on this host.`}`;
    const confirmed =
      (await requestConfirmDialog(message, { variant: "destructive" })) ?? window.confirm(message);
    if (!confirmed) return;
    setClearingAudit(true);
    await onClearAuditLog();
    setClearingAudit(false);
  };

  const exceptionEntries = Object.entries(effectiveExceptions).toSorted(([left], [right]) =>
    describeScopeKey(left).label.localeCompare(describeScopeKey(right).label),
  );

  const matrixAgentIds = new Set<string>([
    ...bots.map((bot) => bot.id),
    ...Object.keys(effectiveMatrix),
  ]);
  const matrixAgents = [...matrixAgentIds]
    .map((id) => ({ id, name: botNameById.get(id) ?? id }))
    .toSorted((left, right) => left.name.localeCompare(right.name));

  const needle = auditSearch.trim().toLowerCase();
  const filteredAuditEntries = auditEntries.filter((entry) => {
    if (outcomeFilter !== "all" && entry.outcome !== outcomeFilter) return false;
    if (needle.length === 0) return true;
    return `${entry.timestamp} ${entry.actor} ${entry.action} ${entry.target} ${entry.outcome} ${entry.detail ?? ""}`
      .toLowerCase()
      .includes(needle);
  });

  return (
    <div className="space-y-6">
      <SettingsSection
        title={<T>Host Admin Policies</T>}
        icon={<ShieldIcon className="size-4 text-muted-foreground" aria-hidden />}
        description={
          <T>
            Configure shared bot personality, global instructions, runtime guardrails, and browsing
            memory defaults for this host.
          </T>
        }
        headerAction={
          canManage ? (
            <div className="flex items-center gap-1.5">
              {isDirty ? (
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={isSaving}
                  onClick={() => setDraft(null)}
                >
                  <RotateCcwIcon className="size-3" aria-hidden />
                  <T>Reset</T>
                </Button>
              ) : null}
              <Button
                size="xs"
                disabled={!isDirty || isSaving || busy}
                onClick={() => void handleSave()}
              >
                <SaveIcon className="size-3" aria-hidden />
                {isSaving ? <T>Saving…</T> : <T>Save policies</T>}
              </Button>
            </div>
          ) : null
        }
      >
        <SettingsRow
          title={<T>Shared Personality</T>}
          description={
            <T>
              Tone, communication style, and persona baseline inherited by every bot on this host.
            </T>
          }
        >
          <div className="pt-2 pb-2">
            <Textarea
              rows={3}
              value={current.sharedPersonality}
              disabled={controlsDisabled}
              onChange={(event) => updateDraft({ sharedPersonality: event.target.value })}
              placeholder={gt`e.g. Concise, pragmatic teammate who leads with answers before details…`}
            />
          </div>
        </SettingsRow>

        <SettingsRow
          title={<T>Shared Instructions</T>}
          description={
            <T>Host-wide operating instructions and compliance rules appended to every bot run.</T>
          }
        >
          <div className="pt-2 pb-2">
            <Textarea
              rows={4}
              value={current.sharedInstructions}
              disabled={controlsDisabled}
              onChange={(event) => updateDraft({ sharedInstructions: event.target.value })}
              placeholder={gt`e.g. Never share credentials in public channels. Confirm before modifying production data…`}
            />
          </div>
        </SettingsRow>

        <SettingsRow
          title={<T>Timezone Override</T>}
          description={
            <T>
              IANA timezone used for schedules and timestamps. Leave blank to use the host system
              timezone.
            </T>
          }
          control={
            <div className="w-56">
              <Input
                size="sm"
                value={current.timezoneOverride}
                disabled={controlsDisabled}
                onChange={(event) => updateDraft({ timezoneOverride: event.target.value })}
                placeholder={gt`System default (e.g. America/New_York)`}
              />
            </div>
          }
        />

        <SettingsRow
          title={<T>Max Turns / Run</T>}
          description={
            <T>
              Upper limit on autonomous tool-use turns per single bot run (
              <Var>{MIN_TURNS_PER_RUN}</Var>–<Var>{MAX_TURNS_PER_RUN}</Var>).
            </T>
          }
          control={
            <div className="w-24">
              <Input
                size="sm"
                type="number"
                min={MIN_TURNS_PER_RUN}
                max={MAX_TURNS_PER_RUN}
                value={String(current.maxTurnsPerRun)}
                disabled={controlsDisabled}
                onChange={(event) =>
                  updateDraft({
                    maxTurnsPerRun: clampTurns(event.target.value, current.maxTurnsPerRun),
                  })
                }
              />
            </div>
          }
        />

        <SettingsRow
          title={<T>Max Agents</T>}
          description={
            <T>
              Maximum number of bots allowed on this host (<Var>{MIN_AGENTS}</Var>–
              <Var>{MAX_AGENTS}</Var>). Leave blank for unlimited.
            </T>
          }
          control={
            <div className="w-28">
              <Input
                size="sm"
                type="number"
                min={MIN_AGENTS}
                max={MAX_AGENTS}
                aria-label={gt`Max Agents`}
                placeholder={gt`Unlimited`}
                value={current.maxAgents === null ? "" : String(current.maxAgents)}
                disabled={controlsDisabled}
                onChange={(event) =>
                  updateDraft({
                    maxAgents: parseMaxAgents(event.target.value, current.maxAgents),
                  })
                }
              />
            </div>
          }
        />

        <SettingsRow
          title={<T>Browsing Memory</T>}
          description={
            <T>Allow bots to retain visited page summaries and research context across turns.</T>
          }
          control={
            <Switch
              checked={current.browsingMemoryEnabled}
              disabled={controlsDisabled}
              onCheckedChange={(checked) => updateDraft({ browsingMemoryEnabled: checked })}
            />
          }
        />

        <SettingsRow
          title={<T>Show ACP Notes</T>}
          description={
            <T>
              Display internal ACP status notes in bot chats and channel timelines on this host.
            </T>
          }
          control={
            <Switch
              checked={current.showAcpNotes}
              disabled={controlsDisabled}
              aria-label={gt`Show ACP Notes`}
              onCheckedChange={(checked) => updateDraft({ showAcpNotes: checked })}
            />
          }
        />

        <SettingsRow
          title={<T>Default Locale</T>}
          description={
            <T>
              Default language tag for external messaging status notices (e.g. en, es, fr, ja).
              Leave blank to use automatic detection.
            </T>
          }
          control={
            <div className="w-44">
              <Input
                size="sm"
                maxLength={32}
                value={current.defaultLocale}
                disabled={controlsDisabled}
                aria-label={gt`Default Locale`}
                placeholder={gt`Auto (e.g. en)`}
                onChange={(event) => updateDraft({ defaultLocale: event.target.value })}
              />
            </div>
          }
        />
      </SettingsSection>

      <SettingsSection
        title={<T>Notification Defaults</T>}
        icon={<BellIcon className="size-4 text-muted-foreground" aria-hidden />}
        description={
          <T>Default alert level and audio feedback applied to new channels and bot threads.</T>
        }
      >
        <SettingsRow
          title={<T>Default Alert Level</T>}
          description={<T>Choose which bot messages trigger desktop and mobile notifications.</T>}
          control={
            <ToggleGroup
              value={[current.notificationDefault]}
              disabled={controlsDisabled}
              onValueChange={(values) => {
                const next = values[0];
                if (typeof next === "string" && isNotificationDefault(next)) {
                  updateDraft({ notificationDefault: next });
                }
              }}
            >
              <ToggleGroupItem value="all">
                <T>All</T>
              </ToggleGroupItem>
              <ToggleGroupItem value="mentions">
                <T>Mentions only</T>
              </ToggleGroupItem>
              <ToggleGroupItem value="muted">
                <T>Muted</T>
              </ToggleGroupItem>
            </ToggleGroup>
          }
        />

        <SettingsRow
          title={<T>Notification Sound</T>}
          description={<T>Play a notification sound when an eligible bot alert arrives.</T>}
          control={
            <Switch
              checked={current.notificationSound}
              disabled={controlsDisabled}
              onCheckedChange={(checked) => updateDraft({ notificationSound: checked })}
            />
          }
        />

        <SettingsRow
          title={<T>Notification Exceptions</T>}
          description={
            <T>Override default alert level and sound for individual bots or channels.</T>
          }
        >
          <div className="space-y-2.5 pt-2 pb-2">
            {exceptionEntries.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                <T>No notification exceptions configured.</T>
              </p>
            ) : (
              <div className="space-y-1.5">
                {exceptionEntries.map(([scopeKey, rule]) => {
                  const target = describeScopeKey(scopeKey);
                  return (
                    <div
                      key={scopeKey}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/70 px-3 py-2 text-xs"
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        <Badge size="sm" variant="outline">
                          {target.kind === "bot" ? (
                            <T>Bot</T>
                          ) : target.kind === "channel" ? (
                            <T>Channel</T>
                          ) : (
                            <T>Scope</T>
                          )}
                        </Badge>
                        <span className="truncate font-medium text-foreground">{target.label}</span>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <div className="w-36">
                          <Select
                            value={rule.mode}
                            disabled={!canManage || busy || exceptionBusy}
                            onValueChange={(value) => {
                              if (typeof value === "string" && isNotificationDefault(value)) {
                                void handleSetException(scopeKey, { ...rule, mode: value });
                              }
                            }}
                          >
                            <SelectTrigger
                              size="xs"
                              aria-label={gt`Notification level for ${{ target: target.label }}`}
                            >
                              <SelectValue>{(value: string) => modeLabel(value)}</SelectValue>
                            </SelectTrigger>
                            <SelectPopup>
                              <SelectItem value="all">
                                <T>All</T>
                              </SelectItem>
                              <SelectItem value="mentions">
                                <T>Mentions only</T>
                              </SelectItem>
                              <SelectItem value="muted">
                                <T>Muted</T>
                              </SelectItem>
                            </SelectPopup>
                          </Select>
                        </div>

                        <div className="flex items-center gap-1.5">
                          <span className="text-muted-foreground">
                            <T>Sound</T>
                          </span>
                          <Switch
                            checked={rule.sound}
                            disabled={!canManage || busy || exceptionBusy}
                            aria-label={gt`Notification sound for ${{ target: target.label }}`}
                            onCheckedChange={(sound) => {
                              void handleSetException(scopeKey, { ...rule, sound });
                            }}
                          />
                        </div>

                        {canManage ? (
                          <Button
                            size="icon-xs"
                            variant="ghost-destructive"
                            disabled={busy || exceptionBusy}
                            aria-label={gt`Remove exception for ${{ target: target.label }}`}
                            onClick={() => void handleRemoveException(scopeKey)}
                          >
                            <Trash2Icon className="size-3.5" aria-hidden />
                          </Button>
                        ) : null}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {canManage ? (
              <div className="flex flex-wrap items-center gap-2 rounded-lg border border-dashed border-border/80 p-2.5">
                <div className="min-w-44 flex-1">
                  <Select
                    value={effectiveSelectedScope}
                    disabled={busy || exceptionBusy}
                    onValueChange={(value) => {
                      if (typeof value === "string") setSelectedScopeOption(value);
                    }}
                  >
                    <SelectTrigger size="xs" aria-label={gt`Exception target`}>
                      <SelectValue>
                        {(value: string) => {
                          if (value === CUSTOM_SCOPE_OPTION) return gt`Custom scope key…`;
                          return (
                            scopeCandidates.find((candidate) => candidate.value === value)?.label ??
                            value
                          );
                        }}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectPopup>
                      {scopeCandidates.map((candidate) => (
                        <SelectItem key={candidate.value} value={candidate.value}>
                          {candidate.label}
                        </SelectItem>
                      ))}
                      <SelectItem value={CUSTOM_SCOPE_OPTION}>
                        <T>Custom scope key…</T>
                      </SelectItem>
                    </SelectPopup>
                  </Select>
                </div>

                {effectiveSelectedScope === CUSTOM_SCOPE_OPTION ? (
                  <div className="min-w-44 flex-1">
                    <Input
                      size="sm"
                      value={customScopeKey}
                      disabled={busy || exceptionBusy}
                      aria-label={gt`Custom notification scope key`}
                      placeholder={gt`e.g. agent:bot-id or channel:id`}
                      onChange={(event) => setCustomScopeKey(event.target.value)}
                    />
                  </div>
                ) : null}

                <div className="w-36">
                  <Select
                    value={newExceptionMode}
                    disabled={busy || exceptionBusy}
                    onValueChange={(value) => {
                      if (typeof value === "string" && isNotificationDefault(value)) {
                        setNewExceptionMode(value);
                      }
                    }}
                  >
                    <SelectTrigger size="xs" aria-label={gt`New exception alert level`}>
                      <SelectValue>{(value: string) => modeLabel(value)}</SelectValue>
                    </SelectTrigger>
                    <SelectPopup>
                      <SelectItem value="all">
                        <T>All</T>
                      </SelectItem>
                      <SelectItem value="mentions">
                        <T>Mentions only</T>
                      </SelectItem>
                      <SelectItem value="muted">
                        <T>Muted</T>
                      </SelectItem>
                    </SelectPopup>
                  </Select>
                </div>

                <div className="flex items-center gap-1.5 text-xs">
                  <span className="text-muted-foreground">
                    <T>Sound</T>
                  </span>
                  <Switch
                    checked={newExceptionSound}
                    disabled={busy || exceptionBusy}
                    aria-label={gt`New exception notification sound`}
                    onCheckedChange={(checked) => setNewExceptionSound(checked)}
                  />
                </div>

                <Button
                  size="xs"
                  variant="outline"
                  disabled={busy || exceptionBusy || resolvedNewScopeKey.length === 0}
                  onClick={() => void handleAddException()}
                >
                  <PlusIcon className="size-3.5" aria-hidden />
                  <T>Add exception</T>
                </Button>
              </div>
            ) : null}
          </div>
        </SettingsRow>
      </SettingsSection>

      <SettingsSection
        title={<T>Agent Access Matrix</T>}
        icon={<UsersIcon className="size-4 text-muted-foreground" aria-hidden />}
        description={
          <T>
            Override host defaults per bot for computer use, starting new chats, external messaging,
            and runtime configuration.
          </T>
        }
      >
        <div className="space-y-3 p-3 sm:p-4">
          {matrixAgents.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              <T>
                No bots on this host yet. Create a bot or enter an agent ID below to configure
                per-agent policy overrides.
              </T>
            </p>
          ) : (
            <div className="space-y-2.5">
              {matrixAgents.map((agent) => (
                <AgentAccessMatrixRow
                  key={agent.id}
                  agentId={agent.id}
                  agentName={agent.name}
                  overrides={effectiveMatrix[agent.id]}
                  browserProfiles={browserProfiles}
                  canManage={canManage}
                  disabled={busy}
                  onSaveOverrides={handleSaveAgentOverrides}
                />
              ))}
            </div>
          )}

          {canManage && bots.length === 0 ? (
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <div className="min-w-48 flex-1">
                <Input
                  size="sm"
                  value={customAgentIdDraft}
                  disabled={busy}
                  aria-label={gt`Agent ID`}
                  placeholder={gt`Enter agent ID to add overrides…`}
                  onChange={(event) => setCustomAgentIdDraft(event.target.value)}
                />
              </div>
              <Button
                size="xs"
                variant="outline"
                disabled={busy || customAgentIdDraft.trim().length === 0}
                onClick={() => void handleAddCustomAgentOverride()}
              >
                <PlusIcon className="size-3.5" aria-hidden />
                <T>Add agent</T>
              </Button>
            </div>
          ) : null}
        </div>
      </SettingsSection>

      <SettingsSection
        title={<T>Server Audit Log</T>}
        icon={<ScrollTextIcon className="size-4 text-muted-foreground" aria-hidden />}
        description={
          <T>
            Inspect administrative actions, permission changes, and policy decisions on this host.
          </T>
        }
        headerAction={
          onRefreshAuditLog || (canManage && onClearAuditLog) ? (
            <div className="flex items-center gap-1.5">
              {onRefreshAuditLog ? (
                <Button
                  size="xs"
                  variant="outline"
                  disabled={busy || clearingAudit}
                  onClick={() => void onRefreshAuditLog()}
                >
                  <RefreshCwIcon className="size-3" aria-hidden />
                  <T>Refresh</T>
                </Button>
              ) : null}
              {canManage && onClearAuditLog ? (
                <Button
                  size="xs"
                  variant="destructive-outline"
                  disabled={busy || clearingAudit || auditEntries.length === 0}
                  onClick={() => void handleClearAudit()}
                >
                  <Trash2Icon className="size-3" aria-hidden />
                  <T>Clear audit log</T>
                </Button>
              ) : null}
            </div>
          ) : null
        }
      >
        <div className="space-y-3 p-3 sm:p-4">
          <div className="flex flex-wrap items-center gap-2">
            <div className="min-w-0 flex-1">
              <InputGroup>
                <InputGroupAddon align="inline-start">
                  <SearchIcon className="size-3.5 text-muted-foreground" aria-hidden />
                </InputGroupAddon>
                <InputGroupInput
                  size="sm"
                  value={auditSearch}
                  onChange={(event) => setAuditSearch(event.target.value)}
                  placeholder={gt`Filter by actor, action, target, or outcome…`}
                />
              </InputGroup>
            </div>
            <div className="flex flex-wrap items-center gap-1">
              <Button
                size="xs"
                variant={outcomeFilter === "all" ? "secondary" : "ghost"}
                onClick={() => setOutcomeFilter("all")}
              >
                <T>All</T>
              </Button>
              <Button
                size="xs"
                variant={outcomeFilter === "allowed" ? "secondary" : "ghost"}
                onClick={() => setOutcomeFilter("allowed")}
              >
                <T>Allowed</T>
              </Button>
              <Button
                size="xs"
                variant={outcomeFilter === "denied" ? "secondary" : "ghost"}
                onClick={() => setOutcomeFilter("denied")}
              >
                <T>Denied</T>
              </Button>
              <Button
                size="xs"
                variant={outcomeFilter === "error" ? "secondary" : "ghost"}
                onClick={() => setOutcomeFilter("error")}
              >
                <T>Error</T>
              </Button>
            </div>
          </div>

          <div className="max-h-96 overflow-auto rounded-lg border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>
                    <T>Timestamp</T>
                  </TableHead>
                  <TableHead>
                    <T>Actor</T>
                  </TableHead>
                  <TableHead>
                    <T>Action</T>
                  </TableHead>
                  <TableHead>
                    <T>Target</T>
                  </TableHead>
                  <TableHead>
                    <T>Outcome</T>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {busy && auditEntries.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={5}>
                      <span className="text-muted-foreground">
                        <T>Loading audit log…</T>
                      </span>
                    </TableCell>
                  </TableRow>
                ) : filteredAuditEntries.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={5}>
                      <span className="text-muted-foreground">
                        {auditSearch.trim() || outcomeFilter !== "all" ? (
                          <T>No audit entries match the current filter.</T>
                        ) : (
                          <T>No server audit events recorded yet.</T>
                        )}
                      </span>
                    </TableCell>
                  </TableRow>
                ) : (
                  filteredAuditEntries.map((entry) => (
                    <TableRow key={entry.id}>
                      <TableCell>
                        <span className="font-mono text-2xs text-muted-foreground">
                          {formatAuditTimestamp(entry.timestamp)}
                        </span>
                      </TableCell>
                      <TableCell>
                        <span className="font-medium text-foreground">{entry.actor}</span>
                      </TableCell>
                      <TableCell>
                        <div className="space-y-0.5">
                          <div>{entry.action}</div>
                          {entry.detail ? (
                            <div className="text-2xs text-muted-foreground">{entry.detail}</div>
                          ) : null}
                        </div>
                      </TableCell>
                      <TableCell>
                        <span className="text-muted-foreground">{entry.target}</span>
                      </TableCell>
                      <TableCell>
                        <AuditOutcomeBadge outcome={entry.outcome} />
                      </TableCell>
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          </div>

          <div className="text-xs text-muted-foreground">
            <T>
              Showing <Var>{filteredAuditEntries.length}</Var> of <Var>{auditEntries.length}</Var>{" "}
              events
            </T>
          </div>
        </div>
      </SettingsSection>
    </div>
  );
}

function mapAuditOutcome(outcome: OpenBotServerAuditEntry["outcome"]): OpenBotAuditOutcome {
  switch (outcome) {
    case "succeeded":
      return "allowed";
    case "denied":
      return "denied";
    case "failed":
      return "error";
  }
}

function mapAuditEntries(
  entries: readonly OpenBotServerAuditEntry[],
): readonly OpenBotAuditLogEntry[] {
  return entries.map((entry) => ({
    id: entry.id,
    timestamp: entry.at,
    actor: entry.actor,
    action: entry.action,
    target: entry.target,
    outcome: mapAuditOutcome(entry.outcome),
    detail: entry.summary,
  }));
}

function mapSnapshotPolicies(snapshot: OpenBotAdminPoliciesSnapshot): OpenBotAdminPoliciesValue {
  return {
    sharedPersonality: snapshot.policies.sharedPersonality,
    sharedInstructions: snapshot.policies.sharedInstructions,
    timezoneOverride: snapshot.policies.timezone ?? "",
    maxTurnsPerRun:
      snapshot.policies.maxTurnsPerRun ?? DEFAULT_OPENBOT_ADMIN_POLICIES.maxTurnsPerRun,
    maxAgents: snapshot.policies.maxAgents,
    browsingMemoryEnabled: snapshot.policies.browsingMemoryEnabled,
    showAcpNotes: snapshot.policies.showAcpNotes ?? false,
    defaultLocale: snapshot.policies.defaultLocale ?? "",
    notificationDefault: snapshot.policies.notificationDefaults.mode,
    notificationSound: snapshot.policies.notificationDefaults.sound,
  };
}

function ConnectedOpenBotAdminPoliciesSettings({
  environmentId,
  ...overrides
}: OpenBotAdminPoliciesSettingsProps & { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const messages = useMessages();
  const snapshotResult = useAtomValue(
    serverEnvironment.openbotAdminPolicies({ environmentId, input: {} }),
  );
  const browserProfilesResult = useAtomValue(
    serverEnvironment.openbotBrowserProfiles({ environmentId, input: {} }),
  );
  const browserProfiles =
    AsyncResult.getOrElse(browserProfilesResult, () => null)?.profiles.map((profile) => ({
      id: profile.id,
      name: profile.name,
    })) ?? EMPTY_ENTITIES;
  const canManagePermission = useAtomValue(
    serverEnvironment.openbotAdminPoliciesAction.permissionAtom(environmentId),
  );
  const runAction = useAtomCommand(serverEnvironment.openbotAdminPoliciesAction);

  const openBotEnv = useOpenBotEnvironments().find(
    (entry) => entry.environmentId === environmentId,
  );
  const bots = openBotEnv
    ? (AsyncResult.getOrElse(openBotEnv.bots, () => null)?.bots ?? EMPTY_ENTITIES)
    : EMPTY_ENTITIES;
  const channels = openBotEnv
    ? (AsyncResult.getOrElse(openBotEnv.channels, () => null)?.channels.filter(
        (channel) => !channel.archived,
      ) ?? EMPTY_ENTITIES)
    : EMPTY_ENTITIES;

  const [saving, setSaving] = useState(false);
  const [refreshingAudit, setRefreshingAudit] = useState(false);
  const [loadedAudit, setLoadedAudit] = useState<{
    readonly updatedAt: string;
    readonly auditCount: number;
    readonly entries: readonly OpenBotAuditLogEntry[];
  } | null>(null);

  const snapshot = AsyncResult.getOrElse(snapshotResult, () => null);
  const policies = snapshot ? mapSnapshotPolicies(snapshot) : DEFAULT_OPENBOT_ADMIN_POLICIES;
  const notificationExceptions =
    snapshot?.policies.notificationExceptions ?? EMPTY_NOTIFICATION_EXCEPTIONS;
  const agentAccessMatrix = snapshot?.policies.agentAccessMatrix ?? EMPTY_AGENT_ACCESS_MATRIX;
  const auditEntries =
    loadedAudit &&
    snapshot &&
    loadedAudit.updatedAt === snapshot.updatedAt &&
    loadedAudit.auditCount === snapshot.auditCount
      ? loadedAudit.entries
      : snapshot
        ? mapAuditEntries(snapshot.recentAudit)
        : EMPTY_AUDIT_ENTRIES;

  const showFailureToast = (title: string, result: AtomCommandResult<unknown, unknown>) => {
    if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
    const error = squashAtomCommandFailure(result);
    toastManager.add({
      type: "error",
      title,
      description: thrownErrorMessage(error, messages) ?? gt`Please try again.`,
    });
  };

  const handleSavePolicies = async (next: OpenBotAdminPoliciesValue): Promise<boolean> => {
    setSaving(true);
    const result = await runAction({
      environmentId,
      input: {
        _tag: "updatePolicies",
        patch: {
          sharedPersonality: next.sharedPersonality,
          sharedInstructions: next.sharedInstructions,
          timezone: next.timezoneOverride.length > 0 ? next.timezoneOverride : null,
          maxTurnsPerRun: next.maxTurnsPerRun,
          maxAgents: next.maxAgents,
          browsingMemoryEnabled: next.browsingMemoryEnabled,
          showAcpNotes: next.showAcpNotes,
          defaultLocale: next.defaultLocale.length > 0 ? next.defaultLocale : null,
          notificationDefaults: {
            mode: next.notificationDefault,
            sound: next.notificationSound,
          },
        },
      },
    });
    setSaving(false);
    if (result._tag === "Success") {
      toastManager.add({
        type: "success",
        title: gt`Saved host admin policies`,
      });
      return true;
    }
    showFailureToast(gt`Could not save host admin policies`, result);
    return false;
  };

  const handleSetNotificationException = async (
    scopeKey: string,
    rule: OpenBotNotificationRule,
  ): Promise<boolean> => {
    const result = await runAction({
      environmentId,
      input: { _tag: "setNotificationException", scopeKey, rule },
    });
    if (result._tag === "Success") {
      toastManager.add({
        type: "success",
        title: gt`Saved notification exception`,
      });
      return true;
    }
    showFailureToast(gt`Could not save notification exception`, result);
    return false;
  };

  const handleRemoveNotificationException = async (scopeKey: string): Promise<boolean> => {
    const result = await runAction({
      environmentId,
      input: { _tag: "removeNotificationException", scopeKey },
    });
    if (result._tag === "Success") {
      toastManager.add({
        type: "info",
        title: gt`Removed notification exception`,
      });
      return true;
    }
    showFailureToast(gt`Could not remove notification exception`, result);
    return false;
  };

  const handleSetAgentOverrides = async (
    agentId: string,
    agentOverrides: OpenBotAgentPolicyOverrides | null,
  ): Promise<boolean> => {
    const result = await runAction({
      environmentId,
      input: { _tag: "setAgentOverrides", agentId, overrides: agentOverrides },
    });
    if (result._tag === "Success") {
      toastManager.add({
        type: "success",
        title:
          agentOverrides === null
            ? gt`Reset agent policy overrides`
            : gt`Saved agent policy overrides`,
      });
      return true;
    }
    showFailureToast(gt`Could not update agent policy overrides`, result);
    return false;
  };

  const handleRefreshAuditLog = async () => {
    setRefreshingAudit(true);
    const result = await runAction({
      environmentId,
      input: { _tag: "listAudit", limit: 200 },
    });
    setRefreshingAudit(false);
    if (result._tag === "Success" && result.value._tag === "audit") {
      setLoadedAudit({
        updatedAt: snapshot?.updatedAt ?? "",
        auditCount: snapshot?.auditCount ?? result.value.total,
        entries: mapAuditEntries(result.value.entries),
      });
      return;
    }
    showFailureToast(gt`Could not refresh server audit log`, result);
  };

  const handleClearAuditLog = async (): Promise<boolean> => {
    const result = await runAction({
      environmentId,
      input: { _tag: "clearAudit" },
    });
    if (result._tag === "Success") {
      setLoadedAudit(null);
      toastManager.add({
        type: "info",
        title: gt`Server audit log cleared`,
      });
      return true;
    }
    showFailureToast(gt`Could not clear server audit log`, result);
    return false;
  };

  const queryError = AsyncResult.isFailure(snapshotResult)
    ? (formatEnvironmentQueryError(snapshotResult.cause, messages) ??
      gt`Could not load host admin policies.`)
    : null;

  return (
    <div className="space-y-4">
      {queryError ? (
        <p
          role="alert"
          className="rounded-lg border border-destructive/40 px-3 py-2 text-xs text-destructive"
        >
          {queryError}
        </p>
      ) : null}
      <OpenBotAdminPoliciesSettings
        environmentId={environmentId}
        policies={overrides.policies ?? policies}
        notificationExceptions={overrides.notificationExceptions ?? notificationExceptions}
        agentAccessMatrix={overrides.agentAccessMatrix ?? agentAccessMatrix}
        bots={overrides.bots ?? bots}
        channels={overrides.channels ?? channels}
        browserProfiles={overrides.browserProfiles ?? browserProfiles}
        auditEntries={overrides.auditEntries ?? auditEntries}
        busy={overrides.busy ?? (refreshingAudit || AsyncResult.isInitial(snapshotResult))}
        saving={overrides.saving ?? saving}
        canManage={overrides.canManage ?? canManagePermission}
        onSavePolicies={overrides.onSavePolicies ?? handleSavePolicies}
        onSetNotificationException={
          overrides.onSetNotificationException ?? handleSetNotificationException
        }
        onRemoveNotificationException={
          overrides.onRemoveNotificationException ?? handleRemoveNotificationException
        }
        onSetAgentOverrides={overrides.onSetAgentOverrides ?? handleSetAgentOverrides}
        onRefreshAuditLog={overrides.onRefreshAuditLog ?? handleRefreshAuditLog}
        onClearAuditLog={overrides.onClearAuditLog ?? handleClearAuditLog}
      />
      <OpenBotApprovalAutomationSection
        environmentId={environmentId}
        bots={overrides.bots ?? bots}
      />
      <OpenBotRbacAndSafeModeSection environmentId={environmentId} bots={overrides.bots ?? bots} />
    </div>
  );
}

export default function OpenBotAdminPoliciesSettingsContainer(
  props: OpenBotAdminPoliciesSettingsProps,
) {
  if (
    props.environmentId !== undefined &&
    props.policies === undefined &&
    props.onSavePolicies === undefined
  ) {
    return <ConnectedOpenBotAdminPoliciesSettings {...props} environmentId={props.environmentId} />;
  }
  return <OpenBotAdminPoliciesSettings {...props} />;
}
