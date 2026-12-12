// OpenBot's drain scheduler for channel lanes: each queued delivery becomes one turn on the
// bot's thread for that channel, and the turn's replies flow back as conversation events.
import { type ChatAttachment, ChatAttachmentId } from "@t3tools/contracts";
import {
  type AttachmentSummary,
  type ChannelOperationError,
  type ConversationSnapshot,
  type DeliveryContext,
  type T3Threads,
  channelFailure,
} from "@t3tools/openbot-vendor";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import { BOT_CHANNEL_TURN_LIMIT, CHANNEL_CONTEXT_CHARACTERS } from "./channelHooks.ts";
import {
  type ChannelThreadError,
  ChannelThreads,
  type ChannelTurn,
  type ThreadSession,
  type TurnMessage,
} from "./ChannelThreads.ts";
import { toConversationSnapshot } from "./conversationSnapshot.ts";
import { OpenBotChannels } from "./OpenBotChannels.ts";

const laneOf = (agentId: string, channelId: string | undefined) =>
  `${agentId}\u0000${channelId ?? ""}`;

const toChatAttachment = (summary: AttachmentSummary): ChatAttachment => ({
  type: summary.kind,
  id: ChatAttachmentId.make(summary.id),
  name: summary.name,
  mimeType: summary.mimeType,
  sizeBytes: summary.size,
});

const stated = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));
const reasonOf = (failure: ChannelOperationError | ChannelThreadError) =>
  failure._tag === "ChannelOperationError" ? stated(failure.cause) : failure.reason;

