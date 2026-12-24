import { CommandId, MessageId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationMessageContext } from "@t3tools/contracts/composerContext";
import { DEFAULT_MODEL_BY_PROVIDER } from "@t3tools/contracts/model";
import {
  isOpenBotWorkThreadId,
  OpenBotBotError,
  type OpenBotVoiceInput,
  type OpenBotVoiceEvent,
} from "@t3tools/contracts/openbot";
import { isListedThreadLineage } from "@t3tools/contracts/orchestrationV2";
import { CODEX_LIVE_VOICES, type CodexLiveVoice } from "@t3tools/contracts/readAloud";
import { redactSecrets } from "@t3tools/openbot-vendor";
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
    readonly sayReport: (agentId: string, reportId: string, text: string) => void;
  }
>()("t3/openbot/OpenBotVoice") {}

const CONTENT_CHARACTER = /[\p{L}\p{N}]/gu;

/** Mirrors `@openbot/contracts/conversation-narration` `showsNarration`. */
export function showsNarration(text: string, shown: Set<string>): boolean {
  const key = text.replace(/\s+/gu, " ").trim();
  if ((key.match(CONTENT_CHARACTER)?.length ?? 0) < 2 || shown.has(key)) return false;
  shown.add(key);
  return true;
}

const parseValidLiveVoice = (value: string | null | undefined): CodexLiveVoice | null => {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  return (CODEX_LIVE_VOICES as readonly string[]).includes(trimmed)
    ? (trimmed as CodexLiveVoice)
    : null;
};

interface ActiveVoiceCall {
  readonly stop: Deferred.Deferred<void>;
  readonly botId: string;
  readonly reports: Queue.Queue<{ readonly reportId: string; readonly text: string }>;
}

