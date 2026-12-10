import type { ModelSelection } from "@t3tools/contracts";
import {
  type AgentSummary,
  type ChannelHooks,
  type ChannelOperationError,
  channelFailure,
} from "@t3tools/openbot-vendor";
import * as Effect from "effect/Effect";

import type { TextGeneration } from "../textGeneration/TextGeneration.ts";
import type { Bot, BotRegistry } from "./BotRegistry.ts";

export type ChannelEvent =
  | {
      readonly type: "changed";
      readonly channelId: string;
      readonly revision: number;
      readonly messagesOnly: boolean;
    }
  | { readonly type: "memories"; readonly channelId: string }
  | { readonly type: "queue" };

/** What runs deliveries as thread turns. `DeliveryRunner` replaces the idle one at startup. */
export interface DeliveryPort {
  schedule(agentId: string): void;
  busy(agentId: string, channelId: string): boolean;
  interrupt(
    agentId: string,
    turnId: string,
    threadId: string,
  ): Effect.Effect<void, ChannelOperationError>;
}

export const idleDeliveryPort: DeliveryPort = {
  schedule: () => {},
  busy: () => false,
  interrupt: () => Effect.void,
};

const ANSWER_FRAME =
  "Answer the request below. Put your whole answer, exactly as the request asks for it, in the `transcription` field.\n\n";

const modelSelectionOf = (bot: Bot): ModelSelection =>
  ({ instanceId: bot.providerInstanceId, model: bot.model }) as ModelSelection;

export interface ChannelHookInputs {
  readonly bots: BotRegistry;
  readonly textGeneration: TextGeneration["Service"];
  readonly cwd: string;
  readonly delivery: () => DeliveryPort;
  readonly emit: (event: ChannelEvent) => void;
  readonly logError: (message: string, error: unknown) => void;
}

export const makeChannelHooks = ({
  bots,
  textGeneration,
  cwd,
  delivery,
  emit,
  logError,
}: ChannelHookInputs): ChannelHooks => {
  // Lead routing and summaries run without tools. T3 has no generic text call, so the one that
  // takes a free prompt carries it; it already falls back when the chosen model cannot run.
  const generateWith = (agent: AgentSummary, prompt: string) => {
    const bot = bots.get(agent.id);
    return bot
      ? textGeneration
          .generateTranscriptionPostProcessing({
            cwd,
            prompt: ANSWER_FRAME + prompt,
            modelSelection: modelSelectionOf(bot),
          })
          .pipe(
            Effect.map((result) => result.transcription),
            Effect.mapError(channelFailure),
          )
      : Effect.fail(channelFailure(`Bot ${agent.id} is not registered.`));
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
    // P0 runs one turn per bot at a time through `busy`; per-channel limits come with P3.
    channelTurnLimit: () => 1,
    // P3: T3's usage-limit state and backup models. Until then a limited turn fails like any other.
    usageLimited: () => false,
    usageLimitBackup: () => false,
    failedOver: () => false,
    // P3: steering maps to sending into the running T3 turn. Until then messages queue.
    steersWhenBusy: () => false,
    // P3: token usage and compaction events from the T3 thread.
    reportsCompactions: () => false,
    changed: (channelId, revision, messagesOnly) =>
      emit({ type: "changed", channelId, revision, messagesOnly: messagesOnly === true }),
    memoriesChanged: (channelId) => emit({ type: "memories", channelId }),
    queueHoldChanged: () => emit({ type: "queue" }),
    // P1 syncs the bot project's external folders; P0 bots work in their own project only.
    memberFoldersChanged: () => {},
    // Single user: the local person is the owner with full access to every bot.
    personAgentLevel: () => "manage",
    remotePerson: () => false,
    // P6 maps channel routines to T3 scheduled tasks; without the port the routine tools are hidden.
    error: (error) => logError("An OpenBot channel could not coordinate its members.", error),
    routingFailed: ({ channelId, taskId, error }) =>
      logError(`Channel ${channelId} could not route task ${taskId}.`, error),
  };
};
