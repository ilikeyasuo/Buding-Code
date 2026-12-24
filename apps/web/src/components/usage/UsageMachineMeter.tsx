import type { UsageMachineMetrics } from "@t3tools/contracts/usage";
import { formatCount, formatPercent } from "@t3tools/shared/usageFormat";
import type { EnvironmentMachineMetrics } from "@t3tools/shared/usageMerge";
import { T, useGT, useLocale, Var, plural, part } from "gt-react";
import { CpuIcon, DatabaseIcon, HardDriveIcon, MemoryStickIcon, ServerIcon } from "lucide-react";
import { useState } from "react";

import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";

type MeterTone = "normal" | "warning" | "critical";

function clampPercent(value: number | null): number | null {
  if (value === null || !Number.isFinite(value)) return null;
  return Math.max(0, Math.min(100, Math.round(value)));
}

function cpuPercent(metrics: UsageMachineMetrics): number | null {
  if (
    typeof metrics.cpuUsagePercent === "number" &&
    Number.isFinite(metrics.cpuUsagePercent) &&
    metrics.cpuUsagePercent >= 0
  ) {
    return clampPercent(metrics.cpuUsagePercent);
  }
  if (metrics.cpuCount <= 0) return null;
  return clampPercent((metrics.cpuLoad1m / metrics.cpuCount) * 100);
}

function memoryPercent(metrics: UsageMachineMetrics): number | null {
  if (metrics.memoryTotalBytes <= 0) return null;
  return clampPercent((metrics.memoryUsedBytes / metrics.memoryTotalBytes) * 100);
}

function diskPercent(metrics: UsageMachineMetrics): number | null {
  if (
    metrics.diskTotalBytes === null ||
    metrics.diskUsedBytes === null ||
    metrics.diskTotalBytes <= 0
  ) {
    return null;
  }
  return clampPercent((metrics.diskUsedBytes / metrics.diskTotalBytes) * 100);
}

function openbotStoragePercent(metrics: UsageMachineMetrics): number | null {
  if (metrics.diskTotalBytes === null || metrics.diskTotalBytes <= 0) return null;
  return clampPercent((metrics.openbotDataBytes / metrics.diskTotalBytes) * 100);
}

function meterTone(percent: number | null): MeterTone {
  if (percent === null) return "normal";
  if (percent >= 90) return "critical";
  if (percent >= 75) return "warning";
  return "normal";
}

function toneBarClass(tone: MeterTone): string {
  if (tone === "critical") return "bg-destructive";
  if (tone === "warning") return "bg-warning";
  return "bg-foreground/75";
}

function toneTextClass(tone: MeterTone): string {
  if (tone === "critical") return "text-destructive";
  if (tone === "warning") return "text-warning-foreground";
  return "text-foreground";
}

const BYTE_UNITS = ["B", "KB", "MB", "GB", "TB", "PB"] as const;

function formatBytes(bytes: number, locale?: string): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  let scaled = bytes;
  let unit = 0;
  while (scaled >= 1024 && unit < BYTE_UNITS.length - 1) {
    scaled /= 1024;
    unit += 1;
  }
  const maximumFractionDigits = unit === 0 ? 0 : scaled >= 100 ? 0 : 1;
  const formatted = new Intl.NumberFormat(
    locale === undefined || locale === "en" ? "en-US" : locale,
    {
      maximumFractionDigits,
    },
  ).format(scaled);
  return `${formatted} ${BYTE_UNITS[unit]}`;
}

function formatUptime(uptimeSeconds: number): string {
  const totalMinutes = Math.max(0, Math.floor(uptimeSeconds / 60));
  const days = Math.floor(totalMinutes / (60 * 24));
  const hours = Math.floor((totalMinutes % (60 * 24)) / 60);
  const minutes = totalMinutes % 60;
  if (days > 0) return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
  if (hours > 0) return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
  return `${minutes}m`;
}

