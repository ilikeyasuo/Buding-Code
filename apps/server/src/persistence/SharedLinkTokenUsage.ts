import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { NonNegativeInt, TrimmedNonEmptyString } from "@t3tools/contracts/baseSchemas";
import { SandboxId } from "@t3tools/contracts/sandbox";
import { UsageProviderKind, type UsageSharedLinkEntry } from "@t3tools/contracts/usage";

import {
  aggregateSharedLinkUsageRows,
  sqlPrefilterBounds,
} from "../usage/usageSharedLinkAttribution.ts";
import { PersistenceDecodeError, PersistenceSqlError } from "./Errors.ts";

export type SharedLinkTokenUsageRepositoryError = PersistenceSqlError | PersistenceDecodeError;

export const RecordSharedLinkTurnUsageInput = Schema.Struct({
  id: TrimmedNonEmptyString,
  pairingLinkId: Schema.optionalKey(Schema.NullOr(TrimmedNonEmptyString)),
  parentPairingLinkId: Schema.optionalKey(Schema.NullOr(TrimmedNonEmptyString)),
  threadId: Schema.optionalKey(Schema.NullOr(TrimmedNonEmptyString)),
  turnId: Schema.optionalKey(Schema.NullOr(TrimmedNonEmptyString)),
  parentTurnId: Schema.optionalKey(Schema.NullOr(TrimmedNonEmptyString)),
  provider: UsageProviderKind,
  model: TrimmedNonEmptyString,
  uncachedInputTokens: NonNegativeInt,
  cachedInputTokens: NonNegativeInt,
  cacheCreationTokens: Schema.optionalKey(NonNegativeInt),
  outputTokens: NonNegativeInt,
  reasoningTokens: Schema.optionalKey(NonNegativeInt),
  costUsd: Schema.optionalKey(Schema.Number),
  recordedAt: Schema.String,
});
export type RecordSharedLinkTurnUsageInput = typeof RecordSharedLinkTurnUsageInput.Type;

export interface QuerySharedLinkWindowInput {
  readonly sinceIso: string;
  readonly untilIso: string;
  readonly nowIso?: string;
  readonly sandboxId?: SandboxId;
  readonly sandboxName?: string;
}

const decodeRecordInput = Schema.decodeUnknownEffect(RecordSharedLinkTurnUsageInput);

export function resolveEffectivePairingLinkId(input: {
  readonly pairingLinkId?: string | null;
  readonly parentPairingLinkId?: string | null;
}): string | null {
  const direct = input.pairingLinkId?.trim();
  if (direct !== undefined && direct.length > 0) return direct;
  const inherited = input.parentPairingLinkId?.trim();
  if (inherited !== undefined && inherited.length > 0) return inherited;
  return null;
}

interface RawJoinedRow {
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
  readonly label: string | null;
  readonly expiresAt: string | null;
  readonly maxSessionExpiresAt: string | null;
  readonly revokedAt: string | null;
}

export class SharedLinkTokenUsageRepository extends Context.Service<
  SharedLinkTokenUsageRepository,
  {
    readonly recordTurnUsage: (
      input: RecordSharedLinkTurnUsageInput,
    ) => Effect.Effect<boolean, SharedLinkTokenUsageRepositoryError>;
    readonly queryWindowSummary: (
      input: QuerySharedLinkWindowInput,
    ) => Effect.Effect<ReadonlyArray<UsageSharedLinkEntry>, SharedLinkTokenUsageRepositoryError>;
  }
>()("t3/persistence/SharedLinkTokenUsage/SharedLinkTokenUsageRepository") {}

function normalizeIsoTimestamp(
  value: string,
  operation: string,
): Effect.Effect<string, PersistenceDecodeError> {
  const parsed = DateTime.make(value);
  if (parsed._tag === "None") {
    return Effect.fail(
      new PersistenceDecodeError({
        operation,
        issue: "InvalidTimestamp",
      }),
    );
  }
  return Effect.succeed(DateTime.formatIso(parsed.value));
}

