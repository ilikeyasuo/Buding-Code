import type * as NodeSqlite from "node:sqlite";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { SelectProviderOptionDescriptor } from "@t3tools/contracts/model";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import {
  isOpenBotPlanAccount,
  type OpenBotAvatarHue,
  type OpenBotBackupModels,
  type OpenBotRunSettings,
  OPENBOT_DEFAULT_TASK_LIMIT,
} from "@t3tools/contracts/openbot";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import {
  isProviderAvailable,
  type ServerProvider,
  type ServerProviderModel,
} from "@t3tools/contracts/server";
import {
  resolveProjectProviderInstanceEnabled,
  type ServerSettings,
} from "@t3tools/contracts/settings";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { getModelSelectionStringOptionValue } from "@t3tools/shared/model";
import {
  AGENT_PROVIDERS,
  type AgentProviderId,
  type AgentSummary,
  type AgentModelOption,
  type LocalRuntime,
  type AutomationSettings,
  AgentSettingsRefused,
  requestedRuntime,
  isReasoningEffort,
} from "@t3tools/openbot-vendor";

/** Who a bot is. What it runs on is its project's settings, so it is not kept here. */
export interface Bot extends OpenBotRunSettings {
  /** Listing revisions and installed resources owned by OpenBot marketplace updates. */
  readonly marketplaceSource?: AgentSummary["marketplaceSource"];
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
  /** Host directories granted directly to this bot, independent of channel membership. */
  readonly additionalFolders?: readonly string[] | undefined;
  /** Readable subdirectories excluded from workspace writes. */
  readonly excludedFolders?: readonly string[] | undefined;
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
WHERE json_extract(bot_json, '$.removedAt') IS NULL;
CREATE INDEX IF NOT EXISTS t3_bots_removed_project ON t3_bots(json_extract(bot_json, '$.projectId'))
WHERE json_extract(bot_json, '$.removedAt') IS NOT NULL;`;

const DRIVER_PROVIDERS: Record<string, AgentProviderId> = { claudeAgent: "claude" };

// OpenBot only logs the provider and picks a few prompt quirks by it, so the closest name is enough.
const providerOf = (providerInstanceId: string | undefined): AgentProviderId =>
  providerInstanceId === undefined
    ? "acp"
    : (DRIVER_PROVIDERS[providerInstanceId] ??
      AGENT_PROVIDERS.find((provider) => providerInstanceId.startsWith(provider)) ??
      "acp");

const reasoning = (model: ServerProviderModel) =>
  model.capabilities?.optionDescriptors?.find(
    (option): option is SelectProviderOptionDescriptor =>
      option.type == "select" &&
      (option.role == "reasoning" || option.id == "reasoningEffort" || option.id == "effort"),
  );

function scriptModel(provider: AgentProviderId, model: ServerProviderModel): AgentModelOption {
  const effort = reasoning(model);
  const supported = effort?.options.map((option) => option.id).filter(isReasoningEffort) ?? [];
  const selected = effort?.options.find((option) => option.isDefault)?.id;
  const defaultReasoningEffort = isReasoningEffort(selected)
    ? selected
    : isReasoningEffort(effort?.currentValue)
      ? effort.currentValue
      : "medium";
  return {
    provider,
    id: model.slug,
    name: model.name,
    description: "",
    defaultReasoningEffort,
    supportedReasoningEfforts: supported.length ? supported : [defaultReasoningEffort],
    reasoningEffortConfigurable: supported.length > 0,
  };
}

const SPOKEN_VOICES = new Set<NonNullable<AgentSummary["spokenVoice"]>>([
  "F1",
  "F2",
  "F3",
  "F4",
  "F5",
  "M1",
  "M2",
  "M3",
  "M4",
  "M5",
]);

function isSpokenVoice(
  value: string | null | undefined,
): value is NonNullable<AgentSummary["spokenVoice"]> {
  return (
    typeof value === "string" &&
    SPOKEN_VOICES.has(value as NonNullable<AgentSummary["spokenVoice"]>)
  );
}

const agentSummaryOf = (
  bot: BotProfile,
  runtime: LocalRuntime,
  computerUse = false,
): AgentSummary => ({
  id: bot.id,
  name: bot.name,
  title: bot.title,
  description: bot.title,
  ...(bot.marketplaceSource ? { marketplaceSource: bot.marketplaceSource } : {}),
  notifications: false,
  computerUse,
  ...(bot.hiddenAt ? { hiddenAt: bot.hiddenAt } : {}),
  ...runtime,
  threadId: null,
  workspacePath: bot.workspacePath,
  access: bot.access ?? (bot.runtimeMode === "full-access" ? "full" : "workspace"),
  ...(bot.excludedFolders?.length ? { excludedFolders: [...bot.excludedFolders] } : {}),
  ...(bot.additionalFolders?.length ? { additionalFolders: [...bot.additionalFolders] } : {}),
  ...(bot.avatarColor?.startsWith("#") ? { avatarColor: bot.avatarColor as `#${string}` } : {}),
  ...(bot.chatColor?.startsWith("#") ? { chatColor: bot.chatColor as `#${string}` } : {}),
  ...(bot.liveVoice ? { liveVoice: bot.liveVoice as NonNullable<AgentSummary["liveVoice"]> } : {}),
  ...(isSpokenVoice(bot.spokenVoice) ? { spokenVoice: bot.spokenVoice } : {}),
  ...(bot.fastMode !== undefined ? { fastMode: bot.fastMode } : {}),
  ...(bot.quickAcknowledgement !== undefined && bot.quickAcknowledgement !== null
    ? { quickAcknowledgement: bot.quickAcknowledgement }
    : {}),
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
    marketplaceSource: stored.marketplaceSource,
    ...(stored.hiddenAt === undefined ? {} : { hiddenAt: stored.hiddenAt }),
    name: stored.name,
    title: stored.title,
    avatarUrl: stored.avatarUrl ?? null,
    avatarHue: stored.avatarHue ?? null,
    avatarSeed: stored.avatarSeed,
    projectId: stored.projectId,
    workspacePath: stored.workspacePath ?? "",
    additionalFolders: stored.additionalFolders,
    excludedFolders: stored.excludedFolders,
    access: stored.access,
    backupModels: stored.backupModels ?? null,
    taskLimit: stored.taskLimit ?? null,
    busyMessageMode: stored.busyMessageMode ?? null,
    ...(stored.avatarColor === undefined ? {} : { avatarColor: stored.avatarColor }),
    ...(stored.chatColor === undefined ? {} : { chatColor: stored.chatColor }),
    ...(stored.liveVoice === undefined ? {} : { liveVoice: stored.liveVoice }),
    ...(stored.spokenVoice === undefined ? {} : { spokenVoice: stored.spokenVoice }),
    ...(stored.sessionSettingOverrides === undefined
      ? {}
      : { sessionSettingOverrides: stored.sessionSettingOverrides }),
    ...(stored.fastMode === undefined ? {} : { fastMode: stored.fastMode }),
    ...(stored.quickAcknowledgement === undefined
      ? {}
      : { quickAcknowledgement: stored.quickAcknowledgement }),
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
  readonly #defaultTaskLimit: () => number;
  #computerUseAllowed: (botId: string) => boolean;