function RadialRing({ percent, tone }: { readonly percent: number; readonly tone: MeterTone }) {
  const radius = 5.5;
  const circumference = 2 * Math.PI * radius;
  const clamped = Math.max(0, Math.min(100, percent));
  const offset = circumference * (1 - clamped / 100);
  return (
    <svg
      aria-hidden
      viewBox="0 0 14 14"
      className={cn("size-3.5 shrink-0 -rotate-90", toneTextClass(tone))}
    >
      <circle
        cx="7"
        cy="7"
        r={radius}
        fill="none"
        stroke="currentColor"
        strokeOpacity="0.2"
        strokeWidth="1.75"
      />
      <circle
        cx="7"
        cy="7"
        r={radius}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeDasharray={circumference}
        strokeDashoffset={offset}
      />
    </svg>
  );
}

function ProgressTrack({
  percent,
  tone,
  label,
}: {
  readonly percent: number | null;
  readonly tone: MeterTone;
  readonly label: string;
}) {
  const widthPercent = percent === null ? 0 : Math.max(0, Math.min(100, percent));
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent ?? undefined}
      className="h-1.5 w-full overflow-hidden rounded-full bg-muted"
    >
      <div
        className={cn("h-full rounded-full transition-[width]", toneBarClass(tone))}
        style={{ width: `${widthPercent}%` }}
      />
    </div>
  );
}

function MachineMeterRows({ metrics }: { readonly metrics: UsageMachineMetrics }) {
  const gt = useGT();
  const locale = useLocale();
  const cpu = cpuPercent(metrics);
  const mem = memoryPercent(metrics);
  const disk = diskPercent(metrics);
  const openbotPct = openbotStoragePercent(metrics);
  const cpuTone = meterTone(cpu);
  const memTone = meterTone(mem);
  const diskTone = meterTone(disk);

  const cpuValue = cpu === null ? gt`Unknown` : formatPercent(cpu / 100, 0, locale);
  const memValue = mem === null ? gt`Unknown` : formatPercent(mem / 100, 0, locale);
  const diskValue = disk === null ? gt`Unavailable` : formatPercent(disk / 100, 0, locale);
  const openbotValue = formatBytes(metrics.openbotDataBytes, locale);

  const botSummary = gt`${plural(
    { bots: metrics.activeBots },
    {
      one: part`${{ botsFormatted: formatCount(metrics.activeBots, locale) }} bot`,
      other: part`${{ botsFormatted: formatCount(metrics.activeBots, locale) }} bots`,
    },
  )} · ${plural(
    { channels: metrics.activeChannels },
    {
      one: part`${{ channelsFormatted: formatCount(metrics.activeChannels, locale) }} channel`,
      other: part`${{ channelsFormatted: formatCount(metrics.activeChannels, locale) }} channels`,
    },
  )}`;

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-1.5">
        <div className="flex items-center justify-between gap-2 text-xs">
          <span className="inline-flex items-center gap-1.5 text-muted-foreground">
            <CpuIcon aria-hidden className="size-3.5 shrink-0" />
            <T>CPU</T>
          </span>
          <span className={cn("font-medium tabular-nums", toneTextClass(cpuTone))}>{cpuValue}</span>
        </div>
        <ProgressTrack percent={cpu} tone={cpuTone} label={gt`CPU load`} />
        <span className="text-2xs text-muted-foreground tabular-nums">
          {gt`Load ${{ load: metrics.cpuLoad1m.toFixed(2) }} · ${plural(
            { count: metrics.cpuCount },
            {
              one: part`${{ count: metrics.cpuCount }} core`,
              other: part`${{ count: metrics.cpuCount }} cores`,
            },
          )}`}
        </span>
      </div>

      <div className="flex flex-col gap-1.5">
        <div className="flex items-center justify-between gap-2 text-xs">
          <span className="inline-flex items-center gap-1.5 text-muted-foreground">
            <MemoryStickIcon aria-hidden className="size-3.5 shrink-0" />
            <T>Memory</T>
          </span>
          <span className={cn("font-medium tabular-nums", toneTextClass(memTone))}>{memValue}</span>
        </div>
        <ProgressTrack percent={mem} tone={memTone} label={gt`Memory usage`} />
        <span className="text-2xs text-muted-foreground tabular-nums">
          {gt`${{ used: formatBytes(metrics.memoryUsedBytes, locale) }} / ${{ total: formatBytes(metrics.memoryTotalBytes, locale) }}`}
        </span>
      </div>

      <div className="flex flex-col gap-1.5">
        <div className="flex items-center justify-between gap-2 text-xs">
          <span className="inline-flex items-center gap-1.5 text-muted-foreground">
            <HardDriveIcon aria-hidden className="size-3.5 shrink-0" />
            <T>Disk</T>
          </span>
          <span className={cn("font-medium tabular-nums", toneTextClass(diskTone))}>
            {diskValue}
          </span>
        </div>
        <ProgressTrack percent={disk} tone={diskTone} label={gt`Disk usage`} />
        <span className="text-2xs text-muted-foreground tabular-nums">
          {metrics.diskUsedBytes !== null && metrics.diskTotalBytes !== null
            ? gt`${{ used: formatBytes(metrics.diskUsedBytes, locale) }} / ${{ total: formatBytes(metrics.diskTotalBytes, locale) }}`
            : gt`Disk metrics unavailable`}
        </span>
      </div>

      <div className="flex flex-col gap-1.5">
        <div className="flex items-center justify-between gap-2 text-xs">
          <span className="inline-flex items-center gap-1.5 text-muted-foreground">
            <DatabaseIcon aria-hidden className="size-3.5 shrink-0" />
            <T>OpenBot storage</T>
          </span>
          <span className="font-medium text-foreground tabular-nums">{openbotValue}</span>
        </div>
        <ProgressTrack percent={openbotPct} tone="normal" label={gt`OpenBot storage share`} />
        <span className="text-2xs text-muted-foreground tabular-nums">{botSummary}</span>
      </div>
    </div>
  );
}

