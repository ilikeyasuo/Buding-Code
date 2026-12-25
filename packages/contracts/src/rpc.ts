import { OpenBotImportInput, OpenBotImportResult } from "./openbotImport.ts";
import { T3ImportError, T3ImportInput, T3ImportResult, T3ImportStatus } from "./t3Import.ts";
import { OpenBotMarketplaceInput, OpenBotMarketplaceResult } from "./openbotMarketplace.ts";
import {
  OrchestrationV2SearchThreadError,
  OrchestrationV2SearchThreadInput,
  OrchestrationV2SearchThreadResult,
  OrchestrationV2SearchThreadsInput,
  OrchestrationV2SearchThreadsResult,
} from "./orchestrationV2.ts";
import { OrchestrationDispatchCommandError } from "./orchestrationDispatch.ts";
import {
  AgentMcpServers,
  AgentToolsList,
  AgentToolsListError,
  AgentToolsListInput,
} from "./agentTools.ts";
import {
  McpAppCallToolInput,
  McpAppCallToolResult,
  McpAppReadResourceInput,
  McpAppReadResourceResult,
  McpAppRequestError,
  McpAppToolInfo,
  McpAppToolInfoInput,
  McpAppUpdateModelContextInput,
} from "./mcpApps.ts";
import {
  PeerLink,
  PeerLinkClientPairingInput,
  PeerLinkLinkPairingInput,
  PeerLinkClientPairingResult,
  PeerLinkCreateInput,
  PeerLinkError,
  PeerLinkName,
  PeerLinkRemoveInput,
  PeerLinkRemoveResult,
  PeerLinkRequestAnswerInput,
  PeerLinkRequestError,
  ThreadHandoffError,
  PeerLinkSummary,
  PeerLinkThreadHistoryInput,
  PeerLinkSubscribeThreadInput,
  PeerLinkThreadItemInput,
  PeerLinkThreadReadError,
} from "./peerLink.ts";
import {
  ChatGptReconnectProfileInput,
  ChatGptReconnectProfile,
  ChatGptImportProfileInput,
  ChatGptHandoffInput,
  ChatGptHandoffState,
} from "./providerSetup.ts";
import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as RpcMiddleware from "effect/rpc/RpcMiddleware";
import {
  EnvironmentId,
  IsoDateTime,
  NonNegativeInt,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
  TurnItemId,
} from "./baseSchemas.ts";
import { SecretSourceCheckResult } from "./settingsSecretValue.ts";
import { SecretReference } from "./secretReference.ts";
import {
  ProviderAuthCancelInput,
  ProviderAuthCompleteInput,
  ProviderAuthState,
  ProviderAuthStartInput,
  ProviderAuthRemoveMethodInput,
  ProviderAuthRespondInput,
  ProviderInstallCancelInput,
  ProviderInstallState,
  ProviderSetupError,
  ProviderSetupInput,
} from "./providerSetup.ts";

import {
  AcpRegistryAcceptUrlAuthInput,
  AcpRegistryAcceptUrlAuthResult,
  AcpRegistryDeleteSessionInput,
  AcpRegistryDeleteSessionResult,
  AcpRegistryDisableProviderInput,
  AcpRegistryDisableProviderResult,
  AcpRegistryImportSessionInput,
  AcpRegistryImportSessionResult,
  AcpRegistryListSessionsInput,
  AcpRegistryListSessionsResult,
  AcpRegistryListProvidersInput,
  AcpRegistryListProvidersResult,
  AcpRegistryLogoutInput,
  AcpRegistryLogoutResult,
  AcpRegistryManagedBinaryUninstallInput,
  AcpRegistryManagedBinaryUninstallResult,
  AcpRegistryOperationError,
  AcpRegistryPrepareInput,
  AcpRegistryPrepareResult,
  AcpRegistrySearchInput,
  AcpRegistrySearchResult,
  AcpRegistrySetProviderInput,
  AcpRegistrySetProviderResult,
} from "./acpRegistry.ts";
import { ExternalLauncherError, LaunchEditorInput } from "./editor.ts";
import {
  AuthAccessStreamError,
  AuthAccessStreamEvent,
  AuthClientSession,
  AuthSessionUpdateModelPolicyInput,
  AuthSessionUpdateModelPolicyResult,
  EnvironmentAuthorizationError,
} from "./auth.ts";
import {
  SandboxCollaboratorGrantInput,
  SandboxCollaboratorGrantResult,
  SandboxCreateInput,
  SandboxDeleteResult,
  SandboxDockerHealth,
  SandboxError,
  SandboxIdInput,
  SandboxImportConversationInput,
  SandboxImportConversationResult,
  SandboxRenameInput,
  SandboxRevokeSessionInput,
  SandboxRevokeSessionResult,
  SandboxRevokeShareLinkInput,
  SandboxRevokeShareLinkResult,
  SandboxSessionPolicyUpdateInput,
  SandboxSummary,
} from "./sandbox.ts";
import { ClientActivityReportInput } from "./background.ts";
import {
  FilesystemGetMetadataInput,
  FilesystemGetMetadataResult,
  FilesystemBrowseInput,
  FilesystemBrowseResult,
  FilesystemBrowseError,
} from "./filesystem.ts";
import {
  WorkspaceFoldersError,
  TaskFolder,
  TaskFolderError,
  WorkspaceAddTaskFolderRepositoryInput,
  WorkspaceApproveLayoutCommandsInput,
  WorkspaceLayoutCommandsInput,
  WorkspaceLayoutCommandsResult,
  WorkspaceListFoldersInput,
  WorkspaceListFoldersResult,
  WorkspaceScanFoldersInput,
  WorkspaceScanFoldersResult,
  WorkspaceTaskFolderInput,
  WorkspaceTaskFolderResult,
} from "./workspaceFolders.ts";
import {
  AgentSessionImportInput,
  AgentSessionImportProjectChangedError,
  AgentSessionImportProjectNotFoundError,
  AgentSessionImportResult,
  AgentSessionScanInput,
  AgentSessionScanResult,
  AgentSessionScanError,
} from "./agentSessions.ts";
import {
  AssetAccessError,
  AssetCreateUrlInput,
  AssetCreateUrlResult,
  AttachmentCreateUploadUrlInput,
  AttachmentCreateUploadUrlResult,
  AttachmentDeleteInput,
  AttachmentUploadSigningKeyError,
} from "./assets.ts";
import {
  PersistChatAttachmentsError,
  PersistChatAttachmentsInput,
  PersistChatAttachmentsResult,
} from "./chatAttachment.ts";
import {
  OrchestrationGetFullThreadDiffError,
  OrchestrationGetTurnDiffError,
} from "./checkpointDiff.ts";
import {
  WorktreeSetupCancelInput,
  WorktreeSetupCancelResult,
  WorktreeSetupStreamEvent,
  WorktreeSetupSubscribeInput,
} from "./worktreeSetup.ts";
import {
  GitActionProgressEvent,
  VcsSwitchRefInput,
  VcsSwitchRefResult,
  GitCommandError,
  VcsCreateRefInput,
  VcsCreateRefResult,
  VcsCreateWorktreeInput,
  VcsCreateWorktreeResult,
  VcsInitInput,
  VcsListRefsInput,
  VcsListRefsResult,
  GitManagerServiceError,
  GitPreparePullRequestThreadInput,
  GitPreparePullRequestThreadResult,
  VcsPullInput,
  GitPullRequestRefInput,
  VcsPullResult,
  VcsRemoveWorktreeInput,
  GitResolvePullRequestResult,
  GitRunStackedActionInput,
  VcsStatusInput,
  VcsBranchStatus,
  VcsStatusSubscriptionInput,
  VcsRefreshStatusResponse,
  VcsStatusStreamEvent,
} from "./git.ts";
import {
  ReviewBranchCommitsInput,
  ReviewBranchCommitsResult,
  ReviewDiffFileContentsInput,
  ReviewDiffFileContentsResult,
  ReviewDiffPreviewError,
  ReviewDiffPreviewInput,
  ReviewDiffPreviewResult,
} from "./review.ts";
import { KeybindingsConfigError } from "./keybindings.ts";
import { OrchestrationSearchThreadsError } from "./threadSearch.ts";
import {
  ProviderMcpSignInCompleteInput,
  ProviderMcpSignInCompleteResult,
  ProviderMcpSignInError,
  ProviderMcpSignInStartInput,
  ProviderMcpSignInStartResult,
  McpGatewayServerInput,
  McpGatewaySignOutInput,
  McpGatewayServers,
  McpGatewayServersInput,
  McpServerIcons,
  McpGatewaySignInCompleteInput,
  McpGatewaySignInStartResult,
  ProviderUploadFeedbackError,
  ProviderUploadFeedbackInput,
  ProviderUploadFeedbackResult,
} from "./provider.ts";
import { ProviderInstanceId, ProviderInstanceMutation } from "./providerInstance.ts";
import {
  IssueCandidates,
  IssueCandidatesInput,
  IssueCommentInput,
  IssueCommentsPage,
  IssueCommentsPageInput,
  IssueCreateInput,
  IssueCreateResult,
  IssueDetail,
  IssueLinkedThreadsResult,
  IssueDetailInput,
  IssueListInput,
  IssueListResult,
  IssueOperationError,
  IssueReactionInput,
  IssueScopeRef,
  IssueSetStateInput,
  IssueSummariesInput,
  IssueSummary,
  IssueTemplateList,
  IssueTrackerBindProjectInput,
  IssueTrackerConnectInput,
  IssueTrackerConnection,
  IssueTrackerConnectionError,
  IssueTrackerConnectionList,
  IssueUnavailableError,
  IssueUpdateInput,
  ThreadIssueKey,
} from "./issue.ts";
import {
  GuestShareCreateError,
  GuestShareCreateInput,
  GuestShareCreateResult,
} from "./guestShare.ts";
import { PullRequestReviewGuideResult } from "./pullRequestReviewGuide.ts";
import {
  PullRequestActionInput,
  PullRequestActivity,
  PullRequestArtifacts,
  PullRequestArtifactsInput,
  PullRequestChangeBreakdown,
  PullRequestCommentInput,
  PullRequestCommentUpdateInput,
  PullRequestDetail,
  PullRequestPreview,
  PullRequestChecks,
  PullRequestDiffFileContentsInput,
  PullRequestDiffFileContentsResult,
  PullRequestFilesViewedResult,
  PullRequestInvalidateInput,
  PullRequestRefreshSignal,
  PullRequestReportStateInput,
  PullRequestSubscribeRefreshesInput,
  PullRequestListInput,
  PullRequestListResult,
  PullRequestListStatsInput,
  PullRequestListStatsResult,
  PullRequestFilterOptions,
  PullRequestFilterOptionsInput,
  PullRequestOperationError,
  PullRequestReactionInput,
  PullRequestRef,
  PullRequestRoutingResult,
  PullRequestRoutingIdentityInput,
  PullRequestRoutingIdentityResult,
  PullRequestStack,
  PullRequestLinkedThreadsResult,
  PullRequestSummary,
  PullRequestReviewerCandidateList,
  PullRequestReviewerCandidatesInput,
  PullRequestReviewerRequestInput,
  PullRequestLabelCandidateList,
  PullRequestLabelChangeInput,
  PullRequestSetFilesViewedInput,
  PullRequestSubmitReviewInput,
  PullRequestThreadCommentsInput,
  PullRequestThreadCommentsResult,
  PullRequestThreadReplyInput,
  PullRequestThreadResolutionInput,
  PullRequestUnavailableError,
  PullRequestUpdateInput,
} from "./pullRequest.ts";
import {
  RelayClientInstallFailedError,
  RelayClientInstallProgressEventSchema,
  RelayClientStatusSchema,
} from "./relayClient.ts";
import {
  ORCHESTRATION_V2_WS_METHODS,
  OrchestrationGetWorkflowScriptError,
  OrchestrationV2GetNativeChildWorkError,
  OrchestrationV2StopWorkflowError,
  OrchestrationV2ForceStopThreadError,
  OrchestrationV2DispatchCommandError,
  OrchestrationV2GetShellSnapshotError,
  OrchestrationV2CommandOutputError,
  OrchestrationV2GetThreadProjectionError,
  OrchestrationV2RpcSchemas,
  OrchestrationV2ThreadHistoryPage,
  OrchestrationV2ThreadHandoff,
  OrchestrationV2ThreadLaunchError,
} from "./orchestrationV2.ts";
import {
  ProjectCreateNewInput,
  ProjectCreateNewResult,
  ProjectCreateFromThreadInput,
  ProjectCreateFromThreadResult,
  ProjectEnsureScratchResult,
  ProjectListEntriesError,
  ProjectListEntriesInput,
  ProjectListEntriesResult,
  ProjectListIgnoredFilesInput,
  ProjectListIgnoredFilesResult,
  ProjectReadFileError,
  ProjectReadFileInput,
  ProjectReadFileResult,
  ProjectSearchContentsError,
  ProjectSearchContentsInput,
  ProjectSearchContentsResult,
  ProjectSearchEntriesError,
  ProjectSearchEntriesInput,
  ProjectSearchEntriesResult,
  ProjectWriteFileError,
  ProjectWriteFileInput,
  ProjectWriteFileResult,
} from "./project.ts";
import {
  TerminalAttachInput,
  TerminalObserveInput,
  TerminalAttachStreamEvent,
  TerminalClearInput,
  TerminalCloseInput,
  TerminalError,
  TerminalMetadataStreamEvent,
  TerminalOpenInput,
  TerminalResizeInput,
  TerminalSessionSnapshot,
  TerminalWriteInput,
} from "./terminal.ts";
import {
  DiscoveredLocalServerList,
  ConfiguredLocalServerUrls,
  HtmlPreviewTheme,
  PreviewCloseInput,
  PreviewTakeover,
  PreviewTakeoverResponse,
  PreviewError,
  PreviewEvent,
  PreviewListInput,
  PreviewListResult,
  PreviewClearProfileError,
  PreviewClearProfileInput,
  PreviewReportProfilesInput,
  PreviewStopLocalServerError,
  PreviewStopLocalServerInput,
  PreviewOpenInput,
  PreviewReportStatusInput,
  PreviewResizeInput,
  PreviewAdjustInput,
  PreviewSessionSnapshot,
} from "./preview.ts";
import {
  DeviceActionInput,
  DeviceCloseInput,
  DeviceConfigureInput,
  DeviceDetail,
  DeviceDetailInput,
  DeviceError,
  DeviceListInput,
  SshDeviceHostConfig,
  DeviceEasAccount,
  DeviceEasAccountError,
  DeviceEasAccountInput,
  DeviceSimlockIdentity,
  DeviceSimlockIdentityError,
  DeviceSimlockIdentityInput,
  DeviceHostSummary,
  DeviceOpenInput,
  DeviceServiceState,
  DeviceSession,
  DeviceShutdownInput,
} from "./device.ts";
import {
  ServerConfigStreamEvent,
  DesktopUpdateCommitInput,
  OtlpEndpointCheckInput,
  ServerPrepareTriageError,
  ServerPrepareTriageInput,
  ServerPrepareTriageResult,
  OtlpEndpointCheckResult,
  ServerConfig,
  ServerProviderUpdateError,
  ServerProviderUpdateInput,
  ServerLifecycleStreamEvent,
  ServerRemoveKeybindingInput,
  ServerRemoveKeybindingResult,
  ServerProviderUpdatedPayload,
  ProviderRuntimeModeLimitsInput,
  ProviderRuntimeModeLimitsResult,
  ServerSelfUpdateError,
  ServerNpmRelease,
  ServerNpmReleaseError,
  ServerNpmReleaseInput,
  ServerSelfUpdateInput,
  ServerSelfUpdateProgressEvent,
  ServerSelfUpdateResult,
  ServerTraceDiagnosticsResult,
  ServerProcessDiagnosticsResult,
  ServerProcessResourceHistoryInput,
  ServerProcessResourceHistoryResult,
  ServerSignalProcessInput,
  ServerSignalProcessResult,
  ServerSetTelemetryTierInput,
  ServerReportClientErrorInput,
  ServerTelemetryStatus,
  TelemetryLockedError,
  ServerUpsertKeybindingInput,
  ServerUpsertKeybindingResult,
} from "./server.ts";
import {
  HostResourcesSnapshot,
  ResourceTelemetryHistory,
  ResourceTelemetryHistoryInput,
  ResourceTelemetryRetryResult,
  ResourceTelemetrySnapshot,
} from "./resourceTelemetry.ts";
import {
  UsageLimitSourceError,
  ProviderConsumeResetCreditInput,
  ProviderConsumeResetCreditResult,
} from "./providerUsageLimits.ts";
import { UsagePricing, UsageReadError, UsageSummary, UsageSummaryInput } from "./usage.ts";
import {
  StorageCleanupReport,
  DatabaseReclaimError,
  DatabaseStorageStatus,
  ServerSettings,
  ServerSettingsError,
  ServerSettingsUpdateResult,
  ClientServerSettingsPatch,
  ListTextGeneratorModelsInput,
  ListTextGeneratorModelsResult,
  TextGeneratorError,
} from "./settings.ts";
import {
  WorkflowAnswerInput,
  WorkflowRequestError,
  WorkflowDefinitionChangeResult,
  WorkflowDefinitionDeleteInput,
  WorkflowDefinitionFiles,
  WorkflowDefinitionGetInput,
  WorkflowDefinitionSaveInput,
  WorkflowRunCancelInput,
  WorkflowRunDetail,
  WorkflowRunGetInput,
  WorkflowRunResumeInput,
  WorkflowRunsAbout,
  WorkflowRunsAboutInput,
  WorkflowCounts,
  WorkflowRunsUpdate,
  WorkflowRunsSubscribeInput,
} from "./workflow.ts";
import {
  ScheduledTaskDeleteInput,
  ScheduledTaskDeleteResult,
  ScheduledTaskError,
  ScheduledTaskListInput,
  ScheduledTaskListResult,
  ScheduledTaskRunNowInput,
  ScheduledTaskRotateWebhookTokenInput,
  ScheduledTaskListWebhookDeliveriesInput,
  ScheduledTaskListWebhookDeliveriesResult,
  ScheduledTaskGetWebhookDeliveryInput,
  ScheduledTaskGetWebhookDeliveryResult,
  ScheduledTaskRunNowResult,
  ScheduledTaskSetEnabledInput,
  ScheduledTaskUpsertInput,
  ScheduledTaskMutationResult,
} from "./scheduledTask.ts";
import {
  OpenBotBot,
  OpenBotGenerateProfileInput,
  OpenBotProfileDraft,
  OpenBotBotCreateInput,
  OpenBotBotError,
  OpenBotBotList,
  OpenBotBotMemories,
  OpenBotSkills,
  OpenBotGithubSkills,
  OpenBotSkillChange,
  OpenBotSkillRef,
  OpenBotSkillText,
  OpenBotBotMemoryInput,
  OpenBotChatRef,
  OpenBotUnreadChange,
  OpenBotUnreadMarker,
  OpenBotConversationSearchInput,
  OpenBotConversationSearchResult,
  OpenBotMessageChange,
  OpenBotMessageState,
  OpenBotBotPurgeInput,
  OpenBotBotPurgeResult,
  OpenBotBotRef,
  OpenBotBotUpdateInput,
  OpenBotNotificationLevel,
  OpenBotInstructions,
  OpenBotVoiceInput,
  OpenBotVoiceEvent,
  OpenBotInstructionsSaveInput,
} from "./openbot.ts";
import {
  OpenBotChannel,
  OpenBotChannelError,
  OpenBotChannelList,
  OpenBotSidebarAction,
  OpenBotRoutineCalendar,
  OpenBotRoutineCalendarInput,
  OpenBotRoutineFeed,
  OpenBotRoutineFeedAction,
  OpenBotRoutineAutomationInput,
  OpenBotWebhooks,
  OpenBotWebhookInput,
  OpenBotWebhookResult,
  OpenBotSharedTable,
  OpenBotDeleteSharedTable,
  OpenBotDashboard,
  OpenBotDashboardAction,
  OpenBotSidebarLayout,
  OpenBotSidebarPins,
  OpenBotSidebarPinChange,
  OpenBotChannelMessageMarkInput,
  OpenBotChannelMessageMarks,
  OpenBotChannelMessageRef,
  OpenBotChannelOlderInput,
  OpenBotChannelPage,
  OpenBotChannelReadInput,
  OpenBotChannelRef,
  OpenBotChannelSaveInput,
  OpenBotChannelSendInput,
  OpenBotChannelTaskInput,
  OpenBotChannelRetryInput,
  OpenBotChannelContextInput,
  OpenBotChannelImageInput,
  OpenBotChannelMemories,
  OpenBotChannelMemoryInput,
  OpenBotChannelFolderList,
  OpenBotChannelFolderInput,
  OpenBotFolderTarget,
  OpenBotChannelFolderChange,
  OpenBotRoutineTarget,
  OpenBotChannelRoutineList,
  OpenBotChannelRoutineInput,
  OpenBotChannelRoutineRunsInput,
  OpenBotChannelRoutineRuns,
} from "./openbotChannels.ts";
import {
  OpenBotWorkflows,
  OpenBotWorkflowDetail,
  OpenBotWorkflowRef,
  OpenBotWorkflowRuns,
  OpenBotWorkflowAction,
  OpenBotWorkflowResult,
} from "./openbotWorkflows.ts";
import { OpenBotVaultAction, OpenBotVaultResult, OpenBotVaultSnapshot } from "./openbotVault.ts";
import { OpenBotCrmAction, OpenBotCrmResult, OpenBotCrmSnapshot } from "./openbotCrm.ts";
import {
  OpenBotGitHubAction,
  OpenBotGitHubSnapshot,
  OpenBotMessagingAction,
  OpenBotMessagingResult,
  OpenBotMessagingSnapshot,
} from "./openbotIntegrations.ts";
import { OpenBotEmailAction, OpenBotEmailResult, OpenBotEmailSnapshot } from "./openbotEmail.ts";
import { OpenBotTransferAction, OpenBotTransferResult } from "./openbotTransfer.ts";
import {
  OpenBotComputerUseAction,
  OpenBotComputerUseResult,
  OpenBotComputerUseSnapshot,
} from "./openbotComputerUse.ts";
import { AgentSkillsAction, AgentSkillsError, AgentSkillsResult } from "./agentSkills.ts";
import {
  OpenBotComputerActivityInput,
  OpenBotComputerActivityReport,
  OpenBotExtensionsAction,
  OpenBotExtensionsResult,
  OpenBotExtensionsSnapshot,
} from "./openbotExtensions.ts";
import { OpenBotWrappedSummary, OpenBotWrappedSummaryInput } from "./openbotWrapped.ts";
import {
  OpenBotAgentAnalytics,
  OpenBotAgentAnalyticsInput,
  OpenBotHostAnalytics,
  OpenBotHostAnalyticsInput,
  OpenBotMemberMessageStats,
  OpenBotMemberMessageStatsInput,
} from "./openbotAnalytics.ts";
import {
  OpenBotDashboardPageAction,
  OpenBotDashboardPageList,
  OpenBotDashboardPageResult,
} from "./openbotDashboardPages.ts";
import {
  OpenBotCustomWidgetAction,
  OpenBotCustomWidgetResult,
  OpenBotCustomWidgetsSnapshot,
} from "./openbotWidgets.ts";
import {
  OpenBotAgentExtrasAction,
  OpenBotAgentExtrasResult,
  OpenBotAgentExtrasSnapshot,
} from "./openbotAgentExtras.ts";
import { OpenBotAskUiAction, OpenBotAskUiResult, OpenBotAskUiSnapshot } from "./openbotAskUi.ts";
import {
  OpenBotAgentTaskAction,
  OpenBotAgentTaskResult,
  OpenBotAgentTasksSnapshot,
} from "./openbotAgentTasks.ts";
import {
  OpenBotMcpAccessAction,
  OpenBotMcpAccessResult,
  OpenBotMcpAccessState,
} from "./openbotMcpAccess.ts";
import {
  OpenBotClientComputerAction,
  OpenBotClientComputerResult,
  OpenBotClientComputerSnapshot,
} from "./openbotClientComputer.ts";
import {
  OpenBotRoutineResultAction,
  OpenBotRoutineResultResult,
  OpenBotRoutineResultsSnapshot,
} from "./openbotRoutineResults.ts";
import {
  OpenBotRoutineFlowAction,
  OpenBotRoutineFlowCanvas,
  OpenBotRoutineFlowResult,
  OpenBotRoutineFlowsInput,
} from "./openbotRoutineFlows.ts";
import {
  OpenBotLibraryAction,
  OpenBotLibraryResult,
  OpenBotLibrarySnapshot,
} from "./openbotLibrary.ts";
import {
  OpenBotAdminPoliciesAction,
  OpenBotAdminPoliciesResult,
  OpenBotAdminPoliciesSnapshot,
} from "./openbotAdminPolicies.ts";
import {
  OpenBotBrowserProfilesAction,
  OpenBotBrowserProfilesResult,
  OpenBotBrowserProfilesSnapshot,
} from "./openbotBrowserProfiles.ts";
import {
  OpenBotGoogleAppsAction,
  OpenBotGoogleAppsResult,
  OpenBotGoogleAppsSnapshot,
} from "./openbotGoogleApps.ts";
import {
  OpenBotFollowUpsAction,
  OpenBotFollowUpsResult,
  OpenBotFollowUpsSnapshot,
} from "./openbotFollowUps.ts";
import {
  OpenBotOutlookAction,
  OpenBotOutlookResult,
  OpenBotOutlookSnapshot,
} from "./openbotOutlook.ts";
import {
  OpenBotArchivedThreadsAction,
  OpenBotArchivedThreadsResult,
  OpenBotArchivedThreadsSnapshot,
} from "./openbotArchivedThreads.ts";
import { OpenBotSpreadsheetAction, OpenBotSpreadsheetResult } from "./openbotSpreadsheet.ts";
import { OpenBotMeetAction, OpenBotMeetResult, OpenBotMeetSnapshot } from "./openbotMeet.ts";
import {
  OpenBotClientBrowserAction,
  OpenBotClientBrowserResult,
  OpenBotClientBrowserSnapshot,
} from "./openbotClientBrowser.ts";
import {
  OpenBotMobileBridgeAction,
  OpenBotMobileBridgeResult,
  OpenBotMobileBridgeSnapshot,
} from "./openbotMobileBridge.ts";
import {
  OpenBotAccessAction,
  OpenBotAccessResult,
  OpenBotAccessSnapshot,
  OpenBotAttentionAction,
  OpenBotAttentionResult,
  OpenBotAttentionSnapshot,
  OpenBotNotificationRulesAction,
  OpenBotNotificationRulesResult,
  OpenBotNotificationRulesSnapshot,
  OpenBotApprovalAutomationAction,
  OpenBotApprovalAutomationResult,
  OpenBotApprovalAutomationSnapshot,
  OpenBotContextAction,
  OpenBotContextResult,
  OpenBotQueueAction,
  OpenBotQueueResult,
  OpenBotSideQuestionInput,
  OpenBotSideQuestionResult,
} from "./openbotRuntime.ts";
import {
  RemoteDesktopAction,
  RemoteDesktopActionResult,
  RemoteDesktopError,
  RemoteDesktopSnapshot,
} from "./remoteDesktop.ts";
import {
  DeviceManagementAction,
  DeviceManagementError,
  DeviceManagementSnapshot,
} from "./deviceManagement.ts";
import {
  HomeWidgetApplyEditsInput,
  HomeWidgetApplyEditsResult,
  HomeWidgetDeleteInput,
  HomeWidgetDeleteResult,
  HomeWidgetError,
  HomeWidgetListInput,
  HomeWidgetListResult,
} from "./homeWidget.ts";
import {
  SecretRequestAnswerInput,
  SecretRequestError,
  SecretStorePastedInput,
  SecretStorePastedResult,
} from "./secretRequest.ts";
import { AgentFeedbackAnswerInput, AgentFeedbackRequestError } from "./agentFeedback.ts";
import {
  ProjectCloneActionInput,
  ProjectCloneActionResult,
  ProjectCloneListEvent,
  ProjectCloneStartInput,
  ProjectCloneStartResult,
  ProjectCloneSubscribeInput,
} from "./projectClone.ts";
import {
  SourceControlCloneRepositoryInput,
  SourceControlCloneRepositoryResult,
  SourceControlDiscoveryResult,
  SourceControlPublishHostInput,
  SourceControlPublishHostResult,
  SourceControlPublishRepositoryInput,
  SourceControlPublishRepositoryResult,
  SourceControlRepositoryError,
  SourceControlRepositoryInfo,
  SourceControlRepositoryLookupInput,
  SourceControlAppAccess,
  SourceControlAppAccessInput,
  SourceControlStarredInput,
  SourceControlSignInError,
  SourceControlSignInInput,
  SourceControlSignInPrompt,
  SourceControlSignInResult,
} from "./sourceControl.ts";
import { VcsError } from "./vcs.ts";
import { Project, ProjectMutation, ProjectMutationError } from "./project.ts";

