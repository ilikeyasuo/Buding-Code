import {
  CODEX_LIVE_VOICES,
  CommandId,
  isListedThreadLineage,
  isOpenBotWorkThreadId,
  MessageId,
  OpenBotBotError,
  type OpenBotVoiceInput,
  type OpenBotVoiceEvent,
  type OrchestrationMessageContext,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ChannelThreads from "./ChannelThreads.ts";
import * as OpenBotChannels from "./OpenBotChannels.ts";

export class OpenBotVoice extends Context.Service<
  OpenBotVoice,
  {
    readonly call: (
      owner: string,
      input: OpenBotVoiceInput,
    ) => Stream.Stream<OpenBotVoiceEvent, OpenBotBotError>;
  }
>()("t3/openbot/OpenBotVoice") {}

const make = Effect.gen(function* () {
  const { bots, adminPolicies } = yield* OpenBotChannels.OpenBotChannels;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const turns = yield* ChannelThreads.ChannelThreads;
  const providers = yield* ProviderInstanceRegistry.ProviderInstanceRegistry;
  const random = yield* SecureRandom.SecureRandom;
  const active = new Map<string, Deferred.Deferred<void>>();
  const start = Effect.fn("OpenBotVoice.start")(function* (
    owner: string,
    offer: OpenBotVoiceInput,
  ) {
    const { threadId, providerInstanceId } = offer;
    const shell = yield* threads.getThreadShell(threadId).pipe(
      Effect.tapError((cause) =>
        Effect.logWarning("openbot.voice.open-thread-failed", { threadId, cause }),
      ),
      Effect.mapError(
        () =>
          new OpenBotBotError({ reason: "failed", message: "Could not open the conversation." }),
      ),
    );
    const bot = bots.all().find((candidate) => candidate.projectId == shell?.projectId);
    if (
      !bot ||
      !shell ||
      shell.archivedAt != null ||
      shell.deletedAt != null ||
      isOpenBotWorkThreadId(threadId) ||
      !isListedThreadLineage(shell.lineage)
    ) {
      return yield* new OpenBotBotError({
        reason: "not-found",
        message: "Open a bot conversation before starting a call.",
      });
    }
    const provider = yield* providers.getInstance(providerInstanceId);
    if (
      !provider?.enabled ||
      !provider.liveVoice ||
      !(yield* threads.isProviderInstanceEnabledForProject({
        projectId: shell.projectId,
        instanceId: providerInstanceId,
      }))
    ) {
      return yield* new OpenBotBotError({
        reason: "failed",
        message: "Choose an enabled account with live voice.",
      });
    }

    const previous = active.get(owner);
    const stop = yield* Deferred.make<void>();
    active.set(owner, stop);
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        if (active.get(owner) == stop) active.delete(owner);
      }),
    );
    if (previous) yield* Deferred.succeed(previous, undefined);

    const notices = yield* Queue.unbounded<string>();
    const pending = new Set<string>();
    const spoken = new Set<string>();
    const ask = Effect.fn("OpenBotVoice.ask")(
      function* (text: string, liveVoice: NonNullable<OrchestrationMessageContext["liveVoice"]>) {
        if (active.get(owner) != stop || !bots.get(bot.id)) {
          return { success: false, text: "The call has ended." };
        }
        const sent = yield* threads.sendToThread({
          projectId: shell.projectId,
          commandId: CommandId.make(yield* random.uuidV4()),
          threadId,
          messageId: MessageId.make(yield* random.uuidV4()),
          text,
          context: { version: 1, records: [], liveVoice },
          attachments: [],
          mode: "queue",
          createdBy: "user",
          creationSource: offer.source,
        });
        const turnId = sent.run.id;
        pending.add(turnId);
        if (sent.run.status == "queued") {
          yield* Queue.offer(
            notices,
            "Your request is in the queue. The agent is still working on an earlier request. You hear the answer when the agent finishes.",
          );
        }
        const result = yield* turns
          .wait({ threadId, turnId })
          .pipe(Effect.ensuring(Effect.sync(() => pending.delete(turnId))));
        const answer = result.messages.findLast(
          (message) =>
            !message.streaming &&
            message.phase != "commentary" &&
            message.phase != "partial_answer" &&
            message.text.trim(),
        );
        return result.status == "completed" && answer
          ? { success: true, text: answer.text }
          : { success: false, text: "The agent did not finish an answer." };
      },
      Effect.orElseSucceed(() => ({
        success: false,
        text: "Could not send the request to the agent.",
      })),
    );
    const progress = threads.streamDomainEvents.pipe(
      Stream.filter((event) => event.type == "turn-item.updated"),
      Stream.filter((event) => event.threadId == threadId),
      Stream.map((event) => event.payload),
      Stream.filter((item) => item.type == "assistant_message"),
      Stream.filter(
        (item) =>
          item.phase == "commentary" &&
          !item.streaming &&
          item.runId != null &&
          pending.has(item.runId) &&
          !spoken.has(item.id) &&
          item.text.trim().length > 0,
      ),
      Stream.map((item) => {
        spoken.add(item.id);
        return item.text;
      }),
      Stream.ignore,
      Stream.merge(Stream.fromQueue(notices)),
    );
    const policyVoice = adminPolicies.agentOverrides(bot.id).voiceId?.trim();
    const resolvedVoice =
      offer.voice ??
      (policyVoice && (CODEX_LIVE_VOICES as readonly string[]).includes(policyVoice)
        ? (policyVoice as (typeof CODEX_LIVE_VOICES)[number])
        : null);
    const effectiveOffer: OpenBotVoiceInput =
      resolvedVoice === offer.voice ? offer : { ...offer, voice: resolvedVoice };
    return provider
      .liveVoice({ offer: effectiveOffer, name: bot.name, ask, progress })
      .pipe(Stream.interruptWhen(Deferred.await(stop)));
  });
  return OpenBotVoice.of({ call: (owner, offer) => Stream.unwrap(start(owner, offer)) });
});

export const layer = Layer.effect(OpenBotVoice, make);
