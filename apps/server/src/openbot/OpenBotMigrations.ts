import type { OpenBotDatabase } from "@t3tools/openbot-vendor";
import * as DateTime from "effect/DateTime";

type OpenBotSqlConnection = OpenBotDatabase["connection"];

export interface OpenBotMigration {
  readonly version: number;
  readonly name: string;
  readonly up: (db: OpenBotSqlConnection) => void;
}

const MIGRATIONS: ReadonlyArray<OpenBotMigration> = [
  {
    version: 1,
    name: "0001_core_openbot_tables",
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS t3_channel_parallel_config (
          channel_id TEXT PRIMARY KEY,
          parallel_limit INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS t3_openbot_turn_costs (
          agent_id TEXT NOT NULL,
          turn_id TEXT NOT NULL,
          cost_usd REAL NOT NULL,
          recorded_at TEXT NOT NULL,
          PRIMARY KEY (agent_id, turn_id)
        );
        CREATE TABLE IF NOT EXISTS t3_openbot_mcp_senders (
          message_id TEXT PRIMARY KEY,
          sender_id TEXT NOT NULL,
          sender_name TEXT NOT NULL,
          created_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS t3_openbot_mcp_member_deliveries (
          member_id TEXT NOT NULL,
          delivery_id TEXT NOT NULL,
          created_at TEXT NOT NULL,
          PRIMARY KEY (member_id, delivery_id)
        );
        CREATE TABLE IF NOT EXISTS t3_openbot_agent_browser_profiles (
          agent_id TEXT PRIMARY KEY,
          kind TEXT NOT NULL,
          profile_id TEXT,
          updated_at TEXT NOT NULL
        );
      `);
    },
  },
  {
    version: 2,
    name: "0002_agent_memory_settings",
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS t3_openbot_agent_memory_settings (
          agent_id TEXT PRIMARY KEY,
          mode TEXT NOT NULL DEFAULT 'openbot',
          mcp_server_id TEXT,
          updated_at TEXT NOT NULL
        );
      `);
    },
  },
  {
    version: 3,
    name: "0003_messaging_pings",
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS t3_openbot_messaging_pings (
          id TEXT PRIMARY KEY,
          connection_id TEXT NOT NULL,
          chat_id TEXT NOT NULL,
          agent_id TEXT NOT NULL,
          target TEXT NOT NULL,
          message_id TEXT,
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_t3_openbot_messaging_pings_place
          ON t3_openbot_messaging_pings (connection_id, chat_id, created_at);
      `);
    },
  },
  {
    version: 4,
    name: "0004_agent_memory_local_hindsight",
    up: (db) => {
      const existing = new Set(
        (
          db.prepare("PRAGMA table_info(t3_openbot_agent_memory_settings)").all() as Array<{
            name?: unknown;
          }>
        )
          .map((col) => (typeof col.name === "string" ? col.name : ""))
          .filter(Boolean),
      );
      if (!existing.has("local_hindsight_url")) {
        db.exec("ALTER TABLE t3_openbot_agent_memory_settings ADD COLUMN local_hindsight_url TEXT");
      }
      if (!existing.has("bank_id")) {
        db.exec("ALTER TABLE t3_openbot_agent_memory_settings ADD COLUMN bank_id TEXT");
      }
      if (!existing.has("encrypted_api_key")) {
        db.exec("ALTER TABLE t3_openbot_agent_memory_settings ADD COLUMN encrypted_api_key TEXT");
      }
    },
  },
  {
    version: 5,
    name: "0005_consolidate_openbot_subsystem_tables",
    up: (db) => {
      const ensureColumn = (table: string, column: string, definition: string) => {
        const existing = db
          .prepare(`SELECT 1 FROM pragma_table_info('${table}') WHERE name = ?`)
          .get(column);
        if (!existing) {
          db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
        }
      };

      db.exec(`
        CREATE TABLE IF NOT EXISTS t3_bots (
          id TEXT PRIMARY KEY,
          bot_json TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS t3_bots_project
          ON t3_bots(json_extract(bot_json, '$.projectId'))
          WHERE json_extract(bot_json, '$.removedAt') IS NULL;
        CREATE INDEX IF NOT EXISTS t3_bots_removed_project
          ON t3_bots(json_extract(bot_json, '$.projectId'))
          WHERE json_extract(bot_json, '$.removedAt') IS NOT NULL;

        CREATE TABLE IF NOT EXISTS t3_thread_links (
          openbot_thread_id TEXT PRIMARY KEY,
          t3_thread_id TEXT NOT NULL,
          agent_id TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS t3_thread_links_t3 ON t3_thread_links(t3_thread_id);
        CREATE TABLE IF NOT EXISTS t3_retired_threads (
          openbot_thread_id TEXT NOT NULL,
          t3_thread_id TEXT NOT NULL,
          PRIMARY KEY (openbot_thread_id, t3_thread_id)
        );
        CREATE TABLE IF NOT EXISTS t3_thread_generations (
          openbot_thread_id TEXT PRIMARY KEY,
          generation INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS t3_openbot_agent_tasks (
          id TEXT PRIMARY KEY,
          agent_id TEXT NOT NULL,
          thread_id TEXT NOT NULL UNIQUE,
          origin TEXT NOT NULL,
          title TEXT NOT NULL,
          state TEXT NOT NULL,
          outcome TEXT,
          active_turn_id TEXT,
          progress TEXT,
          error TEXT,
          queued_count INTEGER NOT NULL DEFAULT 0,
          parent_thread_id TEXT,
          branched_from_message_id TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          closed_at TEXT
        );
        CREATE INDEX IF NOT EXISTS t3_openbot_agent_tasks_active_idx
          ON t3_openbot_agent_tasks(state, updated_at DESC, id DESC);
        CREATE INDEX IF NOT EXISTS t3_openbot_agent_tasks_agent_idx
          ON t3_openbot_agent_tasks(agent_id, state, updated_at DESC);
        CREATE INDEX IF NOT EXISTS t3_openbot_agent_tasks_archived_idx
          ON t3_openbot_agent_tasks(closed_at DESC, id DESC)
          WHERE state = 'closed';
        CREATE TABLE IF NOT EXISTS t3_openbot_agent_task_messages (
          id TEXT PRIMARY KEY,
          task_id TEXT NOT NULL REFERENCES t3_openbot_agent_tasks(id) ON DELETE CASCADE,
          thread_id TEXT NOT NULL,
          role TEXT NOT NULL,
          text TEXT NOT NULL,
          attachment_ids_json TEXT NOT NULL DEFAULT '[]',
          created_at TEXT NOT NULL,
          seq INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS t3_openbot_agent_task_messages_task_idx
          ON t3_openbot_agent_task_messages(task_id, seq ASC);
        CREATE INDEX IF NOT EXISTS t3_openbot_agent_task_messages_thread_idx
          ON t3_openbot_agent_task_messages(thread_id, seq ASC);
        CREATE TABLE IF NOT EXISTS t3_openbot_agent_task_reads (
          member_id TEXT NOT NULL,
          agent_id TEXT NOT NULL,
          task_id TEXT NOT NULL REFERENCES t3_openbot_agent_tasks(id) ON DELETE CASCADE,
          through_message_id TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          PRIMARY KEY(member_id, task_id)
        );
        CREATE INDEX IF NOT EXISTS t3_openbot_agent_task_reads_member_agent_idx
          ON t3_openbot_agent_task_reads(member_id, agent_id);
        CREATE TABLE IF NOT EXISTS t3_openbot_agent_task_held_requests (
          task_id TEXT NOT NULL REFERENCES t3_openbot_agent_tasks(id) ON DELETE CASCADE,
          agent_id TEXT NOT NULL,
          request_id TEXT NOT NULL,
          requester_agent_id TEXT NOT NULL,
          created_at TEXT NOT NULL,
          PRIMARY KEY(task_id, request_id)
        );
        CREATE TABLE IF NOT EXISTS t3_openbot_agent_task_idempotency (
          key TEXT PRIMARY KEY,
          task_id TEXT NOT NULL,
          created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS t3_openbot_idle_archive_policy (
          id INTEGER PRIMARY KEY CHECK(id = 1),
          enabled INTEGER NOT NULL DEFAULT 1,
          idle_after_days INTEGER NOT NULL DEFAULT 14,
          max_open_threads_per_agent INTEGER NOT NULL DEFAULT 50,
          check_interval_minutes INTEGER NOT NULL DEFAULT 60,
          last_sweep_at TEXT
        );
        CREATE TABLE IF NOT EXISTS t3_openbot_archived_thread_meta (
          task_id TEXT PRIMARY KEY,
          reason TEXT NOT NULL DEFAULT 'manual',
          archived_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS proactive_follow_ups (
          member_id TEXT PRIMARY KEY NOT NULL,
          state_json TEXT NOT NULL CHECK(json_valid(state_json)),
          next_due_at TEXT
        );
        CREATE TABLE IF NOT EXISTS proactive_assistance (
          member_id TEXT PRIMARY KEY NOT NULL,
          state_json TEXT NOT NULL CHECK(json_valid(state_json))
        );
        CREATE TABLE IF NOT EXISTS proactive_assistance_accounts (
          provider_key TEXT PRIMARY KEY NOT NULL,
          state_json TEXT NOT NULL CHECK(json_valid(state_json))
        );

        CREATE TABLE IF NOT EXISTS t3_openbot_browsing_steps (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          agent_id TEXT NOT NULL,
          at_ms INTEGER NOT NULL,
          kind TEXT NOT NULL,
          host TEXT NOT NULL,
          path TEXT NOT NULL,
          title TEXT,
          name TEXT,
          role TEXT
        );
        CREATE INDEX IF NOT EXISTS t3_openbot_browsing_steps_agent_at
          ON t3_openbot_browsing_steps(agent_id, at_ms DESC, id DESC);
        CREATE TABLE IF NOT EXISTS t3_bot_review_cursors (
          thread_id TEXT PRIMARY KEY,
          bot_id TEXT NOT NULL,
          last_run TEXT NOT NULL,
          reviewed_run TEXT,
          turns INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS t3_bot_message_marks (
          bot_id TEXT NOT NULL,
          thread_id TEXT NOT NULL,
          message_id TEXT NOT NULL,
          pinned_at TEXT,
          pinned_by TEXT,
          agent_pin INTEGER NOT NULL DEFAULT 0,
          emoji TEXT,
          agent_emoji TEXT,
          deleted_at TEXT,
          PRIMARY KEY(bot_id, thread_id, message_id)
        );
        CREATE INDEX IF NOT EXISTS t3_bot_pins
          ON t3_bot_message_marks(bot_id, pinned_at DESC)
          WHERE pinned_at IS NOT NULL;
        CREATE TABLE IF NOT EXISTS t3_openbot_dm_read_cursors (
          bot_id TEXT NOT NULL,
          thread_id TEXT NOT NULL,
          last_read_message_id TEXT NOT NULL,
          last_read_at TEXT NOT NULL,
          PRIMARY KEY(bot_id, thread_id)
        );

        CREATE TABLE IF NOT EXISTS t3_openbot_messaging_memories (
          memory_id TEXT PRIMARY KEY,
          connection_id TEXT NOT NULL,
          text TEXT NOT NULL,
          source_turn_id TEXT,
          command_id TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_t3_openbot_messaging_memories_conn
          ON t3_openbot_messaging_memories (connection_id, updated_at DESC, memory_id);

        CREATE TABLE IF NOT EXISTS t3_automation_bots (
          bot_id TEXT PRIMARY KEY REFERENCES t3_bots(id) ON DELETE CASCADE
        );
        CREATE TABLE IF NOT EXISTS t3_bot_chat_resets (
          thread_id TEXT PRIMARY KEY,
          bot_id TEXT NOT NULL REFERENCES t3_bots(id) ON DELETE CASCADE,
          after_run TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS t3_routine_answers (
          run_id TEXT NOT NULL REFERENCES projection_routine_runs(run_id) ON DELETE CASCADE,
          agent_id TEXT NOT NULL,
          turn_id TEXT NOT NULL,
          answer TEXT NOT NULL,
          PRIMARY KEY (agent_id, turn_id)
        );
        CREATE TABLE IF NOT EXISTS t3_routine_result_answers (
          run_id TEXT PRIMARY KEY,
          agent_id TEXT NOT NULL,
          turn_id TEXT,
          routine_id TEXT NOT NULL,
          routine_name TEXT NOT NULL,
          answer TEXT,
          quiet INTEGER NOT NULL DEFAULT 0,
          status TEXT NOT NULL DEFAULT 'completed',
          ended_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS t3_routine_result_answers_turn
          ON t3_routine_result_answers(agent_id, turn_id);
        CREATE TABLE IF NOT EXISTS t3_routine_result_turn_answers (
          agent_id TEXT NOT NULL,
          turn_id TEXT NOT NULL,
          run_id TEXT NOT NULL,
          answer TEXT,
          quiet INTEGER NOT NULL DEFAULT 0,
          ended_at TEXT NOT NULL,
          PRIMARY KEY (agent_id, turn_id)
        );
        CREATE TABLE IF NOT EXISTS t3_routine_wait_target (
          run_id TEXT PRIMARY KEY REFERENCES projection_routine_runs(run_id) ON DELETE CASCADE,
          wait_id TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS t3_routine_cards (
          thread_id TEXT NOT NULL,
          routine_id TEXT NOT NULL REFERENCES projection_agent_routines(routine_id) ON DELETE CASCADE,
          message_id TEXT NOT NULL,
          action TEXT NOT NULL CHECK (action IN ('created', 'updated')),
          PRIMARY KEY(thread_id, routine_id)
        );
        CREATE INDEX IF NOT EXISTS t3_routine_cards_by_routine ON t3_routine_cards(routine_id);

        CREATE TABLE IF NOT EXISTS t3_bot_skill_suggestions (
          id TEXT PRIMARY KEY,
          bot_id TEXT NOT NULL,
          thread_id TEXT NOT NULL,
          first_message TEXT NOT NULL,
          last_message TEXT NOT NULL,
          name TEXT NOT NULL,
          message TEXT NOT NULL,
          skill_id TEXT,
          revision INTEGER,
          pending INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS t3_bot_skill_history
          ON t3_bot_skill_suggestions(bot_id, pending);

        CREATE TABLE IF NOT EXISTS t3_bot_model_limits (
          instance_id TEXT NOT NULL,
          model TEXT NOT NULL,
          reset_at INTEGER NOT NULL,
          PRIMARY KEY(instance_id, model)
        );
        CREATE TABLE IF NOT EXISTS t3_openbot_usage_backup_state (
          bot_id TEXT PRIMARY KEY,
          backup_json TEXT NOT NULL,
          own_json TEXT NOT NULL,
          until_ms INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS t3_workflow_answers (
          step_id TEXT PRIMARY KEY REFERENCES workflow_steps(step_id) ON DELETE CASCADE,
          agent_id TEXT NOT NULL,
          turn_id TEXT NOT NULL,
          answer TEXT NOT NULL,
          UNIQUE(agent_id, turn_id)
        );
        CREATE TABLE IF NOT EXISTS t3_openbot_workflow_builder_messages (
          id TEXT PRIMARY KEY,
          workflow_id TEXT NOT NULL,
          role TEXT NOT NULL,
          text TEXT NOT NULL,
          applied_revision INTEGER,
          created_at TEXT NOT NULL,
          seq INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS t3_openbot_workflow_builder_messages_wf_idx
          ON t3_openbot_workflow_builder_messages(workflow_id, seq ASC);
        CREATE TABLE IF NOT EXISTS t3_openbot_workflow_message_queue (
          queue_id TEXT PRIMARY KEY,
          workflow_id TEXT NOT NULL,
          node_id TEXT NOT NULL,
          source TEXT NOT NULL,
          dedup_key TEXT NOT NULL,
          item TEXT NOT NULL,
          payload TEXT NOT NULL,
          received_at TEXT NOT NULL,
          UNIQUE(workflow_id, node_id, dedup_key)
        );
        CREATE INDEX IF NOT EXISTS t3_openbot_workflow_message_queue_wf_idx
          ON t3_openbot_workflow_message_queue(workflow_id, received_at ASC, queue_id ASC);
        CREATE TABLE IF NOT EXISTS t3_openbot_workflow_builder_sessions (
          workflow_id TEXT PRIMARY KEY,
          thread_id TEXT NOT NULL,
          provider TEXT,
          model TEXT,
          reasoning_effort TEXT,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS t3_openbot_im_status_posts (
          binding_key TEXT PRIMARY KEY,
          connection_id TEXT NOT NULL,
          message_id TEXT,
          stop_token TEXT,
          final_json TEXT,
          merged_ids_json TEXT,
          updated_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS t3_openbot_im_stop_tokens (
          token TEXT PRIMARY KEY,
          binding_key TEXT NOT NULL,
          requester_id TEXT,
          connection_id TEXT NOT NULL,
          created_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS t3_openbot_im_approvals (
          request_key TEXT PRIMARY KEY,
          kind TEXT NOT NULL,
          request_id TEXT NOT NULL,
          binding_key TEXT NOT NULL,
          connection_id TEXT NOT NULL,
          requester_id TEXT,
          prompt_message_id TEXT,
          prompt_text TEXT NOT NULL,
          accept_token TEXT NOT NULL,
          decline_token TEXT NOT NULL,
          created_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS t3_openbot_im_received_reactions (
          reaction_key TEXT PRIMARY KEY,
          connection_id TEXT NOT NULL,
          created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS t3_bot_unread (
          member_id TEXT NOT NULL,
          bot_id TEXT NOT NULL,
          thread_id TEXT NOT NULL,
          message_id TEXT NOT NULL,
          token TEXT NOT NULL,
          PRIMARY KEY(member_id, thread_id)
        );
        CREATE TABLE IF NOT EXISTS t3_channel_unread (
          member_id TEXT NOT NULL,
          channel_id TEXT NOT NULL,
          token TEXT NOT NULL,
          PRIMARY KEY(member_id, channel_id)
        );
        CREATE TABLE IF NOT EXISTS t3_channel_decision_config (
          channel_id TEXT PRIMARY KEY,
          enabled INTEGER NOT NULL DEFAULT 1
        );
        CREATE TABLE IF NOT EXISTS t3_channel_decision_routes (
          channel_id TEXT NOT NULL,
          message_id TEXT NOT NULL,
          payload TEXT NOT NULL,
          PRIMARY KEY(channel_id, message_id)
        );
      `);

      ensureColumn("t3_openbot_agent_tasks", "title_source", "TEXT NOT NULL DEFAULT 'user'");
      ensureColumn("t3_openbot_agent_tasks", "naming", "INTEGER NOT NULL DEFAULT 0");
      ensureColumn("t3_openbot_agent_tasks", "branch_request_id", "TEXT");
      ensureColumn("t3_openbot_agent_task_messages", "reply_to_message_id", "TEXT");
      ensureColumn("t3_openbot_workflow_builder_messages", "attachment_draft_ids", "TEXT");
      ensureColumn("t3_bot_message_marks", "deleted_at", "TEXT");

      db.exec(`
        CREATE INDEX IF NOT EXISTS t3_openbot_agent_tasks_branch_req_idx
          ON t3_openbot_agent_tasks(agent_id, branch_request_id)
          WHERE branch_request_id IS NOT NULL;
        CREATE INDEX IF NOT EXISTS t3_bot_deleted_messages
          ON t3_bot_message_marks(bot_id, thread_id)
          WHERE deleted_at IS NOT NULL;
      `);
    },
  },
  {
    version: 6,
    name: "0006_channel_message_marks_and_skill_loads",
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS t3_channel_message_pins (
          channel_id TEXT NOT NULL,
          message_id TEXT NOT NULL,
          author_name TEXT NOT NULL,
          text TEXT NOT NULL,
          pinned_at TEXT NOT NULL,
          pinned_by TEXT NOT NULL,
          PRIMARY KEY (channel_id, message_id)
        );
        CREATE INDEX IF NOT EXISTS idx_t3_channel_message_pins_channel
          ON t3_channel_message_pins (channel_id, pinned_at DESC);

        CREATE TABLE IF NOT EXISTS t3_channel_message_reactions (
          channel_id TEXT NOT NULL,
          message_id TEXT NOT NULL,
          member_id TEXT NOT NULL,
          emoji TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          PRIMARY KEY (channel_id, message_id, member_id)
        );
        CREATE INDEX IF NOT EXISTS idx_t3_channel_message_reactions_channel
          ON t3_channel_message_reactions (channel_id, message_id);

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
        CREATE INDEX IF NOT EXISTS idx_t3_openbot_skill_loads_agent_time
          ON t3_openbot_skill_loads (agent_id, loaded_at DESC);
        CREATE UNIQUE INDEX IF NOT EXISTS idx_t3_openbot_skill_loads_turn_path
          ON t3_openbot_skill_loads (turn_id, skill_path);
      `);
    },
  },
];

export interface OpenBotMigrationRecord {
  readonly version: number;
  readonly name: string;
  readonly appliedAt: string;
}

/** Runs all pending versioned `t3_*` schema migrations inside SQLite transactions. */
export function runOpenBotMigrations(
  db: OpenBotSqlConnection,
  migrations: ReadonlyArray<OpenBotMigration> = MIGRATIONS,
): ReadonlyArray<OpenBotMigrationRecord> {
  db.exec(`
    CREATE TABLE IF NOT EXISTS t3_schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL
    )
  `);

  const appliedRows = db
    .prepare("SELECT version, name, applied_at FROM t3_schema_migrations ORDER BY version ASC")
    .all() as Array<{ version: number; name: string; applied_at: string }>;
  const appliedVersions = new Set(appliedRows.map((row) => row.version));
  const insertMigration = db.prepare(
    "INSERT INTO t3_schema_migrations (version, name, applied_at) VALUES (?, ?, ?)",
  );

  const newlyApplied: OpenBotMigrationRecord[] = [];
  const ordered = [...migrations].toSorted((a, b) => a.version - b.version);

  for (const migration of ordered) {
    if (appliedVersions.has(migration.version)) continue;
    const appliedAt = DateTime.formatIso(DateTime.nowUnsafe());
    db.exec("BEGIN IMMEDIATE");
    try {
      migration.up(db);
      insertMigration.run(migration.version, migration.name, appliedAt);
      db.exec("COMMIT");
      newlyApplied.push({ version: migration.version, name: migration.name, appliedAt });
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }

  return newlyApplied;
}

export function listAppliedOpenBotMigrations(
  db: OpenBotSqlConnection,
): ReadonlyArray<OpenBotMigrationRecord> {
  const exists = db
    .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='t3_schema_migrations'")
    .get();
  if (!exists) return [];
  const rows = db
    .prepare("SELECT version, name, applied_at FROM t3_schema_migrations ORDER BY version ASC")
    .all() as Array<{ version: number; name: string; applied_at: string }>;
  return rows.map((row) => ({
    version: row.version,
    name: row.name,
    appliedAt: row.applied_at,
  }));
}