export const WS_METHODS = {
  projectsListEntries: "projects.listEntries",
  projectsListIgnoredFiles: "projects.listIgnoredFiles",
  projectsReadFile: "projects.readFile",
  projectsSearchContents: "projects.searchContents",
  projectsSearchEntries: "projects.searchEntries",
  projectsWriteFile: "projects.writeFile",
  projectsMutate: "projects.mutate",
  projectsEnsureScratch: "projects.ensureScratch",
  projectsCreateNew: "projects.createNew",
  projectsCreateFromThread: "projects.createFromThread",
  threadsMoveWorkspace: "threads.moveWorkspace",

  shellOpenInEditor: "shell.openInEditor",

  filesystemBrowse: "filesystem.browse",
  workspaceListFolders: "workspace.listFolders",
  workspaceScanFolders: "workspace.scanFolders",
  workspaceTaskFolder: "workspace.taskFolder",
  workspaceAddTaskFolderRepository: "workspace.addTaskFolderRepository",
  workspaceLayoutCommands: "workspace.layoutCommands",
  workspaceApproveLayoutCommands: "workspace.approveLayoutCommands",
  filesystemGetMetadata: "filesystem.getMetadata",
  agentSessionsScan: "agentSessions.scan",
  agentSessionsImport: "agentSessions.import",
  assetsCreateUrl: "assets.createUrl",
  assetsPersistChatAttachments: "assets.persistChatAttachments",
  attachmentsCreateUploadUrl: "attachments.createUploadUrl",
  attachmentsDelete: "attachments.delete",

  mcpAppsCallTool: "mcpApps.callTool",
  mcpAppsToolInfo: "mcpApps.toolInfo",
  mcpAppsReadResource: "mcpApps.readResource",
  mcpAppsUpdateModelContext: "mcpApps.updateModelContext",

  providerUploadFeedback: "provider.uploadFeedback",
  providerMcpSignInStart: "provider.mcpSignIn.start",
  mcpGatewayServers: "mcpGateway.servers",
  mcpServerIcons: "mcpGateway.serverIcons",
  mcpGatewaySignInStart: "mcpGateway.signIn.start",
  mcpGatewaySignInComplete: "mcpGateway.signIn.complete",
  mcpGatewaySignOut: "mcpGateway.signOut",
  providerMcpSignInComplete: "provider.mcpSignIn.complete",
  providerAuthStart: "provider.auth.start",
  providerConsumeResetCredit: "provider.consumeResetCredit",
  providerAuthComplete: "provider.auth.complete",
  chatGptReconnectProfile: "provider.chatgpt.reconnect-profile",
  chatGptImportProfile: "provider.chatgpt.import-profile",
  chatGptHandoffSubscribe: "provider.chatgpt.handoff.subscribe",
  providerAuthRespond: "provider.auth.respond",
  providerAuthCancel: "provider.auth.cancel",
  providerAuthRemoveMethod: "provider.auth.removeMethod",
  providerAuthLogout: "provider.auth.logout",
  providerAuthSubscribe: "provider.auth.subscribe",
  providerInstallStart: "provider.install.start",
  providerInstallCancel: "provider.install.cancel",
  providerInstallSubscribe: "provider.install.subscribe",
  providerInstallRemove: "provider.install.remove",

  vcsPull: "vcs.pull",
  vcsRefreshStatus: "vcs.refreshStatus",
  vcsListRefs: "vcs.listRefs",
  vcsCreateWorktree: "vcs.createWorktree",
  vcsRemoveWorktree: "vcs.removeWorktree",
  vcsCreateRef: "vcs.createRef",
  vcsSwitchRef: "vcs.switchRef",
  vcsInit: "vcs.init",

  gitRunStackedAction: "git.runStackedAction",
  gitResolvePullRequest: "git.resolvePullRequest",
  gitPreparePullRequestThread: "git.preparePullRequestThread",

  reviewGetBranchCommits: "review.getBranchCommits",
  reviewGetDiffPreview: "review.getDiffPreview",
  reviewGetDiffFileContents: "review.getDiffFileContents",

  terminalOpen: "terminal.open",
  terminalAttach: "terminal.attach",
  terminalObserve: "terminal.observe",
  terminalWrite: "terminal.write",
  terminalResize: "terminal.resize",
  terminalClear: "terminal.clear",
  terminalClose: "terminal.close",

  previewOpen: "preview.open",
  previewResize: "preview.resize",
  previewAdjust: "preview.adjust",
  previewClose: "preview.close",
  previewRespondToTakeover: "preview.respondToTakeover",
  subscribePreviewTakeovers: "subscribePreviewTakeovers",
  previewList: "preview.list",
  previewClearProfile: "preview.clearProfile",
  previewReportProfiles: "preview.reportProfiles",
  previewReportStatus: "preview.reportStatus",
  previewStopLocalServer: "preview.stopLocalServer",

  deviceConfigure: "device.configure",
  deviceList: "device.list",
  deviceTestHost: "device.testHost",
  deviceEasAccount: "device.easAccount",
  deviceSimlockIdentity: "device.simlockIdentity",
  deviceOpen: "device.open",
  deviceClose: "device.close",
  deviceShutdown: "device.shutdown",
  deviceDetail: "device.detail",
  deviceAction: "device.action",

  serverProbe: "server.probe",
  serverGetConfig: "server.getConfig",
  serverGetNpmRelease: "server.getNpmRelease",
  serverRefreshProviders: "server.refreshProviders",
  toolsList: "tools.list",
  toolsAgentMcpServers: "tools.agentMcpServers",
  serverGetProviderRuntimeModeLimits: "server.getProviderRuntimeModeLimits",
  serverUpdateProvider: "server.updateProvider",
  serverUpdateServer: "server.updateServer",
  serverUpdateServerWithProgress: "server.updateServerWithProgress",
  serverCommitDesktopUpdate: "server.commitDesktopUpdate",
  serverUpsertKeybinding: "server.upsertKeybinding",
  serverRemoveKeybinding: "server.removeKeybinding",
  serverRunStorageCleanup: "server.runStorageCleanup",
  serverGetStorageCleanupReport: "server.getStorageCleanupReport",
  serverGetDatabaseStorage: "server.getDatabaseStorage",
  serverReclaimDatabaseSpace: "server.reclaimDatabaseSpace",
  serverGetT3ImportStatus: "server.getT3ImportStatus",
  serverImportFromT3: "server.importFromT3",
  serverDismissT3Import: "server.dismissT3Import",
  peerLinksList: "peerLinks.list",
  peerLinksNames: "peerLinks.names",
  threadHandoffOptions: "threadHandoff.options",
  threadHandoffStart: "threadHandoff.start",
  threadHandoffCancel: "threadHandoff.cancel",
  threadHandoffAdopt: "threadHandoff.adopt",
  peerLinksLink: "peerLinks.link",
  peerLinksUnlink: "peerLinks.unlink",
  peerLinksAnswerRequest: "peerLinks.answerRequest",
  peerLinksSubscribeThread: "peerLinks.subscribeThread",
  peerLinksThreadHistoryPage: "peerLinks.threadHistoryPage",
  peerLinksThreadItem: "peerLinks.threadItem",
  peerLinksPairClient: "peerLinks.pairClient",
  peerLinksPairLink: "peerLinks.pairLink",
  serverGetSettings: "server.getSettings",
  serverUpdateSettings: "server.updateSettings",
  serverDiscoverSourceControl: "server.discoverSourceControl",
  serverCheckSecretSource: "server.checkSecretSource",
  serverSearchAcpRegistry: "server.searchAcpRegistry",
  serverPrepareAcpRegistryAgent: "server.prepareAcpRegistryAgent",
  serverUninstallAcpRegistryManagedBinary: "server.uninstallAcpRegistryManagedBinary",
  serverAcceptAcpRegistryUrlAuth: "server.acceptAcpRegistryUrlAuth",
  serverListAcpRegistrySessions: "server.listAcpRegistrySessions",
  serverImportAcpRegistrySession: "server.importAcpRegistrySession",
  serverDeleteAcpRegistrySession: "server.deleteAcpRegistrySession",
  serverListAcpRegistryProviders: "server.listAcpRegistryProviders",
  serverSetAcpRegistryProvider: "server.setAcpRegistryProvider",
  serverDisableAcpRegistryProvider: "server.disableAcpRegistryProvider",
  serverLogoutAcpRegistry: "server.logoutAcpRegistry",
  serverGetTraceDiagnostics: "server.getTraceDiagnostics",
  serverGetProcessDiagnostics: "server.getProcessDiagnostics",
  serverGetHostResources: "server.getHostResources",
  serverGetProcessResourceHistory: "server.getProcessResourceHistory",
  serverGetResourceTelemetryHistory: "server.getResourceTelemetryHistory",
  serverRetryResourceTelemetry: "server.retryResourceTelemetry",
  serverCheckOtlpEndpoint: "server.checkOtlpEndpoint",
  serverSetTelemetryTier: "server.setTelemetryTier",
  serverReportClientError: "server.reportClientError",
  serverListTextGeneratorModels: "server.listTextGeneratorModels",
  serverPrepareTriage: "server.prepareTriage",
  serverSignalProcess: "server.signalProcess",
  serverReportClientActivity: "server.reportClientActivity",
  serverGetUsageSummary: "server.getUsageSummary",
  serverRefreshUsageRates: "server.refreshUsageRates",

  workflowsSubscribe: "workflows.subscribe",
  workflowsCounts: "workflows.counts",
  workflowsGet: "workflows.get",
  workflowsAbout: "workflows.about",
  workflowsAnswer: "workflows.answer",
  workflowsResume: "workflows.resume",
  workflowsCancel: "workflows.cancel",
  workflowsGetDefinition: "workflows.getDefinition",
  workflowsSaveDefinition: "workflows.saveDefinition",
  workflowsDeleteDefinition: "workflows.deleteDefinition",

  scheduledTasksSubscribe: "scheduledTasks.subscribe",
  homeWidgetsSubscribe: "homeWidgets.subscribe",
  homeWidgetsDelete: "homeWidgets.delete",
  homeWidgetsApplyEdits: "homeWidgets.applyEdits",
  scheduledTasksUpsert: "scheduledTasks.upsert",
  scheduledTasksSetEnabled: "scheduledTasks.setEnabled",
  scheduledTasksDelete: "scheduledTasks.delete",
  scheduledTasksRunNow: "scheduledTasks.runNow",
  scheduledTasksRotateWebhookToken: "scheduledTasks.rotateWebhookToken",
  openbotVoiceLive: "openbot.voice.live",
  openbotBotsSubscribe: "openbot.bots.subscribe",
  openbotGenerateProfile: "openbot.bots.generateProfile",
  openbotBotsCreate: "openbot.bots.create",
  openbotBotsUpdate: "openbot.bots.update",
  openbotBotsRemove: "openbot.bots.remove",
  openbotBotsPurge: "openbot.bots.purge",
  openbotBotsRestore: "openbot.bots.restore",
  openbotBotsSetMuted: "openbot.bots.setMuted",
  openbotBotsSetHidden: "openbot.bots.setHidden",
  openbotBotsReadInstructions: "openbot.bots.readInstructions",
  openbotBotsSaveInstructions: "openbot.bots.saveInstructions",
  openbotImport: "openbot.import",
  openbotMarketplace: "openbot.marketplace",
  openbotGithubSkills: "openbot.bots.githubSkills",
  openbotReadSkill: "openbot.bots.readSkill",
  openbotSkills: "openbot.bots.skills",
  openbotSkillChange: "openbot.bots.skillChange",
  openbotBotsMemories: "openbot.bots.memories",
  openbotBotsMemory: "openbot.bots.memory",
  openbotMessageState: "openbot.bots.messageState",
  openbotMessageChange: "openbot.bots.messageChange",
  openbotUnread: "openbot.conversation.unread",
  openbotUnreadChange: "openbot.conversation.unread.change",
  openbotRoutineCalendar: "openbot.routineCalendar",
  openbotWorkflows: "openbot.workflows",
  openbotWorkflowDetail: "openbot.workflows.detail",
  openbotWorkflowRuns: "openbot.workflows.runs",
  openbotWorkflowAction: "openbot.workflows.action",
  openbotVault: "openbot.vault",
  openbotVaultAction: "openbot.vault.action",
  openbotCrm: "openbot.crm",
  openbotCrmAction: "openbot.crm.action",
  openbotGitHub: "openbot.github",
  openbotGitHubAction: "openbot.github.action",
  openbotMessaging: "openbot.messaging",
  openbotMessagingAction: "openbot.messaging.action",
  openbotEmail: "openbot.email",
  openbotEmailAction: "openbot.email.action",
  openbotTransfer: "openbot.transfer",
  openbotComputerUse: "openbot.computerUse",
  openbotComputerUseAction: "openbot.computerUse.action",
  openbotComputerActivity: "openbot.computerActivity",
  openbotWrappedSummary: "openbot.wrapped.summary",
  openbotAgentAnalytics: "openbot.analytics.agent",
  openbotHostAnalytics: "openbot.analytics.host",
  openbotMemberMessageStats: "openbot.analytics.memberMessageStats",
  openbotExtensions: "openbot.extensions",
  openbotExtensionsAction: "openbot.extensions.action",
  openbotDashboardPages: "openbot.dashboardPages",
  openbotDashboardPagesAction: "openbot.dashboardPages.action",
  openbotWidgets: "openbot.widgets",
  openbotWidgetsAction: "openbot.widgets.action",
  openbotAgentExtras: "openbot.agentExtras",
  openbotAgentExtrasAction: "openbot.agentExtras.action",
  openbotAskUi: "openbot.askUi",
  openbotAskUiAction: "openbot.askUi.action",
  openbotAgentTasks: "openbot.agentTasks",
  openbotAgentTaskAction: "openbot.agentTasks.action",
  openbotConversationSearch: "openbot.conversationSearch",
  openbotMcpAccess: "openbot.mcpAccess",
  openbotMcpAccessAction: "openbot.mcpAccess.action",
  openbotClientComputer: "openbot.clientComputer",
  openbotClientComputerAction: "openbot.clientComputer.action",
  openbotRoutineResults: "openbot.routineResults",
  openbotRoutineResultsAction: "openbot.routineResults.action",
  openbotRoutineFlows: "openbot.routineFlows",
  openbotRoutineFlowsAction: "openbot.routineFlows.action",
  openbotLibrary: "openbot.library.snapshot",
  openbotLibraryAction: "openbot.library.action",
  openbotAdminPolicies: "openbot.adminPolicies.snapshot",
  openbotAdminPoliciesAction: "openbot.adminPolicies.action",
  openbotBrowserProfiles: "openbot.browserProfiles.snapshot",
  openbotBrowserProfilesAction: "openbot.browserProfiles.action",
  openbotGoogleApps: "openbot.googleApps",
  openbotGoogleAppsAction: "openbot.googleApps.action",
  openbotSideQuestion: "openbot.sideQuestion",
  openbotQueueAction: "openbot.queue.action",
  openbotApprovalAutomation: "openbot.approvalAutomation",
  openbotApprovalAutomationAction: "openbot.approvalAutomation.action",
  openbotContextAction: "openbot.context.action",
  openbotAccess: "openbot.access",
  openbotAccessAction: "openbot.access.action",
  openbotNotificationRules: "openbot.notificationRules",
  openbotNotificationRulesAction: "openbot.notificationRules.action",
  openbotAttention: "openbot.attention",
  openbotAttentionAction: "openbot.attention.action",
  openbotClientBrowser: "openbot.clientBrowser",
  openbotClientBrowserAction: "openbot.clientBrowser.action",
  openbotMobileBridge: "openbot.mobileBridge",
  openbotMobileBridgeAction: "openbot.mobileBridge.action",
  openbotFollowUps: "openbot.followUps",
  openbotFollowUpsAction: "openbot.followUps.action",
  openbotOutlook: "openbot.outlook",
  openbotOutlookAction: "openbot.outlook.action",
  openbotArchivedThreads: "openbot.archivedThreads",
  openbotArchivedThreadsAction: "openbot.archivedThreads.action",
  openbotSpreadsheetAction: "openbot.spreadsheet.action",
  openbotMeet: "openbot.meet",
  openbotMeetAction: "openbot.meet.action",
  remoteDesktopSnapshot: "remoteDesktop.snapshot",
  remoteDesktopAction: "remoteDesktop.action",
  deviceManagementSnapshot: "deviceManagement.snapshot",
  deviceManagementAction: "deviceManagement.action",
  agentSkillsAction: "agentSkills.action",
  openbotWebhooks: "openbot.webhooks",
  openbotWebhookChange: "openbot.webhooks.change",
  openbotRoutineFeed: "openbot.routineFeed",
  openbotRoutineFeedChange: "openbot.routineFeed.change",
  openbotRoutineAutomation: "openbot.routines.automation",
  openbotSharedTables: "openbot.sharedTables",
  openbotDeleteSharedTable: "openbot.sharedTables.delete",
  openbotDashboard: "openbot.dashboard",
  openbotDashboardChange: "openbot.dashboard.change",
  openbotSidebarLayout: "openbot.sidebar.layout",
  openbotSidebarChange: "openbot.sidebar.change",
  openbotSidebarPins: "openbot.sidebar.pins",
  openbotSidebarPinChange: "openbot.sidebar.pinChange",
  openbotChannelsSubscribe: "openbot.channels.subscribe",
  openbotChannelSubscribe: "openbot.channel.subscribe",
  openbotChannelOlder: "openbot.channel.older",
  openbotChannelSave: "openbot.channel.save",
  openbotChannelArchive: "openbot.channel.archive",
  openbotChannelRestore: "openbot.channel.restore",
  openbotChannelDelete: "openbot.channel.delete",
  openbotChannelSend: "openbot.channel.send",
  openbotChannelTask: "openbot.channel.task",
  openbotChannelRetry: "openbot.channel.retry",
  openbotChannelContext: "openbot.channel.context",
  openbotChannelImage: "openbot.channel.image",
  openbotChannelMemories: "openbot.channel.memories",
  openbotChannelMemory: "openbot.channel.memory",
  openbotChannelFolders: "openbot.channel.folders",
  openbotChannelFolder: "openbot.channel.folder",
  openbotChannelRoutines: "openbot.channel.routines",
  openbotChannelRoutine: "openbot.channel.routine",
  openbotChannelRoutineRuns: "openbot.channel.routineRuns",
  openbotChannelRead: "openbot.channel.read",
  openbotChannelMessageMarks: "openbot.channel.messageMarks",
  openbotChannelMessageMark: "openbot.channel.messageMark",
  openbotChannelDeleteMessage: "openbot.channel.deleteMessage",
  secretsAnswerRequest: "secrets.answerRequest",
  secretsStorePasted: "secrets.storePasted",
  agentFeedbackAnswerRequest: "agentFeedback.answerRequest",
  guestShareCreate: "guestShare.create",
  scheduledTasksListWebhookDeliveries: "scheduledTasks.listWebhookDeliveries",
  scheduledTasksGetWebhookDelivery: "scheduledTasks.getWebhookDelivery",

  cloudGetRelayClientStatus: "cloud.getRelayClientStatus",
  cloudInstallRelayClient: "cloud.installRelayClient",

  pullRequestsList: "pullRequests.list",
  pullRequestsListStats: "pullRequests.listStats",
  pullRequestsFilterOptions: "pullRequests.filterOptions",
  pullRequestsSummary: "pullRequests.summary",
  pullRequestsRouting: "pullRequests.routing",
  pullRequestsRoutingIdentity: "pullRequests.routingIdentity",
  pullRequestsStack: "pullRequests.stack",
  pullRequestsLinkedThreads: "pullRequests.linkedThreads",
  pullRequestsDetail: "pullRequests.detail",
  pullRequestsPreview: "pullRequests.preview",
  pullRequestsChecks: "pullRequests.checks",
  pullRequestsActivity: "pullRequests.activity",
  pullRequestsArtifacts: "pullRequests.artifacts",
  pullRequestsReviewGuide: "pullRequests.reviewGuide",
  pullRequestsGenerateReviewGuide: "pullRequests.generateReviewGuide",
  pullRequestsThreadComments: "pullRequests.threadComments",
  pullRequestsDiffFileContents: "pullRequests.diffFileContents",
  pullRequestsFilesViewed: "pullRequests.filesViewed",
  pullRequestsChangeBreakdown: "pullRequests.changeBreakdown",
  pullRequestsSetFilesViewed: "pullRequests.setFilesViewed",
  pullRequestsRunAction: "pullRequests.runAction",
  pullRequestsUpdate: "pullRequests.update",
  pullRequestsComment: "pullRequests.comment",
  pullRequestsUpdateComment: "pullRequests.updateComment",
  pullRequestsSubmitReview: "pullRequests.submitReview",
  pullRequestsReplyToThread: "pullRequests.replyToThread",
  pullRequestsSetThreadResolution: "pullRequests.setThreadResolution",
  pullRequestsSetReaction: "pullRequests.setReaction",
  pullRequestsInvalidate: "pullRequests.invalidate",
  pullRequestsReportState: "pullRequests.reportState",
  pullRequestsSubscribeRefreshes: "pullRequests.subscribeRefreshes",
  pullRequestsSubscribeLinkedThreadRefreshes: "pullRequests.subscribeLinkedThreadRefreshes",
  pullRequestsReviewerCandidates: "pullRequests.reviewerCandidates",
  pullRequestsRequestReviewers: "pullRequests.requestReviewers",
  pullRequestsLabelCandidates: "pullRequests.labelCandidates",
  pullRequestsSetLabels: "pullRequests.setLabels",

  // Issue tracking methods
  issuesList: "issues.list",
  issuesDetail: "issues.detail",
  issuesSummaries: "issues.summaries",
  issuesComments: "issues.comments",
  issuesTemplates: "issues.templates",
  issuesCandidates: "issues.candidates",
  issuesCreate: "issues.create",
  issuesComment: "issues.comment",
  issuesUpdate: "issues.update",
  issuesSetState: "issues.setState",
  issuesReact: "issues.react",
  issuesLinkedThreads: "issues.linkedThreads",
  issueTrackersList: "issueTrackers.list",
  issueTrackersConnect: "issueTrackers.connect",
  issueTrackersBindProject: "issueTrackers.bindProject",

  sourceControlLookupRepository: "sourceControl.lookupRepository",
  sourceControlCloneRepository: "sourceControl.cloneRepository",
  sourceControlPublishRepository: "sourceControl.publishRepository",
  sourceControlPublishHost: "sourceControl.publishHost",
  sourceControlSignInStart: "sourceControl.signInStart",
  sourceControlSignInWait: "sourceControl.signInWait",
  sourceControlSignInCancel: "sourceControl.signInCancel",
  sourceControlAppAccess: "sourceControl.appAccess",
  sourceControlStarred: "sourceControl.starred",
  sourceControlStar: "sourceControl.star",
  projectCloneStart: "projectClone.start",
  projectCloneCancel: "projectClone.cancel",
  projectCloneRetry: "projectClone.retry",
  subscribeProjectClones: "subscribeProjectClones",
  authSessionUpdateModelPolicy: "auth.sessionUpdateModelPolicy",
  sandboxHealth: "sandbox.health",
  sandboxList: "sandbox.list",
  sandboxCreate: "sandbox.create",
  sandboxRename: "sandbox.rename",
  sandboxStart: "sandbox.start",
  sandboxStop: "sandbox.stop",
  sandboxRestart: "sandbox.restart",
  sandboxRecreate: "sandbox.recreate",
  sandboxDelete: "sandbox.delete",
  sandboxResetWorkspaces: "sandbox.resetWorkspaces",
  sandboxSyncNow: "sandbox.syncNow",
  sandboxCreateCollaboratorGrant: "sandbox.createCollaboratorGrant",
  sandboxListCollaboratorSessions: "sandbox.listCollaboratorSessions",
  sandboxUpdateCollaboratorModelPolicy: "sandbox.updateCollaboratorModelPolicy",
  sandboxRevokeCollaboratorSession: "sandbox.revokeCollaboratorSession",
  sandboxRevokeShareLink: "sandbox.revokeShareLink",
  sandboxImportConversation: "sandbox.importConversation",

  subscribeVcsStatus: "subscribeVcsStatus",
  subscribeVcsBranch: "subscribeVcsBranch",
  vcsRefreshBranch: "vcs.refreshBranch",
  subscribeWorktreeSetup: "subscribeWorktreeSetup",
  worktreeSetupCancel: "worktreeSetup.cancel",
  subscribeTerminalMetadata: "subscribeTerminalMetadata",
  subscribePreviewEvents: "subscribePreviewEvents",
  subscribeHtmlPreviewTheme: "subscribeHtmlPreviewTheme",
  subscribeDiscoveredLocalServers: "subscribeDiscoveredLocalServers",
  subscribeDeviceState: "subscribeDeviceState",
  subscribeServerConfig: "subscribeServerConfig",
  subscribeServerLifecycle: "subscribeServerLifecycle",
  subscribeAuthAccess: "subscribeAuthAccess",
  subscribeResourceTelemetry: "subscribeResourceTelemetry",
} as const;

