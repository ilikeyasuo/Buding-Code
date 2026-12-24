import { RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { OrchestrationV2ProviderTurn } from "@t3tools/contracts/orchestrationV2";
import type { UsageModelPriceOverride } from "@t3tools/contracts/settings";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import * as ServerConfig from "../config.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ServerSettings from "../serverSettings.ts";
import {
  createOverrideRateTable,
  parseRateTable,
  priceUsageWithCacheSavings,
  type PricedRecord,
  type RateTable,
} from "../usage/usagePricing.ts";

const RatesCacheFile = Schema.Struct({
  fetchedAtMs: Schema.Number,
  document: Schema.Unknown,
});
const decodeRatesCache = Schema.decodeUnknownEffect(Schema.fromJsonString(RatesCacheFile));

// Fallback per-token USD rates used only when `usage-model-rates.json` has not been fetched yet.
const FALLBACK_LITELLM_RATES: Readonly<Record<string, Readonly<Record<string, number>>>> = {
  "anthropic/claude-opus-4-6": {
    input_cost_per_token: 15e-6,
    output_cost_per_token: 75e-6,
    cache_read_input_token_cost: 1.5e-6,
    cache_creation_input_token_cost: 18.75e-6,
  },
  "anthropic/claude-opus-4-5": {
    input_cost_per_token: 15e-6,
    output_cost_per_token: 75e-6,
    cache_read_input_token_cost: 1.5e-6,
    cache_creation_input_token_cost: 18.75e-6,
  },
  "anthropic/claude-sonnet-4-6": {
    input_cost_per_token: 3e-6,
    output_cost_per_token: 15e-6,
    cache_read_input_token_cost: 0.3e-6,
    cache_creation_input_token_cost: 3.75e-6,
  },
  "anthropic/claude-sonnet-4-5": {
    input_cost_per_token: 3e-6,
    output_cost_per_token: 15e-6,
    cache_read_input_token_cost: 0.3e-6,
    cache_creation_input_token_cost: 3.75e-6,
  },
  "anthropic/claude-haiku-4-5": {
    input_cost_per_token: 0.8e-6,
    output_cost_per_token: 4e-6,
    cache_read_input_token_cost: 0.08e-6,
    cache_creation_input_token_cost: 1e-6,
  },
  "openai/gpt-5": {
    input_cost_per_token: 1.25e-6,
    output_cost_per_token: 10e-6,
    cache_read_input_token_cost: 0.125e-6,
  },
  "openai/gpt-5-mini": {
    input_cost_per_token: 0.25e-6,
    output_cost_per_token: 2e-6,
    cache_read_input_token_cost: 0.025e-6,
  },
  "openai/gpt-5-codex": {
    input_cost_per_token: 1.25e-6,
    output_cost_per_token: 10e-6,
    cache_read_input_token_cost: 0.125e-6,
  },
  "openai/gpt-5.4": {
    input_cost_per_token: 2.5e-6,
    output_cost_per_token: 15e-6,
    cache_read_input_token_cost: 0.25e-6,
  },
  "openai/gpt-4.1": {
    input_cost_per_token: 2e-6,
    output_cost_per_token: 8e-6,
    cache_read_input_token_cost: 0.5e-6,
  },
  "openai/gpt-4o": {
    input_cost_per_token: 2.5e-6,
    output_cost_per_token: 10e-6,
    cache_read_input_token_cost: 1.25e-6,
  },
  "openai/o3": {
    input_cost_per_token: 2e-6,
    output_cost_per_token: 8e-6,
    cache_read_input_token_cost: 0.5e-6,
  },
  "gemini/gemini-2.5-pro": {
    input_cost_per_token: 1.25e-6,
    output_cost_per_token: 10e-6,
    cache_read_input_token_cost: 0.31e-6,
  },
  "gemini/gemini-2.5-flash": {
    input_cost_per_token: 0.15e-6,
    output_cost_per_token: 0.6e-6,
    cache_read_input_token_cost: 0.0375e-6,
  },
  "xai/grok-4": {
    input_cost_per_token: 3e-6,
    output_cost_per_token: 15e-6,
    cache_read_input_token_cost: 0.75e-6,
  },
  "deepseek/deepseek-chat": {
    input_cost_per_token: 0.27e-6,
    output_cost_per_token: 1.1e-6,
    cache_read_input_token_cost: 0.07e-6,
  },
};

const FALLBACK_RATE_TABLE: RateTable = parseRateTable(FALLBACK_LITELLM_RATES);

function toPricedRecord(
  providerTurn: Pick<OrchestrationV2ProviderTurn, "turnTokenUsage" | "tokenUsage">,
  fallbackModel: string | null,
): PricedRecord | null {
  const turnUsage = providerTurn.turnTokenUsage;
  if (turnUsage !== undefined) {
    if (turnUsage.localCommand === true) {
      return {
        model: turnUsage.models?.[0] ?? fallbackModel ?? "",
        totals: {
          uncachedInputTokens: 0,
          cachedInputTokens: 0,
          cacheCreationTokens: 0,
          outputTokens: 0,
          reasoningTokens: 0,
        },
        speed: "standard",
        modelCalls: 1,
        reportedCostUsd: 0,
      };
    }
    const input = turnUsage.inputTokens ?? 0;
    const cached = turnUsage.cachedInputTokens ?? 0;
    const cacheWrite = turnUsage.cacheCreationTokens ?? 0;
    const output = turnUsage.outputTokens ?? 0;
    const otherIn = turnUsage.otherUsage?.inputTokens ?? 0;
    const otherOut = turnUsage.otherUsage?.outputTokens ?? 0;
    const hasCounts =
      turnUsage.inputTokens !== undefined ||
      turnUsage.outputTokens !== undefined ||
      cached > 0 ||
      cacheWrite > 0 ||
      otherIn > 0 ||
      otherOut > 0;
    if (!hasCounts) return null;
    const uncachedInputTokens = Math.max(0, input - cached - cacheWrite) + otherIn;
    return {
      model: turnUsage.models?.[0] ?? fallbackModel ?? "",
      totals: {
        uncachedInputTokens,
        cachedInputTokens: cached,
        cacheCreationTokens: cacheWrite,
        outputTokens: output + otherOut,
        reasoningTokens: turnUsage.reasoningTokens ?? 0,
      },
      speed: "standard",
      modelCalls: 1,
      reportedCostUsd: null,
    };
  }

  const snapshot = providerTurn.tokenUsage;
  if (snapshot === undefined) return null;
  const cached = snapshot.cachedInputTokens ?? 0;
  const input =
    snapshot.inputTokens ?? Math.max(0, snapshot.usedTokens - (snapshot.outputTokens ?? 0));
  const output = snapshot.outputTokens ?? 0;
  if (input <= 0 && output <= 0 && cached <= 0) return null;
  return {
    model: fallbackModel ?? "",
    totals: {
      uncachedInputTokens: Math.max(0, input - cached),
      cachedInputTokens: cached,
      cacheCreationTokens: 0,
      outputTokens: output,
      reasoningTokens: snapshot.reasoningOutputTokens ?? 0,
    },
    speed: "standard",
    modelCalls: 1,
    reportedCostUsd: null,
  };
}

/**
 * Computes total USD cost across the provider turns belonging to one run.
 * Returns `null` when no turn had priceable usage so callers can distinguish unknown from `$0`.
 */
export function estimateProviderTurnsCostUsd(
  providerTurns: ReadonlyArray<Pick<OrchestrationV2ProviderTurn, "turnTokenUsage" | "tokenUsage">>,
  fallbackModel: string | null,
  rateTable: RateTable,
  overrides?: RateTable,
): number | null {
  let totalCostUsd = 0;
  let pricedAny = false;
  let sawUnpricedUsage = false;

  for (const turn of providerTurns) {
    const record = toPricedRecord(turn, fallbackModel);
    if (record === null) continue;
    const primary = priceUsageWithCacheSavings(rateTable, record, overrides);
    const priced =
      primary.costSource === "unpriced" && rateTable !== FALLBACK_RATE_TABLE
        ? priceUsageWithCacheSavings(FALLBACK_RATE_TABLE, record, overrides)
        : primary;
    if (priced.costSource === "unpriced") {
      sawUnpricedUsage = true;
      continue;
    }
    totalCostUsd += priced.costUsd;
    pricedAny = true;
  }

  if (sawUnpricedUsage || !pricedAny) return null;
  return totalCostUsd;
}

export const makeTurnCostEstimator = Effect.fn("OpenBot.makeTurnCostEstimator")(function* () {
  const [projectionOpt, configOpt, fsOpt, pathOpt, settingsOpt] = yield* Effect.all([
    Effect.serviceOption(ProjectionStore.ProjectionStoreV2),
    Effect.serviceOption(ServerConfig.ServerConfig),
    Effect.serviceOption(FileSystem.FileSystem),
    Effect.serviceOption(Path.Path),
    Effect.serviceOption(ServerSettings.ServerSettingsService),
  ]);

  let cachedRatesMtimeMs: number | null = null;
  let cachedRateTable: RateTable = FALLBACK_RATE_TABLE;

  const loadRateTable = Effect.fn("OpenBot.turnCostLoadRates")(function* () {
    if (Option.isNone(configOpt) || Option.isNone(fsOpt) || Option.isNone(pathOpt)) {
      return FALLBACK_RATE_TABLE;
    }
    const ratesPath = pathOpt.value.join(configOpt.value.stateDir, "usage-model-rates.json");
    const stat = yield* fsOpt.value.stat(ratesPath).pipe(Effect.orElseSucceed(() => null));
    if (stat === null) return FALLBACK_RATE_TABLE;
    const mtimeMs = Option.isSome(stat.mtime) ? stat.mtime.value.getTime() : 0;
    if (cachedRatesMtimeMs === mtimeMs && cachedRateTable.size > 0) {
      return cachedRateTable;
    }
    const raw = yield* fsOpt.value.readFileString(ratesPath).pipe(Effect.orElseSucceed(() => ""));
    if (!raw) return FALLBACK_RATE_TABLE;
    const decoded = yield* decodeRatesCache(raw).pipe(Effect.orElseSucceed(() => null));
    if (decoded === null) return FALLBACK_RATE_TABLE;
    const parsed = parseRateTable(decoded.document);
    if (parsed.size > 0) {
      cachedRateTable = parsed;
      cachedRatesMtimeMs = mtimeMs;
      return parsed;
    }
    return FALLBACK_RATE_TABLE;
  });

  const loadOverrides = Effect.fn("OpenBot.turnCostLoadOverrides")(function* () {
    if (Option.isNone(settingsOpt)) return undefined;
    const settings = yield* settingsOpt.value.getSettings.pipe(Effect.orElseSucceed(() => null));
    const overrides = settings?.usagePriceOverrides as
      | Readonly<Record<string, UsageModelPriceOverride>>
      | undefined;
    if (!overrides || Object.keys(overrides).length === 0) return undefined;
    return createOverrideRateTable(overrides);
  });

  const estimateTurnCostUsd = Effect.fn("OpenBot.estimateTurnCostUsd")(function* (input: {
    readonly threadId: string;
    readonly turnId: string;
    readonly selection: ModelSelection | null;
  }): Effect.fn.Return<number | null> {
    if (Option.isNone(projectionOpt)) return null;
    const threadId = ThreadId.make(input.threadId);
    const runId = RunId.make(input.turnId);
    const records = yield* projectionOpt.value
      .getThreadRecords(threadId, ["runs", "attempts"], {
        runIds: [runId],
        includeRestartContinuations: true,
      })
      .pipe(Effect.orElseSucceed(() => null));
    if (records === null) return null;
    const matchedRunIds = new Set<RunId>([runId, ...records.runs.map((run) => run.id)]);
    const attemptIds = records.attempts
      .filter((attempt) => matchedRunIds.has(attempt.runId))
      .map((attempt) => attempt.id);
    if (attemptIds.length === 0) return null;

    const turnRecords = yield* projectionOpt.value
      .getThreadRecords(threadId, ["providerTurns"], {
        providerTurnAttemptIds: attemptIds,
      })
      .pipe(Effect.orElseSucceed(() => null));
    if (turnRecords === null || turnRecords.providerTurns.length === 0) return null;

    const [rateTable, overrideTable] = yield* Effect.all([loadRateTable(), loadOverrides()]);
    const fallbackModel =
      input.selection?.model ??
      records.runs.find((run) => run.id === runId)?.modelSelection.model ??
      null;
    return estimateProviderTurnsCostUsd(
      turnRecords.providerTurns,
      fallbackModel,
      rateTable,
      overrideTable,
    );
  });

  return { estimateTurnCostUsd };
});
