// What T3's adapters use from the vendored OpenBot channel layer. Built to `dist/` by `vp pack`,
// because Node cannot run OpenBot's bundler-style imports from source.
export {
  pickPoolAccount,
  pickSpreadPoolAccount,
  type PoolCandidate,
} from "./src/backend/agent/provider-account-pool";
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
  ROUTINE_HOLD_RESTART_LIMIT_MS,
  type RoutineHoldWindow,
  type DueRoutine,
  type OwnedRoutine,
  type OwnedRoutineRun,
} from "./src/backend/routine-store";
export {
  ROUTINE_MISSED_COUNT_LIMIT,
  isReleasedRoutineSchedule,
} from "./packages/contracts/src/ipc-routines";
export {
  type RoutineFlowCanvas,
  type RoutineFlowLink,
  type RoutineFlowPosition,
  type RoutineFlowRoutine,
  type RoutineFlowStep,
} from "./packages/contracts/src/ipc-routine-flows";
export { RoutineFlowStore, RoutineFlowError } from "./src/backend/routine-flows/routine-flow-store";
export { routineFlowRoutines } from "./src/backend/routine-flows/routine-flow-routines";
export {
  createRoutineFlows,
  type RoutineFlowsHandle,
} from "./src/backend/routine-flows/routine-flows";
export { handleRoutineFlowTool } from "./src/backend/routine-flows/routine-flow-tools";
export { routineToolSchema } from "./routine-tools";
export {
  routineToolSchedule,
  routineListInstruction,
  ROUTINE_LIST_TRUNCATION_NOTE,
} from "./src/backend/agent/routine-tools";
export { redactText as redactRoutineError } from "./packages/logging/src/index";
export { runRoutineCheckScript } from "./src/backend/agent/routine-check-script";
export { requestedRuntime } from "./src/backend/agent/model-tools";
export { AgentSettingsRefused } from "./src/backend/agent/agent-settings-refused";
export {
  isReasoningEffort,
  type AgentModelOption,
  type AgentReasoningEffort,
} from "./packages/contracts/src/ipc-agent-identity";
export {
  AutomationServer,
  type AutomationSettings,
  type AutomationTeammateInput,
  type LocalRuntime,
  type LocalAttentionRequest,
  type UpdatedAgent,
} from "./src/main/automation-server";
export { AgentInstructionsRefusedError } from "./src/main/agent-instructions-files";
export { automationRoot, automationRunCommand } from "./src/backend/automation-command";
export { DEFAULT_AGENT_DEFAULTS } from "./packages/contracts/src/ipc-agents";
export { RoutineFeedServer } from "./src/main/routine-feed-server";
import {
  localRoutineFeedDocument as feedDocument,
  localRoutineCalendarSource as calendarSource,
  localWorkflowCalendar,
} from "./src/main/local-routine-calendar";
export { localWorkflowCalendar };
import type { AgentService, RoutineCalendarHost } from "./src/backend/agent-service";

// The calendar only needs the read side of OpenBot's combined AgentService.
export const localRoutineCalendarSource = (host: RoutineCalendarHost) =>
  calendarSource(host as AgentService);
