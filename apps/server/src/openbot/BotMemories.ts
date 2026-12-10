import { OPENBOT_BOT_ESSENTIAL_MEMORY_BUDGET_BYTES } from "@t3tools/contracts";
import {
  DEFAULT_AGENT_MEMORY_LIMIT,
  type MemoryEntry,
  MemoryStore,
  type MemoryTables,
  type OpenBotDatabase,
} from "@t3tools/openbot-vendor";

export const BOT_ESSENTIAL_MEMORY_BUDGET_BYTES = OPENBOT_BOT_ESSENTIAL_MEMORY_BUDGET_BYTES;

export type BotMemoryInclusion = "essential" | "searchable";

export interface BotMemoryEntry {
  readonly id: string;
  readonly text: string;
  readonly origin: "automatic" | "manual";
  readonly inclusion: BotMemoryInclusion;
  readonly createdAt: string;
  readonly updatedAt: string;
}

const TABLES: MemoryTables = {
  table: "projection_agent_memories",
  ownerColumn: "agent_id",
  ownerKey: "agentId",
  aggregateType: "agent-memory",
  limit: () => DEFAULT_AGENT_MEMORY_LIMIT,
  limitMessage: (limit) => `A bot can keep at most ${limit} memories.`,
  siteColumn: true,
};

const utf8Bytes = (value: string) => new TextEncoder().encode(value).byteLength;

const essentialBlockBytes = (texts: ReadonlyArray<string>): number => {
  if (texts.length == 0) return 0;
  return utf8Bytes(
    `<agent_memories count="${texts.length}">\n${JSON.stringify(texts)}\n</agent_memories>`,
  );
};

const UNSPACED_SCRIPT =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;

function ftsQueryOf(query: string): string | null {
  const tokens = query
    .trim()
    .split(/\s+/)
    .map((part) => part.replace(/[^\p{L}\p{N}_]+/gu, ""))
    .filter((part) => part.length > 0 && !UNSPACED_SCRIPT.test(part));
  if (tokens.length == 0) return null;
  return tokens.map((token) => `"${token}"*`).join(" AND ");
}

/** A bot's persistent memories: always-included (essential, <= 8KB) and FTS5 searchable. */
export class BotMemoryStore extends MemoryStore {
  constructor(database: OpenBotDatabase) {
    super(database, TABLES);
  }

