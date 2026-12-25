import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { SandboxId } from "@t3tools/contracts/sandbox";
import {
  USAGE_CONTRACT_VERSION,
  type UsageProviderKind,
  type UsageSharedLinkEntry,
  type UsageSharedLinkStatus,
  type UsageSummary,
  type UsageTokenTotals,
} from "@t3tools/contracts/usage";
import { isCompatibleUsageContractVersion } from "@t3tools/shared/usageMerge";

export interface SharedLinkModelUsageTotals {
  readonly provider: UsageProviderKind;
  readonly model: string;
  readonly totals: UsageTokenTotals;
  readonly totalTokens: number;
  readonly costUsd: number;
  readonly turns: number;
}

export interface SharedLinkUsageTotals {
  readonly pairingLinkId: string;
  readonly label: string | null;
  readonly sandboxId?: SandboxId;
  readonly sandboxName?: string;
  readonly status: UsageSharedLinkStatus;
  readonly environmentIds: readonly EnvironmentId[];
  readonly totals: UsageTokenTotals;
  readonly totalTokens: number;
  readonly costUsd: number;
  readonly turns: number;
  readonly models: readonly SharedLinkModelUsageTotals[];
  readonly lastActiveAt: string | null;
  readonly costShare: number;
  readonly tokenShare: number;
}

export interface SharedLinkUsageEnvironment {
  readonly environmentId: EnvironmentId;
  readonly summary: UsageSummary | null;
}

export interface MergeSharedLinkUsageOptions {
  readonly hiddenProviders?: ReadonlySet<UsageProviderKind>;
  readonly overallCostUsd?: number;
  readonly overallTotalTokens?: number;
}

interface MutableTokenTotals {
  uncachedInputTokens: number;
  cachedInputTokens: number;
  cacheCreationTokens: number;
  outputTokens: number;
  reasoningTokens: number;
}

const STATUS_SEVERITY: Record<UsageSharedLinkStatus, number> = {
  active: 0,
  expired: 1,
  revoked: 2,
};

function emptyTotals(): MutableTokenTotals {
  return {
    uncachedInputTokens: 0,
    cachedInputTokens: 0,
    cacheCreationTokens: 0,
    outputTokens: 0,
    reasoningTokens: 0,
  };
}

function addTotals(target: MutableTokenTotals, source: UsageTokenTotals): void {
  target.uncachedInputTokens += source.uncachedInputTokens;
  target.cachedInputTokens += source.cachedInputTokens;
  target.cacheCreationTokens += source.cacheCreationTokens;
  target.outputTokens += source.outputTokens;
  target.reasoningTokens += source.reasoningTokens;
}

function sumTokens(totals: UsageTokenTotals): number {
  // reasoningTokens is a subset of outputTokens and must not be added again.
  return (
    totals.uncachedInputTokens +
    totals.cachedInputTokens +
    totals.cacheCreationTokens +
    totals.outputTokens
  );
}

function parseTimestamp(value: string | null): number {
  if (value === null) return Number.NaN;
  return Date.parse(value);
}

function mergeStatus(
  currentStatus: UsageSharedLinkStatus,
  currentLastActiveAt: string | null,
  incomingStatus: UsageSharedLinkStatus,
  incomingLastActiveAt: string | null,
): UsageSharedLinkStatus {
  if (currentStatus === "revoked" || incomingStatus === "revoked") return "revoked";
  const currentMs = parseTimestamp(currentLastActiveAt);
  const incomingMs = parseTimestamp(incomingLastActiveAt);
  if (!Number.isNaN(currentMs) && !Number.isNaN(incomingMs) && currentMs !== incomingMs) {
    return incomingMs > currentMs ? incomingStatus : currentStatus;
  }
  return STATUS_SEVERITY[incomingStatus] > STATUS_SEVERITY[currentStatus]
    ? incomingStatus
    : currentStatus;
}

function latestIsoTimestamp(a: string | null, b: string | null): string | null {
  if (a === null) return b;
  if (b === null) return a;
  const aMs = Date.parse(a);
  const bMs = Date.parse(b);
  if (Number.isNaN(aMs)) return b;
  if (Number.isNaN(bMs)) return a;
  return bMs > aMs ? b : a;
}

function displayName(entry: {
  readonly label: string | null;
  readonly sandboxName?: string;
  readonly pairingLinkId: string;
}): string {
  return entry.label ?? entry.sandboxName ?? entry.pairingLinkId;
}

function filterEntryProviders(
  entry: UsageSharedLinkEntry,
  hiddenProviders: ReadonlySet<UsageProviderKind>,
): {
  readonly totals: UsageTokenTotals;
  readonly costUsd: number;
  readonly turns: number;
  readonly models: UsageSharedLinkEntry["models"];
} | null {
  if (hiddenProviders.size === 0 || entry.models.length === 0) {
    return {
      totals: entry.totals,
      costUsd: entry.costUsd,
      turns: entry.turns,
      models: entry.models,
    };
  }
  const keptModels = entry.models.filter((model) => !hiddenProviders.has(model.provider));
  if (keptModels.length === 0) return null;
  const totals = emptyTotals();
  let costUsd = 0;
  let turns = 0;
  for (const model of keptModels) {
    addTotals(totals, model.totals);
    costUsd += model.costUsd;
    turns += model.turns;
  }
  return { totals, costUsd, turns, models: keptModels };
}