export const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const recordTurnUsage: SharedLinkTokenUsageRepository["Service"]["recordTurnUsage"] = Effect.fn(
    "SharedLinkTokenUsageRepository.recordTurnUsage",
  )(function* (rawInput) {
    const input = yield* decodeRecordInput(rawInput).pipe(
      Effect.mapError((cause) =>
        PersistenceDecodeError.fromSchemaError(
          "SharedLinkTokenUsageRepository.recordTurnUsage:decodeInput",
          cause,
        ),
      ),
    );
    const recordedAt = yield* normalizeIsoTimestamp(
      input.recordedAt,
      "SharedLinkTokenUsageRepository.recordTurnUsage:recordedAt",
    );

    let effectiveLinkId = resolveEffectivePairingLinkId({
      ...(input.pairingLinkId !== undefined ? { pairingLinkId: input.pairingLinkId } : {}),
      ...(input.parentPairingLinkId !== undefined
        ? { parentPairingLinkId: input.parentPairingLinkId }
        : {}),
    });

    if (effectiveLinkId === null && input.parentTurnId) {
      const parentById = yield* sql<{ readonly pairingLinkId: string }>`
        SELECT pairing_link_id AS "pairingLinkId"
        FROM shared_link_token_usage
        WHERE id = ${input.parentTurnId}
      `.pipe(
        Effect.mapError(
          (cause) =>
            new PersistenceSqlError({
              operation: "SharedLinkTokenUsageRepository.recordTurnUsage:lookupParentById",
              cause,
            }),
        ),
      );
      effectiveLinkId = parentById[0]?.pairingLinkId ?? null;

      if (effectiveLinkId === null) {
        const parentByTurnId = yield* sql<{ readonly pairingLinkId: string }>`
          SELECT pairing_link_id AS "pairingLinkId"
          FROM shared_link_token_usage
          WHERE turn_id = ${input.parentTurnId}
          ORDER BY recorded_at DESC
          LIMIT 1
        `.pipe(
          Effect.mapError(
            (cause) =>
              new PersistenceSqlError({
                operation: "SharedLinkTokenUsageRepository.recordTurnUsage:lookupParentByTurnId",
                cause,
              }),
          ),
        );
        effectiveLinkId = parentByTurnId[0]?.pairingLinkId ?? null;
      }
    }

    if (effectiveLinkId === null) {
      return false;
    }

    const costUsd =
      input.costUsd !== undefined && Number.isFinite(input.costUsd) && input.costUsd > 0
        ? input.costUsd
        : 0;

    yield* sql`
      INSERT INTO shared_link_token_usage (
        id,
        pairing_link_id,
        thread_id,
        turn_id,
        parent_turn_id,
        provider,
        model,
        uncached_input_tokens,
        cached_input_tokens,
        cache_creation_tokens,
        output_tokens,
        reasoning_tokens,
        cost_usd,
        recorded_at
      )
      VALUES (
        ${input.id},
        ${effectiveLinkId},
        ${input.threadId ?? null},
        ${input.turnId ?? null},
        ${input.parentTurnId ?? null},
        ${input.provider},
        ${input.model},
        ${input.uncachedInputTokens},
        ${input.cachedInputTokens},
        ${input.cacheCreationTokens ?? 0},
        ${input.outputTokens},
        ${input.reasoningTokens ?? 0},
        ${costUsd},
        ${recordedAt}
      )
      ON CONFLICT(id) DO UPDATE SET
        pairing_link_id = excluded.pairing_link_id,
        thread_id = excluded.thread_id,
        turn_id = excluded.turn_id,
        parent_turn_id = excluded.parent_turn_id,
        provider = excluded.provider,
        model = excluded.model,
        uncached_input_tokens = excluded.uncached_input_tokens,
        cached_input_tokens = excluded.cached_input_tokens,
        cache_creation_tokens = excluded.cache_creation_tokens,
        output_tokens = excluded.output_tokens,
        reasoning_tokens = excluded.reasoning_tokens,
        cost_usd = excluded.cost_usd,
        recorded_at = excluded.recorded_at
    `.pipe(
      Effect.mapError(
        (cause) =>
          new PersistenceSqlError({
            operation: "SharedLinkTokenUsageRepository.recordTurnUsage:upsert",
            correlation: { pairingLinkId: effectiveLinkId },
            cause,
          }),
      ),
    );

    return true;
  });

  const queryWindowSummary: SharedLinkTokenUsageRepository["Service"]["queryWindowSummary"] =
    Effect.fn("SharedLinkTokenUsageRepository.queryWindowSummary")(function* (input) {
      const bounds = sqlPrefilterBounds(input.sinceIso, input.untilIso);
      if (bounds === null) {
        return [];
      }

      const nowMs =
        input.nowIso === undefined
          ? yield* Clock.currentTimeMillis
          : yield* normalizeIsoTimestamp(
              input.nowIso,
              "SharedLinkTokenUsageRepository.queryWindowSummary:nowIso",
            ).pipe(Effect.map((iso) => DateTime.toEpochMillis(DateTime.makeUnsafe(iso))));

      const rows = yield* sql<RawJoinedRow>`
        SELECT
          u.pairing_link_id AS "pairingLinkId",
          u.provider AS "provider",
          u.model AS "model",
          u.uncached_input_tokens AS "uncachedInputTokens",
          u.cached_input_tokens AS "cachedInputTokens",
          u.cache_creation_tokens AS "cacheCreationTokens",
          u.output_tokens AS "outputTokens",
          u.reasoning_tokens AS "reasoningTokens",
          u.cost_usd AS "costUsd",
          u.recorded_at AS "recordedAt",
          l.label AS "label",
          l.expires_at AS "expiresAt",
          l.max_session_expires_at AS "maxSessionExpiresAt",
          l.revoked_at AS "revokedAt"
        FROM shared_link_token_usage AS u
        LEFT JOIN auth_pairing_links AS l
          ON l.id = u.pairing_link_id
        WHERE u.recorded_at >= ${bounds.startIso}
          AND u.recorded_at <= ${bounds.endIso}
      `.pipe(
        NodeSqliteClient.readOnly,
        Effect.mapError(
          (cause) =>
            new PersistenceSqlError({
              operation: "SharedLinkTokenUsageRepository.queryWindowSummary:query",
              cause,
            }),
        ),
      );

      return aggregateSharedLinkUsageRows(rows, {
        sinceIso: input.sinceIso,
        untilIso: input.untilIso,
        nowMs,
        ...(input.sandboxId !== undefined ? { sandboxId: input.sandboxId } : {}),
        ...(input.sandboxName !== undefined ? { sandboxName: input.sandboxName } : {}),
      });
    });

  return SharedLinkTokenUsageRepository.of({
    recordTurnUsage,
    queryWindowSummary,
  });
});

export const layer = Layer.effect(SharedLinkTokenUsageRepository, make);
