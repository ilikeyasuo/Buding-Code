import { RegistryContext, useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  HostPressureLevel,
  HostResourcesSnapshot,
} from "@t3tools/contracts/resourceTelemetry";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { Plural, T, Var, part, plural, useGT, useMessages } from "gt-react";
import {
  CpuIcon,
  HardDriveIcon,
  MemoryStickIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { useContext, useState, useSyncExternalStore } from "react";

import { formatBytes } from "../../lib/formatBytes";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { cn } from "../../lib/utils";
import { environmentHostPressureAtom } from "../../state/presentation";
import { serverEnvironment } from "../../state/server";
import { percentOf, summarizeHostStorage } from "@t3tools/client-runtime/host-storage";
import { Button } from "../ui/button";
import { Skeleton } from "../ui/skeleton";

export type MachineMetricKind = "disk" | "memory" | "cpu";

export interface MachineAlertThresholds {
  readonly diskPercent: number;
  readonly memoryPercent: number;
  readonly cpuPercent: number;
}

export const MACHINE_ALERT_LEVEL_MIN = 50;
export const MACHINE_ALERT_LEVEL_MAX = 99;

export const DEFAULT_MACHINE_ALERT_THRESHOLDS: MachineAlertThresholds = {
  diskPercent: 90,
  memoryPercent: 90,
  cpuPercent: 95,
};

export interface LibraryMachineResourcesProps {
  readonly environmentId?: EnvironmentId;
  readonly snapshot?: HostResourcesSnapshot | null;
  readonly alerts?: MachineAlertThresholds;
  readonly onChangeAlerts?: (next: MachineAlertThresholds) => void;
}

const MACHINE_METRICS: readonly MachineMetricKind[] = ["disk", "memory", "cpu"];

const IDLE_HOST_RESOURCES_ATOM = Atom.make(
  AsyncResult.initial<HostResourcesSnapshot, never>(),
).pipe(Atom.withLabel("library:machine-resources:idle"));

function alertStorageKey(environmentId: EnvironmentId | undefined): string {
  return `t3code:openbot-machine-alerts:${environmentId ?? "default"}`;
}

function clampThreshold(value: unknown, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  const rounded = Math.round(value);
  return Math.max(MACHINE_ALERT_LEVEL_MIN, Math.min(MACHINE_ALERT_LEVEL_MAX, rounded));
}

function readStoredAlertThresholds(
  environmentId: EnvironmentId | undefined,
): MachineAlertThresholds {
  if (typeof window === "undefined") return DEFAULT_MACHINE_ALERT_THRESHOLDS;
  try {
    const raw = window.localStorage.getItem(alertStorageKey(environmentId));
    if (!raw) return DEFAULT_MACHINE_ALERT_THRESHOLDS;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return DEFAULT_MACHINE_ALERT_THRESHOLDS;
    const record = parsed as Record<string, unknown>;
    return {
      diskPercent: clampThreshold(record.diskPercent, DEFAULT_MACHINE_ALERT_THRESHOLDS.diskPercent),
      memoryPercent: clampThreshold(
        record.memoryPercent,
        DEFAULT_MACHINE_ALERT_THRESHOLDS.memoryPercent,
      ),
      cpuPercent: clampThreshold(record.cpuPercent, DEFAULT_MACHINE_ALERT_THRESHOLDS.cpuPercent),
    };
  } catch {
    return DEFAULT_MACHINE_ALERT_THRESHOLDS;
  }
}

function writeStoredAlertThresholds(
  environmentId: EnvironmentId | undefined,
  next: MachineAlertThresholds,
): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(alertStorageKey(environmentId), JSON.stringify(next));
  } catch {
    // Ignore storage quota or privacy-mode failures.
  }
}

function subscribeDocumentVisibility(onStoreChange: () => void): () => void {
  if (typeof document === "undefined") return () => {};
  document.addEventListener("visibilitychange", onStoreChange);
  return () => document.removeEventListener("visibilitychange", onStoreChange);
}

function readDocumentVisible(): boolean {
  return typeof document === "undefined" || document.visibilityState !== "hidden";
}

