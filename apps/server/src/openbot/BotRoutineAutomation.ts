import {
  OpenBotChannelError,
  type OpenBotRoutineAutomationInput,
  type PreviewTakeover,
  ProjectId,
  type ServerSettingsError,
  type ModelSelection,
} from "@t3tools/contracts";
import {
  AutomationServer,
  AgentSettingsRefused,
  userSendKey,
  channelFailure,
  type MailboxStore,
  automationRoot,
  automationRunCommand,
  DEFAULT_AGENT_DEFAULTS,
  type OpenBotDatabase,
} from "@t3tools/openbot-vendor";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";
import type { BotRegistry } from "./BotRegistry.ts";
import type { DeliveryPort } from "./channelHooks.ts";
import type { BotRoutines } from "./BotRoutines.ts";

const refused = (message: string) => new OpenBotChannelError({ reason: "refused", message });

export const makeBotRoutineAutomation = Effect.fn("OpenBot.routineAutomation")(function* (
  database: OpenBotDatabase,
  bots: BotRegistry,
  routines: BotRoutines,
  mailbox: MailboxStore,
  delivery: () => DeliveryPort,
  placeProject: (
    id: ProjectId,
    defaults: { modelSelection: ModelSelection },
  ) => Effect.Effect<void, ServerSettingsError>,
) {
  const db = database.connection;
  const platform = yield* HostProcess.Platform;
  const root = automationRoot(database.userDataPath);
  // Keep machine-local access out of cloned bots and exported templates.
  db.exec(`CREATE TABLE IF NOT EXISTS t3_automation_bots (
    bot_id TEXT PRIMARY KEY REFERENCES t3_bots(id) ON DELETE CASCADE
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS t3_bot_chat_resets (
    thread_id TEXT PRIMARY KEY, bot_id TEXT NOT NULL REFERENCES t3_bots(id) ON DELETE CASCADE, after_run TEXT NOT NULL
  )`);
  // The next turn consumes the boundary by advancing the run id. A rejected send or a restart must keep it.
  const resets = new Map<string, string>();
  for (const row of db.prepare("SELECT thread_id, after_run FROM t3_bot_chat_resets").all()) {
    resets.set(String(row.thread_id), String(row.after_run));
  }
  const listed = db.prepare("SELECT 1 FROM t3_automation_bots WHERE bot_id=?");
  const enabled = (id: string) => listed.get(id) != null;
  const set = (botId: string, allow: boolean) =>
    db
      .prepare(
        allow
          ? "INSERT OR IGNORE INTO t3_automation_bots (bot_id) VALUES (?)"
          : "DELETE FROM t3_automation_bots WHERE bot_id=?",
      )
      .run(botId);
  let takeovers: Effect.Effect<ReadonlyArray<Pick<PreviewTakeover, "threadId" | "requestId">>> =
    Effect.succeed([]);
  const lock = Semaphore.makeUnsafe(1);
  const server = new AutomationServer({
    clearAgentContext: Effect.fn("BotRoutineAutomation.clearAgentContext")(function* (agentId) {
      const bot = bots.get(agentId);
      if (!bot || !enabled(agentId)) return false;
      const boundary = yield* delivery()
        .chatBoundary(bot.projectId)
        .pipe(Effect.mapError(channelFailure));
      if (boundary == "busy") return false;
      if (
        [...mailbox.queued(), ...mailbox.unfinished()].some(
          (item) =>
            item.delivery.recipientAgentId == agentId &&
            !item.channelId &&
            (item.localScript || item.delivery.sender.kind == "routine") &&
            (!item.taskId || item.taskId == boundary?.threadId),
        )
      )
        return false;
      if (!boundary) return true;
      const { threadId, runId } = boundary;
      if (resets.get(threadId) == runId) return true;
      db.prepare(`INSERT INTO t3_bot_chat_resets (thread_id,bot_id,after_run) VALUES (?,?,?)
        ON CONFLICT(thread_id) DO UPDATE SET bot_id=excluded.bot_id,after_run=excluded.after_run`).run(
        threadId,
        agentId,
        runId,
      );
      resets.set(threadId, runId);
      yield* delivery().chatCleared(agentId, threadId);
      return true;
    }, lock.withPermit),
    knownAccount: (id) => bots.driverOf(id) != null,
    updateRuntime: Effect.fn("BotRoutineAutomation.updateRuntime")(function* (agentId, input) {
      const bot = bots.profile(agentId);
      if (!bot || !enabled(agentId))
        return yield* channelFailure(
          new AgentSettingsRefused("Local scripts are disabled for this bot."),
        );
      const modelSelection = yield* Effect.try({
        try: () => bots.scriptSelection(bot, input),
        catch: channelFailure,
      });
      yield* placeProject(ProjectId.make(bot.projectId), { modelSelection }).pipe(
        Effect.mapError(channelFailure),
      );
      const updated = bots.list().find((entry) => entry.id == agentId);
      if (!updated) return yield* channelFailure(new AgentSettingsRefused("Unknown bot."));
      return updated;
    }, lock.withPermit),
    root,
    localAttention: Effect.fn("BotRoutineAutomation.localAttention")(function* (agentId) {
      const bot = bots.get(agentId);
      if (!bot || !enabled(agentId)) return [];
      return yield* delivery()
        .localAttention(bot.projectId, yield* takeovers)
        .pipe(Effect.mapError(channelFailure));
    }),
    listAgents: () =>
      bots.all().map(({ id, name }) => ({ id, name, allowAutomation: enabled(id) })),
    listRoutines: (id) => routines.list(id),
    agentDefaults: () => DEFAULT_AGENT_DEFAULTS,
    runRoutine: (input) => routines.runFromScript(input),
    sendMessage: Effect.fn("BotRoutineAutomation.sendMessage")(function* ({
      agentId,
      text,
      clientMessageId,
    }) {
      const receipt = yield* mailbox.enqueue({
        localScript: true,
        recipientAgentIds: [agentId],
        sender: { kind: "user" },
        text,
        idempotencyKey: userSendKey(undefined, agentId, clientMessageId),
      });
      delivery().schedule(agentId);
      return receipt;
    }),
    delivery: (id) => {
      const context = mailbox.getDelivery(id);
      if (!context || (!context.localScript && context.delivery.sender.kind != "routine"))
        return null;
      return context.delivery;
    },
    turnAnswer: Effect.fn("BotRoutineAutomation.turnAnswer")(function* (deliveryId, turnId) {
      const context = mailbox.getDelivery(deliveryId);
      if (!context?.taskId || context.delivery.turnId != turnId) return null;
      const replies = yield* delivery()
        .readReplies(context.taskId, turnId)
        .pipe(Effect.mapError(channelFailure));
      return (
        replies.findLast(
          (item) =>
            item.turnId == turnId &&
            !item.streaming &&
            item.phase != "commentary" &&
            item.text.trim().length > 0,
        )?.text ?? null
      );
    }),
  });
  yield* Effect.addFinalizer(() => server.stop());
  yield* server.sync();
  const change = Effect.fn("BotRoutineAutomation.change")(
    function* (input: OpenBotRoutineAutomationInput) {
      const { botId } = input;
      if (!bots.get(botId)) return yield* refused("Unknown bot.");
      if (input._tag == "command") {
        if (!server.running || !enabled(botId))
          return yield* refused("Local scripts are disabled for this bot.");
        if (!routines.getRecord(botId, input.routineId))
          return yield* refused("Unknown bot routine.");
        return automationRunCommand({
          root,
          agentId: botId,
          routineId: input.routineId,
          payload: "",
          platform,
        });
      }
      const previous = enabled(botId);
      set(botId, input.enabled);
      yield* server.sync();
      if (input.enabled && !server.running) {
        set(botId, previous);
        return yield* new OpenBotChannelError({
          reason: "failed",
          message: "Could not start the local script server.",
        });
      }
      return null;
    },
    Effect.uninterruptible,
    lock.withPermit,
  );
  return {
    enabled,
    change,
    sync: server.sync,
    startsFresh: (threadId: string, latestRunId: string) => resets.get(threadId) == latestRunId,
    bindBrowser: (read: typeof takeovers) => {
      takeovers = read;
    },
  };
});