/** Compact header trigger with CPU & Memory rings and a detailed host popover, matching OpenBot. */
export function UsageMachineMeterTrigger({
  machine,
  machines,
}: {
  readonly machine: UsageMachineMetrics | null;
  readonly machines: readonly EnvironmentMachineMetrics[];
}) {
  const gt = useGT();
  const locale = useLocale();
  const [selectedEnvId, setSelectedEnvId] = useState<string | null>(null);

  const activeEntry =
    (selectedEnvId !== null
      ? machines.find((entry) => entry.environmentId === selectedEnvId)
      : undefined) ?? machines[0];
  const activeMetrics = activeEntry?.metrics ?? machine;
  if (activeMetrics === null) return null;

  const cpu = cpuPercent(activeMetrics);
  const mem = memoryPercent(activeMetrics);
  if (cpu === null && mem === null) return null;

  const cpuText = cpu === null ? gt`Unknown` : formatPercent(cpu / 100, 0, locale);
  const memText = mem === null ? gt`Unknown` : formatPercent(mem / 100, 0, locale);

  return (
    <Popover>
      <PopoverTrigger
        render={<Button variant="ghost" size="xs" />}
        aria-label={gt`Host machine: CPU ${{ cpu: cpuText }}, Memory ${{ memory: memText }}`}
      >
        <span className="inline-flex items-center gap-2.5 tabular-nums">
          {cpu !== null ? (
            <span className="inline-flex items-center gap-1">
              <CpuIcon aria-hidden className="size-3 text-muted-foreground" />
              <RadialRing percent={cpu} tone={meterTone(cpu)} />
              <span className={cn("text-xs", toneTextClass(meterTone(cpu)))}>{cpuText}</span>
            </span>
          ) : null}
          {mem !== null ? (
            <span className="inline-flex items-center gap-1">
              <MemoryStickIcon aria-hidden className="size-3 text-muted-foreground" />
              <RadialRing percent={mem} tone={meterTone(mem)} />
              <span className={cn("text-xs", toneTextClass(meterTone(mem)))}>{memText}</span>
            </span>
          ) : null}
        </span>
      </PopoverTrigger>
      <PopoverPopup align="end" className="w-80">
        <div className="flex flex-col gap-3">
          <div className="flex items-start justify-between gap-2 border-b border-border pb-2">
            <div className="min-w-0">
              <p className="truncate text-xs font-medium text-foreground">
                {activeMetrics.hostname}
              </p>
              <p className="text-2xs text-muted-foreground">
                {activeMetrics.platform} ·{" "}
                <T>
                  up <Var>{formatUptime(activeMetrics.uptimeSeconds)}</Var>
                </T>
              </p>
            </div>
            <ServerIcon aria-hidden className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
          </div>
          {machines.length > 1 ? (
            <div className="flex flex-wrap gap-1">
              {machines.map((entry) => {
                const isActive = entry.environmentId === activeEntry?.environmentId;
                return (
                  <Button
                    key={entry.environmentId}
                    size="xs"
                    variant={isActive ? "secondary" : "ghost"}
                    onClick={() => setSelectedEnvId(entry.environmentId)}
                  >
                    {entry.label}
                  </Button>
                );
              })}
            </div>
          ) : null}
          <MachineMeterRows metrics={activeMetrics} />
        </div>
      </PopoverPopup>
    </Popover>
  );
}

