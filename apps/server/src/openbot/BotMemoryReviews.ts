import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import { isOpenBotWorkThreadId } from "@t3tools/contracts/openbot";
import {
  acceptedSuggestion,
  SkillReviewResult,
  channelFailure,
  extractJsonObject,
  memoryReviewPrompt,
  MemoryReviewResult,
  redactSecrets,
  type OpenBotDatabase,
} from "@t3tools/openbot-vendor";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import type { ChannelThreads } from "./ChannelThreads.ts";
import type { OpenBotChannels } from "./OpenBotChannels.ts";

const decodeSkill = Schema.decodeUnknownEffect(SkillReviewResult);
const decodeReview = Schema.decodeUnknownEffect(MemoryReviewResult);

export type BotMemoryBrowsingStep = NonNullable<Parameters<typeof memoryReviewPrompt>[4]>[number];

const MAX_BROWSING_STEPS_PER_AGENT = 80;
const USER_BROWSING_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const USER_BROWSING_TEXT_CHARACTERS = 80;
const USER_BROWSING_PATH_CHARACTERS = 120;
const REAL_EPOCH_THRESHOLD_MS = 1_000_000_000_000;

export function browsingStepText(text: string, limit = USER_BROWSING_TEXT_CHARACTERS): string {
  const line = text.replace(/\s+/gu, " ").trim();
  return line.length > limit ? `${line.slice(0, limit - 1)}…` : line;
}

function isOpaqueIdSegment(segment: string): boolean {
  if (segment.length >= 32) return true;
  if (!/\d/u.test(segment)) return false;
  return (
    /^[0-9a-f-]{8,}$/iu.test(segment) ||
    (segment.length >= 16 && /[a-z]/iu.test(segment) && !/[-.]/u.test(segment))
  );
}

export function browsingPlaceFromUrl(url: string): { host: string; path: string } | null {
  try {
    const parsed = new URL(url);
    if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || !parsed.hostname) {
      return null;
    }
    const path = parsed.pathname
      .split("/")
      .map((segment) => (isOpaqueIdSegment(segment) ? ":id" : segment))
      .join("/");
    return {
      host: browsingStepText(parsed.hostname, USER_BROWSING_PATH_CHARACTERS),
      path: browsingStepText(path, USER_BROWSING_PATH_CHARACTERS),
    };
  } catch {
    return null;
  }
}

function redactBrowsingStep(step: BotMemoryBrowsingStep): BotMemoryBrowsingStep {
  return {
    at: step.at,
    kind: step.kind,
    host: browsingStepText(redactSecrets(step.host), USER_BROWSING_PATH_CHARACTERS),
    path: browsingStepText(redactSecrets(step.path), USER_BROWSING_PATH_CHARACTERS),
    ...(step.title !== undefined
      ? { title: browsingStepText(redactSecrets(step.title), USER_BROWSING_TEXT_CHARACTERS) }
      : {}),
    ...(step.name !== undefined
      ? { name: browsingStepText(redactSecrets(step.name), USER_BROWSING_TEXT_CHARACTERS) }
      : {}),
    ...(step.role !== undefined
      ? { role: browsingStepText(redactSecrets(step.role), USER_BROWSING_TEXT_CHARACTERS) }
      : {}),
  };
}

export interface BotBrowsingStore {
  readonly record: (agentId: string, step: BotMemoryBrowsingStep) => void;
  readonly recent: (agentId: string) => ReadonlyArray<BotMemoryBrowsingStep>;
  readonly consume: (agentId: string, reviewed: ReadonlyArray<BotMemoryBrowsingStep>) => void;
}