const readServerDocumentVisible = () => true;

type MetricTone = "normal" | "warning" | "danger";

function metricAlertLevel(alerts: MachineAlertThresholds, metric: MachineMetricKind): number {
  if (metric === "disk") return alerts.diskPercent;
  if (metric === "memory") return alerts.memoryPercent;
  return alerts.cpuPercent;
}

function metricTone(
  percent: number | null,
  level: number,
  pressureLevel: HostPressureLevel | undefined,
): MetricTone {
  if (pressureLevel === "severe") return "danger";
  if (percent !== null && percent >= level) {
    return percent >= Math.max(95, level + 10) ? "danger" : "warning";
  }
  if (pressureLevel === "elevated") return "warning";
  return "normal";
}

function toneFillClass(tone: MetricTone): string {
  if (tone === "danger") return "bg-destructive";
  if (tone === "warning") return "bg-warning";
  return "bg-primary";
}

function toneValueClass(tone: MetricTone): string {
  if (tone === "danger") return "text-destructive";
  if (tone === "warning") return "text-warning-foreground";
  return "text-foreground";
}

function omitDraftMetric(
  current: Partial<Record<MachineMetricKind, number>>,
  metric: MachineMetricKind,
): Partial<Record<MachineMetricKind, number>> {
  const next: Partial<Record<MachineMetricKind, number>> = { ...current };
  delete next[metric];
  return next;
}

function MetricIcon({ metric }: { readonly metric: MachineMetricKind }) {
  if (metric === "disk") {
    return <HardDriveIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />;
  }
  if (metric === "memory") {
    return <MemoryStickIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />;
  }
  return <CpuIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />;
}

