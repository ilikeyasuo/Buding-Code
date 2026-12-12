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
