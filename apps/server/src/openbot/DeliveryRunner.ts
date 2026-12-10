// OpenBot's drain scheduler for channel lanes: each queued delivery becomes one turn on the
// bot's thread for that channel, and the turn's replies flow back as conversation events.
import type * as NodeSqlite from "node:sqlite";
import {
  type ChannelOperationError,
  type ConversationSnapshot,
  type DeliveryContext,
  type T3Threads,
  channelFailure,
} from "@t3tools/openbot-vendor";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Semaphore from "effect/Semaphore";

import {
  type ChannelThreadError,
  ChannelThreads,
  type ChannelTurn,
  type TurnMessage,
} from "./ChannelThreads.ts";
import { toConversationSnapshot } from "./conversationSnapshot.ts";
import { OpenBotChannels } from "./OpenBotChannels.ts";

const LINKS = `CREATE TABLE IF NOT EXISTS t3_thread_links (
  openbot_thread_id TEXT PRIMARY KEY,
  t3_thread_id TEXT NOT NULL,
  agent_id TEXT NOT NULL
)`;

interface ThreadLink {
  readonly openbotThreadId: string;
  readonly t3ThreadId: string;
  readonly agentId: string;
}

const threadLinks = (connection: NodeSqlite.DatabaseSync) => {
  connection.exec(LINKS);
  const linkOf = (row: Record<string, unknown>): ThreadLink => ({
    openbotThreadId: String(row.openbot_thread_id),
    t3ThreadId: String(row.t3_thread_id),
    agentId: String(row.agent_id),
  });
  return {
    get: (openbotThreadId: string): ThreadLink | undefined => {
      const row = connection
        .prepare("SELECT * FROM t3_thread_links WHERE openbot_thread_id = ?")
        .get(openbotThreadId);
      return row ? linkOf(row) : undefined;
    },
    all: (): ThreadLink[] => connection.prepare("SELECT * FROM t3_thread_links").all().map(linkOf),
    put: (link: ThreadLink) =>
      connection
        .prepare(
          "INSERT OR REPLACE INTO t3_thread_links (openbot_thread_id, t3_thread_id, agent_id) VALUES (?, ?, ?)",
        )
        .run(link.openbotThreadId, link.t3ThreadId, link.agentId),
  };
};

const laneOf = (agentId: string, channelId: string | undefined) =>
  `${agentId}\u0000${channelId ?? ""}`;

const stated = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));
const reasonOf = (failure: ChannelOperationError | ChannelThreadError) =>
  failure._tag === "ChannelOperationError" ? stated(failure.cause) : failure.reason;