const WsServerUpsertKeybindingRpc = Rpc.make(WS_METHODS.serverUpsertKeybinding, {
  payload: ServerUpsertKeybindingInput,
  success: ServerUpsertKeybindingResult,
  error: Schema.Union([KeybindingsConfigError, EnvironmentAuthorizationError]),
});

const WsServerRemoveKeybindingRpc = Rpc.make(WS_METHODS.serverRemoveKeybinding, {
  payload: ServerRemoveKeybindingInput,
  success: ServerRemoveKeybindingResult,
  error: Schema.Union([KeybindingsConfigError, EnvironmentAuthorizationError]),
});

const WsServerProbeRpc = Rpc.make(WS_METHODS.serverProbe, {
  payload: Schema.Struct({}),
  success: Schema.Struct({
    serverTime: Schema.optionalKey(IsoDateTime),
  }),
  error: EnvironmentAuthorizationError,
});

const WsServerGetConfigRpc = Rpc.make(WS_METHODS.serverGetConfig, {
  payload: Schema.Struct({}),
  success: ServerConfig,
  error: Schema.Union([KeybindingsConfigError, ServerSettingsError, EnvironmentAuthorizationError]),
});

export const WsServerRefreshProvidersRpc = Rpc.make(WS_METHODS.serverRefreshProviders, {
  payload: Schema.Struct({
    instanceId: Schema.optional(ProviderInstanceId),
    cwd: Schema.optional(TrimmedNonEmptyString),
    fresh: Schema.optional(Schema.Boolean),
    /** Bypass model caches; explicit rediscovery may open sessions, background refreshes must not. */
    refreshModels: Schema.optional(Schema.Boolean),
    /**
     * A model picker opened: refetch a model manifest older than a few minutes and probe providers
     * only when it changed. The other fields are ignored and the config stream carries the result.
     */
    modelCatalogOnly: Schema.optional(Schema.Boolean),
    /**
     * Usage limits view refreshed: refresh usage limit sources and provider usage limits in
     * parallel without full provider health checks, PATH/maintenance lookups, or model discovery.
     * The config stream carries the result. Set `fresh` only for a user's refresh, so providers
     * that read limits at most once per interval, such as Antigravity, read again now.
     */
    limitsOnly: Schema.optional(Schema.Boolean),
    /** Read secret references again; unlocking a vault can prompt on the host, so only explicit user refreshes ask. */
    reloadSecrets: Schema.optional(Schema.Boolean),
    /**
     * Reply without snapshots, or with only the requested instance's cwd snapshot. Snapshots then
     * reach the client only through these replies, so another client's scan shows on its next
     * refresh, at most one TTL later.
     */
    workspaceSnapshotsOnDemand: Schema.optional(Schema.Boolean),
    /** As on `subscribeServerConfig`: add /usage-limits to the replied snapshot. */
    usageLimitsCommand: Schema.optional(Schema.Boolean),
    /** As on `subscribeServerConfig`: a failed cwd scan replies with the machine catalog as a pending snapshot. */
    providerCatalogsOnDemand: Schema.optional(Schema.Boolean),
    /**
     * Reply with no providers; the config stream carries the result. For callers that only wait
     * for the refresh. Ignored with `instanceId` and `cwd`, whose reply is the snapshot.
     */
    omitProviders: Schema.optional(Schema.Boolean),
    /**
     * With `providerCatalogsOnDemand`, a cwd reply also carries the machine slash command names
     * and skills with their `catalogDigest`. Sent by a client whose held lists are not current.
     */
    machineCatalog: Schema.optional(Schema.Boolean),
  }),
  success: ServerProviderUpdatedPayload,
  error: Schema.Union([EnvironmentAuthorizationError, ProviderSetupError]),
});

const WsServerGetProviderRuntimeModeLimitsRpc = Rpc.make(
  WS_METHODS.serverGetProviderRuntimeModeLimits,
  {
    payload: ProviderRuntimeModeLimitsInput,
    success: ProviderRuntimeModeLimitsResult,
    error: EnvironmentAuthorizationError,
  },
);

const WsServerUpdateProviderRpc = Rpc.make(WS_METHODS.serverUpdateProvider, {
  payload: ServerProviderUpdateInput,
  success: ServerProviderUpdatedPayload,
  error: Schema.Union([ServerProviderUpdateError, EnvironmentAuthorizationError]),
});

const ProviderSetupRpcError = Schema.Union([ProviderSetupError, EnvironmentAuthorizationError]);

const WsProviderConsumeResetCreditRpc = Rpc.make(WS_METHODS.providerConsumeResetCredit, {
  payload: ProviderConsumeResetCreditInput,
  success: ProviderConsumeResetCreditResult,
  error: Schema.Union([ProviderSetupError, UsageLimitSourceError, EnvironmentAuthorizationError]),
});

const WsProviderAuthStartRpc = Rpc.make(WS_METHODS.providerAuthStart, {
  payload: ProviderAuthStartInput,
  success: ProviderAuthState,
  error: ProviderSetupRpcError,
});

const WsProviderAuthRespondRpc = Rpc.make(WS_METHODS.providerAuthRespond, {
  payload: ProviderAuthRespondInput,
  success: ProviderAuthState,
  error: ProviderSetupRpcError,
});

const WsProviderAuthCompleteRpc = Rpc.make(WS_METHODS.providerAuthComplete, {
  payload: ProviderAuthCompleteInput,
  success: ProviderAuthState,
  error: ProviderSetupRpcError,
});

const WsChatGptReconnectProfileRpc = Rpc.make(WS_METHODS.chatGptReconnectProfile, {
  payload: ChatGptReconnectProfileInput,
  success: Schema.NullOr(ChatGptReconnectProfile),
  error: ProviderSetupRpcError,
});
const WsChatGptImportProfileRpc = Rpc.make(WS_METHODS.chatGptImportProfile, {
  payload: ChatGptImportProfileInput,
  success: ProviderAuthState,
  error: ProviderSetupRpcError,
});
const WsChatGptHandoffSubscribeRpc = Rpc.make(WS_METHODS.chatGptHandoffSubscribe, {
  payload: ChatGptHandoffInput,
  success: ChatGptHandoffState,
  error: ProviderSetupRpcError,
  stream: true,
});

const WsProviderAuthCancelRpc = Rpc.make(WS_METHODS.providerAuthCancel, {
  payload: ProviderAuthCancelInput,
  success: ProviderAuthState,
  error: ProviderSetupRpcError,
});

const WsProviderAuthRemoveMethodRpc = Rpc.make(WS_METHODS.providerAuthRemoveMethod, {
  payload: ProviderAuthRemoveMethodInput,
  success: ProviderAuthState,
  error: ProviderSetupRpcError,
});

const WsProviderAuthLogoutRpc = Rpc.make(WS_METHODS.providerAuthLogout, {
  payload: ProviderSetupInput,
  success: ProviderAuthState,
  error: ProviderSetupRpcError,
});

const WsProviderAuthSubscribeRpc = Rpc.make(WS_METHODS.providerAuthSubscribe, {
  payload: ProviderSetupInput,
  success: ProviderAuthState,
  error: ProviderSetupRpcError,
  stream: true,
});

const WsProviderInstallStartRpc = Rpc.make(WS_METHODS.providerInstallStart, {
  payload: ProviderSetupInput,
  success: ProviderInstallState,
  error: ProviderSetupRpcError,
});

const WsProviderInstallCancelRpc = Rpc.make(WS_METHODS.providerInstallCancel, {
  payload: ProviderInstallCancelInput,
  success: ProviderInstallState,
  error: ProviderSetupRpcError,
});

const WsProviderInstallSubscribeRpc = Rpc.make(WS_METHODS.providerInstallSubscribe, {
  payload: ProviderSetupInput,
  success: ProviderInstallState,
  error: ProviderSetupRpcError,
  stream: true,
});

const WsProviderInstallRemoveRpc = Rpc.make(WS_METHODS.providerInstallRemove, {
  payload: ProviderSetupInput,
  success: ProviderInstallState,
  error: ProviderSetupRpcError,
});

const WsServerGetNpmReleaseRpc = Rpc.make(WS_METHODS.serverGetNpmRelease, {
  payload: ServerNpmReleaseInput,
  success: Schema.NullOr(ServerNpmRelease),
  error: Schema.Union([ServerNpmReleaseError, EnvironmentAuthorizationError]),
});

const WsServerUpdateServerRpc = Rpc.make(WS_METHODS.serverUpdateServer, {
  payload: ServerSelfUpdateInput,
  success: ServerSelfUpdateResult,
  error: Schema.Union([ServerSelfUpdateError, EnvironmentAuthorizationError]),
});

const WsServerUpdateServerWithProgressRpc = Rpc.make(WS_METHODS.serverUpdateServerWithProgress, {
  payload: ServerSelfUpdateInput,
  success: ServerSelfUpdateProgressEvent,
  error: Schema.Union([ServerSelfUpdateError, EnvironmentAuthorizationError]),
  stream: true,
});

const WsServerCommitDesktopUpdateRpc = Rpc.make(WS_METHODS.serverCommitDesktopUpdate, {
  payload: DesktopUpdateCommitInput,
  success: ServerSelfUpdateResult,
  error: Schema.Union([ServerSelfUpdateError, EnvironmentAuthorizationError]),
});

const WsToolsListRpc = Rpc.make(WS_METHODS.toolsList, {
  payload: AgentToolsListInput,
  success: AgentToolsList,
  error: Schema.Union([AgentToolsListError, ServerSettingsError, EnvironmentAuthorizationError]),
});

/** Servers the environment's agents load from their own configs, ready to add to T3's list. */
const WsToolsAgentMcpServersRpc = Rpc.make(WS_METHODS.toolsAgentMcpServers, {
  payload: Schema.Struct({}),
  success: AgentMcpServers,
  error: EnvironmentAuthorizationError,
});

const WsServerRunStorageCleanupRpc = Rpc.make(WS_METHODS.serverRunStorageCleanup, {
  payload: Schema.Struct({}),
  success: StorageCleanupReport,
  error: Schema.Union([ServerSettingsError, EnvironmentAuthorizationError]),
});
const WsServerGetStorageCleanupReportRpc = Rpc.make(WS_METHODS.serverGetStorageCleanupReport, {
  payload: Schema.Struct({}),
  success: Schema.NullOr(StorageCleanupReport),
  stream: true,
  error: EnvironmentAuthorizationError,
});

const WsServerGetDatabaseStorageRpc = Rpc.make(WS_METHODS.serverGetDatabaseStorage, {
  payload: Schema.Struct({}),
  success: Schema.NullOr(DatabaseStorageStatus),
  stream: true,
  error: EnvironmentAuthorizationError,
});

const ThreadHandoffProjectChoice = Schema.Struct({
  id: Project.fields.id,
  title: Project.fields.title,
  workspaceRoot: Project.fields.workspaceRoot,
});
export type ThreadHandoffProjectChoice = typeof ThreadHandoffProjectChoice.Type;

const ThreadHandoffOption = Schema.Struct({
  environmentId: EnvironmentId,
  label: Schema.String,
  projectId: Schema.NullOr(ProjectId),
  reason: Schema.NullOr(Schema.String),
  projectSelectionRequired: Schema.optionalKey(Schema.Boolean),
  projectChoices: Schema.optionalKey(Schema.Array(ThreadHandoffProjectChoice)),
});
export type ThreadHandoffOption = typeof ThreadHandoffOption.Type;

const WsThreadHandoffOptionsRpc = Rpc.make(WS_METHODS.threadHandoffOptions, {
  payload: Schema.Struct({ threadId: ThreadId }),
  success: Schema.Struct({
    options: Schema.Array(ThreadHandoffOption),
    scratch: Schema.optionalKey(Schema.Boolean),
  }),
  error: Schema.Union([ThreadHandoffError, EnvironmentAuthorizationError]),
});

const WsThreadHandoffStartRpc = Rpc.make(WS_METHODS.threadHandoffStart, {
  payload: Schema.Struct({
    threadId: ThreadId,
    environmentId: EnvironmentId,
    projectId: Schema.optional(ProjectId),
    /** The agent's request this accepts, when the move answers one. */
    turnItemId: Schema.optional(TurnItemId),
  }),
  success: OrchestrationV2ThreadHandoff,
  error: Schema.Union([ThreadHandoffError, EnvironmentAuthorizationError]),
});

const WsThreadHandoffCancelRpc = Rpc.make(WS_METHODS.threadHandoffCancel, {
  /**
   * With `turnItemId` it declines that request; without, it cancels a move waiting on its turn
   * or clears a failed one. `handoffId` limits it to that move, so a stale dismiss can't end a
   * newer one.
   */
  payload: Schema.Struct({
    threadId: ThreadId,
    turnItemId: Schema.optional(TurnItemId),
    handoffId: Schema.optional(TrimmedNonEmptyString),
  }),
  success: Schema.Struct({}),
  error: Schema.Union([ThreadHandoffError, EnvironmentAuthorizationError]),
});

/** Makes a thread that was moved here over a limited link an ordinary thread of this environment. */
const WsThreadHandoffAdoptRpc = Rpc.make(WS_METHODS.threadHandoffAdopt, {
  payload: Schema.Struct({ threadId: ThreadId }),
  success: Schema.Struct({}),
  error: Schema.Union([ThreadHandoffError, EnvironmentAuthorizationError]),
});

const WsServerReclaimDatabaseSpaceRpc = Rpc.make(WS_METHODS.serverReclaimDatabaseSpace, {
  payload: Schema.Struct({}),
  error: Schema.Union([DatabaseReclaimError, EnvironmentAuthorizationError]),
});

const WsServerGetT3ImportStatusRpc = Rpc.make(WS_METHODS.serverGetT3ImportStatus, {
  payload: Schema.Struct({}),
  success: T3ImportStatus,
  error: EnvironmentAuthorizationError,
});

const WsServerImportFromT3Rpc = Rpc.make(WS_METHODS.serverImportFromT3, {
  payload: T3ImportInput,
  success: T3ImportResult,
  error: Schema.Union([T3ImportError, EnvironmentAuthorizationError]),
});

const WsServerDismissT3ImportRpc = Rpc.make(WS_METHODS.serverDismissT3Import, {
  payload: Schema.Struct({}),
  success: Schema.Struct({}),
  error: Schema.Union([T3ImportError, EnvironmentAuthorizationError]),
});

const WsPeerLinksListRpc = Rpc.make(WS_METHODS.peerLinksList, {
  payload: Schema.Struct({}),
  success: Schema.Struct({ links: Schema.Array(PeerLinkSummary) }),
  error: Schema.Union([PeerLinkError, EnvironmentAuthorizationError]),
});

/** The unexpired links' names, readable with thread read access. */
const WsPeerLinksNamesRpc = Rpc.make(WS_METHODS.peerLinksNames, {
  payload: Schema.Struct({}),
  success: Schema.Struct({ links: Schema.Array(PeerLinkName) }),
  error: Schema.Union([PeerLinkError, EnvironmentAuthorizationError]),
});

const WsPeerLinksLinkRpc = Rpc.make(WS_METHODS.peerLinksLink, {
  payload: PeerLinkCreateInput,
  success: PeerLink,
  error: Schema.Union([PeerLinkError, EnvironmentAuthorizationError]),
});

const WsPeerLinksUnlinkRpc = Rpc.make(WS_METHODS.peerLinksUnlink, {
  payload: PeerLinkRemoveInput,
  success: PeerLinkRemoveResult,
  error: Schema.Union([PeerLinkError, EnvironmentAuthorizationError]),
});

/** A linked environment's thread, as its own thread subscription streams it. */
const WsPeerLinksSubscribeThreadRpc = Rpc.make(WS_METHODS.peerLinksSubscribeThread, {
  payload: PeerLinkSubscribeThreadInput,
  success: OrchestrationV2RpcSchemas.subscribeThread.output,
  error: Schema.Union([PeerLinkThreadReadError, EnvironmentAuthorizationError]),
  stream: true,
});

const WsPeerLinksThreadHistoryPageRpc = Rpc.make(WS_METHODS.peerLinksThreadHistoryPage, {
  payload: PeerLinkThreadHistoryInput,
  success: OrchestrationV2ThreadHistoryPage,
  error: Schema.Union([PeerLinkThreadReadError, EnvironmentAuthorizationError]),
});

const WsPeerLinksThreadItemRpc = Rpc.make(WS_METHODS.peerLinksThreadItem, {
  payload: PeerLinkThreadItemInput,
  success: OrchestrationV2RpcSchemas.getTurnItem.output,
  error: Schema.Union([PeerLinkThreadReadError, EnvironmentAuthorizationError]),
});

const WsPeerLinksPairClientRpc = Rpc.make(WS_METHODS.peerLinksPairClient, {
  payload: PeerLinkClientPairingInput,
  success: PeerLinkClientPairingResult,
  error: Schema.Union([PeerLinkError, EnvironmentAuthorizationError]),
});

const WsPeerLinksPairLinkRpc = Rpc.make(WS_METHODS.peerLinksPairLink, {
  payload: PeerLinkLinkPairingInput,
  success: PeerLinkClientPairingResult,
  error: Schema.Union([PeerLinkError, EnvironmentAuthorizationError]),
});

const WsPeerLinksAnswerRequestRpc = Rpc.make(WS_METHODS.peerLinksAnswerRequest, {
  payload: PeerLinkRequestAnswerInput,
  error: Schema.Union([PeerLinkRequestError, EnvironmentAuthorizationError]),
});

// No in-tree caller; installed Swift TestFlight builds still request it.
const WsServerGetSettingsRpc = Rpc.make(WS_METHODS.serverGetSettings, {
  payload: Schema.Struct({}),
  success: ServerSettings,
  error: Schema.Union([ServerSettingsError, EnvironmentAuthorizationError]),
});

const WsServerUpdateSettingsRpc = Rpc.make(WS_METHODS.serverUpdateSettings, {
  payload: Schema.Struct({
    patch: ClientServerSettingsPatch,
    providerInstanceMutation: Schema.optionalKey(ProviderInstanceMutation),
    /** Opt-in: encode the reply as default-stripped sparse settings when `settingsDefaultsDigest` matches. */
    sparseResult: Schema.optionalKey(Schema.Boolean),
    /** Compiled digest of client default `ServerSettings`; mismatches fall back to full settings. */
    settingsDefaultsDigest: Schema.optionalKey(TrimmedNonEmptyString),
  }),
  success: ServerSettingsUpdateResult,
  error: Schema.Union([ServerSettingsError, EnvironmentAuthorizationError]),
});

const WsServerDiscoverSourceControlRpc = Rpc.make(WS_METHODS.serverDiscoverSourceControl, {
  payload: Schema.Struct({}),
  success: SourceControlDiscoveryResult,
  error: EnvironmentAuthorizationError,
});

const WsServerCheckSecretSourceRpc = Rpc.make(WS_METHODS.serverCheckSecretSource, {
  payload: Schema.Struct({ source: SecretReference }),
  success: SecretSourceCheckResult,
  error: EnvironmentAuthorizationError,
});

const WsServerSearchAcpRegistryRpc = Rpc.make(WS_METHODS.serverSearchAcpRegistry, {
  payload: AcpRegistrySearchInput,
  success: AcpRegistrySearchResult,
  error: Schema.Union([AcpRegistryOperationError, EnvironmentAuthorizationError]),
});

const WsServerPrepareAcpRegistryAgentRpc = Rpc.make(WS_METHODS.serverPrepareAcpRegistryAgent, {
  payload: AcpRegistryPrepareInput,
  success: AcpRegistryPrepareResult,
  error: Schema.Union([AcpRegistryOperationError, EnvironmentAuthorizationError]),
});

const WsServerUninstallAcpRegistryManagedBinaryRpc = Rpc.make(
  WS_METHODS.serverUninstallAcpRegistryManagedBinary,
  {
    payload: AcpRegistryManagedBinaryUninstallInput,
    success: AcpRegistryManagedBinaryUninstallResult,
    error: Schema.Union([AcpRegistryOperationError, EnvironmentAuthorizationError]),
  },
);

const WsServerAcceptAcpRegistryUrlAuthRpc = Rpc.make(WS_METHODS.serverAcceptAcpRegistryUrlAuth, {
  payload: AcpRegistryAcceptUrlAuthInput,
  success: AcpRegistryAcceptUrlAuthResult,
  error: EnvironmentAuthorizationError,
});

const WsServerListAcpRegistrySessionsRpc = Rpc.make(WS_METHODS.serverListAcpRegistrySessions, {
  payload: AcpRegistryListSessionsInput,
  success: AcpRegistryListSessionsResult,
  error: Schema.Union([AcpRegistryOperationError, EnvironmentAuthorizationError]),
});

const WsServerImportAcpRegistrySessionRpc = Rpc.make(WS_METHODS.serverImportAcpRegistrySession, {
  payload: AcpRegistryImportSessionInput,
  success: AcpRegistryImportSessionResult,
  error: Schema.Union([AcpRegistryOperationError, EnvironmentAuthorizationError]),
});

const WsServerDeleteAcpRegistrySessionRpc = Rpc.make(WS_METHODS.serverDeleteAcpRegistrySession, {
  payload: AcpRegistryDeleteSessionInput,
  success: AcpRegistryDeleteSessionResult,
  error: Schema.Union([AcpRegistryOperationError, EnvironmentAuthorizationError]),
});

const WsServerListAcpRegistryProvidersRpc = Rpc.make(WS_METHODS.serverListAcpRegistryProviders, {
  payload: AcpRegistryListProvidersInput,
  success: AcpRegistryListProvidersResult,
  error: Schema.Union([AcpRegistryOperationError, EnvironmentAuthorizationError]),
});

const WsServerSetAcpRegistryProviderRpc = Rpc.make(WS_METHODS.serverSetAcpRegistryProvider, {
  payload: AcpRegistrySetProviderInput,
  success: AcpRegistrySetProviderResult,
  error: Schema.Union([AcpRegistryOperationError, EnvironmentAuthorizationError]),
});

const WsServerDisableAcpRegistryProviderRpc = Rpc.make(
  WS_METHODS.serverDisableAcpRegistryProvider,
  {
    payload: AcpRegistryDisableProviderInput,
    success: AcpRegistryDisableProviderResult,
    error: Schema.Union([AcpRegistryOperationError, EnvironmentAuthorizationError]),
  },
);

const WsServerLogoutAcpRegistryRpc = Rpc.make(WS_METHODS.serverLogoutAcpRegistry, {
  payload: AcpRegistryLogoutInput,
  success: AcpRegistryLogoutResult,
  error: Schema.Union([AcpRegistryOperationError, EnvironmentAuthorizationError]),
});

const WsServerGetTraceDiagnosticsRpc = Rpc.make(WS_METHODS.serverGetTraceDiagnostics, {
  payload: Schema.Struct({}),
  success: ServerTraceDiagnosticsResult,
  error: EnvironmentAuthorizationError,
});

const WsServerGetProcessDiagnosticsRpc = Rpc.make(WS_METHODS.serverGetProcessDiagnostics, {
  payload: Schema.Struct({}),
  success: ServerProcessDiagnosticsResult,
  error: EnvironmentAuthorizationError,
});

const WsServerGetHostResourcesRpc = Rpc.make(WS_METHODS.serverGetHostResources, {
  payload: Schema.Struct({}),
  success: HostResourcesSnapshot,
  error: EnvironmentAuthorizationError,
});

const WsServerGetProcessResourceHistoryRpc = Rpc.make(WS_METHODS.serverGetProcessResourceHistory, {
  payload: ServerProcessResourceHistoryInput,
  success: ServerProcessResourceHistoryResult,
  error: EnvironmentAuthorizationError,
});

