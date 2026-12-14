// What T3's adapters use from the vendored OpenBot channel layer. Built to `dist/` by `vp pack`,
// because Node cannot run OpenBot's bundler-style imports from source.
export { ChannelService, type ChannelHooks } from "./src/backend/channel-service";
export { CHANNEL_TOOL_DEFINITIONS } from "./src/backend/channel-tools";
export {
  CHANNEL_TOOL_SCHEMAS,
  type ChannelToolSchema,
  parseChannelToolArguments,
} from "./tool-schemas";
export type { ChannelTextModel } from "./src/backend/channel-history";
export { isTeammateRequest } from "./packages/contracts/src/ipc-queue";
export { channelAllowsBrowser } from "./packages/contracts/src/ipc-chat-channels";
export { ChannelImages } from "./src/backend/channel-images";
export { isValidAvatarImage } from "@openbot/contracts/avatar-images";
export {
  AgentInstructionsFileFailed,
  AgentInstructionsFileRefused,
  readAgentInstructionsFile,
  saveAgentInstructionsFile,
} from "./src/backend/agent/workspace-instructions";
export { openBotIdentity } from "./src/backend/agent/openbot-personality";
export {
  ChannelRequestReturns,
  type ChannelRequestReturnHooks,
} from "./src/backend/channel-request-returns";
export { type ChannelRoutineToolPort } from "./src/backend/channel-management";
export {
  RoutineStore,
  type DueRoutine,
  type OwnedRoutine,
  type OwnedRoutineRun,
} from "./src/backend/routine-store";
export { ROUTINE_TABLES } from "./src/backend/routine-tables";
export { quietRoutineRun } from "./src/backend/agent/routine-quiet-runs";
export { collapseMissedOccurrences } from "./packages/team-client/src/routine-schedule";
export { channelRunStatusForTasks } from "./packages/contracts/src/ipc-channel-routines";
export { MemoryStore, type MemoryTables } from "./src/backend/memory-store";
export { DEFAULT_AGENT_MEMORY_LIMIT } from "./packages/contracts/src/ipc-agent-memories";
export { MailboxStore, type DeliveryContext } from "./src/backend/mailbox-store";
export {
  OpenBotDatabase,
  type ProviderSession,
  type T3Threads,
} from "./src/backend/openbot-database";
export { ChannelOperationError, channelFailure } from "./src/backend/channel-effects";
export { StoredStateFailure } from "./src/backend/stored-state-effects";
export { AGENT_PROVIDERS, type AgentProviderId } from "./packages/contracts/src/agent-providers";
export { folderInside } from "./packages/contracts/src/ipc-agent-folders";
export {
  CHANNEL_FOLDER_LIMIT,
  channelFolderCoverage,
} from "./packages/contracts/src/ipc-channel-folders";
export type {
  AttachmentSummary,
  AgentEvent,
  AgentInstructionsFile,
  AgentSummary,
  Channel,
  ChannelCommand,
  ChannelDraft,
  ChannelMessage,
  ChannelPage,
  ChannelRoutine,
  ChannelRoutineRun,
  ChannelRoutineRunStatus,
  ChannelTask,
  ConversationMessage,
  ConversationSnapshot,
  CreateChannelRoutineInput,
  MemoryEntry,
  QueueDelivery,
  QueueDeliveryStatus,
  RoutineLimitPolicy,
  RoutineMissedPolicy,
  RoutineSchedule,
  UpdateChannelRoutineInput,
} from "./packages/contracts/src/ipc";
export {
  isMessageReaction,
  MESSAGE_PIN_TEXT_LIMIT,
  MESSAGE_PIN_THREAD_TITLE_LIMIT,
  MESSAGE_PINS_LIST_LIMIT,
  MESSAGE_PINS_LIMIT,
} from "./packages/contracts/src/ipc";
export { AgentMemories } from "./src/backend/agent/agent-memories";
export { AgentMemoryStore } from "./src/backend/agent-memory-store";
export { serializeEssentialMemories } from "./packages/contracts/src/agent-memory-context";
export { extractJsonObject } from "./src/backend/structured-output";
export { memoryReviewPrompt, MemoryReviewResult } from "./src/backend/agent/memory-review-prompt";
export { redactSecrets } from "./packages/logging/src/index";
export { LocalSkillLibrary, isLocalSkillId } from "./src/main/local-skill-library";
export { SkillMarketplaceService } from "./src/main/skill-marketplace-service";
export { localSkillLearner } from "./src/main/local-skill-learner";
export {
  acceptedSuggestion,
  SkillReviewResult,
  type SkillReviewSuggestion,
  type SkillReviewInput,
} from "./src/backend/agent/memory-review-prompt";
export {
  writerCanRevise,
  revisionKeepsSkill,
  SkillWriterResult,
  skillWriterPrompt,
} from "./src/backend/agent/skill-learning";
export { INPUT_LIMITS } from "./packages/contracts/src/input-limits";
export { localSkillTools } from "./src/main/local-skill-tools";
export { runLocalSkillTool, LOCAL_SKILL_TOOL_DEFINITIONS } from "./src/backend/agent/skill-tools";
export { ManagedSkillService, SKILL_CREATOR_SKILL_SLUG } from "./src/main/managed-skill-service";
export { default as skillCreatorMarkdown } from "./resources/managed-skills/openbot-skill-creator/SKILL.md";
export {
  AgentNotificationLevelStore,
  OWNER_NOTIFICATION_KEY,
} from "./src/main/agent-notification-level-store";
export { SidebarLayoutStore } from "./src/backend/sidebar-layout-store";
export { SidebarPinStore, OWNER_PIN_KEY } from "./src/main/sidebar-pin-store";
export { sidebarPinKey, SIDEBAR_PIN_LIMIT } from "./packages/contracts/src/ipc-sidebar-pins";
