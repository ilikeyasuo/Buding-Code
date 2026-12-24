import * as Hex from "effect/encoding/Hex";
import type { AuthenticatedSession } from "../auth/EnvironmentAuth.ts";
import { makeBotMessageActions } from "./BotMessageActions.ts";
import { AuthAccessWriteScope } from "@t3tools/contracts/auth";
import { MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ChatAttachment } from "@t3tools/contracts/chatAttachment";
import type {
  OpenBotUnreadMarker,
  OpenBotUnreadChange,
  OpenBotConversationSearchHit,
  OpenBotConversationSearchInput,
  OpenBotConversationSearchResult,
} from "@t3tools/contracts/openbot";
import type {
  OpenBotAdminPoliciesAction,
  OpenBotAdminPoliciesResult,
  OpenBotAdminPoliciesSnapshot,
} from "@t3tools/contracts/openbotAdminPolicies";
import type {
  OpenBotAgentExtrasAction,
  OpenBotAgentExtrasResult,
  OpenBotAgentExtrasSnapshot,
} from "@t3tools/contracts/openbotAgentExtras";
import type {
  OpenBotAgentTaskAction,
  OpenBotAgentTaskResult,
  OpenBotAgentTasksSnapshot,
} from "@t3tools/contracts/openbotAgentTasks";
import type {
  OpenBotAgentAnalytics,
  OpenBotAgentAnalyticsInput,
  OpenBotHostAnalytics,
  OpenBotHostAnalyticsInput,
  OpenBotMemberMessageStats,
  OpenBotMemberMessageStatsInput,
} from "@t3tools/contracts/openbotAnalytics";
import type {
  OpenBotArchivedThreadsAction,
  OpenBotArchivedThreadsResult,
  OpenBotArchivedThreadsSnapshot,
} from "@t3tools/contracts/openbotArchivedThreads";
import type {
  OpenBotAskUiAction,
  OpenBotAskUiResult,
  OpenBotAskUiSnapshot,
} from "@t3tools/contracts/openbotAskUi";
import type {
  OpenBotBrowserProfilesAction,
  OpenBotBrowserProfilesResult,
  OpenBotBrowserProfilesSnapshot,
} from "@t3tools/contracts/openbotBrowserProfiles";
import {
  OpenBotChannelDecisionRoute,
  type OpenBotChannel,
  type OpenBotChannelDraft,
  OpenBotChannelError,
  type OpenBotChannelErrorReason,
  type OpenBotChannelList,
  type OpenBotChannelMessageMarkInput,
  type OpenBotChannelMessageMarks,
  type OpenBotChannelPinnedMessage,
  type OpenBotChannelReadInput,
  type OpenBotRoutineCalendar,
  type OpenBotRoutineCalendarInput,
  type OpenBotRoutineFeed,
  type OpenBotRoutineFeedAction,
  type OpenBotRoutineAutomationInput,
  type OpenBotWebhooks,
  type OpenBotWebhookInput,
  type OpenBotWebhookResult,
  type OpenBotSharedTable,
  type OpenBotDashboard,
  type OpenBotDashboardAction,
  type OpenBotSidebarLayout,
  type OpenBotSidebarAction,
  type OpenBotSidebarPins,
  type OpenBotSidebarPinChange,
  type OpenBotSidebarPin,
  type OpenBotChannelPage,
  type OpenBotChannelSendInput,
  type OpenBotChannelTaskInput,
  type OpenBotChannelRetryInput,
  type OpenBotChannelContextInput,
  type OpenBotChannelImageInput,
  type OpenBotChannelMemories,
  type OpenBotChannelMemoryInput,
  type OpenBotFolderTarget,
  OPENBOT_BOT_FOLDER_LIMIT,
  type OpenBotChannelFolderList,
  type OpenBotChannelFolderInput,
  type OpenBotChannelFolderChange,
  type OpenBotRoutineTarget,
  type OpenBotChannelRoutineList,
  type OpenBotChannelRoutineInput,
  type OpenBotChannelRoutineRunsInput,
  type OpenBotChannelRoutineRuns,
} from "@t3tools/contracts/openbotChannels";
import type {
  OpenBotClientBrowserAction,
  OpenBotClientBrowserResult,
  OpenBotClientBrowserSnapshot,
} from "@t3tools/contracts/openbotClientBrowser";
import type {
  OpenBotClientComputerAction,
  OpenBotClientComputerResult,
  OpenBotClientComputerSnapshot,
} from "@t3tools/contracts/openbotClientComputer";
import type {
  OpenBotComputerUseAction,
  OpenBotComputerUseResult,
  OpenBotComputerUseSnapshot,
} from "@t3tools/contracts/openbotComputerUse";
import type {
  OpenBotCrmAction,
  OpenBotCrmResult,
  OpenBotCrmSnapshot,
} from "@t3tools/contracts/openbotCrm";
import type {
  OpenBotDashboardPageAction,
  OpenBotDashboardPageList,
  OpenBotDashboardPageResult,
} from "@t3tools/contracts/openbotDashboardPages";
import type {
  OpenBotEmailAction,
  OpenBotEmailResult,
  OpenBotEmailSnapshot,
} from "@t3tools/contracts/openbotEmail";
import type {
  OpenBotComputerActivityInput,
  OpenBotComputerActivityReport,
  OpenBotExtensionsAction,
  OpenBotExtensionsResult,
  OpenBotExtensionsSnapshot,
} from "@t3tools/contracts/openbotExtensions";
import type {
  OpenBotFollowUpsAction,
  OpenBotFollowUpsResult,
  OpenBotFollowUpsSnapshot,
} from "@t3tools/contracts/openbotFollowUps";
import type {
  OpenBotGoogleAppsAction,
  OpenBotGoogleAppsResult,
  OpenBotGoogleAppsSnapshot,
} from "@t3tools/contracts/openbotGoogleApps";
import type {
  OpenBotGitHubAction,
  OpenBotGitHubSnapshot,
  OpenBotMessagingAction,
  OpenBotMessagingResult,
  OpenBotMessagingSnapshot,
} from "@t3tools/contracts/openbotIntegrations";
import type {
  OpenBotLibraryAction,
  OpenBotLibraryResult,
  OpenBotLibrarySnapshot,
} from "@t3tools/contracts/openbotLibrary";
import type {
  OpenBotMcpAccessAction,
  OpenBotMcpAccessResult,
  OpenBotMcpAccessState,
} from "@t3tools/contracts/openbotMcpAccess";
import type {
  OpenBotMeetAction,
  OpenBotMeetResult,
  OpenBotMeetSnapshot,
} from "@t3tools/contracts/openbotMeet";
import type {
  OpenBotMobileBridgeAction,
  OpenBotMobileBridgeResult,
  OpenBotMobileBridgeSnapshot,
} from "@t3tools/contracts/openbotMobileBridge";
import type {
  OpenBotOutlookAction,
  OpenBotOutlookResult,
  OpenBotOutlookSnapshot,
} from "@t3tools/contracts/openbotOutlook";
import type {
  OpenBotRoutineFlowAction,
  OpenBotRoutineFlowCanvas,
  OpenBotRoutineFlowResult,
  OpenBotRoutineFlowsInput,
} from "@t3tools/contracts/openbotRoutineFlows";
import type {
  OpenBotRoutineResultAction,
  OpenBotRoutineResultResult,
  OpenBotRoutineResultsSnapshot,
} from "@t3tools/contracts/openbotRoutineResults";
import type {
  OpenBotSideQuestionInput,
  OpenBotSideQuestionResult,
  OpenBotQueueAction,
  OpenBotQueueResult,
  OpenBotApprovalAutomationAction,
  OpenBotApprovalAutomationResult,
  OpenBotApprovalAutomationSnapshot,
  OpenBotContextAction,
  OpenBotContextResult,
  OpenBotAccessAction,
  OpenBotAccessResult,
  OpenBotAccessSnapshot,
  OpenBotAttentionAction,
  OpenBotAttentionResult,
  OpenBotAttentionSnapshot,
  OpenBotNotificationRulesAction,
  OpenBotNotificationRulesResult,
  OpenBotNotificationRulesSnapshot,
} from "@t3tools/contracts/openbotRuntime";
import type {
  OpenBotSpreadsheetAction,
  OpenBotSpreadsheetResult,
} from "@t3tools/contracts/openbotSpreadsheet";
import type {
  OpenBotVaultAction,
  OpenBotVaultResult,
  OpenBotVaultSnapshot,
} from "@t3tools/contracts/openbotVault";
import type {
  OpenBotCustomWidgetAction,
  OpenBotCustomWidgetResult,
  OpenBotCustomWidgetsSnapshot,
} from "@t3tools/contracts/openbotWidgets";
import type {
  OpenBotWorkflows,
  OpenBotWorkflowDetail,
  OpenBotWorkflowRuns,
  OpenBotWorkflowResult,
  OpenBotWorkflowAction,
} from "@t3tools/contracts/openbotWorkflows";
import type {
  OpenBotWrappedSummary,
  OpenBotWrappedSummaryInput,
} from "@t3tools/contracts/openbotWrapped";
import {
  type AttachmentSummary,
  SidebarPinStore,
  OWNER_PIN_KEY,
  sidebarPinKey,
  SIDEBAR_PIN_LIMIT,
  INPUT_LIMITS,
  CHANNEL_FOLDER_LIMIT,
  type ChannelCommand,
  type ChannelDraft,
  type ChannelMessage,
  type ChannelPage,
  type ChannelTask,
  type RoutineFlowCanvas,
  type RoutineFlowStep,
  RoutineFlowError,
  type RoutineSchedule,
  WorkflowInputs,
  isReleasedRoutineSchedule,
  channelFolderCoverage,
  folderInside,
} from "@t3tools/openbot-vendor";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import { resolveAttachmentPath } from "../attachmentStore.ts";
import * as ServerConfig from "../config.ts";
import {
  claimPendingAttachments,
  releaseClaimedAttachments,
} from "../orchestration-v2/AttachmentClaims.ts";
import * as DocumentText from "../provider/DocumentText.ts";
import { requireSettingsSecret } from "../secrets/settingsSecretValue.ts";
import * as ServerSettings from "../serverSettings.ts";
import {
  AGENT_ACCESS_AGENT_LIMIT,
  AGENT_ACCESS_MEMBER_LIMIT,
  AGENT_ACCESS_ROLE_LIMIT,
  AGENT_ACCESS_ROLE_NAME_LIMIT,
  ChannelViewer,
  LOCAL_CHANNEL_VIEWER,
  LOCAL_ACCESS_SERVER_ID,
  agentAccessRank,
  agentAccessSnapshot,
} from "./AgentAccessStore.ts";
import {
  ChannelDecisionRouter,
  DEFAULT_DECISION_RECENT_MESSAGES,
  decideChannelRoute,
  resolveDecisionModelFromSettings,
} from "./ChannelDecisionRouter.ts";
import {
  type BotWrappedDeps,
  computeAgentAnalytics,
  computeHostAnalytics,
  computeMemberMessageStats,
  computeWrappedSummary,
} from "./BotWrapped.ts";
import { emailActionRequiredAccess } from "./BotEmail.ts";
import { collectComputerActivityReport } from "./BotExtensions.ts";
import { ChannelThreads } from "./ChannelThreads.ts";
import { OpenBotChannels } from "./OpenBotChannels.ts";
import { makeWorkflowFiles } from "./WorkflowFiles.ts";
import type { ChannelEvent } from "./channelHooks.ts";

export { ChannelViewer };
const localViewer = LOCAL_CHANNEL_VIEWER;

export const viewerForSession = Effect.fn("OpenBotChannelsApi.viewerForSession")(function* (
  session: AuthenticatedSession,
) {
  const admin = session.scopes.includes(AuthAccessWriteScope);
  if (session.subject == "desktop-bootstrap") return { ...localViewer, admin };
  // Pairing subjects identify an authentication method, not a person. Never publish session ids.
  const identity =
    session.proofKeyThumbprint !== undefined
      ? "key:" + session.proofKeyThumbprint
      : "session:" + session.sessionId;
  const bytes = yield* Effect.promise(() =>
    crypto.subtle.digest("SHA-256", new TextEncoder().encode(identity)),
  );
  const digest = Hex.encode(new Uint8Array(bytes).subarray(0, 16));
  return {
    id: "member-" + digest,
    name: session.clientLabel ?? "Member " + digest.slice(0, 6),
    admin,
  };
});
/** Streaming replies change a channel many times a second; clients get at most this often. */
const PUSH_INTERVAL = Duration.millis(100);
const CHANNEL_INITIAL_PAGE_LIMIT = 40;
const CHANNEL_OLDER_PAGE_LIMIT = 60;

const isActiveChannelTask = (task: ChannelTask): boolean =>
  task.state === "queued" || task.state === "running" || task.state === "waiting";

const isStoppedAttentionTask = (task: ChannelTask): boolean =>
  (task.state === "paused" || task.state === "failed") && Boolean(task.error);

const pruneChannelPageTasks = (params: {
  readonly tasks: ReadonlyArray<ChannelTask>;
  readonly messages: ReadonlyArray<ChannelMessage>;
  readonly includeActive: boolean;
  readonly waits?: ReadonlyArray<{ readonly taskId: string }>;
  readonly startingTaskIds?: ReadonlyArray<string>;
}): ChannelTask[] => {
  const { tasks, messages, includeActive, waits, startingTaskIds } = params;
  if (tasks.length === 0) return [];

  const seedIds = new Set<string>();
  const keepIds = new Set<string>();
  const keepRootIds = new Set<string>();
  const messageIds = new Set<string>();
  const messageTaskIds = new Set<string>();

  for (const entry of messages) {
    messageIds.add(entry.id);
    if (entry.taskId !== null) messageTaskIds.add(entry.taskId);
  }

  if (includeActive) {
    if (waits) {
      for (const wait of waits) seedIds.add(wait.taskId);
    }
    if (startingTaskIds) {
      for (const taskId of startingTaskIds) seedIds.add(taskId);
    }
  }

  const keepTask = (task: ChannelTask) => {
    keepIds.add(task.id);
    keepRootIds.add(task.rootTaskId);
    if (task.parentTaskId !== null) keepIds.add(task.parentTaskId);
    for (const dependencyId of task.dependencies) keepIds.add(dependencyId);
  };

  for (const task of tasks) {
    if (
      seedIds.has(task.id) ||
      messageTaskIds.has(task.id) ||
      messageIds.has(task.requestMessageId) ||
      (includeActive && (isActiveChannelTask(task) || isStoppedAttentionTask(task)))
    ) {
      keepTask(task);
    }
  }

  if (keepIds.size === 0 && keepRootIds.size === 0) return [];

  for (const task of tasks) {
    if (
      keepIds.has(task.id) ||
      keepRootIds.has(task.rootTaskId) ||
      (task.parentTaskId !== null && keepIds.has(task.parentTaskId))
    ) {
      keepTask(task);
    }
  }

  return tasks.filter((task) => keepIds.has(task.id) || keepRootIds.has(task.rootTaskId));
};

const failure = (reason: OpenBotChannelErrorReason, message: string) =>
  new OpenBotChannelError({ reason, message });

const stated = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));
const failed = (error: { readonly cause: unknown }) => failure("failed", stated(error.cause));

const toDraft = (draft: OpenBotChannelDraft): ChannelDraft => ({
  name: draft.name,
  title: draft.title,
  instructions: draft.instructions,
  members: draft.members.map((member) => ({ agentId: member.agentId })),
  leadAgentId: draft.leadAgentId,
  ...(draft.isolated === undefined ? {} : { isolated: draft.isolated }),
  ...(draft.browser === undefined ? {} : { browser: draft.browser }),
  ...(draft.icon === undefined ? {} : { icon: draft.icon }),
});

