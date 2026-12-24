import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  OPENBOT_CLEARABLE_STORAGE_CATEGORIES,
  type OpenBotClearableStorageCategory,
  type OpenBotRemovableRuntimeKind,
  type OpenBotRemovableRuntimes,
} from "@t3tools/contracts/openbotAgentExtras";
import type {
  OpenBotNotificationException,
  OpenBotNotificationKind,
  OpenBotNotificationRuleLevel,
  OpenBotNotificationScope,
} from "@t3tools/contracts/openbotRuntime";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { T, useGT, Var } from "gt-react";
import { BellRingIcon, HardDriveIcon, PlusIcon, RefreshCwIcon, Trash2Icon } from "lucide-react";
import { useEffect, useState } from "react";

import { requestConfirmDialog } from "../../confirmDialog";
import { useStableCallback } from "../../hooks/useStableCallback";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { SettingsRow, SettingsSection } from "./settingsLayout";

const NOTIFICATION_KINDS: readonly OpenBotNotificationKind[] = [
  "input",
  "approval",
  "sign-in",
  "browser",
  "reply",
  "failed",
  "workflow",
  "channel",
  "thread",
];

function formatBytes(bytes: number): string {
  if (bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"] as const;
  let value = bytes;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  return `${value >= 10 || index === 0 ? Math.round(value) : value.toFixed(1)} ${units[index]}`;
}

function currentEpochMs(): number {
  return Date.now();
}

export function ServerNotificationRulesSection({
  environmentId,
  environmentLabel,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel?: string | undefined;
}) {
  const gt = useGT();
  const rulesResult = useAtomValue(
    serverEnvironment.openbotNotificationRules({ environmentId, input: undefined }),
  );
  const canEdit = useAtomValue(
    serverEnvironment.openbotNotificationRulesAction.permissionAtom(environmentId),
  );
  const runAction = useAtomCommand(serverEnvironment.openbotNotificationRulesAction);

  const [busy, setBusy] = useState(false);
  const [awayDraft, setAwayDraft] = useState<string | null>(null);
  const [newScope, setNewScope] = useState<OpenBotNotificationScope>("agent");
  const [newScopeId, setNewScopeId] = useState("");
  const [newLevel, setNewLevel] = useState<OpenBotNotificationRuleLevel>("needs-me");

  const snapshot = AsyncResult.getOrElse(rulesResult, () => null);
  const defaults = snapshot?.defaults ?? {
    kinds: ["input", "approval", "sign-in", "browser", "failed"] as OpenBotNotificationKind[],
    phoneOnlyWhenAway: true,
    awayAfterSeconds: 30,
    updatedAt: 0,
    onlyMyAgents: false,
  };
  const exceptions = snapshot?.exceptions ?? [];

  const saveDefaults = async (next: typeof defaults, title: string) => {
    if (!canEdit || busy) return;
    setBusy(true);
    const result = await runAction({
      environmentId,
      input: {
        _tag: "setDefaults",
        defaults: { ...next, updatedAt: currentEpochMs() },
      },
    });
    setBusy(false);
    if (result._tag === "Success") {
      toastManager.add({ type: "success", title });
    }
  };

  const toggleKind = (kind: OpenBotNotificationKind) => {
    const exists = defaults.kinds.includes(kind);
    const kinds = exists
      ? defaults.kinds.filter((item) => item !== kind)
      : [...defaults.kinds, kind];
    void saveDefaults({ ...defaults, kinds }, gt`Updated server notification triggers`);
  };

  const commitAwaySeconds = () => {
    const raw = (awayDraft ?? String(defaults.awayAfterSeconds)).trim();
    setAwayDraft(null);
    const parsed = Number.parseInt(raw, 10);
    if (!Number.isSafeInteger(parsed) || parsed < 0 || parsed > 600) return;
    if (parsed === defaults.awayAfterSeconds) return;
    void saveDefaults({ ...defaults, awayAfterSeconds: parsed }, gt`Updated away delay`);
  };

  const handleAddException = async () => {
    const id = newScopeId.trim();
    if (!canEdit || busy || !id) return;
    setBusy(true);
    const exception: OpenBotNotificationException = {
      scope: newScope,
      id,
      level: newLevel,
      kinds: [...defaults.kinds],
      devices: { computer: true, phone: true },
      mute: null,
    };
    const result = await runAction({
      environmentId,
      input: { _tag: "setException", exception },
    });
    setBusy(false);
    if (result._tag === "Success") {
      setNewScopeId("");
      toastManager.add({ type: "success", title: gt`Added notification rule exception` });
    }
  };

  const handleRemoveException = async (scope: OpenBotNotificationScope, id: string) => {
    if (!canEdit || busy) return;
    setBusy(true);
    const result = await runAction({
      environmentId,
      input: { _tag: "removeException", scope, id },
    });
    setBusy(false);
    if (result._tag === "Success") {
      toastManager.add({ type: "info", title: gt`Removed notification rule exception` });
    }
  };

  return (
    <SettingsSection
      id="server-notification-rules"
      title={
        environmentLabel
          ? gt`Server push & away rules (${{ label: environmentLabel }})`
          : gt`Server push & away rules`
      }
      icon={<BellRingIcon className="size-4 text-muted-foreground" aria-hidden />}
      description={
        <T>
          Server-synced notification delivery rules controlling desktop idle/away phone suppression
          and per-scope overrides.
        </T>
      }
    >
      <SettingsRow
        title={gt`Phone notifications only when away`}
        description={gt`Suppress mobile push notifications while you are actively using this computer.`}
        control={
          <Switch
            checked={defaults.phoneOnlyWhenAway}
            disabled={!canEdit || busy || snapshot === null}
            aria-label={gt`Phone notifications only when away`}
            onCheckedChange={(checked) =>
              void saveDefaults(
                { ...defaults, phoneOnlyWhenAway: Boolean(checked) },
                gt`Updated phone away policy`,
              )
            }
          />
        }
      />

      {defaults.phoneOnlyWhenAway ? (
        <SettingsRow
          title={gt`Away delay (seconds)`}
          description={gt`Seconds of desktop inactivity before notifications route to your phone (0–600s).`}
          control={
            <div className="w-24">
              <Input
                size="sm"
                type="text"
                inputMode="numeric"
                disabled={!canEdit || busy || snapshot === null}
                aria-label={gt`Away delay in seconds`}
                value={awayDraft ?? String(defaults.awayAfterSeconds)}
                onChange={(event) => setAwayDraft(event.target.value)}
                onBlur={commitAwaySeconds}
                onKeyDown={(event) => {
                  if (event.key === "Enter") event.currentTarget.blur();
                }}
              />
            </div>
          }
        />
      ) : null}

      <SettingsRow
        title={gt`Server-side only my agents filter`}
        description={gt`Filter out push notifications from hidden bots or other team members' bots on the server.`}
        control={
          <Switch
            checked={defaults.onlyMyAgents === true}
            disabled={!canEdit || busy || snapshot === null}
            aria-label={gt`Server-side only my agents filter`}
            onCheckedChange={(checked) =>
              void saveDefaults(
                { ...defaults, onlyMyAgents: Boolean(checked) },
                gt`Updated server agent filter`,
              )
            }
          />
        }
      />

      <div className="space-y-2 border-t border-border/60 px-4 py-3">
        <div className="text-xs font-medium text-foreground">
          <T>Enabled notification triggers</T>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {NOTIFICATION_KINDS.map((kind) => {
            const active = defaults.kinds.includes(kind);
            return (
              <Button
                key={kind}
                type="button"
                size="xs"
                variant={active ? "secondary" : "outline"}
                disabled={!canEdit || busy || snapshot === null}
                aria-pressed={active}
                onClick={() => toggleKind(kind)}
              >
                {kind}
              </Button>
            );
          })}
        </div>
      </div>

      <div className="space-y-2 border-t border-border/60 px-4 py-3">
        <div className="text-xs font-medium text-foreground">
          <T>Scoped exceptions</T>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Select
            value={newScope}
            disabled={!canEdit || busy}
            onValueChange={(value) => {
              if (value === "server" || value === "agent" || value === "channel") {
                setNewScope(value);
              }
            }}
          >
            <SelectTrigger size="xs" aria-label={gt`Exception scope`}>
              <SelectValue>{(val: string) => val}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              <SelectItem value="agent">{gt`Agent`}</SelectItem>
              <SelectItem value="channel">{gt`Channel`}</SelectItem>
              <SelectItem value="server">{gt`Server`}</SelectItem>
            </SelectPopup>
          </Select>
          <div className="min-w-36 flex-1">
            <Input
              size="sm"
              placeholder={gt`Bot or channel ID`}
              disabled={!canEdit || busy}
              aria-label={gt`Exception target ID`}
              value={newScopeId}
              onChange={(event) => setNewScopeId(event.target.value)}
            />
          </div>
          <Select
            value={newLevel}
            disabled={!canEdit || busy}
            onValueChange={(value) => {
              if (
                value === "default" ||
                value === "all" ||
                value === "needs-me" ||
                value === "nothing" ||
                value === "custom"
              ) {
                setNewLevel(value);
              }
            }}
          >
            <SelectTrigger size="xs" aria-label={gt`Exception level`}>
              <SelectValue>{(val: string) => val}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              <SelectItem value="all">{gt`All`}</SelectItem>
              <SelectItem value="needs-me">{gt`Needs me`}</SelectItem>
              <SelectItem value="nothing">{gt`Nothing`}</SelectItem>
              <SelectItem value="default">{gt`Default`}</SelectItem>
            </SelectPopup>
          </Select>
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={!canEdit || busy || newScopeId.trim().length === 0}
            onClick={() => void handleAddException()}
          >
            <PlusIcon className="size-3" aria-hidden />
            <T>Add</T>
          </Button>
        </div>

        {exceptions.length > 0 ? (
          <div className="space-y-1.5 pt-1">
            {exceptions.map((item) => (
              <div
                key={`${item.scope}:${item.id}`}
                className="flex items-center justify-between gap-2 rounded-md border border-border/60 px-2.5 py-1.5 text-xs"
              >
                <div className="flex flex-wrap items-center gap-1.5">
                  <Badge size="sm" variant="outline">
                    {item.scope}
                  </Badge>
                  <span className="font-mono text-foreground">{item.id}</span>
                  <Badge size="sm" variant="secondary">
                    {item.level}
                  </Badge>
                </div>
                <Button
                  type="button"
                  size="icon-xs"
                  variant="ghost-destructive"
                  disabled={!canEdit || busy}
                  aria-label={gt`Remove exception for ${{ id: item.id }}`}
                  onClick={() => void handleRemoveException(item.scope, item.id)}
                >
                  <Trash2Icon aria-hidden />
                </Button>
              </div>
            ))}
          </div>
        ) : null}
      </div>
    </SettingsSection>
  );
}

export function ServerRemovableRuntimesSection({
  environmentId,
}: {
  readonly environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const canManage = useAtomValue(
    serverEnvironment.openbotAgentExtrasAction.permissionAtom(environmentId, {
      _tag: "storageClear",
      category: "caches",
    }),
  );
  const runAction = useAtomCommand(serverEnvironment.openbotAgentExtrasAction);
  const runRead = useAtomCommand(serverEnvironment.openbotAgentExtrasAction, {
    reportFailure: false,
    reportDefect: false,
  });
  const fetchRead = useStableCallback(runRead);

  const [runtimes, setRuntimes] = useState<OpenBotRemovableRuntimes | null>(null);
  const [selectedIds, setSelectedIds] = useState<readonly OpenBotRemovableRuntimeKind[]>([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);

  const loadRuntimes = useStableCallback(async () => {
    setLoading(true);
    const result = await fetchRead({
      environmentId,
      input: { _tag: "storageGetRemovableRuntimes" },
    });
    setLoading(false);
    if (result._tag === "Success" && result.value._tag === "removableRuntimes") {
      setRuntimes(result.value.runtimes);
      setSelectedIds([]);
    }
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Loads removable OpenBot runtimes and disk usage from Wave 1 storage RPC.
  useEffect(() => {
    void loadRuntimes();
  }, [loadRuntimes]);

  const toggleRuntime = (id: OpenBotRemovableRuntimeKind) => {
    setSelectedIds((current) =>
      current.includes(id) ? current.filter((item) => item !== id) : [...current, id],
    );
  };

  const handleRemoveSelected = async () => {
    if (!canManage || busy || selectedIds.length === 0) return;
    const confirmed = await Promise.resolve(
      requestConfirmDialog(
        gt`Remove ${{ count: selectedIds.length }} selected runtime(s)? They can be re-downloaded later if needed.`,
        { variant: "destructive" },
      ),
    );
    if (!confirmed) return;
    setBusy(true);
    const result = await runAction({
      environmentId,
      input: { _tag: "storageRemoveRemovableRuntimes", runtimeIds: [...selectedIds] },
    });
    setBusy(false);
    if (result._tag === "Success" && result.value._tag === "removableRuntimes") {
      setRuntimes(result.value.runtimes);
      setSelectedIds([]);
      toastManager.add({ type: "success", title: gt`Removed selected runtimes` });
    }
  };

  const handleClearCategory = async (category: OpenBotClearableStorageCategory) => {
    if (!canManage || busy) return;
    const confirmed = await Promise.resolve(
      requestConfirmDialog(
        category === "caches"
          ? gt`Clear cached OpenBot files on this server?`
          : gt`Clear stored OpenBot log files on this server?`,
        { variant: "destructive" },
      ),
    );
    if (!confirmed) return;
    setBusy(true);
    const result = await runAction({
      environmentId,
      input: { _tag: "storageClear", category },
    });
    setBusy(false);
    if (result._tag === "Success" && result.value._tag === "storageCleared") {
      toastManager.add({
        type: "success",
        title: gt`Freed ${{ size: formatBytes(result.value.result.freedBytes) }} (${{ count: result.value.result.removedEntries }} entries)`,
      });
      void loadRuntimes();
    }
  };

  return (
    <SettingsSection
      id="server-removable-runtimes"
      title={gt`OpenBot runtimes & storage cleanup`}
      icon={<HardDriveIcon className="size-4 text-muted-foreground" aria-hidden />}
      description={
        <T>
          Inspect and uninstall downloaded helper runtimes (Sunshine/Moonlight, Computer Use
          drivers, vault CLIs, voice models) or clear OpenBot caches and logs.
        </T>
      }
      headerAction={
        <Button
          type="button"
          size="xs"
          variant="ghost"
          disabled={loading || busy}
          onClick={() => void loadRuntimes()}
        >
          <RefreshCwIcon className="size-3" aria-hidden />
          <T>Refresh</T>
        </Button>
      }
    >
      <div className="space-y-3 px-4 py-3">
        {runtimes === null ? (
          <p className="text-xs text-muted-foreground">
            {loading ? (
              <T>Scanning installed runtimes…</T>
            ) : (
              <T>Runtime storage data unavailable.</T>
            )}
          </p>
        ) : runtimes.runtimes.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            <T>No removable runtimes are currently installed.</T>
          </p>
        ) : (
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
              <span>
                <T>
                  Total removable runtime footprint: <Var>{formatBytes(runtimes.bytes)}</Var>
                </T>
              </span>
              <Button
                type="button"
                size="xs"
                variant="destructive-outline"
                disabled={!canManage || busy || selectedIds.length === 0}
                onClick={() => void handleRemoveSelected()}
              >
                <Trash2Icon className="size-3" aria-hidden />
                <T>
                  Remove selected (<Var>{selectedIds.length}</Var>)
                </T>
              </Button>
            </div>
            <div className="space-y-1.5">
              {runtimes.runtimes.map((entry) => {
                const checked = selectedIds.includes(entry.id);
                return (
                  <label
                    key={entry.id}
                    className="flex cursor-pointer items-center justify-between gap-2 rounded-md border border-border/60 px-3 py-2 text-xs"
                  >
                    <div className="flex items-center gap-2.5">
                      <Checkbox
                        checked={checked}
                        disabled={!canManage || busy || entry.inUse}
                        onCheckedChange={() => toggleRuntime(entry.id)}
                      />
                      <div>
                        <div className="font-medium text-foreground">{entry.label}</div>
                        <div className="font-mono text-2xs text-muted-foreground">{entry.id}</div>
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      {entry.inUse ? (
                        <Badge size="sm" variant="warning">
                          <T>In use</T>
                        </Badge>
                      ) : null}
                      <span className="font-mono text-muted-foreground tabular-nums">
                        {formatBytes(entry.bytes)}
                      </span>
                    </div>
                  </label>
                );
              })}
            </div>
          </div>
        )}
      </div>

      <SettingsRow
        title={gt`Clear OpenBot caches & logs`}
        description={gt`Reclaim disk space by removing temporary OpenBot caches or diagnostic log files.`}
        control={
          <div className="flex flex-wrap items-center gap-1.5">
            {OPENBOT_CLEARABLE_STORAGE_CATEGORIES.map((category) => (
              <Button
                key={category}
                type="button"
                size="xs"
                variant="outline"
                disabled={!canManage || busy}
                onClick={() => void handleClearCategory(category)}
              >
                <Trash2Icon className="size-3" aria-hidden />
                {category === "caches" ? <T>Clear caches</T> : <T>Clear logs</T>}
              </Button>
            ))}
          </div>
        }
      />
    </SettingsSection>
  );
}
