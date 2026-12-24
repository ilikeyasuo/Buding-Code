import * as NodeSqlite from "node:sqlite";

import { describe, expect, it } from "@effect/vitest";
import { openbotWrappedDayCount, openbotWrappedWeekCount } from "@t3tools/contracts/openbotWrapped";
import type { OpenBotDatabase } from "@t3tools/openbot-vendor";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";

import {
  type BotWrappedDeps,
  computeAgentAnalytics,
  computeHostAnalytics,
  computeMemberMessageStats,
  computeWrappedSummary,
} from "./BotWrapped.ts";
import { recordSkillLoad } from "./SkillLoads.ts";

const makeT3Schema = Effect.fn("BotWrappedTest.makeT3Schema")(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE orchestration_v2_projection_threads (
      thread_id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      title TEXT NOT NULL,
      default_provider TEXT NOT NULL,
      runtime_mode TEXT NOT NULL,
      interaction_mode TEXT NOT NULL,
      active_provider_thread_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      archived_at TEXT,
      deleted_at TEXT,
      payload_json TEXT NOT NULL
    )
  `;
  yield* sql`
    CREATE TABLE orchestration_v2_projection_messages (
      message_id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL,
      run_id TEXT,
      node_id TEXT,
      role TEXT NOT NULL,
      streaming INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      payload_json TEXT NOT NULL
    )
  `;
  yield* sql`
    CREATE TABLE orchestration_v2_projection_provider_turns (
      provider_turn_id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL,
      provider_thread_id TEXT NOT NULL,
      node_id TEXT NOT NULL,
      run_attempt_id TEXT,
      ordinal INTEGER NOT NULL,
      status TEXT NOT NULL,
      started_at TEXT,
      completed_at TEXT,
      payload_json TEXT NOT NULL
    )
  `;
  return sql;
});

function makeOpenBotMemoryDb(): OpenBotDatabase["connection"] {
  const db = new NodeSqlite.DatabaseSync(":memory:");
  db.exec(`
    CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL);
    INSERT INTO schema_migrations (version, applied_at) VALUES (15, '2026-01-01T00:00:00.000Z');
    CREATE TABLE agent_usage_records (
      agent_id TEXT NOT NULL,
      record_id TEXT NOT NULL,
      session_id TEXT NOT NULL,
      turn_id TEXT NOT NULL,
      provider TEXT NOT NULL,
      model TEXT NOT NULL,
      occurred_at TEXT NOT NULL,
      tokens_json TEXT NOT NULL,
      estimated_cost_usd REAL,
      rate_basis TEXT,
      recorded_at TEXT NOT NULL,
      PRIMARY KEY(agent_id, record_id)
    );
    CREATE TABLE agent_usage_activity (
      agent_id TEXT NOT NULL,
      activity_id TEXT NOT NULL,
      session_id TEXT NOT NULL,
      turn_id TEXT NOT NULL,
      provider TEXT NOT NULL,
      model TEXT NOT NULL,
      kind TEXT NOT NULL,
      occurred_at TEXT NOT NULL,
      PRIMARY KEY(agent_id, activity_id)
    );
    CREATE TABLE agent_usage_skill_loads (
      agent_id TEXT NOT NULL,
      load_id TEXT NOT NULL,
      session_id TEXT NOT NULL,
      turn_id TEXT NOT NULL,
      provider TEXT NOT NULL,
      model TEXT NOT NULL,
      skill TEXT NOT NULL,
      tokens INTEGER,
      estimated_cost_usd REAL,
      occurred_at TEXT NOT NULL,
      PRIMARY KEY(agent_id, load_id)
    );
    CREATE TABLE projection_channel_messages (
      channel_id TEXT NOT NULL,
      message_id TEXT NOT NULL,
      sequence INTEGER NOT NULL,
      message_json TEXT NOT NULL,
      PRIMARY KEY (channel_id, message_id)
    );
    CREATE TABLE projection_thread_messages (
      thread_id TEXT NOT NULL,
      message_id TEXT NOT NULL,
      author TEXT NOT NULL,
      item_type TEXT,
      created_at TEXT NOT NULL,
      turn_id TEXT,
      message_json TEXT NOT NULL,
      PRIMARY KEY (thread_id, message_id)
    );
    CREATE TABLE projection_channel_contexts (thread_id TEXT PRIMARY KEY);
    CREATE TABLE projection_messaging_threads (thread_id TEXT PRIMARY KEY);
  `);
  return db as unknown as OpenBotDatabase["connection"];
}

describe("BotWrapped", () => {
  it.effect(
    "computes full-year wrapped summary with ServerRecap series while preserving legacy fields",
    () =>
      Effect.gen(function* () {
        const sql = yield* makeT3Schema();
        const openbotDb = makeOpenBotMemoryDb();

        yield* sql`
          INSERT INTO orchestration_v2_projection_threads VALUES
            ('th-1', 'proj-alpha', 'Alpha chat', 'claudeAgent', 'full-access', 'default', NULL, '2026-03-10T09:00:00.000Z', '2026-03-10T09:05:00.000Z', NULL, NULL, '{"modelSelection":{"provider":"anthropic","model":"claude-sonnet-4-5"}}'),
            ('th-hidden', 'proj-hidden', 'Secret chat', 'claudeAgent', 'full-access', 'default', NULL, '2026-03-10T10:00:00.000Z', '2026-03-10T10:05:00.000Z', NULL, NULL, '{"modelSelection":{"provider":"anthropic","model":"claude-sonnet-4-5"}}')
        `;
        yield* sql`
          INSERT INTO orchestration_v2_projection_messages VALUES
            ('m-1', 'th-1', 'r-1', 'n-1', 'user', 0, '2026-03-10T09:00:00.000Z', '2026-03-10T09:00:00.000Z', '{"text":"Hello morning world!"}'),
            ('m-2', 'th-1', 'r-1', 'n-1', 'assistant', 0, '2026-03-10T09:01:00.000Z', '2026-03-10T09:01:00.000Z', '{"text":"Good morning, here is your answer."}'),
            ('m-3', 'th-1', 'r-2', 'n-2', 'user', 0, '2026-03-11T23:15:00.000Z', '2026-03-11T23:15:00.000Z', '{"text":"Late night check"}'),
            ('m-hidden', 'th-hidden', 'r-h', 'n-h', 'user', 0, '2026-03-10T10:00:00.000Z', '2026-03-10T10:00:00.000Z', '{"text":"Hidden message"}')
        `;
        yield* sql`
          INSERT INTO orchestration_v2_projection_provider_turns VALUES
            ('pt-1', 'th-1', 'pth-1', 'n-1', 'ra-1', 1, 'completed', '2026-03-10T09:00:00.000Z', '2026-03-10T09:01:00.000Z', '{"model":"claude-sonnet-4-5","turnTokenUsage":{"inputTokens":1200,"cachedInputTokens":200,"outputTokens":300}}')
        `;

        openbotDb
          .prepare(
            `INSERT INTO projection_channel_messages (channel_id, message_id, sequence, message_json) VALUES (?, ?, ?, ?)`,
          )
          .run(
            "ch-1",
            "cm-1",
            1,
            JSON.stringify({
              author: { kind: "member", id: "viewer-1" },
              message: { createdAt: "2026-03-10T15:00:00.000Z", itemType: null },
            }),
          );

        const deps: BotWrappedDeps = {
          sqlClientOpt: Option.some(sql),
          openbotDb,
          viewer: { id: "viewer-1", admin: false },
          hiddenAgents: new Set(["bot-hidden"]),
          bots: [
            {
              id: "bot-alpha",
              projectId: "proj-alpha",
              name: "Alpha",
              title: "Researcher",
              avatarUrl: null,
              avatarHue: null,
            },
            {
              id: "bot-hidden",
              projectId: "proj-hidden",
              name: "Hidden",
              title: "Secret",
              avatarUrl: null,
              avatarHue: null,
            },
          ],
          channels: [{ id: "ch-1", archived: false, members: [{ agentId: "bot-alpha" }] }],
          listAgentRoutines: (botId) =>
            botId === "bot-alpha" ? [{ id: "rt-1", name: "Morning Brief" }] : [],
          listAgentRoutineRuns: (_botId, routineId) =>
            routineId === "rt-1"
              ? [
                  {
                    kind: "scheduled",
                    status: "succeeded",
                    createdAt: "2026-03-10T08:00:00.000Z",
                    scheduledFor: "2026-03-10T08:00:00.000Z",
                  },
                  {
                    kind: "manual",
                    status: "succeeded",
                    createdAt: "2026-03-10T14:00:00.000Z",
                  },
                ]
              : [],
          listChannelRoutines: () => [],
          listChannelRoutineRuns: () => [],
          nowMs: Date.parse("2026-03-15T12:00:00.000Z"),
        };

        const summary = yield* computeWrappedSummary(deps, { year: 2026, timeZone: "UTC" });

        // Legacy fields preserved
        expect(summary.year).toBe(2026);
        expect(summary.totalThreads).toBe(1);
        expect(summary.totalBots).toBe(1);
        expect(summary.totalUserMessages).toBe(2);
        expect(summary.totalAssistantMessages).toBe(1);
        expect(summary.calendar42Days).toHaveLength(42);
        expect(summary.routineCount).toBe(1);
        expect(summary.routineRuns).toBe(2);
        expect(summary.scheduledRoutineRuns).toBe(1);

        // Full-year ServerRecap fields
        const expectedDays = openbotWrappedDayCount("2026-01-01", "2026-03-15");
        const expectedWeeks = openbotWrappedWeekCount("2026-01-01", "2026-03-15");
        expect(summary.start).toBe("2026-01-01");
        expect(summary.end).toBe("2026-03-15");
        expect(summary.daily).toHaveLength(expectedDays);
        expect(summary.userDaily).toHaveLength(expectedDays);
        expect(summary.hourly).toHaveLength(24);
        expect(summary.dayparts?.morning).toHaveLength(expectedWeeks);
        expect(summary.dayparts?.afternoon).toHaveLength(expectedWeeks);
        expect(summary.dayparts?.evening).toHaveLength(expectedWeeks);
        expect(summary.dayparts?.night).toHaveLength(expectedWeeks);

        // User messages: 09:00 (morning), 15:00 channel (afternoon), 23:15 (night)
        expect(summary.hourly?.[9]).toBe(1);
        expect(summary.hourly?.[15]).toBe(1);
        expect(summary.hourly?.[23]).toBe(1);
        expect(summary.dayparts?.morning.reduce((a, b) => a + b, 0)).toBe(1);
        expect(summary.dayparts?.afternoon.reduce((a, b) => a + b, 0)).toBe(1);
        expect(summary.dayparts?.night.reduce((a, b) => a + b, 0)).toBe(1);

        // Agents, models, tokens, routines
        expect(summary.activeAgents).toBe(1);
        expect(summary.agents).toHaveLength(1);
        expect(summary.agents?.[0]).toMatchObject({
          id: "bot-alpha",
          name: "Alpha",
          turns: 1,
        });
        expect(summary.agents?.[0]?.weekly).toHaveLength(expectedWeeks);

        expect(summary.tokens).toBe(1500);
        expect(summary.outputTokens).toBe(300);
        expect(summary.models?.[0]).toMatchObject({
          id: "claude-sonnet-4-5",
          turns: 1,
          tokens: 1500,
          outputTokens: 300,
        });
        expect(summary.otherRuns).toBe(1);
        expect(summary.routines).toHaveLength(1);
        expect(summary.routines?.[0]).toMatchObject({
          id: "rt-1",
          name: "Morning Brief",
          scheduledRuns: 1,
        });
        expect(summary.routines?.[0]?.hourly[8]).toBe(1);
        expect(summary.routines?.[0]?.weekly).toHaveLength(expectedWeeks);
      }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("computes host analytics, per-agent analytics, and member message stats", () =>
    Effect.gen(function* () {
      const sql = yield* makeT3Schema();
      const openbotDb = makeOpenBotMemoryDb();

      yield* sql`
        INSERT INTO orchestration_v2_projection_threads VALUES
          ('th-a', 'proj-a', 'Bot A thread', 'claudeAgent', 'full-access', 'default', NULL, '2026-04-01T10:00:00.000Z', '2026-04-01T10:10:00.000Z', NULL, NULL, '{"modelSelection":{"provider":"anthropic","model":"claude-sonnet-4-5"}}'),
          ('th-b', 'proj-b', 'Bot B thread', 'codex', 'full-access', 'default', NULL, '2026-04-02T11:00:00.000Z', '2026-04-02T11:10:00.000Z', NULL, NULL, '{"modelSelection":{"provider":"openai","model":"unknown-custom-model"}}')
      `;
      yield* sql`
        INSERT INTO orchestration_v2_projection_provider_turns VALUES
          ('pt-a1', 'th-a', 'pth-a', 'n-1', 'ra-1', 1, 'completed', '2026-04-01T10:00:00.000Z', '2026-04-01T10:05:00.000Z', '{"model":"claude-sonnet-4-5","turnTokenUsage":{"inputTokens":2000,"cachedInputTokens":500,"cacheCreationTokens":100,"outputTokens":400}}'),
          ('pt-b1', 'th-b', 'pth-b', 'n-2', 'ra-2', 1, 'completed', '2026-04-02T11:00:00.000Z', '2026-04-02T11:05:00.000Z', '{"model":"unknown-custom-model","turnTokenUsage":{"inputTokens":1000,"outputTokens":200}}')
      `;
      yield* sql`
        INSERT INTO orchestration_v2_projection_messages VALUES
          ('ma-1', 'th-a', 'r-a1', 'n-1', 'user', 0, '2026-04-01T10:00:00.000Z', '2026-04-01T10:00:00.000Z', '{"text":"hi"}'),
          ('ma-2', 'th-a', 'r-a1', 'n-1', 'assistant', 0, '2026-04-01T10:05:00.000Z', '2026-04-01T10:05:00.000Z', '{"text":"hello"}'),
          ('mb-1', 'th-b', 'r-b1', 'n-2', 'user', 0, '2026-04-02T11:00:00.000Z', '2026-04-02T11:00:00.000Z', '{"text":"test"}')
      `;

      openbotDb
        .prepare(
          `INSERT INTO agent_usage_skill_loads (agent_id, load_id, session_id, turn_id, provider, model, skill, tokens, estimated_cost_usd, occurred_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          "bot-a",
          "load-1",
          "th-a",
          "pt-a1",
          "anthropic",
          "claude-sonnet-4-5",
          "tdd",
          500,
          0.0015,
          "2026-04-01T10:01:00.000Z",
        );

      openbotDb
        .prepare(
          `INSERT INTO projection_channel_messages (channel_id, message_id, sequence, message_json) VALUES (?, ?, ?, ?)`,
        )
        .run(
          "ch-1",
          "cm-stats-1",
          1,
          JSON.stringify({
            author: { kind: "member", id: "viewer-1" },
            message: { createdAt: "2026-03-25T08:00:00.000Z", itemType: null },
          }),
        );

      const deps: BotWrappedDeps = {
        sqlClientOpt: Option.some(sql),
        openbotDb,
        viewer: { id: "viewer-1", admin: true },
        hiddenAgents: new Set(["bot-secret"]),
        bots: [
          {
            id: "bot-a",
            projectId: "proj-a",
            name: "Bot A",
            title: "Engineer",
            avatarUrl: null,
            avatarHue: null,
          },
          {
            id: "bot-b",
            projectId: "proj-b",
            name: "Bot B",
            title: "Reviewer",
            avatarUrl: null,
            avatarHue: null,
          },
        ],
        channels: [{ id: "ch-1", archived: false, members: [{ agentId: "bot-a" }] }],
        listAgentRoutines: () => [],
        listAgentRoutineRuns: () => [],
        listChannelRoutines: () => [],
        listChannelRoutineRuns: () => [],
        nowMs: Date.parse("2026-04-03T12:00:00.000Z"),
      };

      const host = yield* computeHostAnalytics(deps, {
        startDate: "2026-04-01",
        endDate: "2026-04-03",
        timeZone: "UTC",
      });

      expect(host.collectionStartedAt).toBe("2026-01-01T00:00:00.000Z");
      expect(host.daily).toHaveLength(3);
      expect(host.totals.processedTokens).toBe(3600);
      expect(host.totals.uncachedInput).toBe(2400);
      expect(host.totals.cachedInput).toBe(500);
      expect(host.totals.cacheCreation).toBe(100);
      expect(host.totals.output).toBe(600);
      expect(host.totals.turns).toBe(2);
      expect(host.totals.sessions).toBe(2);
      expect(host.totals.userMessages).toBe(2);
      expect(host.totals.assistantMessages).toBe(1);
      expect(host.totals.unpricedRecords).toBe(1);
      expect(host.totals.estimatedCostUsd).not.toBeNull();
      expect(host.agents).toHaveLength(2);
      expect(host.agents[0]?.agentId).toBe("bot-a");
      expect(host.providerDaily).toHaveLength(2);
      expect(host.skills).toEqual([
        {
          skill: "tdd",
          loads: 1,
          tokens: 500,
          estimatedCostUsd: 0.0015,
          agents: 1,
          share: 1,
        },
      ]);

      const agentReport = yield* computeAgentAnalytics(deps, {
        agentId: "bot-a",
        startDate: "2026-04-01",
        endDate: "2026-04-03",
        timeZone: "UTC",
      });
      expect(agentReport.agentId).toBe("bot-a");
      expect(agentReport.totals.processedTokens).toBe(2400);
      expect(agentReport.totals.unpricedRecords).toBe(0);
      expect(agentReport.models).toHaveLength(1);
      expect(agentReport.models[0]?.share).toBe(1);

      const restrictedError = yield* computeAgentAnalytics(deps, {
        agentId: "bot-secret",
        startDate: "2026-04-01",
        endDate: "2026-04-03",
        timeZone: "UTC",
      }).pipe(Effect.flip);
      expect(restrictedError.reason).toBe("refused");

      const invalidRangeError = yield* computeHostAnalytics(deps, {
        startDate: "2026-04-10",
        endDate: "2026-04-01",
        timeZone: "UTC",
      }).pipe(Effect.flip);
      expect(invalidRangeError.reason).toBe("refused");

      const stats = yield* computeMemberMessageStats(deps);
      expect(stats).toEqual({
        firstSentAt: "2026-03-25T08:00:00.000Z",
        sentCount: 3,
      });

      const otherMemberStats = yield* computeMemberMessageStats(deps, {
        senderIds: ["someone-else"],
      });
      expect(otherMemberStats).toEqual({
        firstSentAt: null,
        sentCount: 0,
      });
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect(
    "surfaces skill loads recorded by SkillLoads.ts and t3_openbot_skill_loads without double counting",
    () =>
      Effect.gen(function* () {
        const sql = yield* makeT3Schema();
        const openbotDb = makeOpenBotMemoryDb();
        openbotDb.exec(`
          CREATE TABLE IF NOT EXISTS t3_openbot_skill_loads (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            agent_id TEXT NOT NULL,
            thread_id TEXT,
            turn_id TEXT NOT NULL,
            skill_name TEXT NOT NULL,
            skill_path TEXT NOT NULL,
            tokens INTEGER NOT NULL,
            loaded_at TEXT NOT NULL
          );
        `);

        recordSkillLoad(openbotDb, {
          agentId: "bot-a",
          sessionId: "th-a",
          turnId: "turn-skill-1",
          itemId: "item-1",
          provider: "anthropic",
          model: "claude-sonnet-4-5",
          skill: "code-review",
          tokens: 400,
          estimatedCostUsd: 0.0012,
          occurredAt: "2026-04-02T09:00:00.000Z",
        });

        openbotDb
          .prepare(
            `INSERT INTO t3_openbot_skill_loads (agent_id, thread_id, turn_id, skill_name, skill_path, tokens, loaded_at)
             VALUES (?, ?, ?, ?, ?, ?, ?), (?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            "bot-a",
            "th-a",
            "turn-skill-1",
            "code-review",
            "/skills/code-review/SKILL.md",
            400,
            "2026-04-02T09:00:00.000Z",
            "bot-a",
            "th-a",
            "turn-skill-2",
            "t3-release",
            "/skills/t3-release/SKILL.md",
            600,
            "2026-04-02T10:00:00.000Z",
          );

        const deps: BotWrappedDeps = {
          sqlClientOpt: Option.some(sql),
          openbotDb,
          viewer: { id: "viewer-1", admin: true },
          hiddenAgents: new Set(),
          bots: [
            {
              id: "bot-a",
              projectId: "proj-a",
              name: "Bot A",
              title: "Engineer",
              avatarUrl: null,
              avatarHue: null,
            },
          ],
          channels: [],
          listAgentRoutines: () => [],
          listAgentRoutineRuns: () => [],
          listChannelRoutines: () => [],
          listChannelRoutineRuns: () => [],
          nowMs: Date.parse("2026-04-03T12:00:00.000Z"),
        };

        const host = yield* computeHostAnalytics(deps, {
          startDate: "2026-04-01",
          endDate: "2026-04-03",
          timeZone: "UTC",
        });
        expect(host.skills).toEqual([
          {
            skill: "t3-release",
            loads: 1,
            tokens: 600,
            estimatedCostUsd: null,
            agents: 1,
            share: 0.6,
          },
          {
            skill: "code-review",
            loads: 1,
            tokens: 400,
            estimatedCostUsd: 0.0012,
            agents: 1,
            share: 0.4,
          },
        ]);

        const agentHost = yield* computeHostAnalytics(deps, {
          agentId: "bot-a",
          startDate: "2026-04-01",
          endDate: "2026-04-03",
          timeZone: "UTC",
        });
        expect(agentHost.skills).toHaveLength(2);
        expect(agentHost.skills.map((s) => s.skill)).toEqual(["t3-release", "code-review"]);

        const agent = yield* computeAgentAnalytics(deps, {
          agentId: "bot-a",
          startDate: "2026-04-01",
          endDate: "2026-04-03",
          timeZone: "UTC",
        });
        expect(agent.agentId).toBe("bot-a");
      }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );
});
