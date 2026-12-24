// oxlint-disable effecttsgo/node-builtin-import -- Host machine resource sampling uses node:os, node:child_process (vm_stat), and node:fs/promises.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import type { UsageMachineMetrics } from "@t3tools/contracts/usage";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

const OPENBOT_SIZE_CACHE_TTL_MS = 30_000;
const MEMORY_PROBE_CACHE_TTL_MS = 2_000;
const MEMORY_PROBE_TIMEOUT_MS = 1_000;
const MAX_WALK_DEPTH = 8;
const MAX_WALK_ENTRIES = 5_000;

export interface CpuTimesSnapshot {
  readonly idle: number;
  readonly total: number;
  readonly count: number;
}

export interface UsageMachineMetricsProbes {
  readonly cpus?: () => ReadonlyArray<Pick<NodeOS.CpuInfo, "times">>;
  readonly totalmem?: () => number;
  readonly freemem?: () => number;
  readonly loadavg?: () => ReadonlyArray<number>;
  readonly uptime?: () => number;
  readonly hostname?: () => string;
  readonly availableParallelism?: () => number;
  readonly readDarwinVmStat?: () => Promise<string | null>;
  readonly readLinuxMemInfo?: () => Promise<string | null>;
}

function clampCpuPercent(percent: number): number {
  const clamped = Math.min(100, Math.max(0, percent));
  return Math.round(clamped * 10) / 10;
}

function readCpuTimesSnapshot(
  cpus: ReadonlyArray<Pick<NodeOS.CpuInfo, "times">>,
): CpuTimesSnapshot | null {
  if (cpus.length === 0) return null;
  let idle = 0;
  let total = 0;
  for (const cpu of cpus) {
    const { user, nice, sys, idle: coreIdle, irq } = cpu.times;
    idle += coreIdle;
    total += user + nice + sys + coreIdle + irq;
  }
  if (!Number.isFinite(idle) || !Number.isFinite(total) || total <= 0 || idle < 0) {
    return null;
  }
  return { idle, total, count: cpus.length };
}

/**
 * Computes CPU busy percentage from two `os.cpus()` tick snapshots.
 * Falls back to cumulative ticks when no prior delta is available yet.
 */
function computeCpuUsagePercent(
  previous: CpuTimesSnapshot | null,
  current: CpuTimesSnapshot | null,
  fallbackPercent?: number,
): number | undefined {
  if (current === null) return fallbackPercent;
  if (
    previous !== null &&
    previous.count === current.count &&
    current.total > previous.total &&
    current.idle >= previous.idle
  ) {
    const totalDelta = current.total - previous.total;
    const idleDelta = current.idle - previous.idle;
    return clampCpuPercent(((totalDelta - idleDelta) / totalDelta) * 100);
  }
  if (fallbackPercent !== undefined) return fallbackPercent;
  return clampCpuPercent(((current.total - current.idle) / current.total) * 100);
}

/**
 * Parses macOS `vm_stat` output to compute available memory (free + inactive + speculative),
 * matching `HostResources.ts` so reclaimable file cache is not counted as used memory.
 */
export function parseDarwinVmStatAvailableBytes(output: string): number | null {
  const pageSize = /page size of (\d+) bytes/.exec(output)?.[1];
  const free = /^Pages free:\s+(\d+)\./m.exec(output)?.[1];
  const inactive = /^Pages inactive:\s+(\d+)\./m.exec(output)?.[1];
  const speculative = /^Pages speculative:\s+(\d+)\./m.exec(output)?.[1];
  if (!pageSize || !free || !inactive || !speculative) return null;
  // vm_stat excludes speculative from free; add it once, without overlapping purgeable pages.
  const available = (Number(free) + Number(inactive) + Number(speculative)) * Number(pageSize);
  return Number.isSafeInteger(available) && Number(pageSize) > 0 && available >= 0
    ? available
    : null;
}

/** Parses Linux `/proc/meminfo` `MemAvailable` in bytes. */
export function parseLinuxMemInfoAvailableBytes(output: string): number | null {
  const availableKb = /^MemAvailable:\s+(\d+)\s+kB$/m.exec(output)?.[1];
  if (!availableKb) return null;
  const available = Number(availableKb) * 1024;
  return Number.isSafeInteger(available) && available >= 0 ? available : null;
}

