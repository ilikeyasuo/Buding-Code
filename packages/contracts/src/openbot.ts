import * as Schema from "effect/Schema";

import { ThreadId } from "./baseSchemas.ts";
import { ProviderInstanceId } from "./providerInstance.ts";
import { CODEX_LIVE_VOICES } from "./readAloud.ts";
import { ProjectId, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { ModelSelection } from "./modelSelection.ts";
import { RuntimeMode } from "./providerPolicy.ts";

export const OpenBotVoiceInput = Schema.Struct({
  /** The bot DM receiving requests and delivering the full answers. */
  threadId: ThreadId,
  /** The account running the voice relay, independent of the bot's own provider. */
  providerInstanceId: ProviderInstanceId,
  /** WebRTC offer. Media goes directly between the device and voice provider. */
  sdp: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64 * 1024)),
  /** Null uses the live account's default speaker. */
  voice: Schema.NullOr(Schema.Literals(CODEX_LIVE_VOICES)),
  /** Client that started this call. */
  source: Schema.Literals(["web", "mobile"]),
});
export type OpenBotVoiceInput = typeof OpenBotVoiceInput.Type;

/** The RPC stream owns the call. Closing it stops the remote session. */
export const OpenBotVoiceEvent = Schema.Union([
  Schema.Struct({ type: Schema.Literal("answer"), sdp: Schema.String }),
  Schema.Struct({
    type: Schema.Literal("transcript"),
    role: Schema.Literals(["user", "assistant"]),
    /** Incremental text until the complete line replaces it. */
    text: Schema.String,
    final: Schema.Boolean,
  }),
  Schema.Struct({ type: Schema.Literal("ended"), error: Schema.NullOr(Schema.String) }),
]);
export type OpenBotVoiceEvent = typeof OpenBotVoiceEvent.Type;

export const OPENBOT_BOT_NAME_MAX_LENGTH = 80;
export const OPENBOT_BOT_TITLE_MAX_LENGTH = 120;
/** OpenBot's limit on a bot's instruction file, in characters. */
export const OPENBOT_INSTRUCTIONS_MAX_LENGTH = 32_000;

const BotName = TrimmedNonEmptyString.check(Schema.isMaxLength(OPENBOT_BOT_NAME_MAX_LENGTH));
const BotTitle = Schema.String.check(Schema.isMaxLength(OPENBOT_BOT_TITLE_MAX_LENGTH));

/** Every id a bot's channel turns derive, its work threads' among them, starts with this. */
export const OPENBOT_ID_PREFIX = "openbot:";

/**
 * A bot's work thread in a channel, which T3 threads its direct messages are not. OpenBot keeps
 * these out of chat lists and search; the channel shows what the bot said there.
 */
export const isOpenBotWorkThreadId = (threadId: string): boolean =>
  threadId.startsWith(OPENBOT_ID_PREFIX);

/** OpenBot's limit on a bot's backup models. */
export const OPENBOT_BACKUP_MODEL_LIMIT = 8;

/** The models a bot moves to, in order, while its own model is at its usage limit. */
export const OpenBotBackupModels = Schema.Struct({
  automatic: Schema.Boolean,
  order: Schema.Array(ModelSelection).check(Schema.isMaxLength(OPENBOT_BACKUP_MODEL_LIMIT)),
});
export type OpenBotBackupModels = typeof OpenBotBackupModels.Type;

/** OpenBot's avatar hues. */
export const OPENBOT_AVATAR_HUES = [0, 30, 55, 100, 150, 185, 215, 245, 280, 320] as const;
export const OpenBotAvatarHue = Schema.Literals(OPENBOT_AVATAR_HUES);
export type OpenBotAvatarHue = typeof OpenBotAvatarHue.Type;

/** A persistent bot. Its model and permissions are its project's settings. */
export const OpenBotBot = Schema.Struct({
  id: TrimmedNonEmptyString,
  name: TrimmedNonEmptyString,
  title: Schema.String,
  projectId: ProjectId,
  workspacePath: Schema.String,
  modelSelection: Schema.NullOr(ModelSelection),
  runtimeMode: RuntimeMode,
  backupModels: Schema.NullOr(OpenBotBackupModels),
  /** The bot's picture: a T3 attachment named like a channel picture's `imageUrl`. */
  avatarUrl: Schema.NullOr(Schema.String),
  /** OpenBot's avatar color; null picks one from the bot's id. */
  avatarHue: Schema.NullOr(OpenBotAvatarHue),
});
export type OpenBotBot = typeof OpenBotBot.Type;

/** Clients shrink a picture before sending it; this bounds the encoded bytes. */
export const OpenBotAvatarImage = Schema.Struct({
  mimeType: Schema.Literals(["image/png", "image/jpeg", "image/webp"]),
  base64: Schema.String.check(Schema.isMaxLength(2_000_000)),
});
export type OpenBotAvatarImage = typeof OpenBotAvatarImage.Type;

/** A bot set aside by Remove. Its project and rules file stay, so Restore brings it back. */
export const OpenBotRemovedBot = Schema.Struct({
  id: TrimmedNonEmptyString,
  name: TrimmedNonEmptyString,
  title: Schema.String,
  projectId: ProjectId,
});
export type OpenBotRemovedBot = typeof OpenBotRemovedBot.Type;

