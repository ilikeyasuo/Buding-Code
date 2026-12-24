import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  OpenBotArchivedThread,
  OpenBotArchivedThreadReason,
  OpenBotIdleArchivePolicy,
} from "@t3tools/contracts/openbotArchivedThreads";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  PlayIcon,
  SaveIcon,
  SearchIcon,
  Trash2Icon,
} from "lucide-react";
import { useState } from "react";

import { requestConfirmDialog } from "../../confirmDialog";
import { useClientSettings } from "../../hooks/useSettings";
import type { OpenBotEnvironment } from "../../state/botProjects";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { formatDateTimeTimestamp } from "../../timestampFormat";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { WorkspaceQueryFailure } from "./WorkspaceReadOnlyBanner";

const REASON_LABELS: Readonly<Record<OpenBotArchivedThreadReason, string>> = {
  manual: msg("Manual"),
  idle: msg("Idle"),
  capacity: msg("Capacity"),
};

const ALL_BOTS = "__all__";

function clampInt(raw: string, fallback: number, min: number, max: number): number {
  const parsed = Number.parseInt(raw.trim(), 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

export function BotArchivedThreadsPanel({
  environmentId,
  label = null,
}: {
  readonly environmentId: EnvironmentId;
  readonly label?: string | null;
}) {
  const gt = useGT();
  const messages = useMessages();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const snapshotResult = useAtomValue(
    serverEnvironment.openbotArchivedThreads({ environmentId, input: {} }),
  );
  const botsResult = useAtomValue(serverEnvironment.openbotBotsLive({ environmentId, input: {} }));
  const canManage = useAtomValue(
    serverEnvironment.openbotArchivedThreadsAction.permissionAtom(environmentId),
  );
  const runAction = useAtomCommand(serverEnvironment.openbotArchivedThreadsAction);

  const [busy, setBusy] = useState(false);
  const [policyDraft, setPolicyDraft] = useState<OpenBotIdleArchivePolicy | null>(null);
  const [policyInputDrafts, setPolicyInputDrafts] = useState<{
    readonly idleAfterDays?: string;
    readonly maxOpenThreadsPerAgent?: string;
    readonly checkIntervalMinutes?: string;
  }>({});
  const [agentFilter, setAgentFilter] = useState<string>(ALL_BOTS);
  const [search, setSearch] = useState("");
  const [extraThreads, setExtraThreads] = useState<readonly OpenBotArchivedThread[]>([]);
  const [hasMore, setHasMore] = useState<boolean | null>(null);

  const bots = AsyncResult.getOrElse(botsResult, () => null)?.bots ?? [];
  const botNameById = new Map(bots.map((bot) => [bot.id, bot.name]));

  if (AsyncResult.isFailure(snapshotResult)) {
    return <WorkspaceQueryFailure cause={snapshotResult.cause} />;
  }

  if (!AsyncResult.isSuccess(snapshotResult)) {
    return (
      <p className="text-sm text-muted-foreground">
        <T>Loading archived bot threads…</T>
      </p>
    );
  }

  const snapshot = snapshotResult.value;
  const effectivePolicy = policyDraft ?? snapshot.policy;

  const seenIds = new Set<string>();
  const combinedThreads: OpenBotArchivedThread[] = [];
  for (const thread of [...snapshot.threads, ...extraThreads]) {
    if (seenIds.has(thread.threadId)) continue;
    seenIds.add(thread.threadId);
    combinedThreads.push(thread);
  }

  const needle = search.trim().toLowerCase();
  const agentFilteredThreads =
    agentFilter === ALL_BOTS
      ? combinedThreads
      : combinedThreads.filter((thread) => thread.agentId === agentFilter);
  const filteredThreads = agentFilteredThreads.filter((thread) => {
    if (!needle) return true;
    const botName = (botNameById.get(thread.agentId) ?? thread.agentId).toLowerCase();
    return (
      thread.title.toLowerCase().includes(needle) ||
      botName.includes(needle) ||
      thread.archivedReason.toLowerCase().includes(needle)
    );
  });

  const canLoadMore = hasMore !== null ? hasMore : combinedThreads.length < snapshot.totalCount;
  const hasPolicyEdits = policyDraft !== null || Object.keys(policyInputDrafts).length > 0;

  const resolvePolicy = (): OpenBotIdleArchivePolicy => ({
    enabled: effectivePolicy.enabled,
    idleAfterDays:
      policyInputDrafts.idleAfterDays !== undefined
        ? clampInt(policyInputDrafts.idleAfterDays, effectivePolicy.idleAfterDays, 1, 365)
        : effectivePolicy.idleAfterDays,
    maxOpenThreadsPerAgent:
      policyInputDrafts.maxOpenThreadsPerAgent !== undefined
        ? clampInt(
            policyInputDrafts.maxOpenThreadsPerAgent,
            effectivePolicy.maxOpenThreadsPerAgent,
            5,
            500,
          )
        : effectivePolicy.maxOpenThreadsPerAgent,
    checkIntervalMinutes:
      policyInputDrafts.checkIntervalMinutes !== undefined
        ? clampInt(
            policyInputDrafts.checkIntervalMinutes,
            effectivePolicy.checkIntervalMinutes,
            5,
            1440,
          )
        : effectivePolicy.checkIntervalMinutes,
  });

  const handleSavePolicy = async () => {
    const resolved = resolvePolicy();
    setBusy(true);
    const result = await runAction({
      environmentId,
      input: {
        _tag: "updatePolicy",
        enabled: resolved.enabled,
        idleAfterDays: resolved.idleAfterDays,
        maxOpenThreadsPerAgent: resolved.maxOpenThreadsPerAgent,
        checkIntervalMinutes: resolved.checkIntervalMinutes,
      },
    });
    setBusy(false);
    if (result._tag === "Success") {
      setPolicyDraft(null);
      setPolicyInputDrafts({});
      toastManager.add({ type: "success", title: gt`Auto-archive policy saved` });
    }
  };

  const handleRunSweep = async () => {
    setBusy(true);
    const result = await runAction({
      environmentId,
      input: { _tag: "runSweep" },
    });
    setBusy(false);
    if (result._tag === "Success" && result.value._tag === "swept") {
      const count = result.value.archivedIds.length;
      toastManager.add({
        type: "info",
        title:
          count === 0
            ? gt`Sweep complete: no idle threads to archive`
            : gt`Sweep complete: archived ${{ count }} idle threads`,
      });
    }
  };

  const handleRestore = async (thread: OpenBotArchivedThread) => {
    setBusy(true);
    const result = await runAction({
      environmentId,
      input: { _tag: "restore", threadId: thread.threadId, taskId: thread.id },
    });
    setBusy(false);
    if (result._tag === "Success") {
      setExtraThreads((prev) => prev.filter((item) => item.threadId !== thread.threadId));
      toastManager.add({ type: "success", title: gt`Thread restored` });
    }
  };

  const handleDelete = async (thread: OpenBotArchivedThread) => {
    const confirmed = await Promise.resolve(
      requestConfirmDialog(gt`Permanently delete archived thread "${{ title: thread.title }}"?`, {
        variant: "destructive",
      }),
    );
    if (!confirmed) return;
    setBusy(true);
    const result = await runAction({
      environmentId,
      input: { _tag: "delete", threadId: thread.threadId, taskId: thread.id },
    });
    setBusy(false);
    if (result._tag === "Success") {
      setExtraThreads((prev) => prev.filter((item) => item.threadId !== thread.threadId));
      toastManager.add({ type: "info", title: gt`Archived thread deleted` });
    }
  };

  const handleLoadMore = async () => {
    const tail = agentFilteredThreads.at(-1);
    if (agentFilter === ALL_BOTS && !tail) return;
    setBusy(true);
    const result = await runAction({
      environmentId,
      input: {
        _tag: "list",
        ...(agentFilter !== ALL_BOTS ? { agentId: agentFilter } : {}),
        ...(tail ? { before: { updatedAt: tail.updatedAt, threadId: tail.threadId } } : {}),
        limit: 50,
      },
    });
    setBusy(false);
    if (result._tag === "Success") {
      const outcome = result.value;
      if (outcome._tag === "listed") {
        setExtraThreads((prev) => [...prev, ...outcome.tasks]);
        setHasMore(outcome.hasMore);
      }
    }
  };

  return (
    <div className="space-y-4 text-xs">
      {label ? <h3 className="text-sm font-semibold">{label}</h3> : null}

      <div className="space-y-3 rounded-lg border border-border/70 p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="font-medium text-foreground">
              <T>Auto-archive idle threads policy</T>
            </div>
            <p className="text-2xs text-muted-foreground">
              {snapshot.lastSweepAt ? (
                <T>
                  Automatically archive inactive bot threads. Last sweep:{" "}
                  <Var>{formatDateTimeTimestamp(snapshot.lastSweepAt, timestampFormat)}</Var>
                </T>
              ) : (
                <T>Automatically archive inactive bot threads to keep agent workspaces clean.</T>
              )}
            </p>
          </div>
          {canManage ? (
            <div className="flex flex-wrap items-center gap-1.5">
              <Button
                size="xs"
                variant="outline"
                disabled={busy}
                onClick={() => void handleRunSweep()}
              >
                <PlayIcon className="size-3" aria-hidden />
                <T>Run sweep now</T>
              </Button>
              <Button
                size="xs"
                disabled={busy || !hasPolicyEdits}
                onClick={() => void handleSavePolicy()}
              >
                <SaveIcon className="size-3" aria-hidden />
                <T>Save policy</T>
              </Button>
            </div>
          ) : (
            <Badge size="sm" variant="outline">
              <T>Read-only</T>
            </Badge>
          )}
        </div>

        <div className="flex items-center justify-between gap-3">
          <span className="text-foreground">
            <T>Enable automatic idle thread archiving</T>
          </span>
          <Switch
            checked={effectivePolicy.enabled}
            disabled={!canManage || busy}
            aria-label={gt`Enable automatic idle thread archiving`}
            onCheckedChange={(checked) =>
              setPolicyDraft({ ...effectivePolicy, enabled: Boolean(checked) })
            }
          />
        </div>

        <div className="grid gap-3 sm:grid-cols-3">
          <div className="space-y-1">
            <div className="text-2xs font-medium text-muted-foreground">
              <T>Archive after idle days (1–365)</T>
            </div>
            <Input
              size="sm"
              type="number"
              min={1}
              max={365}
              disabled={!canManage || busy}
              value={policyInputDrafts.idleAfterDays ?? String(effectivePolicy.idleAfterDays)}
              onChange={(event) => {
                const raw = event.target.value;
                setPolicyInputDrafts((prev) => ({ ...prev, idleAfterDays: raw }));
              }}
              onBlur={() => {
                const raw = policyInputDrafts.idleAfterDays;
                if (raw === undefined) return;
                const next = clampInt(raw, effectivePolicy.idleAfterDays, 1, 365);
                if (next !== effectivePolicy.idleAfterDays) {
                  setPolicyDraft({ ...effectivePolicy, idleAfterDays: next });
                }
                setPolicyInputDrafts((prev) => {
                  const rest = { ...prev };
                  delete rest.idleAfterDays;
                  return rest;
                });
              }}
            />
          </div>
          <div className="space-y-1">
            <div className="text-2xs font-medium text-muted-foreground">
              <T>Max open threads per bot (5–500)</T>
            </div>
            <Input
              size="sm"
              type="number"
              min={5}
              max={500}
              disabled={!canManage || busy}
              value={
                policyInputDrafts.maxOpenThreadsPerAgent ??
                String(effectivePolicy.maxOpenThreadsPerAgent)
              }
              onChange={(event) => {
                const raw = event.target.value;
                setPolicyInputDrafts((prev) => ({ ...prev, maxOpenThreadsPerAgent: raw }));
              }}
              onBlur={() => {
                const raw = policyInputDrafts.maxOpenThreadsPerAgent;
                if (raw === undefined) return;
                const next = clampInt(raw, effectivePolicy.maxOpenThreadsPerAgent, 5, 500);
                if (next !== effectivePolicy.maxOpenThreadsPerAgent) {
                  setPolicyDraft({ ...effectivePolicy, maxOpenThreadsPerAgent: next });
                }
                setPolicyInputDrafts((prev) => {
                  const rest = { ...prev };
                  delete rest.maxOpenThreadsPerAgent;
                  return rest;
                });
              }}
            />
          </div>
          <div className="space-y-1">
            <div className="text-2xs font-medium text-muted-foreground">
              <T>Sweep interval minutes (5–1440)</T>
            </div>
            <Input
              size="sm"
              type="number"
              min={5}
              max={1440}
              disabled={!canManage || busy}
              value={
                policyInputDrafts.checkIntervalMinutes ??
                String(effectivePolicy.checkIntervalMinutes)
              }
              onChange={(event) => {
                const raw = event.target.value;
                setPolicyInputDrafts((prev) => ({ ...prev, checkIntervalMinutes: raw }));
              }}
              onBlur={() => {
                const raw = policyInputDrafts.checkIntervalMinutes;
                if (raw === undefined) return;
                const next = clampInt(raw, effectivePolicy.checkIntervalMinutes, 5, 1440);
                if (next !== effectivePolicy.checkIntervalMinutes) {
                  setPolicyDraft({ ...effectivePolicy, checkIntervalMinutes: next });
                }
                setPolicyInputDrafts((prev) => {
                  const rest = { ...prev };
                  delete rest.checkIntervalMinutes;
                  return rest;
                });
              }}
            />
          </div>
        </div>
      </div>

      <div className="space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 font-medium text-foreground">
            <ArchiveIcon className="size-3.5 text-muted-foreground" aria-hidden />
            <T>
              Archived bot threads (<Var>{snapshot.totalCount}</Var>)
            </T>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="w-40">
              <Select
                value={agentFilter}
                onValueChange={(value) => {
                  if (typeof value === "string") {
                    setAgentFilter(value);
                    setHasMore(null);
                  }
                }}
              >
                <SelectTrigger size="xs" aria-label={gt`Filter by bot`}>
                  <SelectValue>
                    {(value: string) =>
                      value === ALL_BOTS ? gt`All bots` : (botNameById.get(value) ?? value)
                    }
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  <SelectItem value={ALL_BOTS}>{gt`All bots`}</SelectItem>
                  {bots.map((bot) => (
                    <SelectItem key={bot.id} value={bot.id}>
                      {bot.name}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </div>
            <div className="w-52">
              <InputGroup>
                <InputGroupAddon align="inline-start">
                  <SearchIcon className="size-3.5 text-muted-foreground" aria-hidden />
                </InputGroupAddon>
                <InputGroupInput
                  size="sm"
                  value={search}
                  placeholder={gt`Search archived threads…`}
                  onChange={(event) => setSearch(event.target.value)}
                />
              </InputGroup>
            </div>
          </div>
        </div>

        {filteredThreads.length === 0 ? (
          <div className="rounded-lg border border-dashed p-6 text-center text-muted-foreground">
            <T>No archived bot threads match this filter.</T>
          </div>
        ) : (
          <div className="divide-y rounded-lg border">
            {filteredThreads.map((thread) => (
              <div
                key={thread.threadId}
                className="flex flex-wrap items-center justify-between gap-2 p-2.5"
              >
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="truncate font-medium text-foreground">
                      {thread.title || gt`Untitled thread`}
                    </span>
                    <Badge size="sm" variant="outline">
                      {messages(REASON_LABELS[thread.archivedReason])}
                    </Badge>
                    <Badge size="sm" variant="secondary">
                      {botNameById.get(thread.agentId) ?? thread.agentId}
                    </Badge>
                  </div>
                  <div className="text-2xs text-muted-foreground">
                    <T>
                      Closed <Var>{formatDateTimeTimestamp(thread.closedAt, timestampFormat)}</Var>{" "}
                      · Updated{" "}
                      <Var>{formatDateTimeTimestamp(thread.updatedAt, timestampFormat)}</Var>
                    </T>
                  </div>
                </div>
                {canManage ? (
                  <div className="flex shrink-0 items-center gap-1">
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={busy}
                      onClick={() => void handleRestore(thread)}
                    >
                      <ArchiveRestoreIcon className="size-3" aria-hidden />
                      <T>Restore</T>
                    </Button>
                    <Button
                      size="icon-xs"
                      variant="ghost"
                      disabled={busy}
                      aria-label={gt`Delete archived thread`}
                      onClick={() => void handleDelete(thread)}
                    >
                      <Trash2Icon className="size-3" />
                    </Button>
                  </div>
                ) : null}
              </div>
            ))}
          </div>
        )}

        {canLoadMore ? (
          <div className="flex justify-center">
            <Button
              size="xs"
              variant="outline"
              disabled={busy}
              onClick={() => void handleLoadMore()}
            >
              <T>Load more archived threads</T>
            </Button>
          </div>
        ) : null}
      </div>
    </div>
  );
}

export default function BotArchivedThreads({
  environments,
  close,
}: {
  readonly environments: readonly OpenBotEnvironment[];
  readonly close: () => void;
}) {
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogPopup className="sm:max-w-4xl">
        <DialogHeader>
          <DialogTitle>
            <T>Archived Bot Threads &amp; Auto-Archive</T>
          </DialogTitle>
          <DialogDescription>
            <T>
              Configure automatic archiving for idle bot threads, run manual sweeps, and restore or
              delete archived threads.
            </T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="space-y-6">
            {environments.map((environment) => (
              <BotArchivedThreadsPanel
                key={environment.environmentId}
                environmentId={environment.environmentId}
                label={environments.length > 1 ? environment.label : null}
              />
            ))}
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" onClick={close}>
            <T>Close</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
