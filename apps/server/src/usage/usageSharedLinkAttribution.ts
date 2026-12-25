// oxlint-disable effecttsgo/node-builtin-import -- Read-only SQLite lookups against host and sandbox statev2.sqlite for shared-link usage attribution.
// oxlint-disable effecttsgo/global-date -- Deterministic ISO timestamp parsing and timezone boundary calculation without reading wall-clock time unless omitted.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

import { type SandboxError, SandboxId } from "@t3tools/contracts/sandbox";
import {
  UsageProviderKind,
  type UsageSharedLinkEntry,
  type UsageSharedLinkModelEntry,
  type UsageSharedLinkStatus,
  type UsageSummaryInput,
  type UsageTokenTotals,
} from "@t3tools/contracts/usage";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { makeUsageDayFormatter } from "./usageAggregation.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
const TZ_SEARCH_SLACK_MS = 18 * 60 * 60 * 1000;
const RANGE_PREFILTER_SLACK_MS = 1_000;

const decodeUsageProviderKind = Schema.decodeUnknownOption(UsageProviderKind);

export interface SharedLinkUsageRow {
  readonly pairingLinkId: string;
  readonly provider: string;
  readonly model: string;
  readonly uncachedInputTokens: number;
  readonly cachedInputTokens: number;
  readonly cacheCreationTokens: number;
  readonly outputTokens: number;
  readonly reasoningTokens: number;
  readonly costUsd: number;
  readonly recordedAt: string;
  readonly label?: string | null;
  readonly expiresAt?: string | null;
  readonly maxSessionExpiresAt?: string | null;
  readonly revokedAt?: string | null;
}

export interface AggregateSharedLinkUsageOptions {
  readonly sinceIso: string;
  readonly untilIso: string;
  readonly nowMs: number;
  readonly sandboxId?: SandboxId;
  readonly sandboxName?: string;
}

export interface SandboxSharedLinkSource {
  readonly sandboxId?: SandboxId;
  readonly sandboxName?: string;
  readonly status?: "running" | "stopped" | "starting" | "error" | "missing";
  readonly dbPath: string;
  readonly readLive?: () => Effect.Effect<ReadonlyArray<UsageSharedLinkEntry>, SandboxError>;
}

export interface ReadSandboxSharedLinkUsageInput {
  readonly sandboxes: ReadonlyArray<SandboxSharedLinkSource>;
  readonly sinceIso: string;
  readonly untilIso: string;
  readonly nowIso?: string;
}

interface MutableTokenTotals {
  uncachedInputTokens: number;
  cachedInputTokens: number;
  cacheCreationTokens: number;
  outputTokens: number;
  reasoningTokens: number;
}

function emptyTotals(): MutableTokenTotals {
  return {
    uncachedInputTokens: 0,
    cachedInputTokens: 0,
    cacheCreationTokens: 0,
    outputTokens: 0,
    reasoningTokens: 0,
  };
}

function toNonNegativeInt(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return 0;
  return Math.trunc(value);
}

function toNonNegativeNumber(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return 0;
  return value;
}

