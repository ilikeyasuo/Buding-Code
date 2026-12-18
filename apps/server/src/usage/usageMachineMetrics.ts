// oxlint-disable effecttsgo/node-builtin-import -- Host machine resource sampling uses node:os and node:fs/promises statfs.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import type { UsageMachineMetrics } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

const OPENBOT_SIZE_CACHE_TTL_MS = 30_000;
const MAX_WALK_DEPTH = 8;
const MAX_WALK_ENTRIES = 5_000;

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
): UsageMachineMetricsSampler {
  let cachedOpenbotBytes: { readonly bytes: number; readonly measuredAtMs: number } | null = null;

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

    const hostname = NodeOS.hostname().trim() || hostnameFallback.trim() || "localhost";
    const platform = `${hostPlatform}/${hostArch}`;
    const cpuCount = Math.max(
      1,
      Math.trunc(NodeOS.availableParallelism?.() ?? NodeOS.cpus().length),
    );
    const rawLoad = NodeOS.loadavg()[0] ?? 0;
    const cpuLoad1m =
      Number.isFinite(rawLoad) && rawLoad >= 0 ? Math.round(rawLoad * 100) / 100 : 0;
    const memoryTotalBytes = Math.max(0, Math.trunc(NodeOS.totalmem()));
    const memoryFreeBytes = Math.min(memoryTotalBytes, Math.max(0, Math.trunc(NodeOS.freemem())));
    const memoryUsedBytes = Math.max(0, memoryTotalBytes - memoryFreeBytes);
    const uptimeSeconds = Math.max(0, Math.trunc(NodeOS.uptime()));

    return {
      hostname,
      platform,
      cpuCount,
      cpuLoad1m,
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