export const localRoutineFeedDocument = (
  host: RoutineCalendarHost,
  t: Parameters<typeof feedDocument>[1],
) => feedDocument(host as AgentService, t);
export { buildRoutineCalendar } from "./packages/team-client/src/routine-calendar";
export { routineFeedTranslation } from "./routine-feed";
export { userSendKey, type RoutineCalendarHost } from "./src/backend/agent-service";
export { AgentWaits } from "./src/backend/agent-waits/agent-waits";
export { AgentWaitStore } from "./src/backend/agent-waits/agent-wait-store";
export { AgentRoutineStore } from "./src/backend/agent-routine-store";
export { ROUTINE_TABLES } from "./src/backend/routine-tables";
export { deliveryPromptInput } from "./src/backend/agent/delivery-content";
export { quietRoutineRun } from "./src/backend/agent/routine-quiet-runs";
export {
  collapseMissedOccurrences,
  RoutineInputError,
} from "./packages/team-client/src/routine-schedule";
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
export {
  claudeWorkspaceSkillPlugin,
  claudeWorkspaceHooks,
  claudeWorkspaceSandbox,
  CLAUDE_WORKSPACE_MANAGED_SETTINGS,
} from "./src/backend/claude-workspace-sandbox";
export {
  confineSpawnTarget,
  canConfineProcesses,
  antigravityStatePaths,
  cursorConfinedEnv,
  cursorStatePaths,
  customAgentStatePaths,
  museStatePaths,
  OPENCODE_CONFINED_ENV,
  openCodeStatePaths,
  piStatePaths,
} from "./src/backend/process-confinement";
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
export { githubSkillSource } from "./src/main/github-skill-source";
export { parseGithubSkillId } from "./packages/contracts/src/ipc-github-skills";
export { AgentTemplateService } from "./src/main/agent-template-service";
export { AgentMarketplaceService } from "./src/main/agent-marketplace-service";
export {
  CentralAuthOperationError,
  CentralAuthTransport,
  authCall,
  authDecode,
} from "./src/main/central-auth-effects";
export { AccountAccessTokens } from "./packages/team-client/src/account-access-token";
export {
  parseAgentTemplateUrl,
  isAgentTemplateId,
} from "./packages/contracts/src/agent-template-links";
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
export {
  DATA_SKILL_SLUG,
  MANAGED_SKILL_SLUGS,
  ManagedSkillService,
  SKILL_CREATOR_SKILL_SLUG,
} from "./src/main/managed-skill-service";
export { default as skillCreatorMarkdown } from "./resources/managed-skills/openbot-skill-creator/SKILL.md";
export { default as dataSkillMarkdown } from "./resources/managed-skills/openbot-data/SKILL.md";
export { default as siteHostingSkillMarkdown } from "./resources/managed-skills/openbot-site-hosting/SKILL.md";
export { default as grokBotImportSkillMarkdown } from "./resources/agent-import/grok-bot/SKILL.md";
export { default as hermesAgentImportSkillMarkdown } from "./resources/agent-import/hermes-agent/SKILL.md";
export {
  AgentNotificationLevelStore,
  OWNER_NOTIFICATION_KEY,
} from "./src/main/agent-notification-level-store";
export { SidebarLayoutStore } from "./src/backend/sidebar-layout-store";
export { SidebarPinStore, OWNER_PIN_KEY } from "./src/main/sidebar-pin-store";
export { sidebarPinKey, SIDEBAR_PIN_LIMIT } from "./packages/contracts/src/ipc-sidebar-pins";

export { DashboardStore, DASHBOARD_FILE } from "./src/backend/dashboard-store";
export { DashboardRefresher, dashboardCommandEnvironment } from "./src/backend/dashboard-refresher";
export { DashboardService } from "./src/main/dashboard-service";
export { dashboardToolSchema, runDashboardTool } from "./src/backend/agent/dashboard-tools";
export { DASHBOARD_TOOL } from "./tool-schemas";

export { AgentTables } from "./src/backend/agent-data/agent-tables";
export { AgentDatabaseSupervisor } from "./src/backend/agent-data/agent-database-supervisor";
export type {
  AgentDatabaseHostProcess,
  AgentDatabaseHostMessage,
} from "./src/backend/agent-data/agent-database-protocol";
export type { OpenBotToolResponse } from "./src/backend/agent/routine-tools";
export { handleDataTool } from "./src/backend/agent/data-tools";
export { botToolSchema } from "./tool-schemas";
export {
  createMarketplaceShareUrl,
  parseMarketplaceUrl,
} from "./packages/contracts/src/marketplace-links";

export {
  HostEventsService,
  agentWebhookRoutineWriter,
  hostAgentWebhookKeys,
  type HostWebhookRelay,
} from "./src/main/host-events-service";
export { HostEventsFailure, hostEventsFailureMessage } from "./src/main/host-events-api";
export {
  hostWebhookDomain,
  webhookDomainUrl,
  WEBHOOK_DOMAIN_PREFERENCE_FILE,
} from "./src/main/webhook-domain";
export { webhookEventFiles, WEBHOOK_EVENT_FILES_DIRECTORY } from "./src/main/webhook-event-files";
export { RoutineRecords } from "./src/backend/routine-records";
export { AgentApiKeys } from "./src/backend/agent-api-keys";
export {
  webhookToolTrigger,
  webhookRoutineToolResult,
  webhookSecretKeyName,
  removeWebhookSecretKey,
} from "./src/backend/agent/webhook-routine-tool";
export type {
  ReceivedWebhookEvent,
  WebhookReceiveResult,
  RoutineRecordInput,
} from "./src/backend/routine-store";
export type { WebhookIngressDelivery } from "./src/main/signal-ingress";
export type {
  EventRoutineOwner,
  EventRoutine,
  SaveEventRoutineInput,
} from "@openbot/contracts/ipc-events";
export { isEventFilter } from "@openbot/contracts/ipc-events";
export { WEBHOOK_DELIVERY_BODY_BYTES_LIMIT } from "@openbot/contracts/signal-protocol/messages";
export * as WebhookProtocol from "@openbot/contracts/signal-protocol/webhook-route";