  constructor(
    connection: NodeSqlite.DatabaseSync,
    settings: () => ServerSettings,
    providers: () => ReadonlyArray<ServerProvider>,
    defaultTaskLimit: () => number = () => OPENBOT_DEFAULT_TASK_LIMIT,
    computerUseAllowed: (botId: string) => boolean = () => false,
  ) {
    connection.exec(SCHEMA);
    this.#connection = connection;
    this.#settings = settings;
    this.#providers = providers;
    this.#defaultTaskLimit = defaultTaskLimit;
    this.#computerUseAllowed = computerUseAllowed;
  }

  setComputerUseResolver(resolver: (botId: string) => boolean): void {
    this.#computerUseAllowed = resolver;
  }

  computerUseAvailable(id: string): boolean {
    return this.#computerUseAllowed(id);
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

  hasRemovedProject(projectId: string): boolean {
    return (
      this.#connection
        .prepare(
          "SELECT 1 FROM t3_bots WHERE json_extract(bot_json, '$.projectId') = ? AND json_extract(bot_json, '$.removedAt') IS NOT NULL",
        )
        .get(projectId) !== undefined
    );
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
    return this.get(id)?.taskLimit ?? this.#defaultTaskLimit();
  }

  reasoningOptionId(selection: ModelSelection | null): string {
    if (!selection) return "reasoningEffort";
    const instance = this.#providers().find((entry) => entry.instanceId == selection.instanceId);
    const model = instance?.models.find((entry) => entry.slug == selection.model);
    const descriptor = model ? reasoning(model) : undefined;
    if (descriptor) return descriptor.id;
    const existing = selection.options?.find(
      (opt) => opt.id === "reasoningEffort" || opt.id === "effort",
    );
    return existing?.id ?? "reasoningEffort";
  }

  accountPool(bot: BotProfile, selection: ModelSelection) {
    const settings = this.#settings();
    const providers = this.#providers();
    const source = providers.find((item) => item.instanceId == selection.instanceId);
    if (!source) return;
    const pool = settings.openbotAccountPools[source.driver];
    if (
      !pool ||
      pool.strategy == "off" ||
      pool.leftOut.includes(source.instanceId) ||
      !isOpenBotPlanAccount(source)
    )
      return;
    const projectId = ProjectId.make(bot.projectId);
    const members = providers.filter(
      (item) =>
        item.driver == source.driver &&
        item.enabled &&
        item.status == "ready" &&
        isProviderAvailable(item) &&
        isOpenBotPlanAccount(item) &&
        !pool.leftOut.includes(item.instanceId) &&
        resolveProjectProviderInstanceEnabled(settings, projectId, item.instanceId) &&
        item.models.some((model) => model.slug == selection.model),
    );
    return { driver: source.driver, strategy: pool.strategy, members };
  }

  driverOf(instanceId: string) {
    return this.#providers().find((provider) => provider.instanceId == instanceId)?.driver;
  }

  /** Pi and OpenCode can turn streamed answer text into a work note when a tool follows. */
  provisionalAnswers(instanceId: string): boolean {
    const driver = this.driverOf(instanceId);
    return driver == "pi" || driver == "opencode";
  }

  #runtime(bot: BotProfile): LocalRuntime {
    const selection = bot.modelSelection;
    const instance = this.#providers().find((entry) => entry.instanceId == selection?.instanceId);
    const provider = providerOf(instance ? instance.driver : selection?.instanceId);
    const model = instance?.models.find((entry) => entry.slug == selection?.model);
    const descriptor = model && reasoning(model);
    const current = descriptor && getModelSelectionStringOptionValue(selection, descriptor.id);
    return {
      provider,
      model: selection?.model ?? "",
      reasoningEffort: isReasoningEffort(current)
        ? current
        : model
          ? scriptModel(provider, model).defaultReasoningEffort
          : "medium",
      ...(instance && String(instance.driver) != instance.instanceId
        ? { providerAccountId: instance.instanceId }
        : {}),
    };
  }

