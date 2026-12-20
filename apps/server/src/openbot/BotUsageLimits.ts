import type * as NodeSqlite from "node:sqlite";
import type { ModelSelection, ServerProvider, ServerProviderUsageWindow } from "@t3tools/contracts";
import {
  pickPoolAccount,
  pickSpreadPoolAccount,
  type PoolCandidate,
} from "@t3tools/openbot-vendor";
import * as Schema from "effect/Schema";

import type { BotProfile, BotRegistry } from "./BotRegistry.ts";

const parseJsonUnknown = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown));
const encodeJsonUnknown = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const DEFAULT_USAGE_LIMIT_COOLDOWN_MS = 15 * 60_000;
const DEFAULT_CONTEXT_CHARACTERS = 120_000;

const USAGE_LIMIT_ERROR_PATTERN =
  /(?:\b429\b|\busage[_ ]?limit|\brate[_ ]?limit|\btoo many requests\b|\bquota\b|\binsufficient[_ ]?quota\b|\bresource[_ ]?exhausted\b)/i;
const EARLY_TRANSIENT_PROVIDER_ERROR_PATTERN =
  /(?:\b502\b|\b503\b|\b504\b|\b529\b|\boverloaded\b|\brate[_ ]?limit|\bservice unavailable\b|\btemporarily unavailable\b|\bbad gateway\b|\bgateway timeout\b)/i;
const ISO_TIMESTAMP_PATTERN =
  /\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})\b/;

export function isUsageLimitError(message: string | null | undefined): boolean {
  return (
    typeof message === "string" && message.length > 0 && USAGE_LIMIT_ERROR_PATTERN.test(message)
  );
}

export function isEarlyTransientProviderError(message: string | null | undefined): boolean {
  return (
    typeof message === "string" &&
    message.length > 0 &&
    EARLY_TRANSIENT_PROVIDER_ERROR_PATTERN.test(message)
  );
}

export function parseUsageLimitResetAt(message: string | null | undefined): string | null {
  if (typeof message !== "string") return null;
  const match = ISO_TIMESTAMP_PATTERN.exec(message);
  if (!match) return null;
  const parsed = Date.parse(match[0]);
  return Number.isFinite(parsed) ? match[0] : null;
}

/** What a bot's next channel turn runs on while its own model may be at its usage limit. */
export type BotModelChoice =
  | { readonly _tag: "own"; readonly selection: ModelSelection }
  | { readonly _tag: "backup"; readonly selection: ModelSelection; readonly own: ModelSelection }
  | { readonly _tag: "held"; readonly until: number }
  | { readonly _tag: "none" };

type LimitKey = Pick<ModelSelection, "instanceId" | "model">;

interface ThreadContextCharacters {
  sessionKey: string | null;
  characters: number;
  turns: number;
}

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

interface ActiveBackupState {
  readonly selection: ModelSelection;
  readonly own: ModelSelection;
  readonly until: number;
}

const parseModelSelection = (raw: unknown): ModelSelection | null => {
  if (typeof raw !== "string" || raw.length === 0) return null;
  try {
    const parsed = parseJsonUnknown(raw) as Partial<ModelSelection> | null;
    if (
      parsed &&
      typeof parsed === "object" &&
      typeof parsed.instanceId === "string" &&
      typeof parsed.model === "string"
    ) {
      return parsed as ModelSelection;
    }
  } catch {
    return null;
  }
  return null;
};

/** A T3 instance identifies the account. Its models may have independent reset windows. */
export class BotUsageLimits {
  readonly #until = new Map<string, number>();
  readonly #tries = new Map<string, { key: string; until: number }>();
  readonly #now: () => number;
  readonly #db: NodeSqlite.DatabaseSync | null;
  readonly #bots: BotRegistry;
  readonly #assigned = new Map<string, ModelSelection>();
  readonly #inUse = new Map<string, string>();
  readonly #onBackup = new Map<string, ActiveBackupState>();
  readonly #contextChars = new Map<string, ThreadContextCharacters>();

