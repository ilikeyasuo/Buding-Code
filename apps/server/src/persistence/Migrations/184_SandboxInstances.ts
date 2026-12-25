import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE IF NOT EXISTS sandbox_instances (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      container_name TEXT NOT NULL,
      loopback_port INTEGER NOT NULL,
      tunnel_url TEXT,
      custom_https_url TEXT,
      status TEXT NOT NULL,
      auth_sync_status TEXT NOT NULL,
      auth_synced_at TEXT,
      cli_version TEXT,
      cli_synced_at TEXT,
      last_error TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `;
  yield* sql`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_sandbox_instances_loopback_port
    ON sandbox_instances (loopback_port)
  `;
  yield* sql`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_sandbox_instances_container_name
    ON sandbox_instances (container_name)
  `;
});
