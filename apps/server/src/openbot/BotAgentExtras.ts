import { OpenBotChannelError } from "@t3tools/contracts";
import {
  BackgroundCompaction,
  PromptSuggestions,
  automaticApiReference,
  backgroundCompactionControl,
  createBackgroundCompactionPreferenceStore,
  createPromptSuggestionsPreferenceStore,
  promptSuggestionsControl,
  referenceBlock,
  type BackgroundCompactionUsage,
} from "@t3tools/openbot-vendor/agent-extras";
import {
  GeminiLiveVoice,
  createVoiceAudioPreferenceStore,
  geminiLiveSetup,
  speechTextFromMarkdown,
  voiceAudioControl,
  type GeminiLiveVoiceHooks,
} from "@t3tools/openbot-vendor/gemini-live";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import type {
  OpenBotAgentExtrasAction,
  OpenBotAgentExtrasResult,
  OpenBotAgentExtrasSnapshot,
} from "@t3tools/contracts";

export type ApiReferenceClient = Parameters<typeof automaticApiReference>[0];
export type ApiReferenceFetcher = Parameters<typeof automaticApiReference>[2];
export type PromptSuggestionEvent = Parameters<
  ConstructorParameters<typeof PromptSuggestions>[0]["emit"]
>[0];
export type VoiceAudioModelSummary = ReturnType<Parameters<typeof voiceAudioControl>[1]>[number];

export interface ScreenAskRequest {
  readonly agentId: string;
  readonly prompt: string;
  readonly imageBase64?: string;
  readonly mimeType?: string;
  readonly windowTitle?: string;
}

export interface ScreenAskOutcome {
  readonly accepted: boolean;
  readonly deliveryId?: string;
}

export interface BotAgentExtrasOptions {
  readonly stateDir: string;
  readonly listModels?: () => readonly VoiceAudioModelSummary[];
  readonly emitAgentEvent?: (event: PromptSuggestionEvent) => void;
  readonly redact?: (text: string) => string;
  readonly geminiLiveHooks?: GeminiLiveVoiceHooks;
  readonly onScreenAsk?: (
    input: ScreenAskRequest,
  ) => Effect.Effect<ScreenAskOutcome, OpenBotChannelError>;
  readonly changed?: () => void;
}

const PersistedAgentExtras = Schema.Struct({
  version: Schema.Literal(1),
  spokenReplies: Schema.Boolean,
  readRepliesAloud: Schema.Boolean,
  apiReferenceEnabled: Schema.Boolean,
});
type PersistedAgentExtras = typeof PersistedAgentExtras.Type;

const PersistedAgentExtrasJson = Schema.fromJsonString(PersistedAgentExtras);
const decodePersistedExtras = Schema.decodeUnknownEffect(PersistedAgentExtrasJson);
const encodePersistedExtras = Schema.encodeEffect(PersistedAgentExtrasJson);

const DEFAULT_PERSISTED_EXTRAS: PersistedAgentExtras = {
  version: 1,
  spokenReplies: false,
  readRepliesAloud: false,
  apiReferenceEnabled: true,
};

const unwrapCause = (error: unknown): unknown =>
  typeof error === "object" && error !== null && "cause" in error
    ? (error as { readonly cause: unknown }).cause
    : error;

const isOpenBotChannelError = Schema.is(OpenBotChannelError);

const extrasFailure = (error: unknown, fallback: string): OpenBotChannelError => {
  if (isOpenBotChannelError(error)) return error;
  const cause = unwrapCause(error);
  return new OpenBotChannelError({
    reason: "failed",
    message: cause instanceof Error && cause.message.length > 0 ? cause.message : fallback,
  });
};

const fallbackGeminiLiveHooks = (
  redact: (text: string) => string,
  onEnded: (sessionId: string) => void,
): GeminiLiveVoiceHooks => ({
  agent: (agentId) => {
    throw new Error(`Gemini Live Voice is not configured for agent ${agentId}.`);
  },
  apiKey: () => null,
  send: () => Effect.fail({ cause: new Error("Gemini Live Voice relay is not configured.") }),
  reply: () => null,
  emit: (event) => {
    if (event.type === "ended") onEnded(event.sessionId);
  },
  redact,
});

