// oxlint-disable effecttsgo/node-builtin-import -- seeds real on-disk SQLite fixtures for read-only sandbox attribution tests.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

import { assert, describe, it } from "@effect/vitest";
import { SandboxError, SandboxId } from "@t3tools/contracts/sandbox";
import { UsageDay } from "@t3tools/contracts/usage";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import { runMigrations } from "../persistence/Migrations.ts";
import * as SharedLinkTokenUsage from "../persistence/SharedLinkTokenUsage.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import {
  discoverSandboxSharedLinkSources,
  readSandboxSharedLinkUsage,
  resolveSharedLinkWindowBounds,
} from "./usageSharedLinkAttribution.ts";

const repoLayer = SharedLinkTokenUsage.layer.pipe(Layer.provideMerge(Sqlite.layerMemory));

const seedLink = (input: {
  readonly id: string;
  readonly label: string | null;
  readonly createdAt?: string;
  readonly expiresAt: string;
  readonly consumedAt?: string | null;
  readonly revokedAt?: string | null;
  readonly maxSessionExpiresAt?: string | null;
}) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      INSERT INTO auth_pairing_links (
        id,
        credential,
        method,
        scopes,
        subject,
        label,
        created_at,
        expires_at,
        consumed_at,
        revoked_at,
        max_session_expires_at
      )
      VALUES (
        ${input.id},
        ${`cred-${input.id}`},
        'one-time-token',
        '["workspace.read","workspace.write"]',
        ${`subject-${input.id}`},
        ${input.label},
        ${input.createdAt ?? "2026-08-01T00:00:00.000Z"},
        ${input.expiresAt},
        ${input.consumedAt ?? null},
        ${input.revokedAt ?? null},
        ${input.maxSessionExpiresAt ?? null}
      )
    `;
  });

describe("SharedLinkTokenUsage and usageSharedLinkAttribution", () => {
  it.effect(
    "aggregates multiple pairingLinkIds, child subagent inheritance, exact tokens, turns, and models within [sinceIso, untilIso]",
    () =>
      Effect.gen(function* () {
        const repo = yield* SharedLinkTokenUsage.SharedLinkTokenUsageRepository;

        yield* seedLink({
          id: "link-active",
          label: "Alice",
          expiresAt: "2026-08-01T01:00:00.000Z",
          consumedAt: "2026-08-01T00:30:00.000Z",
          maxSessionExpiresAt: "2026-08-09T00:00:00.000Z",
        });
        yield* seedLink({
          id: "link-revoked",
          label: "Bob (Revoked)",
          expiresAt: "2026-08-09T00:00:00.000Z",
          revokedAt: "2026-08-02T12:00:00.000Z",
        });
        yield* seedLink({
          id: "link-expired",
          label: "Carol (Expired)",
          expiresAt: "2026-08-02T10:00:00.000Z",
          maxSessionExpiresAt: "2026-08-02T12:00:00.000Z",
        });

        const insertedParent = yield* repo.recordTurnUsage({
          id: "turn-a1",
          pairingLinkId: "link-active",
          threadId: "thread-a",
          turnId: "turn-a1",
          provider: "antigravity",
          model: "gemini-2.5-pro",
          uncachedInputTokens: 1200,
          cachedInputTokens: 800,
          cacheCreationTokens: 150,
          outputTokens: 450,
          reasoningTokens: 120,
          costUsd: 0.25,
          recordedAt: "2026-08-02T09:00:00Z",
        });
        assert.isTrue(insertedParent);

        // Re-settling the same turn id updates in place without doubling turns or tokens.
        const updatedParent = yield* repo.recordTurnUsage({
          id: "turn-a1",
          pairingLinkId: "link-active",
          threadId: "thread-a",
          turnId: "turn-a1",
          provider: "antigravity",
          model: "gemini-2.5-pro",
          uncachedInputTokens: 1200,
          cachedInputTokens: 800,
          cacheCreationTokens: 150,
          outputTokens: 450,
          reasoningTokens: 120,
          costUsd: 0.25,
          recordedAt: "2026-08-02T09:00:00Z",
        });
        assert.isTrue(updatedParent);

        // Child subagent inherits pairingLinkId from parentTurnId in SQL.
        const insertedChild = yield* repo.recordTurnUsage({
          id: "turn-a1-child",
          pairingLinkId: null,
          threadId: "thread-a-sub",
          turnId: "turn-a1-child",
          parentTurnId: "turn-a1",
          provider: "antigravity",
          model: "gemini-2.5-flash",
          uncachedInputTokens: 300,
          cachedInputTokens: 200,
          cacheCreationTokens: 50,
          outputTokens: 150,
          reasoningTokens: 40,
          costUsd: 0.05,
          recordedAt: "2026-08-02T10:30:00.500Z",
        });
        assert.isTrue(insertedChild);

        // Grandchild inherits pairingLinkId via parentPairingLinkId.
        const insertedGrandchild = yield* repo.recordTurnUsage({
          id: "turn-a1-grandchild",
          parentPairingLinkId: "link-active",
          threadId: "thread-a-sub2",
          turnId: "turn-a1-grandchild",
          parentTurnId: "turn-a1-child",
          provider: "antigravity",
          model: "gemini-2.5-pro",
          uncachedInputTokens: 100,
          cachedInputTokens: 50,
          cacheCreationTokens: 25,
          outputTokens: 75,
          reasoningTokens: 10,
          costUsd: 0.02,
          recordedAt: "2026-08-02T11:00:00.000Z",
        });
        assert.isTrue(insertedGrandchild);

        // Turn with no direct or inherited pairingLinkId is skipped.
        const skippedOrphan = yield* repo.recordTurnUsage({
          id: "turn-orphan",
          threadId: "thread-owner",
          turnId: "turn-orphan",
          parentTurnId: "missing-parent",
          provider: "claude",
          model: "claude-sonnet-4-5",
          uncachedInputTokens: 999,
          cachedInputTokens: 0,
          outputTokens: 999,
          recordedAt: "2026-08-02T11:30:00.000Z",
        });
        assert.isFalse(skippedOrphan);

        // Revoked and expired links with usage inside today's window.
        yield* repo.recordTurnUsage({
          id: "turn-b1",
          pairingLinkId: "link-revoked",
          provider: "claude",
          model: "claude-sonnet-4-5",
          uncachedInputTokens: 500,
          cachedInputTokens: 100,
          cacheCreationTokens: 40,
          outputTokens: 200,
          reasoningTokens: 30,
          costUsd: 0.12,
          recordedAt: "2026-08-02T08:00:00Z",
        });
        yield* repo.recordTurnUsage({
          id: "turn-c1",
          pairingLinkId: "link-expired",
          provider: "codex",
          model: "gpt-5",
          uncachedInputTokens: 250,
          cachedInputTokens: 150,
          cacheCreationTokens: 10,
          outputTokens: 90,
          reasoningTokens: 20,
          costUsd: 0.04,
          recordedAt: "2026-08-02T07:00:00Z",
        });

        // Turns strictly outside [2026-08-02T00:00:00.000Z, 2026-08-02T23:59:59.999Z].
        yield* repo.recordTurnUsage({
          id: "turn-a-yesterday",
          pairingLinkId: "link-active",
          provider: "antigravity",
          model: "gemini-2.5-pro",
          uncachedInputTokens: 5000,
          cachedInputTokens: 5000,
          cacheCreationTokens: 500,
          outputTokens: 2000,
          reasoningTokens: 500,
          costUsd: 1.5,
          recordedAt: "2026-08-01T23:59:59.999Z",
        });
        yield* repo.recordTurnUsage({
          id: "turn-a-tomorrow",
          pairingLinkId: "link-active",
          provider: "antigravity",
          model: "gemini-2.5-pro",
          uncachedInputTokens: 7000,
          cachedInputTokens: 0,
          outputTokens: 3000,
          costUsd: 2.0,
          recordedAt: "2026-08-03T00:00:00.000Z",
        });

        const entries = yield* repo.queryWindowSummary({
          sinceIso: "2026-08-02T00:00:00.000Z",
          untilIso: "2026-08-02T23:59:59.999Z",
          nowIso: "2026-08-02T15:00:00.000Z",
        });

        assert.strictEqual(entries.length, 3);
        assert.deepStrictEqual(
          entries.map((entry) => entry.pairingLinkId),
          ["link-active", "link-revoked", "link-expired"],
        );

        const active = entries[0]!;
        assert.strictEqual(active.label, "Alice");
        assert.strictEqual(active.status, "active");
        assert.strictEqual(active.turns, 3);
        assert.deepStrictEqual(active.totals, {
          uncachedInputTokens: 1600,
          cachedInputTokens: 1050,
          cacheCreationTokens: 225,
          outputTokens: 675,
          reasoningTokens: 170,
        });
        assert.closeTo(active.costUsd, 0.32, 1e-12);
        assert.strictEqual(active.lastActiveAt, "2026-08-02T11:00:00.000Z");
        assert.deepStrictEqual(active.models, [
          {
            provider: "antigravity",
            model: "gemini-2.5-pro",
            totals: {
              uncachedInputTokens: 1300,
              cachedInputTokens: 850,
              cacheCreationTokens: 175,
              outputTokens: 525,
              reasoningTokens: 130,
            },
            costUsd: 0.27,
            turns: 2,
          },
          {
            provider: "antigravity",
            model: "gemini-2.5-flash",
            totals: {
              uncachedInputTokens: 300,
              cachedInputTokens: 200,
              cacheCreationTokens: 50,
              outputTokens: 150,
              reasoningTokens: 40,
            },
            costUsd: 0.05,
            turns: 1,
          },
        ]);

        const revoked = entries[1]!;
        assert.strictEqual(revoked.label, "Bob (Revoked)");
        assert.strictEqual(revoked.status, "revoked");
        assert.strictEqual(revoked.turns, 1);
        assert.deepStrictEqual(revoked.totals, {
          uncachedInputTokens: 500,
          cachedInputTokens: 100,
          cacheCreationTokens: 40,
          outputTokens: 200,
          reasoningTokens: 30,
        });
        assert.strictEqual(revoked.costUsd, 0.12);

        const expired = entries[2]!;
        assert.strictEqual(expired.label, "Carol (Expired)");
        assert.strictEqual(expired.status, "expired");
        assert.strictEqual(expired.turns, 1);
        assert.deepStrictEqual(expired.totals, {
          uncachedInputTokens: 250,
          cachedInputTokens: 150,
          cacheCreationTokens: 10,
          outputTokens: 90,
          reasoningTokens: 20,
        });
        assert.strictEqual(expired.costUsd, 0.04);

        // Querying yesterday returns only link-active's yesterday turn.
        const yesterday = yield* repo.queryWindowSummary({
          sinceIso: "2026-08-01T00:00:00.000Z",
          untilIso: "2026-08-01T23:59:59.999Z",
          nowIso: "2026-08-02T15:00:00.000Z",
        });
        assert.strictEqual(yesterday.length, 1);
        assert.strictEqual(yesterday[0]?.pairingLinkId, "link-active");
        assert.strictEqual(yesterday[0]?.turns, 1);
        assert.strictEqual(yesterday[0]?.totals.uncachedInputTokens, 5000);
      }).pipe(Effect.provide(repoLayer)),
  );

  it.effect(
    "reads stopped sandbox SQLite read-only, uses live bridge when running, and falls back cleanly on missing or legacy databases",
    () =>
      Effect.gen(function* () {
        const tempRoot = yield* Effect.promise(() =>
          NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "shared-link-usage-test-")),
        );
        yield* Effect.addFinalizer(() =>
          Effect.promise(() => NodeFSP.rm(tempRoot, { recursive: true, force: true })),
        );

        const stateDir = NodePath.join(tempRoot, "userdata");
        const hostDbPath = NodePath.join(stateDir, "statev2.sqlite");
        const stoppedSandboxDb = NodePath.join(
          stateDir,
          "sandboxes",
          "sb-stopped",
          "userdata",
          "statev2.sqlite",
        );
        const legacySandboxDb = NodePath.join(
          stateDir,
          "sandboxes",
          "sb-legacy",
          "userdata",
          "statev2.sqlite",
        );
        yield* Effect.promise(() =>
          Promise.all([
            NodeFSP.mkdir(NodePath.dirname(stoppedSandboxDb), { recursive: true }),
            NodeFSP.mkdir(NodePath.dirname(legacySandboxDb), { recursive: true }),
          ]),
        );

        // Migrate and seed stopped sandbox database.
        yield* Effect.gen(function* () {
          yield* runMigrations();
          const repo = yield* SharedLinkTokenUsage.SharedLinkTokenUsageRepository;
          yield* seedLink({
            id: "sb-link-1",
            label: "Contractor",
            expiresAt: "2026-08-10T00:00:00.000Z",
          });
          yield* repo.recordTurnUsage({
            id: "sb-turn-1",
            pairingLinkId: "sb-link-1",
            provider: "antigravity",
            model: "gemini-2.5-pro",
            uncachedInputTokens: 400,
            cachedInputTokens: 100,
            cacheCreationTokens: 20,
            outputTokens: 180,
            reasoningTokens: 50,
            costUsd: 0.08,
            recordedAt: "2026-08-02T10:00:00Z",
          });
          // Strictly after untilIso "2026-08-02T10:00:00Z" (regression test for `.500Z` vs `Z`).
          yield* repo.recordTurnUsage({
            id: "sb-turn-after",
            pairingLinkId: "sb-link-1",
            provider: "antigravity",
            model: "gemini-2.5-pro",
            uncachedInputTokens: 900,
            cachedInputTokens: 0,
            outputTokens: 300,
            costUsd: 0.5,
            recordedAt: "2026-08-02T10:00:00.500Z",
          });
        }).pipe(
          Effect.provide(
            SharedLinkTokenUsage.layer.pipe(
              Layer.provideMerge(NodeSqliteClient.layer({ filename: stoppedSandboxDb })),
            ),
          ),
        );

        // Legacy DB without shared_link_token_usage table.
        const legacy = new NodeSqlite.DatabaseSync(legacySandboxDb);
        try {
          legacy.exec("CREATE TABLE dummy (id TEXT PRIMARY KEY)");
        } finally {
          legacy.close();
        }

        const liveEntry = {
          pairingLinkId: "live-link-1",
          label: "Live Reviewer",
          sandboxId: SandboxId.make("sb-running"),
          sandboxName: "Running Sandbox",
          status: "active" as const,
          totals: {
            uncachedInputTokens: 10,
            cachedInputTokens: 20,
            cacheCreationTokens: 0,
            outputTokens: 30,
            reasoningTokens: 5,
          },
          costUsd: 0.01,
          turns: 1,
          models: [
            {
              provider: "antigravity" as const,
              model: "gemini-2.5-flash",
              totals: {
                uncachedInputTokens: 10,
                cachedInputTokens: 20,
                cacheCreationTokens: 0,
                outputTokens: 30,
                reasoningTokens: 5,
              },
              costUsd: 0.01,
              turns: 1,
            },
          ],
          lastActiveAt: "2026-08-02T10:00:00.000Z",
        };

        const entries = yield* readSandboxSharedLinkUsage({
          sandboxes: [
            {
              sandboxId: SandboxId.make("sb-stopped"),
              sandboxName: "Stopped Sandbox",
              status: "stopped",
              dbPath: stoppedSandboxDb,
            },
            {
              sandboxId: SandboxId.make("sb-running"),
              sandboxName: "Running Sandbox",
              status: "running",
              dbPath: NodePath.join(tempRoot, "missing.sqlite"),
              readLive: () => Effect.succeed([liveEntry]),
            },
            {
              sandboxId: SandboxId.make("sb-fallback"),
              sandboxName: "Fallback Sandbox",
              status: "running",
              dbPath: stoppedSandboxDb,
              readLive: () =>
                Effect.fail(
                  new SandboxError({
                    reason: "admin_bridge_failed",
                    detail: "bridge unavailable",
                  }),
                ),
            },
            {
              sandboxId: SandboxId.make("sb-legacy"),
              sandboxName: "Legacy Sandbox",
              status: "stopped",
              dbPath: legacySandboxDb,
            },
            {
              sandboxId: SandboxId.make("sb-missing"),
              sandboxName: "Missing Sandbox",
              status: "missing",
              dbPath: NodePath.join(tempRoot, "does-not-exist.sqlite"),
            },
          ],
          sinceIso: "2026-08-02T00:00:00.000Z",
          untilIso: "2026-08-02T10:00:00Z",
          nowIso: "2026-08-02T12:00:00.000Z",
        });

        assert.strictEqual(entries.length, 3);
        const stopped = entries.find((entry) => entry.sandboxId === "sb-stopped");
        assert.isDefined(stopped);
        assert.strictEqual(stopped?.sandboxName, "Stopped Sandbox");
        assert.strictEqual(stopped?.label, "Contractor");
        assert.strictEqual(stopped?.turns, 1);
        assert.strictEqual(stopped?.totals.uncachedInputTokens, 400);

        const running = entries.find((entry) => entry.sandboxId === "sb-running");
        assert.deepStrictEqual(running, liveEntry);

        const fallback = entries.find((entry) => entry.sandboxId === "sb-fallback");
        assert.isDefined(fallback);
        assert.strictEqual(fallback?.sandboxName, "Fallback Sandbox");
        assert.strictEqual(fallback?.turns, 1);

        const discovered = discoverSandboxSharedLinkSources(stateDir, hostDbPath);
        assert.isTrue(discovered.some((source) => source.dbPath === hostDbPath));
        assert.isTrue(discovered.some((source) => source.sandboxId === "sb-stopped"));

        // Non-UTC day window bounds respect local midnight.
        const nyBounds = resolveSharedLinkWindowBounds({
          timeZone: "America/New_York",
          sinceDay: UsageDay.make("2026-08-02"),
          untilDay: UsageDay.make("2026-08-02"),
        });
        assert.strictEqual(nyBounds.sinceIso, "2026-08-02T04:00:00.000Z");
        assert.strictEqual(nyBounds.untilIso, "2026-08-03T03:59:59.999Z");

        const hourlyBounds = resolveSharedLinkWindowBounds({
          timeZone: "UTC",
          sinceDay: UsageDay.make("2026-08-02"),
          untilDay: UsageDay.make("2026-08-02"),
          resolution: "hour",
          sinceTime: "2026-08-02T09:00:00.000Z",
          untilTime: "2026-08-02T11:00:00.000Z",
        });
        assert.strictEqual(hourlyBounds.sinceIso, "2026-08-02T09:00:00.000Z");
        assert.strictEqual(hourlyBounds.untilIso, "2026-08-02T10:59:59.999Z");

        // Interrupted readLive propagates interruption instead of falling back to SQLite.
        const interruptedExit = yield* Effect.exit(
          readSandboxSharedLinkUsage({
            sandboxes: [
              {
                sandboxId: SandboxId.make("sb-interrupted"),
                sandboxName: "Interrupted Sandbox",
                status: "running",
                dbPath: stoppedSandboxDb,
                readLive: () => Effect.interrupt,
              },
            ],
            sinceIso: "2026-08-02T00:00:00.000Z",
            untilIso: "2026-08-02T23:59:59.999Z",
            nowIso: "2026-08-02T12:00:00.000Z",
          }),
        );
        assert.isTrue(Exit.isFailure(interruptedExit));
        if (Exit.isFailure(interruptedExit)) {
          assert.isTrue(Cause.hasInterruptsOnly(interruptedExit.cause));
        }
      }).pipe(Effect.scoped),
  );

  it.effect("uses partial index for turn_id parent inheritance when id differs from turn_id", () =>
    Effect.gen(function* () {
      const repo = yield* SharedLinkTokenUsage.SharedLinkTokenUsageRepository;
      const sql = yield* SqlClient.SqlClient;

      yield* repo.recordTurnUsage({
        id: "row-parent-1",
        pairingLinkId: "link-indexed",
        turnId: "logical-turn-1",
        provider: "antigravity",
        model: "gemini-2.5-pro",
        uncachedInputTokens: 100,
        cachedInputTokens: 0,
        outputTokens: 50,
        recordedAt: "2026-08-02T09:00:00.000Z",
      });
      const inherited = yield* repo.recordTurnUsage({
        id: "row-child-1",
        parentTurnId: "logical-turn-1",
        provider: "antigravity",
        model: "gemini-2.5-flash",
        uncachedInputTokens: 20,
        cachedInputTokens: 0,
        outputTokens: 10,
        recordedAt: "2026-08-02T09:05:00.000Z",
      });
      assert.isTrue(inherited);

      const entries = yield* repo.queryWindowSummary({
        sinceIso: "2026-08-02T00:00:00.000Z",
        untilIso: "2026-08-02T23:59:59.999Z",
        nowIso: "2026-08-02T12:00:00.000Z",
      });
      assert.strictEqual(entries.length, 1);
      assert.strictEqual(entries[0]?.pairingLinkId, "link-indexed");
      assert.strictEqual(entries[0]?.turns, 2);

      const planRows = yield* sql<{ readonly detail: string }>`
        EXPLAIN QUERY PLAN
        SELECT pairing_link_id AS "pairingLinkId"
        FROM shared_link_token_usage
        WHERE turn_id = 'logical-turn-1'
        ORDER BY recorded_at DESC
        LIMIT 1
      `;
      const plan = planRows.map((row) => row.detail).join("\n");
      assert.include(plan, "shared_link_token_usage_turn_id_idx");
    }).pipe(Effect.provide(repoLayer)),
  );
});