export class OpenBotChannelsApi extends Context.Service<
  OpenBotChannelsApi,
  {
    readonly unread: Stream.Stream<readonly OpenBotUnreadMarker[], OpenBotChannelError>;
    readonly changeUnread: (input: OpenBotUnreadChange) => Effect.Effect<void, OpenBotChannelError>;
    readonly routineCalendar: (
      input: OpenBotRoutineCalendarInput,
    ) => Stream.Stream<OpenBotRoutineCalendar, OpenBotChannelError>;
    readonly workflows: Stream.Stream<OpenBotWorkflows, OpenBotChannelError>;
    readonly workflowDetail: (
      workflowId: string,
    ) => Stream.Stream<OpenBotWorkflowDetail, OpenBotChannelError>;
    readonly workflowRuns: (
      workflowId: string,
    ) => Stream.Stream<OpenBotWorkflowRuns, OpenBotChannelError>;
    readonly workflowAction: (
      input: OpenBotWorkflowAction,
    ) => Effect.Effect<OpenBotWorkflowResult, OpenBotChannelError>;
    readonly vault: Stream.Stream<OpenBotVaultSnapshot, OpenBotChannelError>;
    readonly vaultAction: (
      input: OpenBotVaultAction,
    ) => Effect.Effect<OpenBotVaultResult, OpenBotChannelError>;
    readonly crm: Stream.Stream<OpenBotCrmSnapshot, OpenBotChannelError>;
    readonly crmAction: (
      input: OpenBotCrmAction,
    ) => Effect.Effect<OpenBotCrmResult, OpenBotChannelError>;
    readonly github: Stream.Stream<OpenBotGitHubSnapshot, OpenBotChannelError>;
    readonly githubAction: (
      input: OpenBotGitHubAction,
    ) => Effect.Effect<OpenBotGitHubSnapshot, OpenBotChannelError>;
    readonly messaging: Stream.Stream<OpenBotMessagingSnapshot, OpenBotChannelError>;
    readonly messagingAction: (
      input: OpenBotMessagingAction,
    ) => Effect.Effect<OpenBotMessagingResult, OpenBotChannelError>;
    readonly email: Stream.Stream<OpenBotEmailSnapshot, OpenBotChannelError>;
    readonly emailAction: (
      input: OpenBotEmailAction,
    ) => Effect.Effect<OpenBotEmailResult, OpenBotChannelError>;
    readonly computerUse: Stream.Stream<OpenBotComputerUseSnapshot, OpenBotChannelError>;
    readonly computerUseAction: (
      input: OpenBotComputerUseAction,
    ) => Effect.Effect<OpenBotComputerUseResult, OpenBotChannelError>;
    readonly computerActivity: (
      input: OpenBotComputerActivityInput,
    ) => Effect.Effect<OpenBotComputerActivityReport, OpenBotChannelError>;
    readonly wrappedSummary: (
      input: OpenBotWrappedSummaryInput,
    ) => Effect.Effect<OpenBotWrappedSummary, OpenBotChannelError>;
    readonly agentAnalytics: (
      input: OpenBotAgentAnalyticsInput,
    ) => Effect.Effect<OpenBotAgentAnalytics, OpenBotChannelError>;
    readonly hostAnalytics: (
      input: OpenBotHostAnalyticsInput,
    ) => Effect.Effect<OpenBotHostAnalytics, OpenBotChannelError>;
    readonly memberMessageStats: (
      input: OpenBotMemberMessageStatsInput,
    ) => Effect.Effect<OpenBotMemberMessageStats, OpenBotChannelError>;
    readonly extensions: Stream.Stream<OpenBotExtensionsSnapshot, OpenBotChannelError>;
    readonly extensionsAction: (
      input: OpenBotExtensionsAction,
    ) => Effect.Effect<OpenBotExtensionsResult, OpenBotChannelError>;
    readonly dashboardPages: Stream.Stream<OpenBotDashboardPageList, OpenBotChannelError>;
    readonly dashboardPagesAction: (
      input: OpenBotDashboardPageAction,
    ) => Effect.Effect<OpenBotDashboardPageResult, OpenBotChannelError>;
    readonly widgets: Stream.Stream<OpenBotCustomWidgetsSnapshot, OpenBotChannelError>;
    readonly widgetsAction: (
      input: OpenBotCustomWidgetAction,
    ) => Effect.Effect<OpenBotCustomWidgetResult, OpenBotChannelError>;
    readonly agentExtras: Stream.Stream<OpenBotAgentExtrasSnapshot, OpenBotChannelError>;
    readonly agentExtrasAction: (
      input: OpenBotAgentExtrasAction,
    ) => Effect.Effect<OpenBotAgentExtrasResult, OpenBotChannelError>;
    readonly askUi: Stream.Stream<OpenBotAskUiSnapshot, OpenBotChannelError>;
    readonly askUiAction: (
      input: OpenBotAskUiAction,
    ) => Effect.Effect<OpenBotAskUiResult, OpenBotChannelError>;
    readonly agentTasks: Stream.Stream<OpenBotAgentTasksSnapshot, OpenBotChannelError>;
    readonly agentTaskAction: (
      input: OpenBotAgentTaskAction,
    ) => Effect.Effect<OpenBotAgentTaskResult, OpenBotChannelError>;
    readonly conversationSearch: (
      input: OpenBotConversationSearchInput,
    ) => Effect.Effect<OpenBotConversationSearchResult, OpenBotChannelError>;
    readonly mcpAccess: Stream.Stream<OpenBotMcpAccessState, OpenBotChannelError>;
    readonly mcpAccessAction: (
      input: OpenBotMcpAccessAction,
    ) => Effect.Effect<OpenBotMcpAccessResult, OpenBotChannelError>;
    readonly clientComputer: Stream.Stream<OpenBotClientComputerSnapshot, OpenBotChannelError>;
    readonly clientComputerAction: (
      input: OpenBotClientComputerAction,
    ) => Effect.Effect<OpenBotClientComputerResult, OpenBotChannelError>;
    readonly routineResults: Stream.Stream<OpenBotRoutineResultsSnapshot, OpenBotChannelError>;
    readonly routineResultsAction: (
      input: OpenBotRoutineResultAction,
    ) => Effect.Effect<OpenBotRoutineResultResult, OpenBotChannelError>;
    readonly routineFlows: (
      input: OpenBotRoutineFlowsInput,
    ) => Stream.Stream<OpenBotRoutineFlowCanvas, OpenBotChannelError>;
    readonly routineFlowsAction: (
      input: OpenBotRoutineFlowAction,
    ) => Effect.Effect<OpenBotRoutineFlowResult, OpenBotChannelError>;
    readonly library: Stream.Stream<OpenBotLibrarySnapshot, OpenBotChannelError>;
    readonly libraryAction: (
      input: OpenBotLibraryAction,
    ) => Effect.Effect<OpenBotLibraryResult, OpenBotChannelError>;
    readonly adminPolicies: Stream.Stream<OpenBotAdminPoliciesSnapshot, OpenBotChannelError>;
    readonly adminPoliciesAction: (
      input: OpenBotAdminPoliciesAction,
    ) => Effect.Effect<OpenBotAdminPoliciesResult, OpenBotChannelError>;
    readonly browserProfiles: Stream.Stream<OpenBotBrowserProfilesSnapshot, OpenBotChannelError>;
    readonly browserProfilesAction: (
      input: OpenBotBrowserProfilesAction,
    ) => Effect.Effect<OpenBotBrowserProfilesResult, OpenBotChannelError>;
    readonly googleApps: Stream.Stream<OpenBotGoogleAppsSnapshot, OpenBotChannelError>;
    readonly googleAppsAction: (
      input: OpenBotGoogleAppsAction,
    ) => Effect.Effect<OpenBotGoogleAppsResult, OpenBotChannelError>;
    readonly sideQuestion: (
      input: OpenBotSideQuestionInput,
    ) => Effect.Effect<OpenBotSideQuestionResult, OpenBotChannelError>;
    readonly queueAction: (
      input: OpenBotQueueAction,
      sessionId?: string,
    ) => Effect.Effect<OpenBotQueueResult, OpenBotChannelError>;
    readonly approvalAutomation: Stream.Stream<
      OpenBotApprovalAutomationSnapshot,
      OpenBotChannelError
    >;
    readonly approvalAutomationAction: (
      input: OpenBotApprovalAutomationAction,
    ) => Effect.Effect<OpenBotApprovalAutomationResult, OpenBotChannelError>;
    readonly contextAction: (
      input: OpenBotContextAction,
    ) => Effect.Effect<OpenBotContextResult, OpenBotChannelError>;
    readonly access: Stream.Stream<OpenBotAccessSnapshot, OpenBotChannelError>;
    readonly accessAction: (
      input: OpenBotAccessAction,
    ) => Effect.Effect<OpenBotAccessResult, OpenBotChannelError>;
    readonly notificationRules: Stream.Stream<
      OpenBotNotificationRulesSnapshot,
      OpenBotChannelError
    >;
    readonly notificationRulesAction: (
      input: OpenBotNotificationRulesAction,
      sessionId?: string,
    ) => Effect.Effect<OpenBotNotificationRulesResult, OpenBotChannelError>;
    readonly attention: Stream.Stream<OpenBotAttentionSnapshot, OpenBotChannelError>;
    readonly attentionAction: (
      input: OpenBotAttentionAction,
    ) => Effect.Effect<OpenBotAttentionResult, OpenBotChannelError>;
    readonly clientBrowser: Stream.Stream<OpenBotClientBrowserSnapshot, OpenBotChannelError>;
    readonly clientBrowserAction: (
      input: OpenBotClientBrowserAction,
    ) => Effect.Effect<OpenBotClientBrowserResult, OpenBotChannelError>;
    readonly mobileBridge: Stream.Stream<OpenBotMobileBridgeSnapshot, OpenBotChannelError>;
    readonly mobileBridgeAction: (
      input: OpenBotMobileBridgeAction,
    ) => Effect.Effect<OpenBotMobileBridgeResult, OpenBotChannelError>;
    readonly followUps: Stream.Stream<OpenBotFollowUpsSnapshot, OpenBotChannelError>;
    readonly followUpsAction: (
      input: OpenBotFollowUpsAction,
    ) => Effect.Effect<OpenBotFollowUpsResult, OpenBotChannelError>;
    readonly outlook: Stream.Stream<OpenBotOutlookSnapshot, OpenBotChannelError>;
    readonly outlookAction: (
      input: OpenBotOutlookAction,
    ) => Effect.Effect<OpenBotOutlookResult, OpenBotChannelError>;
    readonly archivedThreads: Stream.Stream<OpenBotArchivedThreadsSnapshot, OpenBotChannelError>;
    readonly archivedThreadsAction: (
      input: OpenBotArchivedThreadsAction,
    ) => Effect.Effect<OpenBotArchivedThreadsResult, OpenBotChannelError>;
    readonly spreadsheetAction: (
      input: OpenBotSpreadsheetAction,
    ) => Effect.Effect<OpenBotSpreadsheetResult, OpenBotChannelError>;
    readonly meet: Stream.Stream<OpenBotMeetSnapshot, OpenBotChannelError>;
    readonly meetAction: (
      input: OpenBotMeetAction,
    ) => Effect.Effect<OpenBotMeetResult, OpenBotChannelError>;
    readonly webhooks: (
      target: OpenBotRoutineTarget,
    ) => Stream.Stream<OpenBotWebhooks, OpenBotChannelError>;
    readonly changeWebhook: (
      input: OpenBotWebhookInput,
    ) => Effect.Effect<OpenBotWebhookResult, OpenBotChannelError>;
    readonly routineAutomation: (
      input: OpenBotRoutineAutomationInput,
    ) => Effect.Effect<string | null, OpenBotChannelError>;
    readonly routineFeed: Stream.Stream<OpenBotRoutineFeed, OpenBotChannelError>;
    readonly changeRoutineFeed: (
      action: OpenBotRoutineFeedAction,
    ) => Effect.Effect<void, OpenBotChannelError>;
    readonly tables: Stream.Stream<readonly OpenBotSharedTable[], OpenBotChannelError>;
    readonly deleteTable: (name: string) => Effect.Effect<void, OpenBotChannelError>;
    readonly dashboard: Stream.Stream<OpenBotDashboard, OpenBotChannelError>;
    readonly changeDashboard: (
      action: OpenBotDashboardAction,
    ) => Effect.Effect<OpenBotDashboard, OpenBotChannelError>;
    readonly layout: Stream.Stream<OpenBotSidebarLayout, OpenBotChannelError>;
    readonly changeLayout: (
      action: OpenBotSidebarAction,
    ) => Effect.Effect<OpenBotSidebarLayout, OpenBotChannelError>;
    readonly pins: Stream.Stream<OpenBotSidebarPins, OpenBotChannelError>;
    readonly changePin: (
      input: OpenBotSidebarPinChange,
    ) => Effect.Effect<OpenBotSidebarPins, OpenBotChannelError>;
    readonly agentMark: ReturnType<typeof makeBotMessageActions>["agentMark"];
    readonly messageState: ReturnType<typeof makeBotMessageActions>["messageState"];
    readonly changeMessage: ReturnType<typeof makeBotMessageActions>["changeMessage"];
    /** Every channel, archived ones included, then again whenever one changes. */
    readonly list: Stream.Stream<OpenBotChannelList, OpenBotChannelError>;
    /** The channel's latest page, then again whenever the channel changes. */
    readonly page: (channelId: string) => Stream.Stream<OpenBotChannelPage, OpenBotChannelError>;
    readonly older: (
      channelId: string,
      beforeSequence: number,
    ) => Effect.Effect<OpenBotChannelPage, OpenBotChannelError>;
    readonly save: (input: {
      readonly channelId?: string | undefined;
      readonly draft: OpenBotChannelDraft;
    }) => Effect.Effect<OpenBotChannel, OpenBotChannelError>;
    readonly archive: (channelId: string) => Effect.Effect<void, OpenBotChannelError>;
    readonly restore: (channelId: string) => Effect.Effect<void, OpenBotChannelError>;
    readonly remove: (channelId: string) => Effect.Effect<void, OpenBotChannelError>;
    readonly send: (input: OpenBotChannelSendInput) => Effect.Effect<void, OpenBotChannelError>;
    readonly task: (input: OpenBotChannelTaskInput) => Effect.Effect<void, OpenBotChannelError>;
    readonly setRetry: (
      input: OpenBotChannelRetryInput,
    ) => Effect.Effect<void, OpenBotChannelError>;
    /** The channel's memories, then again whenever they change. */
    readonly memories: (
      channelId: string,
    ) => Stream.Stream<OpenBotChannelMemories, OpenBotChannelError>;
    readonly memory: (input: OpenBotChannelMemoryInput) => Effect.Effect<void, OpenBotChannelError>;
    readonly folders: (
      target: OpenBotFolderTarget,
    ) => Effect.Effect<OpenBotChannelFolderList, OpenBotChannelError>;
    readonly folder: (
      input: OpenBotChannelFolderInput,
    ) => Effect.Effect<OpenBotChannelFolderChange, OpenBotChannelError>;
    readonly routines: (
      target: OpenBotRoutineTarget,
    ) => Stream.Stream<OpenBotChannelRoutineList, OpenBotChannelError>;
    readonly routine: (
      input: OpenBotChannelRoutineInput,
    ) => Effect.Effect<void, OpenBotChannelError>;
    readonly routineRuns: (
      input: OpenBotChannelRoutineRunsInput,
    ) => Effect.Effect<OpenBotChannelRoutineRuns, OpenBotChannelError>;
    readonly setImage: (
      input: OpenBotChannelImageInput,
    ) => Effect.Effect<void, OpenBotChannelError>;
    readonly context: (
      input: OpenBotChannelContextInput,
    ) => Effect.Effect<void, OpenBotChannelError>;
    readonly read: (input: OpenBotChannelReadInput) => Effect.Effect<void, OpenBotChannelError>;
    readonly channelMessageMarks: (
      channelId: string,
    ) => Effect.Effect<OpenBotChannelMessageMarks, OpenBotChannelError>;
    readonly channelMessageMark: (
      input: OpenBotChannelMessageMarkInput,
    ) => Effect.Effect<OpenBotChannelMessageMarks, OpenBotChannelError>;
    readonly deleteMessage: (
      channelId: string,
      messageId: string,
    ) => Effect.Effect<void, OpenBotChannelError>;
  }
>()("t3/openbot/OpenBotChannelsApi") {}

const previewKindOf = (mimeType: string): AttachmentSummary["previewKind"] =>
  mimeType.startsWith("image/")
    ? "image"
    : mimeType == "application/pdf"
      ? "pdf"
      : mimeType.startsWith("text/")
        ? "text"
        : "none";

const DecisionRouteJson = Schema.fromJsonString(OpenBotChannelDecisionRoute);
const encodeDecisionRoute = Schema.encodeSync(DecisionRouteJson);
const decodeDecisionRoute = Schema.decodeUnknownOption(DecisionRouteJson);
const decodeUnknownJsonOption = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));
const encodeStringArrayJson = Schema.encodeSync(Schema.fromJsonString(Schema.Array(Schema.String)));
const SOFT_DELETED_DM_PLACEHOLDERS = new Set(["[deleted]", "[message deleted]"]);
const escapeSqlLike = (value: string): string => value.replace(/[\\%_]/g, (ch) => `\\${ch}`);

