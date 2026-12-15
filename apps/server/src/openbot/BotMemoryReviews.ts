import { isOpenBotWorkThreadId, type ThreadId } from "@t3tools/contracts";
import {
  acceptedSuggestion,
  SkillReviewResult,
  channelFailure,
  extractJsonObject,
  memoryReviewPrompt,
  MemoryReviewResult,
  redactSecrets,
} from "@t3tools/openbot-vendor";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import type { ChannelThreads } from "./ChannelThreads.ts";
import type { OpenBotChannels } from "./OpenBotChannels.ts";

const decodeSkill = Schema.decodeUnknownEffect(SkillReviewResult);
const decodeReview = Schema.decodeUnknownEffect(MemoryReviewResult);

export const makeBotMemoryReviews = Effect.fn("BotMemoryReviews.make")(function* (
  channels: OpenBotChannels["Service"],
  threads: ChannelThreads["Service"],
) {
  const scope = yield* Effect.scope;
  const { bots, service, botMemories, skills } = channels;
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
  const serial = Semaphore.makeUnsafe(1);
  const current = db.prepare(
    "SELECT 1 FROM t3_bot_review_cursors WHERE thread_id=? AND last_run=? AND turns>0",
  );
  const review = Effect.fn("BotMemoryReviews.review")(function* (
    botId: string,
    threadId: ThreadId,
    runId: string,
    cursor: string | null,
  ) {
    if (!channels.reviewInterval() || !current.get(threadId, runId)) return;
    const agent = service.hooks.agents().find((candidate) => candidate.id == botId);
    const bot = bots.get(botId);
    if (!agent || !bot || service.hooks.spareGeneration?.() == false) return;
    const messages = yield* threads.reviewChat(threadId, bot.projectId);
    if (!messages) return;
    const start =
      cursor == null ? 0 : messages.findLastIndex((message) => message.turnId == cursor) + 1;
    const excerpt = messages.slice(start);
    if (!excerpt.some((message) => message.author == "user")) {
      advance.run(threadId, runId);
      return;
    }
    const base = botMemories.actions.reviewBase(botId);
    const hidden = new Set<string>();
    const memories = base.memories.map((entry) => {
      const text = redactSecrets(entry.memory.text);
      if (entry.memory.text != text) hidden.add(entry.memory.id);
      return { ...entry, memory: { ...entry.memory, text } };
    });
    const skillInput = yield* skills
      .input(botId, threadId)
      .pipe(Effect.orElseSucceed(() => undefined));
    const redacted = excerpt.map((message) => ({ ...message, text: redactSecrets(message.text) }));
    const prompt = memoryReviewPrompt(agent, { ...base, memories }, redacted, skillInput);
    const raw = yield* service.hooks
      .generate(agent, prompt, [], true)
      .pipe(Effect.timeout("120 seconds"));
    const parsed = yield* Effect.try({
      try: () => extractJsonObject(raw),
      catch: channelFailure,
    });
    const result = yield* decodeReview(parsed);
    // A newer turn, removal or project move invalidates the review while the model is running.
    if (
      !channels.reviewInterval() ||
      !current.get(threadId, runId) ||
      bots.get(botId)?.projectId != bot.projectId ||
      (yield* threads.botChatProject(threadId)) != bot.projectId
    )
      return;
    const changes = result.operations.filter((op) => op.type == "add" || !hidden.has(op.memoryId));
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
  }, serial.withPermits(1));

  const turnEnded = Effect.fn("BotMemoryReviews.turnEnded")(function* (run: {
    readonly threadId: ThreadId;
    readonly id: string;
    readonly status: string;
  }) {
    const committed = botMemories.actions.finishTurn(run.id, run.status);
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
  return { turnEnded, chatCleared };
});
