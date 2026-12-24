import { OpenBotChannelError } from "@t3tools/contracts/openbotChannels";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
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
import { registerSecretValue } from "@t3tools/openbot-vendor/mcp-access";
import * as Config from "effect/Config";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import type {
  OpenBotAgentExtrasAction,
  OpenBotAgentExtrasResult,
  OpenBotAgentExtrasSnapshot,
  OpenBotClearableStorageCategory,
  OpenBotGeminiLiveKeySource,
  OpenBotGeminiLiveToolResult,
  OpenBotRemovableRuntimeEntry,
  OpenBotRemovableRuntimeKind,
  OpenBotRemovableRuntimes,
  OpenBotStorageClearOutcome,
} from "@t3tools/contracts/openbotAgentExtras";
import { ServerSecretStore } from "../auth/ServerSecretStore.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { routineCipher } from "./routineCipher.ts";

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

export interface GeminiLiveResolvedAgent {
  readonly id: string;
  readonly name: string;
}

export interface GeminiLiveViewer {
  readonly id: string;
  readonly name?: string;
  readonly admin: boolean;
}

export interface GeminiLiveAgentDispatchInput {
  readonly agentId: string;
  readonly text: string;
  readonly shown: string;
  readonly request: string;
  readonly heard: ReadonlyArray<{ readonly role: "user" | "assistant"; readonly text: string }>;
  readonly sender?: { readonly id: string; readonly name: string } | undefined;
  readonly privileged?: boolean;
}

export interface GeminiLiveAgentReply {
  readonly success: boolean;
  readonly text: string;
  readonly turnId?: string;
}

export type GeminiLiveAgentDispatchOutcome =
  | string
  | {
      readonly deliveryId: string;
      readonly reply?: GeminiLiveAgentReply;
    };

export interface BotAgentExtrasStorageRoots {
  readonly logs?: readonly string[];
  readonly caches?: readonly string[];
  readonly runtimes?: Readonly<Partial<Record<OpenBotRemovableRuntimeKind, readonly string[]>>>;
}

export interface BotAgentExtrasRuntimeHooks {
  readonly sendToAgent?: (
    input: GeminiLiveAgentDispatchInput,
  ) => Effect.Effect<GeminiLiveAgentDispatchOutcome, OpenBotChannelError | Error>;
  readonly resolveAgent?: (agentId: string) => GeminiLiveResolvedAgent | null | undefined;
  readonly readAgentReply?: (
    agentId: string,
    deliveryId: string,
  ) => GeminiLiveAgentReply | null | undefined;
  readonly onScreenAsk?: (
    input: ScreenAskRequest,
  ) => Effect.Effect<ScreenAskOutcome, OpenBotChannelError>;
  readonly listVoiceModels?: () => readonly VoiceAudioModelSummary[];
  readonly emitAgentEvent?: (event: PromptSuggestionEvent) => void;
  readonly onGeminiLiveEvent?: (
    event: Parameters<GeminiLiveVoiceHooks["emit"]>[0],
    memberId: string | null,
  ) => void;
  readonly isRuntimeInUse?: (kind: OpenBotRemovableRuntimeKind) => boolean;
}

