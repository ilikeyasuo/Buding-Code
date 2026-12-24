import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { HostResourcesSnapshot } from "@t3tools/contracts/resourceTelemetry";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { T, Var, useGT } from "gt-react";
import { XIcon } from "lucide-react";
import { useId, useState } from "react";

import { formatBytes } from "../../lib/formatBytes";
import { cn } from "../../lib/utils";
import { serverEnvironment } from "../../state/server";
import { summarizeHostStorage } from "@t3tools/client-runtime/host-storage";
import { Button } from "../ui/button";
import {
  DEFAULT_MACHINE_ALERT_THRESHOLDS,
  MACHINE_ALERT_LEVEL_MAX,
  MACHINE_ALERT_LEVEL_MIN,
  type MachineAlertThresholds,
  type MachineMetricKind,
} from "./LibraryMachineResources";
import { openOpenBotWorkspaceModal } from "./OpenBotWorkspaceModalsHost";

const GB = 1024 ** 3;
const MACHINE_DISMISSED_PREFIX = "openbot:machine-card-dismissed:";
const STORAGE_DISMISSED_PREFIX = "openbot:storage-card-dismissed:";
const MACHINE_METRICS: readonly MachineMetricKind[] = ["disk", "memory", "cpu"];

const IDLE_HOST_RESOURCES_ATOM = Atom.make(
  AsyncResult.initial<HostResourcesSnapshot, never>(),
).pipe(Atom.withLabel("sidebar:alert-cards:idle"));

export type SidebarStorageLevel = "low" | "full";

export interface SidebarMachineAlertState {
  readonly serverId: EnvironmentId;
  readonly metric: MachineMetricKind;
  readonly percent: number;
  readonly level: number;
  readonly freeBytes: number | null;
  readonly critical: boolean;
}

export interface SidebarStorageAlertState {
  readonly serverId: EnvironmentId;
  readonly level: SidebarStorageLevel;
  readonly freeBytes: number;
  readonly totalBytes: number;
  readonly thisComputer: boolean;
}

export type SelectedSidebarAlertCard =
  | { readonly kind: "machine"; readonly card: SidebarMachineAlertState }
  | { readonly kind: "storage"; readonly card: SidebarStorageAlertState }
  | null;

function clampThreshold(value: unknown, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.max(MACHINE_ALERT_LEVEL_MIN, Math.min(MACHINE_ALERT_LEVEL_MAX, Math.round(value)));
}

function readAlertThresholds(environmentId: EnvironmentId): MachineAlertThresholds {
  if (typeof window === "undefined") return DEFAULT_MACHINE_ALERT_THRESHOLDS;
  try {
    const raw = window.localStorage.getItem(`t3code:openbot-machine-alerts:${environmentId}`);
    if (!raw) return DEFAULT_MACHINE_ALERT_THRESHOLDS;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return DEFAULT_MACHINE_ALERT_THRESHOLDS;
    const rec = parsed as Record<string, unknown>;
    return {
      diskPercent: clampThreshold(rec.diskPercent, DEFAULT_MACHINE_ALERT_THRESHOLDS.diskPercent),
      memoryPercent: clampThreshold(
        rec.memoryPercent,
        DEFAULT_MACHINE_ALERT_THRESHOLDS.memoryPercent,
      ),
      cpuPercent: clampThreshold(rec.cpuPercent, DEFAULT_MACHINE_ALERT_THRESHOLDS.cpuPercent),
    };
  } catch {
    return DEFAULT_MACHINE_ALERT_THRESHOLDS;
  }
}

function machineSignature(state: Pick<SidebarMachineAlertState, "metric" | "level">): string {
  return `${state.metric}:${state.level}`;
}

function readMachineDismissed(serverId: string): string | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage.getItem(MACHINE_DISMISSED_PREFIX + serverId);
  } catch {
    return null;
  }
}

function writeMachineDismissed(serverId: string, value: string | null): void {
  if (typeof window === "undefined") return;
  try {
    if (value) window.localStorage.setItem(MACHINE_DISMISSED_PREFIX + serverId, value);
    else window.localStorage.removeItem(MACHINE_DISMISSED_PREFIX + serverId);
  } catch {
    // Ignore storage access failures.
  }
}

function readStorageDismissed(serverId: string): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(STORAGE_DISMISSED_PREFIX + serverId) === "true";
  } catch {
    return false;
  }
}