export const makeBotAgentExtras = Effect.fn("OpenBot.agentExtras")(function* (
  options: BotAgentExtrasOptions,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const persistLock = Semaphore.makeUnsafe(1);

  const redact = options.redact ?? ((text: string) => text);

  const backgroundCompactionStore = createBackgroundCompactionPreferenceStore(
    path.join(options.stateDir, "openbot-background-compaction.json"),
  );
  const promptSuggestionsStore = createPromptSuggestionsPreferenceStore(
    path.join(options.stateDir, "openbot-prompt-suggestions.json"),
  );
  const voiceAudioStore = createVoiceAudioPreferenceStore(
    path.join(options.stateDir, "openbot-voice-audio.json"),
  );

  yield* backgroundCompactionStore
    .load()
    .pipe(
      Effect.mapError((error) =>
        extrasFailure(error, "Could not load background compaction preference."),
      ),
    );
  yield* promptSuggestionsStore
    .load()
    .pipe(
      Effect.mapError((error) =>
        extrasFailure(error, "Could not load prompt suggestions preference."),
      ),
    );
  yield* voiceAudioStore
    .load()
    .pipe(
      Effect.mapError((error) => extrasFailure(error, "Could not load voice audio preference.")),
    );

  const extrasFile = path.join(options.stateDir, "openbot-agent-extras-v1.json");
  let persisted: PersistedAgentExtras = { ...DEFAULT_PERSISTED_EXTRAS };
  if (yield* fs.exists(extrasFile).pipe(Effect.orElseSucceed(() => false))) {
    const raw = yield* fs.readFileString(extrasFile).pipe(Effect.orElseSucceed(() => ""));
    if (raw.length > 0) {
      const decoded = yield* decodePersistedExtras(raw).pipe(
        Effect.orElseSucceed(() => DEFAULT_PERSISTED_EXTRAS),
      );
      persisted = { ...decoded };
    }
  }

  const savePersisted = Effect.fn("OpenBot.agentExtrasSavePersisted")(function* (
    next: PersistedAgentExtras,
  ): Effect.fn.Return<void, OpenBotChannelError> {
    yield* persistLock.withPermit(
      Effect.gen(function* () {
        const serialized = yield* encodePersistedExtras(next).pipe(
          Effect.mapError((error) =>
            extrasFailure(error, "Could not encode agent extras preferences."),
          ),
        );
        yield* fs
          .makeDirectory(path.dirname(extrasFile), { recursive: true })
          .pipe(
            Effect.mapError((error) =>
              extrasFailure(error, "Could not create agent extras directory."),
            ),
          );
        yield* fs
          .writeFileString(extrasFile, serialized)
          .pipe(
            Effect.mapError((error) =>
              extrasFailure(error, "Could not save agent extras preferences."),
            ),
          );
        persisted = next;
      }),
    );
  });

  let activeGeminiSessionId: string | null = null;
  let activeGeminiAgentId: string | null = null;

  const clearSessionIfActive = (sessionId: string) => {
    if (activeGeminiSessionId === sessionId) {
      activeGeminiSessionId = null;
      activeGeminiAgentId = null;
      options.changed?.();
    }
  };

  const baseCompaction = new BackgroundCompaction({
    enabled: () => backgroundCompactionStore.get().enabled,
  });

  const compactionCtrl = backgroundCompactionControl(backgroundCompactionStore, (enabled) => {
    if (!enabled) baseCompaction.dropAll();
    options.changed?.();
  });

  const suggestionsCtrl = promptSuggestionsControl(promptSuggestionsStore);
  const promptSuggestions = new PromptSuggestions({
    enabled: () => suggestionsCtrl.get().enabled,
    emit: (event) => {
      options.emitAgentEvent?.(event);
    },
    mask: redact,
  });

  const voiceAudioCtrl = voiceAudioControl(
    voiceAudioStore,
    () => [...(options.listModels?.() ?? [])],
    () => {
      options.changed?.();
    },
  );

  const geminiHooks: GeminiLiveVoiceHooks = options.geminiLiveHooks
    ? {
        ...options.geminiLiveHooks,
        emit: (event, memberId) => {
          if (event.type === "ended") clearSessionIfActive(event.sessionId);
          options.geminiLiveHooks?.emit(event, memberId);
        },
      }
    : fallbackGeminiLiveHooks(redact, clearSessionIfActive);

  const geminiLive = new GeminiLiveVoice(geminiHooks);

  const snapshot = (): OpenBotAgentExtrasSnapshot => {
    const voice = voiceAudioCtrl.read();
    return {
      backgroundCompaction: compactionCtrl.get(),
      promptSuggestions: suggestionsCtrl.get(),
      voiceAudio: {
        available: voice.available,
        enabled: voice.enabled,
        spokenReplies: persisted.spokenReplies,
        readRepliesAloud: persisted.readRepliesAloud,
      },
      geminiLive: {
        configured: geminiLive.available(),
        activeSessionId: activeGeminiSessionId,
        activeAgentId: activeGeminiAgentId,
      },
      apiReference: {
        enabled: persisted.apiReferenceEnabled,
      },
    };
  };

  const action = Effect.fn("OpenBot.agentExtrasAction")(function* (
    input: OpenBotAgentExtrasAction,
  ): Effect.fn.Return<OpenBotAgentExtrasResult, OpenBotChannelError> {
    switch (input._tag) {
      case "setBackgroundCompaction": {
        yield* compactionCtrl
          .set(input.enabled)
          .pipe(
            Effect.mapError((error) =>
              extrasFailure(error, "Could not update background compaction setting."),
            ),
          );
        return { _tag: "snapshot", snapshot: snapshot() };
      }
      case "setPromptSuggestions": {
        yield* suggestionsCtrl
          .set(input.enabled)
          .pipe(
            Effect.mapError((error) =>
              extrasFailure(error, "Could not update prompt suggestions setting."),
            ),
          );
        options.changed?.();
        return { _tag: "snapshot", snapshot: snapshot() };
      }
      case "setVoiceAudio": {
        if (input.provider !== undefined && input.enabled !== undefined) {
          yield* voiceAudioCtrl
            .set({ provider: input.provider, enabled: input.enabled })
            .pipe(
              Effect.mapError((error) =>
                extrasFailure(error, "Could not update voice audio provider setting."),
              ),
            );
        }
        const wasSpokenReplies = persisted.spokenReplies;
        const nextSpokenReplies = input.spokenReplies ?? persisted.spokenReplies;
        let nextReadRepliesAloud = input.readRepliesAloud ?? persisted.readRepliesAloud;
        // OpenBot v0.91.1: enabling Spoken replies from off -> on also enables Read replies aloud.
        if (
          !wasSpokenReplies &&
          nextSpokenReplies &&
          input.readRepliesAloud === undefined &&
          !nextReadRepliesAloud
        ) {
          nextReadRepliesAloud = true;
        }
        if (
          nextSpokenReplies !== persisted.spokenReplies ||
          nextReadRepliesAloud !== persisted.readRepliesAloud
        ) {
          yield* savePersisted({
            ...persisted,
            spokenReplies: nextSpokenReplies,
            readRepliesAloud: nextReadRepliesAloud,
          });
          options.changed?.();
        }
        return { _tag: "snapshot", snapshot: snapshot() };
      }
      case "setApiReference": {
        if (input.enabled !== persisted.apiReferenceEnabled) {
          yield* savePersisted({ ...persisted, apiReferenceEnabled: input.enabled });
          options.changed?.();
        }
        return { _tag: "snapshot", snapshot: snapshot() };
      }
      case "geminiLiveSessionStart": {
        const session = yield* geminiLive
          .start(input.agentId)
          .pipe(
            Effect.mapError((error) =>
              extrasFailure(error, "Could not start Gemini Live Voice session."),
            ),
          );
        activeGeminiSessionId = session.sessionId;
        activeGeminiAgentId = input.agentId;
        options.changed?.();
        return {
          _tag: "geminiLiveSession",
          session,
          snapshot: snapshot(),
        };
      }
      case "geminiLiveSessionStop": {
        yield* geminiLive.stop(input.sessionId);
        clearSessionIfActive(input.sessionId);
        return { _tag: "snapshot", snapshot: snapshot() };
      }
      case "geminiLiveAsk": {
        yield* geminiLive
          .ask({
            sessionId: input.sessionId,
            callId: input.callId,
            request: input.request,
            heard: input.heard ? [...input.heard] : [],
          })
          .pipe(
            Effect.mapError((error) =>
              extrasFailure(error, "Could not relay Gemini Live Voice request."),
            ),
          );
        return { _tag: "snapshot", snapshot: snapshot() };
      }
      case "screenAsk": {
        const request: ScreenAskRequest = {
          agentId: input.agentId,
          prompt: input.prompt,
          ...(input.imageBase64 === undefined ? {} : { imageBase64: input.imageBase64 }),
          ...(input.mimeType === undefined ? {} : { mimeType: input.mimeType }),
          ...(input.windowTitle === undefined ? {} : { windowTitle: input.windowTitle }),
        };
        if (options.onScreenAsk) {
          const outcome = yield* options.onScreenAsk(request);
          return {
            _tag: "screenAsk",
            accepted: outcome.accepted,
            agentId: input.agentId,
            prompt: input.prompt,
            ...(outcome.deliveryId === undefined ? {} : { deliveryId: outcome.deliveryId }),
          };
        }
        return {
          _tag: "screenAsk",
          accepted: true,
          agentId: input.agentId,
          prompt: input.prompt,
        };
      }
    }
  });

  const lookupApiReference = Effect.fn("OpenBot.agentExtrasLookupApiReference")(function* (
    client: ApiReferenceClient,
    text: string,
    fetcher?: ApiReferenceFetcher,
  ) {
    if (!persisted.apiReferenceEnabled) return null;
    const found = yield* automaticApiReference(client, text, fetcher);
    if (!found) return null;
    return {
      url: found.url,
      text: found.text,
      block: referenceBlock(found),
    };
  });

  const observeCompaction = (
    agentId: string,
    threadId: string,
    client: ApiReferenceClient,
    usage: BackgroundCompactionUsage,
  ) => {
    baseCompaction.observe(agentId, threadId, client, usage);
  };

  const close = () =>
    Effect.sync(() => {
      baseCompaction.dispose();
      geminiLive.dispose();
      activeGeminiSessionId = null;
      activeGeminiAgentId = null;
    });

  return {
    snapshot,
    action,
    backgroundCompaction: baseCompaction,
    backgroundCompactionControl: compactionCtrl,
    observeCompaction,
    promptSuggestions,
    promptSuggestionsControl: suggestionsCtrl,
    voiceAudioControl: voiceAudioCtrl,
    geminiLive,
    geminiLiveSetup,
    speechTextFromMarkdown,
    lookupApiReference,
    formatReferenceBlock: referenceBlock,
    close,
  };
});

export type BotAgentExtras = Effect.Success<ReturnType<typeof makeBotAgentExtras>>;
