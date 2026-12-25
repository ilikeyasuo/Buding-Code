import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE IF NOT EXISTS shared_link_token_usage (
      id TEXT PRIMARY KEY,
      pairing_link_id TEXT NOT NULL,
      thread_id TEXT,
      turn_id TEXT,
      parent_turn_id TEXT,
      provider TEXT NOT NULL,
      model TEXT NOT NULL,
      uncached_input_tokens INTEGER NOT NULL DEFAULT 0,
      cached_input_tokens INTEGER NOT NULL DEFAULT 0,
      cache_creation_tokens INTEGER NOT NULL DEFAULT 0,
      output_tokens INTEGER NOT NULL DEFAULT 0,
      reasoning_tokens INTEGER NOT NULL DEFAULT 0,
      cost_usd REAL NOT NULL DEFAULT 0,
      recorded_at TEXT NOT NULL
    )
  `;

  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_shared_link_token_usage_recorded_link
    ON shared_link_token_usage(recorded_at, pairing_link_id)
  `;

  yield* sql`
    CREATE INDEX IF NOT EXISTS shared_link_token_usage_turn_id_idx
    ON shared_link_token_usage(turn_id)
    WHERE turn_id IS NOT NULL
  `;
});
