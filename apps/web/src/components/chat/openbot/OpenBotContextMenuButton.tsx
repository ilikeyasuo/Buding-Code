import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OpenBotBot } from "@t3tools/contracts/openbot";
import type { OpenBotContextResult } from "@t3tools/contracts/openbotRuntime";
import { T, useGT, Var } from "gt-react";
import { GaugeIcon, Minimize2Icon, RefreshCwIcon, RotateCcwIcon } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { requestConfirmDialog } from "../../../confirmDialog";
import { serverEnvironment } from "../../../state/server";
import { useAtomCommand } from "../../../state/use-atom-command";
import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../../ui/popover";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../../ui/select";
import { SharedTooltipTrigger } from "../../ui/shared-tooltip";
import { Spinner } from "../../ui/spinner";
import { Switch } from "../../ui/switch";
import { toastManager } from "../../ui/toast";

const CACHE_DELAY_OPTIONS = [
  { ms: 300_000, label: "5m" },
  { ms: 900_000, label: "15m" },
  { ms: 1_800_000, label: "30m" },
  { ms: 3_600_000, label: "60m" },
] as const;

interface OpenBotContextControlsProps {
  readonly environmentId: EnvironmentId;
  readonly bots: ReadonlyArray<Pick<OpenBotBot, "id" | "name">>;
  readonly defaultAgentId?: string | null | undefined;
  readonly channelId?: string | null | undefined;
}

export function OpenBotContextControls(props: OpenBotContextControlsProps) {
  const targetKey = `${props.environmentId}:${props.channelId ?? ""}:${
    props.channelId ? "" : (props.defaultAgentId ?? "")
  }`;
  return <OpenBotContextControlsInner key={targetKey} {...props} />;
}