export const makeDeliveryRunner = Effect.fn("DeliveryRunner.make")(function* (
  channels: OpenBotChannels["Service"],
  threads: ChannelThreads["Service"],
) {
  const { service, mailbox, bots, database, links, limits, turns } = channels;
  const scope = yield* Effect.scope;
  const runFork = Effect.runForkWith(yield* Effect.context<never>());
  // The channel layer reads conversations synchronously; T3 threads are read ahead into here.
  const snapshots = new Map<string, ConversationSnapshot>();
  // A progress update only captures the active turn. Merge it into history once on completion.
  const progress = new Map<string, ConversationSnapshot>();
  const lanes = new Set<string>();
  const starts = new Map<string, { agentId: string; done: Deferred.Deferred<void> }>();
  const active = new Map<string, { agentId: string; threadId: string; turnId: string }>();
  const taking = yield* Semaphore.make(1);
  // The provider conversation each bot thread continued when its channel history was last read.
  const sessions = new Map<string, ThreadSession>();
  const onBackup = new Set<string>();
  const wakes = new Set<number>();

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
    activeProviderSession: (threadId, provider) => {
      const session = sessions.get(threadId);
      return session === undefined
        ? null
        : {
            id: session.key,
            threadId,
            provider,
            externalSessionId: session.key,
            model: "",
            effort: "",
            state: "active",
            createdAt: "",
            updatedAt: "",
            resumeCursor: null,
          };
    },
  } satisfies T3Threads;

  yield* threads.updates.pipe(
    Stream.runForEach((item) =>
      Effect.sync(() => {
        const running = active.get(item.threadId);
        if (!running || running.turnId !== item.runId) return;
        const { agentId, threadId, turnId } = running;
        turns.observe(turnId, item);
        if (item.type === "assistant_message") {
          const incoming = toConversationSnapshot(
            agentId,
            threadId,
            [
              {
                id: item.messageId,
                turnId,
                text: item.text,
                createdAt: DateTime.formatIso(item.startedAt ?? item.updatedAt),
                streaming: item.streaming,
                phase: item.phase,
              },
            ],
            turnId,
          );
          const previous = progress.get(threadId);
          const message = incoming.messages[0]!;
          const messages = previous?.messages.slice() ?? [];
          const index = messages.findIndex((entry) => entry.id === message.id);
          if (index < 0) messages.push(message);
          else messages[index] = message;
          progress.set(threadId, {
            ...incoming,
            messages,
            revision: (previous?.revision ?? 0) + 1,
          });
        }
        if (item.type === "assistant_message" || item.type === "dynamic_tool") {
          service.event({
            type: "turn-progress",
            running: true,
            agentId,
            threadId,
            turnId,
            detail: "",
          });
        }
      }),
    ),
    Effect.catch((failure) => Effect.logError("Channel progress stopped.", failure)),
    Effect.forkIn(scope, { startImmediately: true }),
  );

  // Held work starts again when the limit it waits on ends; one timer per reset time.
  const wakeAt = Effect.fn("DeliveryRunner.wakeAt")(function* (until: number) {
    if (wakes.has(until)) return;
    wakes.add(until);
    const now = yield* Clock.currentTimeMillis;
    yield* Effect.sleep(Duration.millis(Math.max(0, until - now))).pipe(
      Effect.andThen(service.wake()),
      Effect.andThen(Effect.suspend(() => scan)),
      Effect.catch((failure) =>
        Effect.logError("Held channel work could not start again.", failure),
      ),
      Effect.ensuring(Effect.sync(() => wakes.delete(until))),
      Effect.forkIn(scope),
    );
  });

  /** The bot's model is at its usage limit: run the task again on a backup, or once it ends. */
  const holdForLimit = Effect.fn("DeliveryRunner.holdForLimit")(function* (
    context: DeliveryContext,
    detail: { readonly turnId?: string },
  ) {
    const agentId = context.delivery.recipientAgentId;
    const bot = bots.profile(agentId);
    const next = bot === undefined ? ({ _tag: "none" } as const) : limits.choose(bot);
    if (next._tag !== "backup" && next._tag !== "held") return false;
    if (!(yield* service.requeueForLimit(context.delivery.id))) return false;
    mailbox.setStatus(context.delivery.id, "interrupted", {
      ...detail,
      error: "The bot's model reached its usage limit.",
    });
    if (next._tag === "backup") {
      onBackup.add(agentId);
      service.noteModelSwitch(
        agentId,
        `Usage limit reached. Switched to ${next.selection.model}.`,
        "model-switch:usage-limit",
      );
    } else {
      yield* wakeAt(next.until);
    }
    return true;
  });

  const failDelivery = Effect.fn("DeliveryRunner.failDelivery")(function* (
    context: DeliveryContext,
    reason: string,
  ) {
    mailbox.setStatus(context.delivery.id, "failed", { error: reason });
    if (context.channelId !== undefined) {
      yield* service.deliveryFailed(context.delivery.id, reason);
    }
  });

  const follow = Effect.fn("DeliveryRunner.follow")(function* (
    context: DeliveryContext,
    openbotThreadId: string | null,
    turn: ChannelTurn,
    instanceId: string | null,
  ) {
    const agentId = context.delivery.recipientAgentId;
    const ended = yield* threads.wait(turn);
    const failure = turns.finish(turn.turnId, ended.status);
    if (openbotThreadId !== null && links.get(openbotThreadId)?.t3ThreadId !== turn.threadId)
      return;
    if (ended.usageLimit !== null && openbotThreadId !== null) {
      const resetAt = ended.usageLimit.resetAt;
      const ownInstance = instanceId ?? bots.profile(agentId)?.modelSelection?.instanceId;
      const resetMs = resetAt === null ? Number.NaN : Date.parse(resetAt);
      if (ownInstance !== undefined && Number.isFinite(resetMs)) limits.limit(ownInstance, resetMs);
      // The channel runs the task again itself, so T3's own resume would answer it twice.
      if (resetAt !== null) yield* threads.keepLimitedTurn({ turn, resetAt });
      if (yield* holdForLimit(context, { turnId: turn.turnId })) return;
    }
    if (openbotThreadId === null) {
      mailbox.setStatus(context.delivery.id, ended.status, { turnId: turn.turnId });
      return;
    }
    const previous = snapshots.get(openbotThreadId);
    const earlier = previous?.messages.filter((message) => message.turnId !== turn.turnId) ?? [];
    const completed = toConversationSnapshot(agentId, openbotThreadId, ended.messages);
    const snapshot = {
      ...completed,
      messages: [...earlier, ...completed.messages],
      revision: (previous?.revision ?? 0) + 1,
    };
    progress.delete(openbotThreadId);
    snapshots.set(openbotThreadId, snapshot);
    service.event({ type: "conversation", snapshot });
    if (failure !== undefined) {
      yield* failDelivery(context, failure);
      return;
    }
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
    if (context.channelId === undefined) {
      const bot = bots.profile(agentId);
      if (bot === undefined) return yield* channelFailure(`Bot ${agentId} is not registered.`);
      // A returned answer goes into the bot's own thread, on the model chosen there.
      const turn = yield* threads.start({
        key: `openbot-delivery:${context.delivery.id}`,
        thread: context.taskId,
        threadKey: `openbot-return:${context.delivery.id}`,
        bot,
        modelSelection: null,
        title: bot.name,
        prompt: context.delivery.text,
        attachments: [],
      });
      mailbox.setStatus(context.delivery.id, "running", { turnId: turn.turnId });
      return { openbotThreadId: null as string | null, turn, instanceId: null as string | null };
    }
    const agentBot = bots.profile(agentId);
    if (agentBot === undefined) return yield* channelFailure(`Bot ${agentId} is not registered.`);
    const choice = limits.take(agentBot);
    if (choice._tag === "none") {
      return yield* channelFailure(`${agentBot.name} has no model. Choose one in its settings.`);
    }
    if (choice._tag === "held") {
      if (yield* holdForLimit(context, {})) return;
      return yield* channelFailure(`${agentBot.name} is at its usage limit.`);
    }
    if (choice._tag === "own" && onBackup.delete(agentId)) {
      service.noteModelSwitch(
        agentId,
        `Usage limit ended. Switched back to ${choice.selection.model}.`,
        "model-switch:usage-limit-ended",
      );
    }
    const contextThreadId = service.store.context(context.channelId, agentId).threadId;
    const linked = links.get(contextThreadId)?.t3ThreadId;
    if (linked === undefined) sessions.delete(contextThreadId);
    else sessions.set(contextThreadId, yield* threads.session(linked));
    const packet = yield* service.prepare(context);
    if (packet === null) {
      mailbox.setStatus(context.delivery.id, "interrupted", {
        error: "The channel was deleted before starting.",
      });
      return;
    }
    const bot = agentBot;
    const channel = context.channelId ? service.store.get(context.channelId) : null;
    const thread = links.get(packet.threadId)?.t3ThreadId;
    // A started-over thread keeps nothing from the T3 thread it left.
    if (thread === undefined) snapshots.delete(packet.threadId);
    const generation = links.generation(packet.threadId);
    const before = sessions.get(packet.threadId);
    // Only the provider conversation that read the earlier history can take just the new part.
    const delta = service.delta(context.delivery.id);
    const sendsDelta =
      delta !== undefined &&
      service.sendsDelta(
        context.delivery.id,
        before !== undefined && before.instanceId == choice.selection.instanceId ? before.key : "",
      );
    const text = sendsDelta ? delta.text : packet.text;
    const essentialMemories = channels.botMemories.essentialBlock(agentId);
    const prompt = essentialMemories === null ? text : `${essentialMemories}\n\n${text}`;
    const turn = yield* threads.start({
      key: `openbot-delivery:${context.delivery.id}`,
      thread,
      threadKey: `openbot-thread:${packet.threadId}${generation > 0 ? `:${generation}` : ""}`,
      bot,
      modelSelection: choice.selection,
      title: channel ? `${bot.name} · #${channel.name}` : bot.name,
      prompt,
      attachments: mailbox.deliveryAttachments(context.delivery.id).map(toChatAttachment),
    });
    links.put({ openbotThreadId: packet.threadId, t3ThreadId: turn.threadId, agentId });
    mailbox.setStatus(context.delivery.id, "running", { turnId: turn.turnId });
    const after = yield* threads.session(turn.threadId);
    sessions.set(packet.threadId, after);
    yield* service.accepted(context.delivery.id, after.key, turn.turnId);
    return {
      openbotThreadId: packet.threadId,
      turn,
      instanceId: choice.selection.instanceId as string | null,
    };
  });

  const resumable = (context: DeliveryContext) => {
    const turnId = context.delivery.turnId;
    if (context.channelId === undefined) {
      return context.delivery.status === "running" && turnId && context.taskId
        ? {
            openbotThreadId: null as string | null,
            turn: { threadId: context.taskId, turnId },
            instanceId: null as string | null,
          }
        : undefined;
    }
    const openbotThreadId = service.store
      .contexts(context.channelId)
      .find((candidate) => candidate.agentId == context.delivery.recipientAgentId)?.threadId;
    const link = openbotThreadId === undefined ? undefined : links.get(openbotThreadId);
    return context.delivery.status === "running" && turnId && link
      ? {
          openbotThreadId: link.openbotThreadId,
          turn: { threadId: link.t3ThreadId, turnId },
          instanceId: null,
        }
      : undefined;
  };

  const run = (context: DeliveryContext, done: Deferred.Deferred<void>): Effect.Effect<void> => {
    const resumed = resumable(context);
    const started = startTurn(context).pipe(
      Effect.catch((failure) =>
        failDelivery(context, reasonOf(failure)).pipe(Effect.as(undefined)),
      ),
    );
    return (resumed ? Effect.succeed(resumed) : started).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          starts.delete(context.delivery.id);
          Deferred.doneUnsafe(done, Effect.void);
        }),
      ),
      Effect.flatMap((started) => {
        if (!started) return Effect.void;
        const { turn, openbotThreadId, instanceId } = started;
        if (openbotThreadId !== null) {
          active.set(turn.threadId, {
            agentId: context.delivery.recipientAgentId,
            threadId: openbotThreadId,
            turnId: turn.turnId,
          });
        }
        return follow(context, openbotThreadId, turn, instanceId).pipe(
          Effect.catch((failure) => {
            turns.finish(turn.turnId, "failed");
            return failDelivery(context, reasonOf(failure));
          }),
          Effect.ensuring(
            Effect.sync(() => {
              active.delete(turn.threadId);
              if (openbotThreadId !== null) progress.delete(openbotThreadId);
            }),
          ),
        );
      }),
      Effect.catch((failure) =>
        Effect.logError("A channel delivery's failure could not be recorded.", failure),
      ),
      Effect.ensuring(
        Effect.sync(() => {
          lanes.delete(laneOf(context.delivery.recipientAgentId, context.channelId));
          runFork(scan);
        }),
      ),
    );
  };

  const take = Effect.fn("DeliveryRunner.take")((context: DeliveryContext) => {
    const lane = laneOf(context.delivery.recipientAgentId, context.channelId);
    if (lanes.has(lane)) return Effect.void;
    lanes.add(lane);
    if (context.delivery.status === "queued") mailbox.setStatus(context.delivery.id, "starting");
    const done = Deferred.makeUnsafe<void>();
    starts.set(context.delivery.id, { agentId: context.delivery.recipientAgentId, done });
    return Effect.forkIn(run(context, done), scope).pipe(Effect.asVoid);
  });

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

  const releaseQuestions = Effect.fn("DeliveryRunner.releaseQuestions")(
    (threadId: string, turnId: string) =>
      threads
        .releaseQuestions({ threadId, turnId })
        .pipe(
          Effect.catch((failure) =>
            Effect.logError("Could not release a channel question.", failure),
          ),
        ),
  );

  channels.runWith({
    loadedSnapshot: (threadId) => progress.get(threadId) ?? snapshots.get(threadId),
    // Only wait for acceptance. Waiting for completion here would block deletion on a running bot.
    awaitDrain: (agentId) =>
      Effect.forEach(
        [...starts.values()].filter((start) => start.agentId === agentId),
        (start) => Deferred.await(start.done),
        { discard: true },
      ),
    settleUnconfirmedStart: (deliveryId) => {
      const start = starts.get(deliveryId);
      return start ? Deferred.await(start.done) : Effect.void;
    },
    forgetThread: Effect.fn("DeliveryRunner.forgetThread")(function* (
      threadId,
      keepChannel = false,
    ) {
      for (const id of links.workThreads(threadId)) {
        yield* threads.remove(id).pipe(Effect.mapError(channelFailure));
        active.delete(id);
      }
      links.forget(threadId, keepChannel);
      sessions.delete(threadId);
      progress.delete(threadId);
      snapshots.delete(threadId);
    }),
    releaseQuestions: (agentId, threadId, turnId) => {
      const link = links.get(threadId);
      if (link?.agentId !== agentId) return;
      runFork(releaseQuestions(link.t3ThreadId, turnId));
    },
    // OpenBot's budget: twice the context window in characters, at most its default.
    contextCharacters: (threadId) => {
      const tokens = sessions.get(threadId)?.contextTokens ?? null;
      return tokens === null || tokens <= 1
        ? CHANNEL_CONTEXT_CHARACTERS
        : Math.min(CHANNEL_CONTEXT_CHARACTERS, tokens * 2);
    },
    schedule: () => {
      runFork(scan);
    },
    busy: (agentId, channelId) =>
      lanes.has(laneOf(agentId, channelId)) ||
      [...lanes].filter((lane) => lane.startsWith(`${agentId}\u0000`)).length >=
        BOT_CHANNEL_TURN_LIMIT,
    interrupt: (_agentId, turnId, threadId) => {
      const link = links.get(threadId);
      return link === undefined
        ? Effect.void
        : threads
            .interrupt({ threadId: link.t3ThreadId, turnId })
            .pipe(Effect.mapError(channelFailure));
    },
    steer: Effect.fn("DeliveryRunner.steer")(function* (threadId, turnId, messageId, text) {
      const link = links.get(threadId);
      if (!link) return "rejected" as const;
      const session = sessions.get(threadId);
      const release = releaseQuestions(link.t3ThreadId, turnId);
      const steer = threads
        .steer({
          key: `openbot-steer:${turnId}:${messageId}:${text}`,
          threadId: link.t3ThreadId,
          text,
        })
        .pipe(Effect.mapError(channelFailure));
      // Claude needs the correction before its pending question is cancelled.
      if (session && bots.driverOf(session.instanceId) == "claudeAgent") {
        return yield* steer.pipe(Effect.ensuring(release));
      }
      yield* release;
      return yield* steer;
    }),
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