  /** T3 distinguishes accounts by provider instance id. Only an explicit switch can leave the current instance. */
  scriptSelection(bot: BotProfile, { runtime, providerAccountId }: AutomationSettings) {
    const target = this.#runtime(bot);
    const provider = runtime.provider ?? target.provider;
    const account =
      providerAccountId === undefined && target.provider == provider
        ? target.providerAccountId
        : providerAccountId;
    const instance = this.#providers().find((entry) => {
      if (providerOf(entry.driver) != provider) return false;
      return account == null || account == "default"
        ? entry.instanceId == String(entry.driver)
        : entry.instanceId == account;
    });
    const projectId = ProjectId.make(bot.projectId);
    if (
      !instance ||
      !instance.enabled ||
      !instance.installed ||
      !isProviderAvailable(instance) ||
      instance.status == "disabled" ||
      instance.status == "error" ||
      !resolveProjectProviderInstanceEnabled(this.#settings(), projectId, instance.instanceId)
    ) {
      throw new AgentSettingsRefused("This provider account is not available to the bot.");
    }
    const models = instance.models.toSorted(
      (a, b) => Number(b.isDefault == true) - Number(a.isDefault == true),
    );
    const requested = requestedRuntime(
      target,
      runtime,
      models.map((model) => scriptModel(provider, model)),
      [],
    );
    const slug = requested.model ?? target.model;
    const model = models.find((entry) => entry.slug == slug);
    if (!model)
      throw new AgentSettingsRefused("This model is not available on the selected account.");
    const option = reasoning(model);
    const effort = requested.reasoningEffort ?? target.reasoningEffort;
    const unchanged = instance.instanceId == bot.modelSelection?.instanceId && slug == target.model;
    const options = unchanged ? [...(bot.modelSelection?.options ?? [])] : [];
    if (
      option &&
      (runtime.reasoningEffort != null || !unchanged) &&
      option.options.some((entry) => entry.id == effort)
    ) {
      const index = options.findIndex((entry) => entry.id == option.id);
      if (index >= 0) options.splice(index, 1);
      options.push({ id: option.id, value: effort });
    }
    return { instanceId: instance.instanceId, model: slug, ...(options.length ? { options } : {}) };
  }

  workflowModels() {
    const seen = new Set<string>();
    return this.#providers().flatMap((instance) => {
      if (!instance.enabled || !isProviderAvailable(instance) || instance.status == "error")
        return [];
      const provider = providerOf(instance.driver);
      return instance.models.flatMap((model) => {
        const key = JSON.stringify([provider, model.slug]);
        if (seen.has(key)) return [];
        seen.add(key);
        const { id, name, supportedReasoningEfforts, reasoningEffortConfigurable } = scriptModel(
          provider,
          model,
        );
        return [
          {
            provider,
            id,
            name,
            efforts: reasoningEffortConfigurable ? supportedReasoningEfforts : [],
          },
        ];
      });
    });
  }

  workflowSelection(request: {
    provider: AgentProviderId | null;
    model: string | null;
    effort: string | null;
  }): ModelSelection | null {
    const preferred = this.#settings().defaultModelSelection;
    const instances = this.#providers().filter(
      (p) =>
        p.enabled &&
        isProviderAvailable(p) &&
        p.status != "error" &&
        (request.provider == null || providerOf(p.driver) == request.provider),
    );
    const available = instances.toSorted(
      (a, b) =>
        Number(b.instanceId == preferred?.instanceId) -
        Number(a.instanceId == preferred?.instanceId),
    );
    for (const instance of available) {
      const model =
        request.model != null
          ? instance.models.find((candidate) => candidate.slug == request.model)
          : instance.models.toSorted((a, b) => {
              const rank = (candidate: ServerProviderModel) =>
                preferred?.instanceId == instance.instanceId && preferred.model == candidate.slug
                  ? 2
                  : Number(candidate.isDefault == true);
              return rank(b) - rank(a);
            })[0];
      if (!model) continue;
      const descriptor = reasoning(model);
      if (request.effort && !descriptor?.options.some((opt) => opt.id == request.effort)) continue;
      const options =
        descriptor && request.effort ? [{ id: descriptor.id, value: request.effort }] : [];
      return {
        instanceId: instance.instanceId,
        model: model.slug,
        ...(options.length ? { options } : {}),
      };
    }
    return null;
  }

  list(): AgentSummary[] {
    return this.profiles().map((bot) =>
      agentSummaryOf(bot, this.#runtime(bot), this.#computerUseAllowed(bot.id)),
    );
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
