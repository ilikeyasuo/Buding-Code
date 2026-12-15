import type * as NodeSqlite from "node:sqlite";
import type { ModelSelection, ServerProvider, ServerProviderUsageWindow } from "@t3tools/contracts";
import {
  pickPoolAccount,
  pickSpreadPoolAccount,
  type PoolCandidate,
} from "@t3tools/openbot-vendor";

import type { BotProfile, BotRegistry } from "./BotRegistry.ts";

/** What a bot's next channel turn runs on while its own model may be at its usage limit. */
export type BotModelChoice =
  | { readonly _tag: "own"; readonly selection: ModelSelection }
  | { readonly _tag: "backup"; readonly selection: ModelSelection; readonly own: ModelSelection }
  | { readonly _tag: "held"; readonly until: number }
  | { readonly _tag: "none" };

type LimitKey = Pick<ModelSelection, "instanceId" | "model">;

const keyOf = (choice: LimitKey) => `${choice.instanceId}\u0000${choice.model}`;

function poolCandidate(provider: ServerProvider, model: string): PoolCandidate {
  const windows =
    provider.usageLimits?.windows.filter(
      (w) => !w.modelIds?.length || w.modelIds.includes(model),
    ) ?? [];
  const windowOf = (window: ServerProviderUsageWindow | undefined) =>
    window
      ? {
          usedPercent: window.usedPercent,
          windowDurationMins: window.windowDurationMins ?? null,
          resetsAt: window.resetsAt === undefined ? null : Date.parse(window.resetsAt) / 1000,
        }
      : null;
  const primary = windows.find((w) => w.kind == "session") ?? windows[0];
  const secondary = windows.find((w) => w !== primary);
  return {
    accountId: provider.instanceId,
    reading: primary ? { primary: windowOf(primary), secondary: windowOf(secondary) } : null,
  };
}

/** A T3 instance identifies the account. Its models may have independent reset windows. */
export class BotUsageLimits {
  readonly #until = new Map<string, number>();
  readonly #tries = new Map<string, { key: string; until: number }>();
  readonly #now: () => number;
  readonly #db: NodeSqlite.DatabaseSync;
  readonly #bots: BotRegistry;
  readonly #assigned = new Map<string, ModelSelection>();
  readonly #inUse = new Map<string, string>();

  constructor(now: () => number, database: NodeSqlite.DatabaseSync, bots: BotRegistry) {
    this.#bots = bots;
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
    const own = bot.modelSelection;
    return own !== null && this.#limited(own) !== null && this.#pooled(bot, own) === undefined;
  }

  retry(bot: BotProfile): void {
    const own = bot.modelSelection;
    if (!own) return;
    const until = this.#limited(own);
    if (until !== null) this.#tries.set(bot.id, { key: keyOf(own), until });
  }

  /** A fresh user request allows one attempt without lifting the limit for the whole account. */
  take(bot: BotProfile, background = false): BotModelChoice {
    const choice = this.choose(bot, background);
    if (!background) this.#tries.delete(bot.id);
    if (choice._tag == "own" || choice._tag == "backup") {
      const pool = this.#bots.accountPool(bot, choice.selection);
      if (pool) {
        this.#assigned.set(bot.id, choice.selection);
        this.#inUse.set(pool.driver, choice.selection.instanceId);
      } else this.#assigned.delete(bot.id);
    }
    return choice;
  }

  continueChat(
    projectId: string,
    failed: ModelSelection,
    resetAt: string | null,
  ): ModelSelection | undefined {
    const record = this.#bots.forProject(projectId);
    if (!record) return;
    const bot = this.#bots.profile(record.id);
    if (!bot?.modelSelection) return;
    const models = bot.backupModels?.automatic
      ? [bot.modelSelection, ...bot.backupModels.order]
      : [bot.modelSelection];
    const eligible = models.some(
      (model) =>
        keyOf(model) == keyOf(failed) ||
        (model.model == failed.model &&
          this.#bots
            .accountPool(bot, model)
            ?.members.some((provider) => provider.instanceId == failed.instanceId)),
    );
    if (!eligible) return;
    const now = this.#now();
    const reset = resetAt == null ? Number.NaN : Date.parse(resetAt);
    this.limit(failed, Number.isFinite(reset) && reset > now ? reset : now + 15 * 60_000);
    const next = this.take(bot, true);
    if ((next._tag == "backup" || next._tag == "own") && keyOf(next.selection) != keyOf(failed))
      return next.selection;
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

  #pooled(bot: BotProfile, own: ModelSelection) {
    const pool = this.#bots.accountPool(bot, own);
    if (!pool) return;
    const candidates = pool.members
      .filter(
        (account) =>
          !account.usageLimits?.zeroSpendCap &&
          this.#limited({ instanceId: account.instanceId, model: own.model }) === null,
      )
      .map((account) => poolCandidate(account, own.model));
    const now = this.#now() / 1000;
    let accountId: string | null;
    if (pool.strategy == "fillFirst") {
      accountId = pickPoolAccount(candidates, this.#inUse.get(pool.driver) ?? own.instanceId, now);
    } else {
      const counts = new Map<string, number>();
      for (const agent of this.#bots.profiles()) {
        if (agent.id == bot.id) continue;
        const id = (this.#assigned.get(agent.id) ?? agent.modelSelection)?.instanceId;
        if (id) counts.set(id, (counts.get(id) ?? 0) + 1);
      }
      const current = this.#assigned.get(bot.id)?.instanceId ?? own.instanceId;
      accountId = pickSpreadPoolAccount(candidates, current, now, (id) => counts.get(id) ?? 0);
    }
    const account = pool.members.find((item) => item.instanceId == accountId);
    if (account) return { ...own, instanceId: account.instanceId };
  }

  choose(bot: BotProfile, background = false): BotModelChoice {
    const own = bot.modelSelection;
    if (own === null) return { _tag: "none" };
    const until = this.#limited(own);
    const retry = this.#tries.get(bot.id);
    const pooled = this.#pooled(bot, own);
    if (pooled && pooled.instanceId != own.instanceId)
      return { _tag: "backup", selection: pooled, own };
    if (until === null || (!background && retry?.key == keyOf(own) && retry.until == until)) {
      return { _tag: "own", selection: own };
    }
    const backups = bot.backupModels;
    const backup = backups?.automatic
      ? backups.order
          .map((choice) => this.#pooled(bot, choice) ?? choice)
          .find((choice) => keyOf(choice) != keyOf(own) && this.#limited(choice) === null)
      : undefined;
    return backup ? { _tag: "backup", selection: backup, own } : { _tag: "held", until };
  }

  resets(): readonly number[] {
    return [...new Set(this.#until.values())].filter((until) => until > this.#now());
  }
}
