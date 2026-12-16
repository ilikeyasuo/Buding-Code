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
  {
    name: "relay_node_0002_openbot_platform",
    sql: `CREATE TABLE IF NOT EXISTS "openbot_organizations" (
	"id" varchar(64) PRIMARY KEY,
	"slug" varchar(128) NOT NULL UNIQUE,
	"name" varchar(191) NOT NULL,
	"edition" varchar(32) NOT NULL DEFAULT 'personal',
	"seat_limit" integer NOT NULL DEFAULT 1,
	"quota_json" jsonb NOT NULL DEFAULT '{}'::jsonb,
	"settings_json" jsonb NOT NULL DEFAULT '{}'::jsonb,
	"created_by" varchar(191) NOT NULL,
	"created_at" varchar(64) NOT NULL,
	"updated_at" varchar(64) NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "openbot_org_members" (
	"org_id" varchar(64) NOT NULL REFERENCES "openbot_organizations" ("id") ON DELETE CASCADE,
	"user_sub" varchar(191) NOT NULL,
	"email" varchar(255),
	"role" varchar(32) NOT NULL DEFAULT 'member',
	"created_at" varchar(64) NOT NULL,
	PRIMARY KEY ("org_id", "user_sub")
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "openbot_org_members_user_sub_idx" ON "openbot_org_members" ("user_sub");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "openbot_auth_challenges" (
	"id" varchar(64) PRIMARY KEY,
	"email" varchar(255) NOT NULL,
	"code_hash" varchar(128) NOT NULL,
	"expires_at" varchar(64) NOT NULL,
	"attempts" integer NOT NULL DEFAULT 0,
	"created_at" varchar(64) NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "openbot_auth_challenges_email_idx" ON "openbot_auth_challenges" ("email");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "openbot_auth_challenges_expires_at_idx" ON "openbot_auth_challenges" ("expires_at");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "openbot_auth_sessions" (
	"token_hash" varchar(128) PRIMARY KEY,
	"user_sub" varchar(191) NOT NULL,
	"email" varchar(255),
	"org_id" varchar(64),
	"expires_at" varchar(64) NOT NULL,
	"created_at" varchar(64) NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "openbot_auth_sessions_user_sub_idx" ON "openbot_auth_sessions" ("user_sub");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "openbot_auth_sessions_expires_at_idx" ON "openbot_auth_sessions" ("expires_at");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "openbot_marketplace_agents" (
	"id" varchar(64) PRIMARY KEY,
	"owner_sub" varchar(191) NOT NULL,
	"org_id" varchar(64),
	"source_agent_id" varchar(128),
	"name" varchar(191) NOT NULL,
	"title" varchar(191) NOT NULL DEFAULT '',
	"description" text NOT NULL,
	"category" varchar(64),
	"creator_name" varchar(191) NOT NULL,
	"creator_avatar_url" text,
	"version" integer NOT NULL DEFAULT 1,
	"version_id" varchar(64) NOT NULL,
	"status" varchar(32) NOT NULL DEFAULT 'approved',
	"rejection_note" text,
	"installs" integer NOT NULL DEFAULT 0,
	"featured" boolean NOT NULL DEFAULT false,
	"verified" boolean NOT NULL DEFAULT false,
	"avatar_seed" varchar(128) NOT NULL,
	"avatar_hue" integer,
	"avatar_base64" text,
	"avatar_mime_type" varchar(64),
	"profile_json" jsonb NOT NULL DEFAULT '{}'::jsonb,
	"created_at" varchar(64) NOT NULL,
	"updated_at" varchar(64) NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "openbot_marketplace_agents_org_idx" ON "openbot_marketplace_agents" ("org_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "openbot_marketplace_agents_owner_idx" ON "openbot_marketplace_agents" ("owner_sub");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "openbot_marketplace_agents_source_idx" ON "openbot_marketplace_agents" ("source_agent_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "openbot_agent_templates" (
	"id" varchar(64) PRIMARY KEY,
	"owner_sub" varchar(191) NOT NULL,
	"org_id" varchar(64),
	"name" varchar(191) NOT NULL,
	"title" varchar(191) NOT NULL DEFAULT '',
	"description" text NOT NULL,
	"avatar_seed" varchar(128) NOT NULL,
	"avatar_hue" integer,
	"avatar_base64" text,
	"avatar_mime_type" varchar(64),
	"profile_json" jsonb NOT NULL DEFAULT '{}'::jsonb,
	"created_at" varchar(64) NOT NULL,
	"updated_at" varchar(64) NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "openbot_agent_templates_owner_idx" ON "openbot_agent_templates" ("owner_sub");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "openbot_agent_templates_org_idx" ON "openbot_agent_templates" ("org_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "openbot_marketplace_skills" (
	"id" varchar(64) PRIMARY KEY,
	"slug" varchar(128) NOT NULL,
	"owner_sub" varchar(191) NOT NULL,
	"org_id" varchar(64),
	"name" varchar(191) NOT NULL,
	"description" text NOT NULL,
	"category" varchar(64) NOT NULL DEFAULT 'other',
	"creator_name" varchar(191) NOT NULL,
	"creator_avatar_url" text,
	"version" integer NOT NULL DEFAULT 1,
	"latest_version_id" varchar(64) NOT NULL,
	"status" varchar(32) NOT NULL DEFAULT 'approved',
	"rejection_note" text,
	"installs" integer NOT NULL DEFAULT 0,
	"featured" boolean NOT NULL DEFAULT false,
	"verified" boolean NOT NULL DEFAULT false,
	"icon_base64" text,
	"icon_mime_type" varchar(64),
	"created_at" varchar(64) NOT NULL,
	"updated_at" varchar(64) NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "openbot_marketplace_skills_slug_idx" ON "openbot_marketplace_skills" ("slug");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "openbot_marketplace_skills_org_idx" ON "openbot_marketplace_skills" ("org_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "openbot_marketplace_skills_owner_idx" ON "openbot_marketplace_skills" ("owner_sub");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "openbot_skill_versions" (
	"id" varchar(64) PRIMARY KEY,
	"skill_id" varchar(64) NOT NULL REFERENCES "openbot_marketplace_skills" ("id") ON DELETE CASCADE,
	"version" integer NOT NULL,
	"changelog" text,
	"content_base64" text NOT NULL,
	"sha256" varchar(128) NOT NULL,
	"created_at" varchar(64) NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "openbot_skill_versions_skill_version_idx" ON "openbot_skill_versions" ("skill_id", "version");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "openbot_plugins" (
	"id" varchar(64) PRIMARY KEY,
	"slug" varchar(128) NOT NULL,
	"owner_sub" varchar(191) NOT NULL,
	"org_id" varchar(64),
	"name" varchar(191) NOT NULL,
	"description" text NOT NULL,
	"category" varchar(64) NOT NULL DEFAULT 'other',
	"version" varchar(64) NOT NULL,
	"manifest_json" jsonb NOT NULL DEFAULT '{}'::jsonb,
	"package_url" text,
	"installs" integer NOT NULL DEFAULT 0,
	"featured" boolean NOT NULL DEFAULT false,
	"verified" boolean NOT NULL DEFAULT false,
	"created_at" varchar(64) NOT NULL,
	"updated_at" varchar(64) NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "openbot_plugins_slug_idx" ON "openbot_plugins" ("slug");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "openbot_plugins_org_idx" ON "openbot_plugins" ("org_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "openbot_plugins_owner_idx" ON "openbot_plugins" ("owner_sub");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "openbot_hosted_sites" (
	"id" varchar(64) PRIMARY KEY,
	"slug" varchar(128) NOT NULL UNIQUE,
	"owner_sub" varchar(191) NOT NULL,
	"org_id" varchar(64),
	"bot_id" varchar(128),
	"title" varchar(191) NOT NULL,
	"description" text NOT NULL DEFAULT '',
	"visibility" varchar(32) NOT NULL DEFAULT 'public',
	"files_json" jsonb NOT NULL DEFAULT '{}'::jsonb,
	"created_at" varchar(64) NOT NULL,
	"updated_at" varchar(64) NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "openbot_hosted_sites_owner_idx" ON "openbot_hosted_sites" ("owner_sub");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "openbot_hosted_sites_org_idx" ON "openbot_hosted_sites" ("org_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "openbot_webhook_routes" (
	"route_token" varchar(128) PRIMARY KEY,
	"owner_sub" varchar(191) NOT NULL,
	"org_id" varchar(64),
	"environment_id" varchar(128) NOT NULL,
	"provider" varchar(64) NOT NULL,
	"target_url" text,
	"target_path" varchar(512) NOT NULL DEFAULT '/',
	"active" boolean NOT NULL DEFAULT true,
	"delivery_count" integer NOT NULL DEFAULT 0,
	"last_delivered_at" varchar(64),
	"last_status" integer,
	"created_at" varchar(64) NOT NULL,
	"updated_at" varchar(64) NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "openbot_webhook_routes_owner_idx" ON "openbot_webhook_routes" ("owner_sub");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "openbot_webhook_routes_org_idx" ON "openbot_webhook_routes" ("org_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "openbot_webhook_routes_env_idx" ON "openbot_webhook_routes" ("environment_id");`,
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