export const makeDeliveryRunner = Effect.fn("DeliveryRunner.make")(function* (
  channels: OpenBotChannels["Service"],
  threads: ChannelThreads["Service"],
) {
  const { service, mailbox, bots, database } = channels;
  const scope = yield* Effect.scope;
  const runFork = Effect.runForkWith(yield* Effect.context<never>());
  const links = threadLinks(database.connection);
  // The channel layer reads conversations synchronously; T3 threads are read ahead into here.
  const snapshots = new Map<string, ConversationSnapshot>();
  const lanes = new Set<string>();
  const taking = yield* Semaphore.make(1);

  const remember = (
    agentId: string,
    openbotThreadId: string,
    messages: ReadonlyArray<TurnMessage>,
  ) => {
    const snapshot = toConversationSnapshot(agentId, openbotThreadId, messages);
    snapshots.set(openbotThreadId, snapshot);
    return snapshot;
  };
  const conversation = (agentId: string, threadId: string | null): ConversationSnapshot =>
    (threadId === null ? undefined : snapshots.get(threadId)) ??
    toConversationSnapshot(agentId, threadId ?? "", []);
  database.threads = {
    readConversation: conversation,
    readTurnConversation: (agentId, threadId, turnId) => {
      const snapshot = conversation(agentId, threadId);
      return {
        ...snapshot,
        messages: snapshot.messages.filter((message) => message.turnId == turnId),
      };
    },
    readLatestTurnId: (turnIds) => {
      const latest = [...snapshots.values()]
        .flatMap((snapshot) => snapshot.messages)
        .filter((message) => message.turnId !== undefined && turnIds.includes(message.turnId))
        .toSorted((a, b) => a.createdAt.localeCompare(b.createdAt))
        .at(-1);
      return latest?.turnId ?? null;
    },
    activeProviderSession: () => null,
  } satisfies T3Threads;

  const failDelivery = Effect.fn("DeliveryRunner.failDelivery")(function* (
    context: DeliveryContext,
    reason: string,
  ) {
    mailbox.setStatus(context.delivery.id, "failed", { error: reason });
    yield* service.deliveryFailed(context.delivery.id, reason);
  });

  const follow = Effect.fn("DeliveryRunner.follow")(function* (
    context: DeliveryContext,
    openbotThreadId: string,
    turn: ChannelTurn,
  ) {
    const agentId = context.delivery.recipientAgentId;
    const ended = yield* threads.wait(turn);
    const kept = snapshots.get(openbotThreadId)?.messages ?? [];
    const earlier = kept
      .filter((message) => message.turnId != turn.turnId)
      .map((message) => ({
        id: message.id,
        turnId: message.turnId ?? "",
        text: message.text,
        createdAt: message.createdAt,
        streaming: false,
      }));
    service.event({
      type: "conversation",
      snapshot: remember(agentId, openbotThreadId, [...earlier, ...ended.messages]),
    });
    mailbox.setStatus(context.delivery.id, ended.status, { turnId: turn.turnId });
    service.event({
      type: "turn-completed",
      agentId,
      threadId: openbotThreadId,
      turnId: turn.turnId,
      status: ended.status,
    });
  });

  const startTurn = Effect.fn("DeliveryRunner.startTurn")(function* (context: DeliveryContext) {
    const agentId = context.delivery.recipientAgentId;
    const packet = yield* service.prepare(context);
    if (packet === null) {
      mailbox.setStatus(context.delivery.id, "interrupted", {
        error: "The channel was deleted before starting.",
      });
      return;
    }
    const bot = bots.get(agentId);
    if (bot === undefined) return yield* channelFailure(`Bot ${agentId} is not registered.`);
    const channel = context.channelId ? service.store.get(context.channelId) : null;
    const turn = yield* threads.start({
      key: `openbot-delivery:${context.delivery.id}`,
      thread: links.get(packet.threadId)?.t3ThreadId,
      threadKey: `openbot-thread:${packet.threadId}`,
      bot,
      title: channel ? `${bot.name} · #${channel.name}` : bot.name,
      prompt: packet.text,
    });
    links.put({ openbotThreadId: packet.threadId, t3ThreadId: turn.threadId, agentId });
    mailbox.setStatus(context.delivery.id, "running", { turnId: turn.turnId });
    yield* service.accepted(context.delivery.id, turn.threadId, turn.turnId);
    return { openbotThreadId: packet.threadId, turn };
  });

  const resumable = (context: DeliveryContext) => {
    const turnId = context.delivery.turnId;
    const openbotThreadId = context.channelId
      ? service.store
          .contexts(context.channelId)
          .find((candidate) => candidate.agentId == context.delivery.recipientAgentId)?.threadId
      : undefined;
    const link = openbotThreadId === undefined ? undefined : links.get(openbotThreadId);
    return context.delivery.status === "running" && turnId && link
      ? { openbotThreadId: link.openbotThreadId, turn: { threadId: link.t3ThreadId, turnId } }
      : undefined;
  };

  const run = (context: DeliveryContext): Effect.Effect<void> => {
    const resumed = resumable(context);
    const started = startTurn(context).pipe(
      Effect.catch((failure) =>
        failDelivery(context, reasonOf(failure)).pipe(Effect.as(undefined)),
      ),
    );
    return (resumed ? Effect.succeed(resumed) : started).pipe(
      Effect.flatMap((started) =>
        started ? follow(context, started.openbotThreadId, started.turn) : Effect.void,
      ),
      Effect.catch((failure) =>
        Effect.logError("A channel delivery's turn could not be followed.", failure),
      ),
      Effect.ensuring(
        Effect.sync(() => {
          lanes.delete(laneOf(context.delivery.recipientAgentId, context.channelId));
          runFork(scan);
        }),
      ),
    );
  };

  const take = (context: DeliveryContext) => {
    const lane = laneOf(context.delivery.recipientAgentId, context.channelId);
    if (lanes.has(lane)) return Effect.void;
    lanes.add(lane);
    if (context.delivery.status === "queued") mailbox.setStatus(context.delivery.id, "starting");
    return Effect.forkIn(run(context), scope).pipe(Effect.asVoid);
  };

  const scan: Effect.Effect<void> = taking.withPermits(1)(
    Effect.suspend(() => Effect.forEach(mailbox.queued(), take, { discard: true })),
  );

  const recover = Effect.fn("DeliveryRunner.recover")(function* () {
    yield* taking.withPermits(1)(
      Effect.gen(function* () {
        for (const link of links.all()) {
          const messages = yield* threads
            .read(link.t3ThreadId)
            .pipe(Effect.orElseSucceed((): ReadonlyArray<TurnMessage> => []));
          remember(link.agentId, link.openbotThreadId, messages);
        }
        yield* service.recover().pipe(Effect.mapError(channelFailure));
        yield* Effect.forEach(mailbox.unfinished(), take, { discard: true });
      }),
    );
    yield* scan;
  });

  channels.runWith({
    schedule: () => {
      runFork(scan);
    },
    busy: (agentId, channelId) => lanes.has(laneOf(agentId, channelId)),
    interrupt: (_agentId, turnId, threadId) => {
      const link = links.get(threadId);
      return link === undefined
        ? Effect.void
        : threads
            .interrupt({ threadId: link.t3ThreadId, turnId })
            .pipe(Effect.mapError(channelFailure));
    },
  });

  return { scan, recover };
});

/** Runs channel deliveries as turns on the bots' threads, picking up where a restart left off. */
export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const runner = yield* makeDeliveryRunner(yield* OpenBotChannels, yield* ChannelThreads);
    yield* runner.recover();
  }),
);
