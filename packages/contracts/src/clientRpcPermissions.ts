import * as Schema from "effect/Schema";
import { GitPreparePullRequestThreadInput, GitRunStackedActionInput } from "./git.ts";
import {
  AuthAccessReadScope,
  AuthAccessWriteScope,
  AuthEnvironmentMaintainScope,
  AuthFilesystemReadScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthPreviewOperateScope,
  AuthProvidersManageScope,
  AuthSettingsWriteScope,
  AuthSourceControlWriteScope,
  AuthTerminalOperateScope,
  type AuthEnvironmentScope,
  mcpClientScopes,
} from "./auth.ts";
import { OpenBotBotCreateInput } from "./openbot.ts";
import { OpenBotApplyHermes } from "./openbotImport.ts";
import { PeerLinkLinkPairingInput } from "./peerLink.ts";
import { ORCHESTRATION_V2_WS_METHODS } from "./orchestrationV2.ts";
import { WS_METHODS } from "./rpc.ts";

/** Incremental client enforcement; the server still authorizes every request. */
export const CLIENT_GUARDED_RPC_SCOPES = {
  [WS_METHODS.providerAuthRemoveMethod]: AuthProvidersManageScope,
  // An MCP sign-in stores a credential for the agent, as an account sign-in does.
  [WS_METHODS.providerMcpSignInStart]: AuthProvidersManageScope,
  [WS_METHODS.mcpGatewaySignInStart]: AuthProvidersManageScope,
  [WS_METHODS.mcpGatewaySignInComplete]: AuthProvidersManageScope,
  [WS_METHODS.mcpGatewaySignOut]: AuthProvidersManageScope,
  [WS_METHODS.providerMcpSignInComplete]: AuthProvidersManageScope,
  [WS_METHODS.previewClose]: AuthPreviewOperateScope,
  [WS_METHODS.previewRespondToTakeover]: AuthPreviewOperateScope,
  // Stopping a server signals its processes, as closing a terminal does.
  [WS_METHODS.previewStopLocalServer]: AuthTerminalOperateScope,
  [WS_METHODS.serverRunStorageCleanup]: AuthSettingsWriteScope,
  [WS_METHODS.serverImportFromT3]: AuthSettingsWriteScope,
  [WS_METHODS.serverDismissT3Import]: AuthSettingsWriteScope,
  // Restarts the server, as an update does.
  [WS_METHODS.serverReclaimDatabaseSpace]: AuthEnvironmentMaintainScope,
  [WS_METHODS.serverCheckOtlpEndpoint]: AuthSettingsWriteScope,
  [WS_METHODS.serverSetTelemetryTier]: AuthSettingsWriteScope,
  [WS_METHODS.serverCheckSecretSource]: AuthSettingsWriteScope,
  // The agent's commands can read the stored key, as they can read what a sent message names.
  [WS_METHODS.secretsStorePasted]: AuthOrchestrationOperateScope,
  // Listing models spends the stored API key, so only those who can choose a model may.
  [WS_METHODS.serverListTextGeneratorModels]: AuthSettingsWriteScope,
  [WS_METHODS.serverRefreshProviders]: AuthOrchestrationReadScope,
  [WS_METHODS.pullRequestsRunAction]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsUpdate]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsComment]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsUpdateComment]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsSubmitReview]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsReplyToThread]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsSetThreadResolution]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsSetReaction]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsSetFilesViewed]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsRequestReviewers]: AuthSourceControlWriteScope,
  [WS_METHODS.pullRequestsSetLabels]: AuthSourceControlWriteScope,
  [WS_METHODS.issuesCreate]: AuthSourceControlWriteScope,
  [WS_METHODS.issuesComment]: AuthSourceControlWriteScope,
  [WS_METHODS.issuesUpdate]: AuthSourceControlWriteScope,
  [WS_METHODS.issuesSetState]: AuthSourceControlWriteScope,
  [WS_METHODS.issuesReact]: AuthSourceControlWriteScope,
  // A tracker credential and a project's binding are settings, saved under the same grant.
  [WS_METHODS.issueTrackersConnect]: AuthSettingsWriteScope,
  [WS_METHODS.issueTrackersBindProject]: AuthSettingsWriteScope,
  // Writing a guide runs a model on this environment's providers, which reading one does not.
  [WS_METHODS.pullRequestsGenerateReviewGuide]: AuthOrchestrationOperateScope,
  [WS_METHODS.projectsCreateFromThread]: AuthOrchestrationOperateScope,
  [WS_METHODS.threadsMoveWorkspace]: AuthOrchestrationOperateScope,
  [WS_METHODS.sourceControlCloneRepository]: AuthSourceControlWriteScope,
  [WS_METHODS.sourceControlPublishRepository]: AuthSourceControlWriteScope,
  [WS_METHODS.sourceControlStar]: AuthSourceControlWriteScope,
  // Signing in replaces the server's GitHub credential, as saving a token in Settings does.
  [WS_METHODS.sourceControlSignInStart]: AuthSettingsWriteScope,
  [WS_METHODS.sourceControlSignInWait]: AuthSettingsWriteScope,
  [WS_METHODS.sourceControlSignInCancel]: AuthSettingsWriteScope,
  [WS_METHODS.projectCloneStart]: AuthSourceControlWriteScope,
  [WS_METHODS.projectCloneCancel]: AuthSourceControlWriteScope,
  [WS_METHODS.projectCloneRetry]: AuthSourceControlWriteScope,
  [WS_METHODS.authSessionUpdateModelPolicy]: AuthAccessWriteScope,
  [WS_METHODS.sandboxCreate]: AuthAccessWriteScope,
  [WS_METHODS.sandboxRename]: AuthAccessWriteScope,
  [WS_METHODS.sandboxStart]: AuthAccessWriteScope,
  [WS_METHODS.sandboxStop]: AuthAccessWriteScope,
  [WS_METHODS.sandboxRestart]: AuthAccessWriteScope,
  [WS_METHODS.sandboxRecreate]: AuthAccessWriteScope,
  [WS_METHODS.sandboxDelete]: AuthAccessWriteScope,
  [WS_METHODS.sandboxResetWorkspaces]: AuthAccessWriteScope,
  [WS_METHODS.sandboxSyncNow]: AuthAccessWriteScope,
  [WS_METHODS.sandboxCreateCollaboratorGrant]: AuthAccessWriteScope,
  [WS_METHODS.sandboxUpdateCollaboratorModelPolicy]: AuthAccessWriteScope,
  [WS_METHODS.sandboxRevokeCollaboratorSession]: AuthAccessWriteScope,
  [WS_METHODS.sandboxRevokeShareLink]: AuthAccessWriteScope,
  [WS_METHODS.sandboxImportConversation]: AuthAccessWriteScope,
  [WS_METHODS.vcsPull]: AuthSourceControlWriteScope,
  [WS_METHODS.gitRunStackedAction]: AuthSourceControlWriteScope,
  [WS_METHODS.gitPreparePullRequestThread]: AuthSourceControlWriteScope,
  [WS_METHODS.vcsCreateWorktree]: AuthSourceControlWriteScope,
  [WS_METHODS.vcsRemoveWorktree]: AuthSourceControlWriteScope,
  [WS_METHODS.workspaceAddTaskFolderRepository]: AuthSourceControlWriteScope,
  // The server runs an approved layout command: approving one is running code there, as a terminal does.
  [WS_METHODS.workspaceApproveLayoutCommands]: AuthTerminalOperateScope,
  [WS_METHODS.vcsCreateRef]: AuthSourceControlWriteScope,
  [WS_METHODS.vcsSwitchRef]: AuthSourceControlWriteScope,
  [WS_METHODS.vcsInit]: AuthSourceControlWriteScope,

  // Starts an agent session on this environment that can read its logs and database.
  [WS_METHODS.serverPrepareTriage]: AuthOrchestrationOperateScope,
  [WS_METHODS.scheduledTasksUpsert]: AuthOrchestrationOperateScope,
  [WS_METHODS.scheduledTasksSetEnabled]: AuthOrchestrationOperateScope,
  [WS_METHODS.scheduledTasksDelete]: AuthOrchestrationOperateScope,
  [WS_METHODS.homeWidgetsDelete]: AuthOrchestrationOperateScope,
  [WS_METHODS.homeWidgetsApplyEdits]: AuthOrchestrationOperateScope,
  [WS_METHODS.scheduledTasksRunNow]: AuthOrchestrationOperateScope,
  [WS_METHODS.scheduledTasksRotateWebhookToken]: AuthOrchestrationOperateScope,
  [WS_METHODS.openbotVoiceLive]: AuthOrchestrationOperateScope,
  [WS_METHODS.openbotGenerateProfile]: AuthOrchestrationOperateScope,
  [WS_METHODS.openbotBotsCreate]: AuthOrchestrationOperateScope,
  [WS_METHODS.openbotBotsUpdate]: AuthOrchestrationOperateScope,
  [WS_METHODS.openbotBotsRemove]: AuthOrchestrationOperateScope,
  [WS_METHODS.openbotBotsPurge]: AuthAccessWriteScope,
  [WS_METHODS.openbotBotsSetMuted]: AuthOrchestrationOperateScope,
  [WS_METHODS.openbotBotsSetHidden]: AuthAccessWriteScope,
  [WS_METHODS.openbotBotsRestore]: AuthOrchestrationOperateScope,
  [WS_METHODS.openbotBotsSaveInstructions]: AuthOrchestrationOperateScope,
  [WS_METHODS.openbotImport]: AuthAccessWriteScope,
  [WS_METHODS.openbotMarketplace]: AuthAccessWriteScope,
  [WS_METHODS.openbotGithubSkills]: AuthOrchestrationOperateScope,
  [WS_METHODS.openbotSkillChange]: AuthOrchestrationOperateScope,
  [WS_METHODS.openbotBotsMemory]: AuthOrchestrationOperateScope,
  [WS_METHODS.openbotMessageChange]: AuthOrchestrationOperateScope,
  [WS_METHODS.openbotChannelSave]: AuthOrchestrationOperateScope,
  [WS_METHODS.openbotChannelArchive]: AuthOrchestrationOperateScope,
  [WS_METHODS.openbotChannelRestore]: AuthOrchestrationOperateScope,
  [WS_METHODS.openbotChannelDelete]: AuthOrchestrationOperateScope,
  [WS_METHODS.openbotChannelSend]: AuthOrchestrationOperateScope,
  [WS_METHODS.openbotChannelTask]: AuthOrchestrationOperateScope,
  [WS_METHODS.openbotChannelRetry]: AuthOrchestrationOperateScope,
  [WS_METHODS.openbotChannelContext]: AuthOrchestrationOperateScope,
  [WS_METHODS.openbotChannelImage]: AuthOrchestrationOperateScope,
  [WS_METHODS.openbotChannelMemory]: AuthOrchestrationOperateScope,
  [WS_METHODS.openbotChannelFolder]: AuthAccessWriteScope,
  [WS_METHODS.openbotChannelRoutine]: AuthOrchestrationOperateScope,
  [WS_METHODS.openbotUnreadChange]: AuthOrchestrationOperateScope,
  [WS_METHODS.openbotRoutineFeedChange]: AuthAccessWriteScope,
  [WS_METHODS.openbotWorkflowAction]: AuthOrchestrationOperateScope,
  [WS_METHODS.openbotVaultAction]: AuthAccessWriteScope,
  [WS_METHODS.openbotCrm]: AuthAccessWriteScope,
  [WS_METHODS.openbotCrmAction]: AuthAccessWriteScope,
  [WS_METHODS.openbotGitHubAction]: AuthAccessWriteScope,
  [WS_METHODS.openbotMessagingAction]: AuthAccessWriteScope,
  [WS_METHODS.openbotEmailAction]: AuthAccessWriteScope,
  [WS_METHODS.openbotTransfer]: AuthAccessWriteScope,
  [WS_METHODS.openbotComputerUseAction]: AuthAccessWriteScope,
  [WS_METHODS.openbotComputerActivity]: AuthAccessWriteScope,
  [WS_METHODS.openbotExtensionsAction]: AuthAccessWriteScope,
  [WS_METHODS.openbotDashboardPagesAction]: AuthAccessWriteScope,
  [WS_METHODS.openbotWidgetsAction]: AuthAccessWriteScope,
  [WS_METHODS.openbotAgentExtrasAction]: AuthOrchestrationOperateScope,
  [WS_METHODS.openbotAskUiAction]: AuthOrchestrationOperateScope,
  [WS_METHODS.openbotAgentTaskAction]: AuthOrchestrationOperateScope,
  [WS_METHODS.openbotMcpAccessAction]: AuthAccessWriteScope,
  [WS_METHODS.openbotClientComputerAction]: AuthOrchestrationOperateScope,
  [WS_METHODS.openbotRoutineResultsAction]: AuthAccessWriteScope,
  [WS_METHODS.openbotRoutineFlowsAction]: AuthOrchestrationOperateScope,
  [WS_METHODS.openbotLibraryAction]: AuthAccessWriteScope,
  [WS_METHODS.openbotAdminPoliciesAction]: AuthAccessWriteScope,
  [WS_METHODS.openbotBrowserProfilesAction]: AuthAccessWriteScope,
  [WS_METHODS.openbotGoogleAppsAction]: AuthAccessWriteScope,
  [WS_METHODS.openbotSideQuestion]: AuthOrchestrationOperateScope,
  [WS_METHODS.openbotQueueAction]: AuthOrchestrationOperateScope,
  [WS_METHODS.openbotApprovalAutomationAction]: AuthAccessWriteScope,
  [WS_METHODS.openbotContextAction]: AuthOrchestrationOperateScope,
  [WS_METHODS.openbotAccessAction]: AuthAccessWriteScope,
  [WS_METHODS.openbotNotificationRulesAction]: AuthOrchestrationOperateScope,
  [WS_METHODS.openbotAttentionAction]: AuthOrchestrationOperateScope,
  [WS_METHODS.openbotClientBrowserAction]: AuthOrchestrationOperateScope,
  [WS_METHODS.openbotMobileBridgeAction]: AuthOrchestrationOperateScope,
  [WS_METHODS.openbotFollowUpsAction]: AuthOrchestrationOperateScope,
  [WS_METHODS.openbotOutlookAction]: AuthAccessWriteScope,
  [WS_METHODS.openbotArchivedThreadsAction]: AuthOrchestrationOperateScope,
  [WS_METHODS.openbotSpreadsheetAction]: AuthOrchestrationOperateScope,
  [WS_METHODS.openbotMeetAction]: AuthOrchestrationOperateScope,
  [WS_METHODS.remoteDesktopAction]: AuthAccessWriteScope,
  [WS_METHODS.deviceManagementAction]: AuthAccessWriteScope,
  [WS_METHODS.agentSkillsAction]: AuthAccessWriteScope,
  [WS_METHODS.openbotWebhooks]: AuthAccessWriteScope,
  [WS_METHODS.openbotWebhookChange]: AuthAccessWriteScope,
  [WS_METHODS.openbotRoutineFeed]: AuthAccessWriteScope,
  [WS_METHODS.openbotRoutineAutomation]: AuthAccessWriteScope,
  [WS_METHODS.openbotDeleteSharedTable]: AuthOrchestrationOperateScope,
  [WS_METHODS.openbotDashboardChange]: AuthOrchestrationOperateScope,
  [WS_METHODS.openbotSidebarChange]: AuthOrchestrationOperateScope,
  [WS_METHODS.openbotSidebarPinChange]: AuthOrchestrationOperateScope,
  [WS_METHODS.openbotChannelRead]: AuthOrchestrationOperateScope,
  [WS_METHODS.openbotChannelMessageMark]: AuthOrchestrationOperateScope,
  [WS_METHODS.openbotChannelDeleteMessage]: AuthOrchestrationOperateScope,
  [ORCHESTRATION_V2_WS_METHODS.stopWorkflow]: AuthOrchestrationOperateScope,
  // An answer, a resume and a cancel each decide what a run's agents do next.
  [WS_METHODS.workflowsAnswer]: AuthOrchestrationOperateScope,
  [WS_METHODS.workflowsResume]: AuthOrchestrationOperateScope,
  [WS_METHODS.workflowsCancel]: AuthOrchestrationOperateScope,
  // The server runs this file: saving it is running code there, as a terminal does.
  [WS_METHODS.workflowsSaveDefinition]: AuthTerminalOperateScope,
  [WS_METHODS.workflowsDeleteDefinition]: AuthTerminalOperateScope,
  // Force stop kills agent processes, as Stop on a terminal does.
  [ORCHESTRATION_V2_WS_METHODS.forceStopThread]: AuthOrchestrationOperateScope,
  // A guest link hands thread access to someone outside, like a pairing link.
  [WS_METHODS.guestShareCreate]: AuthAccessWriteScope,
  [WS_METHODS.peerLinksLink]: AuthAccessWriteScope,
  [WS_METHODS.peerLinksUnlink]: AuthAccessWriteScope,
  // A link lets every agent here reach the other environment: Settings' bar.
  [WS_METHODS.peerLinksAnswerRequest]: AuthAccessWriteScope,
  [WS_METHODS.peerLinksPairClient]: AuthAccessWriteScope,
  [WS_METHODS.peerLinksPairLink]: AuthAccessWriteScope,
  // Moving a thread ends its work here and starts it on the linked environment.
  [WS_METHODS.threadHandoffStart]: AuthOrchestrationOperateScope,
  [WS_METHODS.threadHandoffCancel]: AuthOrchestrationOperateScope,
  [WS_METHODS.threadHandoffAdopt]: AuthOrchestrationOperateScope,
  // Send stores and sends a report from a thread's turn: the bar of running that thread.
  [WS_METHODS.agentFeedbackAnswerRequest]: AuthOrchestrationOperateScope,
} as const;
export type ClientGuardedRpcTag = keyof typeof CLIENT_GUARDED_RPC_SCOPES;