const WsServerGetResourceTelemetryHistoryRpc = Rpc.make(
  WS_METHODS.serverGetResourceTelemetryHistory,
  {
    payload: ResourceTelemetryHistoryInput,
    success: ResourceTelemetryHistory,
    error: EnvironmentAuthorizationError,
  },
);

const WsServerRetryResourceTelemetryRpc = Rpc.make(WS_METHODS.serverRetryResourceTelemetry, {
  payload: Schema.Struct({}),
  success: ResourceTelemetryRetryResult,
  error: EnvironmentAuthorizationError,
});

const WsServerCheckOtlpEndpointRpc = Rpc.make(WS_METHODS.serverCheckOtlpEndpoint, {
  payload: OtlpEndpointCheckInput,
  success: OtlpEndpointCheckResult,
  error: EnvironmentAuthorizationError,
});

const WsServerSetTelemetryTierRpc = Rpc.make(WS_METHODS.serverSetTelemetryTier, {
  payload: ServerSetTelemetryTierInput,
  success: ServerTelemetryStatus,
  error: Schema.Union([TelemetryLockedError, ServerSettingsError, EnvironmentAuthorizationError]),
});

/** Answers whether the report was queued; false below Full or when throttled. */
const WsServerReportClientErrorRpc = Rpc.make(WS_METHODS.serverReportClientError, {
  payload: ServerReportClientErrorInput,
  success: Schema.Boolean,
  error: EnvironmentAuthorizationError,
});

const WsServerListTextGeneratorModelsRpc = Rpc.make(WS_METHODS.serverListTextGeneratorModels, {
  payload: ListTextGeneratorModelsInput,
  success: ListTextGeneratorModelsResult,
  error: Schema.Union([TextGeneratorError, EnvironmentAuthorizationError]),
});

const WsServerPrepareTriageRpc = Rpc.make(WS_METHODS.serverPrepareTriage, {
  payload: ServerPrepareTriageInput,
  success: ServerPrepareTriageResult,
  error: Schema.Union([ServerPrepareTriageError, EnvironmentAuthorizationError]),
});

const WsServerGetUsageSummaryRpc = Rpc.make(WS_METHODS.serverGetUsageSummary, {
  payload: UsageSummaryInput,
  success: UsageSummary,
  error: Schema.Union([EnvironmentAuthorizationError, UsageReadError]),
});

const WsServerRefreshUsageRatesRpc = Rpc.make(WS_METHODS.serverRefreshUsageRates, {
  payload: Schema.Struct({}),
  success: UsagePricing,
  error: EnvironmentAuthorizationError,
});

const WsServerSignalProcessRpc = Rpc.make(WS_METHODS.serverSignalProcess, {
  payload: ServerSignalProcessInput,
  success: ServerSignalProcessResult,
  error: EnvironmentAuthorizationError,
});

const WsCloudGetRelayClientStatusRpc = Rpc.make(WS_METHODS.cloudGetRelayClientStatus, {
  payload: Schema.Struct({}),
  success: RelayClientStatusSchema,
  error: EnvironmentAuthorizationError,
});

const WsCloudInstallRelayClientRpc = Rpc.make(WS_METHODS.cloudInstallRelayClient, {
  payload: Schema.Struct({}),
  success: RelayClientInstallProgressEventSchema,
  error: Schema.Union([RelayClientInstallFailedError, EnvironmentAuthorizationError]),
  stream: true,
});

const WsServerReportClientActivityRpc = Rpc.make(WS_METHODS.serverReportClientActivity, {
  payload: ClientActivityReportInput,
  error: EnvironmentAuthorizationError,
});

const PullRequestRpcError = Schema.Union([
  PullRequestUnavailableError,
  PullRequestOperationError,
  EnvironmentAuthorizationError,
]);

const WsPullRequestsListRpc = Rpc.make(WS_METHODS.pullRequestsList, {
  payload: PullRequestListInput,
  success: PullRequestListResult,
  error: PullRequestRpcError,
});

// GitHub line counts cost 40-60% of the listing read; fetch separately so rows arrive first.
const WsPullRequestsListStatsRpc = Rpc.make(WS_METHODS.pullRequestsListStats, {
  payload: PullRequestListStatsInput,
  success: PullRequestListStatsResult,
  error: PullRequestRpcError,
});

const WsPullRequestsFilterOptionsRpc = Rpc.make(WS_METHODS.pullRequestsFilterOptions, {
  payload: PullRequestFilterOptionsInput,
  success: PullRequestFilterOptions,
  error: PullRequestRpcError,
});

const WsPullRequestsRoutingRpc = Rpc.make(WS_METHODS.pullRequestsRouting, {
  payload: PullRequestRef,
  success: PullRequestRoutingResult,
  error: PullRequestRpcError,
});

const WsPullRequestsRoutingIdentityRpc = Rpc.make(WS_METHODS.pullRequestsRoutingIdentity, {
  payload: PullRequestRoutingIdentityInput,
  success: PullRequestRoutingIdentityResult,
  error: PullRequestRpcError,
});

const WsPullRequestsSummaryRpc = Rpc.make(WS_METHODS.pullRequestsSummary, {
  payload: PullRequestRef,
  success: PullRequestSummary,
  error: PullRequestRpcError,
});

const WsPullRequestsStackRpc = Rpc.make(WS_METHODS.pullRequestsStack, {
  payload: PullRequestRef,
  success: Schema.NullOr(PullRequestStack),
  error: PullRequestRpcError,
});

const WsPullRequestsLinkedThreadsRpc = Rpc.make(WS_METHODS.pullRequestsLinkedThreads, {
  payload: PullRequestRef,
  success: PullRequestLinkedThreadsResult,
  error: PullRequestRpcError,
});

const WsPullRequestsDetailRpc = Rpc.make(WS_METHODS.pullRequestsDetail, {
  payload: PullRequestRef,
  success: PullRequestDetail,
  error: PullRequestRpcError,
});

const WsPullRequestsPreviewRpc = Rpc.make(WS_METHODS.pullRequestsPreview, {
  payload: PullRequestRef,
  success: PullRequestPreview,
  error: PullRequestRpcError,
});

const WsPullRequestsChecksRpc = Rpc.make(WS_METHODS.pullRequestsChecks, {
  payload: PullRequestRef,
  success: Schema.NullOr(PullRequestChecks),
  error: PullRequestRpcError,
});

const WsPullRequestsActivityRpc = Rpc.make(WS_METHODS.pullRequestsActivity, {
  payload: PullRequestRef,
  success: PullRequestActivity,
  error: PullRequestRpcError,
});

const WsPullRequestsArtifactsRpc = Rpc.make(WS_METHODS.pullRequestsArtifacts, {
  payload: PullRequestArtifactsInput,
  success: PullRequestArtifacts,
  error: PullRequestRpcError,
});

const WsPullRequestsReviewGuideRpc = Rpc.make(WS_METHODS.pullRequestsReviewGuide, {
  payload: PullRequestRef,
  success: PullRequestReviewGuideResult,
  error: PullRequestRpcError,
});

const WsPullRequestsGenerateReviewGuideRpc = Rpc.make(WS_METHODS.pullRequestsGenerateReviewGuide, {
  payload: PullRequestRef,
  success: PullRequestReviewGuideResult,
  error: PullRequestRpcError,
});

const WsPullRequestsThreadCommentsRpc = Rpc.make(WS_METHODS.pullRequestsThreadComments, {
  payload: PullRequestThreadCommentsInput,
  success: PullRequestThreadCommentsResult,
  error: PullRequestRpcError,
});

const WsPullRequestsDiffFileContentsRpc = Rpc.make(WS_METHODS.pullRequestsDiffFileContents, {
  payload: PullRequestDiffFileContentsInput,
  success: PullRequestDiffFileContentsResult,
  error: PullRequestRpcError,
});

const WsPullRequestsFilesViewedRpc = Rpc.make(WS_METHODS.pullRequestsFilesViewed, {
  payload: PullRequestRef,
  success: PullRequestFilesViewedResult,
  error: PullRequestRpcError,
});

const WsPullRequestsChangeBreakdownRpc = Rpc.make(WS_METHODS.pullRequestsChangeBreakdown, {
  payload: PullRequestRef,
  success: PullRequestChangeBreakdown,
  error: PullRequestRpcError,
});

const WsPullRequestsSetFilesViewedRpc = Rpc.make(WS_METHODS.pullRequestsSetFilesViewed, {
  payload: PullRequestSetFilesViewedInput,
  success: Schema.Void,
  error: PullRequestRpcError,
});

const WsPullRequestsRunActionRpc = Rpc.make(WS_METHODS.pullRequestsRunAction, {
  payload: PullRequestActionInput,
  // Undefined unless asked for with replyWithSummary, or when the host's reply lacked it.
  success: Schema.UndefinedOr(PullRequestSummary),
  error: PullRequestRpcError,
});

const WsPullRequestsUpdateRpc = Rpc.make(WS_METHODS.pullRequestsUpdate, {
  payload: PullRequestUpdateInput,
  success: Schema.Void,
  error: PullRequestRpcError,
});

const WsPullRequestsCommentRpc = Rpc.make(WS_METHODS.pullRequestsComment, {
  payload: PullRequestCommentInput,
  success: Schema.Void,
  error: PullRequestRpcError,
});

const WsPullRequestsUpdateCommentRpc = Rpc.make(WS_METHODS.pullRequestsUpdateComment, {
  payload: PullRequestCommentUpdateInput,
  success: Schema.Void,
  error: PullRequestRpcError,
});

const WsPullRequestsSubmitReviewRpc = Rpc.make(WS_METHODS.pullRequestsSubmitReview, {
  payload: PullRequestSubmitReviewInput,
  success: Schema.Void,
  error: PullRequestRpcError,
});

const WsPullRequestsReplyToThreadRpc = Rpc.make(WS_METHODS.pullRequestsReplyToThread, {
  payload: PullRequestThreadReplyInput,
  success: Schema.Void,
  error: PullRequestRpcError,
});

const WsPullRequestsSetThreadResolutionRpc = Rpc.make(WS_METHODS.pullRequestsSetThreadResolution, {
  payload: PullRequestThreadResolutionInput,
  success: Schema.Void,
  error: PullRequestRpcError,
});

const WsPullRequestsSetReactionRpc = Rpc.make(WS_METHODS.pullRequestsSetReaction, {
  payload: PullRequestReactionInput,
  success: Schema.Void,
  error: PullRequestRpcError,
});

const WsPullRequestsInvalidateRpc = Rpc.make(WS_METHODS.pullRequestsInvalidate, {
  payload: PullRequestInvalidateInput,
  success: Schema.Void,
  error: PullRequestRpcError,
});

const WsPullRequestsReportStateRpc = Rpc.make(WS_METHODS.pullRequestsReportState, {
  payload: PullRequestReportStateInput,
  success: Schema.Void,
  error: PullRequestRpcError,
});

const WsPullRequestsSubscribeRefreshesRpc = Rpc.make(WS_METHODS.pullRequestsSubscribeRefreshes, {
  payload: PullRequestSubscribeRefreshesInput,
  success: PullRequestRefreshSignal,
  error: EnvironmentAuthorizationError,
  stream: true,
});

// Separate from the refreshes above so linked-thread changes don't refetch forge-backed reads.
const WsPullRequestsSubscribeLinkedThreadRefreshesRpc = Rpc.make(
  WS_METHODS.pullRequestsSubscribeLinkedThreadRefreshes,
  {
    payload: Schema.Struct({}),
    success: NonNegativeInt,
    error: EnvironmentAuthorizationError,
    stream: true,
  },
);

// Fetch reviewer candidates only when the menu opens to avoid unused host requests.
const WsPullRequestsReviewerCandidatesRpc = Rpc.make(WS_METHODS.pullRequestsReviewerCandidates, {
  payload: PullRequestReviewerCandidatesInput,
  success: PullRequestReviewerCandidateList,
  error: PullRequestRpcError,
});

const WsPullRequestsRequestReviewersRpc = Rpc.make(WS_METHODS.pullRequestsRequestReviewers, {
  payload: PullRequestReviewerRequestInput,
  success: Schema.Void,
  error: PullRequestRpcError,
});

const WsPullRequestsLabelCandidatesRpc = Rpc.make(WS_METHODS.pullRequestsLabelCandidates, {
  payload: PullRequestRef,
  success: PullRequestLabelCandidateList,
  error: PullRequestRpcError,
});

const WsPullRequestsSetLabelsRpc = Rpc.make(WS_METHODS.pullRequestsSetLabels, {
  payload: PullRequestLabelChangeInput,
  success: Schema.Void,
  error: PullRequestRpcError,
});

const IssueRpcError = Schema.Union([
  IssueUnavailableError,
  IssueOperationError,
  EnvironmentAuthorizationError,
]);

const WsIssuesListRpc = Rpc.make(WS_METHODS.issuesList, {
  payload: IssueListInput,
  success: IssueListResult,
  error: IssueRpcError,
});

const WsIssuesSummariesRpc = Rpc.make(WS_METHODS.issuesSummaries, {
  payload: IssueSummariesInput,
  success: Schema.Array(IssueSummary),
  error: IssueRpcError,
});

const WsIssuesDetailRpc = Rpc.make(WS_METHODS.issuesDetail, {
  payload: IssueDetailInput,
  success: IssueDetail,
  error: IssueRpcError,
});

/** Older comments, one page at a time, past the cursor the detail handed over. */
const WsIssuesLinkedThreadsRpc = Rpc.make(WS_METHODS.issuesLinkedThreads, {
  payload: ThreadIssueKey,
  success: IssueLinkedThreadsResult,
  error: IssueRpcError,
});

const WsIssuesCommentsRpc = Rpc.make(WS_METHODS.issuesComments, {
  payload: IssueCommentsPageInput,
  success: IssueCommentsPage,
  error: IssueRpcError,
});

const WsIssuesTemplatesRpc = Rpc.make(WS_METHODS.issuesTemplates, {
  payload: IssueScopeRef,
  success: IssueTemplateList,
  error: IssueRpcError,
});

/** Read when a label or assignee picker opens, not with every issue. */
const WsIssuesCandidatesRpc = Rpc.make(WS_METHODS.issuesCandidates, {
  payload: IssueCandidatesInput,
  success: IssueCandidates,
  error: IssueRpcError,
});

const WsIssuesCreateRpc = Rpc.make(WS_METHODS.issuesCreate, {
  payload: IssueCreateInput,
  success: IssueCreateResult,
  error: IssueRpcError,
});

const WsIssuesCommentRpc = Rpc.make(WS_METHODS.issuesComment, {
  payload: IssueCommentInput,
  success: Schema.Void,
  error: IssueRpcError,
});

const WsIssuesUpdateRpc = Rpc.make(WS_METHODS.issuesUpdate, {
  payload: IssueUpdateInput,
  success: Schema.Void,
  error: IssueRpcError,
});

const WsIssuesSetStateRpc = Rpc.make(WS_METHODS.issuesSetState, {
  payload: IssueSetStateInput,
  success: Schema.Void,
  error: IssueRpcError,
});

const WsIssuesReactRpc = Rpc.make(WS_METHODS.issuesReact, {
  payload: IssueReactionInput,
  success: Schema.Void,
  error: IssueRpcError,
});

const IssueTrackerRpcError = Schema.Union([
  IssueTrackerConnectionError,
  EnvironmentAuthorizationError,
]);

/** Every standalone tracker this server ships, each with its connection probed afresh. */
const WsIssueTrackersListRpc = Rpc.make(WS_METHODS.issueTrackersList, {
  payload: Schema.Struct({}),
  success: IssueTrackerConnectionList,
  error: IssueTrackerRpcError,
});

/**
 * Verifies the credential against the tracker before storing it; the result is the new status.
 * A null token disconnects, which also unbinds every project that pointed at the tracker.
 */
const WsIssueTrackersConnectRpc = Rpc.make(WS_METHODS.issueTrackersConnect, {
  payload: IssueTrackerConnectInput,
  success: IssueTrackerConnection,
  error: IssueTrackerRpcError,
});

const WsIssueTrackersBindProjectRpc = Rpc.make(WS_METHODS.issueTrackersBindProject, {
  payload: IssueTrackerBindProjectInput,
  success: Schema.Void,
  error: IssueTrackerRpcError,
});

const WsSourceControlLookupRepositoryRpc = Rpc.make(WS_METHODS.sourceControlLookupRepository, {
  payload: SourceControlRepositoryLookupInput,
  success: SourceControlRepositoryInfo,
  error: Schema.Union([SourceControlRepositoryError, EnvironmentAuthorizationError]),
});

const WsSourceControlCloneRepositoryRpc = Rpc.make(WS_METHODS.sourceControlCloneRepository, {
  payload: SourceControlCloneRepositoryInput,
  success: SourceControlCloneRepositoryResult,
  error: Schema.Union([SourceControlRepositoryError, EnvironmentAuthorizationError]),
});

// Starts a device-flow sign-in the server finishes on its own, so a client can leave meanwhile.
const WsSourceControlSignInStartRpc = Rpc.make(WS_METHODS.sourceControlSignInStart, {
  payload: SourceControlSignInInput,
  success: SourceControlSignInPrompt,
  error: Schema.Union([SourceControlSignInError, EnvironmentAuthorizationError]),
});

// Resolves when the sign-in `signInStart` began ends, however long the user takes.
const WsSourceControlSignInWaitRpc = Rpc.make(WS_METHODS.sourceControlSignInWait, {
  payload: SourceControlSignInInput,
  success: SourceControlSignInResult,
  error: Schema.Union([SourceControlSignInError, EnvironmentAuthorizationError]),
});

// Ends the sign-in `signInStart` began, so approving the code afterwards signs nothing in.
const WsSourceControlSignInCancelRpc = Rpc.make(WS_METHODS.sourceControlSignInCancel, {
  payload: SourceControlSignInInput,
  success: Schema.Void,
  error: Schema.Union([SourceControlSignInError, EnvironmentAuthorizationError]),
});

const WsSourceControlAppAccessRpc = Rpc.make(WS_METHODS.sourceControlAppAccess, {
  payload: SourceControlAppAccessInput,
  success: SourceControlAppAccess,
  error: EnvironmentAuthorizationError,
});

// False when the server's forge account has not starred the repository or the forge cannot say.
const WsSourceControlStarredRpc = Rpc.make(WS_METHODS.sourceControlStarred, {
  payload: SourceControlStarredInput,
  success: Schema.Boolean,
  error: EnvironmentAuthorizationError,
});

// Stars the repository as the server's forge account. False when the forge refused or cannot star.
const WsSourceControlStarRpc = Rpc.make(WS_METHODS.sourceControlStar, {
  payload: SourceControlStarredInput,
  success: Schema.Boolean,
  error: EnvironmentAuthorizationError,
});

// Returns when the project exists and cloning starts; progress uses the subscription.
const WsProjectCloneStartRpc = Rpc.make(WS_METHODS.projectCloneStart, {
  payload: ProjectCloneStartInput,
  success: ProjectCloneStartResult,
  error: Schema.Union([
    SourceControlRepositoryError,
    OrchestrationDispatchCommandError,
    EnvironmentAuthorizationError,
  ]),
});

const WsProjectCloneCancelRpc = Rpc.make(WS_METHODS.projectCloneCancel, {
  payload: ProjectCloneActionInput,
  success: ProjectCloneActionResult,
  error: EnvironmentAuthorizationError,
});

const WsProjectCloneRetryRpc = Rpc.make(WS_METHODS.projectCloneRetry, {
  payload: ProjectCloneActionInput,
  success: ProjectCloneActionResult,
  error: Schema.Union([SourceControlRepositoryError, EnvironmentAuthorizationError]),
});

const WsSubscribeProjectClonesRpc = Rpc.make(WS_METHODS.subscribeProjectClones, {
  payload: ProjectCloneSubscribeInput,
  success: ProjectCloneListEvent,
  error: EnvironmentAuthorizationError,
  stream: true,
});

const WsAuthSessionUpdateModelPolicyRpc = Rpc.make(WS_METHODS.authSessionUpdateModelPolicy, {
  payload: AuthSessionUpdateModelPolicyInput,
  success: AuthSessionUpdateModelPolicyResult,
  error: Schema.Union([AuthAccessStreamError, EnvironmentAuthorizationError]),
});

const WsSandboxHealthRpc = Rpc.make(WS_METHODS.sandboxHealth, {
  payload: Schema.Struct({}),
  success: SandboxDockerHealth,
  error: Schema.Union([SandboxError, EnvironmentAuthorizationError]),
});

const WsSandboxListRpc = Rpc.make(WS_METHODS.sandboxList, {
  payload: Schema.Struct({}),
  success: Schema.Array(SandboxSummary),
  error: Schema.Union([SandboxError, EnvironmentAuthorizationError]),
});

const WsSandboxCreateRpc = Rpc.make(WS_METHODS.sandboxCreate, {
  payload: SandboxCreateInput,
  success: SandboxSummary,
  error: Schema.Union([SandboxError, EnvironmentAuthorizationError]),
});

const WsSandboxRenameRpc = Rpc.make(WS_METHODS.sandboxRename, {
  payload: SandboxRenameInput,
  success: SandboxSummary,
  error: Schema.Union([SandboxError, EnvironmentAuthorizationError]),
});

const WsSandboxStartRpc = Rpc.make(WS_METHODS.sandboxStart, {
  payload: SandboxIdInput,
  success: SandboxSummary,
  error: Schema.Union([SandboxError, EnvironmentAuthorizationError]),
});

const WsSandboxStopRpc = Rpc.make(WS_METHODS.sandboxStop, {
  payload: SandboxIdInput,
  success: SandboxSummary,
  error: Schema.Union([SandboxError, EnvironmentAuthorizationError]),
});

const WsSandboxRestartRpc = Rpc.make(WS_METHODS.sandboxRestart, {
  payload: SandboxIdInput,
  success: SandboxSummary,
  error: Schema.Union([SandboxError, EnvironmentAuthorizationError]),
});

const WsSandboxRecreateRpc = Rpc.make(WS_METHODS.sandboxRecreate, {
  payload: SandboxIdInput,
  success: SandboxSummary,
  error: Schema.Union([SandboxError, EnvironmentAuthorizationError]),
});

const WsSandboxDeleteRpc = Rpc.make(WS_METHODS.sandboxDelete, {
  payload: SandboxIdInput,
  success: SandboxDeleteResult,
  error: Schema.Union([SandboxError, EnvironmentAuthorizationError]),
});

const WsSandboxResetWorkspacesRpc = Rpc.make(WS_METHODS.sandboxResetWorkspaces, {
  payload: SandboxIdInput,
  success: SandboxSummary,
  error: Schema.Union([SandboxError, EnvironmentAuthorizationError]),
});

const WsSandboxSyncNowRpc = Rpc.make(WS_METHODS.sandboxSyncNow, {
  payload: SandboxIdInput,
  success: SandboxSummary,
  error: Schema.Union([SandboxError, EnvironmentAuthorizationError]),
});

const WsSandboxCreateCollaboratorGrantRpc = Rpc.make(WS_METHODS.sandboxCreateCollaboratorGrant, {
  payload: SandboxCollaboratorGrantInput,
  success: SandboxCollaboratorGrantResult,
  error: Schema.Union([SandboxError, EnvironmentAuthorizationError]),
});

const WsSandboxListCollaboratorSessionsRpc = Rpc.make(WS_METHODS.sandboxListCollaboratorSessions, {
  payload: SandboxIdInput,
  success: Schema.Array(AuthClientSession),
  error: Schema.Union([SandboxError, EnvironmentAuthorizationError]),
});

const WsSandboxUpdateCollaboratorModelPolicyRpc = Rpc.make(
  WS_METHODS.sandboxUpdateCollaboratorModelPolicy,
  {
    payload: SandboxSessionPolicyUpdateInput,
    success: AuthSessionUpdateModelPolicyResult,
    error: Schema.Union([SandboxError, EnvironmentAuthorizationError]),
  },
);

const WsSandboxRevokeCollaboratorSessionRpc = Rpc.make(
  WS_METHODS.sandboxRevokeCollaboratorSession,
  {
    payload: SandboxRevokeSessionInput,
    success: SandboxRevokeSessionResult,
    error: Schema.Union([SandboxError, EnvironmentAuthorizationError]),
  },
);

const WsSandboxRevokeShareLinkRpc = Rpc.make(WS_METHODS.sandboxRevokeShareLink, {
  payload: SandboxRevokeShareLinkInput,
  success: SandboxRevokeShareLinkResult,
  error: Schema.Union([SandboxError, EnvironmentAuthorizationError]),
});

const WsSandboxImportConversationRpc = Rpc.make(WS_METHODS.sandboxImportConversation, {
  payload: SandboxImportConversationInput,
  success: SandboxImportConversationResult,
  error: Schema.Union([SandboxError, EnvironmentAuthorizationError]),
});

const WsSourceControlPublishRepositoryRpc = Rpc.make(WS_METHODS.sourceControlPublishRepository, {
  payload: SourceControlPublishRepositoryInput,
  success: SourceControlPublishRepositoryResult,
  error: Schema.Union([SourceControlRepositoryError, EnvironmentAuthorizationError]),
});

const WsSourceControlPublishHostRpc = Rpc.make(WS_METHODS.sourceControlPublishHost, {
  payload: SourceControlPublishHostInput,
  success: SourceControlPublishHostResult,
  error: Schema.Union([SourceControlRepositoryError, EnvironmentAuthorizationError]),
});

const WsProjectsSearchEntriesRpc = Rpc.make(WS_METHODS.projectsSearchEntries, {
  payload: ProjectSearchEntriesInput,
  success: ProjectSearchEntriesResult,
  error: Schema.Union([ProjectSearchEntriesError, EnvironmentAuthorizationError]),
});

const WsProjectsSearchContentsRpc = Rpc.make(WS_METHODS.projectsSearchContents, {
  payload: ProjectSearchContentsInput,
  success: ProjectSearchContentsResult,
  error: Schema.Union([ProjectSearchContentsError, EnvironmentAuthorizationError]),
});