export function LibraryMachineResources({
  environmentId,
  snapshot: snapshotOverride,
  alerts: alertsOverride,
  onChangeAlerts,
}: LibraryMachineResourcesProps) {
  const gt = useGT();
  const messages = useMessages();
  const registry = useContext(RegistryContext);

  const documentVisible = useSyncExternalStore(
    subscribeDocumentVisibility,
    readDocumentVisible,
    readServerDocumentVisible,
  );
  const liveResult = useAtomValue(
    environmentId !== undefined && snapshotOverride === undefined && documentVisible
      ? serverEnvironment.liveHostResources({ environmentId, input: {} })
      : IDLE_HOST_RESOURCES_ATOM,
  );
  const pressure = useAtomValue(environmentHostPressureAtom, (pressures) =>
    environmentId !== undefined ? pressures.get(environmentId) : undefined,
  );

  const [storedAlerts, setStoredAlerts] = useState<MachineAlertThresholds>(() =>
    readStoredAlertThresholds(environmentId),
  );
  const [draftLevels, setDraftLevels] = useState<Partial<Record<MachineMetricKind, number>>>({});
  const [alertsExpanded, setAlertsExpanded] = useState(false);

  const activeAlerts = alertsOverride ?? storedAlerts;
  const snapshot =
    snapshotOverride !== undefined
      ? snapshotOverride
      : liveResult._tag === "Success"
        ? liveResult.value
        : null;
  const isInitialLoading =
    snapshotOverride === undefined &&
    environmentId !== undefined &&
    AsyncResult.isInitial(liveResult);
  const loadError =
    snapshotOverride === undefined && AsyncResult.isFailure(liveResult)
      ? (thrownErrorMessage(liveResult.cause, messages) ?? gt`Could not read host metrics.`)
      : null;

  const storage = snapshot ? summarizeHostStorage(snapshot) : null;
  const memoryUsedBytes = snapshot
    ? Math.max(0, snapshot.totalMemoryBytes - snapshot.availableMemoryBytes)
    : 0;
  const memoryPercent =
    snapshot && snapshot.totalMemoryBytes > 0
      ? Math.floor((memoryUsedBytes / snapshot.totalMemoryBytes) * 100)
      : null;
  const diskPercent = storage !== null ? storage.primary.usedPercent : null;
  const cpuPercent =
    snapshot && snapshot.cpuUtilization !== null ? percentOf(snapshot.cpuUtilization) : null;

  const percentByMetric: Record<MachineMetricKind, number | null> = {
    disk: diskPercent,
    memory: memoryPercent,
    cpu: cpuPercent,
  };

  const pressureByMetric: Record<MachineMetricKind, HostPressureLevel | undefined> = {
    disk: pressure?.disk,
    memory: pressure?.memory,
    cpu: pressure?.cpu,
  };

  const levelOf = (metric: MachineMetricKind): number =>
    draftLevels[metric] ?? metricAlertLevel(activeAlerts, metric);

  const commitAlerts = (patch: Partial<MachineAlertThresholds>) => {
    const next: MachineAlertThresholds = {
      diskPercent: clampThreshold(patch.diskPercent ?? activeAlerts.diskPercent, 90),
      memoryPercent: clampThreshold(patch.memoryPercent ?? activeAlerts.memoryPercent, 90),
      cpuPercent: clampThreshold(patch.cpuPercent ?? activeAlerts.cpuPercent, 95),
    };
    if (onChangeAlerts) {
      onChangeAlerts(next);
    } else {
      setStoredAlerts(next);
      writeStoredAlertThresholds(environmentId, next);
    }
  };

  const isDefaultAlerts =
    activeAlerts.diskPercent === DEFAULT_MACHINE_ALERT_THRESHOLDS.diskPercent &&
    activeAlerts.memoryPercent === DEFAULT_MACHINE_ALERT_THRESHOLDS.memoryPercent &&
    activeAlerts.cpuPercent === DEFAULT_MACHINE_ALERT_THRESHOLDS.cpuPercent;

  const passedMetrics = MACHINE_METRICS.filter((metric) => {
    const percent = percentByMetric[metric];
    return percent !== null && percent >= levelOf(metric);
  });

  const metricLabel = (metric: MachineMetricKind): string => {
    if (metric === "disk") return gt`Disk`;
    if (metric === "memory") return gt`Memory`;
    return gt`CPU`;
  };

  const metricAlertLabel = (metric: MachineMetricKind): string => {
    if (metric === "disk") return gt`Disk alert`;
    if (metric === "memory") return gt`Memory alert`;
    return gt`CPU alert`;
  };

  const metricDetail = (metric: MachineMetricKind): string => {
    if (!snapshot) return gt`Unknown`;
    if (metric === "cpu") {
      return gt`${plural(
        { count: snapshot.cpuCount },
        {
          one: part`${{ count: snapshot.cpuCount }} core`,
          other: part`${{ count: snapshot.cpuCount }} cores`,
        },
      )}`;
    }
    if (metric === "disk") {
      if (!storage) return gt`Unknown`;
      return gt`${{ used: formatBytes(storage.primary.usedBytes) }} of ${{ total: formatBytes(storage.primary.totalBytes) }} · ${{ free: formatBytes(storage.primary.freeBytes) }} free`;
    }
    if (snapshot.totalMemoryBytes <= 0) return gt`Unknown`;
    return gt`${{ used: formatBytes(memoryUsedBytes) }} of ${{ total: formatBytes(snapshot.totalMemoryBytes) }}`;
  };

  const aboveAlertText = (metric: MachineMetricKind): string => {
    const level = levelOf(metric);
    if (metric === "disk") return gt`Disk usage is above ${{ level }}%`;
    if (metric === "memory") return gt`Memory usage is above ${{ level }}%`;
    return gt`CPU usage is above ${{ level }}%`;
  };

  const handleRefresh = () => {
    if (environmentId === undefined) return;
    registry.refresh(serverEnvironment.liveHostResources({ environmentId, input: {} }));
    registry.refresh(serverEnvironment.hostResources({ environmentId, input: {} }));
  };

  return (
    <section className="space-y-3 rounded-lg border p-3.5" aria-label={gt`Machine resources`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="space-y-0.5">
          <h3 className="text-xs font-semibold text-foreground">
            <T>Machine resources</T>
          </h3>
          <p className="text-2xs text-muted-foreground">
            <T>Updates live</T>
          </p>
        </div>
        <div className="flex items-center gap-1.5">
          <Button
            type="button"
            size="xs"
            variant={alertsExpanded ? "secondary" : "ghost"}
            onClick={() => setAlertsExpanded((current) => !current)}
          >
            <T>Alert thresholds</T>
          </Button>
          {environmentId !== undefined ? (
            <Button
              type="button"
              size="icon-xs"
              variant="ghost"
              aria-label={gt`Refresh machine resources`}
              onClick={handleRefresh}
            >
              <RefreshCwIcon className="size-3.5" aria-hidden />
            </Button>
          ) : null}
        </div>
      </div>

      {isInitialLoading ? (
        <div className="space-y-2">
          <Skeleton className="h-9 w-full" />
          <Skeleton className="h-9 w-full" />
          <Skeleton className="h-9 w-full" />
        </div>
      ) : snapshot === null ? (
        loadError ? (
          <div
            className="flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive/5 p-2.5 text-xs text-destructive"
            role="alert"
          >
            <TriangleAlertIcon className="mt-0.5 size-4 shrink-0" aria-hidden />
            <span>{loadError}</span>
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">
            <T>Host resource metrics are unavailable for this environment.</T>
          </p>
        )
      ) : (
        <ul className="space-y-2.5">
          {MACHINE_METRICS.map((metric) => {
            const percent = percentByMetric[metric];
            const level = levelOf(metric);
            const tone = metricTone(percent, level, pressureByMetric[metric]);
            const label = metricLabel(metric);

            return (
              <li
                key={metric}
                className="grid grid-cols-[auto_minmax(0,1fr)_minmax(6rem,10rem)_3rem] items-center gap-3 text-xs"
              >
                <MetricIcon metric={metric} />
                <div className="min-w-0">
                  <div className="font-medium text-foreground">{label}</div>
                  <div className="truncate text-2xs text-muted-foreground tabular-nums">
                    {metricDetail(metric)}
                  </div>
                </div>
                {percent !== null ? (
                  <>
                    <div
                      role="progressbar"
                      aria-label={label}
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-valuenow={percent}
                      className="relative h-2 w-full overflow-hidden rounded-full bg-muted"
                    >
                      <div
                        className={cn(
                          "h-full rounded-full transition-[width]",
                          toneFillClass(tone),
                        )}
                        style={{ width: `${Math.max(0, Math.min(100, percent))}%` }}
                      />
                      <span
                        className="pointer-events-none absolute inset-y-0 w-0.5 bg-foreground/60"
                        style={{ insetInlineStart: `${level}%` }}
                        aria-hidden
                      />
                    </div>
                    <span
                      className={cn("text-right font-medium tabular-nums", toneValueClass(tone))}
                    >
                      {percent}%
                    </span>
                  </>
                ) : (
                  <span className="col-span-2 text-right text-2xs text-muted-foreground">
                    <T>Unknown</T>
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {storage !== null && storage.disks.length > 1 ? (
        <div className="space-y-1 border-t pt-2">
          <div className="text-2xs font-medium text-muted-foreground">
            <T>
              Mounted volumes (<Var>{storage.disks.length}</Var>)
            </T>
          </div>
          <div className="grid gap-1 text-2xs text-muted-foreground tabular-nums sm:grid-cols-2">
            {storage.disks.map((disk) => (
              <div
                key={disk.mount}
                className="flex items-center justify-between gap-2 rounded bg-muted/40 px-2 py-1"
              >
                <span className="truncate font-medium text-foreground">{disk.displayName}</span>
                <span className="shrink-0">
                  {formatBytes(disk.usedBytes)} / {formatBytes(disk.totalBytes)} ({disk.usedPercent}
                  %)
                </span>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {passedMetrics[0] !== undefined ? (
        <div
          className="flex items-start gap-2 rounded-md border border-warning/40 bg-warning/10 p-2.5 text-xs"
          role="status"
        >
          <TriangleAlertIcon
            className="mt-0.5 size-4 shrink-0 text-warning-foreground"
            aria-hidden
          />
          <div className="space-y-0.5">
            <p className="font-medium text-foreground">{aboveAlertText(passedMetrics[0])}</p>
            <p className="text-2xs text-muted-foreground">
              {pressure && pressure.heaviestAgents.length > 0 ? (
                <T>
                  <Plural
                    n={pressure.heaviestAgents.length}
                    one={
                      <>
                        <Var>{pressure.heaviestAgents.length}</Var> heavy agent process detected on
                        this host.
                      </>
                    }
                  >
                    <Var>{pressure.heaviestAgents.length}</Var> heavy agent processes detected on
                    this host.
                  </Plural>
                </T>
              ) : (
                <T>
                  Threshold alert active for this host. Adjust thresholds below or free resources.
                </T>
              )}
            </p>
          </div>
        </div>
      ) : null}

      {alertsExpanded ? (
        <div className="space-y-2.5 border-t pt-3">
          <div className="flex items-center justify-between gap-2">
            <h4 className="text-xs font-medium text-foreground">
              <T>Alert thresholds</T>
            </h4>
            {!isDefaultAlerts ? (
              <Button
                type="button"
                size="xs"
                variant="ghost"
                onClick={() => {
                  setDraftLevels({});
                  commitAlerts(DEFAULT_MACHINE_ALERT_THRESHOLDS);
                }}
              >
                <RotateCcwIcon className="size-3" aria-hidden />
                <T>Reset defaults</T>
              </Button>
            ) : null}
          </div>
          <div className="space-y-2.5">
            {MACHINE_METRICS.map((metric) => {
              const currentLevel = levelOf(metric);
              const label = metricAlertLabel(metric);
              return (
                <div key={metric} className="space-y-1">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="text-muted-foreground">{label}</span>
                    <span className="font-medium text-foreground tabular-nums">
                      <T>
                        Above <Var>{currentLevel}</Var>%
                      </T>
                    </span>
                  </div>
                  <input
                    type="range"
                    aria-label={label}
                    min={MACHINE_ALERT_LEVEL_MIN}
                    max={MACHINE_ALERT_LEVEL_MAX}
                    step={1}
                    value={currentLevel}
                    onChange={(event) => {
                      const next = Number(event.target.value);
                      setDraftLevels((current) => ({ ...current, [metric]: next }));
                    }}
                    onPointerUp={() => {
                      const draft = draftLevels[metric];
                      if (draft === undefined) return;
                      setDraftLevels((current) => omitDraftMetric(current, metric));
                      const patch: Partial<MachineAlertThresholds> =
                        metric === "disk"
                          ? { diskPercent: draft }
                          : metric === "memory"
                            ? { memoryPercent: draft }
                            : { cpuPercent: draft };
                      commitAlerts(patch);
                    }}
                    onTouchEnd={() => {
                      const draft = draftLevels[metric];
                      if (draft === undefined) return;
                      setDraftLevels((current) => omitDraftMetric(current, metric));
                      const patch: Partial<MachineAlertThresholds> =
                        metric === "disk"
                          ? { diskPercent: draft }
                          : metric === "memory"
                            ? { memoryPercent: draft }
                            : { cpuPercent: draft };
                      commitAlerts(patch);
                    }}
                    onBlur={() => {
                      const draft = draftLevels[metric];
                      if (draft === undefined) return;
                      setDraftLevels((current) => omitDraftMetric(current, metric));
                      const patch: Partial<MachineAlertThresholds> =
                        metric === "disk"
                          ? { diskPercent: draft }
                          : metric === "memory"
                            ? { memoryPercent: draft }
                            : { cpuPercent: draft };
                      commitAlerts(patch);
                    }}
                    onKeyUp={() => {
                      const draft = draftLevels[metric];
                      if (draft === undefined) return;
                      setDraftLevels((current) => omitDraftMetric(current, metric));
                      const patch: Partial<MachineAlertThresholds> =
                        metric === "disk"
                          ? { diskPercent: draft }
                          : metric === "memory"
                            ? { memoryPercent: draft }
                            : { cpuPercent: draft };
                      commitAlerts(patch);
                    }}
                    className="h-1.5 w-full cursor-pointer accent-primary"
                  />
                </div>
              );
            })}
          </div>
        </div>
      ) : null}
    </section>
  );
}