const make = Effect.gen(function* () {
  const channels = yield* OpenBotChannels;
  const sqlClientOpt = yield* Effect.serviceOption(SqlClient.SqlClient);
  const serverSettingsOpt = yield* Effect.serviceOption(ServerSettings.ServerSettingsService);
  const secretResolverOpt = yield* Effect.serviceOption(SecretResolver.SecretResolver);
  const decisionRouterOpt = yield* Effect.serviceOption(ChannelDecisionRouter);
  const files = yield* makeWorkflowFiles(channels);
  const workflowAction = channels.workflows.action(channels.webhooks);
  const { service } = channels;
  const random = yield* SecureRandom.SecureRandom;
  const threads = yield* ChannelThreads;
  const config = yield* ServerConfig.ServerConfig;
  const { attachmentsDir } = config;
  const path = yield* Path.Path;
  const folderLock = yield* Semaphore.make(1);
  const claiming = yield* Effect.context<
    ServerConfig.ServerConfig | FileSystem.FileSystem | DocumentText.DocumentText
  >();
  // A send claims its uploads first; the channel layer then asks for them by id as it commits.
  const claimed = new Map<string, AttachmentSummary & { path: string }>();
  channels.mailbox.channelUploads = (ids) => ids.flatMap((id) => claimed.get(id) ?? []);
  const uploadOf = (attachment: ChatAttachment) => {
    const path = resolveAttachmentPath({ attachmentsDir, attachment });
    if (path === null) return [];
    return [
      {
        id: attachment.id,
        name: attachment.name,
        size: attachment.sizeBytes,
        kind: attachment.type == "image" ? ("image" as const) : ("file" as const),
        mimeType: attachment.mimeType,
        previewKind: previewKindOf(attachment.mimeType),
        previewUrl: null,
        path,
      },
    ];
  };

  const knownBot = (botId: string) =>
    channels.bots.get(botId) != null
      ? Effect.void
      : Effect.fail(failure("not-found", `No bot ${botId}.`));
  const known = (channelId: string) =>
    service.store.exists(channelId)
      ? Effect.succeed(channelId)
      : Effect.fail(failure("not-found", `No channel ${channelId}.`));

  const command = Effect.fn("OpenBotChannelsApi.command")(function* (
    build: (operationId: string) => ChannelCommand,
  ) {
    const operationId = yield* random.uuidV4();
    const { id, name } = yield* ChannelViewer;
    return yield* service.command(build(operationId), { id, name }).pipe(Effect.mapError(failed));
  });

  // Coalesces bursts of changes into one read at most every PUSH_INTERVAL, always ending on the
  // latest state, so a streaming reply never floods the socket.
  const changes = <A>(
    relevant: (event: ChannelEvent) => boolean,
    read: Effect.Effect<A, OpenBotChannelError>,
  ): Stream.Stream<A, OpenBotChannelError> =>
    Stream.unwrap(
      Effect.gen(function* () {
        const subscription = yield* PubSub.subscribe(channels.events);
        return Stream.concat(
          Stream.fromEffect(read),
          Stream.fromSubscription(subscription).pipe(
            Stream.filter(relevant),
            Stream.buffer({ capacity: 1, strategy: "sliding" }),
            Stream.throttle({
              cost: () => 1,
              units: 1,
              duration: PUSH_INTERVAL,
              strategy: "shape",
            }),
            Stream.mapEffect(() => read),
          ),
        );
      }),
    );

  // The T3 threads the channel's bots work it in, as OpenBot's per-member contexts name them.
  const memberThreads = (contexts: ReadonlyArray<{ agentId: string; threadId: string }>) =>
    contexts.flatMap((context) => {
      const link = channels.links.get(context.threadId);
      return link ? [{ ...context, t3ThreadId: link.t3ThreadId }] : [];
    });
  const anyBusy = (contexts: ReadonlyArray<{ agentId: string; threadId: string }>) =>
    Effect.forEach(memberThreads(contexts), (thread) => threads.busy(thread.t3ThreadId)).pipe(
      Effect.map((busy) => busy.some(Boolean)),
      Effect.mapError((error) => failure("failed", error.reason)),
    );
  const WAIT_FOR_BOTS = "Wait for the bots in this channel to finish first.";

  const attempt = <A>(read: () => A) =>
    Effect.try({ try: read, catch: (cause) => failure("failed", stated(cause)) });

  const folderOwner = Effect.fn("OpenBotChannelsApi.folderOwner")(function* (
    target: OpenBotFolderTarget,
  ) {
    if ("channelId" in target) {
      const channelId = yield* known(target.channelId);
      const channel = yield* attempt(() => service.store.get(channelId));
      return {
        current: channel.folders ?? [],
        members: channel.members.map((member) => member.agentId),
        limit: CHANNEL_FOLDER_LIMIT,
        save: (folders: string[]) =>
          service.setFolders(channelId, folders).pipe(
            Effect.mapError(failed),
            Effect.map((updated) => updated.folders ?? []),
          ),
      };
    }
    const { botId, exclusions } = target;
    const readBot = () =>
      Effect.fromNullishOr(channels.bots.get(botId)).pipe(
        Effect.mapError(() => failure("not-found", `No bot ${botId}.`)),
      );
    const bot = yield* readBot();
    if (exclusions && !(yield* channels.folders.ensureShared)) {
      return yield* failure("failed", "The shared folder is unavailable.");
    }
    return {
      current: (exclusions ? bot.excludedFolders : bot.additionalFolders) ?? [],
      exclusions,
      projectId: bot.projectId,
      workspace: bot.workspacePath,
      members: [botId],
      limit: OPENBOT_BOT_FOLDER_LIMIT,
      save: Effect.fn("OpenBotChannelsApi.saveBotFolders")(function* (folders: string[]) {
        // Folder checks yield to the filesystem. Preserve profile edits made meanwhile.
        const current = yield* readBot();
        yield* attempt(() =>
          channels.bots.upsert(
            exclusions
              ? { ...current, excludedFolders: folders }
              : { ...current, additionalFolders: folders },
          ),
        );
        yield* PubSub.publish(channels.events, { type: "memberFolders", agentIds: [botId] });
        return folders;
      }),
    };
  });
  const folderList = (folders: ReadonlyArray<string>): Effect.Effect<OpenBotChannelFolderList> =>
    Effect.forEach(folders, (folderPath) =>
      channels.folders
        .available(folderPath)
        .pipe(Effect.map((found) => ({ path: folderPath, found }))),
    ).pipe(Effect.map((items) => ({ folders: items })));
  const requireAdmin = ChannelViewer.pipe(
    Effect.filterOrFail(
      (viewer) => viewer.admin,
      () => failure("refused", "Only administrators can archive, restore or delete channels."),
    ),
  );
  const guardSafeMode = (kind: "chat" | "manage" = "manage") =>
    channels.safeMode
      .guardOperation(kind)
      .pipe(Effect.mapError((error) => failure("refused", error.message)));
  const ROUTINE_FLOW_STEP_TEXT_LIMIT = 12_000;
  const clipFlowText = (text: string) =>
    text.length > ROUTINE_FLOW_STEP_TEXT_LIMIT ? text.slice(0, ROUTINE_FLOW_STEP_TEXT_LIMIT) : text;
  const clipFlowStep = (step: RoutineFlowStep): RoutineFlowStep => ({
    ...step,
    input: clipFlowText(step.input),
    output: step.output === null ? null : clipFlowText(step.output),
    error: step.error === null ? null : clipFlowText(step.error),
  });
  const hiddenFlowAgentIds = (viewer: {
    readonly id: string;
    readonly admin: boolean;
  }): Set<string> => {
    if (viewer.admin) return new Set();
    const hidden = new Set<string>();
    for (const bot of channels.bots.all()) {
      if (bot.hiddenAt) {
        hidden.add(bot.id);
        continue;
      }
      const level = channels.agentAccess.levelForPerson(
        viewer.id,
        bot.id,
        "manage",
        LOCAL_ACCESS_SERVER_ID,
        "member",
      );
      if (agentAccessRank(level) < agentAccessRank("view")) {
        hidden.add(bot.id);
      }
    }
    return hidden;
  };
  const routineFlowFailure = (error: { readonly cause: unknown }) =>
    error.cause instanceof RoutineFlowError
      ? failure("refused", error.cause.message)
      : failed(error);
  const filterRoutineFlowCanvas = (
    canvas: RoutineFlowCanvas,
    hidden: ReadonlySet<string>,
    admin: boolean,
  ): OpenBotRoutineFlowCanvas => {
    const nodeAgent = (nodeKey: string) =>
      nodeKey.startsWith("agent:") ? nodeKey.slice("agent:".length) : null;
    const nodeRoutine = (nodeKey: string) =>
      nodeKey.startsWith("routine:") ? nodeKey.slice("routine:".length) : null;
    const visibleRoutineIds = new Set(
      canvas.routines
        .filter(
          ({ routine }) =>
            (routine.trigger.kind !== "schedule" ||
              isReleasedRoutineSchedule(routine.trigger.schedule)) &&
            !hidden.has(routine.agentId) &&
            canvas.links.every(
              (link) =>
                link.routineId !== routine.id ||
                (!hidden.has(link.fromAgentId) && !hidden.has(link.toAgentId)),
            ),
        )
        .map(({ routine }) => routine.id),
    );
    return {
      agentId: canvas.agentId,
      routines: canvas.routines
        .filter(({ routine }) => visibleRoutineIds.has(routine.id))
        .map((flow) => ({
          routine:
            flow.routine.trigger.kind === "webhook" && !admin
              ? {
                  ...flow.routine,
                  trigger: { ...flow.routine.trigger, url: null },
                }
              : flow.routine,
          recentRuns: flow.recentRuns.map(({ agentId, ...rest }) => ({
            ...rest,
            botId: agentId,
          })),
          upcomingRuns: flow.upcomingRuns,
          steps: flow.steps.map(clipFlowStep),
        })),
      links: canvas.links.filter((link) => visibleRoutineIds.has(link.routineId)),
      positions: canvas.positions.filter((position) => {
        const routineId = nodeRoutine(position.nodeKey);
        return routineId
          ? visibleRoutineIds.has(routineId)
          : !hidden.has(nodeAgent(position.nodeKey) ?? "");
      }),
      placedAgentIds: canvas.placedAgentIds.filter((agentId) => !hidden.has(agentId)),
    };
  };
  const db = channels.database.connection;
  db.exec(`CREATE TABLE IF NOT EXISTS t3_bot_unread (
    member_id TEXT NOT NULL,bot_id TEXT NOT NULL,thread_id TEXT NOT NULL,message_id TEXT NOT NULL,token TEXT NOT NULL,
    PRIMARY KEY(member_id, thread_id)
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS t3_channel_unread (
    member_id TEXT NOT NULL,channel_id TEXT NOT NULL,token TEXT NOT NULL,
    PRIMARY KEY(member_id, channel_id)
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS t3_channel_decision_config (
    channel_id TEXT PRIMARY KEY,
    enabled INTEGER NOT NULL DEFAULT 1
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS t3_channel_decision_routes (
    channel_id TEXT NOT NULL,
    message_id TEXT NOT NULL,
    payload TEXT NOT NULL,
    PRIMARY KEY(channel_id, message_id)
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS t3_channel_message_pins (
    channel_id TEXT NOT NULL,
    message_id TEXT NOT NULL,
    author_name TEXT NOT NULL,
    text TEXT NOT NULL,
    pinned_at TEXT NOT NULL,
    pinned_by TEXT NOT NULL,
    PRIMARY KEY (channel_id, message_id)
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS t3_channel_message_reactions (
    channel_id TEXT NOT NULL,
    message_id TEXT NOT NULL,
    member_id TEXT NOT NULL,
    emoji TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (channel_id, message_id, member_id)
  )`);

  const readChannelMessageMarks = (
    channelId: string,
    viewerId: string,
  ): OpenBotChannelMessageMarks => {
    const pinRows = db
      .prepare(
        "SELECT message_id, author_name, text, pinned_at, pinned_by FROM t3_channel_message_pins WHERE channel_id = ? ORDER BY pinned_at DESC, rowid DESC",
      )
      .all(channelId) as Array<{
      message_id: unknown;
      author_name: unknown;
      text: unknown;
      pinned_at: unknown;
      pinned_by: unknown;
    }>;
    const pins: OpenBotChannelPinnedMessage[] = pinRows.map((row) => ({
      messageId: String(row.message_id),
      authorName: String(row.author_name),
      text: String(row.text),
      pinnedAt: String(row.pinned_at),
      pinnedBy: String(row.pinned_by),
    }));
    const reactionRows = db
      .prepare(
        "SELECT message_id, member_id, emoji FROM t3_channel_message_reactions WHERE channel_id = ? ORDER BY updated_at ASC, rowid ASC",
      )
      .all(channelId) as Array<{
      message_id: unknown;
      member_id: unknown;
      emoji: unknown;
    }>;
    const reactions: Record<string, string> = {};
    const reactionsByMessage: Record<string, Record<string, string[]>> = {};
    for (const row of reactionRows) {
      const msgId = String(row.message_id);
      const memberId = String(row.member_id);
      const emoji = String(row.emoji);
      if (memberId === viewerId || reactions[msgId] === undefined) {
        reactions[msgId] = emoji;
      }
      const byEmoji = (reactionsByMessage[msgId] ??= {});
      const members = (byEmoji[emoji] ??= []);
      if (!members.includes(memberId)) members.push(memberId);
    }
    return {
      channelId,
      pins,
      reactions,
      reactionsByMessage,
    };
  };

  const readDecisionRoutingEnabled = (channelId: string): boolean => {
    const row = db
      .prepare("SELECT enabled FROM t3_channel_decision_config WHERE channel_id=?")
      .get(channelId);
    return row === undefined ? true : Number(row.enabled) !== 0;
  };
  const readAllDecisionRoutingEnabled = (): Map<string, boolean> =>
    new Map(
      db
        .prepare("SELECT channel_id, enabled FROM t3_channel_decision_config")
        .all()
        .map((row) => [String(row.channel_id), Number(row.enabled) !== 0]),
    );
  const writeDecisionRoutingEnabled = (channelId: string, enabled: boolean): void => {
    db.prepare(
      "INSERT OR REPLACE INTO t3_channel_decision_config(channel_id, enabled) VALUES(?, ?)",
    ).run(channelId, enabled ? 1 : 0);
  };
  const saveDecisionRoute = (
    channelId: string,
    messageId: string,
    route: OpenBotChannelDecisionRoute,
  ): void => {
    db.prepare(
      "INSERT OR REPLACE INTO t3_channel_decision_routes(channel_id, message_id, payload) VALUES(?, ?, ?)",
    ).run(channelId, messageId, encodeDecisionRoute(route));
  };
  const readDecisionRoutesForChannel = (
    channelId: string,
    messageIds: ReadonlySet<string>,
  ): Map<string, OpenBotChannelDecisionRoute> => {
    const routes = new Map<string, OpenBotChannelDecisionRoute>();
    if (messageIds.size === 0) return routes;
    const ids = [...messageIds];
    const placeholders = ids.map(() => "?").join(", ");
    const rows = db
      .prepare(
        `SELECT message_id, payload FROM t3_channel_decision_routes WHERE channel_id=? AND message_id IN (${placeholders})`,
      )
      .all(channelId, ...ids);
    for (const row of rows) {
      const messageId = String(row.message_id);
      const decoded = decodeDecisionRoute(String(row.payload));
      if (Option.isSome(decoded)) routes.set(messageId, decoded.value);
    }
    return routes;
  };

  const readPage = Effect.fn("OpenBotChannelsApi.readPage")(function* (
    channelId: string,
    before?: number,
  ) {
    const viewer = yield* ChannelViewer;
    const limit = before === undefined ? CHANNEL_INITIAL_PAGE_LIMIT : CHANNEL_OLDER_PAGE_LIMIT;
    const page = yield* attempt((): ChannelPage => {
      const stored = service.store.page(channelId, before, limit);
      if (before !== undefined) {
        return {
          ...stored,
          tasks: pruneChannelPageTasks({
            tasks: stored.tasks,
            messages: stored.messages,
            includeActive: false,
          }),
        };
      }
      const tasksWithSeen = service.store.withSeenDependencies(channelId, stored.tasks);
      const waits = service.taskWaits(channelId, tasksWithSeen);
      const startingTaskIds = service.startingTaskIds(channelId, tasksWithSeen);
      return {
        ...stored,
        tasks: pruneChannelPageTasks({
          tasks: tasksWithSeen,
          messages: stored.messages,
          includeActive: true,
          waits,
          startingTaskIds,
        }),
        ...(waits.length > 0 ? { waits } : {}),
        ...(startingTaskIds.length > 0 ? { startingTaskIds } : {}),
      };
    });
    const decisionRoutingEnabled = yield* attempt(() => readDecisionRoutingEnabled(channelId));
    const messageIds = new Set(page.messages.map((entry) => entry.id));
    const routes = yield* attempt(() => readDecisionRoutesForChannel(channelId, messageIds));
    const decisionRoutes = routes.size > 0 ? Object.fromEntries(routes.entries()) : undefined;
    const marks = yield* attempt(() => readChannelMessageMarks(channelId, viewer.id));
    const workingSteps = before === undefined ? channels.turns.channelSteps(channelId) : undefined;
    return {
      ...page,
      channel: {
        ...page.channel,
        decisionRoutingEnabled,
        parallelLimit: channels.channelParallelLimit(channelId),
      },
      messages: page.messages.map((entry) => {
        const route = routes.get(entry.id);
        return {
          ...entry,
          ...(entry.author.kind == "member" ? { own: entry.author.id == viewer.id } : {}),
          ...(route !== undefined ? { decisionRoute: route } : {}),
        };
      }),
      ...(workingSteps !== undefined && workingSteps.length > 0 ? { workingSteps } : {}),
      ...(decisionRoutes !== undefined ? { decisionRoutes } : {}),
      ...(marks.pins.length > 0 ? { pins: marks.pins } : {}),
      ...(Object.keys(marks.reactions).length > 0 ? { reactions: marks.reactions } : {}),
      ...(marks.reactionsByMessage && Object.keys(marks.reactionsByMessage).length > 0
        ? { reactionsByMessage: marks.reactionsByMessage }
        : {}),
    };
  });

  const pinStore = new SidebarPinStore(path.join(config.stateDir, "openbot-sidebar-pins.json"));
  const loadPins = yield* Effect.cached(pinStore.load().pipe(Effect.mapError(failed)));
  const pinLock = yield* Semaphore.make(1);
  const unreadLock = yield* Semaphore.make(1);
  // T3 grants host management to the owner's paired devices. Other members keep separate lists.
  const preferenceKey = Effect.map(ChannelViewer, (viewer) =>
    viewer.admin ? OWNER_PIN_KEY : viewer.id,
  );
  const pinsFor = (key: string): OpenBotSidebarPins => {
    const { items, folderItems = [], updatedAt } = pinStore.snapshot(key);
    // A removed bot can be restored. Only validate new pins so edits don't erase its position.
    return { items, folderItems, updatedAt };
  };
  const exists = (item: OpenBotSidebarPin) =>
    item.kind == "agent" ? channels.bots.has(item.id) : service.store.exists(item.id);
  const messageActions = makeBotMessageActions(channels, threads, ChannelViewer, random, changes);
  return OpenBotChannelsApi.of({
    unread: Stream.unwrap(
      Effect.gen(function* () {
        const key = yield* preferenceKey;
        return changes(
          (event) => event.type == "botUnread" && event.key == key,
          attempt(() =>
            db
              .prepare(
                "SELECT bot_id,thread_id,message_id,token FROM t3_bot_unread WHERE member_id=? ORDER BY rowid DESC",
              )
              .all(key)
              .map((row) => ({
                botId: String(row.bot_id),
                threadId: ThreadId.make(String(row.thread_id)),
                messageId: MessageId.make(String(row.message_id)),
                token: String(row.token),
              })),
          ),
        );
      }),
    ),
    changeUnread: Effect.fn("OpenBotChannelsApi.changeUnread")(function* (input) {
      yield* guardSafeMode("chat");
      const key = yield* preferenceKey;
      const { botId, threadId } = input;
      if (input._tag == "read") {
        if (input.lastReadMessageId) {
          yield* messageActions
            .markReadCursor(botId, threadId, input.lastReadMessageId)
            .pipe(Effect.ignore);
        }
        const cleared = yield* attempt(() =>
          db
            .prepare(
              "DELETE FROM t3_bot_unread WHERE member_id=? AND bot_id=? AND thread_id=? AND token=?",
            )
            .run(key, botId, threadId, input.token),
        );
        if (!cleared.changes) return;
      } else {
        const isCode = botId === "code";
        const bot = isCode ? undefined : channels.bots.get(botId);
        if (!isCode && !bot) return yield* failure("not-found", "Unknown bot.");
        const projectId = bot
          ? bot.projectId
          : yield* threads
              .botChatProject(threadId)
              .pipe(Effect.mapError((error) => failure("failed", error.reason)));
        if (!projectId)
          return yield* failure("not-found", "This conversation is no longer available.");
        const ref = input.messageId;
        const chat = yield* threads
          .chatMessages(projectId, threadId, ref ? [ref] : "latest")
          .pipe(Effect.mapError((error) => failure("failed", error.reason)));
        if (!chat) return yield* failure("not-found", "This conversation is no longer available.");
        const deletedIds = new Set(
          (yield* attempt(() =>
            db
              .prepare(
                "SELECT message_id FROM t3_bot_message_marks WHERE bot_id=? AND thread_id=? AND deleted_at IS NOT NULL",
              )
              .all(botId, threadId),
          )).map((row) => String(row.message_id)),
        );
        const first = ref
          ? chat.messages.find((item) => item.id == ref && !deletedIds.has(item.id))
          : chat.messages.findLast(
              (item) => item.author == "assistant" && !deletedIds.has(item.id),
            );
        if (!first) {
          if (!ref) return;
          return yield* failure("not-found", "This message is no longer available.");
        }
        const token = yield* random.uuidV4();
        yield* attempt(() =>
          db
            .prepare(
              "INSERT OR REPLACE INTO t3_bot_unread(member_id,bot_id,thread_id,message_id,token) VALUES(?,?,?,?,?)",
            )
            .run(key, botId, threadId, first.id, token),
        );
      }
      yield* PubSub.publish(channels.events, { type: "botUnread", key });
    }, unreadLock.withPermits(1)),
    routineCalendar: (input) => {
      const from = DateTime.make(input.from);
      const to = DateTime.make(input.to);
      if (Option.isNone(from) || Option.isNone(to))
        return Stream.fail(failure("failed", "Invalid routine calendar date."));
      const length = DateTime.toEpochMillis(to.value) - DateTime.toEpochMillis(from.value);
      if (length <= 0 || length > INPUT_LIMITS.routineCalendarDays * 86_400_000)
        return Stream.fail(failure("failed", "Invalid routine calendar range."));
      return Stream.unwrap(
        Effect.gen(function* () {
          const viewer = yield* ChannelViewer;
          return changes(
            (event) =>
              event.type == "routines" ||
              event.type == "botRoutines" ||
              event.type == "routineFlows" ||
              event.type == "bots" ||
              event.type == "access" ||
              event.type == "workflow" ||
              (event.type == "changed" && !event.messagesOnly),
            Effect.all({
              calendar: channels.routineFeed.calendar(
                DateTime.toDateUtc(from.value),
                DateTime.toDateUtc(to.value),
              ),
              workflows: channels.workflows.scheduledCalendar(input),
            }).pipe(
              Effect.map(({ calendar, workflows }) => {
                if (viewer.admin) return { ...calendar, workflows };
                const hidden = hiddenFlowAgentIds(viewer);
                const visibleRoutines = calendar.routines.filter((routine) => {
                  if (routine.owner.kind === "agent") {
                    return (
                      !hidden.has(routine.owner.agentId) &&
                      channels.bots.get(routine.owner.agentId) != null
                    );
                  }
                  if (!service.store.exists(routine.owner.channelId)) return false;
                  const channel = service.store.get(routine.owner.channelId);
                  return (
                    !channel.archived &&
                    (channel.members.length === 0 ||
                      channel.members.some((member) => !hidden.has(member.agentId)))
                  );
                });
                const visibleRoutineIds = new Set(visibleRoutines.map((routine) => routine.id));
                const access = {
                  admin: false as const,
                  agentLevel: (agentId: string) =>
                    channels.agentAccess.levelForPerson(
                      viewer.id,
                      agentId,
                      "manage",
                      LOCAL_ACCESS_SERVER_ID,
                      "member",
                    ),
                };
                const knownIds = new Set(
                  channels.bots
                    .all()
                    .filter((bot) => !bot.hiddenAt)
                    .map((bot) => bot.id),
                );
                const visibleWorkflowIds = new Set(
                  channels.workflows
                    .listWithGraphs()
                    .filter((entry) =>
                      channels.workflows.visibility.memberSees(access, entry.graph, knownIds),
                    )
                    .map((entry) => entry.summary.id),
                );
                return {
                  routines: visibleRoutines,
                  runs: calendar.runs.filter((run) => visibleRoutineIds.has(run.routineId)),
                  workflows: workflows.filter((wf) => visibleWorkflowIds.has(wf.workflowId)),
                };
              }),
            ),
          );
        }),
      );
    },
    workflows: Stream.unwrap(
      Effect.gen(function* () {
        const viewer = yield* ChannelViewer;
        const readVisibleList = Effect.fn("OpenBotChannelsApi.readVisibleWorkflows")(function* () {
          const raw = yield* channels.workflows.list;
          if (viewer.admin) return raw;
          const access = {
            admin: false,
            agentLevel: (agentId: string) =>
              channels.agentAccess.levelForPerson(
                viewer.id,
                agentId,
                "manage",
                LOCAL_ACCESS_SERVER_ID,
                "member",
              ),
          };
          const knownIds = new Set(channels.bots.all().map((bot) => bot.id));
          const byId = new Map(
            channels.workflows.listWithGraphs().map((entry) => [entry.summary.id, entry.graph]),
          );
          const visibleItems = raw.items.filter((item) => {
            const graph = byId.get(item.id);
            return graph
              ? channels.workflows.visibility.memberSees(access, graph, knownIds)
              : false;
          });
          const visibleIds = new Set(visibleItems.map((item) => item.id));
          const placedEntries = Object.entries(raw.folders.placement);
          const filledFolders = new Set(placedEntries.map(([, folderId]) => folderId));
          const visiblePlacement = Object.fromEntries(
            placedEntries.filter(([wfId]) => visibleIds.has(wfId)),
          );
          const keptFolders = new Set(Object.values(visiblePlacement));
          return {
            ...raw,
            items: visibleItems,
            folders: {
              ...raw.folders,
              folders: raw.folders.folders.filter(
                (folder) => !filledFolders.has(folder.id) || keptFolders.has(folder.id),
              ),
              placement: visiblePlacement,
            },
            notice: raw.notice && visibleIds.has(raw.notice.workflowId) ? raw.notice : null,
          };
        });
        return changes(
          (event) => event.type == "workflow" || event.type == "access" || event.type == "bots",
          readVisibleList(),
        );
      }),
    ),
    workflowDetail: (id) =>
      Stream.unwrap(
        Effect.gen(function* () {
          const viewer = yield* ChannelViewer;
          const readDetail = Effect.fn("OpenBotChannelsApi.readWorkflowDetail")(function* () {
            const raw = yield* channels.workflows.detail(id);
            if (viewer.admin) return raw;
            const access = {
              admin: false,
              agentLevel: (agentId: string) =>
                channels.agentAccess.levelForPerson(
                  viewer.id,
                  agentId,
                  "manage",
                  LOCAL_ACCESS_SERVER_ID,
                  "member",
                ),
            };
            const knownIds = new Set(channels.bots.all().map((bot) => bot.id));
            if (!channels.workflows.visibility.memberSees(access, raw.graph, knownIds)) {
              return yield* failure("not-found", "Workflow not found.");
            }
            return {
              ...raw,
              triggers: raw.triggers.map((trigger) => ({ ...trigger, webhookUrl: null })),
            };
          });
          const sameSpots = (
            left: Readonly<Record<string, string>> | undefined,
            right: Readonly<Record<string, string>> | undefined,
          ) => {
            const leftKeys = left ? Object.keys(left) : [];
            const rightKeys = right ? Object.keys(right) : [];
            if (leftKeys.length !== rightKeys.length) return false;
            return leftKeys.every((key) => left?.[key] === right?.[key]);
          };
          const sameSpotDetails = (
            left: OpenBotWorkflowDetail["spotDetails"],
            right: OpenBotWorkflowDetail["spotDetails"],
          ) => {
            const a = left ?? [];
            const b = right ?? [];
            if (a.length !== b.length) return false;
            return a.every(
              (item, idx) =>
                item.clientId === b[idx]?.clientId &&
                item.nodeId === b[idx]?.nodeId &&
                item.x === b[idx]?.x &&
                item.y === b[idx]?.y &&
                item.updatedAt === b[idx]?.updatedAt,
            );
          };
          return changes(
            (event) =>
              (event.type == "workflow" && event.workflowId == id) ||
              event.type == "webhookDomain" ||
              event.type == "access",
            readDetail(),
          ).pipe(
            Stream.changesWith(
              (a, b) =>
                a.revision == b.revision &&
                a.summary.title == b.summary.title &&
                a.summary.paused == b.summary.paused &&
                a.summary.concurrency?.mode == b.summary.concurrency?.mode &&
                a.summary.concurrency?.limit == b.summary.concurrency?.limit &&
                a.versions[0]?.id == b.versions[0]?.id &&
                a.versions.length == b.versions.length &&
                a.triggers.length == b.triggers.length &&
                a.triggers.every(
                  (t, i) =>
                    t.nodeId == b.triggers[i]?.nodeId &&
                    t.nextDueAt == b.triggers[i]?.nextDueAt &&
                    t.webhookUrl == b.triggers[i]?.webhookUrl,
                ) &&
                sameSpots(a.spots, b.spots) &&
                sameSpotDetails(a.spotDetails, b.spotDetails),
            ),
            Stream.ensuring(
              Effect.sync(() => {
                channels.workflows.clearMemberSpots(viewer.id, id);
              }),
            ),
          );
        }),
      ),
    workflowRuns: (id) =>
      Stream.unwrap(
        Effect.gen(function* () {
          const viewer = yield* ChannelViewer;
          const checkVisible = Effect.fn("OpenBotChannelsApi.readWorkflowRuns")(function* () {
            if (!viewer.admin) {
              const detail = yield* channels.workflows.detail(id);
              const access = {
                admin: false,
                agentLevel: (agentId: string) =>
                  channels.agentAccess.levelForPerson(
                    viewer.id,
                    agentId,
                    "manage",
                    LOCAL_ACCESS_SERVER_ID,
                    "member",
                  ),
              };
              const knownIds = new Set(channels.bots.all().map((bot) => bot.id));
              if (!channels.workflows.visibility.memberSees(access, detail.graph, knownIds)) {
                return yield* failure("not-found", "Workflow not found.");
              }
            }
            return yield* channels.workflows.runs(id);
          });
          return changes(
            (event) =>
              (event.type == "workflow" && event.workflowId == id) || event.type == "access",
            checkVisible(),
          );
        }),
      ),
    workflowAction: Effect.fn("OpenBotChannelsApi.workflowAction")(function* (input) {
      const readOnlyTags = new Set([
        "models",
        "quote",
        "version",
        "older",
        "settings",
        "queue",
        "githubCatalog",
        "githubOptions",
        "githubHistory",
        "builderOpen",
      ]);
      if (!readOnlyTags.has(input._tag)) {
        yield* guardSafeMode(
          input._tag === "start" ||
            input._tag === "step" ||
            input._tag === "stopStep" ||
            input._tag === "stopRun" ||
            input._tag === "retry" ||
            input._tag === "decide" ||
            input._tag === "setSpot"
            ? "chat"
            : "manage",
        );
      }
      const viewer = yield* ChannelViewer;
      const nonAdminAccess = !viewer.admin
        ? {
            admin: false as const,
            agentLevel: (agentId: string) =>
              channels.agentAccess.levelForPerson(
                viewer.id,
                agentId,
                "manage",
                LOCAL_ACCESS_SERVER_ID,
                "member",
              ),
          }
        : null;
      const knownIds = nonAdminAccess ? new Set(channels.bots.all().map((bot) => bot.id)) : null;
      const parseGraphForAccess = (raw: unknown) =>
        attempt(
          () =>
            WorkflowInputs.parseSaveWorkflowGraph({
              workflowId: "check",
              baseRevision: 0,
              graph: raw,
            }).graph,
        );
      if (nonAdminAccess && knownIds) {
        const access = nonAdminAccess;
        const allKnownIds = knownIds;
        const requireVisibleWorkflow = Effect.fn("OpenBotChannelsApi.requireVisibleWorkflow")(
          function* (workflowId: string) {
            const wf = yield* channels.workflows.detail(workflowId);
            if (!channels.workflows.visibility.memberSees(access, wf.graph, allKnownIds)) {
              return yield* failure("not-found", "Workflow not found.");
            }
            return wf;
          },
        );
        const requireUsableWorkflow = Effect.fn("OpenBotChannelsApi.requireUsableWorkflow")(
          function* (workflowId: string, level: "chat" | "manage") {
            const wf = yield* requireVisibleWorkflow(workflowId);
            if (!channels.workflows.visibility.memberCanUse(access, wf.graph, level)) {
              return yield* failure(
                "refused",
                `Requires ${level} access to all bots in this workflow.`,
              );
            }
            return wf;
          },
        );
        const requireRunUsable = Effect.fn("OpenBotChannelsApi.requireWorkflowRunUsable")(
          function* (ref: { runId: string } | { stepId: string }) {
            const scope = yield* channels.workflows.runtime
              .workflowOf(ref)
              .pipe(Effect.mapError(() => failure("not-found", "Workflow run not found.")));
            if (!scope) return yield* failure("not-found", "Workflow run not found.");
            yield* requireUsableWorkflow(scope.workflowId, "chat");
            for (const agentId of scope.agentIds) {
              if (
                !allKnownIds.has(agentId) ||
                agentAccessRank(access.agentLevel(agentId)) < agentAccessRank("chat")
              ) {
                return yield* failure("refused", "Requires chat access to run this workflow.");
              }
            }
          },
        );

        switch (input._tag) {
          case "builderOpen":
          case "builderSend":
          case "builderRuntime":
          case "builderReset":
          case "builderStop":
          case "rotate":
          case "githubCatalog":
          case "githubOptions":
            return yield* failure(
              "refused",
              "Only administrators can perform this workflow action.",
            );
          case "file":
            if (input.input._tag === "export") {
              yield* requireUsableWorkflow(input.input.workflowId, "manage");
            } else if (input.input._tag === "gallery") {
              return yield* failure(
                "refused",
                "Only administrators can access the workflow asset gallery.",
              );
            }
            break;
          case "folder": {
            const current = yield* channels.workflows.list;
            const touched = new Set<string>();
            if (input.action._tag === "create") {
              for (const wfId of input.action.workflowIds ?? []) touched.add(wfId);
            } else if (input.action._tag === "place") {
              for (const wfId of input.action.workflowIds) touched.add(wfId);
            } else if (input.action._tag === "rename" || input.action._tag === "delete") {
              for (const [wfId, folderId] of Object.entries(current.folders.placement)) {
                if (folderId === input.action.folderId) touched.add(wfId);
              }
            }
            for (const wfId of touched) {
              yield* requireUsableWorkflow(wfId, "manage");
            }
            break;
          }
          case "create":
            if (input.graph) {
              const parsedGraph = yield* parseGraphForAccess(input.graph);
              if (!channels.workflows.visibility.memberCanUse(access, parsedGraph, "manage")) {
                return yield* failure(
                  "refused",
                  "Requires manage access to all bots in this workflow.",
                );
              }
              if (
                channels.workflows.visibility.changeNeedsAdmin(
                  { nodes: [], edges: [], strokes: [] },
                  parsedGraph,
                )
              ) {
                return yield* failure(
                  "refused",
                  "Only administrators can configure these workflow nodes.",
                );
              }
            }
            break;
          case "copy":
          case "rename":
          case "pause":
          case "delete":
          case "setConcurrency":
          case "runQueued":
          case "removeQueued":
          case "clearQueue":
            yield* requireUsableWorkflow(input.workflowId, "manage");
            break;
          case "save": {
            const current = yield* requireUsableWorkflow(input.workflowId, "manage");
            const parsedGraph = yield* parseGraphForAccess(input.graph);
            if (!channels.workflows.visibility.memberCanUse(access, parsedGraph, "manage")) {
              return yield* failure(
                "refused",
                "Requires manage access to all bots in this workflow.",
              );
            }
            if (channels.workflows.visibility.changeNeedsAdmin(current.graph, parsedGraph)) {
              return yield* failure(
                "refused",
                "Only administrators can change these workflow nodes.",
              );
            }
            break;
          }
          case "restore": {
            const current = yield* requireUsableWorkflow(input.workflowId, "manage");
            const targetGraph = yield* channels.workflows.runtime
              .versionGraph({ workflowId: input.workflowId, versionId: input.versionId })
              .pipe(Effect.mapError(() => failure("not-found", "Workflow version not found.")));
            if (!channels.workflows.visibility.memberCanUse(access, targetGraph, "manage")) {
              return yield* failure(
                "refused",
                "Requires manage access to all bots in this version.",
              );
            }
            if (channels.workflows.visibility.changeNeedsAdmin(current.graph, targetGraph)) {
              return yield* failure(
                "refused",
                "Only administrators can restore these workflow nodes.",
              );
            }
            break;
          }
          case "start":
          case "step":
          case "stopAllRuns":
          case "githubRunLastEvent":
            yield* requireUsableWorkflow(input.workflowId, "chat");
            break;
          case "stopStep":
          case "retry":
          case "decide":
            yield* requireRunUsable({ stepId: input.stepId });
            break;
          case "stopRun":
            yield* requireRunUsable({ runId: input.runId });
            break;
          case "version":
          case "older":
          case "queue":
          case "githubHistory":
          case "setSpot":
            yield* requireVisibleWorkflow(input.workflowId);
            break;
          case "settings": {
            const scope = yield* channels.workflows.runtime
              .workflowOf({ stepId: input.stepId })
              .pipe(Effect.mapError(() => failure("not-found", "Workflow step not found.")));
            if (!scope) return yield* failure("not-found", "Workflow step not found.");
            yield* requireVisibleWorkflow(scope.workflowId);
            for (const agentId of scope.agentIds) {
              if (
                !allKnownIds.has(agentId) ||
                agentAccessRank(access.agentLevel(agentId)) < agentAccessRank("view")
              ) {
                return yield* failure("not-found", "Workflow step not found.");
              }
            }
            break;
          }
          default:
            break;
        }
      }
      const result = yield* input._tag == "file"
        ? files(input.input)
        : workflowAction(input, { memberId: viewer.id });
      if (nonAdminAccess && knownIds) {
        if (result._tag === "conflict" || result._tag === "version") {
          const parsedGraph = yield* parseGraphForAccess(result.graph);
          if (!channels.workflows.visibility.memberSees(nonAdminAccess, parsedGraph, knownIds)) {
            return yield* failure(
              "not-found",
              result._tag === "version" ? "Workflow version not found." : "Workflow not found.",
            );
          }
        }
      }
      return result;
    }),
    vault: changes(
      (event) => event.type == "vault",
      Effect.sync(() => channels.vault.snapshot()),
    ),
    vaultAction: Effect.fn("OpenBotChannelsApi.vaultAction")(function* (input) {
      yield* guardSafeMode("manage");
      return yield* channels.vault.action(input);
    }),
    crm: changes(
      (event) => event.type == "crm",
      ChannelViewer.pipe(
        Effect.flatMap((viewer) => channels.crm.snapshot({ admin: viewer.admin })),
      ),
    ),
    crmAction: Effect.fn("OpenBotChannelsApi.crmAction")(function* (input) {
      if (input._tag !== "customers" && input._tag !== "payments" && input._tag !== "activity") {
        yield* guardSafeMode("manage");
      }
      const viewer = yield* ChannelViewer;
      return yield* channels.crm.action(
        input,
        {
          kind: "person",
          id: viewer.id,
          name: viewer.name,
        },
        { admin: viewer.admin },
      );
    }),
    github: changes(
      (event) => event.type == "github",
      Effect.sync(() => channels.github.snapshot()),
    ),
    githubAction: Effect.fn("OpenBotChannelsApi.githubAction")(function* (input) {
      yield* guardSafeMode("manage");
      return yield* channels.github.action(input);
    }),
    messaging: changes(
      (event) => event.type == "messaging",
      Effect.sync(() => channels.messaging.snapshot()),
    ),
    messagingAction: Effect.fn("OpenBotChannelsApi.messagingAction")(function* (input) {
      yield* guardSafeMode("manage");
      return yield* channels.messaging.action(input);
    }),
    email: changes((event) => event.type == "email", channels.email.snapshot()),
    emailAction: Effect.fn("OpenBotChannelsApi.emailAction")(function* (input) {
      const access = emailActionRequiredAccess(input);
      if (access !== "view") {
        yield* guardSafeMode(access);
      }
      return yield* channels.email.action(input);
    }),
    computerUse: changes(
      (event) => event.type == "computerUse",
      Effect.sync(() => channels.computerUse.snapshot()),
    ),
    computerUseAction: Effect.fn("OpenBotChannelsApi.computerUseAction")(function* (input) {
      const viewer = yield* ChannelViewer;
      if (input._tag === "recordClientActivity") {
        yield* guardSafeMode("chat");
        const scopedInput = viewer.admin ? input : { ...input, memberId: viewer.id };
        return yield* channels.computerUse.action(scopedInput);
      }
      yield* guardSafeMode("manage");
      return yield* channels.computerUse.action(input);
    }),
    computerActivity: Effect.fn("OpenBotChannelsApi.computerActivity")(function* (input) {
      const viewer = yield* ChannelViewer;
      if (!viewer.admin) {
        return yield* failure(
          "refused",
          "Only administrators can view the computer activity report.",
        );
      }
      const capturesDir = path.join(config.stateDir, "openbot-captures");
      return yield* collectComputerActivityReport({
        computerUseSnapshot: channels.computerUse.snapshot(),
        clientComputerSnapshot: channels.clientComputer.snapshot(),
        auditEntries: channels.adminPolicies.listAudit({ limit: 200 }).entries,
        bots: channels.bots.all().map((bot) => ({ id: bot.id, name: bot.name })),
        capturesDir,
        filter: input,
      });
    }),
    wrappedSummary: Effect.fn("OpenBotChannelsApi.wrappedSummary")(function* (input) {
      const viewer = yield* ChannelViewer;
      const deps: BotWrappedDeps = {
        sqlClientOpt,
        openbotDb: channels.database.connection,
        viewer,
        hiddenAgents: hiddenFlowAgentIds(viewer),
        bots: channels.bots.all(),
        channels: service.store.list(viewer.id),
        listAgentRoutines: (botId) => channels.agentRoutines.listRecords(botId),
        listAgentRoutineRuns: (botId, routineId, limit, withSkipped) =>
          channels.agentRoutines.listRuns(botId, routineId, limit, withSkipped),
        listChannelRoutines: (channelId) => channels.routines.list(channelId),
        listChannelRoutineRuns: (channelId, routineId, limit, withSkipped) =>
          channels.routines.listRuns(channelId, routineId, limit, withSkipped),
      };
      return yield* computeWrappedSummary(deps, input);
    }),
    agentAnalytics: Effect.fn("OpenBotChannelsApi.agentAnalytics")(function* (input) {
      const viewer = yield* ChannelViewer;
      const deps: BotWrappedDeps = {
        sqlClientOpt,
        openbotDb: channels.database.connection,
        viewer,
        hiddenAgents: hiddenFlowAgentIds(viewer),
        bots: channels.bots.all(),
        channels: service.store.list(viewer.id),
        listAgentRoutines: (botId) => channels.agentRoutines.listRecords(botId),
        listAgentRoutineRuns: (botId, routineId, limit, withSkipped) =>
          channels.agentRoutines.listRuns(botId, routineId, limit, withSkipped),
        listChannelRoutines: (channelId) => channels.routines.list(channelId),
        listChannelRoutineRuns: (channelId, routineId, limit, withSkipped) =>
          channels.routines.listRuns(channelId, routineId, limit, withSkipped),
      };
      return yield* computeAgentAnalytics(deps, input);
    }),
    hostAnalytics: Effect.fn("OpenBotChannelsApi.hostAnalytics")(function* (input) {
      const viewer = yield* ChannelViewer;
      const deps: BotWrappedDeps = {
        sqlClientOpt,
        openbotDb: channels.database.connection,
        viewer,
        hiddenAgents: hiddenFlowAgentIds(viewer),
        bots: channels.bots.all(),
        channels: service.store.list(viewer.id),
        listAgentRoutines: (botId) => channels.agentRoutines.listRecords(botId),
        listAgentRoutineRuns: (botId, routineId, limit, withSkipped) =>
          channels.agentRoutines.listRuns(botId, routineId, limit, withSkipped),
        listChannelRoutines: (channelId) => channels.routines.list(channelId),
        listChannelRoutineRuns: (channelId, routineId, limit, withSkipped) =>
          channels.routines.listRuns(channelId, routineId, limit, withSkipped),
      };
      return yield* computeHostAnalytics(deps, input);
    }),
    memberMessageStats: Effect.fn("OpenBotChannelsApi.memberMessageStats")(function* (input) {
      const viewer = yield* ChannelViewer;
      const deps: BotWrappedDeps = {
        sqlClientOpt,
        openbotDb: channels.database.connection,
        viewer,
        hiddenAgents: hiddenFlowAgentIds(viewer),
        bots: channels.bots.all(),
        channels: service.store.list(viewer.id),
        listAgentRoutines: (botId) => channels.agentRoutines.listRecords(botId),
        listAgentRoutineRuns: (botId, routineId, limit, withSkipped) =>
          channels.agentRoutines.listRuns(botId, routineId, limit, withSkipped),
        listChannelRoutines: (channelId) => channels.routines.list(channelId),
        listChannelRoutineRuns: (channelId, routineId, limit, withSkipped) =>
          channels.routines.listRuns(channelId, routineId, limit, withSkipped),
      };
      return yield* computeMemberMessageStats(deps, input);
    }),
    extensions: changes(
      (event) => event.type == "extensions",
      Effect.sync(() => channels.extensions.snapshot()),
    ),
    extensionsAction: Effect.fn("OpenBotChannelsApi.extensionsAction")(function* (input) {
      const isReadOnly =
        input._tag === "getSnapshot" ||
        input._tag === "listCatalog" ||
        input._tag === "readProcessLogs" ||
        input._tag === "listOrgs" ||
        input._tag === "listOrgMemberSessions" ||
        input._tag === "listOrphanedProcesses" ||
        input._tag === "checkRemoteDesktopSetup";
      if (!isReadOnly) {
        yield* guardSafeMode("manage");
      }
      const viewer = yield* ChannelViewer;
      if ((!isReadOnly || input._tag === "listOrgMemberSessions") && !viewer.admin) {
        return yield* failure(
          "refused",
          "Only administrators can modify extensions or organizations.",
        );
      }
      const scopedInput: OpenBotExtensionsAction =
        input._tag === "updateOrg" ||
        input._tag === "addOrgMember" ||
        input._tag === "updateOrgMemberRole" ||
        input._tag === "updateOrgMemberDisabled" ||
        input._tag === "removeOrgMember" ||
        input._tag === "rotateOrgHostKey" ||
        input._tag === "createOrgInvite" ||
        input._tag === "revokeOrgInvite" ||
        input._tag === "listOrgMemberSessions" ||
        input._tag === "revokeOrgMemberSession"
          ? (() => {
              const { actorMemberId: _ignored, ...rest } = input;
              return { ...rest, actorRole: "owner" as const };
            })()
          : input;
      const result = yield* channels.extensions.action(scopedInput);
      if (input._tag === "removeOrgMember") {
        yield* channels.agentAccess.removeMember(LOCAL_ACCESS_SERVER_ID, input.memberId).pipe(
          Effect.tap(() => PubSub.publish(channels.events, { type: "access" })),
          Effect.ignore,
        );
      }
      return result;
    }),
    dashboardPages: changes(
      (event) => event.type == "dashboardPages",
      Effect.sync(() => channels.dashboardPages.list()),
    ),
    dashboardPagesAction: Effect.fn("OpenBotChannelsApi.dashboardPagesAction")(function* (input) {
      if (input._tag !== "read") {
        yield* guardSafeMode("manage");
      }
      return yield* channels.dashboardPages.action(input);
    }),
    widgets: changes(
      (event) => event.type == "widgets",
      Effect.sync(() => channels.widgets.snapshot()),
    ),
    widgetsAction: Effect.fn("OpenBotChannelsApi.widgetsAction")(function* (input) {
      if (input._tag !== "readPicture") {
        yield* guardSafeMode("manage");
      }
      return yield* channels.widgets.action(input);
    }),
    agentExtras: Stream.unwrap(
      Effect.gen(function* () {
        const viewer = yield* ChannelViewer;
        return changes(
          (event) => event.type == "agentExtras",
          Effect.sync(() => channels.agentExtras.snapshot(viewer)),
        );
      }),
    ),
    agentExtrasAction: Effect.fn("OpenBotChannelsApi.agentExtrasAction")(function* (input) {
      const viewer = yield* ChannelViewer;
      if (input._tag === "storageGetRemovableRuntimes") {
        return yield* channels.agentExtras.action(input, viewer);
      }
      const isUserAction =
        input._tag === "geminiLiveSessionStart" ||
        input._tag === "geminiLiveSessionStop" ||
        input._tag === "geminiLiveAsk" ||
        input._tag === "screenAsk";
      if (!isUserAction) {
        if (!viewer.admin) {
          return yield* new OpenBotChannelError({
            reason: "refused",
            message: "Only admins can update host agent settings.",
          });
        }
        yield* guardSafeMode("manage");
        return yield* channels.agentExtras.action(input, viewer);
      }
      yield* guardSafeMode("chat");
      if (
        (input._tag === "geminiLiveSessionStart" || input._tag === "screenAsk") &&
        !viewer.admin
      ) {
        if (input.agentId === "code" || channels.bots.get(input.agentId)) {
          const level = channels.agentAccess.levelForPerson(
            viewer.id,
            input.agentId,
            "manage",
            LOCAL_ACCESS_SERVER_ID,
            "member",
          );
          if (agentAccessRank(level) < agentAccessRank("chat")) {
            return yield* new OpenBotChannelError({
              reason: "refused",
              message: "You do not have chat access to this agent.",
            });
          }
        } else if (channels.service.store.exists(input.agentId)) {
          const channel = channels.service.store.get(input.agentId);
          const canChatChannel = channel.members.some(
            (member) =>
              agentAccessRank(
                channels.agentAccess.levelForPerson(
                  viewer.id,
                  member.agentId,
                  "manage",
                  LOCAL_ACCESS_SERVER_ID,
                  "member",
                ),
              ) >= agentAccessRank("chat"),
          );
          if (!canChatChannel) {
            return yield* new OpenBotChannelError({
              reason: "refused",
              message: "You do not have chat access to this channel.",
            });
          }
        }
      }
      return yield* channels.agentExtras.action(input, viewer);
    }),
    askUi: changes(
      (event) => event.type == "askUi",
      Effect.sync(() => channels.askUi.snapshot()),
    ),
    askUiAction: Effect.fn("OpenBotChannelsApi.askUiAction")(function* (input) {
      yield* guardSafeMode("chat");
      const viewer = yield* ChannelViewer;
      if (
        input._tag === "respond" &&
        input.actionId === "approve_server_install" &&
        !viewer.admin
      ) {
        return yield* failure(
          "refused",
          "Only administrators can approve server install commands.",
        );
      }
      return yield* channels.askUi.action(input, { id: viewer.id, name: viewer.name });
    }),
    agentTasks: Stream.unwrap(
      Effect.gen(function* () {
        const viewer = yield* ChannelViewer;
        const readSnapshot = () => {
          if (viewer.admin) return channels.agentTasks.snapshot();
          const allAgentIds = ["code", ...channels.bots.all().map((bot) => bot.id)];
          const visible = new Set(
            allAgentIds.filter(
              (agentId) =>
                agentAccessRank(
                  channels.agentAccess.levelForPerson(
                    viewer.id,
                    agentId,
                    "manage",
                    LOCAL_ACCESS_SERVER_ID,
                    "member",
                  ),
                ) >= agentAccessRank("view"),
            ),
          );
          const allReadOnly =
            visible.size > 0 &&
            [...visible].every(
              (agentId) =>
                channels.agentAccess.levelForPerson(
                  viewer.id,
                  agentId,
                  "manage",
                  LOCAL_ACCESS_SERVER_ID,
                  "member",
                ) === "view",
            );
          return channels.agentTasks.snapshotForAgents(visible, allReadOnly);
        };
        return changes(
          (event) => event.type == "agentTasks" || event.type == "access" || event.type == "bots",
          Effect.sync(readSnapshot),
        );
      }),
    ),
    agentTaskAction: Effect.fn("OpenBotChannelsApi.agentTaskAction")(function* (input) {
      const viewer = yield* ChannelViewer;
      const isReadTag =
        input._tag === "listArchived" ||
        input._tag === "threadMessages" ||
        input._tag === "readOlder" ||
        input._tag === "listReads" ||
        input._tag === "unread";
      if (!isReadTag) {
        yield* guardSafeMode("chat");
      }
      const levelOf = (agentId: string) =>
        viewer.admin
          ? ("manage" as const)
          : channels.agentAccess.levelForPerson(
              viewer.id,
              agentId,
              "manage",
              LOCAL_ACCESS_SERVER_ID,
              "member",
            );
      const requireLevel = (agentId: string, minimum: "view" | "chat") =>
        agentAccessRank(levelOf(agentId)) >= agentAccessRank(minimum)
          ? Effect.void
          : Effect.fail(
              failure(
                "refused",
                minimum === "chat"
                  ? "You do not have chat access to this agent."
                  : "You do not have view access to this agent.",
              ),
            );
      const visibleAgentsAt = (minimum: "view" | "chat"): ReadonlySet<string> | null => {
        if (viewer.admin) return null;
        const allIds = ["code", ...channels.bots.all().map((bot) => bot.id)];
        return new Set(
          allIds.filter((agentId) => agentAccessRank(levelOf(agentId)) >= agentAccessRank(minimum)),
        );
      };

      let visibleAgentIds: ReadonlySet<string> | null = null;
      if (input._tag === "listArchived") {
        if (input.agentId) {
          yield* requireLevel(input.agentId, "view");
        } else {
          visibleAgentIds = visibleAgentsAt("view");
        }
      } else if (input._tag === "threadMessages" || input._tag === "readOlder") {
        yield* requireLevel(input.agentId, "view");
      } else if (input._tag === "unread") {
        visibleAgentIds = visibleAgentsAt("chat");
      } else {
        yield* requireLevel(input.agentId, "chat");
      }

      if (input._tag === "start" || input._tag === "branch") {
        yield* channels.archivedThreads.enforceAgentCapacity(input.agentId).pipe(Effect.ignore);
      }
      if ((input._tag === "start" || input._tag === "message") && input.attachments?.length) {
        const uploads = yield* claimPendingAttachments({
          threadId: `openbot-task-${input.agentId}`,
          attachments: input.attachments,
        }).pipe(
          Effect.provide(claiming),
          Effect.mapError((error) => failure("failed", error.message)),
        );
        const ready = uploads.attachments.flatMap(uploadOf);
        const mergedDraftIds = [...(input.attachmentDraftIds ?? [])];
        for (const upload of ready) {
          claimed.set(upload.id, upload);
          if (!mergedDraftIds.includes(upload.id)) {
            mergedDraftIds.push(upload.id);
          }
        }
        return yield* channels.agentTasks
          .action(
            {
              ...input,
              attachmentDraftIds: mergedDraftIds,
            },
            viewer.id,
            visibleAgentIds,
          )
          .pipe(
            Effect.onError(() =>
              releaseClaimedAttachments(uploads.claimedPaths).pipe(Effect.provide(claiming)),
            ),
            Effect.ensuring(
              Effect.sync(() => {
                for (const upload of ready) claimed.delete(upload.id);
              }),
            ),
          );
      }
      return yield* channels.agentTasks.action(input, viewer.id, visibleAgentIds);
    }),
    conversationSearch: Effect.fn("OpenBotChannelsApi.conversationSearch")(function* (input) {
      const viewer = yield* ChannelViewer;
      const canViewAgent = (agentId: string): boolean => {
        if (viewer.admin) return true;
        const level = channels.agentAccess.levelForPerson(
          viewer.id,
          agentId,
          "manage",
          LOCAL_ACCESS_SERVER_ID,
          "member",
        );
        return agentAccessRank(level) >= agentAccessRank("view");
      };
      const needle = input.query.trim().toLowerCase();
      const cap = input.limit ?? 25;
      const offset = input.cursor ? Math.max(0, Number.parseInt(input.cursor, 10) || 0) : 0;
      const hits: OpenBotConversationSearchHit[] = [];
      const snippetOf = (text: string) => {
        const idx = text.toLowerCase().indexOf(needle);
        if (idx < 0) return text.slice(0, 180);
        const start = Math.max(0, idx - 60);
        const end = Math.min(text.length, idx + needle.length + 100);
        return `${start > 0 ? "…" : ""}${text.slice(start, end)}${end < text.length ? "…" : ""}`;
      };

      if (needle.length > 0 && (!input.agentId || canViewAgent(input.agentId))) {
        const dbConn = channels.database.connection;
        const likePattern = `%${escapeSqlLike(needle)}%`;

        // 1. Full SQLite search over all channel messages (no 250-message per-channel cap).
        const channelRows = (
          input.channelId
            ? dbConn
                .prepare(
                  `SELECT m.channel_id, m.message_id, m.message_json, c.channel_json
                   FROM projection_channel_messages AS m
                   JOIN projection_channels AS c ON c.channel_id = m.channel_id
                   WHERE m.channel_id = ?
                     AND LOWER(COALESCE(json_extract(m.message_json, '$.message.text'), '')) LIKE ? ESCAPE '\\'
                     AND COALESCE(json_extract(m.message_json, '$.message.status'), '') != 'streaming'
                     AND COALESCE(json_extract(m.message_json, '$.message.itemType'), '') NOT IN ('plan', 'subagents', 'commentary', 'channel-change')
                   ORDER BY json_extract(m.message_json, '$.message.createdAt') DESC, m.sequence DESC`,
                )
                .all(input.channelId, likePattern)
            : dbConn
                .prepare(
                  `SELECT m.channel_id, m.message_id, m.message_json, c.channel_json
                   FROM projection_channel_messages AS m
                   JOIN projection_channels AS c ON c.channel_id = m.channel_id
                   WHERE LOWER(COALESCE(json_extract(m.message_json, '$.message.text'), '')) LIKE ? ESCAPE '\\'
                     AND COALESCE(json_extract(m.message_json, '$.message.status'), '') != 'streaming'
                     AND COALESCE(json_extract(m.message_json, '$.message.itemType'), '') NOT IN ('plan', 'subagents', 'commentary', 'channel-change')
                   ORDER BY json_extract(m.message_json, '$.message.createdAt') DESC, m.sequence DESC`,
                )
                .all(likePattern)
        ) as Array<{
          channel_id: string;
          message_id: string;
          message_json: string;
          channel_json: string;
        }>;
        const channelCache = new Map<
          string,
          { readonly name: string; readonly memberIds: ReadonlySet<string> }
        >();
        for (const row of channelRows) {
          let info = channelCache.get(row.channel_id);
          if (!info) {
            const parsedChannelOpt = decodeUnknownJsonOption(row.channel_json);
            if (
              Option.isSome(parsedChannelOpt) &&
              typeof parsedChannelOpt.value === "object" &&
              parsedChannelOpt.value !== null
            ) {
              const parsedChannel = parsedChannelOpt.value as {
                name?: unknown;
                members?: Array<{ agentId?: unknown }>;
              };
              const memberIds = new Set(
                Array.isArray(parsedChannel.members)
                  ? parsedChannel.members
                      .map((m) => (typeof m?.agentId === "string" ? m.agentId : ""))
                      .filter((id) => id.length > 0)
                  : [],
              );
              info = {
                name: typeof parsedChannel.name === "string" ? parsedChannel.name : "",
                memberIds,
              };
            } else {
              info = { name: "", memberIds: new Set<string>() };
            }
            channelCache.set(row.channel_id, info);
          }
          if (input.agentId && !info.memberIds.has(input.agentId)) continue;
          if (
            !viewer.admin &&
            info.memberIds.size > 0 &&
            ![...info.memberIds].some((memberId) => canViewAgent(memberId))
          ) {
            continue;
          }
          const entryOpt = decodeUnknownJsonOption(row.message_json);
          if (
            Option.isNone(entryOpt) ||
            typeof entryOpt.value !== "object" ||
            entryOpt.value === null
          ) {
            continue;
          }
          const entry = entryOpt.value as {
            id?: unknown;
            author?: { kind?: unknown; id?: unknown; name?: unknown };
            message?: { text?: unknown; createdAt?: unknown };
          };
          const text = typeof entry.message?.text === "string" ? entry.message.text : "";
          if (!text.toLowerCase().includes(needle)) continue;
          const createdAt =
            typeof entry.message?.createdAt === "string" ? entry.message.createdAt : "";
          const authorKind = entry.author?.kind;
          const authorId = typeof entry.author?.id === "string" ? entry.author.id : null;
          if (!viewer.admin && authorKind === "agent" && authorId && !canViewAgent(authorId)) {
            continue;
          }
          const authorName = typeof entry.author?.name === "string" ? entry.author.name : "";
          hits.push({
            kind: "channel",
            conversationId: row.channel_id,
            conversationTitle: info.name,
            agentId: authorKind === "agent" ? authorId : null,
            messageId: typeof entry.id === "string" ? entry.id : row.message_id,
            authorName,
            text,
            snippet: snippetOf(text),
            createdAt,
          });
        }

        if (!input.channelId) {
          const targetBots = (
            input.agentId
              ? (() => {
                  const found = channels.bots.get(input.agentId);
                  return found ? [found] : [];
                })()
              : channels.bots.all()
          ).filter((bot) => canViewAgent(bot.id));
          const hasDeletedMarks =
            Boolean(
              dbConn
                .prepare(
                  "SELECT 1 FROM sqlite_master WHERE type='table' AND name='t3_bot_message_marks'",
                )
                .get(),
            ) &&
            Boolean(
              dbConn
                .prepare(
                  "SELECT 1 FROM pragma_table_info('t3_bot_message_marks') WHERE name='deleted_at'",
                )
                .get(),
            );
          const deletedByBot = new Map<string, ReadonlySet<string>>();
          for (const bot of targetBots) {
            if (hasDeletedMarks) {
              deletedByBot.set(
                bot.id,
                new Set(
                  dbConn
                    .prepare(
                      "SELECT message_id FROM t3_bot_message_marks WHERE bot_id=? AND deleted_at IS NOT NULL",
                    )
                    .all(bot.id)
                    .map((row) => String(row.message_id)),
                ),
              );
            }
          }

          // 2. Full SQLite search over Bot DM messages via T3's SqlClient when available,
          // merging with ChannelThreads.searchBotDms when SqlClient is absent (e.g. unit tests).
          const seenDmIds = new Set<string>();
          if (Option.isSome(sqlClientOpt) && targetBots.length > 0) {
            const botByProjectId = new Map(targetBots.map((bot) => [bot.projectId, bot] as const));
            const projectIdsJson = encodeStringArrayJson(targetBots.map((bot) => bot.projectId));
            const sql = sqlClientOpt.value;
            const dmRows = yield* sql<{
              readonly messageId: string;
              readonly threadId: string;
              readonly role: string;
              readonly createdAt: string;
              readonly text: string | null;
              readonly projectId: string;
              readonly threadTitle: string;
            }>`
              SELECT
                m.message_id AS messageId,
                m.thread_id AS threadId,
                m.role AS role,
                m.created_at AS createdAt,
                json_extract(m.payload_json, '$.text') AS text,
                t.project_id AS projectId,
                t.title AS threadTitle
              FROM orchestration_v2_projection_messages AS m
              JOIN orchestration_v2_projection_threads AS t ON t.thread_id = m.thread_id
              WHERE t.project_id IN (SELECT value FROM json_each(${projectIdsJson}))
                AND t.deleted_at IS NULL
                AND t.thread_id NOT LIKE 'openbot:%'
                AND t.thread_id NOT LIKE 'inbox-%'
                AND t.thread_id NOT LIKE 'routine-%'
                AND COALESCE(json_extract(t.payload_json, '$.lineage.workflowStep'), 0) != 1
                AND m.streaming = 0
                AND m.role IN ('user', 'assistant')
                AND LOWER(COALESCE(json_extract(m.payload_json, '$.text'), '')) LIKE ${likePattern} ESCAPE ${"\\"}
              ORDER BY m.created_at DESC, m.message_id DESC
            `.pipe(Effect.orElseSucceed(() => []));
            for (const row of dmRows) {
              const bot = botByProjectId.get(row.projectId);
              if (!bot) continue;
              if (deletedByBot.get(bot.id)?.has(row.messageId)) continue;
              const trimmed = (row.text ?? "").trim();
              if (!trimmed || SOFT_DELETED_DM_PLACEHOLDERS.has(trimmed.toLowerCase())) continue;
              if (seenDmIds.has(row.messageId)) continue;
              seenDmIds.add(row.messageId);
              hits.push({
                kind: "dm",
                conversationId: row.threadId,
                conversationTitle: row.threadTitle || bot.name,
                agentId: bot.id,
                messageId: row.messageId,
                authorName:
                  row.role === "assistant" ? bot.name : row.role === "user" ? "You" : row.role,
                text: trimmed,
                snippet: snippetOf(trimmed),
                createdAt: row.createdAt,
              });
            }
          }
          if (seenDmIds.size === 0 && threads.searchBotDms) {
            for (const bot of targetBots) {
              const deletedMessageIds = deletedByBot.get(bot.id);
              const dmHits = yield* threads
                .searchBotDms({
                  projectId: bot.projectId,
                  query: input.query,
                  limit: 250,
                  ...(deletedMessageIds ? { deletedMessageIds } : {}),
                })
                .pipe(Effect.orElseSucceed(() => []));
              for (const hit of dmHits) {
                if (seenDmIds.has(hit.messageId)) continue;
                seenDmIds.add(hit.messageId);
                hits.push({
                  kind: "dm",
                  conversationId: hit.threadId,
                  conversationTitle: hit.threadTitle || bot.name,
                  agentId: bot.id,
                  messageId: hit.messageId,
                  authorName:
                    hit.author === "assistant"
                      ? bot.name
                      : hit.author === "user"
                        ? "You"
                        : hit.author,
                  text: hit.text,
                  snippet: snippetOf(hit.text),
                  createdAt: hit.createdAt,
                });
              }
            }
          }

          // 3. Full SQLite search over all active AND archived agent tasks (no 50-task cap).
          const taskRows = (
            input.agentId
              ? dbConn
                  .prepare(
                    `SELECT m.id, m.task_id, m.role, m.text, m.created_at, t.agent_id, t.title
                     FROM t3_openbot_agent_task_messages AS m
                     JOIN t3_openbot_agent_tasks AS t ON t.id = m.task_id
                     WHERE t.agent_id = ?
                       AND LOWER(m.text) LIKE ? ESCAPE '\\'
                     ORDER BY m.created_at DESC, m.seq DESC`,
                  )
                  .all(input.agentId, likePattern)
              : dbConn
                  .prepare(
                    `SELECT m.id, m.task_id, m.role, m.text, m.created_at, t.agent_id, t.title
                     FROM t3_openbot_agent_task_messages AS m
                     JOIN t3_openbot_agent_tasks AS t ON t.id = m.task_id
                     WHERE LOWER(m.text) LIKE ? ESCAPE '\\'
                     ORDER BY m.created_at DESC, m.seq DESC`,
                  )
                  .all(likePattern)
          ) as Array<{
            id: string;
            task_id: string;
            role: string;
            text: string;
            created_at: string;
            agent_id: string;
            title: string;
          }>;
          for (const row of taskRows) {
            if (!canViewAgent(row.agent_id)) continue;
            const botName = channels.bots.get(row.agent_id)?.name ?? "";
            hits.push({
              kind: "task",
              conversationId: row.task_id,
              conversationTitle: row.title,
              agentId: row.agent_id,
              messageId: row.id,
              authorName:
                row.role === "assistant"
                  ? botName
                  : row.role === "user"
                    ? "You"
                    : row.role === "system"
                      ? "System"
                      : row.role,
              text: row.text,
              snippet: snippetOf(row.text),
              createdAt: row.created_at,
            });
          }
        }
      }

      hits.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      const sliced = hits.slice(offset, offset + cap);
      const nextCursor = offset + cap < hits.length ? String(offset + cap) : null;
      return {
        results: sliced,
        nextCursor,
        total: hits.length,
      };
    }),
    mcpAccess: Stream.unwrap(
      Effect.gen(function* () {
        const viewer = yield* ChannelViewer;
        const viewerMember = () => {
          const levels = channels.agentAccess.levels(LOCAL_ACCESS_SERVER_ID);
          const roleIds =
            levels === "closed"
              ? []
              : levels.roles
                  .filter((role) => role.memberIds.includes(viewer.id))
                  .map((role) => role.id);
          return { id: viewer.id, admin: viewer.admin, roleIds };
        };
        return changes(
          (event) =>
            event.type === "mcpAccess" ||
            event.type === "access" ||
            event.type === "bots" ||
            (event.type === "changed" && !event.messagesOnly) ||
            event.type === "workflow" ||
            event.type === "library" ||
            event.type === "dashboard" ||
            event.type === "botRoutines" ||
            event.type === "routines",
          channels.mcpAccess.refresh().pipe(
            Effect.orElseSucceed(() => channels.mcpAccess.snapshot()),
            Effect.map((state) => ({
              ...state,
              serverAccess: channels.mcpAccess.serverAccessSnapshot(viewerMember()),
            })),
          ),
        );
      }),
    ),
    mcpAccessAction: Effect.fn("OpenBotChannelsApi.mcpAccessAction")(function* (input) {
      const isReadOnly = input._tag === "list" || input._tag === "getServerAccess";
      if (!isReadOnly) {
        yield* guardSafeMode("manage");
      }
      const viewer = yield* ChannelViewer;
      if (!isReadOnly && !viewer.admin) {
        return yield* failure("refused", "Only administrators can change MCP server access rules.");
      }
      const levels = channels.agentAccess.levels(LOCAL_ACCESS_SERVER_ID);
      const roleIds =
        levels === "closed"
          ? []
          : levels.roles
              .filter((role) => role.memberIds.includes(viewer.id))
              .map((role) => role.id);
      return yield* channels.mcpAccess.action(input, {
        member: { id: viewer.id, admin: viewer.admin, roleIds },
        actor: viewer.name,
      });
    }),
    clientComputer: changes(
      (event) => event.type == "clientComputer",
      ChannelViewer.pipe(
        Effect.map((viewer) =>
          channels.clientComputer.snapshot(viewer.admin ? undefined : viewer.id),
        ),
      ),
    ),
    clientComputerAction: Effect.fn("OpenBotChannelsApi.clientComputerAction")(function* (input) {
      yield* guardSafeMode("chat");
      const viewer = yield* ChannelViewer;
      return yield* channels.clientComputer.action(input, {
        memberId: viewer.id,
        admin: viewer.admin,
      });
    }),
    routineResults: Stream.unwrap(
      Effect.gen(function* () {
        const viewer = yield* ChannelViewer;
        return changes(
          (event) =>
            event.type == "routineResults" ||
            event.type == "messaging" ||
            event.type == "bots" ||
            event.type == "access",
          channels.routineResults.snapshot().pipe(
            Effect.map((snap) => {
              if (viewer.admin) return snap;
              const hidden = hiddenFlowAgentIds(viewer);
              const routineOwners = new Map<string, string>();
              for (const bot of channels.bots.all()) {
                for (const routine of channels.agentRoutines.listRecords(bot.id)) {
                  routineOwners.set(routine.id, bot.id);
                }
              }
              const visibleDestinations: Record<
                string,
                OpenBotRoutineResultsSnapshot["destinations"][string]
              > = {};
              for (const [routineId, destination] of Object.entries(snap.destinations)) {
                const ownerId = routineOwners.get(routineId);
                if (ownerId && !hidden.has(ownerId) && channels.bots.get(ownerId) != null) {
                  visibleDestinations[routineId] = destination;
                }
              }
              return {
                destinations: visibleDestinations,
                deliveries: snap.deliveries.filter(
                  (delivery) =>
                    !hidden.has(delivery.agentId) && channels.bots.get(delivery.agentId) != null,
                ),
              };
            }),
          ),
        );
      }),
    ),
    routineResultsAction: Effect.fn("OpenBotChannelsApi.routineResultsAction")(function* (input) {
      if (input._tag !== "options" && input._tag !== "destination" && input._tag !== "deliveries") {
        yield* guardSafeMode("manage");
      }
      const viewer = yield* ChannelViewer;
      if (!viewer.admin) {
        return yield* failure(
          "refused",
          "Only administrators can access routine result delivery settings.",
        );
      }
      return yield* channels.routineResults.action(input);
    }),
    routineFlows: (input) =>
      Stream.unwrap(
        Effect.gen(function* () {
          const viewer = yield* ChannelViewer;
          const readCanvas = Effect.fn("OpenBotChannelsApi.readRoutineFlowCanvas")(function* () {
            const hidden = hiddenFlowAgentIds(viewer);
            if (hidden.has(input.botId) || !channels.bots.get(input.botId)) {
              return yield* failure("not-found", "Unknown bot.");
            }
            const raw = yield* channels.flows.runtime
              .canvas(input.botId)
              .pipe(Effect.mapError(routineFlowFailure));
            return filterRoutineFlowCanvas(raw, hidden, viewer.admin);
          });
          const subscription = yield* PubSub.subscribe(channels.events);
          return Stream.concat(
            Stream.fromEffect(readCanvas()),
            Stream.fromSubscription(subscription).pipe(
              Stream.filter(
                (event) =>
                  (event.type == "routineFlows" &&
                    (event.botIds.length === 0 || event.botIds.includes(input.botId))) ||
                  (event.type == "botRoutines" && event.botId == input.botId) ||
                  event.type == "bots" ||
                  event.type == "access",
              ),
              Stream.mapEffect(() => readCanvas()),
            ),
          );
        }),
      ),
    routineFlowsAction: Effect.fn("OpenBotChannelsApi.routineFlowsAction")(function* (input) {
      const viewer = yield* ChannelViewer;
      const hidden = hiddenFlowAgentIds(viewer);
      const visible = (agentId: string) =>
        !hidden.has(agentId) && channels.bots.get(agentId) != null;
      const requireVisible = Effect.fn("OpenBotChannelsApi.requireVisibleFlowAgent")(function* (
        ...agentIds: string[]
      ) {
        for (const agentId of agentIds) {
          if (!visible(agentId)) return yield* failure("not-found", "Unknown bot.");
        }
      });
      const requireManage = Effect.fn("OpenBotChannelsApi.requireManageFlowAgent")(function* (
        agentIds: readonly string[],
      ) {
        if (viewer.admin) return;
        for (const agentId of agentIds) {
          const level = channels.agentAccess.levelForPerson(
            viewer.id,
            agentId,
            "manage",
            LOCAL_ACCESS_SERVER_ID,
            "member",
          );
          if (agentAccessRank(level) < agentAccessRank("manage")) {
            return yield* failure("refused", "Manage access is required for this routine flow.");
          }
        }
      });
      const requireVisibleFlow = Effect.fn("OpenBotChannelsApi.requireVisibleRoutineFlow")(
        function* (ref: { routineId: string } | { linkId: string } | { runId: string }) {
          const touched = yield* channels.flows.runtime
            .agentsOf(ref)
            .pipe(Effect.mapError(routineFlowFailure));
          if (!touched || !touched.every((agentId) => !hidden.has(agentId))) {
            return yield* failure("not-found", "Routine flow not found.");
          }
          yield* requireManage(touched);
        },
      );
      const nodeAgentId = (nodeKey: string) =>
        nodeKey.startsWith("agent:") ? nodeKey.slice("agent:".length) : null;
      const nodeRoutineId = (nodeKey: string) =>
        nodeKey.startsWith("routine:") ? nodeKey.slice("routine:".length) : null;
      const requireVisibleNode = Effect.fn("OpenBotChannelsApi.requireVisibleFlowNode")(function* (
        botId: string,
        nodeKey: string,
      ) {
        const keyAgent = nodeAgentId(nodeKey);
        const agentIds = keyAgent ? [botId, keyAgent] : [botId];
        yield* requireVisible(...agentIds);
        yield* requireManage(agentIds);
        const routineId = nodeRoutineId(nodeKey);
        if (routineId) yield* requireVisibleFlow({ routineId });
      });

      if (input._tag === "canvas") {
        yield* requireVisible(input.botId);
        const raw = yield* channels.flows.runtime
          .canvas(input.botId)
          .pipe(Effect.mapError(routineFlowFailure));
        return {
          _tag: "canvas" as const,
          canvas: filterRoutineFlowCanvas(raw, hidden, viewer.admin),
        };
      }
      yield* guardSafeMode("manage");
      switch (input._tag) {
        case "savePosition": {
          yield* requireVisibleNode(input.botId, input.nodeKey);
          yield* channels.flows.runtime
            .savePosition({
              agentId: input.botId,
              nodeKey: input.nodeKey,
              x: input.x,
              y: input.y,
            })
            .pipe(Effect.mapError(routineFlowFailure));
          return { _tag: "done" as const };
        }
        case "removePosition": {
          yield* requireVisibleNode(input.botId, input.nodeKey);
          yield* channels.flows.runtime
            .removePosition({
              agentId: input.botId,
              nodeKey: input.nodeKey,
            })
            .pipe(Effect.mapError(routineFlowFailure));
          return { _tag: "done" as const };
        }
        case "connect": {
          yield* requireVisible(input.fromAgentId, input.toAgentId);
          yield* requireManage([input.fromAgentId, input.toAgentId]);
          yield* requireVisibleFlow({ routineId: input.routineId });
          const link = yield* channels.flows.runtime
            .connect({
              routineId: input.routineId,
              fromAgentId: input.fromAgentId,
              toAgentId: input.toAgentId,
              ...(input.instruction !== undefined ? { instruction: input.instruction } : {}),
            })
            .pipe(Effect.mapError(routineFlowFailure));
          return { _tag: "link" as const, link };
        }
        case "disconnect": {
          yield* requireVisibleFlow({ linkId: input.linkId });
          yield* channels.flows.runtime
            .disconnect({ linkId: input.linkId })
            .pipe(Effect.mapError(routineFlowFailure));
          return { _tag: "done" as const };
        }
        case "updateLink": {
          yield* requireVisibleFlow({ linkId: input.linkId });
          const link = yield* channels.flows.runtime
            .updateLink({ linkId: input.linkId, instruction: input.instruction })
            .pipe(Effect.mapError(routineFlowFailure));
          return { _tag: "link" as const, link };
        }
        case "stopRun": {
          yield* requireVisibleFlow({ runId: input.runId });
          yield* channels.flows.runtime
            .stopRun({ routineId: input.routineId, runId: input.runId })
            .pipe(Effect.mapError(routineFlowFailure));
          return { _tag: "done" as const };
        }
      }
    }),
    library: changes(
      (event) => event.type == "library" || event.type == "bots",
      channels.library.snapshot(),
    ),
    libraryAction: Effect.fn("OpenBotChannelsApi.libraryAction")(function* (input) {
      if (
        input._tag !== "snapshot" &&
        input._tag !== "search" &&
        input._tag !== "preview" &&
        input._tag !== "storage" &&
        input._tag !== "storageOverview" &&
        input._tag !== "storageOpenLocation"
      ) {
        yield* guardSafeMode("manage");
      }
      return yield* channels.library.action(input);
    }),
    adminPolicies: changes(
      (event) => event.type == "adminPolicies",
      Effect.sync(() => channels.adminPolicies.snapshot()),
    ),
    adminPoliciesAction: Effect.fn("OpenBotChannelsApi.adminPoliciesAction")(function* (input) {
      const readOnly =
        input._tag === "listAudit" ||
        input._tag === "usageLimitStatus" ||
        input._tag === "getPlanCard" ||
        input._tag === "getBrowserComputerSharing" ||
        input._tag === "getAgentDefaults" ||
        input._tag === "getClaudeCompactWindow" ||
        input._tag === "getContextCompactionSizes" ||
        input._tag === "getMediaApprovalCredits" ||
        input._tag === "readCreditsAskMuted" ||
        input._tag === "readMediaApproval";
      const chatLevel =
        input._tag === "setCreditsAskMuted" ||
        input._tag === "respondToMediaApproval" ||
        input._tag === "respondToCreditsHold";
      if (!readOnly) {
        yield* guardSafeMode(chatLevel ? "chat" : "manage");
      }
      const viewer = yield* ChannelViewer;
      if (input._tag === "usageLimitStatus") {
        const status = channels.limits.status();
        return {
          _tag: "usageLimits" as const,
          limitedAgents: status.limitedAgents,
          limitedModels: status.limitedModels,
          failedModels: status.failedModels,
        };
      }
      if (input._tag === "resetUsageLimit") {
        if (!viewer.admin) {
          return yield* failure("refused", "Only administrators can reset usage limits.");
        }
        const kind = input.kind ?? "all";
        if (input.providerInstanceId) {
          if (kind === "account" || kind === "all") {
            channels.limits.accountReset(input.providerInstanceId, input.model ?? null);
          }
          if (kind === "credential" || kind === "all") {
            channels.limits.credentialChanged(input.providerInstanceId);
          }
        } else {
          const currentStatus = channels.limits.status();
          const instances = new Set([
            ...currentStatus.limitedModels.map((m) => m.providerInstanceId),
            ...currentStatus.failedModels.map((m) => m.providerInstanceId),
          ]);
          for (const instanceId of instances) {
            if (kind === "account" || kind === "all") channels.limits.accountReset(instanceId);
            if (kind === "credential" || kind === "all")
              channels.limits.credentialChanged(instanceId);
          }
        }
        yield* channels.adminPolicies
          .appendAudit({
            actor: viewer.name,
            action: "usage_limits.reset",
            target: input.providerInstanceId ?? "all",
            summary: `Reset usage limits (${kind})${input.model ? ` for model ${input.model}` : ""}`,
            outcome: "succeeded",
          })
          .pipe(Effect.ignore);
        const nextStatus = channels.limits.status();
        return {
          _tag: "usageLimits" as const,
          limitedAgents: nextStatus.limitedAgents,
          limitedModels: nextStatus.limitedModels,
          failedModels: nextStatus.failedModels,
        };
      }
      if (!readOnly && !chatLevel && !viewer.admin) {
        return yield* failure("refused", "Only administrators can change server admin policies.");
      }
      // Derive audit actor & member identity from authenticated viewer; never trust client claims.
      const normalizedInput: OpenBotAdminPoliciesAction =
        input._tag === "listAudit"
          ? input
          : input._tag === "readCreditsAskMuted" || input._tag === "setCreditsAskMuted"
            ? {
                ...input,
                memberId: viewer.id,
                canAdminister: viewer.admin,
                actor: viewer.name,
              }
            : input._tag === "readMediaApproval"
              ? {
                  ...input,
                  canAdminister: viewer.admin,
                  owner: viewer.admin,
                  actor: viewer.name,
                }
              : input._tag === "respondToCreditsHold"
                ? {
                    ...input,
                    memberId: viewer.id,
                    canAdminister: viewer.admin,
                    owner: viewer.admin,
                    actor: viewer.name,
                  }
                : { ...input, actor: viewer.name };
      return yield* channels.adminPolicies.action(normalizedInput);
    }),
    browserProfiles: changes(
      (event) => event.type == "browserProfiles",
      ChannelViewer.pipe(
        Effect.map((viewer) =>
          channels.browserProfiles.snapshotForViewer({ id: viewer.id, admin: viewer.admin }),
        ),
      ),
    ),
    browserProfilesAction: Effect.fn("OpenBotChannelsApi.browserProfilesAction")(function* (input) {
      const viewer = yield* ChannelViewer;
      if (input._tag === "ensureComputerProxy") {
        yield* guardSafeMode("chat");
        if (!viewer.admin && input.memberId !== viewer.id) {
          return yield* failure("refused", "You can only register your own computer proxy.");
        }
        const scopedInput = viewer.admin ? input : { ...input, memberId: viewer.id };
        const result = yield* channels.browserProfiles.action(scopedInput);
        if (!viewer.admin && result._tag === "snapshot") {
          return {
            _tag: "snapshot" as const,
            snapshot: channels.browserProfiles.snapshotForViewer({
              id: viewer.id,
              admin: false,
            }),
          };
        }
        return result;
      }
      yield* guardSafeMode("manage");
      if (!viewer.admin) {
        return yield* failure(
          "refused",
          "Only administrators can manage browser profiles and proxies.",
        );
      }
      return yield* channels.browserProfiles.action(input);
    }),
    googleApps: changes(
      (event) => event.type == "googleApps",
      Effect.sync(() => channels.googleApps.snapshot()),
    ),
    googleAppsAction: Effect.fn("OpenBotChannelsApi.googleAppsAction")(function* (input) {
      yield* guardSafeMode("manage");
      return yield* channels.googleApps.action(input);
    }),
    sideQuestion: Effect.fn("OpenBotChannelsApi.sideQuestion")(function* (input) {
      yield* guardSafeMode("chat");
      const viewer = yield* ChannelViewer;
      if (!viewer.admin) {
        const level = channels.agentAccess.levelForPerson(
          viewer.id,
          input.agentId,
          "manage",
          LOCAL_ACCESS_SERVER_ID,
          "member",
        );
        if (agentAccessRank(level) < agentAccessRank("chat")) {
          return yield* new OpenBotChannelError({
            reason: "refused",
            message: "You do not have chat access to this agent.",
          });
        }
      }
      return yield* channels.askSideQuestion(input);
    }),
    queueAction: Effect.fn("OpenBotChannelsApi.queueAction")(function* (input, sessionId) {
      if (input._tag !== "list") {
        yield* guardSafeMode("chat");
      }
      const viewer = yield* ChannelViewer;
      if (!viewer.admin) {
        const level = channels.agentAccess.levelForPerson(
          viewer.id,
          input.agentId,
          "manage",
          LOCAL_ACCESS_SERVER_ID,
          "member",
        );
        const minLevel = input._tag === "list" ? "view" : "chat";
        if (agentAccessRank(level) < agentAccessRank(minLevel)) {
          return yield* new OpenBotChannelError({
            reason: "refused",
            message:
              minLevel === "chat"
                ? "You do not have chat access to this agent."
                : "You do not have view access to this agent.",
          });
        }
      }
      return yield* channels.queueControls.action(input, { sessionId });
    }),
    approvalAutomation: changes(
      (event) => event.type == "approvalAutomation",
      Effect.sync(() => channels.approvalAutomation.snapshot()),
    ),
    approvalAutomationAction: Effect.fn("OpenBotChannelsApi.approvalAutomationAction")(
      function* (input) {
        yield* guardSafeMode("manage");
        return yield* channels.approvalAutomation.action(input);
      },
    ),
    contextAction: Effect.fn("OpenBotChannelsApi.contextAction")(function* (input) {
      if (input._tag !== "status") {
        yield* guardSafeMode(input._tag === "setCacheExpiry" ? "manage" : "chat");
      }
      const viewer = yield* ChannelViewer;
      if (input._tag === "setCacheExpiry") {
        if (!viewer.admin) {
          return yield* new OpenBotChannelError({
            reason: "refused",
            message: "Only administrators can change global cache expiry settings.",
          });
        }
        return yield* channels.contextAction(input);
      }
      if (!viewer.admin) {
        const level = channels.agentAccess.levelForPerson(
          viewer.id,
          input.agentId,
          "manage",
          LOCAL_ACCESS_SERVER_ID,
          "member",
        );
        const minLevel = input._tag === "status" ? "view" : "chat";
        if (agentAccessRank(level) < agentAccessRank(minLevel)) {
          return yield* new OpenBotChannelError({
            reason: "refused",
            message:
              minLevel === "view"
                ? "You do not have access to this agent."
                : "You do not have chat access to this agent.",
          });
        }
      }
      return yield* channels.contextAction(input);
    }),
    access: Stream.unwrap(
      Effect.gen(function* () {
        const viewer = yield* ChannelViewer;
        const readSnapshot = (): OpenBotAccessSnapshot => {
          const shown = ["code", ...channels.bots.all().map((bot) => bot.id)];
          const snap = agentAccessSnapshot(
            channels.agentAccess.levels(LOCAL_ACCESS_SERVER_ID),
            { id: viewer.id, role: viewer.admin ? "admin" : "member" },
            shown,
            "manage",
          );
          return {
            serverId: LOCAL_ACCESS_SERVER_ID,
            revision: snap.revision,
            mine: snap.mine,
            ...(snap.everyone !== undefined ? { everyone: snap.everyone } : {}),
            ...(snap.roles !== undefined ? { roles: snap.roles } : {}),
            safeMode: channels.safeMode.status(),
          };
        };
        return changes(
          (event) => event.type == "access" || event.type == "bots",
          Effect.sync(readSnapshot),
        );
      }),
    ),
    accessAction: Effect.fn("OpenBotChannelsApi.accessAction")(function* (input) {
      if (input._tag === "saveAccess") {
        yield* guardSafeMode("manage");
      }
      const viewer = yield* ChannelViewer;
      if (!viewer.admin) {
        return yield* failure("refused", "Only administrators can change access or safe mode.");
      }
      const serverId =
        input._tag === "saveAccess"
          ? (input.serverId ?? LOCAL_ACCESS_SERVER_ID)
          : LOCAL_ACCESS_SERVER_ID;
      if (input._tag === "saveAccess") {
        const knownIds = new Set(["code", ...channels.bots.all().map((bot) => bot.id)]);
        const everyoneEntries = Object.entries(input.everyone);
        if (everyoneEntries.length > AGENT_ACCESS_AGENT_LIMIT) {
          return yield* failure("refused", "Too many agents in everyone access rules.");
        }
        for (const [agentId] of everyoneEntries) {
          if (!knownIds.has(agentId)) {
            return yield* failure("refused", `Unknown agent "${agentId}" in access rules.`);
          }
        }
        if (input.roles.length > AGENT_ACCESS_ROLE_LIMIT) {
          return yield* failure("refused", "Too many access roles.");
        }
        const seenRoleIds = new Set<string>();
        for (const role of input.roles) {
          if (seenRoleIds.has(role.id)) {
            return yield* failure("refused", `Duplicate access role id "${role.id}".`);
          }
          seenRoleIds.add(role.id);
          if (
            role.name.trim().length === 0 ||
            role.name.trim().length > AGENT_ACCESS_ROLE_NAME_LIMIT
          ) {
            return yield* failure("refused", "Invalid access role name.");
          }
          if (role.memberIds.length > AGENT_ACCESS_MEMBER_LIMIT) {
            return yield* failure("refused", "Too many members in access role.");
          }
          const roleAgentEntries = Object.entries(role.agents);
          if (roleAgentEntries.length > AGENT_ACCESS_AGENT_LIMIT) {
            return yield* failure("refused", "Too many agents in access role.");
          }
          for (const [agentId] of roleAgentEntries) {
            if (!knownIds.has(agentId)) {
              return yield* failure(
                "refused",
                `Unknown agent "${agentId}" in role "${role.name}".`,
              );
            }
          }
        }
        yield* channels.agentAccess
          .set(
            serverId,
            {
              revision: input.revision,
              everyone: { ...input.everyone },
              roles: input.roles.map((role) => ({
                id: role.id,
                name: role.name.trim(),
                memberIds: [...new Set(role.memberIds)],
                agents: { ...role.agents },
              })),
            },
            knownIds,
            knownIds,
            viewer.name,
          )
          .pipe(
            Effect.mapError(
              (error) =>
                new OpenBotChannelError({
                  reason: error._tag === "AgentAccessStale" ? "refused" : "failed",
                  message: error.message,
                }),
            ),
          );
      } else if (input._tag === "enterSafeMode") {
        yield* channels.safeMode
          .enter({
            reason: input.reason,
            ...(input.detail !== undefined ? { detail: input.detail } : {}),
          })
          .pipe(
            Effect.mapError(
              (error) =>
                new OpenBotChannelError({
                  reason: "failed",
                  message: error.message,
                }),
            ),
          );
        yield* channels.adminPolicies
          .appendAudit({
            actor: viewer.name,
            action: "safe_mode.enter",
            target: `server:${serverId}`,
            summary: `Entered safe mode (${input.reason})`,
            outcome: "succeeded",
          })
          .pipe(Effect.ignore);
      } else {
        yield* channels.safeMode.exit().pipe(
          Effect.mapError(
            (error) =>
              new OpenBotChannelError({
                reason: "failed",
                message: error.message,
              }),
          ),
        );
        yield* channels.adminPolicies
          .appendAudit({
            actor: viewer.name,
            action: "safe_mode.exit",
            target: `server:${serverId}`,
            summary: "Exited safe mode",
            outcome: "succeeded",
          })
          .pipe(Effect.ignore);
      }
      yield* PubSub.publish(channels.events, { type: "access" });
      const shown = ["code", ...channels.bots.all().map((bot) => bot.id)];
      const snap = agentAccessSnapshot(
        channels.agentAccess.levels(serverId),
        { id: viewer.id, role: viewer.admin ? "admin" : "member" },
        shown,
        "manage",
      );
      return {
        _tag: "snapshot" as const,
        snapshot: {
          serverId,
          revision: snap.revision,
          mine: snap.mine,
          ...(snap.everyone !== undefined ? { everyone: snap.everyone } : {}),
          ...(snap.roles !== undefined ? { roles: snap.roles } : {}),
          safeMode: channels.safeMode.status(),
        },
      };
    }),
    notificationRules: Stream.unwrap(
      Effect.gen(function* () {
        const viewer = yield* ChannelViewer;
        const memberKey = viewer.admin ? "default" : viewer.id;
        const readSnapshot = (): OpenBotNotificationRulesSnapshot => {
          const rules = channels.notificationRules.get(memberKey);
          return {
            saved: rules.saved,
            defaults: {
              kinds: [...rules.defaults.kinds],
              phoneOnlyWhenAway: rules.defaults.phoneOnlyWhenAway,
              awayAfterSeconds: rules.defaults.awayAfterSeconds,
              updatedAt: rules.defaults.updatedAt,
              ...(rules.defaults.onlyMyAgents !== undefined
                ? { onlyMyAgents: rules.defaults.onlyMyAgents }
                : {}),
            },
            exceptions: rules.exceptions.map((ex) => ({
              scope: ex.scope,
              id: ex.id,
              level: ex.level,
              kinds: [...ex.kinds],
              devices: { ...ex.devices },
              mute: ex.mute ? { until: ex.mute.until } : null,
            })),
            ...(rules.otherMembersAgentIds !== undefined
              ? { otherMembersAgentIds: [...rules.otherMembersAgentIds] }
              : {}),
          };
        };
        return Stream.concat(
          Stream.succeed(readSnapshot()),
          Stream.fromPubSub(channels.notificationRulesEvents).pipe(
            Stream.map(() => readSnapshot()),
          ),
        );
      }),
    ),
    notificationRulesAction: Effect.fn("OpenBotChannelsApi.notificationRulesAction")(
      function* (input, sessionId) {
        const viewer = yield* ChannelViewer;
        const memberKey = viewer.admin ? "default" : viewer.id;
        const toSnapshot = (
          rules: ReturnType<typeof channels.notificationRules.get>,
        ): OpenBotNotificationRulesSnapshot => ({
          saved: rules.saved,
          defaults: {
            kinds: [...rules.defaults.kinds],
            phoneOnlyWhenAway: rules.defaults.phoneOnlyWhenAway,
            awayAfterSeconds: rules.defaults.awayAfterSeconds,
            updatedAt: rules.defaults.updatedAt,
            ...(rules.defaults.onlyMyAgents !== undefined
              ? { onlyMyAgents: rules.defaults.onlyMyAgents }
              : {}),
          },
          exceptions: rules.exceptions.map((ex) => ({
            scope: ex.scope,
            id: ex.id,
            level: ex.level,
            kinds: [...ex.kinds],
            devices: { ...ex.devices },
            mute: ex.mute ? { until: ex.mute.until } : null,
          })),
          ...(rules.otherMembersAgentIds !== undefined
            ? { otherMembersAgentIds: [...rules.otherMembersAgentIds] }
            : {}),
        });
        if (input._tag === "get") {
          return {
            _tag: "snapshot" as const,
            snapshot: toSnapshot(channels.notificationRules.get(memberKey)),
          };
        }
        if (input._tag === "recordComputerInput") {
          channels.notificationRules.recordComputerInput(
            sessionId ?? viewer.id,
            memberKey,
            input.idleSeconds,
          );
          return { _tag: "recorded" as const, ok: true as const };
        }
        yield* guardSafeMode("chat");
        const mapRuleError = (error: { readonly message: string }) =>
          new OpenBotChannelError({ reason: "failed", message: error.message });
        if (input._tag === "setDefaults") {
          const updated = yield* channels.notificationRules
            .setDefaults(input.defaults, memberKey)
            .pipe(Effect.mapError(mapRuleError));
          return { _tag: "snapshot" as const, snapshot: toSnapshot(updated) };
        }
        if (input._tag === "setException") {
          const updated = yield* channels.notificationRules
            .setException(input.exception, memberKey)
            .pipe(Effect.mapError(mapRuleError));
          return { _tag: "snapshot" as const, snapshot: toSnapshot(updated) };
        }
        const updated = yield* channels.notificationRules
          .removeException({ scope: input.scope, id: input.id }, memberKey)
          .pipe(Effect.mapError(mapRuleError));
        return { _tag: "snapshot" as const, snapshot: toSnapshot(updated) };
      },
    ),
    attention: Stream.unwrap(
      Effect.gen(function* () {
        const viewer = yield* ChannelViewer;
        const readSnapshot = (): OpenBotAttentionSnapshot => {
          const hidden = hiddenFlowAgentIds(viewer);
          const entries = channels.attentionRegistry
            .list()
            .filter((entry) => viewer.admin || !hidden.has(entry.agentId))
            .map((entry) => ({
              requestId: entry.requestId,
              source: entry.source,
              kind: entry.kind,
              agentId: entry.agentId,
              threadId: entry.threadId,
              turnId: entry.turnId,
              title: entry.title,
              summary: entry.summary,
              createdAt: entry.createdAt,
            }));
          return { entries };
        };
        return Stream.concat(
          Stream.succeed(readSnapshot()),
          Stream.merge(
            Stream.fromPubSub(channels.attentionEvents),
            Stream.fromPubSub(channels.events).pipe(
              Stream.filter(
                (event) =>
                  event.type === "askUi" ||
                  event.type === "vault" ||
                  event.type === "email" ||
                  event.type === "mobileBridge" ||
                  event.type === "extensions",
              ),
              Stream.as(undefined),
            ),
          ).pipe(Stream.map(() => readSnapshot())),
        );
      }),
    ),
    attentionAction: Effect.fn("OpenBotChannelsApi.attentionAction")(function* (input) {
      const viewer = yield* ChannelViewer;
      const hidden = hiddenFlowAgentIds(viewer);
      const readSnapshot = (filter?: {
        readonly agentId?: string;
        readonly threadId?: string;
      }): OpenBotAttentionSnapshot => ({
        entries: channels.attentionRegistry
          .list(filter)
          .filter((entry) => viewer.admin || !hidden.has(entry.agentId))
          .map((entry) => ({
            requestId: entry.requestId,
            source: entry.source,
            kind: entry.kind,
            agentId: entry.agentId,
            threadId: entry.threadId,
            turnId: entry.turnId,
            title: entry.title,
            summary: entry.summary,
            createdAt: entry.createdAt,
          })),
      });
      if (input._tag === "list") {
        return {
          _tag: "snapshot" as const,
          snapshot: readSnapshot({
            ...(input.agentId !== undefined ? { agentId: input.agentId } : {}),
            ...(input.threadId !== undefined ? { threadId: input.threadId } : {}),
          }),
        };
      }
      yield* guardSafeMode("chat");
      yield* channels.attentionRegistry
        .resolve(input.requestId, input.answer, {
          memberId: viewer.id,
          owner: viewer.admin,
          canAdminister: viewer.admin,
          privileged: viewer.admin,
        })
        .pipe(
          Effect.mapError(
            (error) =>
              new OpenBotChannelError({
                reason:
                  error._tag === "InactiveAttentionRequest"
                    ? "not-found"
                    : error._tag === "ForbiddenAttentionAnswer"
                      ? "refused"
                      : "failed",
                message: error.message,
              }),
          ),
        );
      return {
        _tag: "resolved" as const,
        requestId: input.requestId,
        snapshot: readSnapshot(),
      };
    }),
    clientBrowser: Stream.unwrap(
      Effect.gen(function* () {
        const viewer = yield* ChannelViewer;
        return changes(
          (event) => event.type == "clientBrowser",
          Effect.sync(() => channels.clientBrowser.snapshot(viewer.admin ? undefined : viewer.id)),
        );
      }),
    ),
    clientBrowserAction: Effect.fn("OpenBotChannelsApi.clientBrowserAction")(function* (input) {
      const isTokenAdminAction = input._tag === "issueToken" || input._tag === "revokeToken";
      if (input._tag !== "list" && input._tag !== "listTokens") {
        yield* guardSafeMode(isTokenAdminAction ? "manage" : "chat");
      }
      const viewer = yield* ChannelViewer;
      if (isTokenAdminAction && !viewer.admin) {
        return yield* failure(
          "refused",
          "Only administrators can issue or revoke shared browser connection tokens.",
        );
      }
      const requestedMemberId = "memberId" in input ? input.memberId : undefined;
      if (!viewer.admin && requestedMemberId !== undefined && requestedMemberId !== viewer.id) {
        return yield* new OpenBotChannelError({
          reason: "refused",
          message: "You can only manage your own shared browser sessions.",
        });
      }
      if (input._tag === "connectionLost" || input._tag === "disconnectSession") {
        if (!viewer.admin) {
          const targetSession = channels.clientBrowser
            .snapshot()
            .sessions.find((session) => session.sessionId === input.sessionId);
          if (targetSession && targetSession.memberId !== viewer.id) {
            return yield* new OpenBotChannelError({
              reason: "refused",
              message: "You can only manage your own shared browser sessions.",
            });
          }
        }
        const result = yield* channels.clientBrowser.action(input);
        return viewer.admin
          ? result
          : { ...result, snapshot: channels.clientBrowser.snapshot(viewer.id) };
      }
      const effectiveMemberId =
        requestedMemberId !== undefined
          ? requestedMemberId
          : (input._tag === "list" ||
                input._tag === "listTokens" ||
                input._tag === "revokeToken") &&
              viewer.admin
            ? undefined
            : viewer.id;
      const scopedInput =
        effectiveMemberId !== undefined ? { ...input, memberId: effectiveMemberId } : input;
      return yield* channels.clientBrowser.action(scopedInput);
    }),
    mobileBridge: changes(
      (event) => event.type == "mobileBridge",
      ChannelViewer.pipe(
        Effect.map((viewer) =>
          channels.mobileBridge.snapshot({ id: viewer.id, admin: viewer.admin }),
        ),
      ),
    ),
    mobileBridgeAction: Effect.fn("OpenBotChannelsApi.mobileBridgeAction")(function* (input) {
      const isInstallCommand = input._tag === "createInstallCommand";
      yield* guardSafeMode(isInstallCommand ? "manage" : "chat");
      const viewer = yield* ChannelViewer;
      if (isInstallCommand && !viewer.admin) {
        return yield* failure("refused", "Only administrators can create server install commands.");
      }
      return yield* channels.mobileBridge.action(input, { id: viewer.id, admin: viewer.admin });
    }),
    followUps: changes(
      (event) =>
        event.type == "followUps" ||
        event.type == "bots" ||
        event.type == "access" ||
        event.type == "email" ||
        event.type == "github",
      ChannelViewer.pipe(
        Effect.map((viewer) => {
          const allIds = [
            "code",
            ...channels.bots
              .all()
              .filter((bot) => viewer.admin || !bot.hiddenAt)
              .map((bot) => bot.id),
          ];
          const levelOf = (agentId: string) =>
            channels.agentAccess.levelForPerson(
              viewer.id,
              agentId,
              "manage",
              LOCAL_ACCESS_SERVER_ID,
              viewer.admin ? "admin" : "member",
            );
          const allowedAgentIds = viewer.admin
            ? allIds
            : allIds.filter((id) => agentAccessRank(levelOf(id)) >= agentAccessRank("chat"));
          const manageableAgentIds = viewer.admin
            ? allIds
            : allIds.filter((id) => agentAccessRank(levelOf(id)) >= agentAccessRank("manage"));
          return channels.followUps.snapshot({
            memberId: viewer.id,
            allowedAgentIds,
            manageableAgentIds,
            isOwner: viewer.admin,
            canUseConnectors: viewer.admin,
          });
        }),
      ),
    ),
    followUpsAction: Effect.fn("OpenBotChannelsApi.followUpsAction")(function* (input) {
      const isHostMutation =
        input._tag === "updateSettings" ||
        input._tag === "forgetAll" ||
        input._tag === "account" ||
        input._tag === "updateAssistanceAccountLimit" ||
        input._tag === "updateAssistanceSettings";
      yield* guardSafeMode(isHostMutation ? "manage" : "chat");
      const viewer = yield* ChannelViewer;
      const allIds = [
        "code",
        ...channels.bots
          .all()
          .filter((bot) => viewer.admin || !bot.hiddenAt)
          .map((bot) => bot.id),
      ];
      const levelOf = (agentId: string) =>
        channels.agentAccess.levelForPerson(
          viewer.id,
          agentId,
          "manage",
          LOCAL_ACCESS_SERVER_ID,
          viewer.admin ? "admin" : "member",
        );
      const allowedAgentIds = viewer.admin
        ? allIds
        : allIds.filter((id) => agentAccessRank(levelOf(id)) >= agentAccessRank("chat"));
      const manageableAgentIds = viewer.admin
        ? allIds
        : allIds.filter((id) => agentAccessRank(levelOf(id)) >= agentAccessRank("manage"));
      return yield* channels.followUps.action(input, {
        memberId: viewer.id,
        allowedAgentIds,
        manageableAgentIds,
        isOwner: viewer.admin,
        canUseConnectors: viewer.admin,
      });
    }),
    outlook: changes(
      (event) => event.type == "outlook",
      Effect.sync(() => channels.outlook.snapshot()),
    ),
    outlookAction: Effect.fn("OpenBotChannelsApi.outlookAction")(function* (input) {
      yield* guardSafeMode("manage");
      return yield* channels.outlook.action(input);
    }),
    archivedThreads: changes(
      (event) => event.type == "archivedThreads" || event.type == "agentTasks",
      Effect.sync(() => channels.archivedThreads.snapshot()),
    ),
    archivedThreadsAction: Effect.fn("OpenBotChannelsApi.archivedThreadsAction")(function* (input) {
      if (input._tag !== "list") {
        yield* guardSafeMode("manage");
      }
      return yield* channels.archivedThreads.action(input);
    }),
    spreadsheetAction: Effect.fn("OpenBotChannelsApi.spreadsheetAction")(function* (input) {
      const isRead =
        input._tag === "readSheet" ||
        input._tag === "readCell" ||
        input._tag === "previewOpen" ||
        input._tag === "previewRead" ||
        input._tag === "previewSelect" ||
        input._tag === "previewFormula" ||
        input._tag === "previewClose";
      if (!isRead) {
        yield* guardSafeMode("manage");
      }
      const viewer = yield* ChannelViewer;
      if (!viewer.admin && "file" in input) {
        if (input.file.kind === "shared") {
          if (!isRead) {
            return yield* failure("refused", "Only administrators can edit shared spreadsheets.");
          }
        } else {
          const agentId = input.file.agentId;
          const bot = agentId === "code" ? null : channels.bots.get(agentId);
          const level = channels.agentAccess.levelForPerson(
            viewer.id,
            agentId,
            "manage",
            LOCAL_ACCESS_SERVER_ID,
            "member",
          );
          if (
            (agentId !== "code" && (!bot || bot.hiddenAt)) ||
            agentAccessRank(level) < agentAccessRank("view")
          ) {
            return yield* failure("not-found", `No bot ${agentId}.`);
          }
          if (!isRead && agentAccessRank(level) < agentAccessRank("chat")) {
            return yield* failure("refused", "You do not have chat access to this agent.");
          }
        }
      }
      return yield* channels.spreadsheet.action(input);
    }),
    meet: Stream.unwrap(
      Effect.gen(function* () {
        const viewer = yield* ChannelViewer;
        return changes(
          (event) => event.type == "meet" || event.type == "bots" || event.type == "access",
          Effect.sync(() => {
            const snap = channels.meet.snapshot();
            if (viewer.admin) return snap;
            const hidden = hiddenFlowAgentIds(viewer);
            const canSeeCallAgent = (agentId: string) => {
              if (hidden.has(agentId)) return false;
              if (agentId === "code") {
                return (
                  agentAccessRank(
                    channels.agentAccess.levelForPerson(
                      viewer.id,
                      "code",
                      "manage",
                      LOCAL_ACCESS_SERVER_ID,
                      "member",
                    ),
                  ) >= agentAccessRank("view")
                );
              }
              return channels.bots.get(agentId) != null;
            };
            return {
              ...snap,
              calls: snap.calls.filter((call) => canSeeCallAgent(call.agentId)),
            };
          }),
        );
      }),
    ),
    meetAction: Effect.fn("OpenBotChannelsApi.meetAction")(function* (input) {
      const viewer = yield* ChannelViewer;
      if (input._tag === "getModelSettings" || input._tag === "setModelSettings") {
        if (!viewer.admin) {
          return yield* failure(
            "refused",
            input._tag === "getModelSettings"
              ? "Only administrators can view Google Meet model settings."
              : "Only administrators can change Google Meet model settings.",
          );
        }
      }
      if (
        input._tag !== "listCalls" &&
        input._tag !== "getCall" &&
        input._tag !== "getModelSettings"
      ) {
        yield* guardSafeMode("manage");
      }
      if (!viewer.admin) {
        const checkMeetAgent = (agentId: string, minimum: "view" | "chat") => {
          const bot = agentId === "code" ? null : channels.bots.get(agentId);
          if (agentId !== "code" && (!bot || bot.hiddenAt)) {
            return Effect.fail(failure("not-found", `No bot ${agentId}.`));
          }
          const level = channels.agentAccess.levelForPerson(
            viewer.id,
            agentId,
            "manage",
            LOCAL_ACCESS_SERVER_ID,
            "member",
          );
          if (agentAccessRank(level) < agentAccessRank(minimum)) {
            return Effect.fail(
              failure(
                minimum === "view" ? "not-found" : "refused",
                minimum === "view"
                  ? `No bot ${agentId}.`
                  : "You do not have chat access to this agent.",
              ),
            );
          }
          return Effect.void;
        };
        if (input._tag === "join") {
          yield* checkMeetAgent(input.agentId, "chat");
        } else if (
          input._tag === "leave" ||
          input._tag === "updateStatus" ||
          input._tag === "appendTranscript"
        ) {
          const targetCall = channels.meet.snapshot().calls.find((c) => c.id === input.callId);
          if (!targetCall) {
            return yield* failure("not-found", `Google Meet call ${input.callId} not found.`);
          }
          yield* checkMeetAgent(targetCall.agentId, "chat");
        } else if (input._tag === "getCall") {
          const targetCall = channels.meet.snapshot().calls.find((c) => c.id === input.callId);
          if (!targetCall) {
            return yield* failure("not-found", `Google Meet call ${input.callId} not found.`);
          }
          yield* checkMeetAgent(targetCall.agentId, "view");
        } else if (input._tag === "listCalls") {
          if (input.agentId) {
            yield* checkMeetAgent(input.agentId, "view");
          }
          const result = yield* channels.meet.action(input);
          if (result._tag === "calls") {
            const hidden = hiddenFlowAgentIds(viewer);
            const canSeeCallAgent = (agentId: string) => {
              if (hidden.has(agentId)) return false;
              if (agentId === "code") {
                return (
                  agentAccessRank(
                    channels.agentAccess.levelForPerson(
                      viewer.id,
                      "code",
                      "manage",
                      LOCAL_ACCESS_SERVER_ID,
                      "member",
                    ),
                  ) >= agentAccessRank("view")
                );
              }
              return channels.bots.get(agentId) != null;
            };
            return {
              ...result,
              calls: result.calls.filter((call) => canSeeCallAgent(call.agentId)),
            };
          }
          return result;
        }
      }
      return yield* channels.meet.action(input);
    }),
    webhooks: (target) =>
      changes(
        (event) =>
          event.type == "webhookDomain" ||
          ("botId" in target
            ? event.type == "botRoutines" && event.botId == target.botId
            : event.type == "routines" && event.channelId == target.channelId),
        Effect.gen(function* () {
          if ("botId" in target) yield* knownBot(target.botId);
          else yield* known(target.channelId);
          return yield* attempt(() => channels.webhooks.list(target));
        }),
      ),
    changeWebhook: Effect.fn("OpenBotChannelsApi.changeWebhook")(function* (input) {
      if (input.change._tag !== "status" && input.change._tag !== "activity") {
        yield* guardSafeMode("manage");
      }
      return yield* channels.webhooks.change(input);
    }),
    routineAutomation: Effect.fn("OpenBotChannelsApi.routineAutomation")(function* (input) {
      yield* guardSafeMode("manage");
      const result = yield* channels.routineAutomation.change(input);
      if (input._tag == "configure")
        yield* PubSub.publish(channels.events, { type: "botRoutines", botId: input.botId });
      return result;
    }),
    routineFeed: changes((event) => event.type == "routineFeed", channels.routineFeed.status),
    changeRoutineFeed: Effect.fn("OpenBotChannelsApi.changeRoutineFeed")(function* (action) {
      yield* guardSafeMode("manage");
      yield* channels.routineFeed
        .change(action)
        .pipe(
          Effect.mapError(() =>
            failure("failed", "Could not change the local calendar subscription."),
          ),
        );
      yield* PubSub.publish(channels.events, { type: "routineFeed" });
    }),
    tables: changes(
      (event) => event.type == "sharedTables",
      channels.tables
        .listShared()
        .pipe(Effect.mapError((error) => failure("failed", error.message))),
    ),
    deleteTable: Effect.fn("OpenBotChannelsApi.deleteSharedTable")(function* (name) {
      yield* guardSafeMode("manage");
      yield* channels.tables
        .removeAsUser(name)
        .pipe(Effect.mapError((error) => failure("failed", error.message)));
      yield* PubSub.publish(channels.events, { type: "sharedTables" });
    }),
    dashboard: changes(
      (event) => event.type == "dashboard",
      Effect.sync(() => channels.dashboard.service.snapshot()),
    ),
    changeDashboard: Effect.fn("OpenBotChannelsApi.changeDashboard")(function* (action) {
      yield* guardSafeMode("manage");
      return yield* channels.dashboard.service.change(action).pipe(Effect.mapError(failed));
    }),
    layout: changes(
      (event) => event.type == "sidebarLayout",
      Effect.sync(() => channels.sidebar.getSnapshot()),
    ),
    changeLayout: Effect.fn("OpenBotChannelsApi.changeLayout")(function* (action) {
      yield* guardSafeMode("manage");
      return yield* channels.sidebar
        .mutate(action, channels.sidebarChatIds())
        .pipe(Effect.mapError(failed));
    }),
    pins: Stream.unwrap(
      Effect.gen(function* () {
        yield* loadPins;
        const key = yield* preferenceKey;
        return changes(
          (event) => event.type == "sidebarPins" && event.key == key,
          Effect.sync(() => pinsFor(key)),
        );
      }),
    ),
    changePin: Effect.fn("OpenBotChannelsApi.changePin")(function* ({
      change,
    }: OpenBotSidebarPinChange) {
      yield* guardSafeMode("manage");
      yield* loadPins;
      const key = yield* preferenceKey;
      if (change._tag == "seed") {
        yield* pinStore
          .seed(key, change.items.filter(exists), undefined, change.folderItems.filter(exists))
          .pipe(Effect.mapError(failed));
      } else {
        const current = pinsFor(key);
        const items = [...current.items],
          folderItems = [...current.folderItems];
        const list = change._tag == "set" && change.folder ? folderItems : items;
        const index = list.findIndex((pin) => sidebarPinKey(pin) == sidebarPinKey(change.item));
        if (change._tag == "move") {
          const target = list.findIndex(
            (pin) => sidebarPinKey(pin) == sidebarPinKey(change.target),
          );
          if (index < 0 || target < 0 || index == target) return current;
          list.splice(index, 1);
          list.splice(target, 0, change.item);
        } else if (change.pinned) {
          if (index >= 0) return current;
          if (!exists(change.item))
            return yield* failure("not-found", "The conversation is no longer available.");
          if (list.length >= SIDEBAR_PIN_LIMIT)
            return yield* failure("failed", "The pin list is full.");
          list.push(change.item);
        } else {
          if (index < 0) return current;
          list.splice(index, 1);
        }
        yield* pinStore.set(key, items, undefined, folderItems).pipe(Effect.mapError(failed));
      }
      yield* PubSub.publish(channels.events, { type: "sidebarPins", key });
      return pinsFor(key);
    }, pinLock.withPermits(1)),
    ...messageActions,
    changeMessage: Effect.fn("OpenBotChannelsApi.changeMessage")(function* (input) {
      yield* guardSafeMode("chat");
      return yield* messageActions.changeMessage(input);
    }),
    list: Stream.unwrap(
      Effect.gen(function* () {
        const viewer = yield* ChannelViewer;
        const key = yield* preferenceKey;
        return changes(
          (event) =>
            event.type == "changed" ||
            event.type == "bots" ||
            (event.type == "channelUnread" && event.key == key),
          attempt((): OpenBotChannelList => {
            const reminders = new Map(
              db
                .prepare("SELECT channel_id,token FROM t3_channel_unread WHERE member_id=?")
                .all(key)
                .map((row) => [String(row.channel_id), String(row.token)]),
            );
            const decisionConfigs = readAllDecisionRoutingEnabled();
            return {
              // Clients open a member's work in the channel as its T3 thread, not OpenBot's.
              channels: service.store.list(viewer.id).map((summary) => ({
                ...summary,
                decisionRoutingEnabled: decisionConfigs.get(summary.id) ?? true,
                parallelLimit: channels.channelParallelLimit(summary.id),
                ...(reminders.has(summary.id)
                  ? { manualUnreadToken: reminders.get(summary.id) }
                  : {}),
                threads: (summary.threads ?? []).flatMap((thread) => {
                  const link = channels.links.get(thread.threadId);
                  return link ? [{ agentId: thread.agentId, threadId: link.t3ThreadId }] : [];
                }),
              })),
            };
          }),
        );
      }),
    ),
    page: (channelId) =>
      Stream.unwrap(
        known(channelId).pipe(
          Effect.as(
            changes(
              (event) =>
                (event.type == "changed" && event.channelId == channelId) ||
                (event.type == "turnActivity" && event.channelId == channelId) ||
                event.type == "queue" ||
                event.type == "bots",
              Effect.suspend(() => known(channelId)).pipe(Effect.andThen(readPage(channelId))),
            ),
          ),
        ),
      ),
    older: Effect.fn("OpenBotChannelsApi.older")(function* (channelId, beforeSequence) {
      yield* known(channelId);
      return yield* readPage(channelId, beforeSequence);
    }),
    save: Effect.fn("OpenBotChannelsApi.save")(function* (input) {
      yield* guardSafeMode("manage");
      if (input.channelId !== undefined) yield* known(input.channelId);
      const channelId = input.channelId ?? `channel-${yield* random.uuidV4()}`;
      const saved = yield* command((operationId) => ({
        type: "save",
        operationId,
        channelId,
        draft: toDraft(input.draft),
        ...(input.channelId === undefined ? {} : { update: true }),
      }));
      const channel = saved ?? service.store.get(channelId);
      let metadataChanged = false;
      let parallelLimitChanged = false;
      if (input.draft.decisionRoutingEnabled !== undefined) {
        const enabled = input.draft.decisionRoutingEnabled;
        yield* attempt(() => writeDecisionRoutingEnabled(channelId, enabled));
        metadataChanged = true;
      }
      if (input.draft.parallelLimit !== undefined) {
        const nextLimit = input.draft.parallelLimit;
        const previousLimit = channels.channelParallelLimit(channelId);
        const appliedLimit = yield* attempt(() =>
          channels.setChannelParallelLimit(channelId, nextLimit),
        );
        if (appliedLimit !== previousLimit) {
          metadataChanged = true;
          parallelLimitChanged = true;
        }
      }
      if (metadataChanged) {
        yield* PubSub.publish(channels.events, {
          type: "changed",
          channelId,
          revision: channel.revision,
          messagesOnly: false,
        });
      }
      if (parallelLimitChanged) {
        yield* service.wake(channelId).pipe(Effect.mapError(failed));
      }
      const decisionRoutingEnabled = yield* attempt(() => readDecisionRoutingEnabled(channelId));
      const parallelLimit = channels.channelParallelLimit(channelId);
      const viewer = yield* ChannelViewer;
      yield* channels.adminPolicies
        .appendAudit({
          actor: viewer.name || viewer.id || "owner",
          action: input.channelId === undefined ? "channel.create" : "channel.update",
          target: `channel:${channelId}`,
          summary: `${input.channelId === undefined ? "Created" : "Updated"} channel "${channel.name}"`,
          outcome: "succeeded",
        })
        .pipe(Effect.ignore);
      return { ...channel, decisionRoutingEnabled, parallelLimit };
    }),
    archive: Effect.fn("OpenBotChannelsApi.archive")(function* (channelId) {
      yield* guardSafeMode("manage");
      yield* requireAdmin;
      yield* known(channelId);
      const viewer = yield* ChannelViewer;
      yield* command((operationId) => ({ type: "archive", operationId, channelId }));
      yield* channels.adminPolicies
        .appendAudit({
          actor: viewer.name || viewer.id || "owner",
          action: "channel.archive",
          target: `channel:${channelId}`,
          summary: `Archived channel ${channelId}`,
          outcome: "succeeded",
        })
        .pipe(Effect.ignore);
    }),
    restore: Effect.fn("OpenBotChannelsApi.restore")(function* (channelId) {
      yield* guardSafeMode("manage");
      yield* requireAdmin;
      yield* known(channelId);
      const viewer = yield* ChannelViewer;
      yield* command((operationId) => ({ type: "restore", operationId, channelId }));
      yield* channels.adminPolicies
        .appendAudit({
          actor: viewer.name || viewer.id || "owner",
          action: "channel.restore",
          target: `channel:${channelId}`,
          summary: `Restored channel ${channelId}`,
          outcome: "succeeded",
        })
        .pipe(Effect.ignore);
    }),
    remove: Effect.fn("OpenBotChannelsApi.remove")(function* (channelId) {
      yield* guardSafeMode("manage");
      yield* requireAdmin;
      yield* known(channelId);
      const viewer = yield* ChannelViewer;
      yield* service.deleteChannel(channelId).pipe(Effect.mapError(failed));
      yield* attempt(() => {
        db.prepare("DELETE FROM t3_channel_unread WHERE channel_id=?").run(channelId);
        db.prepare("DELETE FROM t3_channel_decision_config WHERE channel_id=?").run(channelId);
        db.prepare("DELETE FROM t3_channel_decision_routes WHERE channel_id=?").run(channelId);
        channels.deleteChannelParallelLimit(channelId);
      });
      yield* channels.sidebar.removeAgent(channelId).pipe(Effect.mapError(failed));
      yield* channels.adminPolicies
        .appendAudit({
          actor: viewer.name || viewer.id || "owner",
          action: "channel.remove",
          target: `channel:${channelId}`,
          summary: `Deleted channel ${channelId}`,
          outcome: "succeeded",
        })
        .pipe(Effect.ignore);
    }),
    send: Effect.fn("OpenBotChannelsApi.send")(function* (input) {
      yield* guardSafeMode("chat");
      yield* known(input.channelId);
      const viewer = yield* ChannelViewer;
      const uploads = yield* claimPendingAttachments({
        threadId: `openbot-${input.channelId}`,
        attachments: input.attachments,
      }).pipe(
        Effect.provide(claiming),
        Effect.mapError((error) => failure("failed", error.message)),
      );
      const ready = uploads.attachments.flatMap(uploadOf);

      const { beforeMaxSeq, extraDecisionBotIds, decisionMetadata } = yield* Effect.gen(
        function* () {
          const beforePage = yield* attempt(() => service.page(input.channelId));
          const beforeMaxSeq = beforePage.messages.at(-1)?.sequence ?? 0;
          const decisionRoutingEnabled = yield* attempt(() =>
            readDecisionRoutingEnabled(input.channelId),
          );

          let effectiveRecipientAgentId = input.recipientAgentId;
          let extraDecisionBotIds: ReadonlyArray<string> = [];
          let decisionMetadata: OpenBotChannelDecisionRoute | null = null;

          if (
            !input.recipientAgentId &&
            decisionRoutingEnabled &&
            Option.isSome(serverSettingsOpt)
          ) {
            const settings = yield* serverSettingsOpt.value.getSettings.pipe(
              Effect.orElseSucceed(() => null),
            );
            if (settings !== null) {
              const resolveSecret = Option.isSome(secretResolverOpt)
                ? (secret: Parameters<typeof requireSettingsSecret>[1]) =>
                    requireSettingsSecret(secretResolverOpt.value, secret).pipe(
                      Effect.orElseSucceed(() => ""),
                    )
                : undefined;
              const decisionModel = yield* resolveDecisionModelFromSettings(
                settings,
                resolveSecret,
              );
              const members = beforePage.channel.members.flatMap((member) => {
                const bot = channels.bots.get(member.agentId);
                if (!bot) return [];
                return [
                  {
                    id: bot.id,
                    name: bot.name,
                    title: bot.title,
                  },
                ];
              });
              const recentMessages = beforePage.messages
                .slice(-DEFAULT_DECISION_RECENT_MESSAGES)
                .map((entry) => ({
                  authorName: entry.author.name,
                  authorKind: entry.author.kind,
                  text: entry.message.text,
                }));
              const repliedEntry = input.replyToMessageId
                ? (beforePage.messages.find((entry) => entry.id === input.replyToMessageId) ??
                  (yield* attempt(() =>
                    service.store.message(input.channelId, input.replyToMessageId!),
                  )))
                : null;
              const replyToMessage = repliedEntry
                ? {
                    authorId: repliedEntry.author.id,
                    authorName: repliedEntry.author.name,
                    authorKind: repliedEntry.author.kind,
                    text: repliedEntry.message.text,
                  }
                : null;
              const channelTopic = [beforePage.channel.title, beforePage.channel.instructions]
                .map((part) => part.trim())
                .filter((part) => part.length > 0)
                .join("\n");
              const decisionInput = {
                channelName: beforePage.channel.name,
                ...(channelTopic.length > 0 ? { channelTopic } : {}),
                decisionRoutingEnabled,
                members,
                leadAgentId: beforePage.channel.leadAgentId,
                recentMessages,
                ...(replyToMessage ? { replyToMessage } : {}),
                userMessage: input.text,
                explicitRecipientAgentId: input.recipientAgentId,
                model: decisionModel,
              };
              const decision = Option.isSome(decisionRouterOpt)
                ? yield* decisionRouterOpt.value.decide(decisionInput)
                : yield* decideChannelRoute(decisionInput);
              if (
                (decision.kind === "decision" || decision.kind === "fallback") &&
                decision.targetBotIds.length > 0
              ) {
                effectiveRecipientAgentId = decision.targetBotIds[0] ?? null;
                extraDecisionBotIds = decision.targetBotIds.slice(1);
                decisionMetadata = decision.metadata;
              }
            }
          }

          yield* Effect.sync(() => {
            for (const upload of ready) claimed.set(upload.id, upload);
          }).pipe(
            Effect.andThen(
              command((operationId) => ({
                type: "send",
                operationId,
                channelId: input.channelId,
                text: input.text,
                recipientAgentId: effectiveRecipientAgentId,
                replyToMessageId: input.replyToMessageId,
                attachmentDraftIds: ready.map((upload) => upload.id),
              })),
            ),
            Effect.ensuring(
              Effect.sync(() => {
                for (const upload of ready) claimed.delete(upload.id);
              }),
            ),
          );

          return { beforeMaxSeq, extraDecisionBotIds, decisionMetadata };
        },
      ).pipe(
        Effect.onError(() =>
          releaseClaimedAttachments(uploads.claimedPaths).pipe(Effect.provide(claiming)),
        ),
      );
      if (decisionMetadata !== null) {
        const afterPage = yield* attempt(() => service.page(input.channelId));
        const created =
          afterPage.messages.findLast(
            (entry) =>
              entry.sequence > beforeMaxSeq &&
              entry.author.kind === "member" &&
              entry.author.id === viewer.id,
          ) ??
          afterPage.messages.findLast(
            (entry) => entry.sequence > beforeMaxSeq && entry.author.kind === "member",
          );
        if (created !== undefined) {
          let latestRevision = afterPage.channel.revision;
          let fannedOut = false;
          if (extraDecisionBotIds.length > 0) {
            const currentChannel = yield* attempt(() => service.store.get(input.channelId));
            const existingTasks = yield* attempt(() => service.store.tasks(input.channelId));
            const primaryTask = existingTasks.find(
              (task) => task.id === created.taskId || task.requestMessageId === created.id,
            );
            const existingOwners = new Set(
              existingTasks
                .filter(
                  (task) => task.requestMessageId === created.id && task.ownerAgentId !== null,
                )
                .map((task) => task.ownerAgentId),
            );
            const memberIds = new Set(currentChannel.members.map((member) => member.agentId));
            const fanoutBotIds = extraDecisionBotIds.filter(
              (botId) => memberIds.has(botId) && !existingOwners.has(botId),
            );
            if (fanoutBotIds.length > 0) {
              const extraTasks = yield* Effect.forEach(fanoutBotIds, (botId) =>
                Effect.map(random.uuidV4(), (taskId) => ({
                  id: taskId,
                  channelId: input.channelId,
                  parentTaskId: null,
                  rootTaskId: taskId,
                  ownerAgentId: botId,
                  requestMessageId: created.id,
                  instruction: created.message.text,
                  attachmentDraftIds: [],
                  expectedResult:
                    primaryTask?.expectedResult ??
                    "Complete the requested work and report the result.",
                  sourceMessageIds: [created.id],
                  dependencies: [],
                  resources: [],
                  state: "queued" as const,
                  revision: 0,
                  assignmentCount: 0,
                  error: null,
                })),
              );
              const fanoutOperationId = yield* random.uuidV4();
              const updatedChannel = yield* attempt(() =>
                service.store.update(currentChannel, { tasks: extraTasks }, fanoutOperationId),
              );
              latestRevision = updatedChannel.revision;
              fannedOut = true;
            }
          }
          const metadata = decisionMetadata;
          yield* attempt(() => saveDecisionRoute(input.channelId, created.id, metadata));
          yield* PubSub.publish(channels.events, {
            type: "changed",
            channelId: input.channelId,
            revision: latestRevision,
            messagesOnly: !fannedOut,
          });
          if (fannedOut) {
            yield* service
              .wake(input.channelId)
              .pipe(Effect.mapError((error) => failure("failed", error.message)));
          }
        }
      }
    }),
    task: Effect.fn("OpenBotChannelsApi.task")(function* (input) {
      yield* guardSafeMode("chat");
      yield* known(input.channelId);
      const action = input.action;
      if (action === "retry-now" || action === "pause-retry") {
        const existing = service.store.task(input.channelId, input.taskId);
        if (!existing) return yield* failure("not-found", "Channel task not found.");
        yield* command((operationId) => ({
          type: action,
          operationId,
          channelId: input.channelId,
          taskId: input.taskId,
          revision: input.revision ?? existing.revision,
        }));
        return;
      }
      yield* command((operationId) => ({
        type: action,
        operationId,
        channelId: input.channelId,
        taskId: input.taskId,
        recipientAgentId: input.recipientAgentId,
      }));
    }),
    setRetry: Effect.fn("OpenBotChannelsApi.setRetry")(function* (input) {
      yield* guardSafeMode("manage");
      yield* known(input.channelId);
      yield* command((operationId) => ({
        type: "set-retry",
        operationId,
        channelId: input.channelId,
        rule: input.rule,
      }));
    }),
    memories: (channelId) =>
      Stream.unwrap(
        known(channelId).pipe(
          Effect.as(
            changes(
              (event) => event.type == "memories" && event.channelId == channelId,
              attempt((): OpenBotChannelMemories => ({
                memories: service.listMemories(channelId).map((memory) => ({
                  id: memory.id,
                  text: memory.text,
                  origin: memory.origin,
                  createdAt: memory.createdAt,
                  updatedAt: memory.updatedAt,
                })),
              })),
            ),
          ),
        ),
      ),
    memory: Effect.fn("OpenBotChannelsApi.memory")(function* (input) {
      yield* guardSafeMode("manage");
      const channelId = yield* known(input.channelId);
      const change = input.change;
      yield* attempt(() => {
        if (change._tag == "create") service.createMemory({ channelId, text: change.text });
        else if (change._tag == "update")
          service.updateMemory({ channelId, memoryId: change.memoryId, text: change.text });
        else if (change._tag == "delete")
          service.deleteMemory({ channelId, memoryId: change.memoryId });
        else service.clearMemories(channelId);
      });
    }),
    folders: Effect.fn("OpenBotChannelsApi.folders")(function* (target) {
      if ("botId" in target) {
        const viewer = yield* ChannelViewer;
        if (!viewer.admin) {
          return yield* failure("refused", "Only administrators can view or manage bot folders.");
        }
      }
      return yield* folderList((yield* folderOwner(target)).current);
    }),
    folder: Effect.fn("OpenBotChannelsApi.folder")(function* (input) {
      yield* guardSafeMode("manage");
      if ("botId" in input) {
        const viewer = yield* ChannelViewer;
        if (!viewer.admin) {
          return yield* failure("refused", "Only administrators can view or manage bot folders.");
        }
      }
      const { change } = input;
      return yield* folderLock.withPermits(1)(
        Effect.gen(function* () {
          const owner = yield* folderOwner(input);
          const { current, members, limit, save } = owner;
          if (change._tag == "remove") {
            if (!current.includes(change.path)) {
              return {
                _tag: "removed" as const,
                path: change.path,
                list: yield* folderList(current),
              };
            }
            const updated = yield* save(current.filter((folderPath) => folderPath != change.path));
            return {
              _tag: "removed" as const,
              path: change.path,
              list: yield* folderList(updated),
            };
          }
          const resolved = yield* channels.folders.directory(change.path);
          if (resolved === null) {
            return {
              _tag: "refused" as const,
              path: change.path,
              refusal: "missing" as const,
              list: yield* folderList(current),
            };
          }
          const replace = "replace" in change ? change.replace : undefined;
          const others = current.filter((existing) => existing != replace);
          const workspace =
            "workspace" in owner && owner.workspace
              ? yield* channels.folders.directory(owner.workspace)
              : null;
          const excluding = "exclusions" in owner && owner.exclusions;
          const shared = channels.folders.sharedRoot;
          if (excluding) {
            const grants = yield* channels.folders.forProject(owner.projectId);
            const roots = [
              shared,
              ...(workspace ? [workspace] : []),
              ...(grants ?? []).map((folder) => folder.path),
            ];
            if (roots.includes(resolved) || !roots.some((root) => folderInside(root, resolved))) {
              return {
                _tag: "refused" as const,
                path: resolved,
                refusal: roots.includes(resolved) ? ("root" as const) : ("outside" as const),
                list: yield* folderList(current),
              };
            }
          }
          const covering =
            !excluding && workspace !== null && folderInside(workspace, resolved)
              ? workspace
              : !excluding && "botId" in input && folderInside(shared, resolved)
                ? shared
                : channelFolderCoverage(resolved, others);
          if (covering !== null) {
            return {
              _tag: "covered" as const,
              path: resolved,
              folder: covering,
              list: yield* folderList(current),
            };
          }
          if (!excluding && (yield* channels.folders.protected(resolved, members))) {
            return {
              _tag: "refused" as const,
              path: resolved,
              refusal: "protected" as const,
              list: yield* folderList(current),
            };
          }
          const kept = others.filter((existing) => !folderInside(resolved, existing));
          if (kept.length >= limit) {
            return {
              _tag: "refused" as const,
              path: resolved,
              refusal: "limit" as const,
              list: yield* folderList(current),
            };
          }
          if (replace !== undefined && current.includes(replace)) {
            const next = current.flatMap((path) =>
              path == replace ? [resolved] : kept.includes(path) ? [path] : [],
            );
            return {
              _tag: "replaced" as const,
              path: resolved,
              list: yield* folderList(yield* save(next)),
            };
          }
          const replaced = others.filter((existing) => !kept.includes(existing));
          const updated = yield* save([...kept, resolved]);
          return {
            _tag: "added" as const,
            path: resolved,
            replaced,
            list: yield* folderList(updated),
          };
        }),
      );
    }),
    routines: (target) => {
      if ("botId" in target) {
        const { botId } = target;
        return changes(
          (event) =>
            (event.type == "botRoutines" && event.botId == botId) ||
            (event.type == "routineFlows" &&
              (event.botIds.length === 0 || event.botIds.includes(botId))),
          knownBot(botId).pipe(
            Effect.andThen(
              attempt(() => ({
                allowAutomation: channels.routineAutomation.enabled(botId),
                routines: channels.agentRoutines
                  .list(botId)
                  .map(({ agentId, ...fields }) => ({ ...fields, botId: agentId })),
                timezone: channels.routines.timezone(),
              })),
            ),
          ),
        );
      }
      const { channelId } = target;
      return changes(
        (event) =>
          (event.type == "routines" && event.channelId == channelId) ||
          event.type == "routineFlows",
        known(channelId).pipe(
          Effect.andThen(
            attempt(() => ({
              routines: channels.routines.list(channelId),
              timezone: channels.routines.timezone(),
            })),
          ),
        ),
      );
    },
    routine: Effect.fn("OpenBotChannelsApi.routine")(function* (input) {
      yield* guardSafeMode("manage");
      const { change } = input;
      const isBot = "botId" in input;
      const id = isBot ? input.botId : input.channelId;
      if (isBot) yield* knownBot(id);
      else yield* known(id);
      if (change._tag == "cancelWait") {
        if (!isBot) return yield* failure("refused", "Waits belong to a bot chat.");
        return yield* attempt(() => channels.agentRoutines.waits.cancel(id, change.waitId));
      }
      if (change._tag == "stopRun") {
        if (!isBot) {
          return yield* failure(
            "refused",
            "Stopping routine runs is only supported for bot routines.",
          );
        }
        const stopped = yield* channels.agentRoutines
          .stopRun(id, change.routineId, change.runId)
          .pipe(Effect.mapError(failed));
        if (!stopped) {
          return yield* failure("not-found", "Routine run is not active.");
        }
        yield* PubSub.publish(channels.events, { type: "botRoutines", botId: id });
        return;
      }
      if (
        "routineId" in change &&
        (isBot ? channels.agentRoutines : channels.routines.records).getRecord(id, change.routineId)
          ?.trigger.kind == "webhook"
      )
        return yield* failure("refused", "Manage webhook routines in webhook settings.");
      const store = isBot ? channels.agentRoutines : channels.routines;
      if (change._tag == "test") {
        if (isBot)
          yield* channels.agentRoutines.test(id, change.routineId).pipe(Effect.mapError(failed));
        else yield* channels.routines.test(id, change.routineId).pipe(Effect.mapError(failed));
        return;
      }
      if (change._tag == "delete" && isBot) {
        yield* channels.agentRoutines
          .deleteRoutine(id, change.routineId)
          .pipe(Effect.mapError(failed));
        yield* PubSub.publish(channels.events, { type: "botRoutines", botId: id });
        return;
      }
      yield* attempt(() => {
        if (change._tag == "delete") return store.delete(id, change.routineId);
        if (!isBot && (change.runIn != null || "checkScript" in change))
          throw new Error("Run location and check scripts belong to bot routines.");
        const policies = {
          ...(change.runIn == null ? {} : { runIn: change.runIn }),
          ...(change.limitPolicy === undefined ? {} : { limitPolicy: change.limitPolicy }),
          ...(change.missedPolicy === undefined ? {} : { missedPolicy: change.missedPolicy }),
        };
        if (change._tag == "create") {
          const fields = {
            name: change.name,
            instruction: change.instruction,
            active: change.active,
            timezone: change.timezone ?? channels.routines.timezone(),
            schedule: change.schedule as RoutineSchedule,
            ...policies,
          };
          if (isBot) channels.agentRoutines.create({ agentId: id, ...fields });
          else channels.routines.create({ channelId: id, ...fields });
        } else {
          const fields = {
            routineId: change.routineId,
            ...(change.checkScript === null ? { checkScript: null } : {}),
            ...policies,
            ...(change.name === undefined ? {} : { name: change.name }),
            ...(change.instruction === undefined ? {} : { instruction: change.instruction }),
            ...(change.active === undefined ? {} : { active: change.active }),
            ...(change.schedule === undefined
              ? {}
              : { schedule: change.schedule as RoutineSchedule }),
          };
          if (isBot) channels.agentRoutines.update({ agentId: id, ...fields });
          else channels.routines.update({ channelId: id, ...fields });
        }
      });
      if (isBot) yield* PubSub.publish(channels.events, { type: "botRoutines", botId: id });
    }),
    routineRuns: Effect.fn("OpenBotChannelsApi.routineRuns")(function* (input) {
      if ("botId" in input) {
        yield* knownBot(input.botId);
        return {
          runs: yield* attempt(() =>
            channels.agentRoutines
              .listRuns(input.botId, input.routineId, input.limit, true)
              .map(({ agentId, ...fields }) => ({ ...fields, botId: agentId })),
          ),
        };
      }
      yield* known(input.channelId);
      return {
        runs: yield* attempt(() =>
          channels.routines.listRuns(input.channelId, input.routineId, input.limit),
        ),
      };
    }),
    setImage: Effect.fn("OpenBotChannelsApi.setImage")(function* (input) {
      yield* guardSafeMode("manage");
      const channelId = yield* known(input.channelId);
      const image =
        input.image === null
          ? null
          : { mimeType: input.image.mimeType, bytes: Buffer.from(input.image.base64, "base64") };
      yield* service.setImage(channelId, image).pipe(Effect.mapError(failed));
    }),
    context: Effect.fn("OpenBotChannelsApi.context")(function* (input) {
      yield* guardSafeMode("chat");
      const channelId = yield* known(input.channelId);
      const contexts = yield* attempt(() => service.store.contexts(channelId));
      const busy = yield* anyBusy(contexts);
      if (input.action == "new-conversation") {
        const { id, name } = yield* ChannelViewer;
        return yield* service
          .clearContext(
            channelId,
            { id, name },
            {
              busy: () => busy,
              end: (threadIds) =>
                Effect.sync(() => {
                  for (const threadId of threadIds) channels.retireThread(threadId);
                }),
            },
          )
          .pipe(Effect.mapError(failed));
      }
      if (input.action == "delete-history") {
        yield* service
          .deleteHistory(channelId, {
            busy: () => busy,
            forget: (forgotten) =>
              Effect.forEach(forgotten, (thread) => channels.clearThreadHistory(thread.threadId), {
                discard: true,
              }),
          })
          .pipe(Effect.mapError(failed));
        yield* attempt(() => {
          db.prepare("DELETE FROM t3_channel_decision_routes WHERE channel_id=?").run(channelId);
          db.prepare("DELETE FROM t3_channel_message_pins WHERE channel_id=?").run(channelId);
          db.prepare("DELETE FROM t3_channel_message_reactions WHERE channel_id=?").run(channelId);
        });
        return;
      }
      const targets = memberThreads(
        yield* service.compactTargets(channelId).pipe(Effect.mapError(failed)),
      );
      if (busy || service.compactionBlocked(channelId))
        return yield* failure("refused", WAIT_FOR_BOTS);
      if (targets.length == 0)
        return yield* failure("refused", "No bot has a conversation here to compact yet.");
      const operationId = yield* random.uuidV4();
      yield* Effect.forEach(
        targets,
        (target) =>
          threads.compact({
            key: `openbot-compact:${operationId}:${target.t3ThreadId}`,
            threadId: target.t3ThreadId,
          }),
        { discard: true },
      ).pipe(Effect.mapError((error) => failure("failed", error.reason)));
    }),
    read: Effect.fn("OpenBotChannelsApi.read")(function* (input) {
      yield* guardSafeMode("chat");
      const { channelId } = input;
      yield* known(channelId);
      const key = yield* preferenceKey;
      if ("markUnread" in input) {
        const token = yield* random.uuidV4();
        yield* attempt(() =>
          db
            .prepare(
              "INSERT OR REPLACE INTO t3_channel_unread(member_id, channel_id, token) VALUES(?,?,?)",
            )
            .run(key, channelId, token),
        );
      } else {
        yield* command((operationId) => ({
          type: "read",
          operationId,
          channelId,
          throughSequence: input.throughSequence,
        }));
        const { manualUnreadToken } = input;
        if (manualUnreadToken === undefined) return;
        const cleared = yield* attempt(() =>
          db
            .prepare("DELETE FROM t3_channel_unread WHERE member_id=? AND channel_id=? AND token=?")
            .run(key, channelId, manualUnreadToken),
        );
        if (!cleared.changes) return;
      }
      yield* PubSub.publish(channels.events, { type: "channelUnread", key });
    }),
    channelMessageMarks: Effect.fn("OpenBotChannelsApi.channelMessageMarks")(function* (channelId) {
      yield* known(channelId);
      const viewer = yield* ChannelViewer;
      return yield* attempt(() => readChannelMessageMarks(channelId, viewer.id));
    }),
    channelMessageMark: Effect.fn("OpenBotChannelsApi.channelMessageMark")(function* (input) {
      yield* guardSafeMode("chat");
      yield* known(input.channelId);
      const viewer = yield* ChannelViewer;
      const nowIso = DateTime.formatIso(yield* DateTime.now);
      if (input.change._tag === "pin") {
        if (input.change.pinned) {
          const storedMsg = yield* attempt(() =>
            service.store.message(input.channelId, input.messageId),
          );
          const authorName =
            input.change.authorName?.trim() || storedMsg?.author.name || viewer.name || "Member";
          const text = input.change.text ?? storedMsg?.message.text ?? "";
          yield* attempt(() =>
            db
              .prepare(
                `INSERT INTO t3_channel_message_pins (channel_id, message_id, author_name, text, pinned_at, pinned_by)
                 VALUES (?, ?, ?, ?, ?, ?)
                 ON CONFLICT(channel_id, message_id) DO UPDATE SET
                   author_name = excluded.author_name,
                   text = excluded.text,
                   pinned_at = excluded.pinned_at,
                   pinned_by = excluded.pinned_by`,
              )
              .run(input.channelId, input.messageId, authorName, text, nowIso, viewer.id),
          );
        } else {
          yield* attempt(() =>
            db
              .prepare(
                "DELETE FROM t3_channel_message_pins WHERE channel_id = ? AND message_id = ?",
              )
              .run(input.channelId, input.messageId),
          );
        }
      } else {
        const emoji = input.change.emoji;
        if (emoji === null) {
          yield* attempt(() =>
            db
              .prepare(
                "DELETE FROM t3_channel_message_reactions WHERE channel_id = ? AND message_id = ? AND member_id = ?",
              )
              .run(input.channelId, input.messageId, viewer.id),
          );
        } else {
          const existing = yield* attempt(
            () =>
              db
                .prepare(
                  "SELECT emoji FROM t3_channel_message_reactions WHERE channel_id = ? AND message_id = ? AND member_id = ?",
                )
                .get(input.channelId, input.messageId, viewer.id) as
                | { emoji?: unknown }
                | undefined,
          );
          if (existing && String(existing.emoji) === emoji) {
            yield* attempt(() =>
              db
                .prepare(
                  "DELETE FROM t3_channel_message_reactions WHERE channel_id = ? AND message_id = ? AND member_id = ?",
                )
                .run(input.channelId, input.messageId, viewer.id),
            );
          } else {
            yield* attempt(() =>
              db
                .prepare(
                  `INSERT INTO t3_channel_message_reactions (channel_id, message_id, member_id, emoji, updated_at)
                   VALUES (?, ?, ?, ?, ?)
                   ON CONFLICT(channel_id, message_id, member_id) DO UPDATE SET
                     emoji = excluded.emoji,
                     updated_at = excluded.updated_at`,
                )
                .run(input.channelId, input.messageId, viewer.id, emoji, nowIso),
            );
          }
        }
      }
      const revision = service.store.exists(input.channelId)
        ? service.store.get(input.channelId).revision
        : 0;
      yield* PubSub.publish(channels.events, {
        type: "changed",
        channelId: input.channelId,
        revision,
        messagesOnly: true,
      });
      return yield* attempt(() => readChannelMessageMarks(input.channelId, viewer.id));
    }),
    deleteMessage: Effect.fn("OpenBotChannelsApi.deleteMessage")(function* (channelId, messageId) {
      yield* guardSafeMode("chat");
      yield* known(channelId);
      const viewer = yield* ChannelViewer;
      yield* service
        .deleteMessage({ channelId, messageId }, { memberId: viewer.id, deleteAny: viewer.admin })
        .pipe(
          Effect.mapError((error) =>
            error._tag == "MessageDeleteRefused"
              ? failure(
                  error.reason == "not-found" ? "not-found" : "refused",
                  error.reason == "busy"
                    ? "The message's task is still running."
                    : "This message cannot be deleted.",
                )
              : failed(error),
          ),
        );
      yield* attempt(() => {
        db.prepare(
          "DELETE FROM t3_channel_decision_routes WHERE channel_id=? AND message_id=?",
        ).run(channelId, messageId);
        db.prepare("DELETE FROM t3_channel_message_pins WHERE channel_id=? AND message_id=?").run(
          channelId,
          messageId,
        );
        db.prepare(
          "DELETE FROM t3_channel_message_reactions WHERE channel_id=? AND message_id=?",
        ).run(channelId, messageId);
      });
    }),
  });
});

export const layer = Layer.effect(OpenBotChannelsApi, make).pipe(
  Layer.provide(SecureRandom.layerWebCrypto),
);
