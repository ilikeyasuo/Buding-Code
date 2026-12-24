import {
  OPENBOT_BOT_ESSENTIAL_MEMORY_BUDGET_BYTES,
  type OpenBotArchivedMemory,
} from "@t3tools/contracts/openbot";
import {
  AgentMemories,
  AgentMemoryStore,
  type OpenBotDatabase,
  redactSecrets,
  serializeEssentialMemories,
} from "@t3tools/openbot-vendor";

export const BOT_ESSENTIAL_MEMORY_BUDGET_BYTES = OPENBOT_BOT_ESSENTIAL_MEMORY_BUDGET_BYTES;

const URL_IN_TEXT_PATTERN = /https?:\/\/[^\s<>"'`)\]}]+/giu;
const DEFAULT_SITE_MEMORIES_PROMPT_LIMIT = 12;

export function extractHostnamesFromText(text: string): string[] {
  if (!text) return [];
  const hosts = new Set<string>();
  for (const match of text.matchAll(URL_IN_TEXT_PATTERN)) {
    const raw = match[0].replace(/[.,;:!?]+$/u, "");
    const parsed = URL.parse(raw);
    const host = parsed?.hostname?.trim().toLowerCase();
    if (host) hosts.add(host);
  }
  return [...hosts];
}

/** T3 prepares context on every turn. OpenBot's selection, conflict and commit rules still apply. */
export class BotMemoryStore extends AgentMemoryStore {
  readonly actions: AgentMemories;
  readonly #browsingMemoryEnabled: () => boolean;

  constructor(
    database: OpenBotDatabase,
    changed: (botId: string) => void,
    report: (code: string, cause: unknown) => void,
    browsingMemoryEnabled: () => boolean = () => true,
    memoryLimit?: () => number,
  ) {
    super(database, memoryLimit);
    this.#browsingMemoryEnabled = browsingMemoryEnabled;
    this.actions = new AgentMemories({
      store: { database },
      conversation: {
        requireKnownAgent: (id) => ({ id }),
        publicThreadId: (_botId, threadId) => threadId,
        unloadAgentThreads: () => {},
      },
      emit: (event) => {
        if (event.type == "memories-changed") changed(event.agentId);
      },
      emitError: report,
      ...(memoryLimit ? { limit: memoryLimit } : {}),
    });
  }

  listWithSelection(botId: string) {
    const selections = new Map(this.listSelections(botId).map((entry) => [entry.memoryId, entry]));
    return this.list(botId).map((memory) => {
      const selection = selections.get(memory.id);
      if (!selection) throw new Error("Missing memory selection.");
      return {
        ...memory,
        inclusion: selection.inclusion,
        userControlled: selection.userControlled,
        revision: selection.revision,
      };
    });
  }

  listArchivedMemories(botId: string): OpenBotArchivedMemory[] {
    return this.listArchived(botId).map((memory) => ({
      id: memory.id,
      text: memory.text,
      origin: memory.origin,
      sourceTurnId: memory.sourceTurnId,
      ...(memory.site !== undefined ? { site: memory.site } : {}),
      createdAt: memory.createdAt,
      updatedAt: memory.updatedAt,
      archivedAt: memory.archivedAt,
    }));
  }

  archiveMemory(botId: string, memoryId: string): boolean {
    return this.archive(botId, memoryId);
  }

  restoreMemory(botId: string, memoryId: string): "restored" | "missing" | "full" {
    return this.restore(botId, memoryId);
  }

  essentialBytes(botId: string) {
    return this.selectionState(botId).usedBytes;
  }

  essentialBlock(botId: string) {
    const raw = this.actions.essentialFor(botId);
    const entries = this.#browsingMemoryEnabled() ? raw : raw.filter((memory) => !memory.site);
    return entries.length ? serializeEssentialMemories(entries) : null;
  }

  siteMemoriesForHost(
    botId: string,
    hostname: string,
    limit?: number,
  ): Array<{ readonly id: string; readonly site: string; readonly text: string }> {
    if (!this.#browsingMemoryEnabled()) return [];
    return this.forHost(botId, hostname, limit).flatMap(({ id, site, text }) =>
      site ? [{ id, site, text: redactSecrets(text) }] : [],
    );
  }

  siteMemoriesBlock(
    botId: string,
    hostnames: ReadonlyArray<string>,
    limit = DEFAULT_SITE_MEMORIES_PROMPT_LIMIT,
  ): string | null {
    if (!this.#browsingMemoryEnabled() || hostnames.length === 0) return null;
    const seenHosts = new Set<string>();
    const seenIds = new Set<string>();
    const entries: Array<{ readonly site: string; readonly text: string }> = [];
    for (const rawHost of hostnames) {
      const host = rawHost.trim().toLowerCase();
      if (!host || seenHosts.has(host)) continue;
      seenHosts.add(host);
      for (const item of this.siteMemoriesForHost(botId, host, limit)) {
        if (seenIds.has(item.id)) continue;
        seenIds.add(item.id);
        entries.push({ site: item.site, text: item.text });
        if (entries.length >= limit) break;
      }
      if (entries.length >= limit) break;
    }
    if (entries.length === 0) return null;
    return [
      "<openbot_site_memories>",
      "Site-specific memories matching active URLs or browser tabs:",
      ...entries.map((entry) => `- [${entry.site}] ${entry.text}`),
      "</openbot_site_memories>",
    ].join("\n");
  }

  createWithInclusion(botId: string, text: string, inclusion?: "essential" | "searchable") {
    return this.withMemoryTransaction(() => {
      const created = this.createManual(botId, text);
      if (inclusion) this.setInclusion(botId, created.id, inclusion);
      return created;
    });
  }

  setInclusion(
    botId: string,
    memoryId: string,
    inclusion: "essential" | "searchable" | "automatic",
    revision?: number,
  ) {
    const current = this.getSelection(botId, memoryId);
    if (!current) throw new Error("That memory no longer exists.");
    this.setInclusions(
      botId,
      [{ memoryId, inclusion, expectedRevision: revision ?? current.revision }],
      "user",
    );
  }
}