function defaultReadDarwinVmStat(): Promise<string | null> {
  return new Promise((resolve) => {
    NodeChildProcess.execFile(
      "/usr/bin/vm_stat",
      [],
      { timeout: MEMORY_PROBE_TIMEOUT_MS, maxBuffer: 64 * 1024 },
      (error, stdout) => {
        resolve(error ? null : stdout);
      },
    );
  });
}

async function defaultReadLinuxMemInfo(): Promise<string | null> {
  try {
    return await NodeFSP.readFile("/proc/meminfo", "utf8");
  } catch {
    return null;
  }
}

async function safeFileSize(filePath: string): Promise<number> {
  try {
    const stats = await NodeFSP.lstat(filePath);
    return stats.isFile() && Number.isSafeInteger(stats.size) && stats.size >= 0 ? stats.size : 0;
  } catch {
    return 0;
  }
}

async function safeDirectoryBytes(root: string): Promise<number> {
  let total = 0;
  let visited = 0;
  const walk = async (dir: string, depth: number): Promise<void> => {
    if (depth > MAX_WALK_DEPTH || visited >= MAX_WALK_ENTRIES) return;
    let entries;
    try {
      entries = await NodeFSP.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (visited >= MAX_WALK_ENTRIES) return;
      visited += 1;
      const child = NodePath.join(dir, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        await walk(child, depth + 1);
      } else if (entry.isFile()) {
        total += await safeFileSize(child);
      }
    }
  };
  await walk(root, 0);
  return total;
}

async function computeOpenbotDataBytes(stateDir: string): Promise<number> {
  const [dbBytes, walBytes, shmBytes, botsBytes] = await Promise.all([
    safeFileSize(NodePath.join(stateDir, "openbot.db")),
    safeFileSize(NodePath.join(stateDir, "openbot.db-wal")),
    safeFileSize(NodePath.join(stateDir, "openbot.db-shm")),
    safeDirectoryBytes(NodePath.join(stateDir, "bots")),
  ]);
  return Math.max(0, Math.trunc(dbBytes + walBytes + shmBytes + botsBytes));
}

async function readDiskUsage(
  stateDir: string,
): Promise<{ readonly used: number; readonly total: number } | null> {
  const probe = async (target: string) => {
    const stats = await NodeFSP.statfs(target);
    const total = Math.round(stats.blocks * stats.bsize);
    const free = Math.min(total, Math.max(0, Math.round(stats.bavail * stats.bsize)));
    if (!Number.isSafeInteger(total) || !Number.isSafeInteger(free) || total <= 0 || free < 0) {
      return null;
    }
    return { used: Math.max(0, total - free), total };
  };
  try {
    return await probe(stateDir);
  } catch {
    try {
      return await probe(NodePath.parse(stateDir).root || "/");
    } catch {
      return null;
    }
  }
}

export interface UsageMachineMetricsSampler {
  readonly sample: (counts: {
    readonly activeBots: number;
    readonly activeChannels: number;
  }) => Effect.Effect<UsageMachineMetrics>;
}