export function mergeSharedLinkUsage(
  environments: readonly SharedLinkUsageEnvironment[],
  options: MergeSharedLinkUsageOptions = {},
): readonly SharedLinkUsageTotals[] {
  const hiddenProviders = options.hiddenProviders ?? new Set<UsageProviderKind>();
  const accumulator = new Map<
    string,
    {
      pairingLinkId: string;
      label: string | null;
      sandboxId?: SandboxId;
      sandboxName?: string;
      status: UsageSharedLinkStatus;
      environmentIds: Set<EnvironmentId>;
      totals: MutableTokenTotals;
      costUsd: number;
      turns: number;
      models: Map<
        string,
        {
          provider: UsageProviderKind;
          model: string;
          totals: MutableTokenTotals;
          costUsd: number;
          turns: number;
        }
      >;
      lastActiveAt: string | null;
    }
  >();

  for (const environment of environments) {
    const summary = environment.summary;
    if (
      summary === null ||
      !isCompatibleUsageContractVersion(summary.contractVersion, USAGE_CONTRACT_VERSION)
    ) {
      continue;
    }
    for (const rawEntry of summary.bySharedLink ?? []) {
      const filtered = filterEntryProviders(rawEntry, hiddenProviders);
      if (filtered === null) continue;

      let existing = accumulator.get(rawEntry.pairingLinkId);
      if (existing === undefined) {
        existing = {
          pairingLinkId: rawEntry.pairingLinkId,
          label: rawEntry.label,
          ...(rawEntry.sandboxId !== undefined ? { sandboxId: rawEntry.sandboxId } : {}),
          ...(rawEntry.sandboxName !== undefined ? { sandboxName: rawEntry.sandboxName } : {}),
          status: rawEntry.status,
          environmentIds: new Set<EnvironmentId>(),
          totals: emptyTotals(),
          costUsd: 0,
          turns: 0,
          models: new Map(),
          lastActiveAt: rawEntry.lastActiveAt,
        };
        accumulator.set(rawEntry.pairingLinkId, existing);
      } else {
        existing.status = mergeStatus(
          existing.status,
          existing.lastActiveAt,
          rawEntry.status,
          rawEntry.lastActiveAt,
        );
        existing.lastActiveAt = latestIsoTimestamp(existing.lastActiveAt, rawEntry.lastActiveAt);
        if (existing.label === null && rawEntry.label !== null) existing.label = rawEntry.label;
        if (existing.sandboxId === undefined && rawEntry.sandboxId !== undefined) {
          existing.sandboxId = rawEntry.sandboxId;
        }
        if (existing.sandboxName === undefined && rawEntry.sandboxName !== undefined) {
          existing.sandboxName = rawEntry.sandboxName;
        }
      }

      existing.environmentIds.add(environment.environmentId);
      addTotals(existing.totals, filtered.totals);
      existing.costUsd += filtered.costUsd;
      existing.turns += filtered.turns;

      for (const modelEntry of filtered.models) {
        const key = `${modelEntry.provider}\u0000${modelEntry.model}`;
        let model = existing.models.get(key);
        if (model === undefined) {
          model = {
            provider: modelEntry.provider,
            model: modelEntry.model,
            totals: emptyTotals(),
            costUsd: 0,
            turns: 0,
          };
          existing.models.set(key, model);
        }
        addTotals(model.totals, modelEntry.totals);
        model.costUsd += modelEntry.costUsd;
        model.turns += modelEntry.turns;
      }
    }
  }

  const rows = [...accumulator.values()].map((entry) => {
    const models: SharedLinkModelUsageTotals[] = [...entry.models.values()]
      .map((model) => ({
        provider: model.provider,
        model: model.model,
        totals: { ...model.totals },
        totalTokens: sumTokens(model.totals),
        costUsd: model.costUsd,
        turns: model.turns,
      }))
      .sort(
        (left, right) =>
          right.costUsd - left.costUsd ||
          right.totalTokens - left.totalTokens ||
          left.model.localeCompare(right.model),
      );

    return {
      pairingLinkId: entry.pairingLinkId,
      label: entry.label,
      ...(entry.sandboxId !== undefined ? { sandboxId: entry.sandboxId } : {}),
      ...(entry.sandboxName !== undefined ? { sandboxName: entry.sandboxName } : {}),
      status: entry.status,
      environmentIds: [...entry.environmentIds],
      totals: { ...entry.totals },
      totalTokens: sumTokens(entry.totals),
      costUsd: entry.costUsd,
      turns: entry.turns,
      models,
      lastActiveAt: entry.lastActiveAt,
    };
  });

  const sharedCostSum = rows.reduce((sum, entry) => sum + entry.costUsd, 0);
  const sharedTokensSum = rows.reduce((sum, entry) => sum + entry.totalTokens, 0);
  const costDenominator = Math.max(options.overallCostUsd ?? 0, sharedCostSum);
  const tokenDenominator = Math.max(options.overallTotalTokens ?? 0, sharedTokensSum);

  return rows
    .map((entry) => ({
      ...entry,
      costShare: costDenominator === 0 ? 0 : Math.min(1, entry.costUsd / costDenominator),
      tokenShare: tokenDenominator === 0 ? 0 : Math.min(1, entry.totalTokens / tokenDenominator),
    }))
    .sort(
      (left, right) =>
        right.costUsd - left.costUsd ||
        right.totalTokens - left.totalTokens ||
        displayName(left).localeCompare(displayName(right)),
    );
}
