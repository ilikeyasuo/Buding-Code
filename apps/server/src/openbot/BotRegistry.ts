import type * as NodeSqlite from "node:sqlite";
import {
  type ModelSelection,
  ProjectId,
  type RuntimeMode,
  type ServerSettings,
} from "@t3tools/contracts";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { AGENT_PROVIDERS, type AgentProviderId, type AgentSummary } from "@t3tools/openbot-vendor";

/** Who a bot is. What it runs on is its project's settings, so it is not kept here. */
export interface Bot {
  readonly id: string;
  readonly name: string;
  readonly title: string;
  readonly avatar: null;
  readonly projectId: string;
  /** Where its AGENTS.md lives; empty for bots made before bots had workspaces. */
  readonly workspacePath: string;
}

export interface BotProfile extends Bot {
  /** Null until the project or the environment names a default model. */
  readonly modelSelection: ModelSelection | null;
  readonly runtimeMode: RuntimeMode;
}

const SCHEMA = `CREATE TABLE IF NOT EXISTS t3_bots (id TEXT PRIMARY KEY, bot_json TEXT NOT NULL)`;

const DRIVER_PROVIDERS: Record<string, AgentProviderId> = { claudeAgent: "claude" };

// OpenBot only logs the provider and picks a few prompt quirks by it, so the closest name is enough.
const providerOf = (providerInstanceId: string | undefined): AgentProviderId =>
  providerInstanceId === undefined
    ? "acp"
    : (DRIVER_PROVIDERS[providerInstanceId] ??
      AGENT_PROVIDERS.find((provider) => providerInstanceId.startsWith(provider)) ??
      "acp");

const agentSummaryOf = (bot: BotProfile): AgentSummary => ({
  id: bot.id,
  name: bot.name,
  title: bot.title,
  description: "",
  notifications: false,
  provider: providerOf(bot.modelSelection?.instanceId),
  model: bot.modelSelection?.model ?? "",
  reasoningEffort: "medium",
  threadId: null,
  workspacePath: bot.workspacePath,
  preview: "",
  updatedAt: null,
  avatarSeed: bot.id,
  avatarHue: null,
  avatarUrl: null,
});

const botOf = (json: string): Bot => {
  const stored = JSON.parse(json) as Partial<Bot> & Omit<Bot, "workspacePath">;
  return {
    id: stored.id,
    name: stored.name,
    title: stored.title,
    avatar: null,
    projectId: stored.projectId,
    workspacePath: stored.workspacePath ?? "",
  };
};

/** The bots channels can address, kept beside the channel tables in `openbot.db`. */
export class BotRegistry {
  readonly #connection: NodeSqlite.DatabaseSync;
  readonly #settings: () => ServerSettings;

  constructor(connection: NodeSqlite.DatabaseSync, settings: () => ServerSettings) {
    connection.exec(SCHEMA);
    this.#connection = connection;
    this.#settings = settings;
  }

  all(): Bot[] {
    return this.#connection
      .prepare("SELECT bot_json FROM t3_bots ORDER BY rowid")
      .all()
      .map((row) => botOf(String(row.bot_json)));
  }

  get(id: string): Bot | undefined {
    const row = this.#connection.prepare("SELECT bot_json FROM t3_bots WHERE id = ?").get(id);
    return row ? botOf(String(row.bot_json)) : undefined;
  }

  profiles(): BotProfile[] {
    const settings = this.#settings();
    return this.all().map((bot) => this.#resolve(bot, settings));
  }

  profile(id: string): BotProfile | undefined {
    const bot = this.get(id);
    return bot ? this.#resolve(bot, this.#settings()) : undefined;
  }

  list(): AgentSummary[] {
    return this.profiles().map(agentSummaryOf);
  }

  upsert(bot: Bot): void {
    this.#connection
      .prepare(
        "INSERT INTO t3_bots (id, bot_json) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET bot_json = excluded.bot_json",
      )
      .run(bot.id, JSON.stringify(bot));
  }

  remove(id: string): void {
    this.#connection.prepare("DELETE FROM t3_bots WHERE id = ?").run(id);
  }

  #resolve(bot: Bot, settings: ServerSettings): BotProfile {
    const resolved = resolveProjectSettings(settings, ProjectId.make(bot.projectId)).settings;
    return {
      ...bot,
      modelSelection: resolved.defaultModelSelection,
      runtimeMode: resolved.defaultRuntimeMode,
    };
  }
}