/** Creates a lightweight host machine sampler bound to one `stateDir` with short caching on directory size walks. */
export function makeUsageMachineMetricsSampler(
  stateDir: string,
  hostnameFallback: string,
  hostPlatform: NodeJS.Platform,
  hostArch: NodeJS.Architecture,
  probes: UsageMachineMetricsProbes = {},
): UsageMachineMetricsSampler {
  const readCpus = probes.cpus ?? (() => NodeOS.cpus());
  const readTotalMem = probes.totalmem ?? (() => NodeOS.totalmem());
  const readFreeMem = probes.freemem ?? (() => NodeOS.freemem());
  const readLoadAvg = probes.loadavg ?? (() => NodeOS.loadavg());
  const readUptime = probes.uptime ?? (() => NodeOS.uptime());
  const readHostname = probes.hostname ?? (() => NodeOS.hostname());
  const readAvailableParallelism =
    probes.availableParallelism ?? (() => NodeOS.availableParallelism?.() ?? readCpus().length);
  const readDarwinVmStat = probes.readDarwinVmStat ?? defaultReadDarwinVmStat;
  const readLinuxMemInfo = probes.readLinuxMemInfo ?? defaultReadLinuxMemInfo;

  let cachedOpenbotBytes: { readonly bytes: number; readonly measuredAtMs: number } | null = null;
  let cachedAvailableMemory: {
    readonly bytes: number | null;
    readonly measuredAtMs: number;
  } | null = null;
  let previousCpu = readCpuTimesSnapshot(readCpus());
  let lastCpuUsagePercent: number | undefined;

  const readAvailableMemoryBytes = Effect.fnUntraced(function* (nowMs: number) {
    if (hostPlatform !== "darwin" && hostPlatform !== "linux") {
      return null;
    }
    if (
      cachedAvailableMemory !== null &&
      nowMs - cachedAvailableMemory.measuredAtMs < MEMORY_PROBE_CACHE_TTL_MS
    ) {
      return cachedAvailableMemory.bytes;
    }
    const output = yield* Effect.promise(() =>
      (hostPlatform === "darwin" ? readDarwinVmStat() : readLinuxMemInfo()).catch(() => null),
    ).pipe(
      Effect.timeoutOption(`${MEMORY_PROBE_TIMEOUT_MS} millis`),
      Effect.map((option) => (option._tag === "Some" ? option.value : null)),
    );
    const parsed =
      output === null
        ? null
        : hostPlatform === "darwin"
          ? parseDarwinVmStatAvailableBytes(output)
          : parseLinuxMemInfoAvailableBytes(output);
    cachedAvailableMemory = { bytes: parsed, measuredAtMs: nowMs };
    return parsed;
  });

  const sample = Effect.fn("UsageService.sampleMachineMetrics")(function* (counts: {
    readonly activeBots: number;
    readonly activeChannels: number;
  }) {
    const nowMs = yield* Clock.currentTimeMillis;
    const disk = yield* Effect.promise(() => readDiskUsage(stateDir)).pipe(
      Effect.timeoutOption("1 second"),
      Effect.map((option) => (option._tag === "Some" ? option.value : null)),
    );

    let openbotDataBytes: number;
    if (
      cachedOpenbotBytes !== null &&
      nowMs - cachedOpenbotBytes.measuredAtMs < OPENBOT_SIZE_CACHE_TTL_MS
    ) {
      openbotDataBytes = cachedOpenbotBytes.bytes;
    } else {
      const measured = yield* Effect.promise(() => computeOpenbotDataBytes(stateDir)).pipe(
        Effect.timeoutOption("1 second"),
        Effect.map((option) => (option._tag === "Some" ? option.value : 0)),
      );
      cachedOpenbotBytes = { bytes: measured, measuredAtMs: nowMs };
      openbotDataBytes = measured;
    }

    const hostname = readHostname().trim() || hostnameFallback.trim() || "localhost";
    const platform = `${hostPlatform}/${hostArch}`;
    const currentCpus = readCpus();
    const cpuCount = Math.max(1, Math.trunc(readAvailableParallelism() || currentCpus.length));
    const rawLoad = readLoadAvg()[0] ?? 0;
    const cpuLoad1m =
      Number.isFinite(rawLoad) && rawLoad >= 0 ? Math.round(rawLoad * 100) / 100 : 0;

    const currentCpu = readCpuTimesSnapshot(currentCpus);
    const cpuUsagePercent = computeCpuUsagePercent(previousCpu, currentCpu, lastCpuUsagePercent);
    if (
      currentCpu !== null &&
      (previousCpu === null ||
        currentCpu.total !== previousCpu.total ||
        currentCpu.count !== previousCpu.count)
    ) {
      previousCpu = currentCpu;
    }
    if (cpuUsagePercent !== undefined) {
      lastCpuUsagePercent = cpuUsagePercent;
    }

    const memoryTotalBytes = Math.max(0, Math.trunc(readTotalMem()));
    const probedAvailableBytes = yield* readAvailableMemoryBytes(nowMs);
    const rawAvailableBytes = probedAvailableBytes ?? readFreeMem();
    const memoryFreeBytes = Math.min(memoryTotalBytes, Math.max(0, Math.trunc(rawAvailableBytes)));
    const memoryUsedBytes = Math.max(0, memoryTotalBytes - memoryFreeBytes);
    const uptimeSeconds = Math.max(0, Math.trunc(readUptime()));

    return {
      hostname,
      platform,
      cpuCount,
      cpuLoad1m,
      ...(cpuUsagePercent === undefined ? {} : { cpuUsagePercent }),
      memoryTotalBytes,
      memoryUsedBytes,
      uptimeSeconds,
      diskUsedBytes: disk?.used ?? null,
      diskTotalBytes: disk?.total ?? null,
      openbotDataBytes,
      activeBots: Math.max(0, Math.trunc(counts.activeBots)),
      activeChannels: Math.max(0, Math.trunc(counts.activeChannels)),
      capturedAt: DateTime.formatIso(DateTime.makeUnsafe(nowMs)),
    } satisfies UsageMachineMetrics;
  });

  return { sample };
}
