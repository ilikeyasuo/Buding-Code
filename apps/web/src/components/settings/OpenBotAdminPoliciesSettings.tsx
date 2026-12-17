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
  type OpenBotServerAuditEntry,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  BellIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  SaveIcon,
  ScrollTextIcon,
  SearchIcon,
  ShieldIcon,
} from "lucide-react";
import { useState } from "react";

import { formatEnvironmentQueryError } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { Switch } from "../ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../ui/table";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { ToggleGroup, ToggleGroupItem } from "../ui/toggle-group";
import { SettingsRow, SettingsSection } from "./settingsLayout";

export type OpenBotNotificationDefault = "all" | "mentions" | "muted";

export interface OpenBotAdminPoliciesValue {
  readonly sharedPersonality: string;
  readonly sharedInstructions: string;
  readonly timezoneOverride: string;
  readonly maxTurnsPerRun: number;
  readonly browsingMemoryEnabled: boolean;
  readonly notificationDefault: OpenBotNotificationDefault;
  readonly notificationSound: boolean;
}

const DEFAULT_OPENBOT_ADMIN_POLICIES: OpenBotAdminPoliciesValue = {
  sharedPersonality: "",
  sharedInstructions: "",
  timezoneOverride: "",
  maxTurnsPerRun: 25,
  browsingMemoryEnabled: true,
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

export interface OpenBotAdminPoliciesSettingsProps {
  readonly environmentId?: EnvironmentId;
  readonly policies?: OpenBotAdminPoliciesValue;
  readonly auditEntries?: readonly OpenBotAuditLogEntry[];
  readonly busy?: boolean;
  readonly saving?: boolean;
  readonly canManage?: boolean;
  readonly onSavePolicies?: (
    next: OpenBotAdminPoliciesValue,
  ) => void | boolean | Promise<void | boolean>;
  readonly onRefreshAuditLog?: () => void | Promise<void>;
}

const EMPTY_AUDIT_ENTRIES: readonly OpenBotAuditLogEntry[] = [];
const MIN_TURNS_PER_RUN = 1;
const MAX_TURNS_PER_RUN = OPENBOT_ADMIN_POLICY_LIMITS.maxTurnsPerRun;

function isNotificationDefault(value: string): value is OpenBotNotificationDefault {
  return value === "all" || value === "mentions" || value === "muted";
}

function samePolicies(left: OpenBotAdminPoliciesValue, right: OpenBotAdminPoliciesValue): boolean {
  return (
    left.sharedPersonality === right.sharedPersonality &&
    left.sharedInstructions === right.sharedInstructions &&
    left.timezoneOverride === right.timezoneOverride &&
    left.maxTurnsPerRun === right.maxTurnsPerRun &&
    left.browsingMemoryEnabled === right.browsingMemoryEnabled &&
    left.notificationDefault === right.notificationDefault &&
    left.notificationSound === right.notificationSound
  );
}

function clampTurns(raw: string, fallback: number): number {
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(MAX_TURNS_PER_RUN, Math.max(MIN_TURNS_PER_RUN, parsed));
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

function OpenBotAdminPoliciesSettings({
  policies,
  auditEntries = EMPTY_AUDIT_ENTRIES,
  busy = false,
  saving = false,
  canManage = true,
  onSavePolicies,
  onRefreshAuditLog,
}: OpenBotAdminPoliciesSettingsProps) {
  const gt = useGT();
  const [localSaved, setLocalSaved] = useState<OpenBotAdminPoliciesValue>(
    policies ?? DEFAULT_OPENBOT_ADMIN_POLICIES,
  );
  const [draft, setDraft] = useState<OpenBotAdminPoliciesValue | null>(null);
  const [localSaving, setLocalSaving] = useState(false);
  const [auditSearch, setAuditSearch] = useState("");
  const [outcomeFilter, setOutcomeFilter] = useState<OpenBotAuditOutcome | "all">("all");

  const committed = policies ?? localSaved;
  const current = draft ?? committed;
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
      maxTurnsPerRun: Math.min(
        MAX_TURNS_PER_RUN,
        Math.max(MIN_TURNS_PER_RUN, Math.round(current.maxTurnsPerRun)),
      ),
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
          onRefreshAuditLog ? (
            <Button
              size="xs"
              variant="outline"
              disabled={busy}
              onClick={() => void onRefreshAuditLog()}
            >
              <RefreshCwIcon className="size-3" aria-hidden />
              <T>Refresh</T>
            </Button>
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
    browsingMemoryEnabled: snapshot.policies.browsingMemoryEnabled,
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
  const canManagePermission = useAtomValue(
    serverEnvironment.openbotAdminPoliciesAction.permissionAtom(environmentId),
  );
  const runAction = useAtomCommand(serverEnvironment.openbotAdminPoliciesAction);

  const [saving, setSaving] = useState(false);
  const [refreshingAudit, setRefreshingAudit] = useState(false);
  const [loadedAudit, setLoadedAudit] = useState<{
    readonly updatedAt: string;
    readonly entries: readonly OpenBotAuditLogEntry[];
  } | null>(null);

  const snapshot = AsyncResult.getOrElse(snapshotResult, () => null);
  const policies = snapshot ? mapSnapshotPolicies(snapshot) : DEFAULT_OPENBOT_ADMIN_POLICIES;
  const auditEntries =
    loadedAudit && snapshot && loadedAudit.updatedAt === snapshot.updatedAt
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
          browsingMemoryEnabled: next.browsingMemoryEnabled,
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
        entries: mapAuditEntries(result.value.entries),
      });
      return;
    }
    showFailureToast(gt`Could not refresh server audit log`, result);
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
        auditEntries={overrides.auditEntries ?? auditEntries}
        busy={overrides.busy ?? (refreshingAudit || AsyncResult.isInitial(snapshotResult))}
        saving={overrides.saving ?? saving}
        canManage={overrides.canManage ?? canManagePermission}
        onSavePolicies={overrides.onSavePolicies ?? handleSavePolicies}
        onRefreshAuditLog={overrides.onRefreshAuditLog ?? handleRefreshAuditLog}
      />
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
