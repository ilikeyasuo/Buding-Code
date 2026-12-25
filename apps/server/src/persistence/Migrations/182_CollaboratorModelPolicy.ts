import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const pairingLinkColumns = yield* sql<{ readonly name: string }>`
    PRAGMA table_info(auth_pairing_links)
  `;
  if (!pairingLinkColumns.some((column) => column.name === "model_policy_json")) {
    yield* sql`
      ALTER TABLE auth_pairing_links
      ADD COLUMN model_policy_json TEXT
    `;
  }
  if (!pairingLinkColumns.some((column) => column.name === "max_session_expires_at")) {
    yield* sql`
      ALTER TABLE auth_pairing_links
      ADD COLUMN max_session_expires_at TEXT
    `;
  }

  const sessionColumns = yield* sql<{ readonly name: string }>`
    PRAGMA table_info(auth_sessions)
  `;
  if (!sessionColumns.some((column) => column.name === "model_policy_json")) {
    yield* sql`
      ALTER TABLE auth_sessions
      ADD COLUMN model_policy_json TEXT
    `;
  }
  if (!sessionColumns.some((column) => column.name === "max_session_expires_at")) {
    yield* sql`
      ALTER TABLE auth_sessions
      ADD COLUMN max_session_expires_at TEXT
    `;
  }
  if (!sessionColumns.some((column) => column.name === "pairing_link_id")) {
    yield* sql`
      ALTER TABLE auth_sessions
      ADD COLUMN pairing_link_id TEXT
    `;
  }
});
