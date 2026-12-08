import * as PgClient from "@effect/sql-pg/PgClient";
import * as PgDrizzle from "drizzle-orm/effect-postgres";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import * as SqlClient from "effect/sql/SqlClient";

import * as RelayDb from "t3code-relay/src/db.ts";

/** Tables only the self-hosted relay uses; kept out of the upstream drizzle migrations. */
const LOCAL_MIGRATIONS: ReadonlyArray<{ readonly name: string; readonly sql: string }> = [
  {
    name: "relay_node_0001_frp_tunnels",
    sql: `CREATE TABLE "relay_node_frp_tunnels" (
	"id" varchar(64) PRIMARY KEY,
	"name" varchar(191) NOT NULL,
	"secret" varchar(128) NOT NULL,
	"ingress_json" jsonb NOT NULL DEFAULT '[]'::jsonb,
	"created_at" varchar(64) NOT NULL,
	"deleted_at" varchar(64),
	"connected_at" varchar(64),
	"conns_inactive_at" varchar(64)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "relay_node_frp_tunnels_live_name" ON "relay_node_frp_tunnels" ("name") WHERE "deleted_at" IS NULL;`,
  },
];

const readUpstreamMigrations = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const dir = path.resolve(
    path.dirname(yield* path.fromFileUrl(new URL(import.meta.url))),
    "../../relay/migrations/postgres",
  );
  const names = (yield* fs.readDirectory(dir)).toSorted();
  const migrations: Array<{ readonly name: string; readonly sql: string }> = [];
  for (const name of names) {
    const file = path.join(dir, name, "migration.sql");
    if (!(yield* fs.exists(file))) continue;
    migrations.push({ name, sql: yield* fs.readFileString(file) });
  }
  return migrations;
});

/**
 * Applies the hosted relay's drizzle migrations in folder order, then this package's own.
 * Each migration runs in one transaction and is recorded by folder name.
 */
export const migrate = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE IF NOT EXISTS relay_node_migrations (
    name varchar(255) PRIMARY KEY,
    applied_at timestamptz NOT NULL DEFAULT now()
  )`;
  const applied = new Set(
    (yield* sql<{ readonly name: string }>`SELECT name FROM relay_node_migrations`).map(
      (row) => row.name,
    ),
  );
  for (const migration of [...(yield* readUpstreamMigrations), ...LOCAL_MIGRATIONS]) {
    if (applied.has(migration.name)) continue;
    const statements = migration.sql
      .split("--> statement-breakpoint")
      .map((statement) => statement.trim())
      .filter((statement) => statement.length > 0);
    yield* sql.withTransaction(
      Effect.gen(function* () {
        for (const statement of statements) {
          yield* sql.unsafe(statement);
        }
        yield* sql`INSERT INTO relay_node_migrations (name) VALUES (${migration.name})`;
      }),
    );
    yield* Effect.logInfo("Applied relay migration", { name: migration.name });
  }
});

export const layerPg = (databaseUrl: Redacted.Redacted<string>) =>
  PgClient.layer({ url: databaseUrl });

/** Provides the hosted relay's `RelayDb` over a plain Postgres pool. */
export const layerRelayDb = Layer.effect(
  RelayDb.RelayDb,
  Effect.gen(function* () {
    const db = yield* PgDrizzle.makeWithDefaults();
    return db;
  }),
);

export const layer = (databaseUrl: Redacted.Redacted<string>) =>
  RelayDb.RelayTransactions.layer.pipe(
    Layer.provideMerge(layerRelayDb),
    Layer.provideMerge(layerPg(databaseUrl)),
  );

export { Redacted };