function normalizeLabel(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function sumTokens(totals: UsageTokenTotals): number {
  // reasoningTokens is already included in outputTokens.
  return (
    totals.uncachedInputTokens +
    totals.cachedInputTokens +
    totals.cacheCreationTokens +
    totals.outputTokens
  );
}

function resolveSharedLinkStatus(
  row: Pick<SharedLinkUsageRow, "revokedAt" | "expiresAt" | "maxSessionExpiresAt">,
  nowMs: number,
): UsageSharedLinkStatus {
  if (row.revokedAt !== undefined && row.revokedAt !== null && row.revokedAt.trim().length > 0) {
    return "revoked";
  }
  const effectiveExpiry = row.maxSessionExpiresAt ?? row.expiresAt ?? null;
  if (effectiveExpiry === null || effectiveExpiry.trim().length === 0) {
    return "expired";
  }
  const expiryMs = Date.parse(effectiveExpiry);
  if (!Number.isFinite(expiryMs) || expiryMs <= nowMs) {
    return "expired";
  }
  return "active";
}

function displayName(entry: {
  readonly label: string | null;
  readonly sandboxName?: string;
  readonly pairingLinkId: string;
}): string {
  return entry.label ?? entry.sandboxName ?? entry.pairingLinkId;
}

function sortSharedLinkEntries(
  entries: ReadonlyArray<UsageSharedLinkEntry>,
): ReadonlyArray<UsageSharedLinkEntry> {
  return entries.toSorted(
    (left, right) =>
      right.costUsd - left.costUsd ||
      sumTokens(right.totals) - sumTokens(left.totals) ||
      displayName(left).localeCompare(displayName(right)) ||
      left.pairingLinkId.localeCompare(right.pairingLinkId),
  );
}

export function sqlPrefilterBounds(
  sinceIso: string,
  untilIso: string,
): {
  readonly sinceMs: number;
  readonly untilMs: number;
  readonly startIso: string;
  readonly endIso: string;
} | null {
  const sinceMs = Date.parse(sinceIso);
  const untilMs = Date.parse(untilIso);
  if (!Number.isFinite(sinceMs) || !Number.isFinite(untilMs) || sinceMs > untilMs) {
    return null;
  }
  return {
    sinceMs,
    untilMs,
    // Widen by 1s so index scans still include Z vs .sssZ boundary encodings before exact ms filtering.
    startIso: new Date(sinceMs - RANGE_PREFILTER_SLACK_MS).toISOString(),
    endIso: new Date(untilMs + RANGE_PREFILTER_SLACK_MS).toISOString(),
  };
}

export function aggregateSharedLinkUsageRows(
  rows: ReadonlyArray<SharedLinkUsageRow>,
  options: AggregateSharedLinkUsageOptions,
): ReadonlyArray<UsageSharedLinkEntry> {
  const bounds = sqlPrefilterBounds(options.sinceIso, options.untilIso);
  if (bounds === null) return [];

  const sandboxName = normalizeLabel(options.sandboxName);
  const grouped = new Map<
    string,
    {
      readonly pairingLinkId: string;
      label: string | null;
      status: UsageSharedLinkStatus;
      totals: MutableTokenTotals;
      costUsd: number;
      turns: number;
      models: Map<
        string,
        {
          readonly provider: UsageProviderKind;
          readonly model: string;
          totals: MutableTokenTotals;
          costUsd: number;
          turns: number;
        }
      >;
      lastActiveAtMs: number | null;
    }
  >();

  for (const row of rows) {
    const recordedMs = Date.parse(row.recordedAt);
    if (
      !Number.isFinite(recordedMs) ||
      recordedMs < bounds.sinceMs ||
      recordedMs > bounds.untilMs
    ) {
      continue;
    }
    const pairingLinkId = row.pairingLinkId.trim();
    const model = row.model.trim();
    const providerOption = decodeUsageProviderKind(row.provider);
    if (pairingLinkId.length === 0 || model.length === 0 || Option.isNone(providerOption)) {
      continue;
    }
    const provider = providerOption.value;
    const uncachedInputTokens = toNonNegativeInt(row.uncachedInputTokens);
    const cachedInputTokens = toNonNegativeInt(row.cachedInputTokens);
    const cacheCreationTokens = toNonNegativeInt(row.cacheCreationTokens);
    const outputTokens = toNonNegativeInt(row.outputTokens);
    const reasoningTokens = toNonNegativeInt(row.reasoningTokens);
    const costUsd = toNonNegativeNumber(row.costUsd);

    let entry = grouped.get(pairingLinkId);
    if (entry === undefined) {
      entry = {
        pairingLinkId,
        label: normalizeLabel(row.label),
        status: resolveSharedLinkStatus(row, options.nowMs),
        totals: emptyTotals(),
        costUsd: 0,
        turns: 0,
        models: new Map(),
        lastActiveAtMs: null,
      };
      grouped.set(pairingLinkId, entry);
    } else if (entry.label === null) {
      entry.label = normalizeLabel(row.label);
    }

    entry.totals.uncachedInputTokens += uncachedInputTokens;
    entry.totals.cachedInputTokens += cachedInputTokens;
    entry.totals.cacheCreationTokens += cacheCreationTokens;
    entry.totals.outputTokens += outputTokens;
    entry.totals.reasoningTokens += reasoningTokens;
    entry.costUsd += costUsd;
    entry.turns += 1;
    if (entry.lastActiveAtMs === null || recordedMs > entry.lastActiveAtMs) {
      entry.lastActiveAtMs = recordedMs;
    }

    const modelKey = `${provider}\u0000${model}`;
    let modelEntry = entry.models.get(modelKey);
    if (modelEntry === undefined) {
      modelEntry = {
        provider,
        model,
        totals: emptyTotals(),
        costUsd: 0,
        turns: 0,
      };
      entry.models.set(modelKey, modelEntry);
    }
    modelEntry.totals.uncachedInputTokens += uncachedInputTokens;
    modelEntry.totals.cachedInputTokens += cachedInputTokens;
    modelEntry.totals.cacheCreationTokens += cacheCreationTokens;
    modelEntry.totals.outputTokens += outputTokens;
    modelEntry.totals.reasoningTokens += reasoningTokens;
    modelEntry.costUsd += costUsd;
    modelEntry.turns += 1;
  }

  const entries: UsageSharedLinkEntry[] = [...grouped.values()].map((entry) => {
    const models: UsageSharedLinkModelEntry[] = [...entry.models.values()]
      .map((model) => ({
        provider: model.provider,
        model: model.model,
        totals: { ...model.totals },
        costUsd: model.costUsd,
        turns: model.turns,
      }))
      .toSorted(
        (left, right) =>
          right.costUsd - left.costUsd ||
          sumTokens(right.totals) - sumTokens(left.totals) ||
          left.provider.localeCompare(right.provider) ||
          left.model.localeCompare(right.model),
      );

    return {
      pairingLinkId: entry.pairingLinkId,
      label: entry.label,
      ...(options.sandboxId !== undefined ? { sandboxId: options.sandboxId } : {}),
      ...(sandboxName !== null ? { sandboxName } : {}),
      status: entry.status,
      totals: { ...entry.totals },
      costUsd: entry.costUsd,
      turns: entry.turns,
      models,
      lastActiveAt:
        entry.lastActiveAtMs === null ? null : new Date(entry.lastActiveAtMs).toISOString(),
    };
  });

  return sortSharedLinkEntries(entries);
}

function openReadOnlySqlite(filePath: string): NodeSqlite.DatabaseSync | null {
  if (!NodeFS.existsSync(filePath)) return null;
  try {
    return new NodeSqlite.DatabaseSync(filePath, { readOnly: true });
  } catch {
    return null;
  }
}

function hasTable(db: NodeSqlite.DatabaseSync, tableName: string): boolean {
  try {
    const row = db
      .prepare("SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = ? LIMIT 1")
      .get(tableName);
    return row !== undefined;
  } catch {
    return false;
  }
}

export function readSharedLinkUsageFromSqlite(input: {
  readonly dbPath: string;
  readonly sinceIso: string;
  readonly untilIso: string;
  readonly nowMs?: number;
  readonly sandboxId?: SandboxId;
  readonly sandboxName?: string;
}): ReadonlyArray<UsageSharedLinkEntry> {
  const bounds = sqlPrefilterBounds(input.sinceIso, input.untilIso);
  if (bounds === null) return [];

  const db = openReadOnlySqlite(input.dbPath);
  if (db === null) return [];

  try {
    if (!hasTable(db, "shared_link_token_usage")) return [];
    const joinLinks = hasTable(db, "auth_pairing_links");
    const sql = joinLinks
      ? `
        SELECT
          u.pairing_link_id AS pairingLinkId,
          u.provider AS provider,
          u.model AS model,
          u.uncached_input_tokens AS uncachedInputTokens,
          u.cached_input_tokens AS cachedInputTokens,
          u.cache_creation_tokens AS cacheCreationTokens,
          u.output_tokens AS outputTokens,
          u.reasoning_tokens AS reasoningTokens,
          u.cost_usd AS costUsd,
          u.recorded_at AS recordedAt,
          l.label AS label,
          l.expires_at AS expiresAt,
          l.max_session_expires_at AS maxSessionExpiresAt,
          l.revoked_at AS revokedAt
        FROM shared_link_token_usage AS u
        LEFT JOIN auth_pairing_links AS l
          ON l.id = u.pairing_link_id
        WHERE u.recorded_at >= ?
          AND u.recorded_at <= ?
      `
      : `
        SELECT
          pairing_link_id AS pairingLinkId,
          provider AS provider,
          model AS model,
          uncached_input_tokens AS uncachedInputTokens,
          cached_input_tokens AS cachedInputTokens,
          cache_creation_tokens AS cacheCreationTokens,
          output_tokens AS outputTokens,
          reasoning_tokens AS reasoningTokens,
          cost_usd AS costUsd,
          recorded_at AS recordedAt
        FROM shared_link_token_usage
        WHERE recorded_at >= ?
          AND recorded_at <= ?
      `;

    const rawRows = db.prepare(sql).all(bounds.startIso, bounds.endIso) as Array<
      Record<string, unknown>
    >;
    const rows: SharedLinkUsageRow[] = [];
    for (const row of rawRows) {
      if (
        typeof row["pairingLinkId"] !== "string" ||
        typeof row["provider"] !== "string" ||
        typeof row["model"] !== "string" ||
        typeof row["recordedAt"] !== "string"
      ) {
        continue;
      }
      rows.push({
        pairingLinkId: row["pairingLinkId"],
        provider: row["provider"],
        model: row["model"],
        uncachedInputTokens: Number(row["uncachedInputTokens"] ?? 0),
        cachedInputTokens: Number(row["cachedInputTokens"] ?? 0),
        cacheCreationTokens: Number(row["cacheCreationTokens"] ?? 0),
        outputTokens: Number(row["outputTokens"] ?? 0),
        reasoningTokens: Number(row["reasoningTokens"] ?? 0),
        costUsd: Number(row["costUsd"] ?? 0),
        recordedAt: row["recordedAt"],
        label: typeof row["label"] === "string" ? row["label"] : null,
        expiresAt: typeof row["expiresAt"] === "string" ? row["expiresAt"] : null,
        maxSessionExpiresAt:
          typeof row["maxSessionExpiresAt"] === "string" ? row["maxSessionExpiresAt"] : null,
        revokedAt: typeof row["revokedAt"] === "string" ? row["revokedAt"] : null,
      });
    }

    return aggregateSharedLinkUsageRows(rows, {
      sinceIso: input.sinceIso,
      untilIso: input.untilIso,
      nowMs: input.nowMs ?? Date.now(),
      ...(input.sandboxId !== undefined ? { sandboxId: input.sandboxId } : {}),
      ...(input.sandboxName !== undefined ? { sandboxName: input.sandboxName } : {}),
    });
  } catch {
    return [];
  } finally {
    db.close();
  }
}

export function discoverSandboxSharedLinkSources(
  stateDir: string,
  dbPath: string,
): ReadonlyArray<SandboxSharedLinkSource> {
  const sources: SandboxSharedLinkSource[] = [{ dbPath }];
  const sandboxesRoot = NodePath.join(stateDir, "sandboxes");
  if (!NodeFS.existsSync(sandboxesRoot)) return sources;

  try {
    const entries = NodeFS.readdirSync(sandboxesRoot, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const name = entry.name.trim();
      if (name.length === 0) continue;
      const sandboxDbPath = NodePath.join(sandboxesRoot, entry.name, "userdata", "statev2.sqlite");
      if (!NodeFS.existsSync(sandboxDbPath)) continue;
      sources.push({
        sandboxId: SandboxId.make(name),
        sandboxName: name,
        dbPath: sandboxDbPath,
      });
    }
  } catch {
    // Ignore unreadable sandbox directories so host usage reads still succeed.
  }

  return sources;
}

export const readSandboxSharedLinkUsage = Effect.fn("usageSharedLinkAttribution.read")(function* (
  input: ReadSandboxSharedLinkUsageInput,
): Effect.fn.Return<ReadonlyArray<UsageSharedLinkEntry>> {
  const parsedNow = input.nowIso === undefined ? Number.NaN : Date.parse(input.nowIso);
  const nowMs = Number.isFinite(parsedNow) ? parsedNow : yield* Clock.currentTimeMillis;

  const readOne = (source: SandboxSharedLinkSource) => {
    const fallback = Effect.sync(() =>
      readSharedLinkUsageFromSqlite({
        dbPath: source.dbPath,
        sinceIso: input.sinceIso,
        untilIso: input.untilIso,
        nowMs,
        ...(source.sandboxId !== undefined ? { sandboxId: source.sandboxId } : {}),
        ...(source.sandboxName !== undefined ? { sandboxName: source.sandboxName } : {}),
      }),
    );

    if (source.status === "running" && source.readLive !== undefined) {
      return source.readLive().pipe(Effect.catchCause(() => fallback));
    }
    return fallback;
  };

  const results = yield* Effect.forEach(input.sandboxes, readOne, { concurrency: 4 });
  return sortSharedLinkEntries(results.flat());
});

function findLocalDayStartMs(
  day: string,
  toDay: (timestampMs: number) => string | null,
): number | null {
  const utcStartMs = Date.parse(`${day}T00:00:00.000Z`);
  if (!Number.isFinite(utcStartMs)) return null;
  let low = utcStartMs - TZ_SEARCH_SLACK_MS;
  let high = utcStartMs + TZ_SEARCH_SLACK_MS;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    const formatted = toDay(mid);
    if (formatted !== null && formatted >= day) {
      high = mid;
    } else {
      low = mid + 1;
    }
  }
  return low;
}