const make = Effect.gen(function* () {
  const { bots, adminPolicies } = yield* OpenBotChannels.OpenBotChannels;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const turns = yield* ChannelThreads.ChannelThreads;
  const providers = yield* ProviderInstanceRegistry.ProviderInstanceRegistry;
  const random = yield* SecureRandom.SecureRandom;
  const runSync = Effect.runSyncWith(yield* Effect.context());
  const active = new Map<string, ActiveVoiceCall>();

  const sayReport = (agentId: string, reportId: string, text: string): void => {
    const trimmed = text.trim();
    if (!trimmed) return;
    for (const call of active.values()) {
      if (call.botId !== agentId) continue;
      runSync(Queue.offer(call.reports, { reportId, text: trimmed }).pipe(Effect.ignore));
    }
  };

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
    const bot = bots.all().find((candidate) => candidate.projectId === shell?.projectId);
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

    const allInstances = yield* providers.listInstances;
    const hasOtherAccounts = allInstances.some(
      (candidate) =>
        candidate.instanceId !== providerInstanceId &&
        candidate.enabled &&
        candidate.liveVoice !== undefined,
    );

    const previous = active.get(owner);
    const stop = yield* Deferred.make<void>();
    const reports = yield* Queue.unbounded<{ readonly reportId: string; readonly text: string }>();
    const entry: ActiveVoiceCall = { stop, botId: bot.id, reports };
    active.set(owner, entry);
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        if (active.get(owner) === entry) active.delete(owner);
      }).pipe(Effect.andThen(Queue.shutdown(reports))),
    );
    if (previous) yield* Deferred.succeed(previous.stop, undefined);

    const callScope = yield* Effect.scope;
    const notices = yield* Queue.unbounded<string>();
    const pending = new Set<string>();
    const startedByAsk = new Set<string>();
    const spokenItemIds = new Set<string>();
    const shownNarrations = new Map<string, Set<string>>();

    const initialSnapshot = yield* provider.snapshot.getSnapshot.pipe(
      Effect.orElseSucceed(() => null),
    );
    let signInNeeded = initialSnapshot?.auth.status === "unauthenticated";
    yield* provider.snapshot.streamChanges.pipe(
      Stream.runForEach((snap) =>
        Effect.sync(() => {
          signInNeeded = snap.auth.status === "unauthenticated";
        }),
      ),
      Effect.ignore,
      Effect.forkIn(callScope),
    );

    const ask = Effect.fn("OpenBotVoice.ask")(
      function* (text: string, liveVoice: NonNullable<OrchestrationMessageContext["liveVoice"]>) {
        if (active.get(owner) !== entry || !bots.get(bot.id)) {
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
        startedByAsk.add(turnId);
        shownNarrations.set(turnId, new Set());
        if (sent.run.status === "queued") {
          yield* Queue.offer(
            notices,
            "Your request is in the queue. The agent is still working on an earlier request. You hear the answer when the agent finishes.",
          );
        }
        // Wait for the agent turn asynchronously so long handoffs do not block the asking semaphore.
        yield* turns.wait({ threadId, turnId }).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              pending.delete(turnId);
              shownNarrations.delete(turnId);
            }),
          ),
          Effect.flatMap((result) => {
            if (active.get(owner) !== entry) return Effect.void;
            const answer = result.messages.findLast(
              (message) =>
                !message.streaming &&
                message.phase !== "commentary" &&
                message.phase !== "partial_answer" &&
                message.text.trim(),
            );
            const spoken =
              result.status === "completed" && answer
                ? answer.text
                : "The agent did not finish an answer.";
            return Effect.sync(() => {
              sayReport(bot.id, turnId, spoken);
            });
          }),
          Effect.catch(() =>
            Effect.sync(() => {
              if (active.get(owner) === entry) {
                sayReport(bot.id, turnId, "The agent did not finish an answer.");
              }
            }),
          ),
          Effect.forkIn(callScope),
        );
        return { success: true, text: "", turnId };
      },
      Effect.orElseSucceed(() => ({
        success: false,
        text: "Could not send the request to the agent.",
      })),
    );

    // Speak completed answers from turns on this thread that were not started by `ask` (e.g. routines/reports).
    yield* threads.streamDomainEvents.pipe(
      Stream.filter((event) => event.type === "turn-item.updated"),
      Stream.filter((event) => event.threadId === threadId),
      Stream.map((event) => event.payload),
      Stream.filter((item) => item.type === "assistant_message"),
      Stream.filter(
        (item) =>
          !item.streaming &&
          item.phase !== "commentary" &&
          item.phase !== "partial_answer" &&
          item.runId != null &&
          !startedByAsk.has(item.runId) &&
          item.text.trim().length > 0,
      ),
      Stream.runForEach((item) =>
        Effect.sync(() => {
          if (item.runId) sayReport(bot.id, item.runId, item.text);
        }),
      ),
      Effect.ignore,
      Effect.forkIn(callScope),
    );

    const progress = threads.streamDomainEvents.pipe(
      Stream.filter((event) => event.type === "turn-item.updated"),
      Stream.filter((event) => event.threadId === threadId),
      Stream.map((event) => event.payload),
      Stream.filter((item) => item.type === "assistant_message"),
      Stream.filter((item) => {
        if (
          item.phase !== "commentary" ||
          item.streaming ||
          item.runId == null ||
          !pending.has(item.runId) ||
          spokenItemIds.has(item.id) ||
          item.text.trim().length === 0
        ) {
          return false;
        }
        spokenItemIds.add(item.id);
        let turnShown = shownNarrations.get(item.runId);
        if (!turnShown) {
          turnShown = new Set();
          shownNarrations.set(item.runId, turnShown);
        }
        return showsNarration(item.text, turnShown);
      }),
      Stream.map((item) => redactSecrets(item.text)),
      Stream.ignore,
      Stream.merge(Stream.fromQueue(notices)),
    );

    const botProfile = bots.profile(bot.id);
    const summarize = (prompt: string) =>
      provider.textGeneration
        .generateTranscriptionPostProcessing({
          cwd: bot.workspacePath,
          prompt,
          modelSelection: {
            instanceId: provider.instanceId,
            model:
              botProfile?.modelSelection?.instanceId === provider.instanceId
                ? botProfile.modelSelection.model
                : (DEFAULT_MODEL_BY_PROVIDER[provider.driverKind] ?? "gpt-5.4"),
          },
        })
        .pipe(
          Effect.map((result) => result.transcription),
          Effect.orElseSucceed(() => ""),
        );

    const policyVoice = parseValidLiveVoice(adminPolicies.agentOverrides(bot.id).voiceId);
    const botLiveVoice = parseValidLiveVoice(bot.liveVoice);
    const resolvedVoice = botLiveVoice ?? offer.voice ?? policyVoice;
    const effectiveOffer: OpenBotVoiceInput =
      resolvedVoice === offer.voice ? offer : { ...offer, voice: resolvedVoice };

    return provider
      .liveVoice({
        offer: effectiveOffer,
        name: bot.name,
        ask,
        progress,
        reports: Stream.fromQueue(reports),
        summarize,
        redact: redactSecrets,
        redactForAgent: redactSecrets,
        otherAccounts: () => hasOtherAccounts,
        signInRequired: () => signInNeeded,
      })
      .pipe(Stream.interruptWhen(Deferred.await(stop)));
  });

  return OpenBotVoice.of({
    call: (owner, offer) => Stream.unwrap(start(owner, offer)),
    sayReport,
  });
});

export const layer = Layer.effect(OpenBotVoice, make);