const WsProjectsListEntriesRpc = Rpc.make(WS_METHODS.projectsListEntries, {
  payload: ProjectListEntriesInput,
  success: ProjectListEntriesResult,
  error: Schema.Union([ProjectListEntriesError, EnvironmentAuthorizationError]),
});

const WsProjectsListIgnoredFilesRpc = Rpc.make(WS_METHODS.projectsListIgnoredFiles, {
  payload: ProjectListIgnoredFilesInput,
  success: ProjectListIgnoredFilesResult,
  error: Schema.Union([ProjectListEntriesError, EnvironmentAuthorizationError]),
});

const WsProjectsReadFileRpc = Rpc.make(WS_METHODS.projectsReadFile, {
  payload: ProjectReadFileInput,
  success: ProjectReadFileResult,
  error: Schema.Union([ProjectReadFileError, EnvironmentAuthorizationError]),
});

const WsProjectsWriteFileRpc = Rpc.make(WS_METHODS.projectsWriteFile, {
  payload: ProjectWriteFileInput,
  success: ProjectWriteFileResult,
  error: Schema.Union([ProjectWriteFileError, EnvironmentAuthorizationError]),
});

const WsProjectsMutateRpc = Rpc.make(WS_METHODS.projectsMutate, {
  payload: ProjectMutation,
  success: Project,
  error: Schema.Union([ProjectMutationError, EnvironmentAuthorizationError]),
});

const WsProjectsEnsureScratchRpc = Rpc.make(WS_METHODS.projectsEnsureScratch, {
  payload: Schema.Struct({}),
  success: ProjectEnsureScratchResult,
  error: Schema.Union([OrchestrationDispatchCommandError, EnvironmentAuthorizationError]),
});

const WsProjectsCreateNewRpc = Rpc.make(WS_METHODS.projectsCreateNew, {
  payload: ProjectCreateNewInput,
  success: ProjectCreateNewResult,
  error: Schema.Union([OrchestrationDispatchCommandError, EnvironmentAuthorizationError]),
});

const WsProjectsCreateFromThreadRpc = Rpc.make(WS_METHODS.projectsCreateFromThread, {
  payload: ProjectCreateFromThreadInput,
  success: ProjectCreateFromThreadResult,
  error: Schema.Union([OrchestrationDispatchCommandError, EnvironmentAuthorizationError]),
});

export const ThreadWorkspaceDestination = Schema.Union([
  Schema.Struct({ type: Schema.Literal("project"), projectId: ProjectId }),
  Schema.Struct({ type: Schema.Literal("scratch") }),
  Schema.Struct({ type: Schema.Literal("directory"), path: TrimmedNonEmptyString }),
  Schema.Struct({ type: Schema.Literal("project-directory"), path: TrimmedNonEmptyString }),
]);
export type ThreadWorkspaceDestination = typeof ThreadWorkspaceDestination.Type;

const WsThreadsMoveWorkspaceRpc = Rpc.make(WS_METHODS.threadsMoveWorkspace, {
  payload: Schema.Struct({
    threadId: ThreadId,
    target: ThreadWorkspaceDestination,
  }),
  success: Schema.Struct({ projectId: ProjectId, cwd: TrimmedNonEmptyString }),
  error: Schema.Union([OrchestrationDispatchCommandError, EnvironmentAuthorizationError]),
});

const WsShellOpenInEditorRpc = Rpc.make(WS_METHODS.shellOpenInEditor, {
  payload: LaunchEditorInput,
  error: Schema.Union([ExternalLauncherError, EnvironmentAuthorizationError]),
});

const WsFilesystemGetMetadataRpc = Rpc.make(WS_METHODS.filesystemGetMetadata, {
  payload: FilesystemGetMetadataInput,
  success: FilesystemGetMetadataResult,
  error: EnvironmentAuthorizationError,
});

const WsFilesystemBrowseRpc = Rpc.make(WS_METHODS.filesystemBrowse, {
  payload: FilesystemBrowseInput,
  success: FilesystemBrowseResult,
  error: Schema.Union([FilesystemBrowseError, EnvironmentAuthorizationError]),
});

const WsWorkspaceListFoldersRpc = Rpc.make(WS_METHODS.workspaceListFolders, {
  payload: WorkspaceListFoldersInput,
  success: WorkspaceListFoldersResult,
  error: Schema.Union([WorkspaceFoldersError, EnvironmentAuthorizationError]),
});

const WsWorkspaceScanFoldersRpc = Rpc.make(WS_METHODS.workspaceScanFolders, {
  payload: WorkspaceScanFoldersInput,
  success: WorkspaceScanFoldersResult,
  error: Schema.Union([WorkspaceFoldersError, EnvironmentAuthorizationError]),
});

const WsWorkspaceTaskFolderRpc = Rpc.make(WS_METHODS.workspaceTaskFolder, {
  payload: WorkspaceTaskFolderInput,
  success: WorkspaceTaskFolderResult,
  error: Schema.Union([TaskFolderError, EnvironmentAuthorizationError]),
});

const WsWorkspaceAddTaskFolderRepositoryRpc = Rpc.make(
  WS_METHODS.workspaceAddTaskFolderRepository,
  {
    payload: WorkspaceAddTaskFolderRepositoryInput,
    success: TaskFolder,
    error: Schema.Union([TaskFolderError, EnvironmentAuthorizationError]),
  },
);

const WsWorkspaceLayoutCommandsRpc = Rpc.make(WS_METHODS.workspaceLayoutCommands, {
  payload: WorkspaceLayoutCommandsInput,
  success: WorkspaceLayoutCommandsResult,
  error: Schema.Union([TaskFolderError, EnvironmentAuthorizationError]),
});

const WsWorkspaceApproveLayoutCommandsRpc = Rpc.make(WS_METHODS.workspaceApproveLayoutCommands, {
  payload: WorkspaceApproveLayoutCommandsInput,
  success: WorkspaceLayoutCommandsResult,
  error: Schema.Union([TaskFolderError, EnvironmentAuthorizationError]),
});

const WsAgentSessionsScanRpc = Rpc.make(WS_METHODS.agentSessionsScan, {
  payload: AgentSessionScanInput,
  success: AgentSessionScanResult,
  error: Schema.Union([AgentSessionScanError, EnvironmentAuthorizationError]),
});

const WsAgentSessionsImportRpc = Rpc.make(WS_METHODS.agentSessionsImport, {
  payload: AgentSessionImportInput,
  success: AgentSessionImportResult,
  error: Schema.Union([
    AgentSessionImportProjectChangedError,
    AgentSessionImportProjectNotFoundError,
    AgentSessionScanError,
    EnvironmentAuthorizationError,
  ]),
});

const WsAssetsCreateUrlRpc = Rpc.make(WS_METHODS.assetsCreateUrl, {
  payload: AssetCreateUrlInput,
  success: AssetCreateUrlResult,
  error: Schema.Union([AssetAccessError, EnvironmentAuthorizationError]),
});

const WsAssetsPersistChatAttachmentsRpc = Rpc.make(WS_METHODS.assetsPersistChatAttachments, {
  payload: PersistChatAttachmentsInput,
  success: PersistChatAttachmentsResult,
  error: Schema.Union([PersistChatAttachmentsError, EnvironmentAuthorizationError]),
});

const WsAttachmentsCreateUploadUrlRpc = Rpc.make(WS_METHODS.attachmentsCreateUploadUrl, {
  payload: AttachmentCreateUploadUrlInput,
  success: AttachmentCreateUploadUrlResult,
  error: Schema.Union([AttachmentUploadSigningKeyError, EnvironmentAuthorizationError]),
});

const WsAttachmentsDeleteRpc = Rpc.make(WS_METHODS.attachmentsDelete, {
  payload: AttachmentDeleteInput,
  error: EnvironmentAuthorizationError,
});

const WsMcpAppsCallToolRpc = Rpc.make(WS_METHODS.mcpAppsCallTool, {
  payload: McpAppCallToolInput,
  success: McpAppCallToolResult,
  error: Schema.Union([McpAppRequestError, EnvironmentAuthorizationError]),
});

const WsMcpAppsToolInfoRpc = Rpc.make(WS_METHODS.mcpAppsToolInfo, {
  payload: McpAppToolInfoInput,
  success: McpAppToolInfo,
  error: Schema.Union([McpAppRequestError, EnvironmentAuthorizationError]),
});

const WsMcpAppsUpdateModelContextRpc = Rpc.make(WS_METHODS.mcpAppsUpdateModelContext, {
  payload: McpAppUpdateModelContextInput,
  error: Schema.Union([McpAppRequestError, EnvironmentAuthorizationError]),
});

const WsMcpAppsReadResourceRpc = Rpc.make(WS_METHODS.mcpAppsReadResource, {
  payload: McpAppReadResourceInput,
  success: McpAppReadResourceResult,
  error: Schema.Union([McpAppRequestError, EnvironmentAuthorizationError]),
});

const WsProviderUploadFeedbackRpc = Rpc.make(WS_METHODS.providerUploadFeedback, {
  payload: ProviderUploadFeedbackInput,
  success: ProviderUploadFeedbackResult,
  error: Schema.Union([ProviderUploadFeedbackError, EnvironmentAuthorizationError]),
});

const WsProviderMcpSignInStartRpc = Rpc.make(WS_METHODS.providerMcpSignInStart, {
  payload: ProviderMcpSignInStartInput,
  success: ProviderMcpSignInStartResult,
  error: Schema.Union([ProviderMcpSignInError, EnvironmentAuthorizationError]),
});

const WsProviderMcpSignInCompleteRpc = Rpc.make(WS_METHODS.providerMcpSignInComplete, {
  payload: ProviderMcpSignInCompleteInput,
  success: ProviderMcpSignInCompleteResult,
  error: Schema.Union([ProviderMcpSignInError, EnvironmentAuthorizationError]),
});

const WsMcpGatewayServersRpc = Rpc.make(WS_METHODS.mcpGatewayServers, {
  payload: McpGatewayServersInput,
  success: McpGatewayServers,
  error: Schema.Union([ServerSettingsError, EnvironmentAuthorizationError]),
});

const WsMcpServerIconsRpc = Rpc.make(WS_METHODS.mcpServerIcons, {
  payload: Schema.Struct({}),
  success: McpServerIcons,
  error: Schema.Union([ServerSettingsError, EnvironmentAuthorizationError]),
});

const WsMcpGatewaySignInStartRpc = Rpc.make(WS_METHODS.mcpGatewaySignInStart, {
  payload: McpGatewayServerInput,
  success: McpGatewaySignInStartResult,
  error: Schema.Union([ProviderMcpSignInError, EnvironmentAuthorizationError]),
});

const WsMcpGatewaySignInCompleteRpc = Rpc.make(WS_METHODS.mcpGatewaySignInComplete, {
  payload: McpGatewaySignInCompleteInput,
  success: ProviderMcpSignInCompleteResult,
  error: Schema.Union([ProviderMcpSignInError, EnvironmentAuthorizationError]),
});

const WsMcpGatewaySignOutRpc = Rpc.make(WS_METHODS.mcpGatewaySignOut, {
  payload: McpGatewaySignOutInput,
  success: Schema.Void,
  error: Schema.Union([ProviderMcpSignInError, EnvironmentAuthorizationError]),
});

const WsSubscribeVcsBranchRpc = Rpc.make(WS_METHODS.subscribeVcsBranch, {
  payload: VcsStatusInput,
  success: VcsBranchStatus,
  error: Schema.Union([GitManagerServiceError, EnvironmentAuthorizationError]),
  stream: true,
});

const WsVcsRefreshBranchRpc = Rpc.make(WS_METHODS.vcsRefreshBranch, {
  payload: VcsStatusInput,
  success: Schema.Void,
  error: Schema.Union([GitManagerServiceError, EnvironmentAuthorizationError]),
});

const WsSubscribeVcsStatusRpc = Rpc.make(WS_METHODS.subscribeVcsStatus, {
  payload: VcsStatusSubscriptionInput,
  success: VcsStatusStreamEvent,
  error: Schema.Union([GitManagerServiceError, EnvironmentAuthorizationError]),
  stream: true,
});

const WsVcsPullRpc = Rpc.make(WS_METHODS.vcsPull, {
  payload: VcsPullInput,
  success: VcsPullResult,
  error: Schema.Union([GitCommandError, EnvironmentAuthorizationError]),
});

const WsVcsRefreshStatusRpc = Rpc.make(WS_METHODS.vcsRefreshStatus, {
  payload: Schema.Struct({
    ...VcsStatusInput.fields,
    localOnly: Schema.optional(Schema.Boolean),
    /** Omit the full status body when updates already arrive over `subscribeVcsStatus`. */
    omitResult: Schema.optional(Schema.Boolean),
  }),
  success: VcsRefreshStatusResponse,
  error: Schema.Union([GitManagerServiceError, EnvironmentAuthorizationError]),
});

const WsSubscribeWorktreeSetupRpc = Rpc.make(WS_METHODS.subscribeWorktreeSetup, {
  payload: WorktreeSetupSubscribeInput,
  success: WorktreeSetupStreamEvent,
  error: EnvironmentAuthorizationError,
  stream: true,
});

const WsWorktreeSetupCancelRpc = Rpc.make(WS_METHODS.worktreeSetupCancel, {
  payload: WorktreeSetupCancelInput,
  success: WorktreeSetupCancelResult,
  error: EnvironmentAuthorizationError,
});

const WsGitRunStackedActionRpc = Rpc.make(WS_METHODS.gitRunStackedAction, {
  payload: GitRunStackedActionInput,
  success: GitActionProgressEvent,
  error: Schema.Union([GitManagerServiceError, EnvironmentAuthorizationError]),
  stream: true,
});

const WsGitResolvePullRequestRpc = Rpc.make(WS_METHODS.gitResolvePullRequest, {
  payload: GitPullRequestRefInput,
  success: GitResolvePullRequestResult,
  error: Schema.Union([GitManagerServiceError, EnvironmentAuthorizationError]),
});

const WsGitPreparePullRequestThreadRpc = Rpc.make(WS_METHODS.gitPreparePullRequestThread, {
  payload: GitPreparePullRequestThreadInput,
  success: GitPreparePullRequestThreadResult,
  error: Schema.Union([GitManagerServiceError, EnvironmentAuthorizationError]),
});

const WsVcsListRefsRpc = Rpc.make(WS_METHODS.vcsListRefs, {
  payload: VcsListRefsInput,
  success: VcsListRefsResult,
  error: Schema.Union([GitCommandError, EnvironmentAuthorizationError]),
});

const WsVcsCreateWorktreeRpc = Rpc.make(WS_METHODS.vcsCreateWorktree, {
  // Worktrees use the managed folder; required null path preserves compatibility with older servers.
  payload: Schema.Struct({ ...VcsCreateWorktreeInput.fields, path: Schema.Null }),
  success: VcsCreateWorktreeResult,
  error: Schema.Union([GitCommandError, EnvironmentAuthorizationError]),
});

const WsVcsRemoveWorktreeRpc = Rpc.make(WS_METHODS.vcsRemoveWorktree, {
  payload: VcsRemoveWorktreeInput,
  error: Schema.Union([GitCommandError, EnvironmentAuthorizationError]),
});

const WsVcsCreateRefRpc = Rpc.make(WS_METHODS.vcsCreateRef, {
  payload: VcsCreateRefInput,
  success: VcsCreateRefResult,
  error: Schema.Union([GitCommandError, EnvironmentAuthorizationError]),
});

const WsVcsSwitchRefRpc = Rpc.make(WS_METHODS.vcsSwitchRef, {
  payload: VcsSwitchRefInput,
  success: VcsSwitchRefResult,
  error: Schema.Union([GitCommandError, EnvironmentAuthorizationError]),
});

const WsVcsInitRpc = Rpc.make(WS_METHODS.vcsInit, {
  payload: VcsInitInput,
  error: Schema.Union([VcsError, EnvironmentAuthorizationError]),
});

const WsReviewGetBranchCommitsRpc = Rpc.make(WS_METHODS.reviewGetBranchCommits, {
  payload: ReviewBranchCommitsInput,
  success: ReviewBranchCommitsResult,
  error: Schema.Union([ReviewDiffPreviewError, EnvironmentAuthorizationError]),
});

const WsReviewGetDiffPreviewRpc = Rpc.make(WS_METHODS.reviewGetDiffPreview, {
  payload: ReviewDiffPreviewInput,
  success: ReviewDiffPreviewResult,
  error: Schema.Union([ReviewDiffPreviewError, EnvironmentAuthorizationError]),
});

const WsReviewGetDiffFileContentsRpc = Rpc.make(WS_METHODS.reviewGetDiffFileContents, {
  payload: ReviewDiffFileContentsInput,
  success: ReviewDiffFileContentsResult,
  error: Schema.Union([ReviewDiffPreviewError, EnvironmentAuthorizationError]),
});

const WsTerminalOpenRpc = Rpc.make(WS_METHODS.terminalOpen, {
  payload: TerminalOpenInput,
  success: TerminalSessionSnapshot,
  error: Schema.Union([TerminalError, EnvironmentAuthorizationError]),
});

const WsTerminalAttachRpc = Rpc.make(WS_METHODS.terminalAttach, {
  payload: TerminalAttachInput,
  success: TerminalAttachStreamEvent,
  error: Schema.Union([TerminalError, EnvironmentAuthorizationError]),
  stream: true,
});

const WsTerminalObserveRpc = Rpc.make(WS_METHODS.terminalObserve, {
  payload: TerminalObserveInput,
  success: TerminalAttachStreamEvent,
  error: Schema.Union([TerminalError, EnvironmentAuthorizationError]),
  stream: true,
});

const WsTerminalWriteRpc = Rpc.make(WS_METHODS.terminalWrite, {
  payload: TerminalWriteInput,
  error: Schema.Union([TerminalError, EnvironmentAuthorizationError]),
});

const WsTerminalResizeRpc = Rpc.make(WS_METHODS.terminalResize, {
  payload: TerminalResizeInput,
  error: Schema.Union([TerminalError, EnvironmentAuthorizationError]),
});

const WsTerminalClearRpc = Rpc.make(WS_METHODS.terminalClear, {
  payload: TerminalClearInput,
  error: Schema.Union([TerminalError, EnvironmentAuthorizationError]),
});

const WsTerminalCloseRpc = Rpc.make(WS_METHODS.terminalClose, {
  payload: TerminalCloseInput,
  error: Schema.Union([TerminalError, EnvironmentAuthorizationError]),
});

const WsPreviewOpenRpc = Rpc.make(WS_METHODS.previewOpen, {
  payload: PreviewOpenInput,
  success: PreviewSessionSnapshot,
  error: Schema.Union([PreviewError, EnvironmentAuthorizationError]),
});

const WsPreviewResizeRpc = Rpc.make(WS_METHODS.previewResize, {
  payload: PreviewResizeInput,
  success: PreviewSessionSnapshot,
  error: Schema.Union([PreviewError, EnvironmentAuthorizationError]),
});

const WsPreviewAdjustRpc = Rpc.make(WS_METHODS.previewAdjust, {
  payload: PreviewAdjustInput,
  success: PreviewSessionSnapshot,
  error: Schema.Union([PreviewError, EnvironmentAuthorizationError]),
});

const WsPreviewRespondToTakeoverRpc = Rpc.make(WS_METHODS.previewRespondToTakeover, {
  payload: PreviewTakeoverResponse,
  error: Schema.Union([PreviewError, EnvironmentAuthorizationError]),
});

const WsSubscribePreviewTakeoversRpc = Rpc.make(WS_METHODS.subscribePreviewTakeovers, {
  payload: Schema.Struct({}),
  success: Schema.Array(PreviewTakeover),
  error: EnvironmentAuthorizationError,
  stream: true,
});

const WsPreviewCloseRpc = Rpc.make(WS_METHODS.previewClose, {
  payload: PreviewCloseInput,
  error: Schema.Union([PreviewError, EnvironmentAuthorizationError]),
});

const WsPreviewListRpc = Rpc.make(WS_METHODS.previewList, {
  payload: PreviewListInput,
  success: PreviewListResult,
  error: EnvironmentAuthorizationError,
});

const WsPreviewClearProfileRpc = Rpc.make(WS_METHODS.previewClearProfile, {
  payload: PreviewClearProfileInput,
  error: Schema.Union([PreviewClearProfileError, EnvironmentAuthorizationError]),
});

const WsPreviewReportProfilesRpc = Rpc.make(WS_METHODS.previewReportProfiles, {
  payload: PreviewReportProfilesInput,
  error: EnvironmentAuthorizationError,
});

const WsPreviewReportStatusRpc = Rpc.make(WS_METHODS.previewReportStatus, {
  payload: PreviewReportStatusInput,
  error: Schema.Union([PreviewError, EnvironmentAuthorizationError]),
});

const WsSubscribePreviewEventsRpc = Rpc.make(WS_METHODS.subscribePreviewEvents, {
  payload: Schema.Struct({}),
  success: PreviewEvent,
  error: EnvironmentAuthorizationError,
  stream: true,
});

const WsSubscribeHtmlPreviewThemeRpc = Rpc.make(WS_METHODS.subscribeHtmlPreviewTheme, {
  payload: Schema.Struct({ threadId: ThreadId, theme: HtmlPreviewTheme }),
  success: Schema.Literal(true),
  error: EnvironmentAuthorizationError,
  stream: true,
});

const WsPreviewStopLocalServerRpc = Rpc.make(WS_METHODS.previewStopLocalServer, {
  payload: PreviewStopLocalServerInput,
  error: Schema.Union([PreviewStopLocalServerError, EnvironmentAuthorizationError]),
});

const WsSubscribeDiscoveredLocalServersRpc = Rpc.make(WS_METHODS.subscribeDiscoveredLocalServers, {
  payload: Schema.Struct({
    configuredUrls: Schema.optional(ConfiguredLocalServerUrls),
  }),
  success: DiscoveredLocalServerList,
  error: EnvironmentAuthorizationError,
  stream: true,
});

const WsDeviceTestHostRpc = Rpc.make(WS_METHODS.deviceTestHost, {
  payload: SshDeviceHostConfig,
  success: DeviceHostSummary,
  error: Schema.Union([DeviceError, EnvironmentAuthorizationError]),
});

const WsDeviceEasAccountRpc = Rpc.make(WS_METHODS.deviceEasAccount, {
  payload: DeviceEasAccountInput,
  success: DeviceEasAccount,
  error: Schema.Union([DeviceEasAccountError, EnvironmentAuthorizationError]),
});

const WsDeviceSimlockIdentityRpc = Rpc.make(WS_METHODS.deviceSimlockIdentity, {
  payload: DeviceSimlockIdentityInput,
  success: DeviceSimlockIdentity,
  error: Schema.Union([DeviceSimlockIdentityError, EnvironmentAuthorizationError]),
});

const WsDeviceListRpc = Rpc.make(WS_METHODS.deviceList, {
  payload: DeviceListInput,
  success: DeviceServiceState,
  error: Schema.Union([DeviceError, EnvironmentAuthorizationError]),
});

const WsDeviceConfigureRpc = Rpc.make(WS_METHODS.deviceConfigure, {
  payload: DeviceConfigureInput,
  success: DeviceServiceState,
  error: Schema.Union([DeviceError, EnvironmentAuthorizationError]),
});

const WsDeviceOpenRpc = Rpc.make(WS_METHODS.deviceOpen, {
  payload: DeviceOpenInput,
  success: DeviceSession,
  error: Schema.Union([DeviceError, EnvironmentAuthorizationError]),
});

const WsDeviceCloseRpc = Rpc.make(WS_METHODS.deviceClose, {
  payload: DeviceCloseInput,
  error: Schema.Union([DeviceError, EnvironmentAuthorizationError]),
});

const WsDeviceShutdownRpc = Rpc.make(WS_METHODS.deviceShutdown, {
  payload: DeviceShutdownInput,
  error: Schema.Union([DeviceError, EnvironmentAuthorizationError]),
});

const WsDeviceDetailRpc = Rpc.make(WS_METHODS.deviceDetail, {
  payload: DeviceDetailInput,
  success: DeviceDetail,
  error: Schema.Union([DeviceError, EnvironmentAuthorizationError]),
});

const WsDeviceActionRpc = Rpc.make(WS_METHODS.deviceAction, {
  payload: DeviceActionInput,
  success: DeviceDetail,
  error: Schema.Union([DeviceError, EnvironmentAuthorizationError]),
});

const WsSubscribeDeviceStateRpc = Rpc.make(WS_METHODS.subscribeDeviceState, {
  payload: Schema.Struct({}),
  success: DeviceServiceState,
  error: EnvironmentAuthorizationError,
  stream: true,
});

const WsOrchestrationV2DispatchCommandRpc = Rpc.make(ORCHESTRATION_V2_WS_METHODS.dispatchCommand, {
  payload: OrchestrationV2RpcSchemas.dispatchCommand.input,
  success: OrchestrationV2RpcSchemas.dispatchCommand.output,
  error: Schema.Union([OrchestrationV2DispatchCommandError, EnvironmentAuthorizationError]),
});

const WsOrchestrationV2GetTurnDiffRpc = Rpc.make(ORCHESTRATION_V2_WS_METHODS.getTurnDiff, {
  payload: OrchestrationV2RpcSchemas.getTurnDiff.input,
  success: OrchestrationV2RpcSchemas.getTurnDiff.output,
  error: Schema.Union([OrchestrationGetTurnDiffError, EnvironmentAuthorizationError]),
});

const WsOrchestrationV2GetFullThreadDiffRpc = Rpc.make(
  ORCHESTRATION_V2_WS_METHODS.getFullThreadDiff,
  {
    payload: OrchestrationV2RpcSchemas.getFullThreadDiff.input,
    success: OrchestrationV2RpcSchemas.getFullThreadDiff.output,
    error: Schema.Union([OrchestrationGetFullThreadDiffError, EnvironmentAuthorizationError]),
  },
);