/** Inline Host Machine Meter section for the Usage overview. */
export function UsageMachineMeter({
  machine,
  machines,
}: {
  readonly machine: UsageMachineMetrics | null;
  readonly machines: readonly EnvironmentMachineMetrics[];
}) {
  const gt = useGT();
  const locale = useLocale();
  const [selectedEnvId, setSelectedEnvId] = useState<string | null>(null);

  const activeEntry =
    (selectedEnvId !== null
      ? machines.find((entry) => entry.environmentId === selectedEnvId)
      : undefined) ?? machines[0];
  const activeMetrics = activeEntry?.metrics ?? machine;
  if (activeMetrics === null) return null;

  const cpu = cpuPercent(activeMetrics);
  const mem = memoryPercent(activeMetrics);
  const disk = diskPercent(activeMetrics);
  const openbotPct = openbotStoragePercent(activeMetrics);
  const cpuTone = meterTone(cpu);
  const memTone = meterTone(mem);
  const diskTone = meterTone(disk);

  const botSummary = gt`${plural(
    { bots: activeMetrics.activeBots },
    {
      one: part`${{ botsFormatted: formatCount(activeMetrics.activeBots, locale) }} bot`,
      other: part`${{ botsFormatted: formatCount(activeMetrics.activeBots, locale) }} bots`,
    },
  )} · ${plural(
    { channels: activeMetrics.activeChannels },
    {
      one: part`${{ channelsFormatted: formatCount(activeMetrics.activeChannels, locale) }} channel`,
      other: part`${{ channelsFormatted: formatCount(activeMetrics.activeChannels, locale) }} channels`,
    },
  )}`;

  return (
    <section aria-label={gt`Host machine`} className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <h2 className="text-sm font-medium text-foreground">
            <T>Host machine</T>
          </h2>
          <span className="truncate text-xs text-muted-foreground tabular-nums">
            {activeMetrics.hostname} · {activeMetrics.platform} ·{" "}
            <T>
              up <Var>{formatUptime(activeMetrics.uptimeSeconds)}</Var>
            </T>
          </span>
        </div>
        {machines.length > 1 ? (
          <div className="flex flex-wrap items-center gap-1">
            {machines.map((entry) => {
              const isActive = entry.environmentId === activeEntry?.environmentId;
              return (
                <Button
                  key={entry.environmentId}
                  size="xs"
                  variant={isActive ? "secondary" : "ghost"}
                  onClick={() => setSelectedEnvId(entry.environmentId)}
                >
                  {entry.label}
                </Button>
              );
            })}
          </div>
        ) : null}
      </div>

      <div className="grid grid-cols-1 gap-4 rounded-lg border border-border/70 bg-muted/20 p-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="flex min-w-0 flex-col gap-1.5">
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="inline-flex items-center gap-1.5 text-muted-foreground">
              <CpuIcon aria-hidden className="size-3.5 shrink-0" />
              <T>CPU</T>
            </span>
            <span className={cn("font-medium tabular-nums", toneTextClass(cpuTone))}>
              {cpu === null ? gt`Unknown` : formatPercent(cpu / 100, 0, locale)}
            </span>
          </div>
          <ProgressTrack percent={cpu} tone={cpuTone} label={gt`CPU load`} />
          <p className="truncate text-xs text-muted-foreground tabular-nums">
            {gt`Load ${{ load: activeMetrics.cpuLoad1m.toFixed(2) }} · ${plural(
              { count: activeMetrics.cpuCount },
              {
                one: part`${{ count: activeMetrics.cpuCount }} core`,
                other: part`${{ count: activeMetrics.cpuCount }} cores`,
              },
            )}`}
          </p>
        </div>

        <div className="flex min-w-0 flex-col gap-1.5">
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="inline-flex items-center gap-1.5 text-muted-foreground">
              <MemoryStickIcon aria-hidden className="size-3.5 shrink-0" />
              <T>Memory</T>
            </span>
            <span className={cn("font-medium tabular-nums", toneTextClass(memTone))}>
              {mem === null ? gt`Unknown` : formatPercent(mem / 100, 0, locale)}
            </span>
          </div>
          <ProgressTrack percent={mem} tone={memTone} label={gt`Memory usage`} />
          <p className="truncate text-xs text-muted-foreground tabular-nums">
            {gt`${{ used: formatBytes(activeMetrics.memoryUsedBytes, locale) }} / ${{ total: formatBytes(activeMetrics.memoryTotalBytes, locale) }}`}
          </p>
        </div>

        <div className="flex min-w-0 flex-col gap-1.5">
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="inline-flex items-center gap-1.5 text-muted-foreground">
              <HardDriveIcon aria-hidden className="size-3.5 shrink-0" />
              <T>Disk</T>
            </span>
            <span className={cn("font-medium tabular-nums", toneTextClass(diskTone))}>
              {disk === null ? gt`Unavailable` : formatPercent(disk / 100, 0, locale)}
            </span>
          </div>
          <ProgressTrack percent={disk} tone={diskTone} label={gt`Disk usage`} />
          <p className="truncate text-xs text-muted-foreground tabular-nums">
            {activeMetrics.diskUsedBytes !== null && activeMetrics.diskTotalBytes !== null
              ? gt`${{ used: formatBytes(activeMetrics.diskUsedBytes, locale) }} / ${{ total: formatBytes(activeMetrics.diskTotalBytes, locale) }}`
              : gt`Disk metrics unavailable`}
          </p>
        </div>

        <div className="flex min-w-0 flex-col gap-1.5">
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="inline-flex items-center gap-1.5 text-muted-foreground">
              <DatabaseIcon aria-hidden className="size-3.5 shrink-0" />
              <T>OpenBot storage</T>
            </span>
            <span className="font-medium text-foreground tabular-nums">
              {formatBytes(activeMetrics.openbotDataBytes, locale)}
            </span>
          </div>
          <ProgressTrack percent={openbotPct} tone="normal" label={gt`OpenBot storage share`} />
          <p className="truncate text-xs text-muted-foreground tabular-nums">{botSummary}</p>
        </div>
      </div>
    </section>
  );
}
