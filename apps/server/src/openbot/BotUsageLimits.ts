import type { ModelSelection } from "@t3tools/contracts";

import type { BotProfile } from "./BotRegistry.ts";

/** What a bot's next channel turn runs on while its own model may be at its usage limit. */
export type BotModelChoice =
  | { readonly _tag: "own"; readonly selection: ModelSelection }
  | { readonly _tag: "backup"; readonly selection: ModelSelection; readonly own: ModelSelection }
  | { readonly _tag: "held"; readonly until: number }
  | { readonly _tag: "none" };

/**
 * The provider instances channel turns found at their usage limit, until the reset each named.
 * A limit belongs to the provider account, so every model on that instance waits.
 */
export class BotUsageLimits {
  readonly #until = new Map<string, number>();
  readonly #tries = new Map<string, { instanceId: string; model: string; until: number }>();
  readonly #now: () => number;

  constructor(now: () => number) {
    this.#now = now;
  }

  limit(instanceId: string, resetAt: number): void {
    if (resetAt > this.#now()) this.#until.set(instanceId, resetAt);
  }

  limited(bot: BotProfile): boolean {
    return bot.modelSelection !== null && this.#limited(bot.modelSelection.instanceId) !== null;
  }

  retry(bot: BotProfile): void {
    const own = bot.modelSelection;
    if (!own) return;
    const until = this.#limited(own.instanceId);
    if (until !== null)
      this.#tries.set(bot.id, { instanceId: own.instanceId, model: own.model, until });
  }

  /** A fresh user request allows one attempt without lifting the limit for the whole account. */
  take(bot: BotProfile): BotModelChoice {
    const choice = this.choose(bot);
    this.#tries.delete(bot.id);
    return choice;
  }

  #limited(instanceId: string): number | null {
    const until = this.#until.get(instanceId);
    if (until === undefined) return null;
    if (until > this.#now()) return until;
    this.#until.delete(instanceId);
    for (const [id, instance] of this.#tries) {
      if (instance.instanceId === instanceId) this.#tries.delete(id);
    }
    return null;
  }

  choose(bot: BotProfile, background = false): BotModelChoice {
    const own = bot.modelSelection;
    if (own === null) return { _tag: "none" };
    const until = this.#limited(own.instanceId);
    const retry = this.#tries.get(bot.id);
    if (
      until === null ||
      (!background &&
        retry?.instanceId == own.instanceId &&
        retry.model == own.model &&
        retry.until == until)
    ) {
      return { _tag: "own", selection: own };
    }
    const backups = bot.backupModels;
    const backup = backups?.automatic
      ? backups.order.find(
          (choice) =>
            choice.instanceId !== own.instanceId && this.#limited(choice.instanceId) === null,
        )
      : undefined;
    return backup ? { _tag: "backup", selection: backup, own } : { _tag: "held", until };
  }

  /** The next time a limit ends, so held work can start again then. */
  nextReset(): number | null {
    const now = this.#now();
    const ends = [...this.#until.values()].filter((until) => until > now);
    return ends.length === 0 ? null : Math.min(...ends);
  }
}