const WsOrchestrationV2SearchThreadRpc = Rpc.make(ORCHESTRATION_V2_WS_METHODS.searchThread, {
  payload: OrchestrationV2SearchThreadInput,
  success: OrchestrationV2SearchThreadResult,
  error: Schema.Union([OrchestrationV2SearchThreadError, EnvironmentAuthorizationError]),
});

const WsOrchestrationV2SearchThreadStreamRpc = Rpc.make(
  ORCHESTRATION_V2_WS_METHODS.searchThreadStream,
  {
    payload: OrchestrationV2SearchThreadInput,
    success: OrchestrationV2SearchThreadResult,
    error: Schema.Union([OrchestrationV2SearchThreadError, EnvironmentAuthorizationError]),
    stream: true,
  },
);

const WsOrchestrationV2SearchThreadsRpc = Rpc.make(ORCHESTRATION_V2_WS_METHODS.searchThreads, {
  payload: OrchestrationV2SearchThreadsInput,
  success: OrchestrationV2SearchThreadsResult,
  error: Schema.Union([OrchestrationSearchThreadsError, EnvironmentAuthorizationError]),
});

const WsOrchestrationV2GetArchivedShellSnapshotRpc = Rpc.make(
  ORCHESTRATION_V2_WS_METHODS.getArchivedShellSnapshot,
  {
    payload: OrchestrationV2RpcSchemas.getArchivedShellSnapshot.input,
    success: OrchestrationV2RpcSchemas.getArchivedShellSnapshot.output,
    error: Schema.Union([OrchestrationV2GetShellSnapshotError, EnvironmentAuthorizationError]),
  },
);

const WsOrchestrationV2GetThreadFamilyRpc = Rpc.make(ORCHESTRATION_V2_WS_METHODS.getThreadFamily, {
  payload: OrchestrationV2RpcSchemas.getThreadFamily.input,
  success: OrchestrationV2RpcSchemas.getThreadFamily.output,
  error: Schema.Union([OrchestrationV2GetShellSnapshotError, EnvironmentAuthorizationError]),
});

const WsOrchestrationV2GetThreadTitlesRpc = Rpc.make(ORCHESTRATION_V2_WS_METHODS.getThreadTitles, {
  payload: OrchestrationV2RpcSchemas.getThreadTitles.input,
  success: OrchestrationV2RpcSchemas.getThreadTitles.output,
  error: Schema.Union([OrchestrationV2GetShellSnapshotError, EnvironmentAuthorizationError]),
});

const WsOrchestrationV2GetThreadLinkMetadataRpc = Rpc.make(
  ORCHESTRATION_V2_WS_METHODS.getThreadLinkMetadata,
  {
    payload: OrchestrationV2RpcSchemas.getThreadLinkMetadata.input,
    success: OrchestrationV2RpcSchemas.getThreadLinkMetadata.output,
    error: Schema.Union([OrchestrationV2GetShellSnapshotError, EnvironmentAuthorizationError]),
  },
);

const WsOrchestrationV2GetWorktreeThreadIdsRpc = Rpc.make(
  ORCHESTRATION_V2_WS_METHODS.getWorktreeThreadIds,
  {
    payload: OrchestrationV2RpcSchemas.getWorktreeThreadIds.input,
    success: OrchestrationV2RpcSchemas.getWorktreeThreadIds.output,
    error: Schema.Union([OrchestrationV2GetShellSnapshotError, EnvironmentAuthorizationError]),
  },
);

const WsOrchestrationV2GetOlderSettledThreadsRpc = Rpc.make(
  ORCHESTRATION_V2_WS_METHODS.getOlderSettledThreads,
  {
    payload: OrchestrationV2RpcSchemas.getOlderSettledThreads.input,
    success: OrchestrationV2RpcSchemas.getOlderSettledThreads.output,
    error: Schema.Union([OrchestrationV2GetShellSnapshotError, EnvironmentAuthorizationError]),
  },
);

const WsOrchestrationV2GetThreadProjectionRpc = Rpc.make(
  ORCHESTRATION_V2_WS_METHODS.getThreadProjection,
  {
    payload: OrchestrationV2RpcSchemas.getThreadProjection.input,
    success: OrchestrationV2RpcSchemas.getThreadProjection.output,
    error: Schema.Union([OrchestrationV2GetThreadProjectionError, EnvironmentAuthorizationError]),
  },
);

const WsOrchestrationV2StopWorkflowRpc = Rpc.make(ORCHESTRATION_V2_WS_METHODS.stopWorkflow, {
  payload: OrchestrationV2RpcSchemas.stopWorkflow.input,
  success: OrchestrationV2RpcSchemas.stopWorkflow.output,
  error: Schema.Union([OrchestrationV2StopWorkflowError, EnvironmentAuthorizationError]),
});

const WsOrchestrationV2ForceStopThreadRpc = Rpc.make(ORCHESTRATION_V2_WS_METHODS.forceStopThread, {
  payload: OrchestrationV2RpcSchemas.forceStopThread.input,
  success: OrchestrationV2RpcSchemas.forceStopThread.output,
  error: Schema.Union([OrchestrationV2ForceStopThreadError, EnvironmentAuthorizationError]),
});

const WsOrchestrationV2GetWorkflowScriptRpc = Rpc.make(
  ORCHESTRATION_V2_WS_METHODS.getWorkflowScript,
  {
    payload: OrchestrationV2RpcSchemas.getWorkflowScript.input,
    success: OrchestrationV2RpcSchemas.getWorkflowScript.output,
    error: Schema.Union([OrchestrationGetWorkflowScriptError, EnvironmentAuthorizationError]),
  },
);

const WsOrchestrationV2GetNativeChildWorkRpc = Rpc.make(
  ORCHESTRATION_V2_WS_METHODS.getNativeChildWork,
  {
    payload: OrchestrationV2RpcSchemas.getNativeChildWork.input,
    success: OrchestrationV2RpcSchemas.getNativeChildWork.output,
    error: Schema.Union([OrchestrationV2GetNativeChildWorkError, EnvironmentAuthorizationError]),
  },
);

const WsOrchestrationV2GetTurnItemRpc = Rpc.make(ORCHESTRATION_V2_WS_METHODS.getTurnItem, {
  payload: OrchestrationV2RpcSchemas.getTurnItem.input,
  success: OrchestrationV2RpcSchemas.getTurnItem.output,
  error: Schema.Union([OrchestrationV2GetThreadProjectionError, EnvironmentAuthorizationError]),
});

const WsOrchestrationV2LaunchThreadRpc = Rpc.make(ORCHESTRATION_V2_WS_METHODS.launchThread, {
  payload: OrchestrationV2RpcSchemas.launchThread.input,
  success: OrchestrationV2RpcSchemas.launchThread.output,
  error: Schema.Union([OrchestrationV2ThreadLaunchError, EnvironmentAuthorizationError]),
});

export const WsOrchestrationV2SubscribeShellRpc = Rpc.make(
  ORCHESTRATION_V2_WS_METHODS.subscribeShell,
  {
    payload: OrchestrationV2RpcSchemas.subscribeShell.input,
    success: OrchestrationV2RpcSchemas.subscribeShell.output,
    error: Schema.Union([OrchestrationV2GetShellSnapshotError, EnvironmentAuthorizationError]),
    stream: true,
  },
);

const WsOrchestrationV2SubscribeThreadRpc = Rpc.make(ORCHESTRATION_V2_WS_METHODS.subscribeThread, {
  payload: OrchestrationV2RpcSchemas.subscribeThread.input,
  success: OrchestrationV2RpcSchemas.subscribeThread.output,
  error: Schema.Union([OrchestrationV2GetThreadProjectionError, EnvironmentAuthorizationError]),
  stream: true,
});

const WsOrchestrationV2SubscribeCommandOutputRpc = Rpc.make(
  ORCHESTRATION_V2_WS_METHODS.subscribeCommandOutput,
  {
    payload: OrchestrationV2RpcSchemas.subscribeCommandOutput.input,
    success: OrchestrationV2RpcSchemas.subscribeCommandOutput.output,
    error: Schema.Union([OrchestrationV2CommandOutputError, EnvironmentAuthorizationError]),
    stream: true,
  },
);

const WsOrchestrationV2SubscribePromptSuggestionRpc = Rpc.make(
  ORCHESTRATION_V2_WS_METHODS.subscribePromptSuggestion,
  {
    payload: OrchestrationV2RpcSchemas.subscribePromptSuggestion.input,
    success: OrchestrationV2RpcSchemas.subscribePromptSuggestion.output,
    error: EnvironmentAuthorizationError,
    stream: true,
  },
);

const WsSubscribeTerminalMetadataRpc = Rpc.make(WS_METHODS.subscribeTerminalMetadata, {
  payload: Schema.Struct({}),
  success: TerminalMetadataStreamEvent,
  error: EnvironmentAuthorizationError,
  stream: true,
});

export const WsSubscribeServerConfigRpc = Rpc.make(WS_METHODS.subscribeServerConfig, {
  payload: Schema.Struct({
    /** Skip keybinding rules and updates for clients without a keybinding UI. */
    omitKeybindings: Schema.optional(Schema.Boolean),
    /** Send only keybinding rules that differ from defaults when `keybindingsDefaultsDigest` matches. */
    keybindingsOverridesOnly: Schema.optional(Schema.Boolean),
    /** Compiled digest of client default keybindings; mismatches fall back to full keybindings. */
    keybindingsDefaultsDigest: Schema.optional(TrimmedNonEmptyString),
    /** Strip default `ServerSettings` fields (`compactSnapshot` / `settingsPatched`) when `settingsDefaultsDigest` matches. */
    sparseSettings: Schema.optional(Schema.Boolean),
    /** Compiled digest of client default `ServerSettings`; mismatches fall back to full settings. */
    settingsDefaultsDigest: Schema.optional(TrimmedNonEmptyString),
    /** Opt-in protects older clients that reject unknown theme event types. */
    environmentThemes: Schema.optional(Schema.Boolean),
    usageLimitSources: Schema.optional(Schema.Boolean),
    hostPressure: Schema.optional(Schema.Boolean),
    /** Advertise client handling before the server offers /usage-limits, or older clients send it as a prompt. */
    usageLimitsCommand: Schema.optional(Schema.Boolean),
    /** Omit per-cwd provider snapshots; the client fetches its cwd through `server.refreshProviders`. */
    workspaceSnapshotsOnDemand: Schema.optional(Schema.Boolean),
    /** With on-demand snapshots, also omit machine slash commands and skills a cwd snapshot replaces. */
    providerCatalogsOnDemand: Schema.optional(Schema.Boolean),
    /**
     * With on-demand catalogs, send a `catalogDigest` in place of the machine slash command names
     * and skills. The client keeps the lists it holds and loads new ones with a cwd snapshot.
     */
    providerCatalogDigests: Schema.optional(Schema.Boolean),
    /** Send provider changes as `providerStatusDeltas`; older clients reject the event type. */
    providerStatusDeltas: Schema.optional(Schema.Boolean),
    /**
     * Send model option descriptors that repeat once, in `modelCapabilityProfiles`, with the models
     * pointing at them by `optionProfileId`. A snapshot that uses it arrives as `compactSnapshot`.
     */
    modelCapabilityProfiles: Schema.optional(Schema.Boolean),
    /** Send late open/endpoint discovery as `discoveryUpdated`; older clients reject the event type. */
    discoveryDeltas: Schema.optional(Schema.Boolean),
    /** Send checkedAt-only provider and usage-limit polls as `checkStampsUpdated`; older clients reject the event type. */
    checkStampDeltas: Schema.optional(Schema.Boolean),
    /**
     * Digest from `serverConfigSnapshotDigest` of the `ServerConfig` this client already holds.
     * When it matches, the server replies with `snapshotUnchanged` instead of resending the
     * snapshot; older servers ignore it and send the full snapshot.
     */
    knownConfigDigest: Schema.optional(TrimmedNonEmptyString),
  }),
  success: ServerConfigStreamEvent,
  error: Schema.Union([KeybindingsConfigError, ServerSettingsError, EnvironmentAuthorizationError]),
  stream: true,
});

const WsSubscribeServerLifecycleRpc = Rpc.make(WS_METHODS.subscribeServerLifecycle, {
  payload: Schema.Struct({}),
  success: ServerLifecycleStreamEvent,
  error: EnvironmentAuthorizationError,
  stream: true,
});

const WsWorkflowsSubscribeRpc = Rpc.make(WS_METHODS.workflowsSubscribe, {
  payload: WorkflowRunsSubscribeInput,
  success: WorkflowRunsUpdate,
  error: EnvironmentAuthorizationError,
  stream: true,
});

const WsWorkflowsCountsRpc = Rpc.make(WS_METHODS.workflowsCounts, {
  payload: WorkflowRunsSubscribeInput,
  success: WorkflowCounts,
  error: EnvironmentAuthorizationError,
  stream: true,
});

const WsWorkflowsGetRpc = Rpc.make(WS_METHODS.workflowsGet, {
  payload: WorkflowRunGetInput,
  success: WorkflowRunDetail,
  error: Schema.Union([WorkflowRequestError, EnvironmentAuthorizationError]),
});

const WsWorkflowsAboutRpc = Rpc.make(WS_METHODS.workflowsAbout, {
  payload: WorkflowRunsAboutInput,
  success: WorkflowRunsAbout,
  error: Schema.Union([WorkflowRequestError, EnvironmentAuthorizationError]),
});

const WsWorkflowsAnswerRpc = Rpc.make(WS_METHODS.workflowsAnswer, {
  payload: WorkflowAnswerInput,
  error: Schema.Union([WorkflowRequestError, EnvironmentAuthorizationError]),
});

const WsWorkflowsResumeRpc = Rpc.make(WS_METHODS.workflowsResume, {
  payload: WorkflowRunResumeInput,
  error: Schema.Union([WorkflowRequestError, EnvironmentAuthorizationError]),
});

const WsWorkflowsCancelRpc = Rpc.make(WS_METHODS.workflowsCancel, {
  payload: WorkflowRunCancelInput,
  error: Schema.Union([WorkflowRequestError, EnvironmentAuthorizationError]),
});

const WsWorkflowsGetDefinitionRpc = Rpc.make(WS_METHODS.workflowsGetDefinition, {
  payload: WorkflowDefinitionGetInput,
  success: WorkflowDefinitionFiles,
  error: EnvironmentAuthorizationError,
});

const WsWorkflowsSaveDefinitionRpc = Rpc.make(WS_METHODS.workflowsSaveDefinition, {
  payload: WorkflowDefinitionSaveInput,
  success: WorkflowDefinitionChangeResult,
  error: EnvironmentAuthorizationError,
});

const WsWorkflowsDeleteDefinitionRpc = Rpc.make(WS_METHODS.workflowsDeleteDefinition, {
  payload: WorkflowDefinitionDeleteInput,
  success: WorkflowDefinitionChangeResult,
  error: EnvironmentAuthorizationError,
});

const WsScheduledTasksSubscribeRpc = Rpc.make(WS_METHODS.scheduledTasksSubscribe, {
  payload: ScheduledTaskListInput,
  success: ScheduledTaskListResult,
  error: Schema.Union([ScheduledTaskError, EnvironmentAuthorizationError]),
  stream: true,
});

const WsScheduledTasksUpsertRpc = Rpc.make(WS_METHODS.scheduledTasksUpsert, {
  payload: ScheduledTaskUpsertInput,
  success: ScheduledTaskMutationResult,
  error: Schema.Union([ScheduledTaskError, EnvironmentAuthorizationError]),
});

const WsScheduledTasksSetEnabledRpc = Rpc.make(WS_METHODS.scheduledTasksSetEnabled, {
  payload: ScheduledTaskSetEnabledInput,
  success: ScheduledTaskMutationResult,
  error: Schema.Union([ScheduledTaskError, EnvironmentAuthorizationError]),
});

const WsScheduledTasksDeleteRpc = Rpc.make(WS_METHODS.scheduledTasksDelete, {
  payload: ScheduledTaskDeleteInput,
  success: ScheduledTaskDeleteResult,
  error: Schema.Union([ScheduledTaskError, EnvironmentAuthorizationError]),
});

const WsScheduledTasksRunNowRpc = Rpc.make(WS_METHODS.scheduledTasksRunNow, {
  payload: ScheduledTaskRunNowInput,
  success: ScheduledTaskRunNowResult,
  error: Schema.Union([ScheduledTaskError, EnvironmentAuthorizationError]),
});

const WsScheduledTasksRotateWebhookTokenRpc = Rpc.make(
  WS_METHODS.scheduledTasksRotateWebhookToken,
  {
    payload: ScheduledTaskRotateWebhookTokenInput,
    success: ScheduledTaskMutationResult,
    error: Schema.Union([ScheduledTaskError, EnvironmentAuthorizationError]),
  },
);

const WsHomeWidgetsSubscribeRpc = Rpc.make(WS_METHODS.homeWidgetsSubscribe, {
  payload: HomeWidgetListInput,
  success: HomeWidgetListResult,
  error: Schema.Union([HomeWidgetError, EnvironmentAuthorizationError]),
  stream: true,
});

const WsHomeWidgetsDeleteRpc = Rpc.make(WS_METHODS.homeWidgetsDelete, {
  payload: HomeWidgetDeleteInput,
  success: HomeWidgetDeleteResult,
  error: Schema.Union([HomeWidgetError, EnvironmentAuthorizationError]),
});

const WsHomeWidgetsApplyEditsRpc = Rpc.make(WS_METHODS.homeWidgetsApplyEdits, {
  payload: HomeWidgetApplyEditsInput,
  success: HomeWidgetApplyEditsResult,
  error: Schema.Union([HomeWidgetError, EnvironmentAuthorizationError]),
});

const WsGuestShareCreateRpc = Rpc.make(WS_METHODS.guestShareCreate, {
  payload: GuestShareCreateInput,
  success: GuestShareCreateResult,
  error: Schema.Union([GuestShareCreateError, EnvironmentAuthorizationError]),
});

const WsSecretsAnswerRequestRpc = Rpc.make(WS_METHODS.secretsAnswerRequest, {
  payload: SecretRequestAnswerInput,
  error: Schema.Union([SecretRequestError, EnvironmentAuthorizationError]),
});

const WsSecretsStorePastedRpc = Rpc.make(WS_METHODS.secretsStorePasted, {
  payload: SecretStorePastedInput,
  success: SecretStorePastedResult,
  error: Schema.Union([SecretRequestError, EnvironmentAuthorizationError]),
});

const WsAgentFeedbackAnswerRequestRpc = Rpc.make(WS_METHODS.agentFeedbackAnswerRequest, {
  payload: AgentFeedbackAnswerInput,
  error: Schema.Union([AgentFeedbackRequestError, EnvironmentAuthorizationError]),
});

const OpenBotBotRpcError = Schema.Union([OpenBotBotError, EnvironmentAuthorizationError]);

const WsOpenBotVoiceLiveRpc = Rpc.make(WS_METHODS.openbotVoiceLive, {
  payload: OpenBotVoiceInput,
  success: OpenBotVoiceEvent,
  error: OpenBotBotRpcError,
  stream: true,
});

const WsOpenBotBotsSubscribeRpc = Rpc.make(WS_METHODS.openbotBotsSubscribe, {
  payload: Schema.Struct({}),
  success: OpenBotBotList,
  error: OpenBotBotRpcError,
  stream: true,
});

const WsOpenBotGenerateProfileRpc = Rpc.make(WS_METHODS.openbotGenerateProfile, {
  payload: OpenBotGenerateProfileInput,
  success: OpenBotProfileDraft,
  error: OpenBotBotRpcError,
});

const WsOpenBotBotsCreateRpc = Rpc.make(WS_METHODS.openbotBotsCreate, {
  payload: OpenBotBotCreateInput,
  success: OpenBotBot,
  error: OpenBotBotRpcError,
});

const WsOpenBotBotsUpdateRpc = Rpc.make(WS_METHODS.openbotBotsUpdate, {
  payload: OpenBotBotUpdateInput,
  success: OpenBotBot,
  error: OpenBotBotRpcError,
});

const WsOpenBotBotsRemoveRpc = Rpc.make(WS_METHODS.openbotBotsRemove, {
  payload: OpenBotBotRef,
  success: OpenBotBotRef,
  error: OpenBotBotRpcError,
});

const WsOpenBotBotsPurgeRpc = Rpc.make(WS_METHODS.openbotBotsPurge, {
  payload: OpenBotBotPurgeInput,
  success: OpenBotBotPurgeResult,
  error: OpenBotBotRpcError,
});

const WsOpenBotBotsSetMutedRpc = Rpc.make(WS_METHODS.openbotBotsSetMuted, {
  payload: Schema.Struct({
    ...OpenBotBotRef.fields,
    /** Mute notifications for the current viewer or restore the host default. */
    muted: Schema.optionalKey(Schema.Boolean),
    /** Full per-bot notification level override; null clears back to host default. */
    level: Schema.optionalKey(Schema.NullOr(OpenBotNotificationLevel)),
  }),
  success: OpenBotBotRef,
  error: OpenBotBotRpcError,
});

const WsOpenBotBotsSetHiddenRpc = Rpc.make(WS_METHODS.openbotBotsSetHidden, {
  payload: Schema.Struct({
    ...OpenBotBotRef.fields,
    /** Hide or show the bot without stopping its work. */
    hidden: Schema.Boolean,
  }),
  success: OpenBotBot,
  error: OpenBotBotRpcError,
});

const WsOpenBotBotsRestoreRpc = Rpc.make(WS_METHODS.openbotBotsRestore, {
  payload: OpenBotBotRef,
  success: OpenBotBot,
  error: OpenBotBotRpcError,
});

const WsOpenBotBotsReadInstructionsRpc = Rpc.make(WS_METHODS.openbotBotsReadInstructions, {
  payload: OpenBotBotRef,
  success: OpenBotInstructions,
  error: OpenBotBotRpcError,
});

const WsOpenBotBotsSaveInstructionsRpc = Rpc.make(WS_METHODS.openbotBotsSaveInstructions, {
  payload: OpenBotInstructionsSaveInput,
  success: OpenBotInstructions,
  error: OpenBotBotRpcError,
});

const WsOpenBotImportRpc = Rpc.make(WS_METHODS.openbotImport, {
  payload: OpenBotImportInput,
  success: OpenBotImportResult,
  error: OpenBotBotRpcError,
});

const WsOpenBotMarketplaceRpc = Rpc.make(WS_METHODS.openbotMarketplace, {
  payload: OpenBotMarketplaceInput,
  success: OpenBotMarketplaceResult,
  error: OpenBotBotRpcError,
});
const WsOpenBotGithubSkillsRpc = Rpc.make(WS_METHODS.openbotGithubSkills, {
  payload: Schema.Struct({ link: TrimmedNonEmptyString.check(Schema.isMaxLength(2048)) }),
  success: OpenBotGithubSkills,
  error: OpenBotBotRpcError,
});
const WsOpenBotReadSkillRpc = Rpc.make(WS_METHODS.openbotReadSkill, {
  payload: OpenBotSkillRef,
  success: OpenBotSkillText,
  error: OpenBotBotRpcError,
});
const WsOpenBotSkillsRpc = Rpc.make(WS_METHODS.openbotSkills, {
  payload: OpenBotBotRef,
  success: OpenBotSkills,
  error: OpenBotBotRpcError,
  stream: true,
});
const WsOpenBotSkillChangeRpc = Rpc.make(WS_METHODS.openbotSkillChange, {
  payload: OpenBotSkillChange,
  success: OpenBotBotRef,
  error: OpenBotBotRpcError,
});
const WsOpenBotBotsMemoriesRpc = Rpc.make(WS_METHODS.openbotBotsMemories, {
  payload: OpenBotBotRef,
  success: OpenBotBotMemories,
  error: OpenBotBotRpcError,
  stream: true,
});

const WsOpenBotBotsMemoryRpc = Rpc.make(WS_METHODS.openbotBotsMemory, {
  payload: OpenBotBotMemoryInput,
  success: OpenBotBotRef,
  error: OpenBotBotRpcError,
});

const OpenBotChannelRpcError = Schema.Union([OpenBotChannelError, EnvironmentAuthorizationError]);

const WsOpenBotMessageStateRpc = Rpc.make(WS_METHODS.openbotMessageState, {
  payload: OpenBotChatRef,
  success: OpenBotMessageState,
  error: OpenBotChannelRpcError,
  stream: true,
});
const WsOpenBotMessageChangeRpc = Rpc.make(WS_METHODS.openbotMessageChange, {
  payload: OpenBotMessageChange,
  success: OpenBotChatRef,
  error: OpenBotChannelRpcError,
});