function writeStorageDismissed(serverId: string, dismissed: boolean): void {
  if (typeof window === "undefined") return;
  try {
    if (dismissed) window.localStorage.setItem(STORAGE_DISMISSED_PREFIX + serverId, "true");
    else window.localStorage.removeItem(STORAGE_DISMISSED_PREFIX + serverId);
  } catch {
    // Ignore storage access failures.
  }
}

export function computeMachineAlert(
  serverId: EnvironmentId,
  snapshot: HostResourcesSnapshot,
  thresholds: MachineAlertThresholds = DEFAULT_MACHINE_ALERT_THRESHOLDS,
): SidebarMachineAlertState | null {
  const storage = summarizeHostStorage(snapshot);
  let worst: SidebarMachineAlertState | null = null;

  for (const metric of MACHINE_METRICS) {
    let ratio: number | null = null;
    let freeBytes: number | null = null;
    let level = thresholds.diskPercent;

    if (metric === "disk") {
      if (storage && storage.primary.totalBytes > 0) {
        ratio = storage.primary.usedBytes / storage.primary.totalBytes;
        freeBytes = storage.primary.freeBytes;
      }
      level = thresholds.diskPercent;
    } else if (metric === "memory") {
      if (snapshot.totalMemoryBytes > 0) {
        const used = Math.max(0, snapshot.totalMemoryBytes - snapshot.availableMemoryBytes);
        ratio = used / snapshot.totalMemoryBytes;
        freeBytes = snapshot.availableMemoryBytes;
      }
      level = thresholds.memoryPercent;
    } else {
      ratio = snapshot.cpuUtilization;
      level = thresholds.cpuPercent;
    }

    if (ratio === null || !Number.isFinite(ratio)) continue;
    const percent = Math.floor(Math.max(0, Math.min(1, ratio)) * 100);
    if (percent < level || (worst && percent - level <= worst.percent - worst.level)) continue;
    worst = {
      serverId,
      metric,
      percent,
      level,
      freeBytes,
      critical: percent >= Math.max(95, level + 10),
    };
  }

  return worst;
}

export function computeStorageAlert(
  serverId: EnvironmentId,
  snapshot: HostResourcesSnapshot,
  thisComputer: boolean,
): SidebarStorageAlertState | null {
  const storage = summarizeHostStorage(snapshot);
  if (!storage || storage.primary.totalBytes <= 0) return null;
  const { freeBytes, totalBytes } = storage.primary;
  let level: SidebarStorageLevel | null = null;
  if (freeBytes < Math.min(totalBytes * 0.02, GB)) {
    level = "full";
  } else if (freeBytes < Math.min(totalBytes * 0.1, 5 * GB)) {
    level = "low";
  }
  if (!level) return null;
  return { serverId, level, freeBytes, totalBytes, thisComputer };
}

export function selectSidebarAlertCard(
  machine: SidebarMachineAlertState | null,
  storage: SidebarStorageAlertState | null,
): SelectedSidebarAlertCard {
  if (
    machine &&
    (machine.metric === "disk" || !storage || (machine.critical && storage.level !== "full"))
  ) {
    return { kind: "machine", card: machine };
  }
  return storage ? { kind: "storage", card: storage } : null;
}

function RadialMeter({
  percent,
  danger,
  label,
  valueText,
}: {
  readonly percent: number;
  readonly danger: boolean;
  readonly label: string;
  readonly valueText: string;
}) {
  const clamped = Math.max(0, Math.min(100, Math.round(percent)));
  const radius = 15;
  const circumference = 2 * Math.PI * radius;
  const dashOffset = circumference * (1 - clamped / 100);

  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={clamped}
      aria-valuetext={valueText}
      className="relative flex size-9 shrink-0 items-center justify-center"
    >
      <svg viewBox="0 0 36 36" className="size-9 -rotate-90" aria-hidden="true">
        <circle
          cx="18"
          cy="18"
          r={radius}
          fill="none"
          stroke="currentColor"
          strokeWidth="3"
          className="text-muted-foreground/20"
        />
        <circle
          cx="18"
          cy="18"
          r={radius}
          fill="none"
          stroke="currentColor"
          strokeWidth="3"
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={dashOffset}
          className={danger ? "text-destructive" : "text-warning-foreground"}
        />
      </svg>
      <span className="absolute font-mono text-3xs font-semibold tabular-nums text-foreground">
        {clamped}%
      </span>
    </div>
  );
}