export interface BotAgentExtrasOptions {
  readonly stateDir: string;
  readonly listModels?: () => readonly VoiceAudioModelSummary[];
  readonly emitAgentEvent?: (event: PromptSuggestionEvent) => void;
  readonly redact?: (text: string) => string;
  readonly geminiLiveHooks?: GeminiLiveVoiceHooks;
  readonly geminiLiveFetch?: GeminiLiveVoiceHooks["fetch"];
  readonly geminiLiveApiUrl?: string;
  readonly onScreenAsk?: (
    input: ScreenAskRequest,
  ) => Effect.Effect<ScreenAskOutcome, OpenBotChannelError>;
  readonly storageRoots?: BotAgentExtrasStorageRoots;
  readonly isRuntimeInUse?: (kind: OpenBotRemovableRuntimeKind) => boolean;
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

const PersistedGeminiKeyEnvelope = Schema.fromJsonString(
  Schema.Struct({
    version: Schema.Literal(1),
    record: Schema.String,
  }),
);
const decodeGeminiKeyEnvelope = Schema.decodeUnknownEffect(PersistedGeminiKeyEnvelope);
const encodeGeminiKeyEnvelope = Schema.encodeEffect(PersistedGeminiKeyEnvelope);

const PersistedGeminiKeyPayload = Schema.fromJsonString(
  Schema.Struct({
    apiKey: Schema.String,
  }),
);
const decodeGeminiKeyPayload = Schema.decodeUnknownEffect(PersistedGeminiKeyPayload);
const encodeGeminiKeyPayload = Schema.encodeEffect(PersistedGeminiKeyPayload);

const DEFAULT_PERSISTED_EXTRAS: PersistedAgentExtras = {
  version: 1,
  spokenReplies: false,
  readRepliesAloud: false,
  apiReferenceEnabled: true,
};

const SPOKEN_REPLY_PROMPT_PREFIX = [
  "<openbot_spoken_reply_style>",
  "The user has Spoken Replies enabled so your answer may be read aloud. Unless the user explicitly asks for detail, code, or a structured list, answer directly in plain, natural spoken sentences without markdown formatting, tables, raw links, or code blocks.",
  "</openbot_spoken_reply_style>",
].join("\n");

const redactApiKeyPreview = (apiKey: string): string => {
  const trimmed = apiKey.trim();
  if (trimmed.length <= 8) return "••••••••";
  return `${trimmed.slice(0, 4)}••••${trimmed.slice(-4)}`;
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

const LOG_FILE_PATTERN = /\.log(\.\d+)?$/u;

const MANAGED_RUNTIME_LABELS: Readonly<Record<OpenBotRemovableRuntimeKind, string>> = {
  "sunshine-moonlight": "Sunshine / Moonlight",
  "cua-driver": "CUA Driver",
  "1password-cli": "1Password CLI",
  "proton-pass-cli": "Proton Pass CLI",
  "voice-models": "Voice Models",
  "provider-runtimes": "Provider Runtimes",
};

const MANAGED_RUNTIME_ORDER: readonly OpenBotRemovableRuntimeKind[] = [
  "sunshine-moonlight",
  "cua-driver",
  "1password-cli",
  "proton-pass-cli",
  "voice-models",
  "provider-runtimes",
];

const STORAGE_WALK_ENTRY_LIMIT = 100_000;

export const makeBotAgentExtras = Effect.fn("OpenBot.agentExtras")(function* (
  options: BotAgentExtrasOptions,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const secretStoreOption = yield* Effect.serviceOption(ServerSecretStore);
  const serverSettingsOption = yield* Effect.serviceOption(ServerSettingsService);
  const persistLock = Semaphore.makeUnsafe(1);
  const storageLock = Semaphore.makeUnsafe(1);

  const defaultRuntimeRoots: Readonly<Record<OpenBotRemovableRuntimeKind, readonly string[]>> = {
    "sunshine-moonlight": [
      path.join(options.stateDir, "remote-desktop-runtime"),
      path.join(options.stateDir, "openbot-extensions", "remote-desktop-runtime"),
    ],
    "cua-driver": [
      path.join(options.stateDir, "cua-driver"),
      path.join(options.stateDir, "build", "cua-driver"),
    ],
    "1password-cli": [path.join(options.stateDir, "openbot-tools", "1password")],
    "proton-pass-cli": [path.join(options.stateDir, "openbot-tools", "protonpass")],
    "voice-models": [
      path.join(options.stateDir, "voice-models"),
      path.join(options.stateDir, "openbot-voice-models"),
      path.join(options.stateDir, "openbot-tools", "voice-models"),
      path.join(options.stateDir, "models", "whisper"),
      path.join(options.stateDir, "models", "kokoro"),
    ],
    "provider-runtimes": [
      path.join(options.stateDir, "runtimes"),
      path.join(options.stateDir, "provider-runtimes"),
    ],
  };

  const runtimeRootsFor = (kind: OpenBotRemovableRuntimeKind): readonly string[] => {
    const custom = options.storageRoots?.runtimes?.[kind];
    return custom ?? defaultRuntimeRoots[kind];
  };

  const storageLogRoots = (): readonly string[] =>
    options.storageRoots?.logs ?? [path.join(options.stateDir, "logs")];

  const storageCacheRoots = (): readonly string[] =>
    options.storageRoots?.caches ?? [
      path.join(options.stateDir, "caches"),
      path.join(options.stateDir, "cache"),
      path.join(options.stateDir, "openbot-cache"),
      path.join(options.stateDir, "tmp"),
    ];

  const runtimeInUse = (kind: OpenBotRemovableRuntimeKind): boolean =>
    (boundHooks.isRuntimeInUse ?? options.isRuntimeInUse)?.(kind) ?? false;

  const measurePathBytes = Effect.fn("OpenBot.agentExtrasMeasurePathBytes")(function* (
    targetPath: string,
  ): Effect.fn.Return<number> {
    const exists = yield* fs.exists(targetPath).pipe(Effect.orElseSucceed(() => false));
    if (!exists) return 0;
    const isLink = yield* fs.readLink(targetPath).pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false),
    );
    if (isLink) return 0;
    const info = yield* fs.stat(targetPath).pipe(Effect.orElseSucceed(() => null));
    if (!info) return 0;
    if (info.type !== "Directory") {
      return Number(info.size);
    }
    const pending: string[] = [targetPath];
    let bytes = 0;
    let entries = 0;
    while (pending.length > 0 && entries < STORAGE_WALK_ENTRY_LIMIT) {
      const current = pending.pop()!;
      const children = yield* fs
        .readDirectory(current)
        .pipe(Effect.orElseSucceed(() => [] as string[]));
      for (const name of children) {
        if (++entries > STORAGE_WALK_ENTRY_LIMIT) break;
        const childPath = path.join(current, name);
        const childIsLink = yield* fs.readLink(childPath).pipe(
          Effect.as(true),
          Effect.orElseSucceed(() => false),
        );
        if (childIsLink) continue;
        const childInfo = yield* fs.stat(childPath).pipe(Effect.orElseSucceed(() => null));
        if (!childInfo) continue;
        if (childInfo.type === "Directory") {
          pending.push(childPath);
        } else {
          bytes += Number(childInfo.size);
        }
      }
    }
    return bytes;
  });

  const getRemovableRuntimes = Effect.fn("OpenBot.agentExtrasGetRemovableRuntimes")(
    function* (): Effect.fn.Return<OpenBotRemovableRuntimes, OpenBotChannelError> {
      const runtimes: OpenBotRemovableRuntimeEntry[] = [];
      const providers: string[] = [];
      let totalBytes = 0;
      for (const kind of MANAGED_RUNTIME_ORDER) {
        const uniqueRoots = [...new Set(runtimeRootsFor(kind).map((dir) => path.resolve(dir)))];
        let kindBytes = 0;
        for (const root of uniqueRoots) {
          kindBytes += yield* measurePathBytes(root);
        }
        if (kindBytes <= 0) continue;
        const inUse = runtimeInUse(kind);
        runtimes.push({
          id: kind,
          label: MANAGED_RUNTIME_LABELS[kind],
          bytes: kindBytes,
          inUse,
        });
        if (!inUse) {
          totalBytes += kindBytes;
          providers.push(kind);
        }
      }
      return {
        bytes: totalBytes,
        providers,
        runtimes,
      };
    },
  );

  const removeRemovableRuntimes = Effect.fn("OpenBot.agentExtrasRemoveRemovableRuntimes")(
    function* (
      runtimeIds?: readonly OpenBotRemovableRuntimeKind[],
    ): Effect.fn.Return<OpenBotRemovableRuntimes, OpenBotChannelError> {
      return yield* storageLock.withPermit(
        Effect.gen(function* () {
          const allowed = runtimeIds ? new Set(runtimeIds) : null;
          const failedLabels: string[] = [];
          for (const kind of MANAGED_RUNTIME_ORDER) {
            if (allowed && !allowed.has(kind)) continue;
            if (runtimeInUse(kind)) continue;
            const uniqueRoots = [...new Set(runtimeRootsFor(kind).map((dir) => path.resolve(dir)))];
            let kindFailed = false;
            for (const root of uniqueRoots) {
              const exists = yield* fs.exists(root).pipe(Effect.orElseSucceed(() => false));
              if (!exists) continue;
              const removed = yield* fs.remove(root, { recursive: true, force: true }).pipe(
                Effect.as(true),
                Effect.orElseSucceed(() => false),
              );
              if (!removed) kindFailed = true;
            }
            if (kindFailed) {
              failedLabels.push(MANAGED_RUNTIME_LABELS[kind]);
            }
          }
          if (failedLabels.length > 0) {
            return yield* new OpenBotChannelError({
              reason: "failed",
              message: `Could not remove managed runtimes: ${failedLabels.join(", ")}.`,
            });
          }
          options.changed?.();
          return yield* getRemovableRuntimes();
        }),
      );
    },
  );

  const clearStorage = Effect.fn("OpenBot.agentExtrasClearStorage")(function* (
    category: OpenBotClearableStorageCategory,
  ): Effect.fn.Return<OpenBotStorageClearOutcome, OpenBotChannelError> {
    return yield* storageLock.withPermit(
      Effect.gen(function* () {
        let freedBytes = 0;
        let removedEntries = 0;
        if (category === "logs") {
          const uniqueRoots = [...new Set(storageLogRoots().map((dir) => path.resolve(dir)))];
          for (const directory of uniqueRoots) {
            const exists = yield* fs.exists(directory).pipe(Effect.orElseSucceed(() => false));
            if (!exists) continue;
            const entries = yield* fs
              .readDirectory(directory)
              .pipe(Effect.orElseSucceed(() => [] as string[]));
            for (const name of entries) {
              if (!LOG_FILE_PATTERN.test(name)) continue;
              const filePath = path.join(directory, name);
              const bytes = yield* measurePathBytes(filePath);
              yield* fs
                .remove(filePath, { force: true })
                .pipe(
                  Effect.mapError((error) =>
                    extrasFailure(error, `Could not remove log file "${name}".`),
                  ),
                );
              freedBytes += bytes;
              removedEntries += 1;
            }
          }
        } else {
          const uniqueRoots = [...new Set(storageCacheRoots().map((dir) => path.resolve(dir)))];
          for (const directory of uniqueRoots) {
            const exists = yield* fs.exists(directory).pipe(Effect.orElseSucceed(() => false));
            if (!exists) continue;
            const entries = yield* fs
              .readDirectory(directory)
              .pipe(Effect.orElseSucceed(() => [] as string[]));
            for (const name of entries) {
              const childPath = path.join(directory, name);
              const bytes = yield* measurePathBytes(childPath);
              yield* fs
                .remove(childPath, { recursive: true, force: true })
                .pipe(
                  Effect.mapError((error) =>
                    extrasFailure(error, `Could not remove cache entry "${name}".`),
                  ),
                );
              freedBytes += bytes;
              removedEntries += 1;
            }
          }
        }
        options.changed?.();
        return {
          category,
          freedBytes,
          removedEntries,
        };
      }),
    );
  });

  const redact = options.redact ?? ((text: string) => text);
  let boundHooks: BotAgentExtrasRuntimeHooks = {};

  const geminiKeySecretFile = path.join(options.stateDir, "openbot-gemini-live-key.v1.json");
  const geminiFallbackCipherKeyFile = path.join(options.stateDir, "openbot-gemini-live.key");

  let cachedCipher: ReturnType<typeof routineCipher> | null = null;
  const getGeminiCipher = Effect.fn("OpenBot.agentExtrasGeminiCipher")(
    function* (): Effect.fn.Return<ReturnType<typeof routineCipher>, OpenBotChannelError> {
      if (cachedCipher) return cachedCipher;
      let keyBytes: Uint8Array;
      if (Option.isSome(secretStoreOption)) {
        keyBytes = yield* secretStoreOption.value
          .getOrCreateRandom("openbot-gemini-live-key", 32)
          .pipe(
            Effect.mapError((error) =>
              extrasFailure(error, "Could not open Gemini Live secret store."),
            ),
          );
      } else {
        yield* Effect.logWarning(
          "ServerSecretStore is unavailable; falling back to local file-backed encryption key for Gemini Live API key.",
          { keyPath: geminiFallbackCipherKeyFile },
        );
        if (yield* fs.exists(geminiFallbackCipherKeyFile).pipe(Effect.orElseSucceed(() => false))) {
          yield* fs.chmod(geminiFallbackCipherKeyFile, 0o600).pipe(Effect.ignore);
          const encodedKey = yield* fs
            .readFileString(geminiFallbackCipherKeyFile)
            .pipe(
              Effect.mapError((error) =>
                extrasFailure(error, "Could not read Gemini key material."),
              ),
            );
          const decoded = Buffer.from(encodedKey.trim(), "base64");
          if (decoded.length !== 32) {
            return yield* new OpenBotChannelError({
              reason: "failed",
              message: "Gemini Live local encryption key is corrupted.",
            });
          }
          keyBytes = decoded;
        } else {
          keyBytes = globalThis.crypto.getRandomValues(new Uint8Array(32));
          yield* fs
            .makeDirectory(path.dirname(geminiFallbackCipherKeyFile), { recursive: true })
            .pipe(
              Effect.mapError((error) =>
                extrasFailure(error, "Could not create Gemini Live key directory."),
              ),
            );
          yield* writeFileStringAtomically({
            filePath: geminiFallbackCipherKeyFile,
            contents: Buffer.from(keyBytes).toString("base64"),
          }).pipe(
            Effect.provideService(FileSystem.FileSystem, fs),
            Effect.provideService(Path.Path, path),
            Effect.mapError((error) =>
              extrasFailure(error, "Could not write Gemini Live key material."),
            ),
          );
          yield* fs.chmod(geminiFallbackCipherKeyFile, 0o600).pipe(Effect.ignore);
        }
      }
      cachedCipher = routineCipher(keyBytes);
      return cachedCipher;
    },
  );

  let storedGeminiApiKey: string | null = null;
  if (yield* fs.exists(geminiKeySecretFile).pipe(Effect.orElseSucceed(() => false))) {
    const rawSecret = yield* fs
      .readFileString(geminiKeySecretFile)
      .pipe(Effect.orElseSucceed(() => ""));
    if (rawSecret.length > 0) {
      storedGeminiApiKey = yield* Effect.gen(function* () {
        const envelope = yield* decodeGeminiKeyEnvelope(rawSecret);
        const cipher = yield* getGeminiCipher();
        const plain = yield* Effect.try({
          try: () => cipher.decrypt(Buffer.from(envelope.record, "base64")),
          catch: (error) => extrasFailure(error, "Could not decrypt Gemini Live API key."),
        });
        const payload = yield* decodeGeminiKeyPayload(plain);
        const trimmed = payload.apiKey.trim();
        if (trimmed.length > 0) {
          registerSecretValue(trimmed);
          return trimmed;
        }
        return null;
      }).pipe(Effect.orElseSucceed(() => null));
    }
  }

  const saveGeminiApiKey = Effect.fn("OpenBot.agentExtrasSaveGeminiKey")(function* (
    apiKey: string,
  ): Effect.fn.Return<void, OpenBotChannelError> {
    const trimmed = apiKey.trim();
    if (trimmed.length === 0) {
      return yield* new OpenBotChannelError({
        reason: "refused",
        message: "Gemini Live API key cannot be empty.",
      });
    }
    yield* persistLock.withPermit(
      Effect.gen(function* () {
        const cipher = yield* getGeminiCipher();
        const payloadJson = yield* encodeGeminiKeyPayload({ apiKey: trimmed }).pipe(
          Effect.mapError((error) => extrasFailure(error, "Could not encode Gemini Live API key.")),
        );
        const encrypted = cipher.encrypt(payloadJson).toString("base64");
        const serialized = yield* encodeGeminiKeyEnvelope({
          version: 1,
          record: encrypted,
        }).pipe(
          Effect.mapError((error) =>
            extrasFailure(error, "Could not serialize Gemini Live API key envelope."),
          ),
        );
        yield* fs
          .makeDirectory(path.dirname(geminiKeySecretFile), { recursive: true })
          .pipe(
            Effect.mapError((error) =>
              extrasFailure(error, "Could not create Gemini Live secret directory."),
            ),
          );
        yield* writeFileStringAtomically({
          filePath: geminiKeySecretFile,
          contents: serialized,
        }).pipe(
          Effect.provideService(FileSystem.FileSystem, fs),
          Effect.provideService(Path.Path, path),
          Effect.mapError((error) => extrasFailure(error, "Could not save Gemini Live API key.")),
        );
        yield* fs.chmod(geminiKeySecretFile, 0o600).pipe(Effect.ignore);
        registerSecretValue(trimmed);
        storedGeminiApiKey = trimmed;
      }),
    );
  });

  const clearGeminiApiKey = Effect.fn("OpenBot.agentExtrasClearGeminiKey")(
    function* (): Effect.fn.Return<void, OpenBotChannelError> {
      yield* persistLock.withPermit(
        Effect.gen(function* () {
          if (yield* fs.exists(geminiKeySecretFile).pipe(Effect.orElseSucceed(() => false))) {
            yield* fs
              .remove(geminiKeySecretFile)
              .pipe(
                Effect.mapError((error) =>
                  extrasFailure(error, "Could not remove stored Gemini Live API key."),
                ),
              );
          }
          storedGeminiApiKey = null;
        }),
      );
    },
  );

  const resolveGeminiKey = (): {
    readonly key: string;
    readonly source: Exclude<OpenBotGeminiLiveKeySource, "custom" | "none">;
  } | null => {
    if (storedGeminiApiKey && storedGeminiApiKey.length > 0) {
      return { key: storedGeminiApiKey, source: "stored" };
    }
    const envKey = process.env.GEMINI_API_KEY?.trim();
    if (envKey && envKey.length > 0) {
      registerSecretValue(envKey);
    }
    if (envKey && envKey.length > 0) {
      return { key: envKey, source: "env" };
    }
    return null;
  };

  const voiceAudioStore = createVoiceAudioPreferenceStore(
    path.join(options.stateDir, "openbot-voice-audio.json"),
  );
  yield* voiceAudioStore
    .load()
    .pipe(
      Effect.mapError((error) => extrasFailure(error, "Could not load voice audio preference.")),
    );

  let syncedBackgroundCompaction = false;
  let syncedPromptSuggestions = true;
  let settingsSyncFiber: Fiber.Fiber<void> | null = null;
  let fallbackCompactionCtrl: ReturnType<typeof backgroundCompactionControl> | null = null;
  let fallbackSuggestionsCtrl: ReturnType<typeof promptSuggestionsControl> | null = null;

  if (Option.isSome(serverSettingsOption)) {
    const initialSettings = yield* serverSettingsOption.value.getSettings.pipe(
      Effect.mapError((error) =>
        extrasFailure(
          error,
          "Could not load background compaction and prompt suggestion settings.",
        ),
      ),
    );
    syncedBackgroundCompaction = initialSettings.backgroundCompactionEnabled;
    syncedPromptSuggestions = initialSettings.promptSuggestionsEnabled;
  } else {
    const backgroundCompactionStore = createBackgroundCompactionPreferenceStore(
      path.join(options.stateDir, "openbot-background-compaction.json"),
    );
    const promptSuggestionsStore = createPromptSuggestionsPreferenceStore(
      path.join(options.stateDir, "openbot-prompt-suggestions.json"),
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
    fallbackCompactionCtrl = backgroundCompactionControl(backgroundCompactionStore, (enabled) => {
      if (!enabled) baseCompaction.dropAll();
      options.changed?.();
    });
    fallbackSuggestionsCtrl = promptSuggestionsControl(promptSuggestionsStore);
  }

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
        yield* writeFileStringAtomically({
          filePath: extrasFile,
          contents: serialized,
        }).pipe(
          Effect.provideService(FileSystem.FileSystem, fs),
          Effect.provideService(Path.Path, path),
          Effect.mapError((error) =>
            extrasFailure(error, "Could not save agent extras preferences."),
          ),
        );
        persisted = next;
      }),
    );
  });

  const activeSessionsByOwner = new Map<
    string | null,
    { readonly sessionId: string; readonly agentId: string }
  >();
  const sessionOwners = new Map<string, string | null>();
  const recentResultsByOwner = new Map<string | null, OpenBotGeminiLiveToolResult[]>();

  const ownerKeyFor = (viewer?: GeminiLiveViewer | null): string | null =>
    viewer ? viewer.id : null;

  const liveVoiceOwnerFor = (
    viewer?: GeminiLiveViewer | null,
  ): Parameters<GeminiLiveVoice["start"]>[1] =>
    viewer
      ? {
          memberId: viewer.id,
          sender: viewer.name ? { id: viewer.id, name: viewer.name } : undefined,
          privileged: viewer.admin,
        }
      : null;

  const clearSessionIfActive = (sessionId: string, explicitOwner?: string | null) => {
    const ownerKey =
      explicitOwner !== undefined ? explicitOwner : (sessionOwners.get(sessionId) ?? null);
    sessionOwners.delete(sessionId);
    const active = activeSessionsByOwner.get(ownerKey);
    if (active?.sessionId === sessionId) {
      activeSessionsByOwner.delete(ownerKey);
      options.changed?.();
    }
  };

  const readBackgroundCompactionEnabled = () =>
    Option.isSome(serverSettingsOption)
      ? syncedBackgroundCompaction
      : (fallbackCompactionCtrl?.get().enabled ?? false);

  const readPromptSuggestionsEnabled = () =>
    Option.isSome(serverSettingsOption)
      ? syncedPromptSuggestions
      : (fallbackSuggestionsCtrl?.get().enabled ?? true);

  const baseCompaction = new BackgroundCompaction({
    enabled: readBackgroundCompactionEnabled,
  });

  if (Option.isSome(serverSettingsOption)) {
    const settingsService = serverSettingsOption.value;
    const settingsChanges = yield* settingsService.subscribeChanges;
    settingsSyncFiber = yield* settingsChanges.pipe(
      Stream.runForEach(() =>
        settingsService.getSettings.pipe(
          Effect.tap((latest) =>
            Effect.sync(() => {
              const compactionChanged =
                latest.backgroundCompactionEnabled !== syncedBackgroundCompaction;
              const suggestionsChanged =
                latest.promptSuggestionsEnabled !== syncedPromptSuggestions;
              if (!compactionChanged && !suggestionsChanged) return;
              if (compactionChanged && !latest.backgroundCompactionEnabled) {
                baseCompaction.dropAll();
              }
              syncedBackgroundCompaction = latest.backgroundCompactionEnabled;
              syncedPromptSuggestions = latest.promptSuggestionsEnabled;
              options.changed?.();
            }),
          ),
          Effect.ignore,
        ),
      ),
      Effect.forkDetach({ startImmediately: true }),
    );
  }

  const compactionCtrl: {
    readonly get: () => { readonly enabled: boolean };
    readonly set: (
      enabled: boolean,
    ) => Effect.Effect<{ readonly enabled: boolean }, OpenBotChannelError>;
  } = Option.isSome(serverSettingsOption)
    ? {
        get: () => ({ enabled: syncedBackgroundCompaction }),
        set: Effect.fn("OpenBot.backgroundCompactionSet")(function* (enabled: boolean) {
          const updated = yield* serverSettingsOption.value
            .updateSettings({ backgroundCompactionEnabled: enabled })
            .pipe(
              Effect.mapError((error) =>
                extrasFailure(error, "Could not update background compaction setting."),
              ),
            );
          syncedBackgroundCompaction = updated.backgroundCompactionEnabled;
          if (!syncedBackgroundCompaction) baseCompaction.dropAll();
          options.changed?.();
          return { enabled: syncedBackgroundCompaction };
        }),
      }
    : {
        get: () => fallbackCompactionCtrl!.get(),
        set: Effect.fn("OpenBot.backgroundCompactionSet")(function* (enabled: boolean) {
          return yield* fallbackCompactionCtrl!
            .set(enabled)
            .pipe(
              Effect.mapError((error) =>
                extrasFailure(error, "Could not update background compaction setting."),
              ),
            );
        }),
      };

  const suggestionsCtrl: {
    readonly get: () => { readonly enabled: boolean };
    readonly set: (
      enabled: boolean,
    ) => Effect.Effect<{ readonly enabled: boolean }, OpenBotChannelError>;
  } = Option.isSome(serverSettingsOption)
    ? {
        get: () => ({ enabled: syncedPromptSuggestions }),
        set: Effect.fn("OpenBot.promptSuggestionsSet")(function* (enabled: boolean) {
          const updated = yield* serverSettingsOption.value
            .updateSettings({ promptSuggestionsEnabled: enabled })
            .pipe(
              Effect.mapError((error) =>
                extrasFailure(error, "Could not update prompt suggestions setting."),
              ),
            );
          syncedPromptSuggestions = updated.promptSuggestionsEnabled;
          options.changed?.();
          return { enabled: syncedPromptSuggestions };
        }),
      }
    : {
        get: () => fallbackSuggestionsCtrl!.get(),
        set: Effect.fn("OpenBot.promptSuggestionsSet")(function* (enabled: boolean) {
          return yield* fallbackSuggestionsCtrl!
            .set(enabled)
            .pipe(
              Effect.mapError((error) =>
                extrasFailure(error, "Could not update prompt suggestions setting."),
              ),
            );
        }),
      };

  const promptSuggestions = new PromptSuggestions({
    enabled: readPromptSuggestionsEnabled,
    emit: (event) => {
      (boundHooks.emitAgentEvent ?? options.emitAgentEvent)?.(event);
    },
    mask: redact,
  });

  const voiceAudioCtrl = voiceAudioControl(
    voiceAudioStore,
    () => [...(boundHooks.listVoiceModels?.() ?? options.listModels?.() ?? [])],
    () => {
      options.changed?.();
    },
  );

  const pendingGeminiReplies = new Map<string, GeminiLiveAgentReply>();

  const recordGeminiToolEvent = (
    event: Parameters<GeminiLiveVoiceHooks["emit"]>[0],
    memberId: string | null,
  ) => {
    const ownerKey = memberId ?? sessionOwners.get(event.sessionId) ?? null;
    if (event.type === "ended") {
      clearSessionIfActive(event.sessionId, ownerKey);
      return;
    }
    if (event.type === "answer") {
      let bucket = recentResultsByOwner.get(ownerKey);
      if (!bucket) {
        bucket = [];
        recentResultsByOwner.set(ownerKey, bucket);
      }
      const existingIndex = bucket.findIndex(
        (entry) => entry.sessionId === event.sessionId && entry.callId === event.callId,
      );
      const next: OpenBotGeminiLiveToolResult = {
        sessionId: event.sessionId,
        callId: event.callId,
        ok: event.success,
        ...(event.success ? { result: event.text } : { error: event.text }),
        createdAt: DateTime.formatIso(DateTime.nowUnsafe()),
      };
      if (existingIndex >= 0) {
        bucket[existingIndex] = next;
      } else {
        bucket.push(next);
        if (bucket.length > 32) {
          bucket.shift();
        }
      }
      options.changed?.();
    }
  };

  const defaultGeminiHooks: GeminiLiveVoiceHooks = {
    agent: (agentId) => {
      const resolved = boundHooks.resolveAgent?.(agentId);
      if (resolved) {
        return { id: resolved.id, name: resolved.name } as ReturnType<
          GeminiLiveVoiceHooks["agent"]
        >;
      }
      if (agentId === "code") {
        return { id: "code", name: "Code" } as ReturnType<GeminiLiveVoiceHooks["agent"]>;
      }
      if (boundHooks.resolveAgent) {
        throw new Error(`Unknown agent for Gemini Live Voice: ${agentId}.`);
      }
      return { id: agentId, name: agentId } as ReturnType<GeminiLiveVoiceHooks["agent"]>;
    },
    apiKey: () => resolveGeminiKey()?.key ?? null,
    send: (agentId, relayed, sender, privileged) => {
      const dispatch = boundHooks.sendToAgent;
      if (!dispatch) {
        return Effect.fail({
          cause: new Error("Gemini Live Voice agent dispatch is not connected."),
        });
      }
      return dispatch({
        agentId,
        text: relayed.request,
        shown: relayed.shown,
        request: relayed.request,
        heard: relayed.heard,
        ...(sender ? { sender: { id: sender.id, name: sender.name } } : {}),
        privileged,
      }).pipe(
        Effect.map((outcome) => {
          if (typeof outcome === "string") return outcome;
          if (outcome.reply) {
            pendingGeminiReplies.set(`${agentId}:${outcome.deliveryId}`, outcome.reply);
          }
          return outcome.deliveryId;
        }),
        Effect.mapError((cause) => ({ cause })),
      );
    },
    reply: (agentId, deliveryId) => {
      const replyKey = `${agentId}:${deliveryId}`;
      const buffered = pendingGeminiReplies.get(replyKey);
      if (buffered) {
        pendingGeminiReplies.delete(replyKey);
        return buffered;
      }
      return boundHooks.readAgentReply?.(agentId, deliveryId) ?? null;
    },
    emit: (event, memberId) => {
      recordGeminiToolEvent(event, memberId);
      boundHooks.onGeminiLiveEvent?.(event, memberId);
    },
    redact,
    ...(options.geminiLiveFetch ? { fetch: options.geminiLiveFetch } : {}),
    ...(options.geminiLiveApiUrl ? { apiUrl: options.geminiLiveApiUrl } : {}),
  };

  const geminiHooks: GeminiLiveVoiceHooks = options.geminiLiveHooks
    ? {
        ...options.geminiLiveHooks,
        emit: (event, memberId) => {
          recordGeminiToolEvent(event, memberId);
          options.geminiLiveHooks?.emit(event, memberId);
        },
      }
    : defaultGeminiHooks;

  const geminiLive = new GeminiLiveVoice(geminiHooks);

  const snapshot = (viewer?: GeminiLiveViewer | null): OpenBotAgentExtrasSnapshot => {
    const ownerKey = ownerKeyFor(viewer);
    const active = activeSessionsByOwner.get(ownerKey) ?? null;
    const recentToolResults = recentResultsByOwner.get(ownerKey) ?? [];
    const voice = voiceAudioCtrl.read();
    const customGeminiKey = options.geminiLiveHooks ? options.geminiLiveHooks.apiKey() : null;
    const resolvedGeminiKey = options.geminiLiveHooks ? null : resolveGeminiKey();
    const keySource: OpenBotGeminiLiveKeySource = options.geminiLiveHooks
      ? customGeminiKey
        ? "custom"
        : "none"
      : (resolvedGeminiKey?.source ?? "none");
    const canViewKeyPreview = !viewer || viewer.admin;
    const activeKeyForPreview = canViewKeyPreview
      ? options.geminiLiveHooks
        ? customGeminiKey
        : (resolvedGeminiKey?.key ?? null)
      : null;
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
        keyPreview: activeKeyForPreview ? redactApiKeyPreview(activeKeyForPreview) : null,
        keySource,
        activeSessionId: active?.sessionId ?? null,
        activeAgentId: active?.agentId ?? null,
        recentToolResults: [...recentToolResults],
      },
      apiReference: {
        enabled: persisted.apiReferenceEnabled,
      },
    };
  };

  const action = Effect.fn("OpenBot.agentExtrasAction")(function* (
    input: OpenBotAgentExtrasAction,
    viewer?: GeminiLiveViewer | null,
  ): Effect.fn.Return<OpenBotAgentExtrasResult, OpenBotChannelError> {
    const ownerKey = ownerKeyFor(viewer);
    switch (input._tag) {
      case "setBackgroundCompaction": {
        yield* compactionCtrl.set(input.enabled);
        return { _tag: "snapshot", snapshot: snapshot(viewer) };
      }
      case "setPromptSuggestions": {
        yield* suggestionsCtrl.set(input.enabled);
        if (Option.isNone(serverSettingsOption)) {
          options.changed?.();
        }
        return { _tag: "snapshot", snapshot: snapshot(viewer) };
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
        return { _tag: "snapshot", snapshot: snapshot(viewer) };
      }
      case "setApiReference": {
        if (input.enabled !== persisted.apiReferenceEnabled) {
          yield* savePersisted({ ...persisted, apiReferenceEnabled: input.enabled });
          options.changed?.();
        }
        return { _tag: "snapshot", snapshot: snapshot(viewer) };
      }
      case "setGeminiLiveKey": {
        yield* saveGeminiApiKey(input.apiKey);
        options.changed?.();
        return { _tag: "snapshot", snapshot: snapshot(viewer) };
      }
      case "clearGeminiLiveKey": {
        yield* clearGeminiApiKey();
        if (!geminiLive.available()) {
          for (const [sessionOwner, active] of Array.from(activeSessionsByOwner.entries())) {
            yield* geminiLive.stop(active.sessionId, sessionOwner);
            clearSessionIfActive(active.sessionId, sessionOwner);
          }
        }
        options.changed?.();
        return { _tag: "snapshot", snapshot: snapshot(viewer) };
      }
      case "geminiLiveSessionStart": {
        const owner = liveVoiceOwnerFor(viewer);
        const session = yield* geminiLive
          .start(input.agentId, owner)
          .pipe(
            Effect.mapError((error) =>
              extrasFailure(error, "Could not start Gemini Live Voice session."),
            ),
          );
        const previous = activeSessionsByOwner.get(ownerKey);
        if (previous) sessionOwners.delete(previous.sessionId);
        activeSessionsByOwner.set(ownerKey, {
          sessionId: session.sessionId,
          agentId: input.agentId,
        });
        sessionOwners.set(session.sessionId, ownerKey);
        options.changed?.();
        return {
          _tag: "geminiLiveSession",
          session,
          snapshot: snapshot(viewer),
        };
      }
      case "geminiLiveSessionStop": {
        yield* geminiLive.stop(input.sessionId, ownerKey);
        if (sessionOwners.get(input.sessionId) === ownerKey) {
          clearSessionIfActive(input.sessionId, ownerKey);
        }
        return { _tag: "snapshot", snapshot: snapshot(viewer) };
      }
      case "geminiLiveAsk": {
        yield* geminiLive
          .ask(
            {
              sessionId: input.sessionId,
              callId: input.callId,
              request: input.request,
              heard: input.heard ? [...input.heard] : [],
            },
            ownerKey,
          )
          .pipe(
            Effect.mapError((error) =>
              extrasFailure(error, "Could not relay Gemini Live Voice request."),
            ),
          );
        return { _tag: "snapshot", snapshot: snapshot(viewer) };
      }
      case "screenAsk": {
        const request: ScreenAskRequest = {
          agentId: input.agentId,
          prompt: input.prompt,
          ...(input.imageBase64 === undefined ? {} : { imageBase64: input.imageBase64 }),
          ...(input.mimeType === undefined ? {} : { mimeType: input.mimeType }),
          ...(input.windowTitle === undefined ? {} : { windowTitle: input.windowTitle }),
        };
        const screenAskHandler = boundHooks.onScreenAsk ?? options.onScreenAsk;
        if (!screenAskHandler) {
          return yield* new OpenBotChannelError({
            reason: "failed",
            message: "Screen Ask handler is not connected.",
          });
        }
        const outcome = yield* screenAskHandler(request);
        return {
          _tag: "screenAsk",
          accepted: outcome.accepted,
          agentId: input.agentId,
          prompt: input.prompt,
          ...(outcome.deliveryId === undefined ? {} : { deliveryId: outcome.deliveryId }),
        };
      }
      case "storageGetRemovableRuntimes": {
        const runtimes = yield* getRemovableRuntimes();
        return {
          _tag: "removableRuntimes",
          runtimes,
        };
      }
      case "storageRemoveRemovableRuntimes": {
        if (viewer && !viewer.admin) {
          return yield* new OpenBotChannelError({
            reason: "refused",
            message: "Only administrators can remove managed runtimes.",
          });
        }
        const runtimes = yield* removeRemovableRuntimes(input.runtimeIds);
        return {
          _tag: "removableRuntimes",
          runtimes,
        };
      }
      case "storageClear": {
        if (viewer && !viewer.admin) {
          return yield* new OpenBotChannelError({
            reason: "refused",
            message: "Only administrators can clear host storage.",
          });
        }
        const result = yield* clearStorage(input.category);
        return {
          _tag: "storageCleared",
          result,
        };
      }
    }
  });

  const defaultApiReferenceClient = { provider: "openbot" } as unknown as ApiReferenceClient;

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

  const lookupAutomaticApiReference = Effect.fn("OpenBot.agentExtrasLookupAutomaticApiReference")(
    function* (
      prompt: string,
      fetcher?: ApiReferenceFetcher,
      lookupOptions?: {
        readonly provider?: string;
        readonly codexWebSearch?: string | null;
        readonly codexHomePath?: string;
        readonly client?: ApiReferenceClient;
      },
    ): Effect.fn.Return<string | null> {
      if (!persisted.apiReferenceEnabled) return null;
      if (!lookupOptions?.client && lookupOptions?.provider === "codex") {
        let webSearchMode = lookupOptions.codexWebSearch;
        if (webSearchMode === undefined) {
          const envCodexHome = Option.getOrUndefined(
            yield* Config.option(Config.String("CODEX_HOME")).pipe(
              Effect.orElseSucceed(() => Option.none<string>()),
            ),
          );
          const envHome = Option.getOrUndefined(
            yield* Config.option(Config.String("HOME")).pipe(
              Effect.orElseSucceed(() => Option.none<string>()),
            ),
          );
          const codexHome =
            lookupOptions.codexHomePath ??
            envCodexHome ??
            (envHome ? path.join(envHome, ".codex") : undefined);
          const configText = codexHome
            ? yield* fs
                .readFileString(path.join(codexHome, "config.toml"))
                .pipe(Effect.orElseSucceed(() => ""))
            : "";
          const match = /^\s*web_search\s*=\s*"([^"]+)"/m.exec(configText);
          webSearchMode = match?.[1] ?? null;
        }
        if (webSearchMode !== "live") return null;
      }
      const client = lookupOptions?.client ?? defaultApiReferenceClient;
      const found = yield* automaticApiReference(client, prompt, fetcher).pipe(
        Effect.orElseSucceed(() => null),
      );
      if (!found) return null;
      return referenceBlock(found);
    },
  );

  const getSpokenReplyPromptPrefix = (): string | null =>
    persisted.spokenReplies ? SPOKEN_REPLY_PROMPT_PREFIX : null;

  const isBackgroundCompactionEnabled = (): boolean => compactionCtrl.get().enabled;

  const isPromptSuggestionsEnabled = (): boolean => suggestionsCtrl.get().enabled;

  const bindHooks = (next: BotAgentExtrasRuntimeHooks): void => {
    boundHooks = { ...boundHooks, ...next };
    if (next.listVoiceModels !== undefined) {
      options.changed?.();
    }
  };

  const recordGeminiLiveReply = (
    agentId: string,
    deliveryId: string,
    reply: GeminiLiveAgentReply,
  ): void => {
    pendingGeminiReplies.set(`${agentId}:${deliveryId}`, reply);
    geminiLive.observe({ type: "turn-completed" } as Parameters<GeminiLiveVoice["observe"]>[0]);
  };

  const observeCompaction = (
    agentId: string,
    threadId: string,
    client: ApiReferenceClient,
    usage: BackgroundCompactionUsage,
  ) => {
    baseCompaction.observe(agentId, threadId, client, usage);
  };

  const close = Effect.fn("OpenBot.agentExtrasClose")(function* () {
    if (settingsSyncFiber !== null) {
      const fiber = settingsSyncFiber;
      settingsSyncFiber = null;
      yield* Fiber.interrupt(fiber);
    }
    pendingGeminiReplies.clear();
    baseCompaction.dispose();
    geminiLive.dispose();
    activeSessionsByOwner.clear();
    sessionOwners.clear();
    recentResultsByOwner.clear();
  });

  const voiceAudioModels = (): VoiceAudioModelSummary[] =>
    voiceAudioCtrl.gate([...(boundHooks.listVoiceModels?.() ?? options.listModels?.() ?? [])]);

  return {
    snapshot,
    action,
    bindHooks,
    recordGeminiLiveReply,
    getSpokenReplyPromptPrefix,
    lookupAutomaticApiReference,
    isBackgroundCompactionEnabled,
    isPromptSuggestionsEnabled,
    voiceAudioModels,
    gateVoiceAudioModels: voiceAudioCtrl.gate,
    isVoiceAudioEnabled: voiceAudioCtrl.enabled,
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
    getRemovableRuntimes,
    removeRemovableRuntimes,
    clearStorage,
    close,
  };
});

export type BotAgentExtras = Effect.Success<ReturnType<typeof makeBotAgentExtras>>;