function nextCalendarDay(day: string): string | null {
  const utcMs = Date.parse(`${day}T00:00:00.000Z`);
  if (!Number.isFinite(utcMs)) return null;
  return new Date(utcMs + DAY_MS).toISOString().slice(0, 10);
}

export function resolveSharedLinkWindowBounds(
  input: Pick<
    UsageSummaryInput,
    "timeZone" | "sinceDay" | "untilDay" | "resolution" | "sinceTime" | "untilTime"
  >,
  hourlyWindow?: { readonly sinceTimeMs: number; readonly untilTimeMs: number } | null,
): { readonly sinceIso: string; readonly untilIso: string } {
  if (hourlyWindow !== undefined && hourlyWindow !== null) {
    return {
      sinceIso: new Date(hourlyWindow.sinceTimeMs).toISOString(),
      untilIso: new Date(
        Math.max(hourlyWindow.sinceTimeMs, hourlyWindow.untilTimeMs - 1),
      ).toISOString(),
    };
  }
  if (
    input.resolution === "hour" &&
    input.sinceTime !== undefined &&
    input.untilTime !== undefined
  ) {
    const sinceMs = Date.parse(input.sinceTime);
    const untilMs = Date.parse(input.untilTime);
    if (Number.isFinite(sinceMs) && Number.isFinite(untilMs) && untilMs > sinceMs) {
      return {
        sinceIso: new Date(sinceMs).toISOString(),
        untilIso: new Date(untilMs - 1).toISOString(),
      };
    }
  }
  const toDay = makeUsageDayFormatter(input.timeZone);
  const startMs = findLocalDayStartMs(input.sinceDay, toDay);
  const dayAfter = nextCalendarDay(input.untilDay);
  const endExclusiveMs = dayAfter === null ? null : findLocalDayStartMs(dayAfter, toDay);
  if (startMs !== null && endExclusiveMs !== null && endExclusiveMs > startMs) {
    return {
      sinceIso: new Date(startMs).toISOString(),
      untilIso: new Date(endExclusiveMs - 1).toISOString(),
    };
  }
  return {
    sinceIso: `${input.sinceDay}T00:00:00.000Z`,
    untilIso: `${input.untilDay}T23:59:59.999Z`,
  };
}