export { archiveDirectory } from "./src/main/skill-package";
export { AgentImportService, type AgentImportAgents } from "./src/main/agent-import-service";
export { HOST_AGENT_LIMIT_DEFAULT, parseApplyAgentImportInput } from "./packages/contracts/src/ipc";
export { hermesRoot, profileRoot } from "./src/main/hermes-import-reader";
export { HermesImportService, type HermesImportAgents } from "./src/main/hermes-import-service";
export { parseApplyHermesImportInput } from "./packages/contracts/src/ipc-hermes-import";

export {
  createWorkflows,
  type WorkflowsDependencies,
  type WorkflowsHandle,
} from "./src/backend/workflows/workflows";
export { WorkflowStore, WorkflowStoreError } from "./src/backend/workflows/workflow-store";
export { WorkflowRunStore } from "./src/backend/workflows/workflow-run-store";
export { WorkflowGitHubStore } from "./src/backend/workflows/workflow-github-store";
export { WorkflowTriggers, workflowScheduleDueAt } from "./src/backend/workflows/workflow-triggers";
export { WorkflowFoldersStore, WORKFLOW_FOLDERS_FILE } from "./src/backend/workflow-folders-store";
export * as WorkflowInputs from "./src/main/ipc/workflow-inputs";
export {
  WORKFLOW_TOOL_DEFINITIONS,
  WORKFLOW_ANSWER_TOOL_DEFINITION,
  WORKFLOW_TOOL_NAMES,
  WORKFLOW_CHANGE_TOOL_NAMES,
  handleWorkflowTool,
  handleWorkflowAnswerTool,
} from "./src/backend/workflows/workflow-tools";
export { parseWorkflowFolderAction } from "./packages/contracts/src/ipc-workflow-folders";
export {
  isMcpServerConfig,
  mcpConfigErrors,
  normalizeMcpConfig,
} from "./packages/contracts/src/ipc-mcp-servers";
export { createWorkflowFileExporter } from "./src/main/workflow-file-export";
export { ATTACHMENT_LIMITS } from "./packages/contracts/src/input-limits";
export { agentProviderDescriptor } from "./packages/contracts/src/agent-providers";
export { mediaInputText } from "./src/backend/workflows/workflow-walk";
export { clearFlatBackground } from "./src/backend/workflows/flat-background";
export {
  decodeGeneratedImage,
  generatedImageName,
  generatedVideoName,
} from "./src/backend/agent/image-generation";
export { grokMediaItem, grokMediaKind, grokMediaToolKind } from "./src/backend/grok-media";

export {
  PasswordVaultError,
  websiteMatchesOrigin,
  websiteUrl,
  type PasswordVault,
  type VaultLogin,
} from "./src/backend/password-vault";
export { passwordVaultRouter, type PasswordVaultSource } from "./src/backend/password-vault-router";
export { VaultStore, type VaultRecord } from "./src/main/vault-store";
export { VaultService, type VaultServiceOptions } from "./src/main/vault-service";
export {
  decodeVaultSaveInput,
  decodeVaultSecretRequest,
  vaultWebsite,
} from "./src/main/vault-inputs";
export { parseLoginCsv } from "./src/main/vault-csv";
export type { VaultAgentChange, VaultItems } from "./src/backend/vault-items";
export { BitwardenConnectorStore } from "./src/main/bitwarden-connector-store";
export { BitwardenConnectorService } from "./src/main/bitwarden-connector-service";

export { createCrm, type CrmDependencies, type CrmHandle } from "./src/backend/crm/crm";
export {
  CrmError,
  type CrmPeopleOperations,
  type CrmSettingsStore,
} from "./src/backend/crm/crm-handle";
export { stripeSource } from "./src/backend/crm/crm-stripe";
export { createCrmPreferenceStore, crmSettingsStore } from "./src/main/crm-preference-store";
export { CRM_TOOL_DEFINITIONS, CRM_TOOL_NAMES, handleCrmTool } from "./src/backend/agent/crm-tool";