export interface SidebarMachineCardProps {
  readonly serverName: string;
  readonly metric: MachineMetricKind;
  readonly percent: number;
  readonly level: number;
  readonly freeBytes: number | null;
  readonly recipientName?: string | null | undefined;
  readonly critical: boolean;
  readonly onOpenDetails: () => void;
  readonly onDismiss: () => void;
}

function SidebarMachineCard({
  serverName,
  metric,
  percent,
  level,
  freeBytes,
  recipientName,
  critical,
  onOpenDetails,
  onDismiss,
}: SidebarMachineCardProps) {
  const gt = useGT();
  const titleId = useId();
  const percentText = `${percent}%`;
  const levelText = `${level}%`;

  const title =
    metric === "disk"
      ? gt`Disk above ${{ level: levelText }}`
      : metric === "memory"
        ? gt`Memory above ${{ level: levelText }}`
        : gt`CPU above ${{ level: levelText }}`;

  const body =
    metric !== "cpu" && freeBytes !== null
      ? gt`${{ server: serverName }} · ${{ free: formatBytes(freeBytes) }} free`
      : gt`${{ server: serverName }} · ${{ percent: percentText }} busy`;

  return (
    <section
      data-level={critical ? "full" : "low"}
      aria-labelledby={titleId}
      className={cn(
        "flex flex-col gap-2 rounded-lg border p-2.5 text-xs",
        critical ? "border-destructive/40 bg-destructive/10" : "border-warning/40 bg-warning/10",
      )}
    >
      <div className="flex items-start gap-2">
        <RadialMeter
          percent={percent}
          danger={critical}
          label={gt`Machine use on ${{ server: serverName }}`}
          valueText={gt`${{ percent: percentText }} used`}
        />
        <div className="min-w-0 flex-1 space-y-0.5">
          <strong id={titleId} className="block truncate font-semibold text-sidebar-foreground">
            {title}
          </strong>
          <p className="text-2xs text-sidebar-muted-foreground">{body}</p>
        </div>
        {!critical ? (
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            aria-label={gt`Hide until the next alert`}
            onClick={onDismiss}
          >
            <XIcon className="size-3" aria-hidden />
          </Button>
        ) : null}
      </div>

      {recipientName ? (
        <p className="text-2xs text-sidebar-muted-foreground">
          <T>
            The alert goes to <Var>{recipientName}</Var>
          </T>
        </p>
      ) : null}

      <Button type="button" variant="outline" size="xs" onClick={onOpenDetails}>
        {metric === "disk" ? <T>Free up space</T> : <T>View details</T>}
      </Button>
    </section>
  );
}

export interface SidebarStorageCardProps {
  readonly level: SidebarStorageLevel;
  readonly serverName: string;
  readonly freeBytes: number;
  readonly totalBytes: number;
  readonly thisComputer?: boolean;
  readonly onFreeUpSpace: () => void;
  readonly onDismiss: () => void;
}

function SidebarStorageCard({
  level,
  serverName,
  freeBytes,
  totalBytes,
  thisComputer = false,
  onFreeUpSpace,
  onDismiss,
}: SidebarStorageCardProps) {
  const gt = useGT();
  const titleId = useId();
  const full = level === "full";
  const usedBytes = Math.max(0, totalBytes - freeBytes);
  const ratio = totalBytes > 0 ? usedBytes / totalBytes : 0;
  const percent = Math.floor(ratio * 100);
  const percentText = `${percent}%`;
  const usedText = formatBytes(usedBytes);
  const totalText = formatBytes(totalBytes);

  const body = thisComputer
    ? full
      ? gt`${{ used: usedText }} of ${{ total: totalText }} used on this computer. Agents can fail to save files.`
      : gt`${{ used: usedText }} of ${{ total: totalText }} used on this computer.`
    : full
      ? gt`${{ used: usedText }} of ${{ total: totalText }} used on ${{ server: serverName }}. Agents can fail to save files.`
      : gt`${{ used: usedText }} of ${{ total: totalText }} used on ${{ server: serverName }}.`;

  return (
    <section
      data-level={level}
      aria-labelledby={titleId}
      className={cn(
        "flex flex-col gap-2 rounded-lg border p-2.5 text-xs",
        full ? "border-destructive/40 bg-destructive/10" : "border-warning/40 bg-warning/10",
      )}
    >
      <div className="flex items-start gap-2">
        <RadialMeter
          percent={percent}
          danger={full}
          label={
            thisComputer
              ? gt`Storage used on this computer`
              : gt`Storage used on ${{ server: serverName }}`
          }
          valueText={gt`${{ percent: percentText }} used`}
        />
        <div className="min-w-0 flex-1 space-y-0.5">
          <strong id={titleId} className="block truncate font-semibold text-sidebar-foreground">
            {full ? <T>Storage full</T> : <T>Storage almost full</T>}
          </strong>
          <p className="text-2xs text-sidebar-muted-foreground">{body}</p>
        </div>
        {!full ? (
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            aria-label={gt`Hide until storage is full`}
            onClick={onDismiss}
          >
            <XIcon className="size-3" aria-hidden />
          </Button>
        ) : null}
      </div>

      <Button type="button" variant="outline" size="xs" onClick={onFreeUpSpace}>
        <T>Free up space</T>
      </Button>
    </section>
  );
}