export function createBotBrowsingStore(
  db: OpenBotDatabase["connection"],
  enabled: () => boolean = () => true,
  // oxlint-disable-next-line effecttsgo/global-date -- Default wall-clock reader matches upstream UserBrowsingLog.
  now: () => number = () => Date.now(),
): BotBrowsingStore {
  db.exec(`CREATE TABLE IF NOT EXISTS t3_openbot_browsing_steps (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    agent_id TEXT NOT NULL,
    at_ms INTEGER NOT NULL,
    kind TEXT NOT NULL,
    host TEXT NOT NULL,
    path TEXT NOT NULL,
    title TEXT,
    name TEXT,
    role TEXT
  );
  CREATE INDEX IF NOT EXISTS t3_openbot_browsing_steps_agent_at
    ON t3_openbot_browsing_steps(agent_id, at_ms DESC, id DESC);`);

  const stmtLast = db.prepare(
    `SELECT id, at_ms, kind, host, path, title, name, role
     FROM t3_openbot_browsing_steps
     WHERE agent_id = ?
     ORDER BY id DESC
     LIMIT 1`,
  );
  const stmtUpdateLast = db.prepare(
    `UPDATE t3_openbot_browsing_steps
     SET at_ms = ?, title = ?, name = ?, role = ?
     WHERE id = ?`,
  );
  const stmtInsert = db.prepare(
    `INSERT INTO t3_openbot_browsing_steps (agent_id, at_ms, kind, host, path, title, name, role)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const stmtPruneCount = db.prepare(
    `DELETE FROM t3_openbot_browsing_steps
     WHERE agent_id = ?
       AND id NOT IN (
         SELECT id FROM t3_openbot_browsing_steps
         WHERE agent_id = ?
         ORDER BY at_ms DESC, id DESC
         LIMIT ?
       )`,
  );
  const stmtPruneRetention = db.prepare(
    `DELETE FROM t3_openbot_browsing_steps
     WHERE agent_id = ?
       AND at_ms >= ?
       AND at_ms < ?`,
  );
  const stmtList = db.prepare(
    `SELECT at_ms, kind, host, path, title, name, role
     FROM t3_openbot_browsing_steps
     WHERE agent_id = ?
     ORDER BY at_ms ASC, id ASC`,
  );
  const stmtConsume = db.prepare(
    `DELETE FROM t3_openbot_browsing_steps
     WHERE agent_id = ? AND at_ms <= ?`,
  );

  const rowToStep = (row: Record<string, unknown>): BotMemoryBrowsingStep => ({
    at: Number(row.at_ms),
    kind: row.kind === "click" ? "click" : "page",
    host: String(row.host),
    path: String(row.path),
    ...(row.title != null ? { title: String(row.title) } : {}),
    ...(row.name != null ? { name: String(row.name) } : {}),
    ...(row.role != null ? { role: String(row.role) } : {}),
  });

  const record = (agentId: string, step: BotMemoryBrowsingStep): void => {
    if (!enabled()) return;
    const normalized = redactBrowsingStep(step);
    if (!normalized.host) return;
    const lastRow = stmtLast.get(agentId) as Record<string, unknown> | undefined;
    if (lastRow) {
      const last = rowToStep(lastRow);
      if (
        normalized.kind === "page" &&
        last.kind === "page" &&
        last.host === normalized.host &&
        last.path === normalized.path
      ) {
        if (normalized.title === undefined || last.title === normalized.title) return;
        stmtUpdateLast.run(
          normalized.at,
          normalized.title,
          last.name ?? null,
          last.role ?? null,
          Number(lastRow.id),
        );
        return;
      }
    }
    stmtInsert.run(
      agentId,
      normalized.at,
      normalized.kind,
      normalized.host,
      normalized.path,
      normalized.title ?? null,
      normalized.name ?? null,
      normalized.role ?? null,
    );
    if (normalized.at >= REAL_EPOCH_THRESHOLD_MS) {
      stmtPruneRetention.run(
        agentId,
        REAL_EPOCH_THRESHOLD_MS,
        normalized.at - USER_BROWSING_RETENTION_MS,
      );
    }
    stmtPruneCount.run(agentId, agentId, MAX_BROWSING_STEPS_PER_AGENT);
  };

  const recent = (agentId: string): ReadonlyArray<BotMemoryBrowsingStep> => {
    if (!enabled()) return [];
    const since = now() - USER_BROWSING_RETENTION_MS;
    const rows = stmtList.all(agentId) as Array<Record<string, unknown>>;
    return rows
      .map(rowToStep)
      .filter((step) => step.at < REAL_EPOCH_THRESHOLD_MS || step.at > since);
  };

  const consume = (agentId: string, reviewed: ReadonlyArray<BotMemoryBrowsingStep>): void => {
    if (reviewed.length === 0) return;
    const maxReviewedAt = reviewed.reduce((acc, item) => Math.max(acc, item.at), 0);
    stmtConsume.run(agentId, maxReviewedAt);
  };

  return { record, recent, consume };
}

export interface BotMemoryReviewsOptions {
  readonly safeModeActive?: () => boolean;
}

export const makeBotMemoryReviews = Effect.fn("BotMemoryReviews.make")(function* (
  channels: OpenBotChannels["Service"],
  threads: ChannelThreads["Service"],
  options?: BotMemoryReviewsOptions,
) {
  const scope = yield* Effect.scope;
  const { bots, service, botMemories, skills } = channels;
  const isSafeModeActive =
    options?.safeModeActive ?? (() => channels.safeMode?.isActive() ?? false);
  const db = channels.database.connection;
  db.exec(`CREATE TABLE IF NOT EXISTS t3_bot_review_cursors (
   thread_id TEXT PRIMARY KEY, bot_id TEXT NOT NULL, last_run TEXT NOT NULL,
   reviewed_run TEXT, turns INTEGER NOT NULL
 )`);
  const anyBot = db.prepare("SELECT 1 FROM t3_bots LIMIT 1");
  const record =
    db.prepare(`INSERT INTO t3_bot_review_cursors (thread_id,bot_id,last_run,turns) VALUES(?,?,?,1)
 ON CONFLICT(thread_id) DO UPDATE SET last_run=excluded.last_run,turns=turns+1
 WHERE last_run<>excluded.last_run RETURNING turns,reviewed_run`);
  const advance = db.prepare(
    "UPDATE t3_bot_review_cursors SET reviewed_run=last_run, turns=0 WHERE thread_id=? AND last_run=?",
  );
  const resetTurns = db.prepare(
    "UPDATE t3_bot_review_cursors SET turns=0 WHERE thread_id=? AND last_run=?",
  );
  const timers = new Map<ThreadId, Fiber.Fiber<void>>();
  const browsingStore =
    channels.browsingSteps ??
    createBotBrowsingStore(db, () => channels.adminPolicies.policies().browsingMemoryEnabled);
  const serial = Semaphore.makeUnsafe(1);

  const recordBrowsingStep = (agentId: string, step: BotMemoryBrowsingStep): void => {
    if (isSafeModeActive()) return;
    browsingStore.record(agentId, step);
  };

  const recentBrowsingSteps = (agentId: string): ReadonlyArray<BotMemoryBrowsingStep> =>
    browsingStore.recent(agentId);

  const consumeReviewedBrowsing = (
    agentId: string,
    reviewed: ReadonlyArray<BotMemoryBrowsingStep>,
  ): void => {
    browsingStore.consume(agentId, reviewed);
  };

  const readDeletedMessageIds = (botId: string, threadId: ThreadId): ReadonlySet<string> => {
    const hasMarksTable = db
      .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='t3_bot_message_marks'")
      .get();
    if (!hasMarksTable) return new Set();
    const hasDeletedCol = db
      .prepare("SELECT 1 FROM pragma_table_info('t3_bot_message_marks') WHERE name='deleted_at'")
      .get();
    if (!hasDeletedCol) return new Set();
    const rows = db
      .prepare(
        "SELECT message_id FROM t3_bot_message_marks WHERE bot_id=? AND thread_id=? AND deleted_at IS NOT NULL",
      )
      .all(botId, threadId);
    return new Set(rows.map((row) => String(row.message_id)));
  };
  const current = db.prepare(
    "SELECT 1 FROM t3_bot_review_cursors WHERE thread_id=? AND last_run=? AND turns>0",
  );
  const review = Effect.fn("BotMemoryReviews.review")(function* (
    botId: string,
    threadId: ThreadId,
    runId: string,
    cursor: string | null,
  ) {
    if (isSafeModeActive() || !channels.reviewInterval() || !current.get(threadId, runId)) return;
    const agent = service.hooks.agents().find((candidate) => candidate.id == botId);
    const bot = bots.get(botId);
    if (!agent || !bot || service.hooks.spareGeneration?.() == false) return;
    const memoryEnabled = channels.agentMemoryChoice(botId) === "openbot";
    if (!memoryEnabled && !skills.enabled(botId)) {
      advance.run(threadId, runId);
      return;
    }
    const deletedIds = readDeletedMessageIds(botId, threadId);
    const messages = yield* threads.reviewChat(threadId, bot.projectId, deletedIds);
    if (!messages) return;
    const start =
      cursor == null ? 0 : messages.findLastIndex((message) => message.turnId == cursor) + 1;
    const excerpt = messages.slice(start);
    const browsingForReview = memoryEnabled ? recentBrowsingSteps(botId) : [];
    if (!excerpt.some((message) => message.author == "user") && browsingForReview.length === 0) {
      advance.run(threadId, runId);
      return;
    }
    const base = botMemories.actions.reviewBase(botId);
    const hidden = new Set<string>();
    const memories = memoryEnabled
      ? base.memories.map((entry) => {
          const text = redactSecrets(entry.memory.text);
          if (entry.memory.text != text) hidden.add(entry.memory.id);
          return { ...entry, memory: { ...entry.memory, text } };
        })
      : [];
    const skillInput = yield* skills
      .input(botId, threadId)
      .pipe(Effect.orElseSucceed(() => undefined));
    if (!memoryEnabled && !skillInput) {
      advance.run(threadId, runId);
      return;
    }
    const redacted = excerpt.map((message) => ({
      ...message,
      text: redactSecrets(message.text),
      ...(message.trace
        ? {
            trace: {
              ...message.trace,
              steps: message.trace.steps.map((step) => ({
                ...step,
                ...(step.text === undefined ? {} : { text: redactSecrets(step.text) }),
                ...(step.command === undefined ? {} : { command: redactSecrets(step.command) }),
                ...(step.error === undefined ? {} : { error: redactSecrets(step.error) }),
              })),
            },
          }
        : {}),
    }));
    const redactedBrowsing = browsingForReview.map(redactBrowsingStep);
    const prompt = memoryReviewPrompt(
      agent,
      { ...base, memories },
      redacted,
      skillInput,
      redactedBrowsing,
    );
    const raw = yield* service.hooks
      .generate(agent, prompt, [], true)
      .pipe(Effect.timeout("120 seconds"));
    const parsed = yield* Effect.try({
      try: () => extractJsonObject(raw),
      catch: channelFailure,
    });
    const result = yield* decodeReview(parsed);
    // A newer turn, removal, safe mode entry, or project move invalidates the review while the model is running.
    if (
      isSafeModeActive() ||
      !channels.reviewInterval() ||
      !current.get(threadId, runId) ||
      bots.get(botId)?.projectId != bot.projectId ||
      (yield* threads.botChatProject(threadId)) != bot.projectId
    )
      return;
    const stillMemoryEnabled = channels.agentMemoryChoice(botId) === "openbot";
    const changes = stillMemoryEnabled
      ? result.operations.filter((op) => op.type == "add" || !hidden.has(op.memoryId))
      : [];
    if (changes.length)
      botMemories.actions.applyReview(botId, base, changes, "memory-review-" + runId);
    if (skillInput) {
      const lesson = yield* decodeSkill(parsed).pipe(
        Effect.map(({ skill }) =>
          acceptedSuggestion(skill, skillInput.skills, skillInput.canCreate),
        ),
        Effect.orElseSucceed(() => null),
      );
      if (lesson)
        yield* skills
          .learn(botId, threadId, lesson, skillInput.automatic, redacted)
          .pipe(
            Effect.catch(() =>
              Effect.logWarning("Bot skill learning did not complete.", { threadId }),
            ),
          );
    }
    advance.run(threadId, runId);
    if (stillMemoryEnabled && browsingForReview.length > 0) {
      consumeReviewedBrowsing(botId, browsingForReview);
    }
  }, serial.withPermits(1));

  const turnEnded = Effect.fn("BotMemoryReviews.turnEnded")(function* (
    run: {
      readonly threadId: ThreadId;
      readonly id: string;
      readonly status: string;
    },
    preCommitted?: ReadonlyMap<string, unknown>,
  ) {
    if (isSafeModeActive()) return;
    const committed = preCommitted ?? botMemories.actions.finishTurn(run.id, run.status);
    const { threadId } = run;
    if (run.status != "completed" || isOpenBotWorkThreadId(threadId) || !anyBot.get()) return;
    const project = yield* threads.botChatProject(threadId);
    if (!project) return;
    const bot = bots.forProject(project);
    if (!bot) return;
    const row = record.get(threadId, bot.id, run.id);
    if (!row) return;
    const previous = timers.get(threadId);
    if (previous) yield* Fiber.interrupt(previous);
    const interval = channels.reviewInterval();
    if (!interval || committed.has(bot.id)) {
      // An explicit memory commit resets the counter, but the chat can still teach a skill.
      if (interval && skills.enabled(bot.id)) resetTurns.run(threadId, run.id);
      else advance.run(threadId, run.id);
      return;
    }
    const turns = Number(row.turns);
    if (turns < 3) return;
    const task = review(
      bot.id,
      threadId,
      run.id,
      row.reviewed_run == null ? null : String(row.reviewed_run),
    );
    const fiber = yield* (
      turns >= interval ? task : Effect.andThen(Effect.sleep("15 minutes"), task)
    ).pipe(
      Effect.catchCause(() =>
        Effect.logWarning("Bot memory review did not complete.", { threadId }),
      ),
      Effect.ensuring(Effect.sync(() => timers.delete(threadId))),
      Effect.forkIn(scope),
    );
    timers.set(threadId, fiber);
  });
  const chatCleared = Effect.fn("BotMemoryReviews.chatCleared")(function* (
    botId: string,
    threadId: ThreadId,
  ) {
    const previous = timers.get(threadId);
    if (previous) yield* Fiber.interrupt(previous);
    if (isSafeModeActive()) return;
    const row = db
      .prepare(
        "SELECT last_run, reviewed_run FROM t3_bot_review_cursors WHERE bot_id=? AND thread_id=? AND turns>0",
      )
      .get(botId, threadId);
    if (!row) return;
    yield* review(
      botId,
      threadId,
      String(row.last_run),
      row.reviewed_run == null ? null : String(row.reviewed_run),
    ).pipe(
      Effect.catchCause(() =>
        Effect.logWarning("Bot memory review did not complete.", { threadId }),
      ),
      Effect.forkIn(scope),
    );
  });
  return { turnEnded, chatCleared, recordBrowsingStep, recentBrowsingSteps };
});
