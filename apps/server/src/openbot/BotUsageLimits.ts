import type * as NodeSqlite from "node:sqlite";
import type { ModelSelection } from "@t3tools/contracts";

import type { BotProfile } from "./BotRegistry.ts";

/** What a bot's next channel turn runs on while its own model may be at its usage limit. */
export type BotModelChoice =
  | { readonly _tag: "own"; readonly selection: ModelSelection }
  | { readonly _tag: "backup"; readonly selection: ModelSelection; readonly own: ModelSelection }
  | { readonly _tag: "held"; readonly until: number }
  | { readonly _tag: "none" };

type LimitKey = Pick<ModelSelection, "instanceId" | "model">;

const keyOf = (choice: LimitKey) => `${choice.instanceId}\u0000${choice.model}`;

/** A T3 instance identifies the account. Its models may have independent reset windows. */
export class BotUsageLimits {
  readonly #until = new Map<string, number>();
  readonly #tries = new Map<string, { key: string; until: number }>();
  readonly #now: () => number;
  readonly #db: NodeSqlite.DatabaseSync;

  constructor(now: () => number, database: NodeSqlite.DatabaseSync) {
    this.#now = now;
    this.#db = database;
    database.exec(`CREATE TABLE IF NOT EXISTS t3_bot_model_limits (
      instance_id TEXT NOT NULL, model TEXT NOT NULL, reset_at INTEGER NOT NULL,
      PRIMARY KEY(instance_id, model)
    )`);
    database.prepare("DELETE FROM t3_bot_model_limits WHERE reset_at <= ?").run(now());
    for (const row of database.prepare("SELECT * FROM t3_bot_model_limits").all()) {
      this.#until.set(`${row.instance_id}\u0000${row.model}`, Number(row.reset_at));
    }
  }

  limit(choice: LimitKey, resetAt: number): void {
    const key = keyOf(choice);
    if (
      !Number.isFinite(resetAt) ||
      resetAt <= this.#now() ||
      resetAt <= (this.#until.get(key) ?? 0)
    )
      return;
    this.#db
      .prepare("INSERT OR REPLACE INTO t3_bot_model_limits VALUES (?, ?, ?)")
      .run(choice.instanceId, choice.model, resetAt);
    this.#until.set(key, resetAt);
  }

  limited(bot: BotProfile): boolean {
    return bot.modelSelection !== null && this.#limited(bot.modelSelection) !== null;
  }

  retry(bot: BotProfile): void {
    const own = bot.modelSelection;
    if (!own) return;
    const until = this.#limited(own);
    if (until !== null) this.#tries.set(bot.id, { key: keyOf(own), until });
  }

  /** A fresh user request allows one attempt without lifting the limit for the whole account. */
  take(bot: BotProfile): BotModelChoice {
    const choice = this.choose(bot);
    this.#tries.delete(bot.id);
    return choice;
  }

  #limited(selection: LimitKey): number | null {
    const key = keyOf(selection);
    const until = this.#until.get(key);
    if (until === undefined) return null;
    if (until > this.#now()) return until;
    this.#until.delete(key);
    this.#db
      .prepare("DELETE FROM t3_bot_model_limits WHERE instance_id = ? AND model = ?")
      .run(selection.instanceId, selection.model);
    for (const [id, attempt] of this.#tries) {
      if (attempt.key == key) this.#tries.delete(id);
    }
    return null;
  }

  choose(bot: BotProfile, background = false): BotModelChoice {
    const own = bot.modelSelection;
    if (own === null) return { _tag: "none" };
    const until = this.#limited(own);
    const retry = this.#tries.get(bot.id);
    if (until === null || (!background && retry?.key == keyOf(own) && retry.until == until)) {
      return { _tag: "own", selection: own };
    }
    const backups = bot.backupModels;
    const backup = backups?.automatic
      ? backups.order.find(
          (choice) => keyOf(choice) != keyOf(own) && this.#limited(choice) === null,
        )
      : undefined;
    return backup ? { _tag: "backup", selection: backup, own } : { _tag: "held", until };
  }

  resets(): readonly number[] {
    return [...new Set(this.#until.values())].filter((until) => until > this.#now());
  }
}