export function useSidebarAlertCards({
  environmentId,
  thisComputer = false,
}: {
  readonly environmentId: EnvironmentId | null | undefined;
  readonly thisComputer?: boolean;
}) {
  const [dismissVersion, setDismissVersion] = useState(0);
  const resourcesResult = useAtomValue(
    environmentId
      ? serverEnvironment.hostResources({ environmentId, input: {} })
      : IDLE_HOST_RESOURCES_ATOM,
  );
  const snapshot = AsyncResult.isSuccess(resourcesResult) ? resourcesResult.value : null;

  let machine: SidebarMachineAlertState | null = null;
  let storage: SidebarStorageAlertState | null = null;

  if (environmentId && snapshot) {
    // Reference dismissVersion so dismissing re-reads localStorage in render.
    void dismissVersion;
    const rawMachine = computeMachineAlert(
      environmentId,
      snapshot,
      readAlertThresholds(environmentId),
    );
    if (
      rawMachine &&
      (rawMachine.critical || readMachineDismissed(environmentId) !== machineSignature(rawMachine))
    ) {
      machine = rawMachine;
    }

    const rawStorage = computeStorageAlert(environmentId, snapshot, thisComputer);
    if (rawStorage && (rawStorage.level === "full" || !readStorageDismissed(environmentId))) {
      storage = rawStorage;
    }
  }

  const selected = selectSidebarAlertCard(machine, storage);

  return {
    selected,
    shown: selected !== null,
    dismissMachine: (card: SidebarMachineAlertState) => {
      writeMachineDismissed(card.serverId, machineSignature(card));
      setDismissVersion((count) => count + 1);
    },
    dismissStorage: (serverId: EnvironmentId) => {
      writeStorageDismissed(serverId, true);
      setDismissVersion((count) => count + 1);
    },
  };
}

export interface SidebarAlertCardsProps {
  readonly environmentId: EnvironmentId | null | undefined;
  readonly serverName: string;
  readonly thisComputer?: boolean;
  readonly recipientName?: string | null | undefined;
  readonly onOpenStorage?: ((serverId: EnvironmentId) => void) | undefined;
}

export function SidebarAlertCards({
  environmentId,
  serverName,
  thisComputer = false,
  recipientName,
  onOpenStorage,
}: SidebarAlertCardsProps) {
  const state = useSidebarAlertCards({ environmentId, thisComputer });
  const openDetails = (serverId: EnvironmentId) => {
    if (onOpenStorage) {
      onOpenStorage(serverId);
      return;
    }
    openOpenBotWorkspaceModal("library", { environmentId: serverId });
  };

  if (!state.selected) return null;

  if (state.selected.kind === "machine") {
    const card = state.selected.card;
    return (
      <SidebarMachineCard
        serverName={serverName}
        metric={card.metric}
        percent={card.percent}
        level={card.level}
        freeBytes={card.freeBytes}
        recipientName={recipientName}
        critical={card.critical}
        onOpenDetails={() => openDetails(card.serverId)}
        onDismiss={() => state.dismissMachine(card)}
      />
    );
  }

  const card = state.selected.card;
  return (
    <SidebarStorageCard
      level={card.level}
      serverName={serverName}
      freeBytes={card.freeBytes}
      totalBytes={card.totalBytes}
      thisComputer={card.thisComputer}
      onFreeUpSpace={() => openDetails(card.serverId)}
      onDismiss={() => state.dismissStorage(card.serverId)}
    />
  );
}