function OpenBotContextControlsInner({
  environmentId,
  bots,
  defaultAgentId,
  channelId = null,
}: OpenBotContextControlsProps) {
  const gt = useGT();
  const canOperate = useAtomValue(
    serverEnvironment.openbotContextAction.permissionAtom(environmentId),
  );
  const canConfigureCacheExpiry = useAtomValue(
    serverEnvironment.openbotContextAction.permissionAtom(environmentId, {
      _tag: "setCacheExpiry",
      enabled: true,
    }),
  );
  const runContext = useAtomCommand(serverEnvironment.openbotContextAction);

  const [selectedAgentId, setSelectedAgentId] = useState("");
  const [contextResult, setContextResult] = useState<OpenBotContextResult | null>(null);
  const [busyAction, setBusyAction] = useState<
    "status" | "compact" | "reset" | "setCacheExpiry" | null
  >(null);

  const fallbackAgentId =
    defaultAgentId && bots.some((bot) => bot.id === defaultAgentId)
      ? defaultAgentId
      : (bots[0]?.id ?? "");
  const effectiveAgentId = bots.some((bot) => bot.id === selectedAgentId)
    ? selectedAgentId
    : fallbackAgentId;

  const latestStatusAgentRef = useRef("");
  const fetchStatus = async (agentId: string) => {
    if (!agentId) return;
    latestStatusAgentRef.current = agentId;
    setBusyAction("status");
    const result = await runContext({
      environmentId,
      input: {
        _tag: "status",
        agentId,
        ...(channelId ? { channelId } : {}),
      },
    });
    if (latestStatusAgentRef.current !== agentId) return;
    setBusyAction(null);
    if (result._tag === "Success") {
      setContextResult(result.value);
    }
  };

  const loadStatus = useEffectEvent((agentId: string) => void fetchStatus(agentId));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Opening the controls (or switching bot) loads live server context status so the cache-expiry switch never shows a false OFF.
  useEffect(() => {
    let active = true;
    queueMicrotask(() => {
      if (active) loadStatus(effectiveAgentId);
    });
    return () => {
      active = false;
    };
  }, [effectiveAgentId]);

  const handleCompact = async () => {
    if (!effectiveAgentId || !canOperate) return;
    setBusyAction("compact");
    const result = await runContext({
      environmentId,
      input: {
        _tag: "compact",
        agentId: effectiveAgentId,
        ...(channelId ? { channelId } : {}),
        reason: "manual",
      },
    });
    setBusyAction(null);
    if (result._tag === "Success") {
      setContextResult(result.value);
      toastManager.add({ type: "success", title: gt`Context compacted` });
    }
  };

  const handleReset = async () => {
    if (!effectiveAgentId || !canOperate) return;
    const confirmed = await Promise.resolve(
      requestConfirmDialog(
        gt`Reset runtime context for this bot? Earlier session context will be cleared.`,
        { variant: "destructive" },
      ),
    );
    if (!confirmed) return;
    setBusyAction("reset");
    const result = await runContext({
      environmentId,
      input: {
        _tag: "reset",
        agentId: effectiveAgentId,
        ...(channelId ? { channelId } : {}),
      },
    });
    setBusyAction(null);
    if (result._tag === "Success") {
      setContextResult(result.value);
      toastManager.add({ type: "info", title: gt`Runtime context reset` });
    }
  };

  const handleCacheExpiryChange = async (enabled: boolean, delayMs?: number) => {
    if (!canConfigureCacheExpiry) return;
    setBusyAction("setCacheExpiry");
    const result = await runContext({
      environmentId,
      input: {
        _tag: "setCacheExpiry",
        enabled,
        ...(delayMs !== undefined ? { delayMs } : {}),
      },
    });
    setBusyAction(null);
    if (result._tag === "Success") {
      setContextResult(result.value);
      toastManager.add({ type: "success", title: gt`Updated cache-expiry compaction policy` });
    }
  };

  const state = contextResult?.state ?? null;
  const usedTokens = state?.usedTokens ?? null;
  const windowTokens = state?.windowTokens ?? null;
  const pct =
    usedTokens !== null && windowTokens !== null && windowTokens > 0
      ? Math.min(100, Math.round((usedTokens / windowTokens) * 100))
      : null;
  const cacheDelayMs = contextResult?.cacheExpiryDelayMs ?? 900_000;

  return (
    <div className="space-y-3 text-xs">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 font-medium text-foreground">
          <GaugeIcon className="size-3.5 text-muted-foreground" aria-hidden />
          <T>Context &amp; compaction</T>
        </div>
        <Button
          type="button"
          size="xs"
          variant="ghost"
          disabled={!effectiveAgentId || busyAction !== null}
          aria-label={gt`Refresh context status`}
          onClick={() => void fetchStatus(effectiveAgentId)}
        >
          {busyAction === "status" ? (
            <Spinner className="size-3" />
          ) : (
            <RefreshCwIcon className="size-3" aria-hidden />
          )}
          <T>Status</T>
        </Button>
      </div>

      {bots.length > 1 ? (
        <Select
          value={effectiveAgentId}
          disabled={busyAction !== null}
          onValueChange={(value) => {
            if (value) {
              setSelectedAgentId(value);
              setContextResult(null);
            }
          }}
        >
          <SelectTrigger size="xs" aria-label={gt`Bot context target`}>
            <SelectValue>
              {(value: string) => bots.find((bot) => bot.id === value)?.name ?? value}
            </SelectValue>
          </SelectTrigger>
          <SelectPopup>
            {bots.map((bot) => (
              <SelectItem key={bot.id} value={bot.id}>
                {bot.name}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      ) : null}

      {state ? (
        <div className="space-y-1.5 rounded-md border border-border/70 p-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-muted-foreground">
              <T>Compaction state</T>
            </span>
            <Badge
              size="sm"
              variant={
                state.compactionStatus === "failed"
                  ? "error"
                  : state.compactionStatus === "running"
                    ? "info"
                    : state.compactionStatus === "completed"
                      ? "success"
                      : "secondary"
              }
            >
              {state.compactionStatus === "running" ? (
                <T>Running</T>
              ) : state.compactionStatus === "completed" ? (
                <T>Completed</T>
              ) : state.compactionStatus === "failed" ? (
                <T>Failed</T>
              ) : (
                <T>Idle</T>
              )}
            </Badge>
          </div>
          {usedTokens !== null && windowTokens !== null ? (
            <div className="space-y-1">
              <div className="flex items-center justify-between font-mono text-2xs text-muted-foreground tabular-nums">
                <span>
                  <T>Tokens</T>
                </span>
                <span>
                  {usedTokens.toLocaleString()} / {windowTokens.toLocaleString()} ({pct}%)
                </span>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                <div className="h-full rounded-full bg-primary" style={{ width: `${pct ?? 0}%` }} />
              </div>
            </div>
          ) : null}
          {state.lastCompactedAt ? (
            <div className="text-2xs text-muted-foreground">
              <T>
                Last compacted: <Var>{new Date(state.lastCompactedAt).toLocaleTimeString()}</Var>
              </T>
            </div>
          ) : null}
        </div>
      ) : busyAction === "status" ? (
        <div className="flex items-center gap-2 text-2xs text-muted-foreground">
          <Spinner className="size-3" />
          <T>Loading context status…</T>
        </div>
      ) : (
        <p className="text-2xs text-muted-foreground">
          <T>Click Status to inspect token usage, or compact/reset the bot context directly.</T>
        </p>
      )}

      <div className="flex flex-wrap items-center gap-1.5">
        <Button
          type="button"
          size="xs"
          variant="outline"
          disabled={!canOperate || !effectiveAgentId || busyAction !== null}
          onClick={() => void handleCompact()}
        >
          {busyAction === "compact" ? (
            <Spinner className="size-3" />
          ) : (
            <Minimize2Icon className="size-3" aria-hidden />
          )}
          <T>Compact context</T>
        </Button>
        <Button
          type="button"
          size="xs"
          variant="destructive-outline"
          disabled={!canOperate || !effectiveAgentId || busyAction !== null}
          onClick={() => void handleReset()}
        >
          {busyAction === "reset" ? (
            <Spinner className="size-3" />
          ) : (
            <RotateCcwIcon className="size-3" aria-hidden />
          )}
          <T>Reset context</T>
        </Button>
      </div>

      <div className="space-y-2 border-t border-border/60 pt-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="font-medium text-foreground">
              <T>Compact on cache expiry</T>
            </div>
            <div className="text-2xs text-muted-foreground">
              <T>Automatically compact idle context before prompt cache expires.</T>
            </div>
          </div>
          {canConfigureCacheExpiry ? (
            <Switch
              checked={contextResult?.cacheExpiryEnabled ?? false}
              disabled={busyAction !== null || contextResult === null}
              aria-label={gt`Auto-compact on cache expiry`}
              onCheckedChange={(checked) =>
                void handleCacheExpiryChange(Boolean(checked), cacheDelayMs)
              }
            />
          ) : (
            <SharedTooltipTrigger
              render={<span className="inline-flex" />}
              label={<T>Only server admins can change cache-expiry compaction.</T>}
            >
              <Switch
                checked={contextResult?.cacheExpiryEnabled ?? false}
                disabled
                aria-label={gt`Auto-compact on cache expiry`}
              />
            </SharedTooltipTrigger>
          )}
        </div>
        {contextResult?.cacheExpiryEnabled ? (
          <div className="flex items-center justify-between gap-2">
            <span className="text-2xs text-muted-foreground">
              <T>Idle delay</T>
            </span>
            <Select
              value={String(cacheDelayMs)}
              disabled={!canConfigureCacheExpiry || busyAction !== null}
              onValueChange={(value) => {
                if (!value) return;
                const parsed = Number.parseInt(value, 10);
                if (Number.isFinite(parsed)) {
                  void handleCacheExpiryChange(true, parsed);
                }
              }}
            >
              <SelectTrigger size="xs" aria-label={gt`Cache expiry delay`}>
                <SelectValue>
                  {(selected: string) =>
                    CACHE_DELAY_OPTIONS.find((opt) => String(opt.ms) === selected)?.label ??
                    `${Math.round(Number(selected) / 60_000)}m`
                  }
                </SelectValue>
              </SelectTrigger>
              <SelectPopup>
                {CACHE_DELAY_OPTIONS.map((option) => (
                  <SelectItem key={option.ms} value={String(option.ms)}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </div>
        ) : null}
      </div>
    </div>
  );
}

export function OpenBotContextMenuButton({
  environmentId,
  bots,
  defaultAgentId,
  channelId = null,
  size = "icon-xs",
}: {
  readonly environmentId: EnvironmentId;
  readonly bots: ReadonlyArray<Pick<OpenBotBot, "id" | "name">>;
  readonly defaultAgentId?: string | null | undefined;
  readonly channelId?: string | null | undefined;
  readonly size?: "icon-xs" | "icon-sm";
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);

  if (bots.length === 0) return null;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <SharedTooltipTrigger
        render={
          <PopoverTrigger
            render={
              <Button
                type="button"
                size={size}
                variant="ghost"
                aria-label={gt`Context & compaction`}
              />
            }
          />
        }
        label={
          <>
            <T>Context &amp; compaction</T>
          </>
        }
      >
        <GaugeIcon aria-hidden />
      </SharedTooltipTrigger>
      <PopoverPopup align="end" className="w-80">
        <OpenBotContextControls
          environmentId={environmentId}
          bots={bots}
          defaultAgentId={defaultAgentId}
          channelId={channelId}
        />
      </PopoverPopup>
    </Popover>
  );
}
