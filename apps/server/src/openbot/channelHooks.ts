import {
  type AgentSummary,
  type ChannelHooks,
  type ChannelOperationError,
  type ChannelRoutineToolPort,
  channelFailure,
} from "@t3tools/openbot-vendor";
import * as Effect from "effect/Effect";

import type { TextGeneration } from "../textGeneration/TextGeneration.ts";
import type { BotRegistry } from "./BotRegistry.ts";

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
}

export const idleDeliveryPort: DeliveryPort = {
  schedule: () => {},
  busy: () => false,
  interrupt: () => Effect.void,
  steer: () => Effect.succeed("rejected"),
};

/** How many channels one bot works in at once, as OpenBot's default per-agent task limit. */
export const BOT_CHANNEL_TURN_LIMIT = 4;

const ANSWER_FRAME =
  "Answer the request below. Put your whole answer, exactly as the request asks for it, in the `transcription` field.\n\n";

export interface ChannelHookInputs {
  readonly bots: BotRegistry;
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
  const generateWith = (agent: AgentSummary, prompt: string) => {
    const modelSelection = bots.profile(agent.id)?.modelSelection;
    return modelSelection
      ? textGeneration
          .generateTranscriptionPostProcessing({
            cwd,
            prompt: ANSWER_FRAME + prompt,
            modelSelection,
          })
          .pipe(
            Effect.map((result) => result.transcription),
            Effect.mapError(channelFailure),
          )
      : Effect.fail(channelFailure(`Bot ${agent.id} has no model to run on.`));
  };

  return {
    agents: () => bots.list(),
    generate: (lead, prompt, fallbacks = []) =>
      fallbacks.reduce(
        (attempt, fallback) => attempt.pipe(Effect.catch(() => generateWith(fallback, prompt))),
        generateWith(lead, prompt),
      ),
    schedule: (agentId) => delivery().schedule(agentId),
    busy: (agentId, channelId) => delivery().busy(agentId, channelId),
    interrupt: (agentId, turnId, threadId) => delivery().interrupt(agentId, turnId, threadId),
    channelTurnLimit: () => BOT_CHANNEL_TURN_LIMIT,
    // P3: T3's usage-limit state and backup models. Until then a limited turn fails like any other.
    usageLimited: () => false,
    usageLimitBackup: () => false,
    failedOver: () => false,
    // A follow-up to a running task goes into the bot's turn as a T3 steer instead of waiting.
    steersWhenBusy: () => true,
    steer: (_agentId, threadId, turnId, messageId, text) =>
      delivery().steer(threadId, turnId, messageId, text),
    // P3: token usage and compaction events from the T3 thread.
    reportsCompactions: () => false,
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
