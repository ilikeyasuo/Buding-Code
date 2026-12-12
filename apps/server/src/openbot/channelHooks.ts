import {
  type AgentSummary,
  type ChannelHooks,
  type ChannelOperationError,
  type ChannelRoutineToolPort,
  type ConversationSnapshot,
  channelFailure,
} from "@t3tools/openbot-vendor";
import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";

import type { TextGeneration } from "../textGeneration/TextGeneration.ts";
import type { BotRegistry } from "./BotRegistry.ts";
import type { BotUsageLimits } from "./BotUsageLimits.ts";
import type { ChannelTurnState } from "./ChannelTurnState.ts";

export type ChannelEvent =
  | {
      readonly type: "changed";
      readonly channelId: string;
      readonly revision: number;
      readonly messagesOnly: boolean;
    }
  | { readonly type: "memories"; readonly channelId: string }
  | { readonly type: "botMemories"; readonly botId: string }
  | { readonly type: "routines"; readonly channelId: string }
  | { readonly type: "memberFolders"; readonly agentIds: ReadonlyArray<string> }
  | { readonly type: "queue" }
  /** A bot was added, changed or removed, or the settings it runs on changed. */
  | { readonly type: "bots" };

/** What runs deliveries as thread turns. `DeliveryRunner` replaces the idle one at startup. */
export interface DeliveryPort {
  awaitDrain(agentId: string): Effect.Effect<void>;
  settleUnconfirmedStart(deliveryId: string): Effect.Effect<void>;
  loadedSnapshot(threadId: string): ConversationSnapshot | undefined;
  forgetThread(threadId: string, keepChannel?: boolean): Effect.Effect<void, ChannelOperationError>;
  releaseQuestions(agentId: string, threadId: string, turnId: string): void;
  schedule(agentId: string): void;
  busy(agentId: string, channelId: string): boolean;
  interrupt(
    agentId: string,
    turnId: string,
    threadId: string,
  ): Effect.Effect<void, ChannelOperationError>;
  /** Corrects a running channel turn in place; `rejected` when the turn already ended. */
  steer(
    threadId: string,
    turnId: string,
    messageId: string,
    text: string,
  ): Effect.Effect<"accepted" | "rejected" | "uncertain", ChannelOperationError>;
  /** How much channel history fits the conversation on the bot's thread, in characters. */
  contextCharacters(threadId: string): number;
}

export const idleDeliveryPort: DeliveryPort = {
  awaitDrain: () => Effect.void,
  settleUnconfirmedStart: () => Effect.void,
  loadedSnapshot: () => undefined,
  forgetThread: () => Effect.fail(channelFailure("The channel runner has not started.")),
  releaseQuestions: () => {},
  schedule: () => {},
  busy: () => false,
  interrupt: () => Effect.void,
  steer: () => Effect.succeed("rejected"),
  contextCharacters: () => CHANNEL_CONTEXT_CHARACTERS,
};

/** OpenBot's history budget for a conversation whose context window it has not seen yet. */
export const CHANNEL_CONTEXT_CHARACTERS = 120_000;

/** How many channels one bot works in at once, as OpenBot's default per-agent task limit. */
export const BOT_CHANNEL_TURN_LIMIT = 4;

const ANSWER_FRAME =
  "Answer the request below. Put your whole answer, exactly as the request asks for it, in the `transcription` field.\n\n";

export interface ChannelHookInputs {
  readonly bots: BotRegistry;
  readonly limits: BotUsageLimits;
  readonly turns: ChannelTurnState;
  readonly skipAtLimit: NonNullable<ChannelHooks["skipAtLimit"]>;
  readonly textGeneration: TextGeneration["Service"];
  readonly cwd: string;
  readonly delivery: () => DeliveryPort;
  readonly routines?: ChannelRoutineToolPort;
  readonly quietRoutineRequest?: (requestMessageId: string) => boolean;
  readonly emit: (event: ChannelEvent) => void;
  readonly logError: (message: string, error: unknown) => void;
}

