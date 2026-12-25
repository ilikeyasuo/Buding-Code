import type { AuthModelPolicy } from "@t3tools/contracts/auth";
import type { AuthSessionId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ProviderTurn } from "@t3tools/contracts/orchestrationV2";
import type { UsageProviderKind } from "@t3tools/contracts/usage";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as SharedLinkTokenUsage from "../persistence/SharedLinkTokenUsage.ts";

const MAX_TRACKED_ENTRIES = 4096;

export interface SharedLinkThreadAttribution {
  readonly pairingLinkId: string;
  readonly sessionId?: AuthSessionId;
  readonly modelPolicy: AuthModelPolicy | null;
  readonly parentTurnId?: string;
}

export interface RecordCompletedSharedLinkTurnInput {
  readonly id: string;
  readonly driver: string;
  readonly threadId: ThreadId;
  readonly fallbackThreadId?: ThreadId;
  readonly runId?: RunId;
  readonly providerTurn: OrchestrationV2ProviderTurn;
  readonly fallbackModel?: string;
}

function setBounded<K, V>(map: Map<K, V>, key: K, value: V): void {
  if (map.has(key)) {
    map.delete(key);
  }
  map.set(key, value);
  if (map.size > MAX_TRACKED_ENTRIES) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) {
      map.delete(oldest);
    }
  }
}

export function toUsageProviderKind(driver: string): UsageProviderKind | null {
  switch (driver) {
    case "claudeAgent":
    case "claude":
      return "claude";
    case "codex":
    case "grok":
    case "cursor":
    case "opencode":
    case "antigravity":
    case "pi":
    case "muse":
      return driver;
    default:
      return null;
  }
}

function extractTokenCounts(providerTurn: OrchestrationV2ProviderTurn): {
  readonly uncachedInputTokens: number;
  readonly cachedInputTokens: number;
  readonly cacheCreationTokens: number;
  readonly outputTokens: number;
  readonly reasoningTokens: number;
} | null {
  const turnUsage = providerTurn.turnTokenUsage;
  if (turnUsage !== undefined) {
    if (turnUsage.inputTokens === undefined && turnUsage.outputTokens === undefined) {
      return null;
    }
    const cachedInputTokens = Math.max(0, Math.trunc(turnUsage.cachedInputTokens ?? 0));
    const cacheCreationTokens = Math.max(0, Math.trunc(turnUsage.cacheCreationTokens ?? 0));
    const outputTokens = Math.max(0, Math.trunc(turnUsage.outputTokens ?? 0));
    const reasoningTokens = Math.max(0, Math.trunc(turnUsage.reasoningTokens ?? 0));
    const rawInput = Math.max(0, Math.trunc(turnUsage.inputTokens ?? 0));
    const uncachedInputTokens = Math.max(0, rawInput - cachedInputTokens - cacheCreationTokens);
    return {
      uncachedInputTokens,
      cachedInputTokens,
      cacheCreationTokens,
      outputTokens,
      reasoningTokens,
    };
  }

  const cumulative = providerTurn.tokenUsage;
  if (cumulative === undefined) return null;
  if (cumulative.inputTokens === undefined && cumulative.outputTokens === undefined) {
    return null;
  }
  const cachedInputTokens = Math.max(0, Math.trunc(cumulative.cachedInputTokens ?? 0));
  const rawInput = Math.max(0, Math.trunc(cumulative.inputTokens ?? 0));
  const uncachedInputTokens = Math.max(0, rawInput - cachedInputTokens);
  const outputTokens = Math.max(0, Math.trunc(cumulative.outputTokens ?? 0));
  const reasoningTokens = Math.max(0, Math.trunc(cumulative.reasoningOutputTokens ?? 0));
  return {
    uncachedInputTokens,
    cachedInputTokens,
    cacheCreationTokens: 0,
    outputTokens,
    reasoningTokens,
  };
}

export interface SharedLinkTurnAttributionShape {
  readonly setThreadAttribution: (
    threadId: ThreadId,
    attribution: SharedLinkThreadAttribution | null,
  ) => Effect.Effect<void>;
  readonly getThreadAttribution: (
    threadId: ThreadId,
  ) => Effect.Effect<SharedLinkThreadAttribution | null>;
  readonly snapshotRunAttribution: (runId: RunId, threadId: ThreadId) => Effect.Effect<void>;
  readonly inheritThreadAttribution: (input: {
    readonly parentThreadId: ThreadId;
    readonly childThreadId: ThreadId;
    readonly parentRunId?: RunId;
    readonly parentTurnId?: string;
  }) => Effect.Effect<void>;
  readonly recordCompletedTurn: (input: RecordCompletedSharedLinkTurnInput) => Effect.Effect<void>;
}

const noopAttribution: SharedLinkTurnAttributionShape = {
  setThreadAttribution: () => Effect.void,
  getThreadAttribution: () => Effect.succeed(null),
  snapshotRunAttribution: () => Effect.void,
  inheritThreadAttribution: () => Effect.void,
  recordCompletedTurn: () => Effect.void,
};

