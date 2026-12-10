import type * as NodeSqlite from "node:sqlite";
import { AGENT_PROVIDERS, type AgentProviderId, type AgentSummary } from "@t3tools/openbot-vendor";

export interface Bot {
  readonly id: string;
  readonly name: string;
  readonly title: string;
  readonly avatar: null;
  readonly providerInstanceId: string;
  readonly model: string;
  readonly options: unknown;
  readonly projectId: string;
  readonly runtimeMode: string;
}

const SCHEMA = `CREATE TABLE IF NOT EXISTS t3_bots (id TEXT PRIMARY KEY, bot_json TEXT NOT NULL)`;

const DRIVER_PROVIDERS: Record<string, AgentProviderId> = { claudeAgent: "claude" };

// OpenBot only logs the provider and picks a few prompt quirks by it, so the closest name is enough.
const providerOf = (providerInstanceId: string): AgentProviderId =>
  DRIVER_PROVIDERS[providerInstanceId] ??
  AGENT_PROVIDERS.find((provider) => providerInstanceId.startsWith(provider)) ??
  "acp";

export const agentSummaryOf = (bot: Bot): AgentSummary => ({
  id: bot.id,
  name: bot.name,
  title: bot.title,
  description: "",
  notifications: false,
  provider: providerOf(bot.providerInstanceId),
  model: bot.model,
  reasoningEffort: "medium",
  threadId: null,
  // P1 resolves the bot project's workspace; channel folders do not depend on it yet.
  workspacePath: "",
  preview: "",
  updatedAt: null,
  avatarSeed: bot.id,
  avatarHue: null,
  avatarUrl: null,
});

/** The bots channels can address, kept beside the channel tables in `openbot.db`. */
export class BotRegistry {
  readonly #connection: NodeSqlite.DatabaseSync;

  constructor(connection: NodeSqlite.DatabaseSync) {
    connection.exec(SCHEMA);
    this.#connection = connection;
  }

  all(): Bot[] {
    return this.#connection
      .prepare("SELECT bot_json FROM t3_bots ORDER BY rowid")
      .all()
      .map((row) => JSON.parse(String(row.bot_json)) as Bot);
  }

  list(): AgentSummary[] {
    return this.all().map(agentSummaryOf);
  }

  get(id: string): Bot | undefined {
    const row = this.#connection.prepare("SELECT bot_json FROM t3_bots WHERE id = ?").get(id);
    return row ? (JSON.parse(String(row.bot_json)) as Bot) : undefined;
  }

  upsert(bot: Bot): void {
    this.#connection
      .prepare(
        "INSERT INTO t3_bots (id, bot_json) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET bot_json = excluded.bot_json",
      )
      .run(bot.id, JSON.stringify(bot));
  }
}
