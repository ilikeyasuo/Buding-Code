import { OPENBOT_BOT_ESSENTIAL_MEMORY_BUDGET_BYTES } from "@t3tools/contracts";
import {
  AgentMemories,
  AgentMemoryStore,
  type OpenBotDatabase,
  serializeEssentialMemories,
} from "@t3tools/openbot-vendor";

export const BOT_ESSENTIAL_MEMORY_BUDGET_BYTES = OPENBOT_BOT_ESSENTIAL_MEMORY_BUDGET_BYTES;

/** T3 prepares context on every turn. OpenBot's selection, conflict and commit rules still apply. */
export class BotMemoryStore extends AgentMemoryStore {
  readonly actions: AgentMemories;
  readonly #browsingMemoryEnabled: () => boolean;

  constructor(
    database: OpenBotDatabase,
    changed: (botId: string) => void,
    report: (code: string, cause: unknown) => void,
    browsingMemoryEnabled: () => boolean = () => true,
  ) {
    super(database);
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

  essentialBytes(botId: string) {
    return this.selectionState(botId).usedBytes;
  }

  essentialBlock(botId: string) {
    const raw = this.actions.essentialFor(botId);
    const entries = this.#browsingMemoryEnabled() ? raw : raw.filter((memory) => !memory.site);
    return entries.length ? serializeEssentialMemories(entries) : null;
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