const WsOpenBotUnreadRpc = Rpc.make(WS_METHODS.openbotUnread, {
  payload: Schema.Struct({}),
  success: Schema.Array(OpenBotUnreadMarker),
  error: OpenBotChannelRpcError,
  stream: true,
});
const WsOpenBotUnreadChangeRpc = Rpc.make(WS_METHODS.openbotUnreadChange, {
  payload: OpenBotUnreadChange,
  success: OpenBotChatRef,
  error: OpenBotChannelRpcError,
});
const WsOpenBotRoutineCalendarRpc = Rpc.make(WS_METHODS.openbotRoutineCalendar, {
  payload: OpenBotRoutineCalendarInput,
  success: OpenBotRoutineCalendar,
  error: OpenBotChannelRpcError,
  stream: true,
});
const WsOpenBotWorkflowsRpc = Rpc.make(WS_METHODS.openbotWorkflows, {
  payload: Schema.Struct({}),
  success: OpenBotWorkflows,
  error: OpenBotChannelRpcError,
  stream: true,
});
const WsOpenBotWorkflowDetailRpc = Rpc.make(WS_METHODS.openbotWorkflowDetail, {
  payload: OpenBotWorkflowRef,
  success: OpenBotWorkflowDetail,
  error: OpenBotChannelRpcError,
  stream: true,
});
const WsOpenBotWorkflowRunsRpc = Rpc.make(WS_METHODS.openbotWorkflowRuns, {
  payload: OpenBotWorkflowRef,
  success: OpenBotWorkflowRuns,
  error: OpenBotChannelRpcError,
  stream: true,
});
const WsOpenBotWorkflowActionRpc = Rpc.make(WS_METHODS.openbotWorkflowAction, {
  payload: OpenBotWorkflowAction,
  success: OpenBotWorkflowResult,
  error: OpenBotChannelRpcError,
});
const WsOpenBotVaultRpc = Rpc.make(WS_METHODS.openbotVault, {
  payload: Schema.Struct({}),
  success: OpenBotVaultSnapshot,
  error: OpenBotChannelRpcError,
  stream: true,
});
const WsOpenBotVaultActionRpc = Rpc.make(WS_METHODS.openbotVaultAction, {
  payload: OpenBotVaultAction,
  success: OpenBotVaultResult,
  error: OpenBotChannelRpcError,
});
const WsOpenBotCrmRpc = Rpc.make(WS_METHODS.openbotCrm, {
  payload: Schema.Struct({}),
  success: OpenBotCrmSnapshot,
  error: OpenBotChannelRpcError,
  stream: true,
});
const WsOpenBotCrmActionRpc = Rpc.make(WS_METHODS.openbotCrmAction, {
  payload: OpenBotCrmAction,
  success: OpenBotCrmResult,
  error: OpenBotChannelRpcError,
});
const WsOpenBotGitHubRpc = Rpc.make(WS_METHODS.openbotGitHub, {
  payload: Schema.Struct({}),
  success: OpenBotGitHubSnapshot,
  error: OpenBotChannelRpcError,
  stream: true,
});
const WsOpenBotGitHubActionRpc = Rpc.make(WS_METHODS.openbotGitHubAction, {
  payload: OpenBotGitHubAction,
  success: OpenBotGitHubSnapshot,
  error: OpenBotChannelRpcError,
});
const WsOpenBotMessagingRpc = Rpc.make(WS_METHODS.openbotMessaging, {
  payload: Schema.Struct({}),
  success: OpenBotMessagingSnapshot,
  error: OpenBotChannelRpcError,
  stream: true,
});
const WsOpenBotMessagingActionRpc = Rpc.make(WS_METHODS.openbotMessagingAction, {
  payload: OpenBotMessagingAction,
  success: OpenBotMessagingResult,
  error: OpenBotChannelRpcError,
});
const WsOpenBotEmailRpc = Rpc.make(WS_METHODS.openbotEmail, {
  payload: Schema.Struct({}),
  success: OpenBotEmailSnapshot,
  error: OpenBotChannelRpcError,
  stream: true,
});
const WsOpenBotEmailActionRpc = Rpc.make(WS_METHODS.openbotEmailAction, {
  payload: OpenBotEmailAction,
  success: OpenBotEmailResult,
  error: OpenBotChannelRpcError,
});
const WsOpenBotTransferRpc = Rpc.make(WS_METHODS.openbotTransfer, {
  payload: OpenBotTransferAction,
  success: OpenBotTransferResult,
  error: OpenBotBotRpcError,
});
const WsOpenBotComputerUseRpc = Rpc.make(WS_METHODS.openbotComputerUse, {
  payload: Schema.Struct({}),
  success: OpenBotComputerUseSnapshot,
  error: OpenBotChannelRpcError,
  stream: true,
});
const WsOpenBotComputerUseActionRpc = Rpc.make(WS_METHODS.openbotComputerUseAction, {
  payload: OpenBotComputerUseAction,
  success: OpenBotComputerUseResult,
  error: OpenBotChannelRpcError,
});
const WsOpenBotComputerActivityRpc = Rpc.make(WS_METHODS.openbotComputerActivity, {
  payload: OpenBotComputerActivityInput,
  success: OpenBotComputerActivityReport,
  error: OpenBotChannelRpcError,
});
const WsOpenBotWrappedSummaryRpc = Rpc.make(WS_METHODS.openbotWrappedSummary, {
  payload: OpenBotWrappedSummaryInput,
  success: OpenBotWrappedSummary,
  error: OpenBotChannelRpcError,
});

const WsOpenBotAgentAnalyticsRpc = Rpc.make(WS_METHODS.openbotAgentAnalytics, {
  payload: OpenBotAgentAnalyticsInput,
  success: OpenBotAgentAnalytics,
  error: OpenBotChannelRpcError,
});

const WsOpenBotHostAnalyticsRpc = Rpc.make(WS_METHODS.openbotHostAnalytics, {
  payload: OpenBotHostAnalyticsInput,
  success: OpenBotHostAnalytics,
  error: OpenBotChannelRpcError,
});

const WsOpenBotMemberMessageStatsRpc = Rpc.make(WS_METHODS.openbotMemberMessageStats, {
  payload: OpenBotMemberMessageStatsInput,
  success: OpenBotMemberMessageStats,
  error: OpenBotChannelRpcError,
});
const WsOpenBotDashboardPagesRpc = Rpc.make(WS_METHODS.openbotDashboardPages, {
  payload: Schema.Struct({}),
  success: OpenBotDashboardPageList,
  error: OpenBotChannelRpcError,
  stream: true,
});
const WsOpenBotDashboardPagesActionRpc = Rpc.make(WS_METHODS.openbotDashboardPagesAction, {
  payload: OpenBotDashboardPageAction,
  success: OpenBotDashboardPageResult,
  error: OpenBotChannelRpcError,
});
const WsOpenBotWidgetsRpc = Rpc.make(WS_METHODS.openbotWidgets, {
  payload: Schema.Struct({}),
  success: OpenBotCustomWidgetsSnapshot,
  error: OpenBotChannelRpcError,
  stream: true,
});
const WsOpenBotWidgetsActionRpc = Rpc.make(WS_METHODS.openbotWidgetsAction, {
  payload: OpenBotCustomWidgetAction,
  success: OpenBotCustomWidgetResult,
  error: OpenBotChannelRpcError,
});
const WsOpenBotAgentExtrasRpc = Rpc.make(WS_METHODS.openbotAgentExtras, {
  payload: Schema.Struct({}),
  success: OpenBotAgentExtrasSnapshot,
  error: OpenBotChannelRpcError,
  stream: true,
});
const WsOpenBotAgentExtrasActionRpc = Rpc.make(WS_METHODS.openbotAgentExtrasAction, {
  payload: OpenBotAgentExtrasAction,
  success: OpenBotAgentExtrasResult,
  error: OpenBotChannelRpcError,
});
const WsOpenBotAskUiRpc = Rpc.make(WS_METHODS.openbotAskUi, {
  payload: Schema.Struct({}),
  success: OpenBotAskUiSnapshot,
  error: OpenBotChannelRpcError,
  stream: true,
});
const WsOpenBotAskUiActionRpc = Rpc.make(WS_METHODS.openbotAskUiAction, {
  payload: OpenBotAskUiAction,
  success: OpenBotAskUiResult,
  error: OpenBotChannelRpcError,
});
const WsOpenBotAgentTasksRpc = Rpc.make(WS_METHODS.openbotAgentTasks, {
  payload: Schema.Struct({}),
  success: OpenBotAgentTasksSnapshot,
  error: OpenBotChannelRpcError,
  stream: true,
});
const WsOpenBotAgentTaskActionRpc = Rpc.make(WS_METHODS.openbotAgentTaskAction, {
  payload: OpenBotAgentTaskAction,
  success: OpenBotAgentTaskResult,
  error: OpenBotChannelRpcError,
});
const WsOpenBotConversationSearchRpc = Rpc.make(WS_METHODS.openbotConversationSearch, {
  payload: OpenBotConversationSearchInput,
  success: OpenBotConversationSearchResult,
  error: OpenBotChannelRpcError,
});
const WsOpenBotMcpAccessRpc = Rpc.make(WS_METHODS.openbotMcpAccess, {
  payload: Schema.Struct({}),
  success: OpenBotMcpAccessState,
  error: OpenBotChannelRpcError,
  stream: true,
});
const WsOpenBotMcpAccessActionRpc = Rpc.make(WS_METHODS.openbotMcpAccessAction, {
  payload: OpenBotMcpAccessAction,
  success: OpenBotMcpAccessResult,
  error: OpenBotChannelRpcError,
});
const WsOpenBotClientComputerRpc = Rpc.make(WS_METHODS.openbotClientComputer, {
  payload: Schema.Struct({}),
  success: OpenBotClientComputerSnapshot,
  error: OpenBotChannelRpcError,
  stream: true,
});
const WsOpenBotClientComputerActionRpc = Rpc.make(WS_METHODS.openbotClientComputerAction, {
  payload: OpenBotClientComputerAction,
  success: OpenBotClientComputerResult,
  error: OpenBotChannelRpcError,
});
const WsOpenBotRoutineResultsRpc = Rpc.make(WS_METHODS.openbotRoutineResults, {
  payload: Schema.Struct({}),
  success: OpenBotRoutineResultsSnapshot,
  error: OpenBotChannelRpcError,
  stream: true,
});
const WsOpenBotRoutineResultsActionRpc = Rpc.make(WS_METHODS.openbotRoutineResultsAction, {
  payload: OpenBotRoutineResultAction,
  success: OpenBotRoutineResultResult,
  error: OpenBotChannelRpcError,
});
const WsOpenBotRoutineFlowsRpc = Rpc.make(WS_METHODS.openbotRoutineFlows, {
  payload: OpenBotRoutineFlowsInput,
  success: OpenBotRoutineFlowCanvas,
  error: OpenBotChannelRpcError,
  stream: true,
});
const WsOpenBotRoutineFlowsActionRpc = Rpc.make(WS_METHODS.openbotRoutineFlowsAction, {
  payload: OpenBotRoutineFlowAction,
  success: OpenBotRoutineFlowResult,
  error: OpenBotChannelRpcError,
});
const WsOpenBotLibraryRpc = Rpc.make(WS_METHODS.openbotLibrary, {
  payload: Schema.Struct({}),
  success: OpenBotLibrarySnapshot,
  error: OpenBotChannelRpcError,
  stream: true,
});
const WsOpenBotLibraryActionRpc = Rpc.make(WS_METHODS.openbotLibraryAction, {
  payload: OpenBotLibraryAction,
  success: OpenBotLibraryResult,
  error: OpenBotChannelRpcError,
});
const WsOpenBotAdminPoliciesRpc = Rpc.make(WS_METHODS.openbotAdminPolicies, {
  payload: Schema.Struct({}),
  success: OpenBotAdminPoliciesSnapshot,
  error: OpenBotChannelRpcError,
  stream: true,
});
const WsOpenBotAdminPoliciesActionRpc = Rpc.make(WS_METHODS.openbotAdminPoliciesAction, {
  payload: OpenBotAdminPoliciesAction,
  success: OpenBotAdminPoliciesResult,
  error: OpenBotChannelRpcError,
});
const WsOpenBotBrowserProfilesRpc = Rpc.make(WS_METHODS.openbotBrowserProfiles, {
  payload: Schema.Struct({}),
  success: OpenBotBrowserProfilesSnapshot,
  error: OpenBotChannelRpcError,
  stream: true,
});
const WsOpenBotBrowserProfilesActionRpc = Rpc.make(WS_METHODS.openbotBrowserProfilesAction, {
  payload: OpenBotBrowserProfilesAction,
  success: OpenBotBrowserProfilesResult,
  error: OpenBotChannelRpcError,
});
const WsOpenBotGoogleAppsRpc = Rpc.make(WS_METHODS.openbotGoogleApps, {
  payload: Schema.Struct({}),
  success: OpenBotGoogleAppsSnapshot,
  error: OpenBotChannelRpcError,
  stream: true,
});
const WsOpenBotGoogleAppsActionRpc = Rpc.make(WS_METHODS.openbotGoogleAppsAction, {
  payload: OpenBotGoogleAppsAction,
  success: OpenBotGoogleAppsResult,
  error: OpenBotChannelRpcError,
});
const WsOpenBotSideQuestionRpc = Rpc.make(WS_METHODS.openbotSideQuestion, {
  payload: OpenBotSideQuestionInput,
  success: OpenBotSideQuestionResult,
  error: OpenBotChannelRpcError,
});
const WsOpenBotQueueActionRpc = Rpc.make(WS_METHODS.openbotQueueAction, {
  payload: OpenBotQueueAction,
  success: OpenBotQueueResult,
  error: OpenBotChannelRpcError,
});
const WsOpenBotApprovalAutomationRpc = Rpc.make(WS_METHODS.openbotApprovalAutomation, {
  payload: Schema.Struct({}),
  success: OpenBotApprovalAutomationSnapshot,
  error: OpenBotChannelRpcError,
  stream: true,
});
const WsOpenBotApprovalAutomationActionRpc = Rpc.make(WS_METHODS.openbotApprovalAutomationAction, {
  payload: OpenBotApprovalAutomationAction,
  success: OpenBotApprovalAutomationResult,
  error: OpenBotChannelRpcError,
});
const WsOpenBotContextActionRpc = Rpc.make(WS_METHODS.openbotContextAction, {
  payload: OpenBotContextAction,
  success: OpenBotContextResult,
  error: OpenBotChannelRpcError,
});
const WsOpenBotAccessRpc = Rpc.make(WS_METHODS.openbotAccess, {
  payload: Schema.Struct({}),
  success: OpenBotAccessSnapshot,
  error: OpenBotChannelRpcError,
  stream: true,
});
const WsOpenBotAccessActionRpc = Rpc.make(WS_METHODS.openbotAccessAction, {
  payload: OpenBotAccessAction,
  success: OpenBotAccessResult,
  error: OpenBotChannelRpcError,
});

const WsOpenBotNotificationRulesRpc = Rpc.make(WS_METHODS.openbotNotificationRules, {
  success: OpenBotNotificationRulesSnapshot,
  error: OpenBotChannelRpcError,
  stream: true,
});

const WsOpenBotNotificationRulesActionRpc = Rpc.make(WS_METHODS.openbotNotificationRulesAction, {
  payload: OpenBotNotificationRulesAction,
  success: OpenBotNotificationRulesResult,
  error: OpenBotChannelRpcError,
});

const WsOpenBotAttentionRpc = Rpc.make(WS_METHODS.openbotAttention, {
  success: OpenBotAttentionSnapshot,
  error: OpenBotChannelRpcError,
  stream: true,
});

const WsOpenBotAttentionActionRpc = Rpc.make(WS_METHODS.openbotAttentionAction, {
  payload: OpenBotAttentionAction,
  success: OpenBotAttentionResult,
  error: OpenBotChannelRpcError,
});
const WsOpenBotClientBrowserRpc = Rpc.make(WS_METHODS.openbotClientBrowser, {
  payload: Schema.Struct({}),
  success: OpenBotClientBrowserSnapshot,
  error: OpenBotChannelRpcError,
  stream: true,
});
const WsOpenBotClientBrowserActionRpc = Rpc.make(WS_METHODS.openbotClientBrowserAction, {
  payload: OpenBotClientBrowserAction,
  success: OpenBotClientBrowserResult,
  error: OpenBotChannelRpcError,
});
const WsOpenBotMobileBridgeRpc = Rpc.make(WS_METHODS.openbotMobileBridge, {
  payload: Schema.Struct({}),
  success: OpenBotMobileBridgeSnapshot,
  error: OpenBotChannelRpcError,
  stream: true,
});
const WsOpenBotMobileBridgeActionRpc = Rpc.make(WS_METHODS.openbotMobileBridgeAction, {
  payload: OpenBotMobileBridgeAction,
  success: OpenBotMobileBridgeResult,
  error: OpenBotChannelRpcError,
});
const WsOpenBotFollowUpsRpc = Rpc.make(WS_METHODS.openbotFollowUps, {
  payload: Schema.Struct({}),
  success: OpenBotFollowUpsSnapshot,
  error: OpenBotChannelRpcError,
  stream: true,
});
const WsOpenBotFollowUpsActionRpc = Rpc.make(WS_METHODS.openbotFollowUpsAction, {
  payload: OpenBotFollowUpsAction,
  success: OpenBotFollowUpsResult,
  error: OpenBotChannelRpcError,
});
const WsOpenBotOutlookRpc = Rpc.make(WS_METHODS.openbotOutlook, {
  payload: Schema.Struct({}),
  success: OpenBotOutlookSnapshot,
  error: OpenBotChannelRpcError,
  stream: true,
});
const WsOpenBotOutlookActionRpc = Rpc.make(WS_METHODS.openbotOutlookAction, {
  payload: OpenBotOutlookAction,
  success: OpenBotOutlookResult,
  error: OpenBotChannelRpcError,
});
const WsOpenBotArchivedThreadsRpc = Rpc.make(WS_METHODS.openbotArchivedThreads, {
  payload: Schema.Struct({}),
  success: OpenBotArchivedThreadsSnapshot,
  error: OpenBotChannelRpcError,
  stream: true,
});
const WsOpenBotArchivedThreadsActionRpc = Rpc.make(WS_METHODS.openbotArchivedThreadsAction, {
  payload: OpenBotArchivedThreadsAction,
  success: OpenBotArchivedThreadsResult,
  error: OpenBotChannelRpcError,
});
const WsOpenBotSpreadsheetActionRpc = Rpc.make(WS_METHODS.openbotSpreadsheetAction, {
  payload: OpenBotSpreadsheetAction,
  success: OpenBotSpreadsheetResult,
  error: OpenBotChannelRpcError,
});
const WsOpenBotMeetRpc = Rpc.make(WS_METHODS.openbotMeet, {
  payload: Schema.Struct({}),
  success: OpenBotMeetSnapshot,
  error: OpenBotChannelRpcError,
  stream: true,
});
const WsOpenBotMeetActionRpc = Rpc.make(WS_METHODS.openbotMeetAction, {
  payload: OpenBotMeetAction,
  success: OpenBotMeetResult,
  error: OpenBotChannelRpcError,
});
const RemoteDesktopRpcError = Schema.Union([RemoteDesktopError, EnvironmentAuthorizationError]);
const WsRemoteDesktopSnapshotRpc = Rpc.make(WS_METHODS.remoteDesktopSnapshot, {
  payload: Schema.Struct({}),
  success: RemoteDesktopSnapshot,
  error: RemoteDesktopRpcError,
  stream: true,
});
const WsRemoteDesktopActionRpc = Rpc.make(WS_METHODS.remoteDesktopAction, {
  payload: RemoteDesktopAction,
  success: RemoteDesktopActionResult,
  error: RemoteDesktopRpcError,
});
const DeviceManagementRpcError = Schema.Union([
  DeviceManagementError,
  EnvironmentAuthorizationError,
]);
const WsDeviceManagementSnapshotRpc = Rpc.make(WS_METHODS.deviceManagementSnapshot, {
  payload: Schema.Struct({}),
  success: DeviceManagementSnapshot,
  error: DeviceManagementRpcError,
  stream: true,
});
const WsDeviceManagementActionRpc = Rpc.make(WS_METHODS.deviceManagementAction, {
  payload: DeviceManagementAction,
  success: DeviceManagementSnapshot,
  error: DeviceManagementRpcError,
});
const WsOpenBotExtensionsRpc = Rpc.make(WS_METHODS.openbotExtensions, {
  payload: Schema.Struct({}),
  success: OpenBotExtensionsSnapshot,
  error: OpenBotChannelRpcError,
  stream: true,
});
const AgentSkillsRpcError = Schema.Union([AgentSkillsError, EnvironmentAuthorizationError]);
const WsAgentSkillsActionRpc = Rpc.make(WS_METHODS.agentSkillsAction, {
  payload: AgentSkillsAction,
  success: AgentSkillsResult,
  error: AgentSkillsRpcError,
});
const WsOpenBotExtensionsActionRpc = Rpc.make(WS_METHODS.openbotExtensionsAction, {
  payload: OpenBotExtensionsAction,
  success: OpenBotExtensionsResult,
  error: OpenBotChannelRpcError,
});
const WsOpenBotWebhooksRpc = Rpc.make(WS_METHODS.openbotWebhooks, {
  payload: Schema.Struct({ target: OpenBotRoutineTarget }),
  success: OpenBotWebhooks,
  error: OpenBotChannelRpcError,
  stream: true,
});
const WsOpenBotWebhookChangeRpc = Rpc.make(WS_METHODS.openbotWebhookChange, {
  payload: OpenBotWebhookInput,
  success: OpenBotWebhookResult,
  error: OpenBotChannelRpcError,
});
const WsOpenBotRoutineFeedRpc = Rpc.make(WS_METHODS.openbotRoutineFeed, {
  payload: Schema.Struct({}),
  success: OpenBotRoutineFeed,
  error: OpenBotChannelRpcError,
  stream: true,
});
const WsOpenBotRoutineAutomationRpc = Rpc.make(WS_METHODS.openbotRoutineAutomation, {
  payload: OpenBotRoutineAutomationInput,
  success: Schema.NullOr(Schema.String),
  error: OpenBotChannelRpcError,
});
const WsOpenBotRoutineFeedChangeRpc = Rpc.make(WS_METHODS.openbotRoutineFeedChange, {
  payload: Schema.Struct({ action: OpenBotRoutineFeedAction }),
  success: Schema.Void,
  error: OpenBotChannelRpcError,
});
const WsOpenBotSharedTablesRpc = Rpc.make(WS_METHODS.openbotSharedTables, {
  payload: Schema.Struct({}),
  success: Schema.Array(OpenBotSharedTable),
  error: OpenBotChannelRpcError,
  stream: true,
});
const WsOpenBotDeleteSharedTableRpc = Rpc.make(WS_METHODS.openbotDeleteSharedTable, {
  payload: OpenBotDeleteSharedTable,
  success: Schema.Void,
  error: OpenBotChannelRpcError,
});
const WsOpenBotDashboardRpc = Rpc.make(WS_METHODS.openbotDashboard, {
  payload: Schema.Struct({}),
  success: OpenBotDashboard,
  error: OpenBotChannelRpcError,
  stream: true,
});
const WsOpenBotDashboardChangeRpc = Rpc.make(WS_METHODS.openbotDashboardChange, {
  payload: OpenBotDashboardAction,
  success: OpenBotDashboard,
  error: OpenBotChannelRpcError,
});
const WsOpenBotSidebarLayoutRpc = Rpc.make(WS_METHODS.openbotSidebarLayout, {
  payload: Schema.Struct({}),
  success: OpenBotSidebarLayout,
  error: OpenBotChannelRpcError,
  stream: true,
});
const WsOpenBotSidebarChangeRpc = Rpc.make(WS_METHODS.openbotSidebarChange, {
  payload: OpenBotSidebarAction,
  success: OpenBotSidebarLayout,
  error: OpenBotChannelRpcError,
});
const WsOpenBotSidebarPinsRpc = Rpc.make(WS_METHODS.openbotSidebarPins, {
  payload: Schema.Struct({}),
  success: OpenBotSidebarPins,
  error: OpenBotChannelRpcError,
  stream: true,
});
const WsOpenBotSidebarPinChangeRpc = Rpc.make(WS_METHODS.openbotSidebarPinChange, {
  payload: OpenBotSidebarPinChange,
  success: OpenBotSidebarPins,
  error: OpenBotChannelRpcError,
});
const WsOpenBotChannelsSubscribeRpc = Rpc.make(WS_METHODS.openbotChannelsSubscribe, {
  payload: Schema.Struct({}),
  success: OpenBotChannelList,
  error: OpenBotChannelRpcError,
  stream: true,
});

const WsOpenBotChannelSubscribeRpc = Rpc.make(WS_METHODS.openbotChannelSubscribe, {
  payload: OpenBotChannelRef,
  success: OpenBotChannelPage,
  error: OpenBotChannelRpcError,
  stream: true,
});

const WsOpenBotChannelOlderRpc = Rpc.make(WS_METHODS.openbotChannelOlder, {
  payload: OpenBotChannelOlderInput,
  success: OpenBotChannelPage,
  error: OpenBotChannelRpcError,
});

const WsOpenBotChannelSaveRpc = Rpc.make(WS_METHODS.openbotChannelSave, {
  payload: OpenBotChannelSaveInput,
  success: OpenBotChannel,
  error: OpenBotChannelRpcError,
});

const WsOpenBotChannelArchiveRpc = Rpc.make(WS_METHODS.openbotChannelArchive, {
  payload: OpenBotChannelRef,
  success: OpenBotChannelRef,
  error: OpenBotChannelRpcError,
});

const WsOpenBotChannelRestoreRpc = Rpc.make(WS_METHODS.openbotChannelRestore, {
  payload: OpenBotChannelRef,
  success: OpenBotChannelRef,
  error: OpenBotChannelRpcError,
});

const WsOpenBotChannelDeleteRpc = Rpc.make(WS_METHODS.openbotChannelDelete, {
  payload: OpenBotChannelRef,
  success: OpenBotChannelRef,
  error: OpenBotChannelRpcError,
});

const WsOpenBotChannelSendRpc = Rpc.make(WS_METHODS.openbotChannelSend, {
  payload: OpenBotChannelSendInput,
  success: OpenBotChannelRef,
  error: OpenBotChannelRpcError,
});

const WsOpenBotChannelTaskRpc = Rpc.make(WS_METHODS.openbotChannelTask, {
  payload: OpenBotChannelTaskInput,
  success: OpenBotChannelRef,
  error: OpenBotChannelRpcError,
});

const WsOpenBotChannelRetryRpc = Rpc.make(WS_METHODS.openbotChannelRetry, {
  payload: OpenBotChannelRetryInput,
  success: OpenBotChannelRef,
  error: OpenBotChannelRpcError,
});

const WsOpenBotChannelContextRpc = Rpc.make(WS_METHODS.openbotChannelContext, {
  payload: OpenBotChannelContextInput,
  success: OpenBotChannelRef,
  error: OpenBotChannelRpcError,
});