  constructor(
    now: () => number,
    database: NodeSqlite.DatabaseSync | null | undefined,
    bots: BotRegistry,
  ) {
    this.#bots = bots;
    this.#now = now;
    this.#db = database ?? null;
    if (this.#db) {
      this.#db.exec(`CREATE TABLE IF NOT EXISTS t3_bot_model_limits (
        instance_id TEXT NOT NULL, model TEXT NOT NULL, reset_at INTEGER NOT NULL,
        PRIMARY KEY(instance_id, model)
      );
      CREATE TABLE IF NOT EXISTS t3_openbot_usage_backup_state (
        bot_id TEXT PRIMARY KEY,
        backup_json TEXT NOT NULL,
        own_json TEXT NOT NULL,
        until_ms INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      )`);
      this.#db.prepare("DELETE FROM t3_bot_model_limits WHERE reset_at <= ?").run(now());
      for (const row of this.#db.prepare("SELECT * FROM t3_bot_model_limits").all()) {
        this.#until.set(`${row.instance_id}\u0000${row.model}`, Number(row.reset_at));
      }
      this.#db.prepare("DELETE FROM t3_openbot_usage_backup_state WHERE until_ms <= ?").run(now());
      for (const row of this.#db.prepare("SELECT * FROM t3_openbot_usage_backup_state").all()) {
        const selection = parseModelSelection(row.backup_json);
        const own = parseModelSelection(row.own_json);
        const until = Number(row.until_ms);
        if (selection && own && Number.isFinite(until) && until > now()) {
          this.#onBackup.set(String(row.bot_id), { selection, own, until });
        }
      }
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
      ?.prepare("INSERT OR REPLACE INTO t3_bot_model_limits VALUES (?, ?, ?)")
      .run(choice.instanceId, choice.model, resetAt);
    this.#until.set(key, resetAt);
    for (const [driver, instanceId] of this.#inUse) {
      if (instanceId == choice.instanceId) this.#inUse.delete(driver);
    }
    for (const [botId, assigned] of this.#assigned) {
      if (keyOf(assigned) == key) this.#assigned.delete(botId);
    }
  }

  /** Persist a cooldown timestamp for a limited provider account/model and return its expiry. */
  recordUsageLimit(choice: LimitKey, resetAt?: string | number | null): number {
    const now = this.#now();
    const parsed =
      typeof resetAt === "number"
        ? resetAt
        : typeof resetAt === "string"
          ? Date.parse(resetAt)
          : Number.NaN;
    const until =
      Number.isFinite(parsed) && parsed > now ? parsed : now + DEFAULT_USAGE_LIMIT_COOLDOWN_MS;
    this.limit(choice, until);
    return this.#until.get(keyOf(choice)) ?? until;
  }

  isLimited(choice: LimitKey): boolean {
    return this.#limited(choice) !== null;
  }

  cooldownUntil(choice: LimitKey): number | null {
    return this.#limited(choice);
  }

  limited(bot: BotProfile): boolean {
    return this.choose(bot, true)._tag === "held";
  }

  /** Persist an active backup model assignment for a bot across restarts. */
  activateBackup(bot: BotProfile, selection: ModelSelection, until: number): void {
    const own = bot.modelSelection;
    if (!own) return;
    const now = this.#now();
    const effectiveUntil =
      Number.isFinite(until) && until > now ? until : now + DEFAULT_USAGE_LIMIT_COOLDOWN_MS;
    this.#onBackup.set(bot.id, { selection, own, until: effectiveUntil });
    this.#db
      ?.prepare(
        `INSERT OR REPLACE INTO t3_openbot_usage_backup_state (
           bot_id, backup_json, own_json, until_ms, updated_at
         ) VALUES (?, ?, ?, ?, ?)`,
      )
      .run(bot.id, encodeJsonUnknown(selection), encodeJsonUnknown(own), effectiveUntil, now);
    this.#recordAssignment(bot, selection);
  }

  activeBackup(botId: string): ActiveBackupState | null {
    const entry = this.#onBackup.get(botId);
    if (!entry) return null;
    if (entry.until <= this.#now()) {
      this.clearBackup(botId);
      return null;
    }
    return entry;
  }

  clearBackup(botId: string): boolean {
    const existed = this.#onBackup.delete(botId);
    this.#db?.prepare("DELETE FROM t3_openbot_usage_backup_state WHERE bot_id = ?").run(botId);
    return existed;
  }

  /** Pick a healthy backup candidate for manual user-approved failover even when automatic is false. */
  chooseManualBackup(bot: BotProfile, tried?: ReadonlySet<string>): ModelSelection | null {
    const own = bot.modelSelection;
    if (own === null || !bot.backupModels?.order.length) return null;
    for (const backup of bot.backupModels.order) {
      const candidate = this.selectHealthyPoolAccount(bot, backup) ?? backup;
      if (
        keyOf(candidate) != keyOf(own) &&
        !tried?.has(keyOf(candidate)) &&
        this.#limited(candidate) === null
      ) {
        return candidate;
      }
    }
    return null;
  }

  /** Pick a healthy automatic backup model or alternate pool account for fallback retries. */
  chooseBackup(bot: BotProfile, tried?: ReadonlySet<string>): ModelSelection | null {
    const own = bot.modelSelection;
    if (own === null) return null;
    if (bot.backupModels?.automatic) {
      for (const backup of bot.backupModels.order) {
        const candidate = this.selectHealthyPoolAccount(bot, backup) ?? backup;
        if (
          keyOf(candidate) != keyOf(own) &&
          !tried?.has(keyOf(candidate)) &&
          this.#limited(candidate) === null
        ) {
          this.#recordAssignment(bot, candidate);
          return candidate;
        }
      }
    }
    const excluded = new Set<string>([own.instanceId]);
    if (tried) {
      for (const entry of tried) {
        const sep = entry.indexOf("\u0000");
        if (sep > 0 && entry.slice(sep + 1) == own.model) {
          excluded.add(entry.slice(0, sep));
        }
      }
    }
    const otherPool = this.selectHealthyPoolAccount(bot, own, excluded);
    if (otherPool !== null && !tried?.has(keyOf(otherPool))) {
      this.#recordAssignment(bot, otherPool);
      return otherPool;
    }
    return null;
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
      this.#recordAssignment(bot, choice.selection);
    }
    return choice;
  }

  /** Pick the next healthy account from the configured pool using OpenBot's pool priority rules. */
  selectHealthyPoolAccount(
    bot: BotProfile,
    selection: ModelSelection,
    excludedInstanceIds?: ReadonlySet<string>,
  ): ModelSelection | null {
    const pool = this.#bots.accountPool(bot, selection);
    if (!pool) return null;
    const candidates = pool.members
      .filter(
        (account) =>
          !account.usageLimits?.zeroSpendCap &&
          !excludedInstanceIds?.has(account.instanceId) &&
          this.#limited({ instanceId: account.instanceId, model: selection.model }) === null,
      )
      .map((account) => poolCandidate(account, selection.model));
    if (candidates.length === 0) return null;
    const now = this.#now() / 1000;
    let accountId: string | null;
    if (pool.strategy == "fillFirst") {
      accountId = pickPoolAccount(
        candidates,
        this.#inUse.get(pool.driver) ?? selection.instanceId,
        now,
      );
    } else {
      const counts = new Map<string, number>();
      for (const agent of this.#bots.profiles()) {
        if (agent.id == bot.id) continue;
        const id = (this.#assigned.get(agent.id) ?? agent.modelSelection)?.instanceId;
        if (id) counts.set(id, (counts.get(id) ?? 0) + 1);
      }
      const current = this.#assigned.get(bot.id)?.instanceId ?? selection.instanceId;
      accountId = pickSpreadPoolAccount(candidates, current, now, (id) => counts.get(id) ?? 0);
    }
    const account = pool.members.find((item) => item.instanceId == accountId);
    return account ? { ...selection, instanceId: account.instanceId } : null;
  }

  /** Upper bound on failover attempts for a delivery, matching distinct pool and backup candidates. */
  failoverBudget(bot: BotProfile, selection: ModelSelection | null): number {
    const candidates = new Set<string>();
    const addWithPool = (candidate: ModelSelection | null) => {
      if (!candidate) return;
      candidates.add(keyOf(candidate));
      const pool = this.#bots.accountPool(bot, candidate);
      if (!pool) return;
      for (const member of pool.members) {
        if (!member.usageLimits?.zeroSpendCap) {
          candidates.add(keyOf({ instanceId: member.instanceId, model: candidate.model }));
        }
      }
    };
    addWithPool(selection);
    addWithPool(bot.modelSelection);
    if (bot.backupModels?.order.length) {
      for (const backup of bot.backupModels.order) addWithPool(backup);
    }
    return Math.max(1, candidates.size);
  }

  /** Record a limit cooldown for `failed` and select the next healthy pool/backup account, or null. */
  failoverForLimit(
    bot: BotProfile,
    failed: ModelSelection,
    options?: {
      readonly resetAt?: string | number | null;
      readonly tried?: ReadonlySet<string>;
    },
  ): ModelSelection | null {
    const until = this.recordUsageLimit(failed, options?.resetAt);
    const triedKeys = new Set(options?.tried);
    triedKeys.add(keyOf(failed));
    const excludedInstancesFor = (model: string) => {
      const excluded = new Set<string>();
      for (const key of triedKeys) {
        const separator = key.indexOf("\u0000");
        if (separator > 0 && key.slice(separator + 1) == model) {
          excluded.add(key.slice(0, separator));
        }
      }
      return excluded;
    };

    const fromFailedPool = this.selectHealthyPoolAccount(
      bot,
      failed,
      excludedInstancesFor(failed.model),
    );
    if (fromFailedPool && !triedKeys.has(keyOf(fromFailedPool))) {
      this.#recordAssignment(bot, fromFailedPool);
      return fromFailedPool;
    }

    const own = bot.modelSelection;
    if (own) {
      const ownPool = this.#bots.accountPool(bot, own);
      const fromOwnPool = this.selectHealthyPoolAccount(bot, own, excludedInstancesFor(own.model));
      if (fromOwnPool && !triedKeys.has(keyOf(fromOwnPool))) {
        this.#recordAssignment(bot, fromOwnPool);
        return fromOwnPool;
      }
      const ownZeroCap =
        ownPool?.members.some(
          (member) => member.instanceId == own.instanceId && member.usageLimits?.zeroSpendCap,
        ) ?? false;
      if (!ownZeroCap && !triedKeys.has(keyOf(own)) && this.#limited(own) === null) {
        this.#recordAssignment(bot, own);
        return own;
      }
    }

    if (bot.backupModels?.automatic) {
      for (const backup of bot.backupModels.order) {
        const candidate =
          this.selectHealthyPoolAccount(bot, backup, excludedInstancesFor(backup.model)) ?? backup;
        if (!triedKeys.has(keyOf(candidate)) && this.#limited(candidate) === null) {
          this.activateBackup(bot, candidate, until);
          return candidate;
        }
      }
    }

    return null;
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
    return this.failoverForLimit(bot, failed, { resetAt }) ?? undefined;
  }

  #recordAssignment(bot: BotProfile, selection: ModelSelection): void {
    const pool = this.#bots.accountPool(bot, selection);
    if (pool) {
      this.#assigned.set(bot.id, selection);
      this.#inUse.set(pool.driver, selection.instanceId);
    } else {
      this.#assigned.delete(bot.id);
    }
  }

  #limited(selection: LimitKey): number | null {
    const key = keyOf(selection);
    const until = this.#until.get(key);
    if (until === undefined) return null;
    if (until > this.#now()) return until;
    this.#until.delete(key);
    this.#db
      ?.prepare("DELETE FROM t3_bot_model_limits WHERE instance_id = ? AND model = ?")
      .run(selection.instanceId, selection.model);
    for (const [id, attempt] of this.#tries) {
      if (attempt.key == key) this.#tries.delete(id);
    }
    return null;
  }

  #earliestPoolReset(bot: BotProfile, own: ModelSelection): number | null {
    const pool = this.#bots.accountPool(bot, own);
    if (!pool) return null;
    let earliest: number | null = null;
    for (const member of pool.members) {
      if (member.usageLimits?.zeroSpendCap) continue;
      const until = this.#limited({ instanceId: member.instanceId, model: own.model });
      if (until !== null && (earliest === null || until < earliest)) earliest = until;
    }
    return earliest;
  }

  choose(bot: BotProfile, background = false): BotModelChoice {
    const own = bot.modelSelection;
    if (own === null) return { _tag: "none" };
    const until = this.#limited(own);
    const retry = this.#tries.get(bot.id);
    const pooled = this.selectHealthyPoolAccount(bot, own);
    if (pooled && pooled.instanceId != own.instanceId)
      return { _tag: "backup", selection: pooled, own };
    const pool = this.#bots.accountPool(bot, own);
    const ownZeroCap =
      pool?.members.some(
        (member) => member.instanceId == own.instanceId && member.usageLimits?.zeroSpendCap,
      ) ?? false;
    const earliestPoolReset = this.#earliestPoolReset(bot, own);
    const effectiveUntil =
      until !== null
        ? earliestPoolReset !== null
          ? Math.min(until, earliestPoolReset)
          : until
        : ownZeroCap
          ? earliestPoolReset
          : null;
    if (
      effectiveUntil === null ||
      (!background && until !== null && retry?.key == keyOf(own) && retry.until == until)
    ) {
      if (effectiveUntil === null) {
        this.clearBackup(bot.id);
      }
      return { _tag: "own", selection: own };
    }
    const persisted = this.activeBackup(bot.id);
    if (
      persisted &&
      keyOf(persisted.own) == keyOf(own) &&
      keyOf(persisted.selection) != keyOf(own) &&
      this.#limited(persisted.selection) === null
    ) {
      return { _tag: "backup", selection: persisted.selection, own };
    }
    const backups = bot.backupModels;
    const backup = backups?.automatic
      ? backups.order
          .map((choice) => this.selectHealthyPoolAccount(bot, choice) ?? choice)
          .find((choice) => keyOf(choice) != keyOf(own) && this.#limited(choice) === null)
      : undefined;
    if (backup) {
      this.activateBackup(bot, backup, effectiveUntil);
      return { _tag: "backup", selection: backup, own };
    }
    return { _tag: "held", until: effectiveUntil };
  }

  resets(): readonly number[] {
    return [...new Set(this.#until.values())].filter((until) => until > this.#now());
  }

  /** Reset incremental context character counts when a thread compacts or switches sessions. */
  syncContextSession(threadId: string, sessionKey: string): void {
    const existing = this.#contextChars.get(threadId);
    if (!existing) {
      this.#contextChars.set(threadId, { sessionKey, characters: 0, turns: 0 });
      return;
    }
    if (existing.sessionKey !== null && existing.sessionKey !== sessionKey) {
      this.#contextChars.set(threadId, { sessionKey, characters: 0, turns: 0 });
      return;
    }
    existing.sessionKey = sessionKey;
  }

  /** Incrementally accumulate characters sent/received in a bot thread's active session. */
  recordContextCharacters(
    threadId: string,
    deltaCharacters: number,
    sessionKey?: string | null,
  ): number {
    const delta =
      Number.isFinite(deltaCharacters) && deltaCharacters > 0 ? Math.floor(deltaCharacters) : 0;
    const existing = this.#contextChars.get(threadId);
    if (
      !existing ||
      (sessionKey !== undefined &&
        sessionKey !== null &&
        existing.sessionKey !== null &&
        existing.sessionKey !== sessionKey)
    ) {
      const next: ThreadContextCharacters = {
        sessionKey: sessionKey ?? null,
        characters: delta,
        turns: delta > 0 ? 1 : 0,
      };
      this.#contextChars.set(threadId, next);
      return next.characters;
    }
    if (sessionKey !== undefined && sessionKey !== null) existing.sessionKey = sessionKey;
    if (delta > 0) {
      existing.characters += delta;
      existing.turns += 1;
    }
    return existing.characters;
  }

  /** Cumulative incremental characters tracked for a bot thread in its current session. */
  contextCharacters(threadId: string): number {
    return this.#contextChars.get(threadId)?.characters ?? 0;
  }

  /** Channel history packet budget, matching OpenBot's `contextInputCharacters`. */
  remainingContextCharacters(
    _threadId: string,
    contextTokens: number | null,
    defaultBudget = DEFAULT_CONTEXT_CHARACTERS,
  ): number {
    // ChannelHistory.prepare checks the full channel packet (including up to 12k summary) against
    // this cap; subtracting cumulative turn chars would shrink it below valid packets and deadlock.
    return contextTokens === null || contextTokens <= 1
      ? defaultBudget
      : Math.min(defaultBudget, Math.floor(contextTokens * 2));
  }

  resetContextCharacters(threadId: string): void {
    this.#contextChars.delete(threadId);
  }
}
