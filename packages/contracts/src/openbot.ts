import * as Schema from "effect/Schema";

import { MessageId, ThreadId } from "./baseSchemas.ts";
import { ProviderInstanceId } from "./providerInstance.ts";
import { CODEX_LIVE_VOICES } from "./readAloud.ts";
import { ProjectId, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { ModelSelection } from "./modelSelection.ts";
import { RuntimeMode } from "./providerPolicy.ts";
import type { ServerProvider } from "./server.ts";
import type { ServerSettings } from "./settings.ts";

export function isOpenBotPlanAccount({ auth }: ServerProvider) {
  return (
    auth.status == "authenticated" &&
    auth.type != "apiKey" &&
    auth.type != "api_key" &&
    auth.type != "api-key"
  );
}

export function openBotAccountGroups(
  providers: readonly ServerProvider[],
  pools: ServerSettings["openbotAccountPools"],
) {
  const groups = new Map<ServerProvider["driver"], ServerProvider[]>();
  for (const provider of providers) {
    if (!isOpenBotPlanAccount(provider)) continue;
    const group = groups.get(provider.driver);
    if (group) group.push(provider);
    else groups.set(provider.driver, [provider]);
  }
  return [...groups].flatMap(([driver, accounts]) => {
    const pool = pools[driver];
    if (accounts.length < 2 && !pool) return [];
    const strategy = pool?.strategy ?? "off";
    const leftOut = pool?.leftOut ?? [];
    const patch = (next: typeof strategy, excluded = leftOut) => ({
      openbotAccountPools: { [driver]: { strategy: next, leftOut: excluded } },
    });
    return [
      {
        driver,
        strategy,
        patch,
        accounts: accounts.map((account) => {
          const id = account.instanceId;
          const included = !leftOut.includes(id);
          return {
            id,
            label: account.displayName ? `${account.displayName} (${id})` : id,
            included,
            toggle: () =>
              patch(strategy, included ? [...leftOut, id] : leftOut.filter((item) => item != id)),
          };
        }),
      },
    ];
  });
}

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
const AvatarSeed = Schema.String.check(Schema.isPattern(/^[a-z0-9:-]{1,128}$/));
const face = {
  /** A stable seed for the generated portrait. Unset on older bots. */
  avatarSeed: Schema.optional(AvatarSeed),
};
const profileFields = {
  /** Procedural portrait chosen by the model. */
  avatarSeed: AvatarSeed,
  /** Palette for the portrait, or derive it from the seed. */
  avatarHue: Schema.NullOr(OpenBotAvatarHue),
  /** Sidebar folder selected from those supplied by the client. */
  sectionId: Schema.NullOr(TrimmedNonEmptyString),
};
export const OpenBotProfileDraft = Schema.Struct({
  ...profileFields,
  name: BotName,
  title: BotTitle,
  /** The bot's standing instructions, without T3's identity header. */
  description: TrimmedNonEmptyString.check(Schema.isMaxLength(2000)),
});
export type OpenBotProfileDraft = typeof OpenBotProfileDraft.Type;
export const OpenBotGenerateProfileInput = Schema.Struct({
  /** Request for a new profile or a revision. */
  prompt: TrimmedNonEmptyString.check(Schema.isMaxLength(100000)),
  modelSelection: ModelSelection,
  /** Current editable fields, which may still be empty. */
  draft: Schema.optional(
    Schema.Struct({
      ...profileFields,
      name: Schema.String.check(Schema.isMaxLength(80)),
      title: BotTitle,
      description: Schema.String.check(Schema.isMaxLength(2000)),
    }),
  ),
  /** Client-visible folders only. No names of bots or conversations. */
  sections: Schema.Array(Schema.Struct({ id: TrimmedNonEmptyString, name: TrimmedNonEmptyString })),
});
export type OpenBotGenerateProfileInput = typeof OpenBotGenerateProfileInput.Type;

export const OPENBOT_TASK_LIMITS = [1, 2, 3, 4] as const;
export const OPENBOT_DEFAULT_TASK_LIMIT = 4;
const OptionalColor = Schema.optional(Schema.NullOr(Schema.String.check(Schema.isMaxLength(64))));
const OptionalVoice = Schema.optional(Schema.NullOr(Schema.String.check(Schema.isMaxLength(128))));
const SessionSettingOverrides = Schema.optional(
  Schema.NullOr(Schema.Record(Schema.String, Schema.Unknown)),
);
const botRunSettings = {
  /** Restrict writes independently of the provider's approval mode. Defaults to full. */
  access: Schema.optional(Schema.Literals(["full", "workspace"])),
  /** Maximum simultaneous tasks. Null inherits the host setting. */
  taskLimit: Schema.optional(Schema.NullOr(Schema.Literals(OPENBOT_TASK_LIMITS))),
  /** Follow-ups either steer the running turn or wait for its completion. */
  busyMessageMode: Schema.optional(Schema.NullOr(Schema.Literals(["queue", "steer"]))),
  /** Custom hex/CSS avatar color override. */
  avatarColor: OptionalColor,
  /** Custom hex/CSS chat bubble accent color override. */
  chatColor: OptionalColor,
  /** Voice used for live realtime voice calls. */
  liveVoice: OptionalVoice,
  /** Voice used for spoken TTS replies. */
  spokenVoice: OptionalVoice,
  /** Per-agent provider session setting overrides. */
  sessionSettingOverrides: SessionSettingOverrides,
  /** Whether fast mode is enabled for this bot. */
  fastMode: Schema.optional(Schema.Boolean),
  /** Whether the bot sends quick acknowledgements before long tasks. */
  quickAcknowledgement: Schema.optional(Schema.NullOr(Schema.Boolean)),
};
export type OpenBotRunSettings = Pick<OpenBotBot, keyof typeof botRunSettings>;

/** A persistent bot. Its model and permissions are its project's settings. */
export const OpenBotNotificationLevel = Schema.Literals(["all", "needs-me", "nothing"]);
export type OpenBotNotificationLevel = typeof OpenBotNotificationLevel.Type;

export const OpenBotBot = Schema.Struct({
  /** Host-wide sidebar visibility. Null records an explicit restore over older device preferences. */
  hiddenAt: Schema.optional(Schema.NullOr(Schema.String)),
  /** The current member's notification override, supplied by the live bot list only. */
  notificationLevel: Schema.optional(Schema.NullOr(OpenBotNotificationLevel)),
  ...face,
  ...botRunSettings,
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
  /** Destination in the host sidebar. Omit to preserve placement, null to unassign. */
  sectionId: Schema.optional(Schema.NullOr(TrimmedNonEmptyString.check(Schema.isMaxLength(128)))),
  ...face,
  avatarHue: Schema.optional(Schema.NullOr(OpenBotAvatarHue)),
  ...botRunSettings,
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
  /** Destination in the host sidebar. Omit to preserve placement, null to unassign. */
  sectionId: Schema.optional(Schema.NullOr(TrimmedNonEmptyString.check(Schema.isMaxLength(128)))),
  /** Compare the reviewed instructions before changing the bot's identity. */
  reviewedRules: Schema.optional(
    Schema.Struct({
      expected: Schema.String,
      text: Schema.String.check(Schema.isMaxLength(OPENBOT_INSTRUCTIONS_MAX_LENGTH)),
    }),
  ),
  ...face,
  ...botRunSettings,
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

export const OPENBOT_MESSAGE_REACTIONS = [
  "👍",
  "👎",
  "❤️",
  "😂",
  "🎉",
  "😮",
  "🔥",
  "👏",
  "🙏",
  "🤔",
  "👀",
  "✅",
  "🚀",
  "💯",
] as const;

export const OpenBotChatRef = Schema.Struct({
  /** Bot owning the conversation. */
  botId: TrimmedNonEmptyString,
  /** A direct conversation, including a bot's side task. */
  threadId: ThreadId,
});
export type OpenBotChatRef = typeof OpenBotChatRef.Type;

export const OpenBotUnreadMarker = Schema.Struct({
  ...OpenBotChatRef.fields,
  /** First message to revisit, resolved in the owning bot's direct thread. */
  messageId: MessageId,
  /** Unique per mark, even when a second device marks the same message again. */
  token: TrimmedNonEmptyString,
});
export type OpenBotUnreadMarker = typeof OpenBotUnreadMarker.Type;

export const OpenBotUnreadChange = Schema.Union([
  Schema.TaggedStruct("unread", {
    ...OpenBotChatRef.fields,
    /** Omit to mark the latest incoming reply. */
    messageId: Schema.optionalKey(MessageId),
  }),
  Schema.TaggedStruct("read", {
    ...OpenBotChatRef.fields,
    /** Only clear the marker observed when opening the thread. */
    token: TrimmedNonEmptyString,
    /** Optional persisted read-cursor message id for DM conversation read-store parity. */
    lastReadMessageId: Schema.optionalKey(MessageId),
  }),
]);
export type OpenBotUnreadChange = typeof OpenBotUnreadChange.Type;

export const OpenBotMessageChange = Schema.Struct({
  ...OpenBotChatRef.fields,
  /** Original message, resolved by the server before any change. */
  messageId: MessageId,
  /** Clearing a reaction never starts another turn. */
  change: Schema.Union([
    Schema.TaggedStruct("pin", { pinned: Schema.Boolean }),
    Schema.TaggedStruct("reaction", {
      emoji: Schema.NullOr(TrimmedNonEmptyString.check(Schema.isMaxLength(128))),
    }),
    Schema.TaggedStruct("delete", {}),
  ]),
});
export type OpenBotMessageChange = typeof OpenBotMessageChange.Type;

const OpenBotSkillSuggestion = Schema.Struct({
  id: TrimmedNonEmptyString,
  name: Schema.String,
  message: Schema.String,
});
export const OpenBotRoutineCard = Schema.Struct({
  /** The user message that initiated this change. */
  messageId: MessageId,
  /** The current routine is resolved through its owner's permission-checked subscription. */
  routineId: TrimmedNonEmptyString,
  /** How the bot last changed this routine in this conversation. */
  action: Schema.Literals(["created", "updated"]),
});
export type OpenBotRoutineCard = typeof OpenBotRoutineCard.Type;

export const OpenBotMessageState = Schema.Struct({
  /** Latest routine change per task in this direct conversation. */
  routineCards: Schema.optional(Schema.Array(OpenBotRoutineCard)),
  /** Open requests resumed on a routine event, shared across this bot's chats. */
  waits: Schema.optional(
    Schema.Array(
      Schema.Struct({
        /** Opaque cancellation target within this bot. */
        id: TrimmedNonEmptyString,
        /** What the agent is waiting for. */
        note: Schema.String,
        /** A bounded preview of the original request. */
        request: Schema.String,
        /** Creation time of this wait. */
        openedAt: Schema.String,
        /** Whether an event has reached the wait and whether it is still running. */
        state: Schema.Literals(["waiting", "resuming", "woken"]),
      }),
    ),
  ),
  /** Latest unresolved skill proposal from this direct conversation. */
  skillSuggestion: Schema.optional(OpenBotSkillSuggestion),
  /** Pins from this bot's conversations, newest first. */
  pins: Schema.Array(
    Schema.Struct({
      threadId: ThreadId,
      messageId: MessageId,
      threadTitle: Schema.String,
      pinnedAt: Schema.String,
      pinnedBy: Schema.String,
      author: Schema.Literals(["user", "assistant"]),
      text: Schema.String,
      createdAt: Schema.String,
    }),
  ),
  /** Emoji selected in this conversation, by original message id. */
  reactions: Schema.Record(Schema.String, Schema.String),
  /** The bot's reaction is independent of the person's choice. */
  botReactions: Schema.Record(Schema.String, Schema.String),
  /** Deleted message ids in this conversation, hidden from the timeline. */
  deletedMessageIds: Schema.optional(Schema.Array(MessageId)),
});
export type OpenBotMessageState = typeof OpenBotMessageState.Type;

export const OpenBotGithubSkills = Schema.Struct({
  /** The repository and immutable revision reviewed before installation. */
  owner: Schema.String,
  repo: Schema.String,
  commit: Schema.String,
  skills: Schema.Array(
    Schema.Struct({
      /** The GitHub skill id binds the path to the exact commit. */
      id: TrimmedNonEmptyString,
      name: Schema.String,
      description: Schema.String,
      instructions: Schema.String,
      files: Schema.Array(Schema.String),
    }),
  ),
});
export type OpenBotGithubSkills = typeof OpenBotGithubSkills.Type;
export const OpenBotSkills = Schema.Struct({
  /** Local library entries, workspace folder skills, and installed GitHub/marketplace skills for this bot. */
  skills: Schema.Array(
    Schema.Struct({
      id: TrimmedNonEmptyString,
      /** Remote packages can only be updated from their original source. */
      github: Schema.optional(Schema.Literal(true)),
      marketplace: Schema.optional(Schema.Literal(true)),
      workspace: Schema.optional(Schema.Literal(true)),
      location: Schema.optional(Schema.String),
      problem: Schema.optional(Schema.String),
      name: Schema.String,
      description: Schema.String,
      version: Schema.Number,
      installed: Schema.NullOr(
        Schema.Struct({ version: Schema.Number, enabled: Schema.Boolean, state: Schema.String }),
      ),
    }),
  ),
  /** Lessons awaiting the owner's decision. */
  suggestions: Schema.Array(OpenBotSkillSuggestion),
});
export type OpenBotSkills = typeof OpenBotSkills.Type;
const skillRef = { skillId: TrimmedNonEmptyString };
export const OpenBotSkillRef = Schema.Struct({
  ...skillRef,
  version: Schema.Number.check(Schema.isInt(), Schema.isGreaterThan(0)),
});
export type OpenBotSkillRef = typeof OpenBotSkillRef.Type;
export const OpenBotSkillText = Schema.Struct({
  /** Short summary used when selecting a skill. */
  description: TrimmedNonEmptyString.check(Schema.isMaxLength(500)),
  /** Procedure stored in SKILL.md without the YAML header. */
  instructions: TrimmedNonEmptyString.check(Schema.isMaxLength(20000)),
});
export type OpenBotSkillText = typeof OpenBotSkillText.Type;
export const OpenBotSkillChange = Schema.Struct({
  botId: TrimmedNonEmptyString,
  /** Install exactly the version reviewed on the client. */
  change: Schema.Union([
    Schema.TaggedStruct("install", {
      ...OpenBotSkillRef.fields,
      replaceModified: Schema.optional(Schema.Boolean),
    }),
    Schema.TaggedStruct("github", {
      ...skillRef,
      replaceModified: Schema.optional(Schema.Boolean),
    }),
    Schema.TaggedStruct("enable", { ...skillRef, enabled: Schema.Boolean }),
    Schema.TaggedStruct("uninstall", {
      ...skillRef,
      removeModified: Schema.optional(Schema.Boolean),
    }),
    Schema.TaggedStruct("deleteLibrary", {
      skillIds: Schema.Array(TrimmedNonEmptyString).check(
        Schema.isMinLength(1),
        Schema.isMaxLength(100),
      ),
    }),
    Schema.TaggedStruct("decide", { suggestionId: TrimmedNonEmptyString, accept: Schema.Boolean }),
    Schema.TaggedStruct("create", {
      name: TrimmedNonEmptyString.check(Schema.isMaxLength(80)),
      ...OpenBotSkillText.fields,
    }),
    Schema.TaggedStruct("revise", { ...OpenBotSkillRef.fields, ...OpenBotSkillText.fields }),
  ]),
});
export type OpenBotSkillChange = typeof OpenBotSkillChange.Type;

export const OpenBotBotRef = Schema.Struct({ botId: TrimmedNonEmptyString });
export type OpenBotBotRef = typeof OpenBotBotRef.Type;

export const OpenBotBotPurgeInput = Schema.Struct({ botId: TrimmedNonEmptyString });
export type OpenBotBotPurgeInput = typeof OpenBotBotPurgeInput.Type;

export const OpenBotBotPurgeResult = Schema.Struct({
  botId: TrimmedNonEmptyString,
  purged: Schema.Literal(true),
});
export type OpenBotBotPurgeResult = typeof OpenBotBotPurgeResult.Type;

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
  /** Whether the user's explicit selection prevents automatic changes. */
  userControlled: Schema.optional(Schema.Boolean),
  /** Compare against this selection revision when applying a change. */
  revision: Schema.optional(Schema.Number),
  site: Schema.optionalKey(Schema.String),
  createdAt: Schema.String,
  updatedAt: Schema.String,
});
export type OpenBotBotMemory = typeof OpenBotBotMemory.Type;

export const OpenBotArchivedMemory = Schema.Struct({
  id: Schema.String,
  text: Schema.String,
  origin: Schema.Literals(["automatic", "manual"]),
  sourceTurnId: Schema.NullOr(Schema.String),
  site: Schema.optionalKey(Schema.String),
  createdAt: Schema.String,
  updatedAt: Schema.String,
  archivedAt: Schema.String,
});
export type OpenBotArchivedMemory = typeof OpenBotArchivedMemory.Type;

export const OpenBotAgentMemoryMode = Schema.Literals(["openbot", "off", "hindsight", "mem0"]);
export type OpenBotAgentMemoryMode = typeof OpenBotAgentMemoryMode.Type;

export const OPENBOT_HINDSIGHT_LOCAL_DEFAULT_URL = "http://localhost:8888/mcp";

export const OpenBotAgentMemorySettings = Schema.Struct({
  mode: OpenBotAgentMemoryMode,
  mcpServerId: Schema.NullOr(Schema.String),
  localHindsightUrl: Schema.NullOr(Schema.String),
  bankId: Schema.NullOr(Schema.String),
  hasApiKey: Schema.Boolean,
  signedIn: Schema.optionalKey(Schema.Boolean),
  selfHosted: Schema.optionalKey(Schema.Boolean),
  accountName: Schema.optionalKey(Schema.NullOr(Schema.String)),
});
export type OpenBotAgentMemorySettings = typeof OpenBotAgentMemorySettings.Type;

export const OpenBotBotMemories = Schema.Struct({
  memories: Schema.Array(OpenBotBotMemory),
  essentialBytes: Schema.Number,
  essentialBudgetBytes: Schema.Number,
  archivedMemories: Schema.optionalKey(Schema.Array(OpenBotArchivedMemory)),
  archivedCount: Schema.optionalKey(Schema.Int),
  memorySettings: Schema.optionalKey(OpenBotAgentMemorySettings),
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
      inclusion: Schema.Literals(["essential", "searchable", "automatic"]),
      /** Selection version shown to the user when editing. */
      expectedRevision: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
    }),
    Schema.TaggedStruct("archive", { memoryId: TrimmedNonEmptyString }),
    Schema.TaggedStruct("restore", { memoryId: TrimmedNonEmptyString }),
    Schema.TaggedStruct("update-settings", {
      mode: OpenBotAgentMemoryMode,
      mcpServerId: Schema.optionalKey(Schema.NullOr(Schema.String.check(Schema.isMaxLength(256)))),
      localHindsightUrl: Schema.optionalKey(
        Schema.NullOr(Schema.String.check(Schema.isMaxLength(2048))),
      ),
      bankId: Schema.optionalKey(Schema.NullOr(Schema.String.check(Schema.isMaxLength(128)))),
      apiKey: Schema.optionalKey(Schema.NullOr(Schema.String.check(Schema.isMaxLength(1024)))),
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

export const OpenBotConversationSearchInput = Schema.Struct({
  query: TrimmedNonEmptyString.check(Schema.isMaxLength(400)),
  agentId: Schema.optionalKey(TrimmedNonEmptyString),
  channelId: Schema.optionalKey(TrimmedNonEmptyString),
  cursor: Schema.optionalKey(Schema.NullOr(Schema.String)),
  limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 }))),
});
export type OpenBotConversationSearchInput = typeof OpenBotConversationSearchInput.Type;

export const OpenBotConversationSearchHit = Schema.Struct({
  kind: Schema.Literals(["channel", "dm", "task"]),
  conversationId: Schema.String,
  conversationTitle: Schema.String,
  agentId: Schema.NullOr(Schema.String),
  messageId: Schema.String,
  authorName: Schema.String,
  text: Schema.String,
  snippet: Schema.String,
  createdAt: Schema.String,
});
export type OpenBotConversationSearchHit = typeof OpenBotConversationSearchHit.Type;

export const OpenBotConversationSearchResult = Schema.Struct({
  results: Schema.Array(OpenBotConversationSearchHit),
  nextCursor: Schema.NullOr(Schema.String),
  total: Schema.Int,
});
export type OpenBotConversationSearchResult = typeof OpenBotConversationSearchResult.Type;
