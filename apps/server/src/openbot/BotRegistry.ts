import type * as NodeSqlite from "node:sqlite";
import {
  type ModelSelection,
  type OpenBotBackupModels,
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
  /** Unset on bots saved before bots had backup models. */
  readonly backupModels?: OpenBotBackupModels | null;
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

type StoredBot = Partial<Bot> & Omit<Bot, "workspacePath"> & { readonly removedAt?: string };

const botOf = (stored: StoredBot): Bot => {
  return {
    id: stored.id,
    name: stored.name,
    title: stored.title,
    avatar: null,
    projectId: stored.projectId,
    workspacePath: stored.workspacePath ?? "",
    backupModels: stored.backupModels ?? null,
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

  /** The bots channels can address; removed bots wait apart until restored or forgotten. */
  all(): Bot[] {
    return this.#stored()
      .filter((stored) => stored.removedAt === undefined)
      .map(botOf);
  }

  removed(): Bot[] {
    return this.#stored()
      .filter((stored) => stored.removedAt !== undefined)
      .map(botOf);
  }

  get(id: string): Bot | undefined {
    const stored = this.#find(id);
    return stored && stored.removedAt === undefined ? botOf(stored) : undefined;
  }

  getRemoved(id: string): Bot | undefined {
    const stored = this.#find(id);
    return stored?.removedAt === undefined ? undefined : botOf(stored);
  }

  /** True for any id in use, removed bots included, so a new bot never takes a removed one's id. */
  has(id: string): boolean {
    return this.#find(id) !== undefined;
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
    this.#write(bot.id, bot);
  }

  /** Sets the bot aside: channels no longer see it, and `restore` brings it back as it was. */
  remove(id: string, removedAt: string): void {
    const bot = this.get(id);
    if (bot) this.#write(bot.id, { ...bot, removedAt });
  }

  restore(id: string): void {
    const bot = this.getRemoved(id);
    if (bot) this.upsert(bot);
  }

  /** Renames the bot whether it is active or removed. */
  rename(id: string, name: string): void {
    const stored = this.#find(id);
    if (stored) this.#write(id, { ...stored, name });
  }

  forget(id: string): void {
    this.#connection.prepare("DELETE FROM t3_bots WHERE id = ?").run(id);
  }

  #stored(): StoredBot[] {
    return this.#connection
      .prepare("SELECT bot_json FROM t3_bots ORDER BY rowid")
      .all()
      .map((row) => JSON.parse(String(row.bot_json)) as StoredBot);
  }

  #find(id: string): StoredBot | undefined {
    const row = this.#connection.prepare("SELECT bot_json FROM t3_bots WHERE id = ?").get(id);
    return row ? (JSON.parse(String(row.bot_json)) as StoredBot) : undefined;
  }

  #write(id: string, stored: StoredBot): void {
    this.#connection
      .prepare(
        "INSERT INTO t3_bots (id, bot_json) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET bot_json = excluded.bot_json",
      )
      .run(id, JSON.stringify(stored));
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
