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
