import type * as NodeSqlite from "node:sqlite";
import {
  isProviderAvailable,
  type ModelSelection,
  type OpenBotAvatarHue,
  type OpenBotBackupModels,
  type OpenBotQueueSettings,
  OPENBOT_DEFAULT_TASK_LIMIT,
  ProjectId,
  resolveProjectProviderInstanceEnabled,
  type RuntimeMode,
  type ServerProvider,
  type ServerSettings,
} from "@t3tools/contracts";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { AGENT_PROVIDERS, type AgentProviderId, type AgentSummary } from "@t3tools/openbot-vendor";

/** Who a bot is. What it runs on is its project's settings, so it is not kept here. */
export interface Bot extends OpenBotQueueSettings {
  /** Hiding keeps the bot active in channels and scheduled work. */
  readonly hiddenAt?: string | null;
  readonly id: string;
  readonly name: string;
  readonly title: string;
  /** A T3 attachment url; null shows the bot's initial. */
  readonly avatarUrl: string | null;
  readonly avatarHue: OpenBotAvatarHue | null;
  readonly avatarSeed?: string | undefined;
  readonly projectId: string;
  /** Where its AGENTS.md lives; empty for bots made before bots had workspaces. */
  readonly workspacePath: string;
  /** Unset on bots saved before bots had backup models. */
  readonly backupModels?: OpenBotBackupModels | null;
}

export interface BotProfile extends Bot {
  /** Null only while no provider is ready and neither the project nor the environment names one. */
  readonly modelSelection: ModelSelection | null;
  readonly runtimeMode: RuntimeMode;
}

const SCHEMA = `CREATE TABLE IF NOT EXISTS t3_bots (id TEXT PRIMARY KEY, bot_json TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS t3_bots_project ON t3_bots(json_extract(bot_json, '$.projectId'))
WHERE json_extract(bot_json, '$.removedAt') IS NULL;`;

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
  avatarSeed: bot.avatarSeed ?? bot.id,
  avatarHue: bot.avatarHue,
  avatarUrl: bot.avatarUrl,
});

type StoredBot = Partial<Bot> &
  Omit<Bot, "workspacePath" | "avatarUrl" | "avatarHue"> & { readonly removedAt?: string };

const botOf = (stored: StoredBot): Bot => {
  return {
    id: stored.id,
    ...(stored.hiddenAt === undefined ? {} : { hiddenAt: stored.hiddenAt }),
    name: stored.name,
    title: stored.title,
    avatarUrl: stored.avatarUrl ?? null,
    avatarHue: stored.avatarHue ?? null,
    avatarSeed: stored.avatarSeed,
    projectId: stored.projectId,
    workspacePath: stored.workspacePath ?? "",
    backupModels: stored.backupModels ?? null,
    taskLimit: stored.taskLimit ?? null,
    busyMessageMode: stored.busyMessageMode ?? null,
  };
};

/** What a new thread's composer offers a project that names no model: a ready provider's default. */
const composerDefault = (
  providers: ReadonlyArray<ServerProvider>,
  settings: ServerSettings,
  projectId: ProjectId,
): ModelSelection | null => {
  const usable = providers.filter(
    (provider) =>
      provider.enabled &&
      isProviderAvailable(provider) &&
      resolveProjectProviderInstanceEnabled(settings, projectId, provider.instanceId),
  );
  const provider =
    usable.find((candidate) => candidate.status === "ready") ??
    usable.find((candidate) => candidate.status !== "error");
  const model =
    provider?.models.find((candidate) => candidate.isDefault && !candidate.isCustom) ??
    provider?.models.find((candidate) => !candidate.isCustom) ??
    provider?.models[0];
  return provider && model ? { instanceId: provider.instanceId, model: model.slug } : null;
};

/** The bots channels can address, kept beside the channel tables in `openbot.db`. */
export class BotRegistry {
  readonly #connection: NodeSqlite.DatabaseSync;
  readonly #settings: () => ServerSettings;
  readonly #providers: () => ReadonlyArray<ServerProvider>;

  constructor(
    connection: NodeSqlite.DatabaseSync,
    settings: () => ServerSettings,
    providers: () => ReadonlyArray<ServerProvider>,
  ) {
    connection.exec(SCHEMA);
    this.#connection = connection;
    this.#settings = settings;
    this.#providers = providers;
  }

  /** The bots channels can address; removed bots wait apart until restored or forgotten. */
  all(): Bot[] {
    return this.#stored()
      .filter((stored) => stored.removedAt === undefined)
      .map(botOf);
  }

  forProject(projectId: string): Bot | undefined {
    const row = this.#connection
      .prepare(
        "SELECT id FROM t3_bots WHERE json_extract(bot_json, '$.projectId') = ? AND json_extract(bot_json, '$.removedAt') IS NULL",
      )
      .get(projectId);
    return row ? this.get(String(row.id)) : undefined;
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

  taskLimit(id: string) {
    return this.get(id)?.taskLimit ?? OPENBOT_DEFAULT_TASK_LIMIT;
  }

  driverOf(instanceId: string) {
    return this.#providers().find((provider) => provider.instanceId == instanceId)?.driver;
  }

  /** Pi and OpenCode can turn streamed answer text into a work note when a tool follows. */
  provisionalAnswers(instanceId: string): boolean {
    const driver = this.driverOf(instanceId);
    return driver == "pi" || driver == "opencode";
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
    const projectId = ProjectId.make(bot.projectId);
    const resolved = resolveProjectSettings(settings, projectId).settings;
    return {
      ...bot,
      modelSelection:
        resolved.defaultModelSelection ?? composerDefault(this.#providers(), settings, projectId),
      runtimeMode: resolved.defaultRuntimeMode,
    };
  }
}