  listWithSelection(botId: string): BotMemoryEntry[] {
    const selections = this.#selectionMap(botId);
    return super.list(botId).map((memory) => this.#withSelection(memory, selections));
  }

  essential(botId: string): BotMemoryEntry[] {
    return this.listWithSelection(botId).filter((memory) => memory.inclusion == "essential");
  }

  essentialBytes(botId: string): number {
    return essentialBlockBytes(this.essential(botId).map((memory) => memory.text));
  }

  essentialBlock(botId: string): string | null {
    const texts = this.essential(botId).map((memory) => memory.text);
    if (texts.length == 0) return null;
    return `<agent_memories count="${texts.length}">\n${JSON.stringify(texts)}\n</agent_memories>`;
  }

  createWithInclusion(botId: string, text: string, inclusion?: BotMemoryInclusion): BotMemoryEntry {
    if (inclusion == "essential" && !this.#fitsEssential(botId, "", text)) {
      throw new Error(
        `Always-included memories cannot exceed ${BOT_ESSENTIAL_MEMORY_BUDGET_BYTES} bytes.`,
      );
    }
    const chosen: BotMemoryInclusion =
      inclusion ?? (this.#fitsEssential(botId, "", text) ? "essential" : "searchable");
    const created = super.createManual(botId, text);
    this.setInclusion(botId, created.id, chosen);
    return { ...this.#base(created), inclusion: chosen };
  }

  saveFromTool(botId: string, text: string, inclusion?: BotMemoryInclusion): BotMemoryEntry {
    if (inclusion == "essential" && !this.#fitsEssential(botId, "", text)) {
      throw new Error(
        `Always-included memories cannot exceed ${BOT_ESSENTIAL_MEMORY_BUDGET_BYTES} bytes.`,
      );
    }
    const chosen: BotMemoryInclusion =
      inclusion ?? (this.#fitsEssential(botId, "", text) ? "essential" : "searchable");
    const created = super.save(botId, { text, origin: "automatic", sourceTurnId: null });
    this.setInclusion(botId, created.id, chosen);
    return { ...this.#base(created), inclusion: chosen };
  }

  updateText(botId: string, memoryId: string, text: string): BotMemoryEntry {
    const current = this.#selectionFor(memoryId);
    if (current == "essential" && !this.#fitsEssential(botId, memoryId, text)) {
      throw new Error(
        `Always-included memories cannot exceed ${BOT_ESSENTIAL_MEMORY_BUDGET_BYTES} bytes.`,
      );
    }
    const updated = super.updateManual(botId, memoryId, text);
    return { ...this.#base(updated), inclusion: current };
  }

  setInclusion(botId: string, memoryId: string, inclusion: BotMemoryInclusion): BotMemoryEntry {
    const current = super.get(botId, memoryId);
    if (!current) throw new Error("That memory no longer exists.");
    if (inclusion == "essential" && !this.#fitsEssential(botId, memoryId, current.text)) {
      throw new Error(
        `Always-included memories cannot exceed ${BOT_ESSENTIAL_MEMORY_BUDGET_BYTES} bytes.`,
      );
    }
    this.database.connection
      .prepare(
        `INSERT INTO agent_memory_selections(memory_id, inclusion, user_controlled)
         VALUES (?, ?, 1)
         ON CONFLICT(memory_id) DO UPDATE SET inclusion = excluded.inclusion, user_controlled = 1, revision = revision + 1`,
      )
      .run(memoryId, inclusion);
    return { ...this.#base(current), inclusion };
  }

  search(botId: string, query: string, limit = 20): BotMemoryEntry[] {
    const trimmed = query.trim();
    const bounded = Math.max(1, Math.min(100, limit));
    if (trimmed.length == 0) return this.listWithSelection(botId).slice(0, bounded);
    const selections = this.#selectionMap(botId);
    const fts = ftsQueryOf(trimmed);
    const ftsIds = new Set<string>();
    const results: BotMemoryEntry[] = [];
    if (fts !== null) {
      const rows = this.database.connection
        .prepare(
          `SELECT m.memory_id, m.text, m.origin, m.created_at, m.updated_at
           FROM agent_memory_search s
           JOIN projection_agent_memories m ON m.rowid = s.rowid
           WHERE m.agent_id = ? AND agent_memory_search MATCH ?
           ORDER BY bm25(agent_memory_search), m.updated_at DESC
           LIMIT ?`,
        )
        .all(botId, fts, bounded) as Array<Record<string, unknown>>;
      for (const row of rows) {
        const id = String(row.memory_id);
        ftsIds.add(id);
        results.push({
          id,
          text: String(row.text),
          origin: row.origin == "manual" ? "manual" : "automatic",
          inclusion: selections.get(id) ?? "searchable",
          createdAt: String(row.created_at),
          updatedAt: String(row.updated_at),
        });
      }
    }
    if (results.length < bounded) {
      const words = trimmed.toLocaleLowerCase().split(/\s+/).filter(Boolean);
      for (const memory of this.listWithSelection(botId)) {
        if (ftsIds.has(memory.id)) continue;
        const lower = memory.text.toLocaleLowerCase();
        if (words.every((word) => lower.includes(word))) {
          results.push(memory);
          if (results.length >= bounded) break;
        }
      }
    }
    return results;
  }

  #fitsEssential(botId: string, memoryId: string, text: string): boolean {
    const others = this.essential(botId)
      .filter((memory) => memory.id != memoryId)
      .map((memory) => memory.text);
    return essentialBlockBytes([...others, text]) <= BOT_ESSENTIAL_MEMORY_BUDGET_BYTES;
  }

  #selectionMap(botId: string): Map<string, BotMemoryInclusion> {
    const rows = this.database.connection
      .prepare(
        `SELECT s.memory_id, s.inclusion
         FROM agent_memory_selections s
         JOIN projection_agent_memories m ON m.memory_id = s.memory_id
         WHERE m.agent_id = ?`,
      )
      .all(botId) as Array<Record<string, unknown>>;
    const map = new Map<string, BotMemoryInclusion>();
    for (const row of rows) {
      map.set(String(row.memory_id), row.inclusion == "essential" ? "essential" : "searchable");
    }
    return map;
  }

  #selectionFor(memoryId: string): BotMemoryInclusion {
    const row = this.database.connection
      .prepare("SELECT inclusion FROM agent_memory_selections WHERE memory_id = ?")
      .get(memoryId) as Record<string, unknown> | undefined;
    return row?.inclusion == "essential" ? "essential" : "searchable";
  }

  #base(memory: MemoryEntry) {
    return {
      id: memory.id,
      text: memory.text,
      origin: memory.origin,
      createdAt: memory.createdAt,
      updatedAt: memory.updatedAt,
    };
  }

  #withSelection(
    memory: MemoryEntry,
    selections: ReadonlyMap<string, BotMemoryInclusion>,
  ): BotMemoryEntry {
    return {
      ...this.#base(memory),
      inclusion: selections.get(memory.id) ?? "searchable",
    };
  }
}
