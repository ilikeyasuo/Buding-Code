import * as Schema from "effect/Schema";

const Id = Schema.NonEmptyString.check(Schema.isMaxLength(256));

export const OpenBotBackgroundCompactionState = Schema.Struct({
  enabled: Schema.Boolean,
});
export type OpenBotBackgroundCompactionState = typeof OpenBotBackgroundCompactionState.Type;

export const OpenBotPromptSuggestionsState = Schema.Struct({
  enabled: Schema.Boolean,
});
export type OpenBotPromptSuggestionsState = typeof OpenBotPromptSuggestionsState.Type;

export const OpenBotVoiceAudioState = Schema.Struct({
  available: Schema.Array(Schema.String),
  enabled: Schema.Array(Schema.String),
  spokenReplies: Schema.Boolean,
  readRepliesAloud: Schema.Boolean,
});
export type OpenBotVoiceAudioState = typeof OpenBotVoiceAudioState.Type;

export const OpenBotGeminiLiveKeySource = Schema.Literals(["stored", "env", "custom", "none"]);
export type OpenBotGeminiLiveKeySource = typeof OpenBotGeminiLiveKeySource.Type;

export const OpenBotGeminiLiveToolResult = Schema.Struct({
  sessionId: Id,
  callId: Id,
  ok: Schema.Boolean,
  result: Schema.optionalKey(Schema.String),
  error: Schema.optionalKey(Schema.String),
  createdAt: Schema.String,
});
export type OpenBotGeminiLiveToolResult = typeof OpenBotGeminiLiveToolResult.Type;

export const OpenBotGeminiLiveStatus = Schema.Struct({
  configured: Schema.Boolean,
  keyPreview: Schema.optionalKey(Schema.NullOr(Schema.String)),
  keySource: Schema.optionalKey(OpenBotGeminiLiveKeySource),
  activeSessionId: Schema.NullOr(Id),
  activeAgentId: Schema.NullOr(Id),
  recentToolResults: Schema.optionalKey(Schema.Array(OpenBotGeminiLiveToolResult)),
});
export type OpenBotGeminiLiveStatus = typeof OpenBotGeminiLiveStatus.Type;

export const OpenBotGeminiLiveLine = Schema.Struct({
  role: Schema.Literals(["user", "assistant"]),
  text: Schema.String,
});
export type OpenBotGeminiLiveLine = typeof OpenBotGeminiLiveLine.Type;

export const OpenBotGeminiLiveSession = Schema.Struct({
  sessionId: Id,
  token: Schema.String,
  setup: Schema.String,
});
export type OpenBotGeminiLiveSession = typeof OpenBotGeminiLiveSession.Type;

export const OpenBotApiReferenceState = Schema.Struct({
  enabled: Schema.Boolean,
});
export type OpenBotApiReferenceState = typeof OpenBotApiReferenceState.Type;

export const OPENBOT_CLEARABLE_STORAGE_CATEGORIES = ["caches", "logs"] as const;
export const OpenBotClearableStorageCategory = Schema.Literals(
  OPENBOT_CLEARABLE_STORAGE_CATEGORIES,
);
export type OpenBotClearableStorageCategory = typeof OpenBotClearableStorageCategory.Type;

export const OPENBOT_REMOVABLE_RUNTIME_KINDS = [
  "sunshine-moonlight",
  "cua-driver",
  "1password-cli",
  "proton-pass-cli",
  "voice-models",
  "provider-runtimes",
] as const;
export const OpenBotRemovableRuntimeKind = Schema.Literals(OPENBOT_REMOVABLE_RUNTIME_KINDS);
export type OpenBotRemovableRuntimeKind = typeof OpenBotRemovableRuntimeKind.Type;

export const OpenBotRemovableRuntimeEntry = Schema.Struct({
  id: OpenBotRemovableRuntimeKind,
  label: Schema.String,
  bytes: Schema.Number,
  inUse: Schema.Boolean,
});
export type OpenBotRemovableRuntimeEntry = typeof OpenBotRemovableRuntimeEntry.Type;