const decodeCreateBot = Schema.decodeUnknownSync(OpenBotBotCreateInput);
const isApplyHermes = Schema.is(OpenBotApplyHermes);
const decodePrepareThread = Schema.decodeUnknownSync(GitPreparePullRequestThreadInput);
const decodeStackedAction = Schema.decodeUnknownSync(GitRunStackedActionInput);
const decodeLinkPairing = Schema.decodeUnknownSync(PeerLinkLinkPairingInput);

export function clientRpcRequiredScopes(
  method: string,
  input: unknown,
): readonly AuthEnvironmentScope[] {
  if (
    method == WS_METHODS.openbotAdminPoliciesAction &&
    input != null &&
    typeof input == "object" &&
    "_tag" in input
  ) {
    if (
      input._tag === "listAudit" ||
      input._tag === "usageLimitStatus" ||
      input._tag === "getPlanCard" ||
      input._tag === "getBrowserComputerSharing" ||
      input._tag === "getAgentDefaults" ||
      input._tag === "getClaudeCompactWindow" ||
      input._tag === "getContextCompactionSizes" ||
      input._tag === "getMediaApprovalCredits" ||
      input._tag === "readCreditsAskMuted" ||
      input._tag === "readMediaApproval"
    ) {
      return [AuthOrchestrationReadScope];
    }
    if (
      input._tag === "setCreditsAskMuted" ||
      input._tag === "respondToMediaApproval" ||
      input._tag === "respondToCreditsHold"
    ) {
      return [AuthOrchestrationOperateScope];
    }
  }
  if (
    method == WS_METHODS.openbotContextAction &&
    input != null &&
    typeof input == "object" &&
    "_tag" in input
  ) {
    if (input._tag === "status") {
      return [AuthOrchestrationReadScope];
    }
    if (input._tag === "setCacheExpiry") {
      return [AuthAccessWriteScope, AuthOrchestrationOperateScope];
    }
  }
  if (
    method == WS_METHODS.openbotQueueAction &&
    input != null &&
    typeof input == "object" &&
    "_tag" in input &&
    input._tag === "list"
  ) {
    return [AuthOrchestrationReadScope];
  }
  if (
    method == WS_METHODS.openbotBotsMemory &&
    input != null &&
    typeof input == "object" &&
    "change" in input &&
    input.change != null &&
    typeof input.change == "object" &&
    "_tag" in input.change &&
    input.change._tag == "update-settings"
  ) {
    return [AuthAccessWriteScope, AuthOrchestrationOperateScope];
  }
  if (
    method == WS_METHODS.openbotMobileBridgeAction &&
    input != null &&
    typeof input == "object" &&
    "_tag" in input &&
    input._tag !== "respond" &&
    input._tag !== "decline"
  ) {
    return [AuthAccessWriteScope, AuthOrchestrationOperateScope];
  }
  if (
    method == WS_METHODS.openbotNotificationRulesAction &&
    input != null &&
    typeof input == "object" &&
    "_tag" in input &&
    input._tag === "get"
  ) {
    return [AuthOrchestrationReadScope];
  }
  if (
    method == WS_METHODS.openbotAttentionAction &&
    input != null &&
    typeof input == "object" &&
    "_tag" in input &&
    input._tag === "list"
  ) {
    return [AuthOrchestrationReadScope];
  }
  if (
    method == WS_METHODS.openbotAgentExtrasAction &&
    input != null &&
    typeof input == "object" &&
    "_tag" in input &&
    input._tag === "storageGetRemovableRuntimes"
  ) {
    return [AuthOrchestrationReadScope];
  }
  if (
    method == WS_METHODS.openbotAgentExtrasAction &&
    input != null &&
    typeof input == "object" &&
    "_tag" in input &&
    input._tag !== "geminiLiveSessionStart" &&
    input._tag !== "geminiLiveSessionStop" &&
    input._tag !== "geminiLiveAsk" &&
    input._tag !== "screenAsk"
  ) {
    return [AuthAccessWriteScope, AuthOrchestrationOperateScope];
  }
  if (
    method == WS_METHODS.openbotClientBrowserAction &&
    input != null &&
    typeof input == "object" &&
    "_tag" in input &&
    (input._tag === "issueToken" || input._tag === "revokeToken")
  ) {
    return [AuthAccessWriteScope, AuthOrchestrationOperateScope];
  }
  if (
    method == WS_METHODS.openbotMeetAction &&
    input != null &&
    typeof input == "object" &&
    "_tag" in input &&
    input._tag === "setModelSettings"
  ) {
    return [AuthAccessWriteScope, AuthOrchestrationOperateScope];
  }
  if (
    method == WS_METHODS.openbotFollowUpsAction &&
    input != null &&
    typeof input == "object" &&
    "_tag" in input &&
    (input._tag === "account" || input._tag === "updateAssistanceAccountLimit")
  ) {
    return [AuthAccessWriteScope, AuthOrchestrationOperateScope];
  }
  if (
    method == WS_METHODS.openbotRoutineFlowsAction &&
    input != null &&
    typeof input == "object" &&
    "_tag" in input &&
    input._tag === "canvas"
  ) {
    return [AuthOrchestrationReadScope];
  }
  if (
    method == WS_METHODS.openbotMcpAccessAction &&
    input != null &&
    typeof input == "object" &&
    "_tag" in input &&
    (input._tag === "list" || input._tag === "getServerAccess")
  ) {
    return [AuthAccessReadScope];
  }
  if (
    method == WS_METHODS.openbotSpreadsheetAction &&
    input != null &&
    typeof input == "object" &&
    "_tag" in input
  ) {
    if (
      input._tag === "readSheet" ||
      input._tag === "readCell" ||
      input._tag === "previewOpen" ||
      input._tag === "previewRead" ||
      input._tag === "previewSelect" ||
      input._tag === "previewFormula" ||
      input._tag === "previewClose"
    ) {
      return [AuthOrchestrationReadScope];
    }
    if (
      "file" in input &&
      input.file != null &&
      typeof input.file == "object" &&
      "kind" in input.file &&
      input.file.kind === "shared"
    ) {
      return [AuthAccessWriteScope, AuthOrchestrationOperateScope];
    }
  }
  if (
    method == WS_METHODS.openbotDashboardPagesAction &&
    input != null &&
    typeof input == "object" &&
    "_tag" in input &&
    input._tag === "read"
  ) {
    return [AuthOrchestrationReadScope];
  }
  if (
    method == WS_METHODS.openbotWidgetsAction &&
    input != null &&
    typeof input == "object" &&
    "_tag" in input &&
    input._tag === "readPicture"
  ) {
    return [AuthOrchestrationReadScope];
  }
  if (
    method == WS_METHODS.openbotLibraryAction &&
    input != null &&
    typeof input == "object" &&
    "_tag" in input
  ) {
    if (input._tag === "preview") {
      return [AuthOrchestrationReadScope, AuthFilesystemReadScope];
    }
    if (
      input._tag === "snapshot" ||
      input._tag === "search" ||
      input._tag === "storage" ||
      input._tag === "storageOverview" ||
      input._tag === "storageOpenLocation"
    ) {
      return [AuthOrchestrationReadScope];
    }
  }
  if (
    method == WS_METHODS.openbotWorkflowAction &&
    input != null &&
    typeof input == "object" &&
    "_tag" in input
  ) {
    if (input._tag == "file") {
      const fileTag =
        "input" in input &&
        input.input != null &&
        typeof input.input == "object" &&
        "_tag" in input.input
          ? input.input._tag
          : undefined;
      return fileTag === "gallery"
        ? [AuthAccessWriteScope, AuthOrchestrationOperateScope, AuthFilesystemReadScope]
        : [AuthOrchestrationOperateScope, AuthFilesystemReadScope];
    }
    if (
      input._tag === "builderOpen" ||
      input._tag === "builderSend" ||
      input._tag === "builderRuntime" ||
      input._tag === "builderReset" ||
      input._tag === "builderStop" ||
      input._tag === "rotate" ||
      input._tag === "githubCatalog" ||
      input._tag === "githubOptions"
    ) {
      return [AuthAccessWriteScope, AuthOrchestrationOperateScope];
    }
  }
  if (
    method == WS_METHODS.openbotVaultAction ||
    method == WS_METHODS.openbotCrm ||
    method == WS_METHODS.openbotCrmAction ||
    method == WS_METHODS.openbotGitHubAction ||
    method == WS_METHODS.openbotMessagingAction ||
    method == WS_METHODS.openbotEmailAction ||
    method == WS_METHODS.openbotTransfer ||
    method == WS_METHODS.openbotComputerUseAction ||
    method == WS_METHODS.openbotExtensionsAction ||
    method == WS_METHODS.openbotDashboardPagesAction ||
    method == WS_METHODS.openbotWidgetsAction ||
    method == WS_METHODS.openbotMcpAccessAction ||
    method == WS_METHODS.openbotRoutineResultsAction ||
    method == WS_METHODS.openbotLibraryAction ||
    method == WS_METHODS.openbotAdminPoliciesAction ||
    method == WS_METHODS.openbotBrowserProfilesAction ||
    method == WS_METHODS.openbotGoogleAppsAction ||
    method == WS_METHODS.openbotOutlookAction ||
    method == WS_METHODS.openbotApprovalAutomationAction ||
    method == WS_METHODS.openbotAccessAction ||
    method == WS_METHODS.openbotWebhooks ||
    method == WS_METHODS.openbotWebhookChange ||
    method == WS_METHODS.openbotRoutineAutomation ||
    method == WS_METHODS.openbotRoutineFeedChange ||
    method == WS_METHODS.openbotRoutineFeed
  )
    return [AuthAccessWriteScope, AuthOrchestrationOperateScope];
  if (method == WS_METHODS.openbotImport || method == WS_METHODS.openbotMarketplace) {
    const scopes = [
      AuthAccessWriteScope,
      AuthOrchestrationOperateScope,
      AuthFilesystemReadScope,
    ] as const;
    if (
      method == WS_METHODS.openbotImport &&
      isApplyHermes(input) &&
      input.profiles.some(({ allow }) => allow.some((id) => id.startsWith("mcp:")))
    )
      return [...scopes, AuthProvidersManageScope];
    return scopes;
  }
  if (
    method == WS_METHODS.openbotGithubSkills ||
    method == WS_METHODS.openbotSkillChange ||
    (method == WS_METHODS.openbotBotsCreate &&
      input != null &&
      decodeCreateBot(input).copyFromBotId != null)
  ) {
    return [AuthOrchestrationOperateScope, AuthFilesystemReadScope];
  }
  if (method === WS_METHODS.gitPreparePullRequestThread && input !== undefined) {
    const payload = decodePrepareThread(input);
    if (payload.mode === "worktree" && payload.threadId !== undefined)
      return [AuthSourceControlWriteScope, AuthOrchestrationOperateScope];
  }
  if (method === WS_METHODS.gitRunStackedAction && input !== undefined) {
    const payload = decodeStackedAction(input);
    if (
      payload.threadId !== undefined &&
      (payload.action === "create_pr" || payload.action === "commit_push_pr")
    )
      return [AuthSourceControlWriteScope, AuthOrchestrationReadScope];
  }
  // Handing out access takes holding it: the caller gets back a credential it can spend itself.
  if (method === WS_METHODS.peerLinksPairLink && input !== undefined) {
    const held = mcpClientScopes(decodeLinkPairing(input).access);
    return [AuthAccessWriteScope, ...held];
  }
  if (method === WS_METHODS.guestShareCreate) {
    return [AuthAccessWriteScope, AuthOrchestrationReadScope];
  }
  // Checking a secret source resolves a caller-named reference and applies it to providers.
  if (method === WS_METHODS.serverCheckSecretSource) {
    return [AuthSettingsWriteScope, AuthProvidersManageScope];
  }
  return Object.hasOwn(CLIENT_GUARDED_RPC_SCOPES, method)
    ? [CLIENT_GUARDED_RPC_SCOPES[method as ClientGuardedRpcTag]]
    : [];
}