export const OpenBotBotList = Schema.Struct({
  bots: Schema.Array(OpenBotBot),
  removed: Schema.Array(OpenBotRemovedBot),
});
export type OpenBotBotList = typeof OpenBotBotList.Type;

export const OpenBotBotCreateInput = Schema.Struct({
  /** Copy this bot's workspace, picture, title, runtime and models into the new bot. */
  copyFromBotId: Schema.optional(TrimmedNonEmptyString),
  name: BotName,
  title: Schema.optional(BotTitle),
  modelSelection: Schema.optional(ModelSelection),
  runtimeMode: Schema.optional(RuntimeMode),
  /** What the bot is for, written under the Duties heading of its new rules file. */
  duties: Schema.optional(Schema.String.check(Schema.isMaxLength(OPENBOT_INSTRUCTIONS_MAX_LENGTH))),
});
export type OpenBotBotCreateInput = typeof OpenBotBotCreateInput.Type;

export const OpenBotBotUpdateInput = Schema.Struct({
  botId: TrimmedNonEmptyString,
  name: Schema.optional(BotName),
  title: Schema.optional(BotTitle),
  modelSelection: Schema.optional(ModelSelection),
  runtimeMode: Schema.optional(RuntimeMode),
  backupModels: Schema.optional(Schema.NullOr(OpenBotBackupModels)),
  /** Null goes back to the color picked from the bot's id. */
  avatarHue: Schema.optional(Schema.NullOr(OpenBotAvatarHue)),
  /** Null removes the picture. */
  avatarImage: Schema.optional(Schema.NullOr(OpenBotAvatarImage)),
});
export type OpenBotBotUpdateInput = typeof OpenBotBotUpdateInput.Type;

export const OpenBotBotRef = Schema.Struct({ botId: TrimmedNonEmptyString });
export type OpenBotBotRef = typeof OpenBotBotRef.Type;

/** The bot's AGENTS.md (or CLAUDE.md when only that exists), as OpenBot's editor reads it. */
export const OpenBotInstructions = Schema.Struct({
  fileName: Schema.Literals(["AGENTS.md", "CLAUDE.md"]),
  exists: Schema.Boolean,
  text: Schema.String,
});
export type OpenBotInstructions = typeof OpenBotInstructions.Type;

/** `expected` is the text the editor loaded; a file changed since then is not overwritten. */
export const OpenBotInstructionsSaveInput = Schema.Struct({
  botId: TrimmedNonEmptyString,
  text: Schema.String.check(Schema.isMaxLength(OPENBOT_INSTRUCTIONS_MAX_LENGTH)),
  expected: Schema.String,
});
export type OpenBotInstructionsSaveInput = typeof OpenBotInstructionsSaveInput.Type;

export const OpenBotBotErrorReason = Schema.Literals([
  "not-found",
  "changed",
  "too-large",
  "outside",
  "failed",
]);
export type OpenBotBotErrorReason = typeof OpenBotBotErrorReason.Type;

export const OPENBOT_BOT_MEMORY_MAX_LENGTH = 500;
export const OPENBOT_BOT_ESSENTIAL_MEMORY_BUDGET_BYTES = 8192;

export const OpenBotBotMemoryInclusion = Schema.Literals(["essential", "searchable"]);
export type OpenBotBotMemoryInclusion = typeof OpenBotBotMemoryInclusion.Type;

export const OpenBotBotMemory = Schema.Struct({
  id: Schema.String,
  text: Schema.String,
  origin: Schema.Literals(["automatic", "manual"]),
  inclusion: OpenBotBotMemoryInclusion,
  createdAt: Schema.String,
  updatedAt: Schema.String,
});
export type OpenBotBotMemory = typeof OpenBotBotMemory.Type;

export const OpenBotBotMemories = Schema.Struct({
  memories: Schema.Array(OpenBotBotMemory),
  essentialBytes: Schema.Number,
  essentialBudgetBytes: Schema.Number,
});
export type OpenBotBotMemories = typeof OpenBotBotMemories.Type;

const BotMemoryText = TrimmedNonEmptyString.check(
  Schema.isMaxLength(OPENBOT_BOT_MEMORY_MAX_LENGTH),
);

export const OpenBotBotMemoryInput = Schema.Struct({
  botId: TrimmedNonEmptyString,
  change: Schema.Union([
    Schema.TaggedStruct("create", {
      text: BotMemoryText,
      inclusion: Schema.optional(OpenBotBotMemoryInclusion),
    }),
    Schema.TaggedStruct("update", {
      memoryId: TrimmedNonEmptyString,
      text: BotMemoryText,
    }),
    Schema.TaggedStruct("set-inclusion", {
      memoryId: TrimmedNonEmptyString,
      inclusion: OpenBotBotMemoryInclusion,
    }),
    Schema.TaggedStruct("delete", { memoryId: TrimmedNonEmptyString }),
    Schema.TaggedStruct("clear", {}),
  ]),
});
export type OpenBotBotMemoryInput = typeof OpenBotBotMemoryInput.Type;

export class OpenBotBotError extends Schema.TaggedError<OpenBotBotError>()("OpenBotBotError", {
  reason: OpenBotBotErrorReason,
  message: Schema.String,
}) {}