export class SharedLinkTurnAttribution extends Context.Reference<SharedLinkTurnAttributionShape>(
  "t3/usage/SharedLinkTurnAttribution",
  { defaultValue: () => noopAttribution },
) {}

export const layer = Layer.effect(
  SharedLinkTurnAttribution,
  Effect.gen(function* () {
    const repository = yield* SharedLinkTokenUsage.SharedLinkTokenUsageRepository;
    const threadAttributions = new Map<ThreadId, SharedLinkThreadAttribution>();
    const runAttributions = new Map<RunId, SharedLinkThreadAttribution | null>();
    const lastTurnIdByThread = new Map<ThreadId, string>();

    const lookupAttribution = (
      threadId: ThreadId,
      fallbackThreadId?: ThreadId,
      runId?: RunId,
    ): SharedLinkThreadAttribution | null => {
      if (runId !== undefined && runAttributions.has(runId)) {
        return runAttributions.get(runId) ?? null;
      }
      return (
        threadAttributions.get(threadId) ??
        (fallbackThreadId !== undefined ? threadAttributions.get(fallbackThreadId) : undefined) ??
        null
      );
    };

    return {
      setThreadAttribution: Effect.fn("SharedLinkTurnAttribution.setThreadAttribution")(
        (threadId, attribution) =>
          Effect.sync(() => {
            if (attribution === null || attribution.pairingLinkId.trim().length === 0) {
              threadAttributions.delete(threadId);
              return;
            }
            setBounded(threadAttributions, threadId, {
              ...attribution,
              pairingLinkId: attribution.pairingLinkId.trim(),
            });
          }),
      ),

      getThreadAttribution: Effect.fn("SharedLinkTurnAttribution.getThreadAttribution")(
        (threadId) => Effect.sync(() => threadAttributions.get(threadId) ?? null),
      ),

      snapshotRunAttribution: Effect.fn("SharedLinkTurnAttribution.snapshotRunAttribution")(
        (runId, threadId) =>
          Effect.sync(() => {
            if (runAttributions.has(runId)) return;
            const attribution = threadAttributions.get(threadId) ?? null;
            // Snapshot null too so a later collaborator turn on the same thread cannot claim this run.
            setBounded(runAttributions, runId, attribution);
          }),
      ),

      inheritThreadAttribution: Effect.fn("SharedLinkTurnAttribution.inheritThreadAttribution")(
        (input) =>
          Effect.sync(() => {
            const parent = lookupAttribution(input.parentThreadId, undefined, input.parentRunId);
            if (parent === null) return;
            const parentTurnId =
              input.parentTurnId ??
              lastTurnIdByThread.get(input.parentThreadId) ??
              parent.parentTurnId;
            setBounded(threadAttributions, input.childThreadId, {
              pairingLinkId: parent.pairingLinkId,
              ...(parent.sessionId !== undefined ? { sessionId: parent.sessionId } : {}),
              modelPolicy: parent.modelPolicy,
              ...(parentTurnId !== undefined ? { parentTurnId } : {}),
            });
          }),
      ),

      recordCompletedTurn: Effect.fn("SharedLinkTurnAttribution.recordCompletedTurn")(
        function* (input) {
          const attribution = lookupAttribution(
            input.threadId,
            input.fallbackThreadId,
            input.runId,
          );
          if (attribution === null) return;
          setBounded(lastTurnIdByThread, input.threadId, input.providerTurn.id);
          const provider = toUsageProviderKind(input.driver);
          if (provider === null) return;
          const counts = extractTokenCounts(input.providerTurn);
          if (counts === null) return;
          const model = (
            input.providerTurn.model ??
            input.fallbackModel ??
            input.providerTurn.turnTokenUsage?.models?.[0] ??
            ""
          ).trim();
          if (model.length === 0) return;
          const recordedAt = DateTime.formatIso(
            input.providerTurn.completedAt ?? (yield* DateTime.now),
          );
          yield* repository
            .recordTurnUsage({
              id: input.id,
              pairingLinkId: attribution.pairingLinkId,
              threadId: input.threadId,
              turnId: input.providerTurn.id,
              ...(attribution.parentTurnId !== undefined
                ? { parentTurnId: attribution.parentTurnId }
                : {}),
              provider,
              model,
              uncachedInputTokens: counts.uncachedInputTokens,
              cachedInputTokens: counts.cachedInputTokens,
              cacheCreationTokens: counts.cacheCreationTokens,
              outputTokens: counts.outputTokens,
              reasoningTokens: counts.reasoningTokens,
              costUsd: 0,
              recordedAt,
            })
            .pipe(
              Effect.catchCause((cause) =>
                Cause.hasInterruptsOnly(cause)
                  ? Effect.interrupt
                  : Effect.logWarning("Failed to record shared-link token usage.", {
                      pairingLinkId: attribution.pairingLinkId,
                      turnId: input.providerTurn.id,
                      cause,
                    }),
              ),
            );
        },
      ),
    };
  }),
);
