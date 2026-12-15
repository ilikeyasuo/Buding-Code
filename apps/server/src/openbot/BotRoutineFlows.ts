import {
  channelFailure,
  createRoutineFlows,
  routineFlowRoutines,
  RoutineFlowStore,
  type MailboxStore,
  type OpenBotDatabase,
} from "@t3tools/openbot-vendor";
import * as Effect from "effect/Effect";
import type { BotRoutines } from "./BotRoutines.ts";
import type { BotRegistry } from "./BotRegistry.ts";
import type { DeliveryPort } from "./channelHooks.ts";

export const makeBotRoutineFlows = Effect.fn("OpenBot.routineFlows")(function* (
  database: OpenBotDatabase,
  routines: BotRoutines,
  mailbox: MailboxStore,
  bots: BotRegistry,
  delivery: () => DeliveryPort,
  changed: (botIds: string[]) => void,
) {
  const db = database.connection;
  // T3 stores turn text separately. Keep it across restarts until OpenBot stores the flow step.
  db.exec(`CREATE TABLE IF NOT EXISTS t3_routine_answers (
    run_id TEXT NOT NULL REFERENCES projection_routine_runs(run_id) ON DELETE CASCADE,
    agent_id TEXT NOT NULL, turn_id TEXT NOT NULL, answer TEXT NOT NULL,
    PRIMARY KEY (agent_id, turn_id)
  )`);
  const put =
    db.prepare(`INSERT OR REPLACE INTO t3_routine_answers (run_id, agent_id, turn_id, answer)
    SELECT run_id, ?, ?, ? FROM projection_routine_runs WHERE run_id = ?`);
  const answer = db.prepare("SELECT answer FROM t3_routine_answers WHERE agent_id=? AND turn_id=?");
  const clear = db.prepare(`DELETE FROM t3_routine_answers WHERE EXISTS (
    SELECT 1 FROM routine_flow_steps step WHERE step.run_id = t3_routine_answers.run_id
    AND step.agent_id = t3_routine_answers.agent_id AND step.status <> 'running'
  )`);
  const store = new RoutineFlowStore({ database });
  const stopDelivery = Effect.fn("OpenBot.stopRoutineDelivery")(function* (
    botId: string,
    deliveryId: string,
  ) {
    yield* delivery().settleUnconfirmedStart(deliveryId);
    const context = mailbox.getDelivery(deliveryId);
    if (
      !context ||
      context.delivery.recipientAgentId != botId ||
      context.delivery.sender.kind != "routine"
    )
      return;
    const { status, turnId } = context.delivery;
    if (status == "queued") mailbox.cancelNow(botId, deliveryId);
    else if (status == "running" && turnId && context.taskId)
      yield* delivery().interruptTask(context.taskId, turnId);
  });
  const runtime = yield* Effect.acquireRelease(
    createRoutineFlows({
      store,
      routines: routineFlowRoutines(routines),
      delivery: (id) => mailbox.getDelivery(id)?.delivery ?? null,
      turnAnswer: (agentId, turnId) => {
        const row = answer.get(agentId, turnId);
        return row ? String(row.answer) : null;
      },
      agentName: (id) => bots.get(id)?.name ?? id,
      sendHandoff: Effect.fn("OpenBot.sendRoutineHandoff")(function* ({
        run,
        agentId,
        text,
        idempotencyKey,
      }) {
        if (!bots.get(agentId)) return yield* channelFailure("Unknown routine recipient.");
        const id = yield* routines.enqueue(run, agentId, text, idempotencyKey);
        delivery().schedule(agentId);
        return id;
      }, Effect.uninterruptible),
      stopRoutineRun: Effect.fn("OpenBot.stopRoutineRun")(function* ({
        agentId,
        routineId,
        runId,
      }) {
        const run = routines.activeRuns(agentId, routineId).find((row) => row.id == runId);
        if (!run) return;
        routines.updateRunStatus(runId, "cancelled");
        if (run.deliveryId) yield* stopDelivery(agentId, run.deliveryId);
      }),
      stopDelivery,
      changed,
    }),
    (service) => service.close(),
  );
  return {
    runtime,
    stopDelivery,
    saveAnswer(runId: string, agentId: string, turnId: string, text: string) {
      put.run(agentId, turnId, text, runId);
    },
    sweep: Effect.fn("OpenBot.sweepRoutineFlows")(function* () {
      yield* runtime.sweep();
      clear.run();
    }),
  };
});