const WsOpenBotChannelImageRpc = Rpc.make(WS_METHODS.openbotChannelImage, {
  payload: OpenBotChannelImageInput,
  success: OpenBotChannelRef,
  error: OpenBotChannelRpcError,
});

const WsOpenBotChannelMemoriesRpc = Rpc.make(WS_METHODS.openbotChannelMemories, {
  payload: OpenBotChannelRef,
  success: OpenBotChannelMemories,
  error: OpenBotChannelRpcError,
  stream: true,
});

const WsOpenBotChannelMemoryRpc = Rpc.make(WS_METHODS.openbotChannelMemory, {
  payload: OpenBotChannelMemoryInput,
  success: OpenBotChannelRef,
  error: OpenBotChannelRpcError,
});

const WsOpenBotChannelFoldersRpc = Rpc.make(WS_METHODS.openbotChannelFolders, {
  payload: OpenBotFolderTarget,
  success: OpenBotChannelFolderList,
  error: OpenBotChannelRpcError,
});

const WsOpenBotChannelFolderRpc = Rpc.make(WS_METHODS.openbotChannelFolder, {
  payload: OpenBotChannelFolderInput,
  success: OpenBotChannelFolderChange,
  error: OpenBotChannelRpcError,
});

const WsOpenBotChannelRoutinesRpc = Rpc.make(WS_METHODS.openbotChannelRoutines, {
  payload: OpenBotRoutineTarget,
  success: OpenBotChannelRoutineList,
  error: OpenBotChannelRpcError,
  stream: true,
});

const WsOpenBotChannelRoutineRpc = Rpc.make(WS_METHODS.openbotChannelRoutine, {
  payload: OpenBotChannelRoutineInput,
  success: OpenBotRoutineTarget,
  error: OpenBotChannelRpcError,
});

const WsOpenBotChannelRoutineRunsRpc = Rpc.make(WS_METHODS.openbotChannelRoutineRuns, {
  payload: OpenBotChannelRoutineRunsInput,
  success: OpenBotChannelRoutineRuns,
  error: OpenBotChannelRpcError,
});

const WsOpenBotChannelReadRpc = Rpc.make(WS_METHODS.openbotChannelRead, {
  payload: OpenBotChannelReadInput,
  success: OpenBotChannelRef,
  error: OpenBotChannelRpcError,
});

const WsOpenBotChannelMessageMarksRpc = Rpc.make(WS_METHODS.openbotChannelMessageMarks, {
  payload: OpenBotChannelRef,
  success: OpenBotChannelMessageMarks,
  error: OpenBotChannelRpcError,
});

const WsOpenBotChannelMessageMarkRpc = Rpc.make(WS_METHODS.openbotChannelMessageMark, {
  payload: OpenBotChannelMessageMarkInput,
  success: OpenBotChannelMessageMarks,
  error: OpenBotChannelRpcError,
});

const WsOpenBotChannelDeleteMessageRpc = Rpc.make(WS_METHODS.openbotChannelDeleteMessage, {
  payload: OpenBotChannelMessageRef,
  success: OpenBotChannelRef,
  error: OpenBotChannelRpcError,
});

const WsScheduledTasksListWebhookDeliveriesRpc = Rpc.make(
  WS_METHODS.scheduledTasksListWebhookDeliveries,
  {
    payload: ScheduledTaskListWebhookDeliveriesInput,
    success: ScheduledTaskListWebhookDeliveriesResult,
    error: Schema.Union([ScheduledTaskError, EnvironmentAuthorizationError]),
  },
);

const WsScheduledTasksGetWebhookDeliveryRpc = Rpc.make(
  WS_METHODS.scheduledTasksGetWebhookDelivery,
  {
    payload: ScheduledTaskGetWebhookDeliveryInput,
    success: ScheduledTaskGetWebhookDeliveryResult,
    error: Schema.Union([ScheduledTaskError, EnvironmentAuthorizationError]),
  },
);

const WsSubscribeAuthAccessRpc = Rpc.make(WS_METHODS.subscribeAuthAccess, {
  payload: Schema.Struct({}),
  success: AuthAccessStreamEvent,
  error: Schema.Union([AuthAccessStreamError, EnvironmentAuthorizationError]),
  stream: true,
});

const WsSubscribeResourceTelemetryRpc = Rpc.make(WS_METHODS.subscribeResourceTelemetry, {
  payload: Schema.Struct({}),
  success: ResourceTelemetrySnapshot,
  error: EnvironmentAuthorizationError,
  stream: true,
});

export class RpcScopeAuthorization extends RpcMiddleware.Service<RpcScopeAuthorization>()(
  "t3/contracts/RpcScopeAuthorization",
  { error: EnvironmentAuthorizationError },
) {}

export const WsRpcGroup = RpcGroup.make(
  WsIssuesListRpc,
  WsIssuesSummariesRpc,
  WsIssuesDetailRpc,
  WsIssuesCommentsRpc,
  WsIssuesTemplatesRpc,
  WsIssuesCandidatesRpc,
  WsIssuesLinkedThreadsRpc,
  WsIssuesCreateRpc,
  WsIssuesCommentRpc,
  WsIssuesUpdateRpc,
  WsIssuesSetStateRpc,
  WsIssuesReactRpc,
  WsIssueTrackersListRpc,
  WsIssueTrackersConnectRpc,
  WsIssueTrackersBindProjectRpc,
  WsGuestShareCreateRpc,
  WsServerProbeRpc,
  WsServerGetConfigRpc,
  WsServerRefreshProvidersRpc,
  WsToolsListRpc,
  WsToolsAgentMcpServersRpc,
  WsServerUpdateProviderRpc,
  WsProviderConsumeResetCreditRpc,
  WsProviderAuthStartRpc,
  WsProviderAuthCompleteRpc,
  WsChatGptReconnectProfileRpc,
  WsChatGptImportProfileRpc,
  WsChatGptHandoffSubscribeRpc,
  WsProviderAuthRespondRpc,
  WsProviderAuthCancelRpc,
  WsProviderAuthRemoveMethodRpc,
  WsProviderAuthLogoutRpc,
  WsProviderAuthSubscribeRpc,
  WsProviderInstallStartRpc,
  WsProviderInstallCancelRpc,
  WsProviderInstallSubscribeRpc,
  WsProviderInstallRemoveRpc,
  WsServerUpdateServerRpc,
  WsServerGetNpmReleaseRpc,
  WsServerUpdateServerWithProgressRpc,
  WsServerCommitDesktopUpdateRpc,
  WsServerUpsertKeybindingRpc,
  WsServerRemoveKeybindingRpc,
  WsServerRunStorageCleanupRpc,
  WsServerGetStorageCleanupReportRpc,
  WsServerGetDatabaseStorageRpc,
  WsServerGetSettingsRpc,
  WsServerReclaimDatabaseSpaceRpc,
  WsServerGetT3ImportStatusRpc,
  WsServerImportFromT3Rpc,
  WsServerDismissT3ImportRpc,
  WsServerUpdateSettingsRpc,
  WsPeerLinksListRpc,
  WsPeerLinksNamesRpc,
  WsThreadHandoffOptionsRpc,
  WsThreadHandoffStartRpc,
  WsThreadHandoffCancelRpc,
  WsThreadHandoffAdoptRpc,
  WsPeerLinksLinkRpc,
  WsPeerLinksUnlinkRpc,
  WsPeerLinksAnswerRequestRpc,
  WsPeerLinksSubscribeThreadRpc,
  WsPeerLinksThreadHistoryPageRpc,
  WsPeerLinksThreadItemRpc,
  WsPeerLinksPairClientRpc,
  WsPeerLinksPairLinkRpc,
  WsServerDiscoverSourceControlRpc,
  WsServerCheckSecretSourceRpc,
  WsServerSearchAcpRegistryRpc,
  WsServerPrepareAcpRegistryAgentRpc,
  WsServerUninstallAcpRegistryManagedBinaryRpc,
  WsServerAcceptAcpRegistryUrlAuthRpc,
  WsServerListAcpRegistrySessionsRpc,
  WsServerImportAcpRegistrySessionRpc,
  WsServerDeleteAcpRegistrySessionRpc,
  WsServerListAcpRegistryProvidersRpc,
  WsServerGetProviderRuntimeModeLimitsRpc,
  WsServerSetAcpRegistryProviderRpc,
  WsServerDisableAcpRegistryProviderRpc,
  WsServerLogoutAcpRegistryRpc,
  WsServerGetTraceDiagnosticsRpc,
  WsServerGetProcessDiagnosticsRpc,
  WsServerGetHostResourcesRpc,
  WsServerGetProcessResourceHistoryRpc,
  WsServerGetResourceTelemetryHistoryRpc,
  WsServerRetryResourceTelemetryRpc,
  WsServerCheckOtlpEndpointRpc,
  WsServerSetTelemetryTierRpc,
  WsServerReportClientErrorRpc,
  WsServerListTextGeneratorModelsRpc,
  WsServerPrepareTriageRpc,
  WsServerGetUsageSummaryRpc,
  WsServerRefreshUsageRatesRpc,
  WsServerSignalProcessRpc,
  WsWorkflowsSubscribeRpc,
  WsWorkflowsCountsRpc,
  WsWorkflowsGetRpc,
  WsWorkflowsAboutRpc,
  WsWorkflowsAnswerRpc,
  WsWorkflowsResumeRpc,
  WsWorkflowsCancelRpc,
  WsWorkflowsGetDefinitionRpc,
  WsWorkflowsSaveDefinitionRpc,
  WsWorkflowsDeleteDefinitionRpc,
  WsScheduledTasksSubscribeRpc,
  WsHomeWidgetsSubscribeRpc,
  WsHomeWidgetsDeleteRpc,
  WsHomeWidgetsApplyEditsRpc,
  WsScheduledTasksUpsertRpc,
  WsScheduledTasksSetEnabledRpc,
  WsScheduledTasksDeleteRpc,
  WsScheduledTasksRunNowRpc,
  WsScheduledTasksRotateWebhookTokenRpc,
  WsOpenBotVoiceLiveRpc,
  WsOpenBotBotsSubscribeRpc,
  WsOpenBotGenerateProfileRpc,
  WsOpenBotBotsCreateRpc,
  WsOpenBotBotsUpdateRpc,
  WsOpenBotBotsRemoveRpc,
  WsOpenBotBotsPurgeRpc,
  WsOpenBotBotsRestoreRpc,
  WsOpenBotBotsSetMutedRpc,
  WsOpenBotBotsSetHiddenRpc,
  WsOpenBotBotsReadInstructionsRpc,
  WsOpenBotBotsSaveInstructionsRpc,
  WsOpenBotImportRpc,
  WsOpenBotMarketplaceRpc,
  WsOpenBotGithubSkillsRpc,
  WsOpenBotReadSkillRpc,
  WsOpenBotSkillsRpc,
  WsOpenBotSkillChangeRpc,
  WsOpenBotBotsMemoriesRpc,
  WsOpenBotBotsMemoryRpc,
  WsOpenBotMessageStateRpc,
  WsOpenBotMessageChangeRpc,
  WsOpenBotUnreadRpc,
  WsOpenBotUnreadChangeRpc,
  WsOpenBotRoutineCalendarRpc,
  WsOpenBotWorkflowsRpc,
  WsOpenBotWorkflowDetailRpc,
  WsOpenBotWorkflowRunsRpc,
  WsOpenBotWorkflowActionRpc,
  WsOpenBotVaultRpc,
  WsOpenBotVaultActionRpc,
  WsOpenBotCrmRpc,
  WsOpenBotCrmActionRpc,
  WsOpenBotGitHubRpc,
  WsOpenBotGitHubActionRpc,
  WsOpenBotMessagingRpc,
  WsOpenBotMessagingActionRpc,
  WsOpenBotEmailRpc,
  WsOpenBotEmailActionRpc,
  WsOpenBotTransferRpc,
  WsOpenBotComputerUseRpc,
  WsOpenBotComputerUseActionRpc,
  WsOpenBotComputerActivityRpc,
  WsOpenBotWrappedSummaryRpc,
  WsOpenBotAgentAnalyticsRpc,
  WsOpenBotHostAnalyticsRpc,
  WsOpenBotMemberMessageStatsRpc,
  WsOpenBotExtensionsRpc,
  WsOpenBotExtensionsActionRpc,
  WsOpenBotDashboardPagesRpc,
  WsOpenBotDashboardPagesActionRpc,
  WsOpenBotWidgetsRpc,
  WsOpenBotWidgetsActionRpc,
  WsOpenBotAgentExtrasRpc,
  WsOpenBotAgentExtrasActionRpc,
  WsOpenBotAskUiRpc,
  WsOpenBotAskUiActionRpc,
  WsOpenBotAgentTasksRpc,
  WsOpenBotAgentTaskActionRpc,
  WsOpenBotConversationSearchRpc,
  WsOpenBotMcpAccessRpc,
  WsOpenBotMcpAccessActionRpc,
  WsOpenBotClientComputerRpc,
  WsOpenBotClientComputerActionRpc,
  WsOpenBotRoutineResultsRpc,
  WsOpenBotRoutineResultsActionRpc,
  WsOpenBotRoutineFlowsRpc,
  WsOpenBotRoutineFlowsActionRpc,
  WsOpenBotLibraryRpc,
  WsOpenBotLibraryActionRpc,
  WsOpenBotAdminPoliciesRpc,
  WsOpenBotAdminPoliciesActionRpc,
  WsOpenBotBrowserProfilesRpc,
  WsOpenBotBrowserProfilesActionRpc,
  WsOpenBotGoogleAppsRpc,
  WsOpenBotGoogleAppsActionRpc,
  WsOpenBotSideQuestionRpc,
  WsOpenBotQueueActionRpc,
  WsOpenBotApprovalAutomationRpc,
  WsOpenBotApprovalAutomationActionRpc,
  WsOpenBotContextActionRpc,
  WsOpenBotAccessRpc,
  WsOpenBotAccessActionRpc,
  WsOpenBotNotificationRulesRpc,
  WsOpenBotNotificationRulesActionRpc,
  WsOpenBotAttentionRpc,
  WsOpenBotAttentionActionRpc,
  WsOpenBotClientBrowserRpc,
  WsOpenBotClientBrowserActionRpc,
  WsOpenBotMobileBridgeRpc,
  WsOpenBotMobileBridgeActionRpc,
  WsOpenBotFollowUpsRpc,
  WsOpenBotFollowUpsActionRpc,
  WsOpenBotOutlookRpc,
  WsOpenBotOutlookActionRpc,
  WsOpenBotArchivedThreadsRpc,
  WsOpenBotArchivedThreadsActionRpc,
  WsOpenBotSpreadsheetActionRpc,
  WsOpenBotMeetRpc,
  WsOpenBotMeetActionRpc,
  WsRemoteDesktopSnapshotRpc,
  WsRemoteDesktopActionRpc,
  WsDeviceManagementSnapshotRpc,
  WsDeviceManagementActionRpc,
  WsAgentSkillsActionRpc,
  WsOpenBotWebhooksRpc,
  WsOpenBotWebhookChangeRpc,
  WsOpenBotRoutineFeedRpc,
  WsOpenBotRoutineFeedChangeRpc,
  WsOpenBotRoutineAutomationRpc,
  WsOpenBotSharedTablesRpc,
  WsOpenBotDeleteSharedTableRpc,
  WsOpenBotDashboardRpc,
  WsOpenBotDashboardChangeRpc,
  WsOpenBotSidebarLayoutRpc,
  WsOpenBotSidebarChangeRpc,
  WsOpenBotSidebarPinsRpc,
  WsOpenBotSidebarPinChangeRpc,
  WsOpenBotChannelsSubscribeRpc,
  WsOpenBotChannelSubscribeRpc,
  WsOpenBotChannelOlderRpc,
  WsOpenBotChannelSaveRpc,
  WsOpenBotChannelArchiveRpc,
  WsOpenBotChannelRestoreRpc,
  WsOpenBotChannelDeleteRpc,
  WsOpenBotChannelSendRpc,
  WsOpenBotChannelTaskRpc,
  WsOpenBotChannelRetryRpc,
  WsOpenBotChannelContextRpc,
  WsOpenBotChannelImageRpc,
  WsOpenBotChannelMemoriesRpc,
  WsOpenBotChannelMemoryRpc,
  WsOpenBotChannelFoldersRpc,
  WsOpenBotChannelFolderRpc,
  WsOpenBotChannelRoutinesRpc,
  WsOpenBotChannelRoutineRpc,
  WsOpenBotChannelRoutineRunsRpc,
  WsOpenBotChannelReadRpc,
  WsOpenBotChannelMessageMarksRpc,
  WsOpenBotChannelMessageMarkRpc,
  WsOpenBotChannelDeleteMessageRpc,
  WsSecretsAnswerRequestRpc,
  WsSecretsStorePastedRpc,
  WsAgentFeedbackAnswerRequestRpc,
  WsScheduledTasksListWebhookDeliveriesRpc,
  WsScheduledTasksGetWebhookDeliveryRpc,
  WsServerReportClientActivityRpc,
  WsCloudGetRelayClientStatusRpc,
  WsCloudInstallRelayClientRpc,
  WsPullRequestsListRpc,
  WsPullRequestsListStatsRpc,
  WsPullRequestsFilterOptionsRpc,
  WsPullRequestsSummaryRpc,
  WsPullRequestsRoutingRpc,
  WsPullRequestsRoutingIdentityRpc,
  WsPullRequestsStackRpc,
  WsPullRequestsLinkedThreadsRpc,
  WsPullRequestsDetailRpc,
  WsPullRequestsPreviewRpc,
  WsPullRequestsChecksRpc,
  WsPullRequestsActivityRpc,
  WsPullRequestsArtifactsRpc,
  WsPullRequestsReviewGuideRpc,
  WsPullRequestsGenerateReviewGuideRpc,
  WsPullRequestsThreadCommentsRpc,
  WsPullRequestsDiffFileContentsRpc,
  WsPullRequestsFilesViewedRpc,
  WsPullRequestsChangeBreakdownRpc,
  WsPullRequestsSetFilesViewedRpc,
  WsPullRequestsRunActionRpc,
  WsPullRequestsUpdateRpc,
  WsPullRequestsCommentRpc,
  WsPullRequestsUpdateCommentRpc,
  WsPullRequestsSubmitReviewRpc,
  WsPullRequestsReplyToThreadRpc,
  WsPullRequestsSetThreadResolutionRpc,
  WsPullRequestsSetReactionRpc,
  WsPullRequestsInvalidateRpc,
  WsPullRequestsReportStateRpc,
  WsPullRequestsSubscribeRefreshesRpc,
  WsPullRequestsSubscribeLinkedThreadRefreshesRpc,
  WsPullRequestsReviewerCandidatesRpc,
  WsPullRequestsRequestReviewersRpc,
  WsPullRequestsLabelCandidatesRpc,
  WsPullRequestsSetLabelsRpc,
  WsSourceControlLookupRepositoryRpc,
  WsSourceControlCloneRepositoryRpc,
  WsSourceControlPublishRepositoryRpc,
  WsSourceControlPublishHostRpc,
  WsSourceControlSignInStartRpc,
  WsSourceControlSignInWaitRpc,
  WsSourceControlSignInCancelRpc,
  WsSourceControlAppAccessRpc,
  WsSourceControlStarredRpc,
  WsSourceControlStarRpc,
  WsProjectCloneStartRpc,
  WsProjectCloneCancelRpc,
  WsProjectCloneRetryRpc,
  WsSubscribeProjectClonesRpc,
  WsAuthSessionUpdateModelPolicyRpc,
  WsSandboxHealthRpc,
  WsSandboxListRpc,
  WsSandboxCreateRpc,
  WsSandboxRenameRpc,
  WsSandboxStartRpc,
  WsSandboxStopRpc,
  WsSandboxRestartRpc,
  WsSandboxRecreateRpc,
  WsSandboxDeleteRpc,
  WsSandboxResetWorkspacesRpc,
  WsSandboxSyncNowRpc,
  WsSandboxCreateCollaboratorGrantRpc,
  WsSandboxListCollaboratorSessionsRpc,
  WsSandboxUpdateCollaboratorModelPolicyRpc,
  WsSandboxRevokeCollaboratorSessionRpc,
  WsSandboxRevokeShareLinkRpc,
  WsSandboxImportConversationRpc,
  WsProjectsListEntriesRpc,
  WsProjectsListIgnoredFilesRpc,
  WsProjectsReadFileRpc,
  WsProjectsSearchContentsRpc,
  WsProjectsSearchEntriesRpc,
  WsProjectsEnsureScratchRpc,
  WsProjectsCreateNewRpc,
  WsProjectsCreateFromThreadRpc,
  WsThreadsMoveWorkspaceRpc,
  WsProjectsWriteFileRpc,
  WsProjectsMutateRpc,
  WsShellOpenInEditorRpc,
  WsFilesystemBrowseRpc,
  WsWorkspaceListFoldersRpc,
  WsWorkspaceScanFoldersRpc,
  WsWorkspaceTaskFolderRpc,
  WsWorkspaceAddTaskFolderRepositoryRpc,
  WsWorkspaceLayoutCommandsRpc,
  WsWorkspaceApproveLayoutCommandsRpc,
  WsFilesystemGetMetadataRpc,
  WsAgentSessionsScanRpc,
  WsAgentSessionsImportRpc,
  WsAssetsCreateUrlRpc,
  WsAssetsPersistChatAttachmentsRpc,
  WsAttachmentsCreateUploadUrlRpc,
  WsAttachmentsDeleteRpc,
  WsMcpAppsCallToolRpc,
  WsMcpAppsToolInfoRpc,
  WsMcpAppsReadResourceRpc,
  WsMcpAppsUpdateModelContextRpc,
  WsProviderUploadFeedbackRpc,
  WsProviderMcpSignInStartRpc,
  WsProviderMcpSignInCompleteRpc,
  WsMcpGatewayServersRpc,
  WsMcpServerIconsRpc,
  WsMcpGatewaySignInStartRpc,
  WsMcpGatewaySignInCompleteRpc,
  WsMcpGatewaySignOutRpc,
  WsSubscribeVcsStatusRpc,
  WsSubscribeVcsBranchRpc,
  WsVcsRefreshBranchRpc,
  WsSubscribeWorktreeSetupRpc,
  WsWorktreeSetupCancelRpc,
  WsVcsPullRpc,
  WsVcsRefreshStatusRpc,
  WsGitRunStackedActionRpc,
  WsGitResolvePullRequestRpc,
  WsGitPreparePullRequestThreadRpc,
  WsVcsListRefsRpc,
  WsVcsCreateWorktreeRpc,
  WsVcsRemoveWorktreeRpc,
  WsVcsCreateRefRpc,
  WsVcsSwitchRefRpc,
  WsVcsInitRpc,
  WsReviewGetBranchCommitsRpc,
  WsReviewGetDiffPreviewRpc,
  WsReviewGetDiffFileContentsRpc,
  WsTerminalOpenRpc,
  WsTerminalAttachRpc,
  WsTerminalObserveRpc,
  WsTerminalWriteRpc,
  WsTerminalResizeRpc,
  WsTerminalClearRpc,
  WsTerminalCloseRpc,
  WsSubscribeTerminalMetadataRpc,
  WsPreviewOpenRpc,
  WsPreviewResizeRpc,
  WsPreviewAdjustRpc,
  WsPreviewCloseRpc,
  WsPreviewRespondToTakeoverRpc,
  WsSubscribePreviewTakeoversRpc,
  WsPreviewListRpc,
  WsPreviewClearProfileRpc,
  WsPreviewReportProfilesRpc,
  WsPreviewReportStatusRpc,
  WsSubscribePreviewEventsRpc,
  WsSubscribeHtmlPreviewThemeRpc,
  WsPreviewStopLocalServerRpc,
  WsSubscribeDiscoveredLocalServersRpc,
  WsDeviceConfigureRpc,
  WsDeviceListRpc,
  WsDeviceTestHostRpc,
  WsDeviceEasAccountRpc,
  WsDeviceSimlockIdentityRpc,
  WsDeviceOpenRpc,
  WsDeviceCloseRpc,
  WsDeviceShutdownRpc,
  WsDeviceDetailRpc,
  WsDeviceActionRpc,
  WsSubscribeDeviceStateRpc,
  WsSubscribeServerConfigRpc,
  WsSubscribeServerLifecycleRpc,
  WsSubscribeAuthAccessRpc,
  WsSubscribeResourceTelemetryRpc,
  WsOrchestrationV2DispatchCommandRpc,
  WsOrchestrationV2GetWorkflowScriptRpc,
  WsOrchestrationV2GetNativeChildWorkRpc,
  WsOrchestrationV2StopWorkflowRpc,
  WsOrchestrationV2ForceStopThreadRpc,
  WsOrchestrationV2GetTurnItemRpc,
  WsOrchestrationV2GetTurnDiffRpc,
  WsOrchestrationV2GetFullThreadDiffRpc,
  WsOrchestrationV2SearchThreadsRpc,
  WsOrchestrationV2SearchThreadRpc,
  WsOrchestrationV2SearchThreadStreamRpc,
  WsOrchestrationV2GetArchivedShellSnapshotRpc,
  WsOrchestrationV2GetThreadFamilyRpc,
  WsOrchestrationV2GetThreadTitlesRpc,
  WsOrchestrationV2GetThreadLinkMetadataRpc,
  WsOrchestrationV2GetWorktreeThreadIdsRpc,
  WsOrchestrationV2GetOlderSettledThreadsRpc,
  WsOrchestrationV2GetThreadProjectionRpc,
  WsOrchestrationV2LaunchThreadRpc,
  WsOrchestrationV2SubscribeShellRpc,
  WsOrchestrationV2SubscribeThreadRpc,
  WsOrchestrationV2SubscribeCommandOutputRpc,
  WsOrchestrationV2SubscribePromptSuggestionRpc,
).middleware(RpcScopeAuthorization);