export const OpenBotRemovableRuntimes = Schema.Struct({
  bytes: Schema.Number,
  providers: Schema.Array(Schema.String),
  runtimes: Schema.Array(OpenBotRemovableRuntimeEntry),
});
export type OpenBotRemovableRuntimes = typeof OpenBotRemovableRuntimes.Type;

export const OpenBotStorageClearOutcome = Schema.Struct({
  category: OpenBotClearableStorageCategory,
  freedBytes: Schema.Number,
  removedEntries: Schema.Int,
});
export type OpenBotStorageClearOutcome = typeof OpenBotStorageClearOutcome.Type;

export const OpenBotAgentExtrasSnapshot = Schema.Struct({
  backgroundCompaction: OpenBotBackgroundCompactionState,
  promptSuggestions: OpenBotPromptSuggestionsState,
  voiceAudio: OpenBotVoiceAudioState,
  geminiLive: OpenBotGeminiLiveStatus,
  apiReference: OpenBotApiReferenceState,
});
export type OpenBotAgentExtrasSnapshot = typeof OpenBotAgentExtrasSnapshot.Type;

export const OpenBotAgentExtrasAction = Schema.Union([
  Schema.TaggedStruct("setBackgroundCompaction", {
    enabled: Schema.Boolean,
  }),
  Schema.TaggedStruct("setPromptSuggestions", {
    enabled: Schema.Boolean,
  }),
  Schema.TaggedStruct("setVoiceAudio", {
    provider: Schema.optionalKey(Schema.NonEmptyString.check(Schema.isMaxLength(128))),
    enabled: Schema.optionalKey(Schema.Boolean),
    spokenReplies: Schema.optionalKey(Schema.Boolean),
    readRepliesAloud: Schema.optionalKey(Schema.Boolean),
  }),
  Schema.TaggedStruct("setApiReference", {
    enabled: Schema.Boolean,
  }),
  Schema.TaggedStruct("setGeminiLiveKey", {
    apiKey: Schema.NonEmptyString.check(Schema.isMaxLength(4096)),
  }),
  Schema.TaggedStruct("clearGeminiLiveKey", {}),
  Schema.TaggedStruct("geminiLiveSessionStart", {
    agentId: Id,
  }),
  Schema.TaggedStruct("geminiLiveSessionStop", {
    sessionId: Id,
  }),
  Schema.TaggedStruct("geminiLiveAsk", {
    sessionId: Id,
    callId: Id,
    request: Schema.String,
    heard: Schema.optionalKey(Schema.Array(OpenBotGeminiLiveLine)),
  }),
  Schema.TaggedStruct("screenAsk", {
    agentId: Id,
    prompt: Schema.NonEmptyString.check(Schema.isMaxLength(32_000)),
    imageBase64: Schema.optionalKey(Schema.String),
    mimeType: Schema.optionalKey(Schema.String),
    windowTitle: Schema.optionalKey(Schema.String),
  }),
  Schema.TaggedStruct("storageGetRemovableRuntimes", {}),
  Schema.TaggedStruct("storageRemoveRemovableRuntimes", {
    runtimeIds: Schema.optionalKey(Schema.Array(OpenBotRemovableRuntimeKind)),
  }),
  Schema.TaggedStruct("storageClear", {
    category: OpenBotClearableStorageCategory,
  }),
]);
export type OpenBotAgentExtrasAction = typeof OpenBotAgentExtrasAction.Type;

export const OpenBotAgentExtrasResult = Schema.Union([
  Schema.TaggedStruct("snapshot", {
    snapshot: OpenBotAgentExtrasSnapshot,
  }),
  Schema.TaggedStruct("geminiLiveSession", {
    session: OpenBotGeminiLiveSession,
    snapshot: OpenBotAgentExtrasSnapshot,
  }),
  Schema.TaggedStruct("screenAsk", {
    accepted: Schema.Boolean,
    agentId: Id,
    prompt: Schema.String,
    deliveryId: Schema.optionalKey(Id),
  }),
  Schema.TaggedStruct("removableRuntimes", {
    runtimes: OpenBotRemovableRuntimes,
  }),
  Schema.TaggedStruct("storageCleared", {
    result: OpenBotStorageClearOutcome,
  }),
]);
export type OpenBotAgentExtrasResult = typeof OpenBotAgentExtrasResult.Type;