export const makeChannelHooks = ({
  bots,
  limits,
  turns,
  skipAtLimit,
  textGeneration,
  cwd,
  delivery,
  routines,
  quietRoutineRequest,
  emit,
  logError,
}: ChannelHookInputs): ChannelHooks => {
  // Lead routing and summaries run without tools. T3 has no generic text call, so the one that
  // takes a free prompt carries it; it already falls back when the chosen model cannot run.
  const choiceOf = (agentId: string) => {
    const bot = bots.profile(agentId);
    return bot ? limits.choose(bot) : ({ _tag: "none" } as const);
  };
  // OpenBot keeps one of its three profile generation slots free for foreground work.
  const slots = Semaphore.makeUnsafe(3);
  let generating = 0;
  const generateWith = Effect.fn("OpenBotChannels.generate")(function* (
    agent: AgentSummary,
    prompt: string,
    background: boolean,
  ) {
    const bot = bots.profile(agent.id);
    if (!bot) return yield* channelFailure(`Bot ${agent.id} is not registered.`);
    const choice = background ? limits.choose(bot, true) : limits.take(bot);
    if (choice._tag === "held" || choice._tag === "none") {
      return yield* channelFailure(`Bot ${agent.id} has no available model.`);
    }
    generating += 1;
    return yield* textGeneration
      .generateTranscriptionPostProcessing({
        cwd,
        prompt: ANSWER_FRAME + prompt,
        modelSelection: choice.selection,
      })
      .pipe(
        Effect.map((result) => result.transcription),
        Effect.mapError(channelFailure),
        Effect.ensuring(
          Effect.sync(() => {
            generating -= 1;
          }),
        ),
      );
  }, slots.withPermits(1));

  return {
    agents: () => bots.list(),
    generate: (lead, prompt, fallbacks = [], background = false) =>
      fallbacks.reduce(
        (attempt, fallback) =>
          attempt.pipe(Effect.catch(() => generateWith(fallback, prompt, background))),
        generateWith(lead, prompt, background),
      ),
    spareGeneration: () => generating < 2,
    awaitDrain: (agentId) => delivery().awaitDrain(agentId),
    settleUnconfirmedStart: (deliveryId) => delivery().settleUnconfirmedStart(deliveryId),
    loadedSnapshot: (threadId) => delivery().loadedSnapshot(threadId),
    forgetThread: (threadId) => delivery().forgetThread(threadId),
    releaseQuestions: (agentId, threadId, turnId) =>
      delivery().releaseQuestions(agentId, threadId, turnId),
    quietTurn: turns.quietTurn,
    channelNote: turns.channelNote,
    provisionalAnswers: (agentId) => {
      const choice = choiceOf(agentId);
      return (
        (choice._tag === "own" || choice._tag === "backup") &&
        bots.provisionalAnswers(choice.selection.instanceId)
      );
    },
    retry: (agentId) => {
      const bot = bots.profile(agentId);
      if (bot) limits.retry(bot);
    },
    skipAtLimit,
    schedule: (agentId) => delivery().schedule(agentId),
    busy: (agentId, channelId) => delivery().busy(agentId, channelId),
    interrupt: (agentId, turnId, threadId) => delivery().interrupt(agentId, turnId, threadId),
    channelTurnLimit: () => BOT_CHANNEL_TURN_LIMIT,
    usageLimited: (agentId) => choiceOf(agentId)._tag === "held",
    usageLimitBackup: (agentId) => choiceOf(agentId)._tag === "backup",
    // OpenBot moves a limited bot to its backup and routes again after the move; here each turn
    // picks its model as it starts, so there is never a move to wait for.
    failedOver: () => false,
    // A follow-up to a running task goes into the bot's turn as a T3 steer instead of waiting.
    steersWhenBusy: () => true,
    steer: (_agentId, threadId, turnId, messageId, text) => {
      turns.steer(turnId);
      return delivery().steer(threadId, turnId, messageId, text);
    },
    contextCharacters: (_agentId, threadId) => delivery().contextCharacters(threadId),
    // A compaction changes the session key `DeliveryRunner` reports, so the next turn gets everything.
    reportsCompactions: () => true,
    changed: (channelId, revision, messagesOnly) =>
      emit({ type: "changed", channelId, revision, messagesOnly: messagesOnly === true }),
    memoriesChanged: (channelId) => emit({ type: "memories", channelId }),
    queueHoldChanged: () => emit({ type: "queue" }),
    memberFoldersChanged: (agentIds) => {
      if (agentIds.length > 0) emit({ type: "memberFolders", agentIds: [...agentIds] });
    },
    // Single user: the local person is the owner with full access to every bot.
    personAgentLevel: () => "manage",
    remotePerson: () => false,
    ...(routines ? { routines } : {}),
    ...(quietRoutineRequest ? { quietRoutineRequest } : {}),
    error: (error) => logError("An OpenBot channel could not coordinate its members.", error),
    routingFailed: ({ channelId, taskId, error }) =>
      logError(`Channel ${channelId} could not route task ${taskId}.`, error),
  };
};