export { createGitHubRest, workflowGitHubDirectory } from "./src/main/github-rest";
export {
  GITHUB_REQUEST_TIMEOUT_MS,
  GitHubDeviceFlowError,
  githubUnreachable,
  pollGitHubDeviceToken,
  refreshGitHubToken,
  requestGitHubDeviceCode,
  type GitHubDeviceCode,
  type GitHubTokenSet,
} from "./src/main/github-device-flow";
export {
  memberCanUseWorkflow,
  memberSeesWorkflow,
  workflowChangeNeedsAdmin,
} from "./src/backend/workflows/workflow-access";
export {
  BROWSER_PROFILE_HUES,
  BROWSER_PROXY_SCHEMES,
  WORKFLOW_STEP_NAME_FIELD,
  WORKFLOW_UNLINKED_CONNECTION,
  browserProxyAddressText,
  editableBrowserProxyAddress,
  nextBrowserProfileHue,
  parseBrowserProxyAddress,
  workflowFormatIsNewer,
  workflowGraphFormat,
  workflowGraphPlaceholders,
  workflowIdFields,
  workflowIdFollowsTrigger,
  type AgentBrowserProfile,
  type BrowserProxyScheme,
} from "./packages/contracts/src/ipc";
export {
  BrowserProfileStore,
  type BrowserProfileRecord,
} from "./src/backend/browser-profiles/browser-profile-store";
export {
  BrowserProxyStore,
  type BrowserProxyAddressRecord,
  type BrowserProxyComputerRecord,
  type BrowserProxyConnection,
  type BrowserProxyRecord,
  type BrowserProxyRow,
} from "./src/backend/browser-profiles/browser-proxy-store";
export {
  openBrowserProxyRelay,
  socksExit,
  type BrowserProxyRelay,
  type RelayExit,
  type RelayExitFailure,
  type SocksUpstream,
} from "./src/backend/browser-profiles/browser-proxy-relay";
export type { WorkflowGitHubApi } from "./src/backend/workflows/workflow-github-api";
export type {
  MessagingDiscordMention,
  MessagingDiscordSend,
  MessagingPostFailure,
  MessagingSlackMention,
  MessagingSlackSend,
  MessagingTelegramMention,
  MessagingTelegramSend,
} from "./src/backend/messaging/messaging-threads";

export { unzipSync, zipSync } from "fflate";
export { createEmailService } from "./src/main/email/email-service";
export {
  EmailError,
  type EmailFile,
  type EmailOperations,
  type EmailService,
  type EmailServiceOptions,
} from "./src/main/email/email-operations";
export type {
  EmailAccount,
  EmailAccountInput,
  EmailAccountPatch,
  EmailAccountRef,
  EmailAccountResult,
  EmailApplyResult,
  EmailAttachment,
  EmailAttachmentInput,
  EmailChange,
  EmailDetectInput,
  EmailDetectResult,
  EmailDomainRule,
  EmailDraftInput,
  EmailDraftRef,
  EmailDraftResult,
  EmailEnhanceInput,
  EmailEnhanceResult,
  EmailErrorCode,
  EmailFolder,
  EmailFolderRole,
  EmailListInput,
  EmailListPage,
  EmailMessage,
  EmailMessageRef,
  EmailOverview,
  EmailPerson,
  EmailPictureData,
  EmailPictureResult,
  EmailPictureUpload,
  EmailRule,
  EmailSaveResult,
  EmailSendInput,
  EmailSendResult,
  EmailServer,
  EmailSettings,
  EmailSignature,
  EmailSignatureCard,
  EmailSignatureCardInput,
  EmailSignatureCardList,
  EmailSignatureDefault,
  EmailSignatureInput,
  EmailSignatureResult,
  EmailSuggestInput,
  EmailSuggestResult,
  EmailSyncStatus,
  EmailTag,
  EmailTemplate,
  EmailTemplateInput,
  EmailTemplateLibrary,
  EmailTemplateRef,
  EmailTemplateResult,
  EmailThread,
  EmailThreadInput,
  EmailThreadSummary,
} from "./packages/contracts/src/ipc-email";
