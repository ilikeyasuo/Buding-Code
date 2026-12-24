import {
  channelAllowsBrowser,
  channelFailure,
  ChannelRequestReturns,
  ChannelService,
  DASHBOARD_FILE,
  extractJsonObject,
  folderInside,
  MailboxStore,
  OpenBotDatabase,
  readAgentInstructionsFile,
  redactSecrets,
  saveAgentInstructionsFile,
  SidebarLayoutStore,
  StoredStateFailure,
  runRoutineCheckScript,
  userSendKey,
  workflowScheduleDueAt,
  WorkflowStore,
  type AgentProviderId,
  type AttachmentSummary,
  type ChannelMessage,
  type EmailError,
  type EmailErrorCode,
  type MessagingPostFailure,
} from "@t3tools/openbot-vendor";
import { registerSecretValue } from "@t3tools/openbot-vendor/mcp-access";
import { PluginCatalogService } from "@t3tools/openbot-vendor/plugins";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import { cliReleaseChannelOf } from "@t3tools/shared/cliRelease";
import * as DateTime from "effect/DateTime";
import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Mime from "effect/http/Mime";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

const decodeUnknownJsonOption = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));
const encodeStringArrayJson = Schema.encodeSync(Schema.fromJsonString(Schema.Array(Schema.String)));
const encodeUnknownJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const decodeFinishCheckResult = Schema.decodeUnknownEffect(FinishCheckResult);
import * as Scope from "effect/Scope";

import packageJson from "../../package.json" with { type: "json" };
import { createAttachmentId, resolveAttachmentPath } from "../attachmentStore.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as NpmRelease from "../cloud/npmRelease.ts";
import * as ServerSelfUpdate from "../cloud/selfUpdate.ts";
import * as ServiceLauncherClient from "../cloud/serviceLauncherClient.ts";
import { compareExactServiceVersions } from "../cloud/serviceProtocol.ts";
import * as ServerConfig from "../config.ts";
import * as HtmlRender from "../htmlRender/HtmlRender.ts";
import * as McpClientOAuth from "../mcp/McpClientOAuth.ts";
import * as PreviewManager from "../preview/Manager.ts";
import * as PreviewBrowser from "../preview/PreviewBrowser.ts";
import * as ServerBrowser from "../preview/ServerBrowser.ts";
import {
  BUNDLED_CLAUDE_MODEL_CATALOG,
  resolveClaudeCatalogContextWindowTokens,
} from "../provider/ClaudeModelCatalog.ts";
import { BUNDLED_MODEL_MANIFEST } from "../provider/ModelManifest.ts";
import { getModelSelectionStringOptionValue } from "@t3tools/shared/model";
import { McpServerName } from "@t3tools/contracts/agentTools";
import { ProjectId, type RuntimeRequestId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  ChatAttachmentId,
  PROVIDER_SEND_TURN_MAX_FILE_BYTES,
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
} from "@t3tools/contracts/chatAttachment";
import type { SelectProviderOptionDescriptor } from "@t3tools/contracts/model";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { isOpenBotWorkThreadId, type OpenBotAvatarHue } from "@t3tools/contracts/openbot";
import {
  OPENBOT_CHANNEL_PARALLEL_LIMIT_DEFAULT,
  OPENBOT_CHANNEL_PARALLEL_LIMIT_MAX,
  OPENBOT_CHANNEL_PARALLEL_LIMIT_MIN,
  OPENBOT_LOCAL_MEMBER_ID,
  OpenBotChannelError,
} from "@t3tools/contracts/openbotChannels";
import type {
  OpenBotContextAction,
  OpenBotContextResult,
  OpenBotContextState,
  OpenBotSideQuestionInput,
  OpenBotSideQuestionResult,
} from "@t3tools/contracts/openbotRuntime";
import type { OpenBotWorkflowGraph } from "@t3tools/contracts/openbotWorkflows";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import type { ServerSettingsError } from "@t3tools/contracts/settings";
import { ProviderRegistry } from "../provider/ProviderRegistry.ts";
import { DirectEndpoints } from "../environment/DirectEndpoints.ts";
import { ServerEnvironment } from "../environment/ServerEnvironment.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { TextGeneration } from "../textGeneration/TextGeneration.ts";
import { makeBotTables } from "./BotTables.ts";
import { makeBotDashboard } from "./BotDashboard.ts";
import { makeBotFolders } from "./BotFolders.ts";
import { makeBotSkills } from "./BotSkills.ts";
import { makeBotMessages, toChatAttachment } from "./BotMessages.ts";
import { BotMemoryStore, extractHostnamesFromText } from "./BotMemories.ts";
import { type BotBrowsingStore, createBotBrowsingStore } from "./BotMemoryReviews.ts";
import { BotRegistry } from "./BotRegistry.ts";
import { BotUsageLimits, isUsageLimitError, parseUsageLimitResetAt } from "./BotUsageLimits.ts";
import { ChannelPictures } from "./ChannelPictures.ts";
import { makeBotWorkflows, type WorkflowBuilderMessage } from "./BotWorkflows.ts";
import type { WorkflowCreditMediaBridge } from "./WorkflowServices.ts";
import { makeBotVault } from "./BotVault.ts";
import { makeBotCrm } from "./BotCrm.ts";
import { makeBotGitHub } from "./BotGitHub.ts";
import { makeGitHubMcpProxy } from "./BotGitHubMcpProxy.ts";
import { makeBotAgentTasks } from "./BotAgentTasks.ts";
import {
  createMessagingHistoryStore,
  makeBotMessaging,
  WHATSAPP_HISTORY_KEEP_MS,
  type PlatformOrchestratorPreset,
} from "./BotMessaging.ts";
import { makeBotEmail } from "./BotEmail.ts";
import { makeBotComputerUse } from "./BotComputerUse.ts";
import { makeBotExtensions } from "./BotExtensions.ts";
import { makeBotDashboardPages } from "./BotDashboardPages.ts";
import { makeBotWidgets, makePlaywrightWidgetPreviewCapture } from "./BotWidgets.ts";
import { makeBotAgentExtras } from "./BotAgentExtras.ts";
import { makeBotAskUi } from "./BotAskUi.ts";
import { createOpenBotMcpActionsHost, makeBotMcpAccess } from "./BotMcpAccess.ts";
import { makeBotClientComputer } from "./BotClientComputer.ts";
import { makeBotRoutineResults } from "./BotRoutineResults.ts";
import { makeBotLibrary } from "./BotLibrary.ts";
import { makeBotAdminPolicies, type AppendAuditInput } from "./BotAdminPolicies.ts";
import {
  BrowserEgressHost,
  makeBotBrowserProfiles,
  type BrowserEgressBridge,
  type BrowserEgressFrame,
} from "./BotBrowserProfiles.ts";
import { makeBotGoogleApps } from "./BotGoogleApps.ts";
import { makeBotFollowUps } from "./BotFollowUps.ts";
import { makeBotOutlook } from "./BotOutlook.ts";
import { makeBotArchivedThreads } from "./BotArchivedThreads.ts";
import { makeBotSpreadsheet } from "./BotSpreadsheet.ts";
import {
  isMeetRetryMessage,
  makeBotMeet,
  meetCommand,
  type BotMeetCommandInput,
  type BotMeetCommandResult,
} from "./BotMeet.ts";
import { routineCipher } from "./routineCipher.ts";
import {
  FinishCheckResult,
  finishCheckGap,
  finishCheckPrompt,
  makeBotApprovalAutomation,
  namesRoutineOnlyTool,
  type FinishCheckInput,
} from "./BotApprovalAutomation.ts";
import { makeBotQueueControls } from "./BotQueueControls.ts";
import {
  SIDE_QUESTION_CHAT_MESSAGES,
  SIDE_QUESTION_TEXT_LIMIT,
  sideQuestionPrompt,
  type SideQuestionMessage,
} from "./BotSideQuestion.ts";
import { makeBotClientBrowser } from "./BotClientBrowser.ts";
import { makeBotMobileDeviceBridge } from "./BotMobileDeviceBridge.ts";
import { makeExternalImBridge, type ExternalImBridge } from "./ExternalImBridge.ts";
import {
  AGENT_ACCESS_FILE,
  agentAccessLevel,
  LOCAL_ACCESS_SERVER_ID,
  makeAgentAccessStore,
  type AgentAccessStoreHandle,
} from "./AgentAccessStore.ts";
import {
  buildIncrementalOpenBotTurnContext,
  readPromptInstructionsFile,
  type OpenBotResponseStyle,
  type OpenBotSectionTeammates,
  type OpenBotThreadDeliveredContext,
} from "./DeveloperInstructions.ts";
import {
  handleExternalMemoryTool,
  parseMcpHttpResponse,
  type AgentMemoryMode,
  type ExternalMemoryCallResult,
  type ExternalMemoryMcpInvoker,
  type ExternalMemoryServerState,
  type ExternalMemorySource,
} from "./ExternalMemory.ts";
import { runOpenBotMigrations } from "./OpenBotMigrations.ts";
import { makeServerSafeMode, type ServerSafeModeHandle } from "./ServerSafeMode.ts";
import { makeMemoryHold, makeHostMemoryFromHostResources, type MemoryHold } from "./MemoryHold.ts";
import { makeBootRecovery, type BootRecovery } from "./BootRecovery.ts";
import {
  makeAttentionRegistry,
  askUiRequestToAttentionEntry,
  emailConfirmationToAttentionEntry,
  nearSignRequestToAttentionEntry,
  vaultRequestToAttentionEntry,
  mobileBridgeRequestToAttentionEntry,
  type AttentionRegistry,
} from "./AttentionRegistry.ts";
import {
  makeNotificationRulesStore,
  type NotificationRulesStore,
} from "./NotificationRulesStore.ts";
import { ensureSkillLoadsTable } from "./SkillLoads.ts";
import * as HostResources from "../resourceTelemetry/HostResources.ts";
import { makeBotRoutineFlows } from "./BotRoutineFlows.ts";
import { makeBotRoutineAutomation } from "./BotRoutineAutomation.ts";
import { makeBotRoutineFeed } from "./BotRoutineFeed.ts";
import { makeBotWebhooks } from "./BotWebhooks.ts";
import {
  WATCH_PROTOCOL_VERSION,
  WATCH_TICKET_AUDIENCE,
  WatchRelayError,
  WatchRelayService,
  createStoredWatchRelayKeyPair,
  importWatchRelayPrivateKey,
  type WatchRelayKey,
  type WatchRelayWanted,
  type WatchSnapshot,
  type WatchTicketClaims,
} from "./watchRelay.ts";
import { BotRoutines } from "./BotRoutines.ts";
import { ChannelRoutines } from "./ChannelRoutines.ts";
import { ChannelTurnState } from "./ChannelTurnState.ts";
import { ThreadLinks, type ThreadLink } from "./ThreadLinks.ts";
import {
  ANSWER_FRAME,
  type ChannelEvent,
  type DeliveryPort,
  idleDeliveryPort,
  makeChannelHooks,
} from "./channelHooks.ts";

export interface OpenBotDmOrchestratorHooks {
  readonly respondApproval: (input: {
    readonly threadId: ThreadId;
    readonly requestId: RuntimeRequestId;
    readonly decision: "accept" | "acceptForSession" | "decline" | "cancel";
  }) => Effect.Effect<void>;
  readonly continueTurn: (input: {
    readonly threadId: ThreadId;
    readonly text: string;
    readonly originMessageId: string;
  }) => Effect.Effect<void>;
}

export interface OpenBotActiveTurnMeta {
  readonly turnId: string;
  readonly threadId: string;
  readonly agentId: string;
  readonly requesterId: string | null;
  readonly requesterIds: readonly string[];
  readonly source: "person" | "routine" | "workflow" | "agent" | "external";
  readonly externalConnectionId?: string | null;
  readonly externalChatId?: string | null;
}

export interface OpenBotServerUpdateHooks {
  readonly selfUpdate?: ServerSelfUpdate.ServerSelfUpdate["Service"] | undefined;
  readonly npmRelease?: NpmRelease.NpmRelease["Service"] | undefined;
  readonly launcherManaged?: boolean | undefined;
}

/** OpenBot's channel layer, vendored as is, on its own database beside T3's state. */
export class OpenBotChannels extends Context.Service<
  OpenBotChannels,
  {
    readonly generateProfile: ReturnType<typeof makeChannelHooks>["generateProfile"];
    readonly workflows: Effect.Success<ReturnType<typeof makeBotWorkflows>>;
    readonly vault: Effect.Success<ReturnType<typeof makeBotVault>>;
    readonly crm: Effect.Success<ReturnType<typeof makeBotCrm>>;
    readonly github: Effect.Success<ReturnType<typeof makeBotGitHub>>;
    readonly githubMcpProxy: Effect.Success<ReturnType<typeof makeGitHubMcpProxy>>;
    readonly agentTasks: Effect.Success<ReturnType<typeof makeBotAgentTasks>>;
    readonly messaging: Effect.Success<ReturnType<typeof makeBotMessaging>>;
    readonly email: Effect.Success<ReturnType<typeof makeBotEmail>>;
    readonly computerUse: Effect.Success<ReturnType<typeof makeBotComputerUse>>;
    readonly extensions: Effect.Success<ReturnType<typeof makeBotExtensions>>;
    readonly dashboardPages: Effect.Success<ReturnType<typeof makeBotDashboardPages>>;
    readonly widgets: Effect.Success<ReturnType<typeof makeBotWidgets>>;
    readonly agentExtras: Effect.Success<ReturnType<typeof makeBotAgentExtras>>;
    readonly askUi: Effect.Success<ReturnType<typeof makeBotAskUi>>;
    readonly mcpAccess: Effect.Success<ReturnType<typeof makeBotMcpAccess>>;
    readonly clientComputer: Effect.Success<ReturnType<typeof makeBotClientComputer>>;
    readonly routineResults: Effect.Success<ReturnType<typeof makeBotRoutineResults>>;
    readonly library: Effect.Success<ReturnType<typeof makeBotLibrary>>;
    readonly adminPolicies: Effect.Success<ReturnType<typeof makeBotAdminPolicies>>;
    readonly browserProfiles: Effect.Success<ReturnType<typeof makeBotBrowserProfiles>>;
    readonly googleApps: Effect.Success<ReturnType<typeof makeBotGoogleApps>>;
    readonly approvalAutomation: Effect.Success<ReturnType<typeof makeBotApprovalAutomation>>;
    readonly queueControls: Effect.Success<ReturnType<typeof makeBotQueueControls>>;
    readonly clientBrowser: Effect.Success<ReturnType<typeof makeBotClientBrowser>>;
    readonly mobileBridge: Effect.Success<ReturnType<typeof makeBotMobileDeviceBridge>>;
    readonly followUps: Effect.Success<ReturnType<typeof makeBotFollowUps>>;
    readonly outlook: Effect.Success<ReturnType<typeof makeBotOutlook>>;
    readonly archivedThreads: Effect.Success<ReturnType<typeof makeBotArchivedThreads>>;
    readonly spreadsheet: Effect.Success<ReturnType<typeof makeBotSpreadsheet>>;
    readonly meet: Effect.Success<ReturnType<typeof makeBotMeet>>;
    readonly externalImBridge: ExternalImBridge;
    readonly agentAccess: AgentAccessStoreHandle;
    readonly safeMode: ServerSafeModeHandle;
    readonly notificationRules: NotificationRulesStore;
    readonly notificationRulesEvents: PubSub.PubSub<void>;
    readonly attentionRegistry: AttentionRegistry;
    readonly attentionEvents: PubSub.PubSub<void>;
    readonly memoryHold: MemoryHold;
    readonly bootRecovery: BootRecovery;
    readonly isSafeMode?: () => boolean;
    readonly handleMeetCommand?: (
      input: BotMeetCommandInput,
    ) => Effect.Effect<BotMeetCommandResult, OpenBotChannelError>;
    readonly askSideQuestion: (
      input: OpenBotSideQuestionInput,
    ) => Effect.Effect<OpenBotSideQuestionResult, OpenBotChannelError>;
    readonly contextAction: (
      input: OpenBotContextAction,
    ) => Effect.Effect<OpenBotContextResult, OpenBotChannelError>;
    readonly runFinishCheck: (
      agentId: string,
      input: FinishCheckInput,
    ) => Effect.Effect<{
      readonly verdict: FinishCheckResult["verdict"];
      readonly gap: string | null;
    }>;
    readonly flows: Effect.Success<ReturnType<typeof makeBotRoutineFlows>>;
    readonly webhooks: Effect.Success<ReturnType<typeof makeBotWebhooks>>;
    readonly routineAutomation: Effect.Success<ReturnType<typeof makeBotRoutineAutomation>>;
    readonly routineFeed: Effect.Success<ReturnType<typeof makeBotRoutineFeed>>;
    readonly watchRelay: WatchRelayService;
    readonly tables: Effect.Success<ReturnType<typeof makeBotTables>>;
    readonly dashboard: Effect.Success<ReturnType<typeof makeBotDashboard>>;
    readonly sidebar: SidebarLayoutStore;
    readonly sidebarChatIds: () => Set<string>;
    readonly service: ChannelService;
    readonly channelParallelLimit: (channelId: string) => number;
    readonly setChannelParallelLimit: (channelId: string, limit: number) => number;
    readonly deleteChannelParallelLimit: (channelId: string) => void;
    readonly routines: ChannelRoutines;
    readonly agentRoutines: BotRoutines;
    readonly returns: ChannelRequestReturns;
    readonly skills: Effect.Success<ReturnType<typeof makeBotSkills>>;
    readonly botMemories: BotMemoryStore;
    readonly browsingSteps: BotBrowsingStore;
    readonly reviewInterval: () => number;
    readonly folders: Effect.Success<ReturnType<typeof makeBotFolders>>;
    readonly memoriesForProject: (projectId: string) => string | null;
    readonly mailbox: MailboxStore;
    readonly sendMessage: Effect.Success<ReturnType<typeof makeBotMessages>>;
    readonly database: OpenBotDatabase;
    readonly bots: BotRegistry;
    readonly links: ThreadLinks;
    readonly clearThreadHistory: (threadId: string) => ReturnType<DeliveryPort["forgetThread"]>;
    readonly chatCleared: (botId: string, threadId: ThreadId) => Effect.Effect<void>;
    readonly retireThread: (threadId: string) => void;
    readonly limits: BotUsageLimits;
    readonly turns: ChannelTurnState;
    /** Reads settings now, for a caller that just changed them and reads its bots next. */
    readonly placeProject: (
      projectId: ProjectId,
      defaults: {
        readonly modelSelection?: ModelSelection | undefined;
        readonly runtimeMode?: RuntimeMode | undefined;
      },
    ) => Effect.Effect<void, ServerSettingsError>;
    readonly events: PubSub.PubSub<ChannelEvent>;
    /** Installs what runs deliveries; channels hold them in the mailbox until one is set. */
    readonly wakeBot: (agentId: string) => ReturnType<ChannelService["wake"]>;
    readonly runWith: (port: DeliveryPort) => void;
    readonly bindOrchestratorBotCreator: (
      creator: (
        preset: PlatformOrchestratorPreset,
      ) => Effect.Effect<{ readonly botId: string }, OpenBotChannelError>,
    ) => void;
    readonly bindCodeScreenAsk: (
      handler: (input: {
        readonly prompt: string;
        readonly windowTitle?: string | null;
        readonly attachmentDraftIds: readonly string[];
        readonly attachments?: readonly AttachmentSummary[];
      }) => Effect.Effect<
        { readonly accepted: boolean; readonly deliveryId?: string },
        OpenBotChannelError
      >,
    ) => void;
    readonly bindCodeVoice: (
      handler: (input: {
        readonly prompt: string;
        readonly shown: string;
        readonly request: string;
      }) => Effect.Effect<string, OpenBotChannelError>,
    ) => void;
    readonly bindWorkflowBuilderRunner: (
      runner:
        | ((input: {
            readonly workflowId: string;
            readonly threadId: string;
            readonly botId: string;
            readonly modelSelection: ModelSelection;
            readonly graph: OpenBotWorkflowGraph;
            readonly messages: ReadonlyArray<WorkflowBuilderMessage>;
            readonly prompt: string;
            readonly fullPrompt: string;
            readonly attachments: ReadonlyArray<AttachmentSummary>;
            readonly resetThread: boolean;
            readonly signal?: AbortSignal | undefined;
          }) => Effect.Effect<{ readonly text: string }, OpenBotChannelError>)
        | null,
    ) => void;
    readonly settleGeminiLiveChannelOps: (
      channelId: string,
      detail?: {
        readonly status?: string;
        readonly text?: string | null;
        readonly turnId?: string;
      },
    ) => void;
    readonly pendingGeminiLiveChannelOpCount: () => number;
    readonly siteMemoriesBlockForTurn: (input: {
      readonly agentId: string;
      readonly threadKey: string;
      readonly messageText?: string;
      readonly memberId?: string;
    }) => Effect.Effect<string | null>;
    readonly watchedGitHubRepositories: () => ReadonlySet<string>;
    readonly syncWatchedGitHubRepositories: () => Effect.Effect<{
      readonly synced: number;
      readonly dispatched: number;
    }>;
    readonly gatedVoiceModels: () => ReadonlyArray<{
      readonly provider: AgentProviderId;
      readonly id: string;
      readonly name: string;
      readonly hearsAudio: boolean;
    }>;
    readonly canAgentHearAudio: (agentId: string) => boolean;
    readonly bindContextCompactor: (
      compactor: (threadId: string, key: string) => Effect.Effect<void>,
    ) => void;
    readonly bindMcpBotMutator: (mutator: {
      readonly create: (input: {
        readonly name: string;
        readonly title: string;
        readonly description: string;
        readonly avatarSeed?: string | undefined;
        readonly avatarHue?: OpenBotAvatarHue | null | undefined;
        readonly workspaceOnly?: boolean | undefined;
        readonly sectionId?: string | null | undefined;
        readonly modelSelection?: ModelSelection | undefined;
      }) => Effect.Effect<ReturnType<BotRegistry["list"]>[number], OpenBotChannelError>;
      readonly update: (input: {
        readonly agentId: string;
        readonly name?: string;
        readonly title?: string;
        readonly description?: string;
        readonly model?: string;
        readonly reasoningEffort?: string | undefined;
      }) => Effect.Effect<ReturnType<BotRegistry["list"]>[number], OpenBotChannelError>;
    }) => void;
    readonly bindBotDmOrchestrator: (hooks: OpenBotDmOrchestratorHooks) => void;
    readonly botDmOrchestrator: () => OpenBotDmOrchestratorHooks | null;
    readonly bindServerUpdate: (hooks: OpenBotServerUpdateHooks) => void;
    readonly recordThreadContextUsage: (
      threadId: string,
      usage: {
        readonly usedTokens?: number | null | undefined;
        readonly windowTokens?: number | null | undefined;
        readonly promptCacheTtlMs?: number | null | undefined;
      },
    ) => void;
    readonly armCacheExpiryCompaction: (input: {
      readonly agentId: string;
      readonly threadId: string;
      readonly channelId?: string | null | undefined;
      readonly delayMs?: number | undefined;
      readonly promptCacheTtlMs?: number | null | undefined;
    }) => void;
    readonly cancelCacheExpiryCompaction: (threadId: string) => void;
    readonly recordTurnCost: (agentId: string, turnId: string, costUsd: number) => void;
    readonly markTurnStarted: (
      turnId: string,
      meta?: Omit<OpenBotActiveTurnMeta, "turnId">,
    ) => void;
    readonly markTurnFinished: (turnId: string) => void;
    readonly activeTurnMeta: (threadId: string) => OpenBotActiveTurnMeta | null;
    readonly isTurnActive: (turnId: string) => boolean;
    readonly isAgentMemoryEnabled: (agentId: string) => boolean;
    readonly isOpenBotMemoryActive: (agentId: string) => boolean;
    readonly agentMemoryChoice: (agentId: string) => AgentMemoryMode;
    readonly markPendingChannelWorkThread: (t3ThreadId: string) => void;
    readonly clearPendingChannelWorkThread: (t3ThreadId: string) => void;
    readonly isPendingChannelWorkThread: (t3ThreadId: string) => boolean;
    readonly isChannelWorkThread: (t3ThreadId: string) => boolean;
    readonly stopMcpTask: (input: {
      readonly agentId: string;
      readonly taskId: string;
    }) => Effect.Effect<void, { readonly cause: unknown }>;
    readonly agentMemorySettingsView: (agentId: string) => {
      readonly mode: AgentMemoryMode;
      readonly mcpServerId: string | null;
      readonly localHindsightUrl: string | null;
      readonly bankId: string | null;
      readonly hasApiKey: boolean;
      readonly signedIn?: boolean;
      readonly selfHosted?: boolean;
      readonly accountName?: string | null;
    };
    readonly agentExternalMemory: (agentId: string) => ExternalMemorySource | null;
    readonly setAgentMemorySetting: (
      agentId: string,
      setting: {
        readonly mode: AgentMemoryMode;
        readonly mcpServerId?: string | null;
        readonly localHindsightUrl?: string | null;
        readonly bankId?: string | null;
        readonly apiKey?: string | null;
      },
    ) => void;
    readonly callExternalMemoryTool: (input: {
      readonly tool: string;
      readonly arguments: unknown;
      readonly agentId: string;
      readonly source: ExternalMemorySource;
      readonly signal?: AbortSignal | undefined;
    }) => Effect.Effect<ExternalMemoryCallResult>;
    readonly bindExternalMemoryInvoker: (invoker: ExternalMemoryMcpInvoker | null) => void;
    readonly buildTurnContext: (input: {
      readonly threadKey: string;
      readonly agentId: string;
      readonly inChannel?: boolean;
      readonly responseStyle?: OpenBotResponseStyle;
      readonly messageText?: string;
      readonly replyToMessageId?: string | null;
      readonly memberId?: string;
    }) => Effect.Effect<ReadonlyArray<string>>;
    readonly recordMessagingPing: (input: {
      readonly connectionId: string;
      readonly chatId: string;
      readonly agentId: string;
      readonly targets: ReadonlyArray<string>;
      readonly messageId?: string | null;
    }) => void;
    readonly recordDeliveryAnswer: (input: {
      readonly agentId: string;
      readonly deliveryId: string;
      readonly turnId: string;
      readonly text: string | null;
      readonly status: string;
      readonly modelSelection?: ModelSelection | null | undefined;
      readonly startedAt?: number | null | undefined;
    }) => void;
  }
>()("t3/openbot/OpenBotChannels") {}

const AUDIO_HEARING_PROVIDERS: ReadonlySet<AgentProviderId> = new Set(["codex", "antigravity"]);

const emailPostFailure = (code: EmailErrorCode): MessagingPostFailure => {
  switch (code) {
    case "missing":
      return "gone";
    case "auth":
    case "app-password":
    case "oauth-only":
    case "network":
    case "tls":
      return "not-running";
    case "timeout":
      return "unknown";
    default:
      return "refused";
  }
};

const botIdSlug = (name: string) =>
  name
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-|-$/gu, "") || "bot";

const sanitizeMcpServerName = (raw: string): McpServerName => {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  const prefixed = /^[a-z]/.test(cleaned) ? cleaned : `peer-${cleaned || "mcp"}`;
  const trimmed = prefixed.slice(0, 48);
  return McpServerName.make(
    trimmed === "t3-code" || trimmed === "t3-code-direct"
      ? `peer-${trimmed}`.slice(0, 48)
      : trimmed,
  );
};

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const textGeneration = yield* TextGeneration;
  const serverSettings = yield* ServerSettingsService;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const random = yield* SecureRandom.SecureRandom;
  const runSync = Effect.runSyncWith(yield* Effect.context<never>());
  const runPromise = Effect.runPromiseWith(yield* Effect.context<never>());
  const runFork = Effect.runForkWith(yield* Effect.context<never>());

  const safeMode = yield* makeServerSafeMode({
    stateDir: config.stateDir,
  });
  yield* safeMode.load();

  const database = yield* Effect.acquireRelease(
    Effect.sync(() => new OpenBotDatabase(config.stateDir)),
    (opened) => Effect.sync(() => opened.close()),
  );
  yield* safeMode.guardStartup(
    database.initialize().pipe(
      Effect.andThen(
        Effect.try({
          try: () => {
            runOpenBotMigrations(database.connection);
            ensureSkillLoadsTable(database.connection);
          },
          catch: (cause) =>
            new OpenBotChannelError({
              reason: "failed",
              message: `OpenBot database migrations failed: ${String(cause)}`,
            }),
        }),
      ),
    ),
    { stage: "database-migrations" },
  );
  const mailbox = new MailboxStore(database);
  const events = yield* PubSub.unbounded<ChannelEvent>();
  const notificationRulesEvents = yield* PubSub.unbounded<void>();
  const attentionEvents = yield* PubSub.unbounded<void>();
  const notificationRules = yield* makeNotificationRulesStore({
    stateDir: config.stateDir,
  });
  yield* safeMode.guardStartup(notificationRules.load(), { stage: "notification-rules" });
  notificationRules.subscribe(() => {
    runSync(PubSub.publish(notificationRulesEvents, undefined));
  });
  // Bots read their model and permissions from their projects' settings, synchronously, as
  // channels ask for them; this snapshot follows the settings so a change applies at once.
  const settingsChanges = yield* serverSettings.subscribeChanges;
  let settings = yield* serverSettings.getSettings;
  yield* settingsChanges.pipe(
    Stream.runForEach((next) =>
      Effect.sync(() => {
        settings = next;
      }).pipe(Effect.andThen(PubSub.publish(events, { type: "bots" }))),
    ),
    Effect.forkScoped,
  );
  // A bot whose project names no model runs on a ready provider's default, so it follows them too.
  const providerRegistry = yield* ProviderRegistry;
  let providers = yield* providerRegistry.getProviders;
  let botsHandleForPolicies: BotRegistry | null = null;
  const adminPolicies = yield* makeBotAdminPolicies({
    stateDir: config.stateDir,
    changed: () => runSync(PubSub.publish(events, { type: "adminPolicies" })),
    listAgentIds: () => [
      "code",
      ...(botsHandleForPolicies ? botsHandleForPolicies.all().map((bot) => bot.id) : []),
    ],
  });
  const bots = new BotRegistry(
    database.connection,
    () => settings,
    () => providers,
    () => adminPolicies.effectiveAgentTaskLimit(),
  );
  botsHandleForPolicies = bots;

  const links = new ThreadLinks(database.connection);
  const limits = new BotUsageLimits(
    () => runSync(Clock.currentTimeMillis),
    database.connection,
    bots,
  );
  const turns = new ChannelTurnState();
  yield* providerRegistry.streamChanges.pipe(
    Stream.runForEach((next) =>
      Effect.sync(() => {
        const previousById = new Map(providers.map((item) => [item.instanceId, item] as const));
        for (const item of next) {
          const prev = previousById.get(item.instanceId);
          if (!prev) continue;
          const authChanged =
            prev.auth.status !== item.auth.status || prev.auth.type !== item.auth.type;
          if (authChanged && item.auth.status === "authenticated") {
            limits.credentialChanged(item.instanceId);
            limits.accountReset(item.instanceId);
          }
        }
        providers = next;
      }).pipe(Effect.andThen(PubSub.publish(events, { type: "bots" }))),
    ),
    Effect.forkScoped,
  );
  const auditAdmin = (entry: AppendAuditInput) =>
    adminPolicies.appendAudit(entry).pipe(Effect.asVoid, Effect.ignore);
  const agentAccess = yield* makeAgentAccessStore({
    filePath: path.join(config.stateDir, AGENT_ACCESS_FILE),
    audit: (serverId, _before, after, actor) =>
      auditAdmin({
        actor: actor ?? "owner",
        action: "agent_access.update",
        target: `server:${serverId}`,
        summary: `Updated agent access rules (revision ${after.revision})`,
        outcome: "succeeded",
      }),
  });
  yield* agentAccess.load();
  let delivery = idleDeliveryPort;
  let channelService!: ChannelService;
  const logError = (message: string, error: unknown) => runSync(Effect.logError(message, error));
  const botMemories = new BotMemoryStore(
    database,
    (botId) => runSync(PubSub.publish(events, { type: "botMemories", botId })),
    logError,
    () => adminPolicies.policies().browsingMemoryEnabled,
    () => adminPolicies.effectiveAgentMemoryLimit(),
  );
  const browsingSteps = createBotBrowsingStore(
    database.connection,
    () => adminPolicies.policies().browsingMemoryEnabled,
  );
  const readDeletedMessageIdsForBot = (botId: string, threadId?: string): ReadonlySet<string> => {
    const dbConn = database.connection;
    const hasMarksTable = dbConn
      .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='t3_bot_message_marks'")
      .get();
    if (!hasMarksTable) return new Set();
    const hasDeletedCol = dbConn
      .prepare("SELECT 1 FROM pragma_table_info('t3_bot_message_marks') WHERE name='deleted_at'")
      .get();
    if (!hasDeletedCol) return new Set();
    const rows =
      threadId !== undefined
        ? dbConn
            .prepare(
              "SELECT message_id FROM t3_bot_message_marks WHERE bot_id=? AND thread_id=? AND deleted_at IS NOT NULL",
            )
            .all(botId, threadId)
        : dbConn
            .prepare(
              "SELECT message_id FROM t3_bot_message_marks WHERE bot_id=? AND deleted_at IS NOT NULL",
            )
            .all(botId);
    return new Set(rows.map((row) => String(row.message_id)));
  };
  const routines = new ChannelRoutines(database, {
    service: () => channelService,
    usageLimited: (channelId) => {
      const lead = channelService.store.get(channelId).leadAgentId;
      const bot = lead === null ? undefined : bots.profile(lead);
      return bot !== undefined && limits.limited(bot);
    },
    changed: (channelId) => runSync(PubSub.publish(events, { type: "routines", channelId })),
    logError,
    randomUuid: () => runSync(random.uuidV4()),
    timezone: adminPolicies.effectiveTimezone,
  });

  const parallelLimitDb = database.connection;
  const clampParallelLimit = (value: number): number => {
    if (!Number.isFinite(value)) return OPENBOT_CHANNEL_PARALLEL_LIMIT_DEFAULT;
    return Math.min(
      OPENBOT_CHANNEL_PARALLEL_LIMIT_MAX,
      Math.max(OPENBOT_CHANNEL_PARALLEL_LIMIT_MIN, Math.round(value)),
    );
  };
  const parallelLimits = new Map<string, number>();
  for (const row of parallelLimitDb
    .prepare("SELECT channel_id, parallel_limit FROM t3_channel_parallel_config")
    .all()) {
    parallelLimits.set(String(row.channel_id), clampParallelLimit(Number(row.parallel_limit)));
  }
  const channelParallelLimit = (channelId: string): number =>
    parallelLimits.get(channelId) ?? OPENBOT_CHANNEL_PARALLEL_LIMIT_DEFAULT;
  const setChannelParallelLimit = (channelId: string, limit: number): number => {
    const normalized = clampParallelLimit(limit);
    parallelLimits.set(channelId, normalized);
    parallelLimitDb
      .prepare(
        "INSERT OR REPLACE INTO t3_channel_parallel_config(channel_id, parallel_limit) VALUES(?, ?)",
      )
      .run(channelId, normalized);
    return normalized;
  };
  const deleteChannelParallelLimit = (channelId: string): void => {
    parallelLimits.delete(channelId);
    parallelLimitDb
      .prepare("DELETE FROM t3_channel_parallel_config WHERE channel_id=?")
      .run(channelId);
  };

  const hooks = makeChannelHooks({
    bots,
    limits,
    turns,
    textGeneration,
    cwd: config.stateDir,
    delivery: () => delivery,
    routines: routines.toolPort,
    skipAtLimit: (task) => routines.skipAtLimit(task.channelId, task.requestMessageId),
    quietRoutineRequest: (requestMessageId) => routines.quietRun(requestMessageId),
    channelParallelLimit,
    agentAccess,
    safeMode,
    emit: (event) => {
      runSync(PubSub.publish(events, event));
      if (event.type === "changed") {
        settleGeminiLiveChannelOps(event.channelId);
      }
    },
    logError,
  });
  let clearBotDeliveredContexts: ((botId: string) => void) | null = null;
  let meetHandle: Effect.Success<ReturnType<typeof makeBotMeet>> | null = null;
  const pluginCatalogOriginOpt = yield* Config.option(Config.String("OPENBOT_CENTRAL_URL")).pipe(
    Effect.orElseSucceed(() => Option.none()),
  );
  const pluginCatalogRelayOpt = yield* Config.option(Config.String("OPENBOT_RELAY_URL")).pipe(
    Effect.orElseSucceed(() => Option.none()),
  );
  const pluginCatalogOrigin = (
    Option.getOrUndefined(pluginCatalogOriginOpt)?.trim() ||
    Option.getOrUndefined(pluginCatalogRelayOpt)?.trim() ||
    "https://api.openbot.run"
  ).replace(/\/+$/u, "");
  const pluginCatalogService = new PluginCatalogService({
    bundled: [],
    resolveApiUrl: (catalogPath) => `${pluginCatalogOrigin}${catalogPath}`,
  });
  const skills = yield* makeBotSkills(
    path.join(config.stateDir, "openbot-local-skills"),
    database,
    bots,
    () => settings.openbotSkillLearning,
    hooks,
    (threadId, projectId) => delivery.reviewChat(threadId, projectId),
    (botId) => PubSub.publish(events, { type: "botMessages", botId }).pipe(Effect.asVoid),
    {
      refreshAgentRuntime: (botId) =>
        Effect.sync(() => {
          clearBotDeliveredContexts?.(botId);
          runSync(PubSub.publish(events, { type: "bots" }));
        }),
      pluginCatalog: () => pluginCatalogService.load(),
    },
  );
  const images = new ChannelPictures(
    config.attachmentsDir,
    path.join(config.stateDir, "openbot-channel-images"),
  );
  const service = yield* Effect.acquireRelease(
    Effect.sync(() => {
      const created = new ChannelService(database, mailbox, images, hooks);
      const rawCommand = created.command;
      (created as { command: ChannelService["command"] }).command = (
        command,
        actor,
        beforeApply,
      ) => {
        if (
          command.type === "send" &&
          meetHandle &&
          meetCommand({
            text: command.text,
            attachmentDraftIds: command.attachmentDraftIds,
            replyToMessageId: command.replyToMessageId,
          }) &&
          created.store.exists(command.channelId)
        ) {
          const channel = created.store.get(command.channelId);
          const targetAgentId =
            command.recipientAgentId ?? channel.leadAgentId ?? channel.members[0]?.agentId ?? null;
          if (targetAgentId && bots.get(targetAgentId)) {
            return meetHandle
              .handleCommand({
                agentId: targetAgentId,
                text: command.text,
                attachmentDraftIds: command.attachmentDraftIds,
                replyToMessageId: command.replyToMessageId,
                senderId: actor.id,
              })
              .pipe(
                Effect.mapError((error) => channelFailure(error)),
                Effect.flatMap((result) =>
                  result.handled
                    ? Effect.sync(() => {
                        runSync(PubSub.publish(events, { type: "meet" }));
                        return created.store.get(command.channelId);
                      })
                    : rawCommand(command, actor, beforeApply),
                ),
              );
          }
        }
        return rawCommand(command, actor, beforeApply);
      };
      channelService = created;
      return channelService;
    }),
    (channels) => channels.stop().pipe(Effect.ignore),
  );
  const fullAccessAllowed = () => {
    const ceiling = serverSettings.managedPolicy?.limits?.maxRuntimeMode;
    return ceiling == null || ceiling == "full-access";
  };
  const dashboard = yield* makeBotDashboard(
    path.join(config.stateDir, DASHBOARD_FILE),
    bots,
    () => !safeMode.isActive() && fullAccessAllowed(),
    () => runSync(PubSub.publish(events, { type: "dashboard" })),
    config.cwd,
    { safeModeActive: () => safeMode.isActive() },
  );
  const sidebar = new SidebarLayoutStore(path.join(config.stateDir, "openbot-sidebar-layout.json"));
  yield* sidebar.initialize();
  const sidebarChatIds = () =>
    new Set([...service.store.ids(), ...bots.all().map((bot) => bot.id)]);
  sidebar.on("changed", () => runSync(PubSub.publish(events, { type: "sidebarLayout" })));
  const openThreads = new Map<string, boolean>();
  const refreshReturnTaskStates = Effect.fn("OpenBotChannels.refreshReturnTaskStates")(function* (
    channelId: string,
  ) {
    if (!service.store.exists(channelId)) return;
    const taskIds = new Set<string>();
    for (const task of service.store.tasks(channelId)) {
      if (task.parentTaskId !== null) continue;
      for (const messageId of new Set([task.requestMessageId, ...task.sourceMessageIds])) {
        const message = service.store.message(channelId, messageId);
        const senderTaskId =
          message && "senderTaskId" in message && typeof message.senderTaskId === "string"
            ? message.senderTaskId
            : "";
        if (senderTaskId.length > 0) taskIds.add(senderTaskId);
      }
    }
    for (const taskId of taskIds) {
      const open = yield* delivery.threadOpen(taskId);
      openThreads.set(taskId, open);
      if (openThreads.size > 512) {
        const oldest = openThreads.keys().next().value;
        if (oldest !== undefined) openThreads.delete(oldest);
      }
    }
  });
  const returns = new ChannelRequestReturns(service, mailbox, {
    agentExists: (agentId) => bots.has(agentId),
    taskOpen: (taskId) => {
      if (taskId.length === 0) return false;
      const known = openThreads.get(taskId);
      if (known !== undefined) return known;
      return !isOpenBotWorkThreadId(taskId) || links.byT3Thread(taskId) !== undefined;
    },
    delivered: (recipientAgentId) => Effect.sync(() => delivery.schedule(recipientAgentId)),
    error: (error) => logError("Channel request return failed.", error),
  });
  returns.restore();

  const folders = yield* makeBotFolders(config.stateDir, bots, (id) =>
    service.store.memberFolders(id),
  );
  mailbox.channelSourceUploads = Effect.fn("OpenBotChannels.channelSourceUploads")(
    function* (sourcePaths, ctx) {
      const allowedRoots: string[] = [];
      let baseDir: string | null = null;
      if (ctx.sender?.kind === "agent") {
        const senderBot = bots.get(ctx.sender.agentId);
        if (senderBot?.workspacePath) {
          const workspaceReal = yield* fs
            .realPath(senderBot.workspacePath)
            .pipe(Effect.orElseSucceed(() => null));
          if (workspaceReal !== null) {
            baseDir = workspaceReal;
            allowedRoots.push(workspaceReal);
          }
        }
        if (senderBot) {
          const grants = yield* folders
            .forProject(senderBot.projectId)
            .pipe(Effect.orElseSucceed(() => undefined));
          for (const grant of grants ?? []) allowedRoots.push(grant.path);
        }
      }
      const attachmentsReal = yield* fs
        .realPath(config.attachmentsDir)
        .pipe(Effect.orElseSucceed(() => null));
      if (attachmentsReal !== null) allowedRoots.push(attachmentsReal);
      if (folders.sharedRoot) allowedRoots.push(folders.sharedRoot);
      const copied: Array<AttachmentSummary & { path: string }> = [];
      return yield* Effect.gen(function* () {
        for (const source of sourcePaths) {
          const candidate = baseDir !== null ? path.resolve(baseDir, source) : path.resolve(source);
          const file = yield* fs
            .realPath(candidate)
            .pipe(Effect.mapError((cause) => new StoredStateFailure({ cause })));
          if (!allowedRoots.some((root) => folderInside(root, file))) {
            return yield* new StoredStateFailure({
              cause: new Error("Share files inside your workspace."),
            });
          }
          const info = yield* fs
            .stat(file)
            .pipe(Effect.mapError((cause) => new StoredStateFailure({ cause })));
          const mimeType = Option.getOrElse(Mime.getType(file), () => "application/octet-stream");
          const image = mimeType.startsWith("image/");
          if (
            info.type !== "File" ||
            info.size >
              (image ? PROVIDER_SEND_TURN_MAX_IMAGE_BYTES : PROVIDER_SEND_TURN_MAX_FILE_BYTES)
          ) {
            return yield* new StoredStateFailure({
              cause: new Error("Only regular files within the attachment size limit can be sent."),
            });
          }
          const id = createAttachmentId(ctx.channelId);
          if (!id) {
            return yield* new StoredStateFailure({
              cause: new Error("Invalid channel identifier."),
            });
          }
          const attachment = {
            type: image ? ("image" as const) : ("file" as const),
            id: ChatAttachmentId.make(id),
            name: path.basename(file),
            mimeType,
            sizeBytes: Number(info.size),
          };
          const target = resolveAttachmentPath({
            attachmentsDir: config.attachmentsDir,
            attachment,
          });
          if (!target) {
            return yield* new StoredStateFailure({ cause: new Error("Invalid attachment name.") });
          }
          yield* fs
            .makeDirectory(config.attachmentsDir, { recursive: true })
            .pipe(Effect.mapError((cause) => new StoredStateFailure({ cause })));
          yield* fs
            .copyFile(file, target)
            .pipe(Effect.mapError((cause) => new StoredStateFailure({ cause })));
          copied.push({
            id,
            name: attachment.name,
            size: attachment.sizeBytes,
            mimeType,
            path: target,
            kind: attachment.type,
            previewKind: image
              ? "image"
              : mimeType === "application/pdf"
                ? "pdf"
                : mimeType.startsWith("text/")
                  ? "text"
                  : "none",
            previewUrl: null,
          });
        }
        return copied;
      }).pipe(
        Effect.onError(() =>
          Effect.forEach(
            copied,
            (item) => fs.remove(item.path, { force: true }).pipe(Effect.ignore),
            {
              discard: true,
            },
          ),
        ),
      );
    },
  );
  const scope = yield* Scope.Scope;
  const canCheck = (id: string) => {
    if (safeMode.isActive()) return false;
    const bot = bots.profile(id);
    return fullAccessAllowed() && bot?.runtimeMode == "full-access" && !!bot.workspacePath;
  };
  const agentRoutines = new BotRoutines(database, {
    messagesChanged: (botId) => runSync(PubSub.publish(events, { type: "botMessages", botId })),
    waitChats: (agentId, routineId, runIn) => {
      const bot = bots.get(agentId);
      return bot
        ? delivery
            .routineChats(bot.projectId, routineId, runIn)
            .pipe(Effect.mapError((error) => error.reason))
        : Effect.fail("Unknown bot.");
    },
    canCheck,
    startCheck: (check) =>
      Effect.forkIn(check.pipe(Effect.andThen(Effect.suspend(() => flows.sweep()))), scope).pipe(
        Effect.asVoid,
      ),
    check: Effect.fn("OpenBot.runRoutineCheck")(function* (run, checkScript) {
      const bot = bots.get(run.agentId);
      if (!bot || !canCheck(bot.id)) return false;
      const workspace = yield* folders.directory(bot.workspacePath);
      if (!workspace || !(yield* folders.available(path.join(workspace, "scripts")))) return false;
      const grants = yield* folders.forProject(bot.projectId);
      const current = bots.get(bot.id);
      if (
        !canCheck(bot.id) ||
        current?.workspacePath != bot.workspacePath ||
        current.access != bot.access
      )
        return false;
      const result = yield* runRoutineCheckScript({
        agent: {
          id: bot.id,
          workspacePath: workspace,
          ...(current.access == "workspace" || current.excludedFolders?.length
            ? { access: "workspace" as const }
            : {}),
          ...(grants ? { additionalFolders: grants.map((folder) => folder.path) } : {}),
          ...(current.excludedFolders ? { excludedFolders: [...current.excludedFolders] } : {}),
        },
        sharedRoot: folders.sharedRoot,
        checkScript,
        routineId: run.routineId,
        scheduledFor: run.scheduledFor,
      });
      return result == "skip";
    }),
    mailbox,
    known: (id) => bots.get(id) != null,
    schedule: (id) => delivery.schedule(id),
    stopDelivery: (botId, deliveryId) => flows.stopDelivery(botId, deliveryId).pipe(Effect.ignore),
    onProviderFailureWarning: (botId, run, message) => {
      runSync(
        Effect.logWarning(message, {
          botId,
          routineId: run.routineId,
          runId: run.id,
        }),
      );
      runSync(PubSub.publish(events, { type: "botMessages", botId }));
    },
    limited: (id) => {
      const bot = bots.profile(id);
      return bot != null && limits.limited(bot);
    },
    changed: (botId) => runSync(PubSub.publish(events, { type: "botRoutines", botId })),
  });
  /** Sets what the bot runs on: its project's model and permission overrides. */
  const placeProject = Effect.fn("OpenBotChannels.placeProject")(function* (
    projectId: ProjectId,
    defaults: {
      readonly modelSelection?: ModelSelection | undefined;
      readonly runtimeMode?: RuntimeMode | undefined;
    },
  ) {
    if (defaults.modelSelection === undefined && defaults.runtimeMode === undefined) return;
    const current = yield* serverSettings.getSettings;
    settings = yield* serverSettings.updateSettings({
      // A patch replaces the project's whole override set, so keep what is there.
      projectSettingsOverrides: {
        [projectId]: {
          ...current.projectSettingsOverrides[projectId],
          ...(defaults.modelSelection === undefined
            ? {}
            : { defaultModelSelection: defaults.modelSelection }),
          ...(defaults.runtimeMode === undefined
            ? {}
            : { defaultRuntimeMode: defaults.runtimeMode }),
        },
      },
    });
  });

  const flows = yield* makeBotRoutineFlows(
    database,
    agentRoutines,
    mailbox,
    bots,
    () => delivery,
    (botIds) => runSync(PubSub.publish(events, { type: "routineFlows", botIds })),
  );
  const workflowChanged = (workflowId: string | null) =>
    runSync(PubSub.publish(events, { type: "workflow", workflowId }));
  const github = yield* makeBotGitHub(config.stateDir, () =>
    runSync(PubSub.publish(events, { type: "github" })),
  );
  const directEndpointsOpt = yield* Effect.serviceOption(DirectEndpoints);
  const serverEnvironmentOpt = yield* Effect.serviceOption(ServerEnvironment);
  let mcpAccessHandle: Effect.Success<ReturnType<typeof makeBotMcpAccess>> | null = null;
  const resolveLiveOrigin = Effect.fn("OpenBot.resolveLiveOrigin")(function* (
    preferLoopbackLocalhost: boolean,
  ) {
    const envOpenBotOrigin = yield* Config.option(Config.String("OPENBOT_PUBLIC_ORIGIN")).pipe(
      Effect.orElseSucceed(() => Option.none<string>()),
    );
    const envT3PublicUrl = yield* Config.option(Config.String("T3_PUBLIC_URL")).pipe(
      Effect.orElseSucceed(() => Option.none<string>()),
    );
    const configured = (
      mcpAccessHandle?.snapshot().publicOrigin?.trim() ||
      Option.getOrElse(envOpenBotOrigin, () => "").trim() ||
      Option.getOrElse(envT3PublicUrl, () => "").trim()
    ).replace(/\/+$/u, "");
    if (configured.length > 0) return configured;
    if (Option.isSome(directEndpointsOpt)) {
      const endpoints = yield* directEndpointsOpt.value
        .resolveAvailable()
        .pipe(Effect.orElseSucceed(() => []));
      const preferred =
        endpoints.find((ep) => ep.kind === "tailnet" && ep.httpBaseUrl.startsWith("https://")) ??
        endpoints.find((ep) => ep.kind === "tailnet") ??
        endpoints.find((ep) => ep.httpBaseUrl.startsWith("https://")) ??
        endpoints[0];
      if (preferred?.httpBaseUrl) {
        return preferred.httpBaseUrl.replace(/\/+$/u, "");
      }
    }
    const rawHost = config.host?.trim();
    const fallbackHost = preferLoopbackLocalhost ? "localhost" : "127.0.0.1";
    const host =
      !rawHost || rawHost === "0.0.0.0" || rawHost === "::"
        ? fallbackHost
        : rawHost.includes(":") && !rawHost.startsWith("[")
          ? `[${rawHost}]`
          : rawHost;
    return `http://${host}:${config.port}`;
  });
  const emailServerId = Option.isSome(serverEnvironmentOpt)
    ? yield* serverEnvironmentOpt.value.getEnvironmentId
    : LOCAL_ACCESS_SERVER_ID;
  const initialEmailWebOrigin = yield* resolveLiveOrigin(false);
  let externalImBridgeHandle: ExternalImBridge | null = null;
  let googleAppsHandle: Effect.Success<ReturnType<typeof makeBotGoogleApps>> | null = null;
  let followUpsHandle: Effect.Success<ReturnType<typeof makeBotFollowUps>> | null = null;
  let emailHandle: Effect.Success<ReturnType<typeof makeBotEmail>> | null = null;
  const email = yield* makeBotEmail(
    config.stateDir,
    () => {
      runSync(PubSub.publish(events, { type: "email" }));
      runSync(PubSub.publish(attentionEvents, undefined));
    },
    {
      serverId: emailServerId,
      webOrigin: () =>
        mcpAccessHandle?.snapshot().publicOrigin?.trim().replace(/\/+$/u, "") ||
        initialEmailWebOrigin,
      agentIds: () => ["code", ...bots.all().map((bot) => bot.id)],
      resolveAgentWorkspace: (agentId) => {
        const bot = bots.get(agentId);
        return bot ? bot.workspacePath : null;
      },
      gmailTokens: (agentId) =>
        googleAppsHandle ? googleAppsHandle.gmailTokensForAgent(agentId) : Effect.succeed([]),
      onMailboxRemoved: (accountId) => {
        followUpsHandle?.onMailboxRemoved(accountId);
      },
      onSendConfirmationCreated: (confirmation) =>
        externalImBridgeHandle && confirmation.agentId
          ? externalImBridgeHandle
              .surfaceApproval({
                kind: "email",
                requestId: confirmation.id,
                agentId: confirmation.agentId,
                title: `Send email: ${confirmation.subject || "(no subject)"}`,
                message: `To: ${confirmation.to.join(", ")}\n\n${confirmation.body.slice(0, 500)}`,
                approveLabel: "Send",
                declineLabel: "Cancel",
                danger: true,
                resolve: (decision) =>
                  emailHandle
                    ? emailHandle
                        .action({
                          _tag: "respondSendConfirmation",
                          confirmationId: confirmation.id,
                          decision: decision === "accept" ? "send" : "cancel",
                        })
                        .pipe(Effect.asVoid, Effect.ignore)
                    : Effect.void,
              })
              .pipe(Effect.asVoid)
          : Effect.void,
      onSendConfirmationResolved: (confirmation, decision) =>
        externalImBridgeHandle
          ? externalImBridgeHandle.markApprovalResolvedExternally(
              "email",
              confirmation.id,
              decision === "cancel" ? "❌ Cancelled in app" : "✅ Sent in app",
            )
          : Effect.void,
    },
  );
  emailHandle = email;
  let workflowsHandle: Effect.Success<ReturnType<typeof makeBotWorkflows>> | null = null;
  let orchestratorBotCreator:
    | ((
        preset: PlatformOrchestratorPreset,
      ) => Effect.Effect<{ readonly botId: string }, OpenBotChannelError>)
    | null = null;
  const messagingHistoryStore = createMessagingHistoryStore(database);
  let messagingHandle: Effect.Success<ReturnType<typeof makeBotMessaging>> | null = null;
  const messaging = yield* makeBotMessaging(config.stateDir, {
    database,
    historyStore: messagingHistoryStore,
    changed: () => runSync(PubSub.publish(events, { type: "messaging" })),
    isAgentExternalMessagingAllowed: (agentId) =>
      adminPolicies.agentOverrides(agentId).allowExternalMessaging !== false,
    resolveLocale: () => adminPolicies.snapshot().policies.defaultLocale ?? "system",
    onAudit: auditAdmin,
    prepareImportedAttachments: (existing, attachments) =>
      mailbox.prepareImportedAttachments(existing, attachments).pipe(
        Effect.mapError(
          (error) =>
            new OpenBotChannelError({
              reason: "failed",
              message: `Could not import external attachments: ${String(error.cause)}`,
            }),
        ),
      ),
    onSlackMention: (mention) =>
      safeMode.isActive()
        ? Effect.succeed("none" as const)
        : workflowsHandle
          ? workflowsHandle.runtime
              .receiveSlack(mention)
              .pipe(Effect.orElseSucceed(() => "none" as const))
          : Effect.succeed("none" as const),
    onTelegramMention: (mention) =>
      safeMode.isActive()
        ? Effect.succeed("none" as const)
        : workflowsHandle
          ? workflowsHandle.runtime
              .receiveTelegram(mention)
              .pipe(Effect.orElseSucceed(() => "none" as const))
          : Effect.succeed("none" as const),
    onDiscordMention: (mention) =>
      safeMode.isActive()
        ? Effect.succeed("none" as const)
        : workflowsHandle
          ? workflowsHandle.runtime
              .receiveDiscord(mention)
              .pipe(Effect.orElseSucceed(() => "none" as const))
          : Effect.succeed("none" as const),
    onInboundMessage: Effect.fn("OpenBot.messagingInbound")(function* (msg) {
      if (safeMode.isActive()) return;
      const authorId = msg.senderId ?? msg.senderName;
      if (externalImBridgeHandle) {
        const approvalCheck = yield* externalImBridgeHandle
          .interceptApprovalReply({
            connectionId: msg.connectionId,
            chatId: msg.chatId,
            authorId,
            text: msg.text,
            attachmentsCount: msg.attachmentDraftIds?.length ?? 0,
          })
          .pipe(Effect.orElseSucceed(() => ({ handled: false })));
        if (approvalCheck.handled) return;
        const cancelCheck = yield* externalImBridgeHandle
          .interceptCancelMessage({
            connectionId: msg.connectionId,
            chatId: msg.chatId,
            authorId,
            text: msg.text,
            attachmentsCount: msg.attachmentDraftIds?.length ?? 0,
            mentioned: true,
          })
          .pipe(Effect.orElseSucceed(() => ({ cancelled: false })));
        if (cancelCheck.cancelled) return;
      }
      if (workflowsHandle) {
        const wfOutcome = yield* workflowsHandle
          .receiveMessage({
            connectionId: msg.connectionId,
            platform: msg.platform,
            chatId: msg.chatId,
            channelId: msg.channelId,
            senderName: msg.senderName,
            senderId: msg.senderId ?? null,
            text: msg.text,
            messageId: msg.replyToMessageId ?? null,
          })
          .pipe(Effect.orElseSucceed(() => "none" as const));
        if (wfOutcome === "started" || wfOutcome === "queued") {
          return;
        }
      }
      if (
        meetHandle &&
        msg.botId &&
        bots.get(msg.botId) &&
        meetCommand({ text: msg.text, attachmentDraftIds: msg.attachmentDraftIds })
      ) {
        const meetResult = yield* meetHandle
          .handleCommand({
            agentId: msg.botId,
            text: msg.text,
            attachmentDraftIds: msg.attachmentDraftIds,
            senderId: authorId,
          })
          .pipe(
            Effect.catch((error) =>
              Effect.succeed({ handled: true as const, message: error.message }),
            ),
          );
        if (meetResult.handled) {
          runSync(PubSub.publish(events, { type: "meet" }));
          if (meetResult.message && messagingHandle) {
            yield* messagingHandle
              .forwardReplyToExternal(`bot:${msg.botId}`, meetResult.message, {
                agentId: msg.botId,
              })
              .pipe(Effect.ignore);
          }
          return;
        }
      }
      const promptText = msg.formattedPrompt ?? `[${msg.platform}:${msg.senderName}] ${msg.text}`;
      const attachmentDraftIds = [...(msg.attachmentDraftIds ?? [])];
      if (msg.channelId && service.store.exists(msg.channelId)) {
        const opId = yield* random.uuidV4();
        yield* service
          .command(
            {
              type: "send",
              operationId: opId,
              channelId: msg.channelId,
              text: promptText,
              recipientAgentId: msg.botId,
              replyToMessageId: null,
              attachmentDraftIds,
            },
            { id: `external:${msg.platform}:${msg.senderName}`, name: msg.senderName },
          )
          .pipe(Effect.ignore);
      } else if (msg.botId && bots.get(msg.botId)) {
        const targetBotId = msg.botId;
        let queuedEntryId: string | null = null;
        if (externalImBridgeHandle) {
          const admission = yield* externalImBridgeHandle
            .admitExternalMessage({
              connectionId: msg.connectionId,
              chatId: msg.chatId,
              bindingKey: `bot:${targetBotId}`,
              agentId: targetBotId,
              authorId,
              authorName: msg.senderName,
              platformMessageId: msg.replyToMessageId ?? "",
              text: promptText,
            })
            .pipe(
              Effect.orElseSucceed(() => ({
                status: "queued" as const,
                entryId: "",
                waiting: false,
              })),
            );
          if (admission.status === "busy") {
            return;
          }
          if (admission.status === "merged") {
            if (admission.deliveryId) {
              const queuedCtx = mailbox.getDelivery(admission.deliveryId);
              if (queuedCtx && queuedCtx.delivery.status === "queued") {
                const updated = yield* Effect.gen(function* () {
                  const row = database.connection
                    .prepare(
                      "SELECT delivery_json FROM t3_mailbox_deliveries WHERE delivery_id = ?",
                    )
                    .get(admission.deliveryId!) as { delivery_json?: string } | undefined;
                  if (!row?.delivery_json) return false;
                  const parsedOpt = decodeUnknownJsonOption(row.delivery_json);
                  if (Option.isNone(parsedOpt)) return false;
                  const parsed = parsedOpt.value as {
                    context?: { delivery?: { text?: string } };
                  };
                  if (!parsed?.context?.delivery) return false;
                  parsed.context.delivery.text = admission.mergedText;
                  const encoded = yield* encodeUnknownJson(parsed);
                  database.connection
                    .prepare(
                      "UPDATE t3_mailbox_deliveries SET delivery_json = ? WHERE delivery_id = ?",
                    )
                    .run(encoded, admission.deliveryId!);
                  return true;
                }).pipe(Effect.orElseSucceed(() => false));
                if (updated) {
                  return;
                }
              }
              externalImBridgeHandle.markQueuedDeliveryFinished(admission.deliveryId);
            } else {
              return;
            }
          } else if (admission.entryId) {
            queuedEntryId = admission.entryId;
          }
        }
        yield* mailbox
          .enqueue({
            sender: { kind: "user" },
            recipientAgentIds: [targetBotId],
            text: promptText,
            draftIds: attachmentDraftIds,
            replyToMessageId: null,
          })
          .pipe(
            Effect.tap((receipt) =>
              Effect.sync(() => {
                const deliveryId = receipt.deliveries[0]?.id;
                if (queuedEntryId && deliveryId) {
                  externalImBridgeHandle?.bindQueuedDelivery(queuedEntryId, deliveryId);
                }
                delivery.schedule(targetBotId);
              }),
            ),
            Effect.ignore,
          );
      }
    }),
    createOrchestratorBot: Effect.fn("OpenBot.createOrchestratorBot")(function* (preset) {
      if (orchestratorBotCreator) {
        return yield* orchestratorBotCreator(preset);
      }
      const maxAgents = adminPolicies.policies().maxAgents;
      if (maxAgents !== null && bots.all().length >= maxAgents) {
        return yield* new OpenBotChannelError({
          reason: "refused",
          message: `Agent limit reached (max ${maxAgents} agents allowed by host policy).`,
        });
      }
      const base = `bot-${botIdSlug(preset.name)}`;
      let botId = base;
      for (let suffix = 2; bots.has(botId); suffix += 1) {
        botId = `${base}-${suffix}`;
      }
      const projectId = ProjectId.make(`openbot:${yield* random.uuidV4()}`);
      const workspacePath = path.join(config.stateDir, "bots", botId);
      bots.upsert({
        id: botId,
        name: preset.name,
        title: preset.title,
        avatarUrl: null,
        avatarHue: null,
        projectId,
        workspacePath,
        backupModels: null,
        taskLimit: null,
        busyMessageMode: null,
      });
      for (const memory of preset.memories) {
        const trimmed = memory.trim();
        if (trimmed.length > 0) {
          botMemories.createWithInclusion(botId, trimmed, "essential");
        }
      }
      yield* PubSub.publish(events, { type: "bots" });
      yield* PubSub.publish(events, { type: "botMemories", botId });
      yield* auditAdmin({
        actor: "owner",
        action: "bot.create",
        target: `agent:${botId}`,
        summary: `Created orchestrator bot "${preset.name}"`,
        outcome: "succeeded",
      });
      return { botId };
    }),
  });
  messagingHandle = messaging;
  const externalImBridge = yield* makeExternalImBridge(messaging, { database });
  externalImBridgeHandle = externalImBridge;
  const unregisterInteractive = messaging.onInteractiveAction((action) =>
    externalImBridge.handleInteractiveAction(action),
  );
  const unregisterConnected = messaging.onConnected((connectionId) =>
    externalImBridge.settleStatusPosts(connectionId).pipe(Effect.ignore),
  );
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      unregisterInteractive();
      unregisterConnected();
    }),
  );
  yield* Effect.forkScoped(
    Effect.forever(
      Effect.sleep("1 hour").pipe(
        Effect.andThen(messaging.pruneHistory(WHATSAPP_HISTORY_KEEP_MS)),
        Effect.ignore,
      ),
    ),
  );
  const watchedGitHubRepositories = new Set<string>();
  const watchedGitHubSince = new Map<string, number>();
  const seenGitHubWatchEventIds = new Map<string, Set<string>>();
  let workflowBuilderRunner:
    | ((input: {
        readonly workflowId: string;
        readonly threadId: string;
        readonly botId: string;
        readonly modelSelection: ModelSelection;
        readonly graph: OpenBotWorkflowGraph;
        readonly messages: ReadonlyArray<WorkflowBuilderMessage>;
        readonly prompt: string;
        readonly fullPrompt: string;
        readonly attachments: ReadonlyArray<AttachmentSummary>;
        readonly resetThread: boolean;
        readonly signal?: AbortSignal | undefined;
      }) => Effect.Effect<{ readonly text: string }, OpenBotChannelError>)
    | null = null;

  const mapGitHubRestEventToWebhook = (
    repoFullName: string,
    raw: unknown,
  ): { readonly event: string; readonly deliveryId: string; readonly body: unknown } | null => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const rec = raw as Record<string, unknown>;
    const id = typeof rec.id === "string" && rec.id.length > 0 ? rec.id : null;
    const type = typeof rec.type === "string" ? rec.type : null;
    if (!id || !type) return null;
    const payload =
      rec.payload && typeof rec.payload === "object" && !Array.isArray(rec.payload)
        ? (rec.payload as Record<string, unknown>)
        : {};
    const eventMap: Record<string, string> = {
      IssuesEvent: "issues",
      PullRequestEvent: "pull_request",
      IssueCommentEvent: "issue_comment",
      PullRequestReviewEvent: "pull_request_review",
      PullRequestReviewCommentEvent: "pull_request_review_comment",
      CheckSuiteEvent: "check_suite",
      CheckRunEvent: "check_run",
    };
    const webhookEvent = eventMap[type];
    if (!webhookEvent) return null;
    const actor =
      rec.actor && typeof rec.actor === "object" && !Array.isArray(rec.actor)
        ? (rec.actor as Record<string, unknown>)
        : {};
    const repoObj =
      rec.repo && typeof rec.repo === "object" && !Array.isArray(rec.repo)
        ? (rec.repo as Record<string, unknown>)
        : {};
    return {
      event: webhookEvent,
      deliveryId: `gh-watch:${id}`,
      body: {
        ...payload,
        repository: {
          ...repoObj,
          full_name: repoFullName,
        },
        sender:
          payload.sender && typeof payload.sender === "object"
            ? payload.sender
            : {
                login: typeof actor.login === "string" ? actor.login : "unknown",
                type: typeof actor.type === "string" ? actor.type : "User",
              },
      },
    };
  };

  const syncWatchedGitHubRepositories = Effect.fn("OpenBot.syncWatchedGitHubRepositories")(
    function* () {
      if (
        safeMode.isActive() ||
        watchedGitHubRepositories.size === 0 ||
        !github.snapshot().connected ||
        !workflowsHandle
      ) {
        return { synced: 0, dispatched: 0 };
      }
      let synced = 0;
      let dispatched = 0;
      for (const repo of watchedGitHubRepositories) {
        const [owner, name] = repo.split("/");
        if (!owner || !name) continue;
        const response = yield* github
          .restRequest({
            repo,
            method: "GET",
            apiPath: `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/events?per_page=20`,
          })
          .pipe(Effect.orElseSucceed(() => null));
        if (!Array.isArray(response)) continue;
        synced += 1;
        const repoKey = repo.toLowerCase();
        const watchedSince = watchedGitHubSince.get(repoKey) ?? 0;
        let seen = seenGitHubWatchEventIds.get(repoKey);
        if (!seen) {
          seen = new Set<string>();
          seenGitHubWatchEventIds.set(repoKey, seen);
        }
        const ordered = [...response].reverse();
        for (const item of ordered) {
          const itemId =
            item && typeof item === "object" && typeof (item as { id?: unknown }).id === "string"
              ? (item as { id: string }).id
              : null;
          if (!itemId || seen.has(itemId)) continue;
          const createdAtRaw =
            item &&
            typeof item === "object" &&
            typeof (item as { created_at?: unknown }).created_at === "string"
              ? (item as { created_at: string }).created_at
              : null;
          const createdAtMs = createdAtRaw ? Date.parse(createdAtRaw) : Number.NaN;
          seen.add(itemId);
          if (seen.size > 500) {
            const oldest = seen.values().next().value;
            if (oldest !== undefined) seen.delete(oldest);
          }
          if (
            Number.isFinite(createdAtMs) &&
            watchedSince > 0 &&
            createdAtMs < watchedSince - 5_000
          ) {
            continue;
          }
          const mapped = mapGitHubRestEventToWebhook(repo, item);
          if (!mapped) continue;
          const res = yield* workflowsHandle.runtime
            .receiveGitHub(mapped)
            .pipe(Effect.orElseSucceed(() => null));
          if (res?.kind === "saved") {
            dispatched += 1;
          }
        }
      }
      return { synced, dispatched };
    },
  );

  let openbotCreditSignedIn = false;
  let openbotCreditCatalogCache: {
    readonly fetchedAt: number;
    readonly models: Array<
      Effect.Success<
        ReturnType<NonNullable<WorkflowCreditMediaBridge["catalog"]>>
      >["models"][number]
    >;
    readonly pricing: Map<string, Record<string, unknown>>;
  } | null = null;
  const OPENBOT_CREDIT_CATALOG_TTL_MS = 10 * 60_000;
  const OPENBOT_CREDIT_MODEL_PREFIX = "openbot/";

  const refreshOpenBotCreditAccountState = () =>
    skills.marketplace.account({ _tag: "account" }).pipe(
      Effect.map((res) => {
        const signedIn = res._tag === "account" && res.email !== null;
        openbotCreditSignedIn = signedIn;
        return signedIn;
      }),
      Effect.orElseSucceed(() => {
        openbotCreditSignedIn = false;
        return false;
      }),
    );
  yield* refreshOpenBotCreditAccountState();

  const normalizeOpenBotCreditModel = (
    raw: unknown,
  ): {
    readonly model: Effect.Success<
      ReturnType<NonNullable<WorkflowCreditMediaBridge["catalog"]>>
    >["models"][number];
    readonly rawPricing: Record<string, unknown>;
  } | null => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const rec = raw as Record<string, unknown>;
    const rawId = typeof rec.id === "string" && rec.id.trim().length > 0 ? rec.id.trim() : null;
    if (!rawId) return null;
    const prefixedId = rawId.startsWith(OPENBOT_CREDIT_MODEL_PREFIX)
      ? rawId
      : `${OPENBOT_CREDIT_MODEL_PREFIX}${rawId}`;
    const providerModel = rawId.startsWith(OPENBOT_CREDIT_MODEL_PREFIX)
      ? rawId.slice(OPENBOT_CREDIT_MODEL_PREFIX.length)
      : rawId;
    const kinds = Array.isArray(rec.kinds)
      ? rec.kinds.filter((k): k is "image" | "video" => k === "image" || k === "video")
      : rec.kind === "video"
        ? (["video"] as const)
        : (["image"] as const);
    const aspects = Array.isArray(rec.aspects)
      ? rec.aspects.filter((a): a is string => typeof a === "string")
      : ["1:1"];
    const durations = Array.isArray(rec.durations)
      ? rec.durations.filter((d): d is number => typeof d === "number" && Number.isFinite(d))
      : [];
    const resolutions = Array.isArray(rec.resolutions)
      ? rec.resolutions.filter((r): r is string => typeof r === "string")
      : [];
    return {
      model: {
        id: prefixedId,
        provider: "openbot",
        providerModel,
        name:
          typeof rec.name === "string" && rec.name.trim().length > 0
            ? rec.name.trim()
            : providerModel,
        maker:
          typeof rec.maker === "string" && rec.maker.trim().length > 0
            ? rec.maker.trim()
            : "OpenBot",
        kinds: kinds.length > 0 ? [...kinds] : ["image"],
        aspects: aspects.length > 0 ? aspects : ["1:1"],
        durations,
        resolutions,
        transparent: rec.transparent === true,
      } as Effect.Success<
        ReturnType<NonNullable<WorkflowCreditMediaBridge["catalog"]>>
      >["models"][number],
      rawPricing: rec,
    };
  };

  const openbotCreditMedia: WorkflowCreditMediaBridge = {
    available: () => openbotCreditSignedIn,
    catalog: Effect.fn("OpenBot.creditMediaCatalog")(function* () {
      const now = yield* Clock.currentTimeMillis;
      if (
        openbotCreditCatalogCache !== null &&
        now - openbotCreditCatalogCache.fetchedAt < OPENBOT_CREDIT_CATALOG_TTL_MS
      ) {
        return { models: openbotCreditCatalogCache.models };
      }
      if (!(yield* refreshOpenBotCreditAccountState())) {
        return { models: [] };
      }
      const fetched = yield* skills.marketplace.api
        .requestAuthorized("/v1/media/models", { method: "GET" }, (data) => data)
        .pipe(Effect.orElseSucceed(() => null));
      if (!fetched || typeof fetched !== "object" || Array.isArray(fetched)) {
        return { models: openbotCreditCatalogCache?.models ?? [] };
      }
      const rawModels = Array.isArray((fetched as { models?: unknown }).models)
        ? (fetched as { models: unknown[] }).models
        : [];
      const models: Array<
        Effect.Success<
          ReturnType<NonNullable<WorkflowCreditMediaBridge["catalog"]>>
        >["models"][number]
      > = [];
      const pricing = new Map<string, Record<string, unknown>>();
      for (const entry of rawModels) {
        const normalized = normalizeOpenBotCreditModel(entry);
        if (!normalized) continue;
        models.push(normalized.model);
        pricing.set(normalized.model.id, normalized.rawPricing);
        pricing.set(normalized.model.providerModel, normalized.rawPricing);
      }
      openbotCreditCatalogCache = { fetchedAt: now, models, pricing };
      return { models };
    }),
    credits: Effect.fn("OpenBot.creditMediaCredits")(function* () {
      if (!(yield* refreshOpenBotCreditAccountState())) return null;
      const fetched = yield* skills.marketplace.api
        .requestAuthorized("/v1/media/balance", { method: "GET" }, (data) => data)
        .pipe(Effect.orElseSucceed(() => null));
      if (!fetched || typeof fetched !== "object" || Array.isArray(fetched)) return null;
      const rec = fetched as Record<string, unknown>;
      const available =
        typeof rec.available === "number" && Number.isFinite(rec.available)
          ? rec.available
          : typeof rec.credits === "number" && Number.isFinite(rec.credits)
            ? rec.credits
            : null;
      const quota = typeof rec.quota === "number" && Number.isFinite(rec.quota) ? rec.quota : null;
      return { available, quota };
    }),
    price: Effect.fn("OpenBot.creditMediaPrice")(function* (request) {
      if (!openbotCreditCatalogCache && openbotCreditSignedIn) {
        yield* openbotCreditMedia.catalog!().pipe(Effect.ignore);
      }
      const raw = openbotCreditCatalogCache?.pricing.get(request.model);
      if (!raw) return { credits: null };
      if (typeof raw.credits === "number" && Number.isFinite(raw.credits)) {
        return { credits: raw.credits };
      }
      const pricing =
        raw.pricing && typeof raw.pricing === "object" && !Array.isArray(raw.pricing)
          ? (raw.pricing as Record<string, unknown>)
          : null;
      if (pricing) {
        const resKey = request.resolution || "default";
        const byRes =
          pricing.byResolution &&
          typeof pricing.byResolution === "object" &&
          !Array.isArray(pricing.byResolution)
            ? (pricing.byResolution as Record<string, unknown>)[resKey]
            : undefined;
        const unit =
          typeof byRes === "number" && Number.isFinite(byRes)
            ? byRes
            : typeof pricing.perSecond === "number" && Number.isFinite(pricing.perSecond)
              ? pricing.perSecond
              : typeof pricing.base === "number" && Number.isFinite(pricing.base)
                ? pricing.base
                : null;
        if (unit !== null) {
          const multiplier =
            request.kind === "video" &&
            request.duration > 0 &&
            typeof pricing.perSecond === "number"
              ? request.duration
              : 1;
          return { credits: Math.max(0, Math.ceil(unit * multiplier)) };
        }
      }
      return { credits: null };
    }),
    generate: Effect.fn("OpenBot.creditMediaGenerate")(function* (request) {
      if (!(yield* refreshOpenBotCreditAccountState())) {
        return yield* Effect.fail({ message: "Sign in to OpenBot to use OpenBot credits." });
      }
      const encodedRequest = yield* encodeUnknownJson({
        jobId: request.jobId,
        model: request.catalogId || request.model.replace(/^openbot\//u, ""),
        kind: request.kind,
        prompt: request.prompt,
        aspect: request.specs.aspect,
        duration: request.specs.duration,
        resolution: request.specs.resolution,
        transparent: request.specs.transparent,
      }).pipe(Effect.mapError(() => ({ message: "Could not encode OpenBot media request." })));
      const form = new FormData();
      form.set("request", encodedRequest);
      for (const img of request.images) {
        const resolved = yield* mailbox
          .resolveAttachment(img.attachmentId)
          .pipe(Effect.orElseSucceed(() => null));
        if (!resolved) continue;
        const bytes = yield* fs.readFile(resolved.path).pipe(Effect.orElseSucceed(() => null));
        if (!bytes) continue;
        form.append(
          img.role,
          new Blob([Uint8Array.from(bytes)], { type: resolved.mimeType }),
          resolved.name || img.role,
        );
      }
      const submitted = yield* skills.marketplace.api
        .requestAuthorized(
          "/v1/media/jobs/",
          { method: "POST", body: form },
          (data) => data as Record<string, unknown>,
          120_000,
        )
        .pipe(
          Effect.mapError((err) => ({
            message:
              err.cause instanceof Error ? err.cause.message : "OpenBot media submission failed.",
          })),
        );
      const jobId =
        typeof submitted.jobId === "string"
          ? submitted.jobId
          : typeof submitted.id === "string"
            ? submitted.id
            : request.jobId;
      let status = typeof submitted.status === "string" ? submitted.status : "queued";
      let mimeType =
        typeof submitted.mimeType === "string"
          ? submitted.mimeType
          : request.kind === "video"
            ? "video/mp4"
            : "image/png";
      for (let poll = 0; poll < 60 && status !== "succeeded" && status !== "completed"; poll += 1) {
        if (status === "failed" || status === "cancelled") {
          const errMsg =
            typeof submitted.error === "string" ? submitted.error : "OpenBot media job failed.";
          return yield* Effect.fail({ message: errMsg });
        }
        yield* Effect.sleep(Duration.seconds(2));
        const polled = yield* skills.marketplace.api
          .requestAuthorized(
            `/v1/media/jobs/${encodeURIComponent(jobId)}/`,
            { method: "GET" },
            (data) => data as Record<string, unknown>,
          )
          .pipe(
            Effect.mapError((err) => ({
              message:
                err.cause instanceof Error ? err.cause.message : "OpenBot media poll failed.",
            })),
          );
        status = typeof polled.status === "string" ? polled.status : status;
        if (typeof polled.mimeType === "string") mimeType = polled.mimeType;
        if (status === "failed" || status === "cancelled") {
          return yield* Effect.fail({
            message: typeof polled.error === "string" ? polled.error : "OpenBot media job failed.",
          });
        }
      }
      if (status !== "succeeded" && status !== "completed") {
        return yield* Effect.fail({ message: "OpenBot media generation timed out." });
      }
      const bytes = yield* skills.marketplace.api
        .downloadAuthorized(`/v1/media/jobs/${encodeURIComponent(jobId)}/outputs/0`, 300_000)
        .pipe(
          Effect.mapError((err) => ({
            message:
              err.cause instanceof Error ? err.cause.message : "OpenBot media download failed.",
          })),
        );
      const ext = mimeType.includes("mp4")
        ? ".mp4"
        : mimeType.includes("webm")
          ? ".webm"
          : mimeType.includes("jpeg")
            ? ".jpg"
            : mimeType.includes("webp")
              ? ".webp"
              : ".png";
      const stored = yield* mailbox
        .prepareImportedAttachments(
          [],
          [{ name: `${jobId}${ext}`, mimeType, bytes: Buffer.from(bytes) }],
        )
        .pipe(
          Effect.mapError((err) => ({
            message:
              err.cause instanceof Error ? err.cause.message : "Could not store generated media.",
          })),
        );
      const first = stored[0];
      if (!first) {
        return yield* Effect.fail({ message: "Could not store generated media." });
      }
      return first.id;
    }),
  };

  const normalizeBuilderProvider = (raw: string | null | undefined): AgentProviderId | null => {
    const trimmed = raw?.trim();
    if (!trimmed) return null;
    if (trimmed === "claudeAgent") return "claude";
    const known: ReadonlySet<string> = new Set([
      "codex",
      "claude",
      "grok",
      "antigravity",
      "opencode",
      "cursor",
      "kiro",
      "pi",
      "museCode",
      "fx",
    ]);
    return known.has(trimmed) ? (trimmed as AgentProviderId) : null;
  };

  const extractBuilderResponse = Effect.fn("OpenBot.extractBuilderResponse")(function* (
    rawText: string,
  ) {
    const extracted = yield* Effect.try({
      try: () => extractJsonObject(rawText),
      catch: () => null,
    }).pipe(Effect.orElseSucceed(() => null));
    if (extracted && typeof extracted === "object" && !Array.isArray(extracted)) {
      const record = extracted as { reply?: unknown; graph?: unknown };
      const reply =
        typeof record.reply === "string" && record.reply.trim().length > 0
          ? record.reply.trim()
          : "Updated the workflow.";
      let nextGraph: OpenBotWorkflowGraph | undefined;
      if (record.graph && typeof record.graph === "object" && !Array.isArray(record.graph)) {
        const rawGraph = record.graph as {
          nodes?: unknown;
          edges?: unknown;
          strokes?: unknown;
        };
        if (Array.isArray(rawGraph.nodes) && Array.isArray(rawGraph.edges)) {
          const normalizedNodes = rawGraph.nodes.map((node) => {
            if (
              node &&
              typeof node === "object" &&
              (node as { kind?: unknown }).kind === "condition"
            ) {
              const fields = ((node as { fields?: Record<string, unknown> }).fields ??
                {}) as Record<string, unknown>;
              if (typeof fields.rule !== "string" && typeof fields.check === "string") {
                const { check, ...rest } = fields;
                return {
                  ...(node as Record<string, unknown>),
                  fields: { ...rest, rule: check },
                };
              }
            }
            return node;
          });
          const normalizedEdges = rawGraph.edges.map((edge) => {
            if (edge && typeof edge === "object") {
              const rec = edge as Record<string, unknown>;
              if (rec.type === "yes" || rec.type === "no") {
                return { ...rec, type: "text", branch: rec.type };
              }
            }
            return edge;
          });
          nextGraph = {
            nodes: normalizedNodes,
            edges: normalizedEdges,
            strokes: Array.isArray(rawGraph.strokes) ? rawGraph.strokes : [],
          } as OpenBotWorkflowGraph;
        }
      }
      return nextGraph ? { reply, graph: nextGraph } : { reply };
    }
    const plain = rawText.trim();
    return {
      reply: plain.length > 0 ? plain : "Could not produce a workflow update from the model.",
    };
  });

  const workflows = yield* makeBotWorkflows(
    database,
    service,
    agentRoutines,
    mailbox,
    bots,
    () => delivery,
    flows.stopDelivery,
    workflowChanged,
    () => settings.mcpServers,
    {
      githubApp: github.login,
      creditMedia: openbotCreditMedia,
      watchGitHub: (repositories) => {
        const nowMs = runSync(Clock.currentTimeMillis);
        const nextSet = new Set(repositories.map((repo) => repo.trim()).filter(Boolean));
        watchedGitHubRepositories.clear();
        for (const repo of nextSet) {
          watchedGitHubRepositories.add(repo);
          const key = repo.toLowerCase();
          if (!watchedGitHubSince.has(key)) {
            watchedGitHubSince.set(key, nowMs);
          }
        }
        for (const key of watchedGitHubSince.keys()) {
          if (![...nextSet].some((repo) => repo.toLowerCase() === key)) {
            watchedGitHubSince.delete(key);
            seenGitHubWatchEventIds.delete(key);
          }
        }
        if (watchedGitHubRepositories.size > 0 && github.snapshot().connected) {
          runFork(
            Effect.forkIn(
              syncWatchedGitHubRepositories().pipe(Effect.asVoid, Effect.ignore),
              scope,
            ),
          );
        }
      },
      runEnded: () => {
        libraryHandle?.invalidateCache();
        runSync(PubSub.publish(events, { type: "library" }));
      },
      onMediaKept: () => {
        libraryHandle?.invalidateCache();
        runSync(PubSub.publish(events, { type: "library" }));
      },
      githubApi: github.workflowApi,
      isPaused: () => safeMode.isActive(),
      github: {
        catalog: () => github.catalog(),
        options: (repo) => github.options(repo),
      },
      runBuilderTurn: Effect.fn("OpenBot.workflowBuilderTurn")(function* (builderInput) {
        let selectedModel: ModelSelection | null = null;
        const hasExplicitRuntime = Boolean(
          builderInput.runtime?.provider ||
          builderInput.runtime?.model ||
          builderInput.runtime?.reasoningEffort,
        );
        if (hasExplicitRuntime) {
          const normalizedProvider = normalizeBuilderProvider(builderInput.runtime?.provider);
          if (builderInput.runtime?.provider && normalizedProvider === null) {
            return yield* new OpenBotChannelError({
              reason: "refused",
              message: `Unknown workflow builder provider "${builderInput.runtime.provider}".`,
            });
          }
          const matched = bots.workflowSelection({
            provider: normalizedProvider,
            model: builderInput.runtime?.model ?? null,
            effort: builderInput.runtime?.reasoningEffort ?? null,
          });
          if (matched) {
            selectedModel = matched;
          } else if (providers.some((provider) => provider.models.length > 0)) {
            return yield* new OpenBotChannelError({
              reason: "refused",
              message:
                "The selected workflow builder model or reasoning effort is not available for the selected provider.",
            });
          }
        }
        const pickModelForBotId = (botId: string | undefined): ModelSelection | null => {
          if (!botId) return null;
          const profile = bots.profile(botId);
          if (!profile) return null;
          const choice = limits.choose(profile);
          return choice._tag === "own" || choice._tag === "backup" ? choice.selection : null;
        };
        if (selectedModel === null) {
          selectedModel = pickModelForBotId(builderInput.agentId);
        }
        if (selectedModel === null) {
          for (const node of builderInput.graph.nodes) {
            if (node.kind !== "agent") continue;
            const nodeAgentId =
              typeof node.fields.agentId === "string" ? node.fields.agentId : undefined;
            selectedModel = pickModelForBotId(nodeAgentId);
            if (selectedModel !== null) break;
          }
        }
        if (selectedModel === null) {
          for (const candidate of bots.all()) {
            selectedModel = pickModelForBotId(candidate.id);
            if (selectedModel !== null) break;
          }
        }
        if (selectedModel === null) {
          const firstReadyProvider = providers.find((provider) => provider.models.length > 0);
          const firstModel = firstReadyProvider?.models[0];
          if (firstReadyProvider && firstModel) {
            selectedModel = {
              instanceId: firstReadyProvider.instanceId,
              model: firstModel.slug,
            };
          }
        }
        if (selectedModel === null) {
          return yield* new OpenBotChannelError({
            reason: "refused",
            message:
              "No AI model is configured for Workflow AI Builder. Configure a model on any bot or provider first.",
          });
        }
        const resolvedAttachments = builderInput.attachmentDraftIds?.length
          ? (yield* Effect.forEach(builderInput.attachmentDraftIds, (draftId) =>
              mailbox.resolveAttachment(draftId).pipe(Effect.orElseSucceed(() => null)),
            )).filter((item): item is NonNullable<typeof item> => item !== null)
          : [];
        const allAttachmentSummaries = mailbox.attachmentsForPaths(
          resolvedAttachments.map((item) => item.path),
        );
        const imageAttachments = mailbox
          .attachmentsForPaths(
            resolvedAttachments
              .filter((item) => item.mimeType.startsWith("image/"))
              .map((item) => item.path),
          )
          .map(toChatAttachment);
        const attachmentNotes = yield* Effect.forEach(
          resolvedAttachments.filter((item) => !item.mimeType.startsWith("image/")),
          (item) =>
            Effect.gen(function* () {
              const isReadableText =
                item.mimeType.startsWith("text/") ||
                item.mimeType === "application/json" ||
                item.mimeType === "application/xml" ||
                item.mimeType === "application/yaml" ||
                item.mimeType === "application/x-yaml";
              if (!isReadableText) return `- ${item.name} (${item.mimeType})`;
              const content = yield* fs
                .readFileString(item.path)
                .pipe(Effect.orElseSucceed(() => ""));
              const trimmed = content.trim();
              if (!trimmed) return `- ${item.name} (${item.mimeType})`;
              const bounded =
                trimmed.length > 32_000 ? `${trimmed.slice(0, 32_000)}\n...(truncated)` : trimmed;
              return `--- Attachment: ${item.name} (${item.mimeType}) ---\n${bounded}\n--- End attachment ---`;
            }),
        );
        const availableBots = bots
          .all()
          .map((bot) => ({ id: bot.id, name: bot.name, title: bot.title }));
        const historyTranscript = builderInput.messages
          .map((msg) => `${msg.role.toUpperCase()}: ${msg.text}`)
          .join("\n");
        const availableBotsJson = yield* encodeUnknownJson(availableBots).pipe(
          Effect.orElseSucceed(() => "[]"),
        );
        const currentGraphJson = yield* encodeUnknownJson(builderInput.graph).pipe(
          Effect.orElseSucceed(() => "{}"),
        );
        const builderPrompt =
          ANSWER_FRAME +
          [
            `<workflow id="${builderInput.workflowId}" />`,
            "You are the OpenBot Visual Workflow AI Builder.",
            `Builder session thread: ${builderInput.threadId}`,
            "Your job is to read and change the workflow that the person has open on the workflow canvas.",
            "If you have workflow MCP tools available, you may read it with openbot.read_workflow and edit it with openbot.edit_workflow using the workflow id above; otherwise return a JSON object:",
            '{"reply": "<concise explanation of what you changed or answered>", "graph": <optional full updated workflow graph object>}',
            "Rules for the optional `graph` object (only omit `graph` if you already edited via openbot.edit_workflow or the user only asked a question):",
            "- Shape: { nodes: WorkflowNode[], edges: WorkflowEdge[], strokes: [] }",
            "- Each node has { id: string, kind, at: { x: number, y: number }, fields: Record<string, unknown> }",
            '- Allowed node kinds and required fields: "trigger" (fields.trigger: manual|schedule|webhook|github|slack|telegram|discord|email), "prompt" (fields.text), "agent" (fields.agentId, fields.task), "condition" (fields.rule: non-empty string; never use fields.check), "approval" (fields.question), "output" (fields.target: notify|channel|telegram|slack|discord|email|github), "note" (fields.text).',
            '- Each edge has { id: string, from: string, to: string, type: "text", branch?: "yes" | "no" } (condition branches set branch: "yes" or "no").',
            "- Preserve existing nodes/edges unless the user asked to modify or remove them. Keep your reply concise.",
            `Available bots: ${availableBotsJson}`,
            `Current workflow graph: ${currentGraphJson}`,
            ...(attachmentNotes.length > 0
              ? [`Attached files:\n${attachmentNotes.join("\n\n")}`]
              : []),
            ...(historyTranscript ? [`Conversation history:\n${historyTranscript}`] : []),
            `User request: ${builderInput.prompt}`,
          ].join("\n\n");

        if (workflowBuilderRunner !== null) {
          const targetBotId =
            (builderInput.agentId && bots.profile(builderInput.agentId)
              ? builderInput.agentId
              : undefined) ??
            builderInput.graph.nodes
              .filter((node) => node.kind === "agent" && typeof node.fields.agentId === "string")
              .map((node) => String(node.fields.agentId))
              .find((id) => bots.profile(id) !== undefined) ??
            bots.all()[0]?.id;
          if (targetBotId) {
            const beforeDetail = workflowsHandle
              ? yield* workflowsHandle
                  .detail(builderInput.workflowId)
                  .pipe(Effect.orElseSucceed(() => null))
              : null;
            const turnResult = yield* workflowBuilderRunner({
              workflowId: builderInput.workflowId,
              threadId: builderInput.threadId,
              botId: targetBotId,
              modelSelection: selectedModel,
              graph: builderInput.graph,
              messages: builderInput.messages,
              prompt: builderInput.prompt,
              fullPrompt: builderPrompt,
              attachments: allAttachmentSummaries,
              resetThread: builderInput.messages.length === 0,
              signal: builderInput.signal,
            });
            const afterDetail = workflowsHandle
              ? yield* workflowsHandle
                  .detail(builderInput.workflowId)
                  .pipe(Effect.orElseSucceed(() => null))
              : null;
            if (
              beforeDetail !== null &&
              afterDetail !== null &&
              afterDetail.revision > beforeDetail.revision
            ) {
              const parsed = yield* extractBuilderResponse(turnResult.text);
              return { reply: parsed.reply };
            }
            return yield* extractBuilderResponse(turnResult.text);
          }
        }

        const generated = yield* textGeneration
          .generateTranscriptionPostProcessing({
            cwd: config.cwd,
            prompt: builderPrompt,
            ...(imageAttachments.length > 0 ? { attachments: imageAttachments } : {}),
            modelSelection: selectedModel,
          })
          .pipe(
            Effect.timeout("90 seconds"),
            Effect.mapError(
              (error) =>
                new OpenBotChannelError({
                  reason: "failed",
                  message:
                    error instanceof Error
                      ? error.message
                      : "Workflow AI Builder model call failed.",
                }),
            ),
          );
        return yield* extractBuilderResponse(generated.transcription);
      }),
      connectionOn: messaging.connectionOn,
      post: messaging.post,
      telegramSend: messaging.telegramSend,
      discordSend: messaging.discordSend,
      slackSend: messaging.slackSend,
      timezone: adminPolicies.effectiveTimezone,
      emailSend: (accountId, send) =>
        email.service.settings().pipe(
          Effect.flatMap(
            ({
              enabled,
            }): Effect.Effect<
              { posted: true } | { failure: MessagingPostFailure | "email-off" },
              EmailError
            > =>
              enabled
                ? email.service
                    .sendFromWorkflow({ accountId, ...send })
                    .pipe(
                      Effect.map((result) =>
                        result.ok
                          ? ({ posted: true } as const)
                          : ({ failure: emailPostFailure(result.error) } as const),
                      ),
                    )
                : Effect.succeed({ failure: "email-off" as const }),
          ),
          Effect.catch((failure) =>
            Effect.succeed({ failure: emailPostFailure(failure.code) } as const),
          ),
        ),
    },
  );
  workflowsHandle = workflows;
  email.bindOnEmailArrival({
    wants: (accountId) => !safeMode.isActive() && workflows.runtime.wantsEmail(accountId),
    matches: (arrival) => !safeMode.isActive() && workflows.runtime.matchesEmail(arrival),
    onArrival: (arrival, mail) =>
      !safeMode.isActive() && mail
        ? workflows.runtime.receiveEmail(arrival, mail).pipe(Effect.asVoid, Effect.ignore)
        : Effect.void,
  });
  // Long-polling loop for Telegram connections without a webhook signingSecret.
  // Uses timeoutSeconds=25 when enabled polling connections exist, and sleeps gently when idle.
  yield* Effect.gen(function* () {
    if (!safeMode.isActive() && messaging.hasTelegramPollingConnections()) {
      yield* messaging.pollTelegramOnce({ timeoutSeconds: 25 }).pipe(
        Effect.tapError(() => Effect.sleep("2 seconds")),
        Effect.ignore,
      );
      yield* Effect.sleep("250 millis");
    } else {
      yield* Effect.sleep("2 seconds");
    }
  }).pipe(Effect.forever, Effect.forkScoped);
  let vaultHandle: Effect.Success<ReturnType<typeof makeBotVault>> | null = null;
  const vault = yield* makeBotVault(
    config.stateDir,
    () => runSync(PubSub.publish(events, { type: "vault" })),
    {
      onAudit: auditAdmin,
      onSecretApprovalCreated: (request) =>
        externalImBridge
          .surfaceApproval({
            kind: "vault",
            requestId: request.id,
            agentId: request.agentId,
            title: `Approve vault secret: ${request.label}`,
            message: request.reason || `Allow agent to access "${request.label}"?`,
            approveLabel: "Approve",
            declineLabel: "Deny",
            danger: true,
            resolve: (decision) =>
              vaultHandle
                ? vaultHandle
                    .action({
                      _tag: "respondSecretRequest",
                      requestId: request.id,
                      approved: decision === "accept",
                    })
                    .pipe(Effect.asVoid, Effect.ignore)
                : Effect.void,
          })
          .pipe(Effect.asVoid),
      onSecretApprovalResolved: (request, approved) =>
        externalImBridge.markApprovalResolvedExternally(
          "vault",
          request.id,
          approved ? "✅ Approved in app" : "❌ Denied in app",
        ),
    },
  );
  vaultHandle = vault;
  const crm = yield* makeBotCrm(database, config.stateDir, () =>
    runSync(PubSub.publish(events, { type: "crm" })),
  );
  const tables = yield* makeBotTables(folders.sharedRoot);
  const computerUse = yield* makeBotComputerUse(
    config.stateDir,
    () => runSync(PubSub.publish(events, { type: "computerUse" })),
    {
      canAgentUseComputer: (agentId) =>
        adminPolicies.agentOverrides(agentId).allowComputerUse !== false,
      onAudit: auditAdmin,
    },
  );
  bots.setComputerUseResolver((botId) => computerUse.isAgentEnabled(botId));
  yield* Effect.forkScoped(computerUse.warmUp().pipe(Effect.ignore));
  let extensionsHandle: Effect.Success<ReturnType<typeof makeBotExtensions>> | null = null;
  const surfacedNearSignStatuses = new Map<string, string>();
  const syncNearSignApprovalsToIm = (): void => {
    if (!extensionsHandle || !externalImBridgeHandle) return;
    const bridge = externalImBridgeHandle;
    const ext = extensionsHandle;
    const requests = ext.snapshot().nearWallet.pendingRequests;
    const currentIds = new Set<string>();
    for (const req of requests) {
      currentIds.add(req.id);
      const prev = surfacedNearSignStatuses.get(req.id);
      if (prev === req.status) continue;
      surfacedNearSignStatuses.set(req.id, req.status);
      const imRequestId = `near:${req.id}`;
      if (req.status === "pending" && req.botId) {
        const summaryParts = [
          req.kind === "transfer" && req.amountNear ? `Transfer ${req.amountNear} NEAR` : req.kind,
          req.receiverId ? `to ${req.receiverId}` : "",
          req.methodName ? `(${req.methodName})` : "",
        ].filter(Boolean);
        runSync(
          Effect.forkIn(
            bridge
              .surfaceApproval({
                kind: "vault",
                requestId: imRequestId,
                agentId: req.botId,
                title: `Approve NEAR signature: ${summaryParts.join(" ") || req.id}`,
                message: req.reason || `Allow agent to sign NEAR ${req.kind} request?`,
                approveLabel: "Approve",
                declineLabel: "Reject",
                danger: true,
                resolve: (decision) =>
                  ext
                    .action({
                      _tag: "respondNearSignRequest",
                      requestId: req.id,
                      approved: decision === "accept",
                    })
                    .pipe(Effect.asVoid, Effect.ignore),
              })
              .pipe(Effect.asVoid, Effect.ignore),
            scope,
          ),
        );
      } else if (prev === "pending" && (req.status === "approved" || req.status === "rejected")) {
        runSync(
          Effect.forkIn(
            bridge
              .markApprovalResolvedExternally(
                "vault",
                imRequestId,
                req.status === "approved" ? "✅ Approved in app" : "❌ Rejected in app",
              )
              .pipe(Effect.ignore),
            scope,
          ),
        );
      }
    }
    for (const seenId of surfacedNearSignStatuses.keys()) {
      if (!currentIds.has(seenId)) surfacedNearSignStatuses.delete(seenId);
    }
  };
  const extensions = yield* makeBotExtensions(
    config.stateDir,
    () => {
      syncNearSignApprovalsToIm();
      runSync(PubSub.publish(events, { type: "extensions" }));
      runSync(PubSub.publish(attentionEvents, undefined));
    },
    {
      listAgents: () => bots.all().map((bot) => ({ id: bot.id, workspacePath: bot.workspacePath })),
    },
  );
  extensionsHandle = extensions;
  for (const req of extensions.snapshot().nearWallet.pendingRequests) {
    surfacedNearSignStatuses.set(req.id, req.status);
  }
  const dashboardPages = yield* makeBotDashboardPages({
    stateDir: config.stateDir,
    knownAgentIds: () => new Set(["code", ...bots.all().map((bot) => bot.id)]),
    routines: (agentId) => agentRoutines.list(agentId),
    redact: redactSecrets,
    changed: () => runSync(PubSub.publish(events, { type: "dashboardPages" })),
  });
  const widgets = yield* Effect.acquireRelease(
    makeBotWidgets({
      stateDir: config.stateDir,
      knownAgentIds: () => new Set(["code", ...bots.all().map((bot) => bot.id)]),
      workspaceForAgent: (agentId) => {
        if (!fullAccessAllowed()) return undefined;
        if (agentId === "code") return config.cwd;
        const bot = bots.profile(agentId);
        if (
          !bot ||
          bot.runtimeMode !== "full-access" ||
          bot.access === "workspace" ||
          (bot.excludedFolders?.length ?? 0) > 0
        ) {
          return undefined;
        }
        return bot.workspacePath;
      },
      fullAccessAllowed,
      safeModeActive: () => safeMode.isActive(),
      changed: () => runSync(PubSub.publish(events, { type: "widgets" })),
    }),
    (created) => created.close(),
  );
  safeMode.subscribe(() => {
    dashboard.permissionsChanged();
    widgets.permissionsChanged();
    runSync(PubSub.publish(events, { type: "access" }));
  });
  const htmlRenderOpt = yield* Effect.serviceOption(HtmlRender.HtmlRender);
  const previewBrowserOpt = yield* Effect.serviceOption(PreviewBrowser.PreviewBrowser);
  if (Option.isSome(htmlRenderOpt)) {
    widgets.bindHtmlPreviewCapture((input) => htmlRenderOpt.value.preview(input));
  } else {
    widgets.bindCapture(
      makePlaywrightWidgetPreviewCapture(
        Option.isSome(previewBrowserOpt)
          ? {
              resolveExecutablePath: () =>
                previewBrowserOpt.value.installed.pipe(Effect.map(Option.getOrUndefined)),
            }
          : undefined,
      ),
    );
  }
  const serverBrowserOptForProfiles = yield* Effect.serviceOption(ServerBrowser.ServerBrowser);
  const previewManagerOptForProfiles = yield* Effect.serviceOption(PreviewManager.PreviewManager);
  const browserEgressPeerListeners = new Map<string, Set<(peerId: string) => void>>();
  const browserEgressDataListeners = new Set<(peerId: string, data: BrowserEgressFrame) => void>();
  const browserEgressBridge: BrowserEgressBridge = {
    openEgress: () => Effect.void,
    closeEgress: () => Effect.void,
    sendEgress: () => Effect.void,
    on: ((event: string, listener: unknown) => {
      if (event === "egressData") {
        browserEgressDataListeners.add(
          listener as (peerId: string, data: BrowserEgressFrame) => void,
        );
        return;
      }
      const set = browserEgressPeerListeners.get(event) ?? new Set();
      set.add(listener as (peerId: string) => void);
      browserEgressPeerListeners.set(event, set);
    }) as BrowserEgressBridge["on"],
    off: ((event: string, listener: unknown) => {
      if (event === "egressData") {
        browserEgressDataListeners.delete(
          listener as (peerId: string, data: BrowserEgressFrame) => void,
        );
        return;
      }
      browserEgressPeerListeners.get(event)?.delete(listener as (peerId: string) => void);
    }) as BrowserEgressBridge["off"],
  };
  const browserEgressHost = yield* Effect.acquireRelease(
    Effect.sync(() => new BrowserEgressHost(browserEgressBridge)),
    (host) => Effect.sync(() => host.dispose()),
  );
  const latestBotThreadId = new Map<string, string>();
  const browserProfiles = yield* makeBotBrowserProfiles(
    database,
    () => runSync(PubSub.publish(events, { type: "browserProfiles" })),
    {
      egressHost: browserEgressHost,
      agentExists: (agentId) => agentId === "code" || bots.get(agentId) !== undefined,
      onCloseProfileTabs: Effect.fn("OpenBot.browserProfilesCloseTabs")(function* (target) {
        if (Option.isNone(previewManagerOptForProfiles)) return;
        const targetProfileId =
          target.kind === "profile" ? target.profileId : `agent-${target.agentId}`;
        const targetPartition =
          target.kind === "profile"
            ? `persist:openbot-browser-profile-${target.profileId}`
            : `persist:openbot-agent-${target.agentId}`;
        const candidateThreads = new Set<string>();
        for (const threadId of latestBotThreadId.values()) {
          candidateThreads.add(threadId);
        }
        for (const link of links.all()) {
          candidateThreads.add(link.t3ThreadId);
          candidateThreads.add(link.openbotThreadId);
        }
        for (const threadId of candidateThreads) {
          const listed = yield* previewManagerOptForProfiles.value
            .list({ threadId: ThreadId.make(threadId) })
            .pipe(Effect.orElseSucceed(() => null));
          if (!listed) continue;
          for (const session of listed.sessions) {
            if (session.profileId === targetProfileId || session.profileId === targetPartition) {
              yield* previewManagerOptForProfiles.value
                .close({ threadId: ThreadId.make(session.threadId), tabId: session.tabId })
                .pipe(Effect.ignore);
            }
          }
        }
      }),
      ...(Option.isSome(serverBrowserOptForProfiles)
        ? {
            onClearProfileData: (target) => {
              const profileId =
                target.kind === "profile" ? target.profileId : `agent-${target.agentId}`;
              return serverBrowserOptForProfiles.value.clearProfile(profileId).pipe(Effect.ignore);
            },
          }
        : {}),
    },
  );
  const agentExtras = yield* Effect.acquireRelease(
    makeBotAgentExtras({
      stateDir: config.stateDir,
      redact: redactSecrets,
      changed: () => runSync(PubSub.publish(events, { type: "agentExtras" })),
    }),
    (created) => created.close(),
  );
  let libraryHandle: Effect.Success<ReturnType<typeof makeBotLibrary>> | null = null;
  let cachedLibrarySnapshot: {
    revision: number;
    folders: Array<{
      id: string;
      agentId: string;
      name: string;
      parentId?: string;
      createdAt: string;
      updatedAt: string;
    }>;
    placement: Record<string, string>;
  } = { revision: 0, folders: [], placement: {} };
  const refreshCachedLibrarySync = () => {
    if (!libraryHandle) return;
    const snap = libraryHandle.folderState();
    const nowIso = DateTime.formatIso(DateTime.nowUnsafe());
    cachedLibrarySnapshot = {
      revision: snap.revision,
      folders: snap.folders.map((folder) => ({
        id: folder.id,
        agentId: folder.ownerId,
        name: folder.name,
        ...(folder.parentId !== undefined ? { parentId: folder.parentId } : {}),
        createdAt: nowIso,
        updatedAt: nowIso,
      })),
      placement: { ...snap.placement },
    };
  };
  const refreshCachedLibrary = () => Effect.sync(refreshCachedLibrarySync);
  let codeVoiceHandler:
    | ((input: {
        readonly prompt: string;
        readonly shown: string;
        readonly request: string;
      }) => Effect.Effect<string, OpenBotChannelError>)
    | null = null;
  const GEMINI_LIVE_CHANNEL_OP_TIMEOUT_MS = 5 * 60_000;
  const geminiLiveChannelOps = new Map<
    string,
    {
      readonly channelId: string;
      readonly afterSequence: number;
      readonly createdAtMs: number;
      readonly timeoutFiber: Fiber.Fiber<void, never> | null;
    }
  >();
  const deleteGeminiLiveChannelOp = (opId: string): void => {
    const existing = geminiLiveChannelOps.get(opId);
    if (!existing) return;
    geminiLiveChannelOps.delete(opId);
    if (existing.timeoutFiber) {
      runFork(Fiber.interrupt(existing.timeoutFiber).pipe(Effect.ignore));
    }
  };
  const findChannelReplyAfter = (
    channelId: string,
    afterSequence: number,
  ): { readonly success: boolean; readonly text: string; readonly turnId?: string } | null => {
    if (!channelService || !channelService.store.exists(channelId)) return null;
    const messages = channelService.store.messages(channelId);
    const match = messages.find(
      (msg) =>
        msg.sequence > afterSequence &&
        !msg.superseded &&
        msg.author.kind === "agent" &&
        msg.message.status === "completed" &&
        msg.message.text.trim().length > 0,
    );
    if (!match) return null;
    return {
      success: true,
      text: match.message.text,
      ...(match.message.turnId ? { turnId: match.message.turnId } : {}),
    };
  };
  const findTerminalChannelFailureAfter = (
    channelId: string,
    afterSequence: number,
  ): { readonly text: string; readonly turnId?: string } | null => {
    if (!channelService || !channelService.store.exists(channelId)) return null;
    const messages = channelService.store.messages(channelId);
    const failed = messages.find(
      (msg) =>
        msg.sequence > afterSequence &&
        !msg.superseded &&
        msg.author.kind === "agent" &&
        (msg.message.status === "failed" || msg.message.status === "interrupted"),
    );
    if (!failed) return null;
    return {
      text:
        failed.message.text.trim().length > 0
          ? failed.message.text
          : `The channel turn ${failed.message.status} without a reply.`,
      ...(failed.message.turnId ? { turnId: failed.message.turnId } : {}),
    };
  };
  const hasActiveChannelDelivery = (channelId: string): boolean =>
    [...mailbox.unfinished(), ...mailbox.queued()].some(
      (ctx) =>
        ctx.channelId === channelId &&
        (ctx.delivery.status === "queued" ||
          ctx.delivery.status === "starting" ||
          ctx.delivery.status === "running"),
    );
  const settleGeminiLiveChannelOps = (
    channelId: string,
    detail?: {
      readonly status?: string;
      readonly text?: string | null;
      readonly turnId?: string;
    },
  ): void => {
    if (geminiLiveChannelOps.size === 0) return;
    const exists = Boolean(channelService && channelService.store.exists(channelId));
    const archived = exists ? channelService.store.get(channelId).archived : false;
    const activeDeliveries = exists ? hasActiveChannelDelivery(channelId) : false;
    const tasks = exists ? channelService.store.tasks(channelId) : [];
    const hasOpenTask = tasks.some(
      (task) => task.state === "running" || task.state === "queued" || task.state === "waiting",
    );
    for (const [opId, pending] of Array.from(geminiLiveChannelOps.entries())) {
      if (pending.channelId !== channelId) continue;
      if (!exists || archived) {
        deleteGeminiLiveChannelOp(opId);
        agentExtras.recordGeminiLiveReply(channelId, opId, {
          success: false,
          text: "The channel is no longer available.",
          ...(detail?.turnId ? { turnId: detail.turnId } : {}),
        });
        continue;
      }
      const reply = findChannelReplyAfter(channelId, pending.afterSequence);
      if (reply) {
        deleteGeminiLiveChannelOp(opId);
        agentExtras.recordGeminiLiveReply(channelId, opId, reply);
        continue;
      }
      const terminalFailure = findTerminalChannelFailureAfter(channelId, pending.afterSequence);
      if (terminalFailure) {
        deleteGeminiLiveChannelOp(opId);
        agentExtras.recordGeminiLiveReply(channelId, opId, {
          success: false,
          text: terminalFailure.text,
          ...(terminalFailure.turnId ? { turnId: terminalFailure.turnId } : {}),
        });
        continue;
      }
      if (!activeDeliveries) {
        const hasLaterMessage = channelService.store
          .messages(channelId)
          .some((msg) => msg.sequence > pending.afterSequence);
        const terminalDeliveryEnded =
          detail?.status === "failed" ||
          detail?.status === "interrupted" ||
          detail?.status === "cancelled" ||
          (detail?.status === "completed" &&
            (detail.text === null ||
              detail.text === undefined ||
              detail.text.trim().length === 0 ||
              detail.text.trim() === "[[no-update]]" ||
              detail.text.trim().toLowerCase() === "[silent]"));
        if (terminalDeliveryEnded || (!hasOpenTask && hasLaterMessage && tasks.length > 0)) {
          deleteGeminiLiveChannelOp(opId);
          agentExtras.recordGeminiLiveReply(channelId, opId, {
            success: false,
            text:
              detail?.text &&
              detail.text.trim().length > 0 &&
              detail.text.trim() !== "[[no-update]]" &&
              detail.text.trim().toLowerCase() !== "[silent]"
                ? detail.text
                : "The channel turn ended without a reply.",
            ...(detail?.turnId ? { turnId: detail.turnId } : {}),
          });
        }
      }
    }
  };
  let codeScreenAskHandler:
    | ((input: {
        readonly prompt: string;
        readonly windowTitle?: string | null;
        readonly attachmentDraftIds: readonly string[];
        readonly attachments?: readonly AttachmentSummary[];
      }) => Effect.Effect<
        { readonly accepted: boolean; readonly deliveryId?: string },
        OpenBotChannelError
      >)
    | null = null;
  let mcpBotMutator: {
    readonly create: (input: {
      readonly name: string;
      readonly title: string;
      readonly description: string;
      readonly avatarSeed?: string | undefined;
      readonly avatarHue?: OpenBotAvatarHue | null | undefined;
      readonly workspaceOnly?: boolean | undefined;
      readonly sectionId?: string | null | undefined;
      readonly modelSelection?: ModelSelection | undefined;
    }) => Effect.Effect<ReturnType<BotRegistry["list"]>[number], OpenBotChannelError>;
    readonly update: (input: {
      readonly agentId: string;
      readonly name?: string;
      readonly title?: string;
      readonly description?: string;
      readonly model?: string;
      readonly reasoningEffort?: string | undefined;
    }) => Effect.Effect<ReturnType<BotRegistry["list"]>[number], OpenBotChannelError>;
  } | null = null;
  const mcpAgentEventListeners = new Set<() => void>();
  const notifyMcpAgentEvent = () => {
    for (const listener of mcpAgentEventListeners) {
      try {
        listener();
      } catch {
        // Listener errors must never disrupt delivery recording.
      }
    }
  };
  const stmtUpsertTurnCost = database.connection.prepare(
    `INSERT INTO t3_openbot_turn_costs (agent_id, turn_id, cost_usd, recorded_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(agent_id, turn_id) DO UPDATE SET cost_usd = excluded.cost_usd, recorded_at = excluded.recorded_at`,
  );
  const stmtReadTurnCost = database.connection.prepare(
    `SELECT cost_usd FROM t3_openbot_turn_costs WHERE agent_id = ? AND turn_id = ?`,
  );
  const turnCosts = new Map<string, number>();
  const recordTurnCost = (agentId: string, turnId: string, costUsd: number) => {
    if (!Number.isFinite(costUsd) || costUsd < 0) return;
    const key = `${agentId}:${turnId}`;
    turnCosts.delete(key);
    turnCosts.set(key, costUsd);
    if (turnCosts.size > 2_000) {
      const oldest = turnCosts.keys().next().value;
      if (oldest !== undefined) turnCosts.delete(oldest);
    }
    try {
      stmtUpsertTurnCost.run(agentId, turnId, costUsd, DateTime.formatIso(DateTime.nowUnsafe()));
    } catch {
      // Ignore persistence errors if database is closing.
    }
  };
  const readTurnCost = (agentId: string, turnId: string): number | null => {
    const key = `${agentId}:${turnId}`;
    const cached = turnCosts.get(key);
    if (cached !== undefined) return cached;
    try {
      const row = stmtReadTurnCost.get(agentId, turnId) as { cost_usd?: unknown } | undefined;
      if (row && typeof row.cost_usd === "number" && Number.isFinite(row.cost_usd)) {
        turnCosts.set(key, row.cost_usd);
        return row.cost_usd;
      }
    } catch {
      // Ignore read errors.
    }
    return null;
  };
  let askUiHandle: Effect.Success<ReturnType<typeof makeBotAskUi>> | null = null;
  let archivedThreadsHandle: Effect.Success<ReturnType<typeof makeBotArchivedThreads>> | null =
    null;
  let contextCompactor: ((threadId: string, key: string) => Effect.Effect<void>) | null = null;
  const askUi = yield* Effect.acquireRelease(
    makeBotAskUi(
      () => {
        runSync(PubSub.publish(events, { type: "askUi" }));
        notifyMcpAgentEvent();
      },
      {
        onCreated: Effect.fn("OpenBot.askUiCreated")(function* (request) {
          yield* externalImBridge
            .surfaceApproval({
              kind: "askUi",
              requestId: request.requestId,
              agentId: request.agentId,
              threadId: request.threadId ?? null,
              title: request.title,
              message: request.message,
              approveLabel: request.actions[0]?.label ?? "Approve",
              declineLabel:
                request.actions.find((a) => a.id === "cancel")?.label ??
                request.actions[1]?.label ??
                "Cancel",
              danger: request.danger,
              resolve: (decision) =>
                askUiHandle
                  ? (decision === "accept"
                      ? askUiHandle.action({
                          _tag: "respond",
                          requestId: request.requestId,
                          actionId: request.actions[0]?.id ?? "confirm",
                          values: {},
                        })
                      : askUiHandle.action({
                          _tag: "skip",
                          requestId: request.requestId,
                        })
                    ).pipe(Effect.asVoid, Effect.ignore)
                  : Effect.void,
            })
            .pipe(Effect.asVoid);
        }),
        onResolved: (request, decision) =>
          externalImBridge.markApprovalResolvedExternally(
            "askUi",
            request.requestId,
            decision.status === "answered" ? "✅ Answered in app" : "❌ Dismissed in app",
          ),
      },
    ),
    (created) => created.close(),
  );
  askUiHandle = askUi;
  const githubMcpProxy = yield* makeGitHubMcpProxy({
    github,
    allowedReposForAgent: (agentId) => {
      if (agentId !== "code" && !bots.get(agentId)) return [];
      return github.allowedReposForAgent(agentId);
    },
  });
  github.onDisconnect(() => {
    githubMcpProxy.clearPages();
    seenGitHubWatchEventIds.clear();
  });
  github.onAccessChange((event) => {
    if (event.kind === "disconnected") {
      seenGitHubWatchEventIds.clear();
      return;
    }
    if (watchedGitHubRepositories.size > 0 && github.snapshot().connected) {
      runFork(
        Effect.forkIn(syncWatchedGitHubRepositories().pipe(Effect.asVoid, Effect.ignore), scope),
      );
    }
  });
  const agentTasks = yield* makeBotAgentTasks(database, {
    changed: () => runSync(PubSub.publish(events, { type: "agentTasks" })),
    onTaskEvent: () => notifyMcpAgentEvent(),
    agentExists: (agentId) => bots.has(agentId),
    fork: (work) => {
      runSync(Effect.forkIn(work, scope));
    },
    isSourceThreadBusy: (sourceThreadId, agentId) =>
      Effect.sync(() => {
        const linkedT3 = links.get(sourceThreadId)?.t3ThreadId;
        if (delivery.busy(agentId, sourceThreadId)) return true;
        if (linkedT3 !== undefined && delivery.busy(agentId, linkedT3)) return true;
        return mailbox
          .unfinished()
          .some(
            (ctx) =>
              ctx.delivery.recipientAgentId === agentId &&
              ctx.delivery.status === "running" &&
              (ctx.taskId === sourceThreadId ||
                (linkedT3 !== undefined && ctx.taskId === linkedT3)),
          );
      }),
    copyBranchAttachment: Effect.fn("OpenBot.agentTaskCopyAttachment")(function* ({
      attachmentId,
    }) {
      const resolved = yield* mailbox
        .resolveAttachment(attachmentId)
        .pipe(Effect.orElseSucceed(() => null));
      if (!resolved) return null;
      const copyId = `openbot-branch-${yield* random.uuidV4()}`;
      const ext = path.extname(resolved.name || resolved.path);
      const targetDir = path.join(config.attachmentsDir, "openbot-branch-copies");
      const targetPath = path.join(targetDir, `${copyId}${ext}`);
      yield* fs.makeDirectory(targetDir, { recursive: true }).pipe(Effect.ignore);
      const copied = yield* fs.copyFile(resolved.path, targetPath).pipe(
        Effect.as(true),
        Effect.orElseSucceed(() => false),
      );
      if (!copied) return null;
      const summary = { ...resolved, id: copyId };
      const { path: _ignored, ...storedSummary } = summary;
      const encodedSummary = yield* encodeUnknownJson(storedSummary).pipe(
        Effect.orElseSucceed(() => "{}"),
      );
      database.connection
        .prepare(
          "INSERT OR REPLACE INTO t3_channel_attachments (attachment_id, path, summary_json) VALUES (?, ?, ?)",
        )
        .run(copyId, targetPath, encodedSummary);
      return copyId;
    }),
    generateTitle: Effect.fn("OpenBot.agentTaskGenerateTitle")(function* ({ agentId, brief }) {
      if (safeMode.isActive()) return null;
      const trimmed = brief.trim();
      if (!trimmed) return null;
      const bot = bots.profile(agentId);
      const modelSelection =
        bot?.modelSelection ??
        settings.textGenerationModelSelection ??
        bots.workflowSelection({ provider: null, model: null, effort: null });
      if (!modelSelection) return null;
      const generated = yield* textGeneration
        .generateThreadTitle({
          cwd: bot?.workspacePath ?? config.cwd,
          message: trimmed,
          modelSelection: modelSelection as Parameters<
            typeof textGeneration.generateThreadTitle
          >[0]["modelSelection"],
        })
        .pipe(
          Effect.timeoutOption("20 seconds"),
          Effect.orElseSucceed(() => Option.none()),
        );
      if (Option.isNone(generated)) return null;
      const title = generated.value.title.trim();
      return title.length > 0 ? title : null;
    }),
    showTaskPages: Effect.fn("OpenBot.agentTaskShowPages")(function* ({ task, turnId }) {
      const pages = dashboardPages.store
        .getSnapshot()
        .pages.filter((page) => page.agentId === task.agentId && page.updatedAt >= task.createdAt);
      if (pages.length === 0) return;
      const lines = pages.map((page) => {
        const url = page.published?.siteId
          ? `/api/openbot/pages/${encodeURIComponent(page.published.siteId)}`
          : null;
        return url ? `- ${page.title}: ${url}` : `- ${page.title}`;
      });
      yield* mailbox
        .enqueue({
          sender: { kind: "agent", agentId: task.agentId },
          senderTaskId: task.id,
          recipientAgentIds: [task.agentId],
          text: `Task "${task.title}" updated dashboard page(s):\n${lines.join("\n")}`,
          replyToMessageId: null,
          expectsReply: false,
          idempotencyKey: `task-pages:${task.id}:${turnId}`,
        })
        .pipe(
          Effect.tap(() => Effect.sync(() => delivery.schedule(task.agentId))),
          Effect.ignore,
        );
      runSync(PubSub.publish(events, { type: "dashboardPages" }));
    }),
    reportTaskToMainChat: Effect.fn("OpenBot.agentTaskReportMain")(function* ({
      task,
      turnId,
      status,
      answer,
      direct,
      heldRequestIds,
    }) {
      const baseSummary =
        status === "completed"
          ? direct && answer.length > 0
            ? answer
            : answer.length > 0
              ? `Task "${task.title}" completed:\n\n${answer}`
              : `Task "${task.title}" completed.`
          : status === "failed"
            ? `Task "${task.title}" failed${task.error ? `: ${task.error}` : "."}`
            : `Task "${task.title}" was interrupted.`;
      const summaryText =
        status === "completed" && heldRequestIds.length > 0
          ? `${baseSummary}\n\nHeld teammate request(s) awaiting reply: ${heldRequestIds.join(", ")}.`
          : baseSummary;
      const reportEnqueue: Parameters<MailboxStore["enqueue"]>[0] & {
        readonly heldRequestIds?: ReadonlyArray<string>;
      } = {
        sender: { kind: "agent", agentId: task.agentId },
        senderTaskId: task.id,
        ...(heldRequestIds.length > 0 ? { heldRequestIds: [...heldRequestIds] } : {}),
        recipientAgentIds: [task.agentId],
        text: summaryText,
        replyToMessageId: null,
        expectsReply: false,
        idempotencyKey: `task-report:${turnId}`,
      };
      yield* mailbox.enqueue(reportEnqueue).pipe(
        Effect.tap(() => Effect.sync(() => delivery.schedule(task.agentId))),
        Effect.ignore,
      );
    }),
    releaseHeldRequests: Effect.fn("OpenBot.agentTaskReleaseHeld")(function* ({
      task,
      requestIds,
    }) {
      if (requestIds.length === 0) return;
      const key = `task-release:${task.id}:${[...requestIds].sort().join(",")}`;
      const releaseEnqueue: Parameters<MailboxStore["enqueue"]>[0] & {
        readonly heldRequestIds?: ReadonlyArray<string>;
      } = {
        sender: { kind: "agent", agentId: task.agentId },
        senderTaskId: task.id,
        heldRequestIds: [...requestIds],
        recipientAgentIds: [task.agentId],
        text: `Task "${task.title}" ended without replying to held teammate request(s): ${requestIds.join(", ")}.`,
        replyToMessageId: null,
        expectsReply: false,
        idempotencyKey: key,
      };
      yield* mailbox.enqueue(releaseEnqueue).pipe(
        Effect.tap(() => Effect.sync(() => delivery.schedule(task.agentId))),
        Effect.ignore,
      );
    }),
    readSourceThreadMessages: Effect.fn("OpenBot.agentTaskReadSource")(
      function* (sourceThreadId, agentId) {
        const bot = bots.get(agentId);
        if (!bot) return [];
        const chat = yield* delivery
          .chatMessages(bot.projectId, ThreadId.make(sourceThreadId), "latest")
          .pipe(Effect.orElseSucceed(() => null));
        if (!chat) return [];
        return chat.messages.map((item) => ({
          id: item.id,
          role: item.author === "assistant" ? ("assistant" as const) : ("user" as const),
          text: item.text,
          createdAt: item.createdAt,
        }));
      },
    ),
    enqueueTurn: Effect.fn("OpenBot.agentTaskEnqueue")(function* (input) {
      const receipt = yield* mailbox
        .enqueue({
          sender:
            input.senderKind === "agent"
              ? { kind: "agent", agentId: input.agentId }
              : { kind: "user" },
          recipientAgentIds: [input.agentId],
          text: input.text,
          draftIds: [...input.attachmentDraftIds],
          replyToMessageId: input.replyToMessageId ?? null,
          taskId: input.taskId,
          ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
        })
        .pipe(
          Effect.mapError(
            (error) =>
              new OpenBotChannelError({
                reason: "failed",
                message: `Could not enqueue agent task turn: ${String(error.cause)}`,
              }),
          ),
        );
      delivery.schedule(input.agentId);
      const first = receipt.deliveries[0];
      return first?.id ? { deliveryId: first.id, messageId: receipt.messageId } : {};
    }),
    stopTurn: Effect.fn("OpenBot.agentTaskStop")(function* (input) {
      const linkedThreadId = links.get(`openbot:task:${input.taskId}`)?.t3ThreadId;
      const activeDeliveries = [...mailbox.unfinished(), ...mailbox.queued()].filter(
        (ctx) =>
          ctx.delivery.recipientAgentId === input.agentId &&
          (ctx.taskId === input.taskId ||
            ctx.delivery.id === input.taskId ||
            (linkedThreadId !== undefined && ctx.taskId === linkedThreadId)),
      );
      for (const ctx of activeDeliveries) {
        if (ctx.delivery.status === "queued") {
          mailbox.cancelNow(input.agentId, ctx.delivery.id);
        } else if (ctx.delivery.status === "running" && ctx.delivery.turnId) {
          const targetThreadId = linkedThreadId ?? ctx.taskId;
          if (targetThreadId) {
            yield* delivery.interruptTask(targetThreadId, ctx.delivery.turnId).pipe(Effect.ignore);
          }
        }
      }
    }),
  });
  const geminiLiveDeliveryIds = new Set<string>();
  const turnAnswers = new Map<string, string>();
  const recordTurnAnswer = (agentId: string, turnId: string, text: string) => {
    const key = `${agentId}:${turnId}`;
    turnAnswers.delete(key);
    turnAnswers.set(key, text);
    if (turnAnswers.size > 1_000) {
      const oldest = turnAnswers.keys().next().value;
      if (oldest !== undefined) turnAnswers.delete(oldest);
    }
  };
  agentExtras.bindHooks({
    resolveAgent: (agentId) => {
      if (agentId === "code") {
        const codeAgent = { id: "code", name: "Code", workspacePath: config.cwd };
        return codeAgent;
      }
      const bot = bots.get(agentId);
      if (bot) {
        return { id: bot.id, name: bot.name, workspacePath: bot.workspacePath };
      }
      if (service.store.exists(agentId)) {
        const channel = service.store.get(agentId);
        return { id: channel.id, name: channel.name };
      }
      return null;
    },
    sendToAgent: Effect.fn("OpenBot.agentExtrasSendToAgent")(function* (input) {
      const prompt = input.text || input.request;
      if (input.agentId === "code") {
        if (codeVoiceHandler) {
          const deliveryId = yield* codeVoiceHandler({
            prompt,
            shown: input.shown,
            request: input.request,
          });
          geminiLiveDeliveryIds.add(deliveryId);
          return deliveryId;
        }
        if (codeScreenAskHandler) {
          const outcome = yield* codeScreenAskHandler({
            prompt,
            windowTitle: null,
            attachmentDraftIds: [],
            attachments: [],
          });
          const deliveryId = outcome.deliveryId ?? (yield* random.uuidV4());
          geminiLiveDeliveryIds.add(deliveryId);
          return deliveryId;
        }
        return yield* new OpenBotChannelError({
          reason: "refused",
          message: "Code session voice handler is not available on this server.",
        });
      }
      if (bots.get(input.agentId)) {
        const receipt = yield* mailbox
          .enqueue({
            sender: { kind: "user" },
            recipientAgentIds: [input.agentId],
            text: prompt,
            draftIds: [],
            replyToMessageId: null,
          })
          .pipe(
            Effect.mapError(
              (error) =>
                new OpenBotChannelError({
                  reason: "failed",
                  message: `Could not send voice request to agent: ${String(error.cause)}`,
                }),
            ),
          );
        const deliveryId = receipt.deliveries[0]?.id;
        if (!deliveryId) {
          return yield* new OpenBotChannelError({
            reason: "failed",
            message: "Voice request did not produce a delivery.",
          });
        }
        geminiLiveDeliveryIds.add(deliveryId);
        delivery.schedule(input.agentId);
        return deliveryId;
      }
      if (service.store.exists(input.agentId)) {
        const opId = yield* random.uuidV4();
        const existingMessages = service.store.messages(input.agentId);
        const afterSequence = existingMessages.at(-1)?.sequence ?? 0;
        const createdAtMs = yield* Clock.currentTimeMillis;
        const timeoutFiber = yield* Effect.sleep(
          Duration.millis(GEMINI_LIVE_CHANNEL_OP_TIMEOUT_MS),
        ).pipe(
          Effect.andThen(
            Effect.sync(() => {
              if (!geminiLiveChannelOps.has(opId)) return;
              geminiLiveChannelOps.delete(opId);
              agentExtras.recordGeminiLiveReply(input.agentId, opId, {
                success: false,
                text: "The channel turn timed out without a reply.",
              });
            }),
          ),
          Effect.forkIn(scope),
        );
        geminiLiveChannelOps.set(opId, {
          channelId: input.agentId,
          afterSequence,
          createdAtMs,
          timeoutFiber,
        });
        yield* service
          .command(
            {
              type: "send",
              operationId: opId,
              channelId: input.agentId,
              text: prompt,
              recipientAgentId: null,
              replyToMessageId: null,
              attachmentDraftIds: [],
            },
            input.sender ?? { id: "local", name: "Voice" },
          )
          .pipe(
            Effect.onError(() => Effect.sync(() => deleteGeminiLiveChannelOp(opId))),
            Effect.mapError(
              (error) =>
                new OpenBotChannelError({
                  reason: "failed",
                  message: `Could not send voice request to channel: ${String(error.cause)}`,
                }),
            ),
          );
        settleGeminiLiveChannelOps(input.agentId);
        return opId;
      }
      return yield* new OpenBotChannelError({
        reason: "not-found",
        message: `Unknown agent: ${input.agentId}.`,
      });
    }),
    readAgentReply: (agentId, deliveryId) => {
      const pending = geminiLiveChannelOps.get(deliveryId);
      if (pending && pending.channelId === agentId) {
        const reply = findChannelReplyAfter(agentId, pending.afterSequence);
        if (reply) {
          deleteGeminiLiveChannelOp(deliveryId);
          return reply;
        }
      }
      return null;
    },
    onScreenAsk: Effect.fn("OpenBot.agentExtrasScreenAsk")(function* (input) {
      const text = input.windowTitle
        ? `[Screen: ${input.windowTitle}]\n${input.prompt}`
        : input.prompt;
      const drafts = input.imageBase64
        ? yield* mailbox
            .prepareImportedAttachments(
              [],
              [
                {
                  name: "screen.png",
                  mimeType: input.mimeType ?? "image/png",
                  bytes: Buffer.from(input.imageBase64, "base64"),
                },
              ],
            )
            .pipe(Effect.orElseSucceed(() => [] as AttachmentSummary[]))
        : [];
      const draftIds = drafts.map((draft) => draft.id);
      if (bots.get(input.agentId)) {
        const receipt = yield* mailbox
          .enqueue({
            sender: { kind: "user" },
            recipientAgentIds: [input.agentId],
            text,
            draftIds,
            replyToMessageId: null,
          })
          .pipe(
            Effect.mapError(
              (error) =>
                new OpenBotChannelError({
                  reason: "failed",
                  message: `Could not send screen ask to agent: ${String(error.cause)}`,
                }),
            ),
          );
        const deliveryId = receipt.deliveries[0]?.id;
        delivery.schedule(input.agentId);
        return { accepted: true, ...(deliveryId ? { deliveryId } : {}) };
      }
      if (service.store.exists(input.agentId)) {
        const opId = yield* random.uuidV4();
        yield* service
          .command(
            {
              type: "send",
              operationId: opId,
              channelId: input.agentId,
              text,
              recipientAgentId: null,
              replyToMessageId: null,
              attachmentDraftIds: draftIds,
            },
            { id: "local", name: "Screen Ask" },
          )
          .pipe(
            Effect.mapError(
              (error) =>
                new OpenBotChannelError({
                  reason: "failed",
                  message: `Could not send screen ask to channel: ${String(error.cause)}`,
                }),
            ),
          );
        return { accepted: true, deliveryId: opId };
      }
      if (input.agentId === "code") {
        if (codeScreenAskHandler) {
          return yield* codeScreenAskHandler({
            prompt: text,
            windowTitle: input.windowTitle ?? null,
            attachmentDraftIds: draftIds,
            attachments: drafts,
          });
        }
        return yield* new OpenBotChannelError({
          reason: "refused",
          message: "Code session Screen Ask handler is not available on this server.",
        });
      }
      return yield* new OpenBotChannelError({
        reason: "not-found",
        message: `Unknown agent: ${input.agentId}.`,
      });
    }),
    listVoiceModels: () => {
      const models = bots.workflowModels().map((model) => ({
        provider: model.provider,
        hearsAudio: AUDIO_HEARING_PROVIDERS.has(model.provider),
      }));
      return models.length > 0
        ? models
        : [
            { provider: "codex" as const, hearsAudio: true },
            { provider: "claude" as const, hearsAudio: false },
          ];
    },
    emitAgentEvent: () => {
      runSync(PubSub.publish(events, { type: "agentExtras" }));
    },
    onGeminiLiveEvent: () => {
      runSync(PubSub.publish(events, { type: "agentExtras" }));
    },
  });

  const mcpAccess = yield* makeBotMcpAccess(
    config.stateDir,
    () => runSync(PubSub.publish(events, { type: "mcpAccess" })),
    {
      listAgents: () =>
        bots.all().map((bot) => ({
          id: bot.id,
          name: bot.name,
          computerUse: bots.computerUseAvailable(bot.id),
        })),
      mailbox,
      onAudit: auditAdmin,
    },
  );
  mcpAccessHandle = mcpAccess;
  const mcpSenderMembers = new Map<string, { id: string; name: string }>();
  const mcpMemberDeliveries = new Map<string, string[]>();
  for (const row of database.connection
    .prepare("SELECT message_id, sender_id, sender_name FROM t3_openbot_mcp_senders")
    .all() as Array<{ message_id: string; sender_id: string; sender_name: string }>) {
    mcpSenderMembers.set(row.message_id, { id: row.sender_id, name: row.sender_name });
  }
  for (const row of database.connection
    .prepare(
      "SELECT member_id, delivery_id FROM t3_openbot_mcp_member_deliveries ORDER BY created_at ASC",
    )
    .all() as Array<{ member_id: string; delivery_id: string }>) {
    const list = mcpMemberDeliveries.get(row.member_id) ?? [];
    if (!list.includes(row.delivery_id)) {
      list.push(row.delivery_id);
      mcpMemberDeliveries.set(row.member_id, list);
    }
  }
  const recordMcpSender = (
    messageId: string,
    deliveryId: string,
    sender: { id: string; name: string },
  ) => {
    mcpSenderMembers.set(messageId, sender);
    const list = mcpMemberDeliveries.get(sender.id) ?? [];
    if (!list.includes(deliveryId)) {
      list.push(deliveryId);
      mcpMemberDeliveries.set(sender.id, list);
    }
    const nowIso = DateTime.formatIso(DateTime.nowUnsafe());
    try {
      database.connection
        .prepare(
          "INSERT OR REPLACE INTO t3_openbot_mcp_senders (message_id, sender_id, sender_name, created_at) VALUES (?, ?, ?, ?)",
        )
        .run(messageId, sender.id, sender.name, nowIso);
      database.connection
        .prepare(
          "INSERT OR IGNORE INTO t3_openbot_mcp_member_deliveries (member_id, delivery_id, created_at) VALUES (?, ?, ?)",
        )
        .run(sender.id, deliveryId, nowIso);
    } catch {
      // In-memory map remains authoritative for the active process if disk write fails.
    }
  };
  const resolveTurnAnswer = (agentId: string, turnId: string): string | null => {
    const cached = turnAnswers.get(`${agentId}:${turnId}`);
    if (cached !== undefined) return cached;
    for (const channelId of service.store.ids()) {
      const ctx = service.store.contexts(channelId).find((entry) => entry.agentId === agentId);
      if (!ctx) continue;
      const snap = database.readTurnConversation(agentId, ctx.threadId, turnId);
      const last = snap.messages.findLast(
        (message) =>
          message.turnId === turnId &&
          message.author === "assistant" &&
          message.text.trim().length > 0,
      );
      if (last) return last.text;
    }
    return null;
  };
  const resolveTurnFiles = (agentId: string, turnId: string): AttachmentSummary[] => {
    for (const channelId of service.store.ids()) {
      const ctx = service.store.contexts(channelId).find((entry) => entry.agentId === agentId);
      if (!ctx) continue;
      const snap = database.readTurnConversation(agentId, ctx.threadId, turnId);
      const attachments = snap.messages.flatMap((message) =>
        message.turnId === turnId && message.author === "assistant"
          ? (message.attachments ?? [])
          : [],
      );
      if (attachments.length > 0) return attachments;
    }
    return [];
  };
  const mcpSendMessage = Effect.fn("OpenBot.mcpSendMessage")(function* (
    input: {
      agentId: string;
      text: string;
      attachmentDraftIds?: string[];
      replyToMessageId?: string | null;
      clientMessageId?: string;
      taskId?: string;
    },
    sender?: { id: string; name: string },
  ) {
    if (!bots.get(input.agentId)) {
      return yield* Effect.fail({ cause: new Error(`Unknown bot: ${input.agentId}`) });
    }
    const idempotencyKey = input.clientMessageId
      ? userSendKey(sender, input.agentId, input.clientMessageId)
      : undefined;
    const resolvedTaskId = input.taskId
      ? (mailbox.taskIdForDelivery(input.taskId) ??
        (mailbox.getDelivery(input.taskId) ? undefined : input.taskId))
      : undefined;
    if (
      !resolvedTaskId &&
      meetHandle &&
      (meetCommand({
        text: input.text,
        attachmentDraftIds: input.attachmentDraftIds,
        replyToMessageId: input.replyToMessageId,
      }) ||
        isMeetRetryMessage({
          text: input.text,
          attachmentDraftIds: input.attachmentDraftIds,
          replyToMessageId: input.replyToMessageId,
        }))
    ) {
      const meetResult = yield* meetHandle
        .handleCommand({
          agentId: input.agentId,
          text: input.text,
          attachmentDraftIds: input.attachmentDraftIds,
          replyToMessageId: input.replyToMessageId,
          ...(sender?.id ? { senderId: sender.id } : {}),
        })
        .pipe(Effect.mapError((error) => ({ cause: new Error(error.message) })));
      if (meetResult.handled) {
        runSync(PubSub.publish(events, { type: "meet" }));
        runSync(PubSub.publish(events, { type: "botMessages", botId: input.agentId }));
        return {
          messageId: meetResult.call?.id ?? (yield* random.uuidV4()),
          deliveries: [],
        };
      }
    }
    const existingAgentTask = resolvedTaskId ? agentTasks.get(resolvedTaskId) : null;
    if (existingAgentTask && existingAgentTask.agentId === input.agentId) {
      yield* agentTasks
        .action({
          _tag: "message",
          agentId: input.agentId,
          taskId: existingAgentTask.id,
          text: input.text,
          ...(input.attachmentDraftIds
            ? { attachmentDraftIds: [...input.attachmentDraftIds] }
            : {}),
        })
        .pipe(Effect.mapError((error) => ({ cause: new Error(error.message) })));
      const tracked = agentTasks.latestDelivery(existingAgentTask.id);
      const deliveryCtx = tracked ? mailbox.getDelivery(tracked.deliveryId) : null;
      if (tracked && sender) {
        recordMcpSender(tracked.messageId ?? tracked.deliveryId, tracked.deliveryId, sender);
      }
      return {
        messageId: tracked?.messageId ?? deliveryCtx?.delivery.messageId ?? existingAgentTask.id,
        deliveries: deliveryCtx ? [deliveryCtx.delivery] : [],
      };
    }
    const receipt = yield* mailbox
      .enqueue({
        sender: { kind: "user" },
        recipientAgentIds: [input.agentId],
        text: input.text,
        draftIds: input.attachmentDraftIds ? [...input.attachmentDraftIds] : [],
        replyToMessageId: input.replyToMessageId ?? null,
        ...(resolvedTaskId ? { taskId: resolvedTaskId } : {}),
        ...(idempotencyKey ? { idempotencyKey } : {}),
      })
      .pipe(Effect.mapError((error) => ({ cause: error.cause })));
    const first = receipt.deliveries[0];
    if (first && sender) {
      recordMcpSender(receipt.messageId, first.id, sender);
    }
    delivery.schedule(input.agentId);
    return receipt;
  });
  const stopMcpTask = Effect.fn("OpenBot.mcpStopTask")(function* (input: {
    agentId: string;
    taskId: string;
  }) {
    const taskForInput = agentTasks.get(input.taskId);
    const linkedInputThreadId = links.get(
      taskForInput?.threadId ?? `openbot:task:${input.taskId}`,
    )?.t3ThreadId;
    const activeDeliveries = [...mailbox.unfinished(), ...mailbox.queued()].filter(
      (ctx) =>
        ctx.delivery.recipientAgentId === input.agentId &&
        (ctx.taskId === input.taskId ||
          ctx.delivery.id === input.taskId ||
          (linkedInputThreadId !== undefined && ctx.taskId === linkedInputThreadId)),
    );
    for (const ctx of activeDeliveries) {
      if (ctx.delivery.status === "queued") {
        mailbox.cancelNow(input.agentId, ctx.delivery.id);
      } else if (ctx.delivery.status === "running" && ctx.delivery.turnId) {
        const deliveryTask = ctx.taskId ? agentTasks.get(ctx.taskId) : null;
        const targetThreadId =
          (deliveryTask ? links.get(deliveryTask.threadId)?.t3ThreadId : undefined) ??
          (ctx.taskId ? links.get(`openbot:task:${ctx.taskId}`)?.t3ThreadId : undefined) ??
          linkedInputThreadId ??
          ctx.taskId;
        if (targetThreadId) {
          yield* delivery
            .interruptTask(targetThreadId, ctx.delivery.turnId)
            .pipe(Effect.mapError((error) => ({ cause: error.cause })));
        }
      }
    }
  });
  const workflowReadStore = new WorkflowStore({
    database,
    nextDueAt: workflowScheduleDueAt(adminPolicies.effectiveTimezone),
  });
  const sqlClientOpt = yield* Effect.serviceOption(SqlClient.SqlClient);
  const initialSelfUpdateOpt = yield* Effect.serviceOption(ServerSelfUpdate.ServerSelfUpdate);
  const initialNpmReleaseOpt = yield* Effect.serviceOption(NpmRelease.NpmRelease);
  const initialLauncherOpt = yield* Effect.serviceOption(
    ServiceLauncherClient.ServiceLauncherClient,
  );
  let boundSelfUpdate: ServerSelfUpdate.ServerSelfUpdate["Service"] | null =
    Option.getOrNull(initialSelfUpdateOpt);
  let boundNpmRelease: NpmRelease.NpmRelease["Service"] | null =
    Option.getOrNull(initialNpmReleaseOpt);
  let boundLauncherManaged: boolean =
    Option.isSome(initialLauncherOpt) && initialLauncherOpt.value.managed;
  let botDmOrchestratorHooks: OpenBotDmOrchestratorHooks | null = null;

  const currentServerVersion = packageJson.version;
  const serverReleaseMethod = (): "self-update" | "host-manager" | "manual" | "unavailable" => {
    if (config.mode === "desktop") return "host-manager";
    if (boundLauncherManaged) return "self-update";
    if (boundNpmRelease !== null) return "manual";
    return "unavailable";
  };
  const canScheduleRemoteUpdate = () =>
    boundSelfUpdate !== null && (config.mode === "desktop" || boundLauncherManaged);

  let hostReleaseState: {
    currentVersion: string;
    latestVersion: string | null;
    phase: "idle" | "checking" | "available" | "up-to-date" | "error" | "unavailable";
    method:
      | "self-update"
      | "host-manager"
      | "hosted"
      | "system"
      | "container"
      | "manual"
      | "unavailable";
  } = {
    currentVersion: currentServerVersion,
    latestVersion: null,
    phase: boundNpmRelease !== null ? "idle" : "unavailable",
    method: serverReleaseMethod(),
  };
  let hostUpdatePhase:
    | "idle"
    | "checking"
    | "downloading"
    | "ready"
    | "installing"
    | "up-to-date"
    | "error"
    | "unsupported" = canScheduleRemoteUpdate() ? "idle" : "unsupported";
  let hostUpdateProgress: number | null = null;
  let hostUpdateErrorCode: "check_failed" | "download_failed" | "install_failed" | null = null;
  let scheduledUpdateRestart: {
    requestedBy: string | null;
    mode: "when-idle";
    waitingFor: string[];
  } | null = null;
  let scheduledUpdateFiber: Fiber.Fiber<void, never> | null = null;

  const hostUpdateSnapshot = () => ({
    phase: hostUpdatePhase,
    currentVersion: currentServerVersion,
    availableVersion:
      hostReleaseState.phase === "available" ? hostReleaseState.latestVersion : null,
    progress: hostUpdateProgress,
    errorCode: hostUpdateErrorCode,
    remoteUpdates: canScheduleRemoteUpdate() ? ("allowed" as const) : ("disabled" as const),
    autoDownload: false,
    autoInstall: false,
    restart: scheduledUpdateRestart
      ? {
          requestedBy: scheduledUpdateRestart.requestedBy,
          mode: scheduledUpdateRestart.mode,
          waitingFor: [...scheduledUpdateRestart.waitingFor],
        }
      : null,
  });

  const hostReleaseSnapshot = () => ({
    currentVersion: hostReleaseState.currentVersion,
    latestVersion: hostReleaseState.latestVersion,
    phase: hostReleaseState.phase,
    method: serverReleaseMethod(),
  });

  const checkHostRelease = Effect.fn("OpenBot.mcpReleaseCheck")(function* () {
    const method = serverReleaseMethod();
    if (boundNpmRelease === null) {
      hostReleaseState = {
        currentVersion: currentServerVersion,
        latestVersion: null,
        phase: "unavailable",
        method,
      };
      return hostReleaseSnapshot();
    }
    hostReleaseState = {
      ...hostReleaseState,
      phase: "checking",
      method,
    };
    const channel = cliReleaseChannelOf(currentServerVersion);
    const spec = channel === "nightly" ? "nightly" : "latest";
    const fetched = yield* boundNpmRelease.get({ spec }).pipe(Effect.result);
    if (Result.isFailure(fetched)) {
      hostReleaseState = {
        ...hostReleaseState,
        phase: "error",
        method,
      };
      hostUpdateErrorCode = "check_failed";
      if (canScheduleRemoteUpdate()) hostUpdatePhase = "error";
      return hostReleaseSnapshot();
    }
    const release = fetched.success;
    if (release === null) {
      hostReleaseState = {
        currentVersion: currentServerVersion,
        latestVersion: null,
        phase: "up-to-date",
        method,
      };
      hostUpdateErrorCode = null;
      if (canScheduleRemoteUpdate()) hostUpdatePhase = "up-to-date";
      return hostReleaseSnapshot();
    }
    const isNewer = compareExactServiceVersions(release.version, currentServerVersion) > 0;
    hostReleaseState = {
      currentVersion: currentServerVersion,
      latestVersion: release.version,
      phase: isNewer ? "available" : "up-to-date",
      method,
    };
    hostUpdateErrorCode = null;
    if (canScheduleRemoteUpdate()) {
      hostUpdatePhase = isNewer ? "ready" : "up-to-date";
    }
    return hostReleaseSnapshot();
  });

  const cancelScheduledHostUpdate = () => {
    const activeFiber = scheduledUpdateFiber;
    scheduledUpdateFiber = null;
    if (activeFiber !== null) {
      runSync(Effect.forkIn(Fiber.interrupt(activeFiber), scope));
    }
    scheduledUpdateRestart = null;
    if (canScheduleRemoteUpdate()) {
      hostUpdatePhase = hostReleaseState.phase === "available" ? "ready" : "idle";
    }
    return hostUpdateSnapshot();
  };

  const requestHostUpdateWhenIdle = Effect.fn("OpenBot.mcpUpdateRequestWhenIdle")(
    function* (member: { readonly id: string; readonly name: string }) {
      if (!canScheduleRemoteUpdate() || boundSelfUpdate === null) {
        return yield* new OpenBotChannelError({
          reason: "refused",
          message: "Server update scheduling is not available on this host.",
        });
      }
      const targetVersion = hostReleaseState.latestVersion;
      if (hostReleaseState.phase !== "available" || !targetVersion) {
        return yield* new OpenBotChannelError({
          reason: "refused",
          message: "No newer server version is available to schedule.",
        });
      }
      const selfUpdate = boundSelfUpdate;
      const waitingFor = [
        ...new Set(mailbox.unfinished().map((ctx) => ctx.delivery.recipientAgentId)),
      ];
      scheduledUpdateRestart = {
        requestedBy: member.name || member.id,
        mode: "when-idle",
        waitingFor,
      };
      const updateJob = Effect.gen(function* () {
        while (scheduledUpdateRestart !== null) {
          const busyAgents = [
            ...new Set(mailbox.unfinished().map((ctx) => ctx.delivery.recipientAgentId)),
          ];
          if (busyAgents.length === 0) break;
          scheduledUpdateRestart = {
            ...scheduledUpdateRestart,
            waitingFor: busyAgents,
          };
          yield* Effect.sleep("500 millis");
        }
        if (scheduledUpdateRestart === null) return;
        hostUpdatePhase = "downloading";
        hostUpdateProgress = 0;
        hostUpdateErrorCode = null;
        const outcome = yield* selfUpdate
          .update({ targetVersion }, (stage) =>
            Effect.sync(() => {
              if (stage === "downloading") {
                hostUpdatePhase = "downloading";
                hostUpdateProgress = 50;
              } else if (stage === "installing") {
                hostUpdatePhase = "installing";
                hostUpdateProgress = 90;
              }
            }),
          )
          .pipe(Effect.result);
        scheduledUpdateFiber = null;
        if (Result.isFailure(outcome)) {
          hostUpdatePhase = "error";
          hostUpdateErrorCode = "install_failed";
          scheduledUpdateRestart = null;
        } else {
          hostUpdatePhase = "installing";
          hostUpdateProgress = 100;
        }
      }).pipe(Effect.ignore);
      scheduledUpdateFiber = yield* Effect.forkIn(updateJob, scope);
      return hostUpdateSnapshot();
    },
  );

  const bindServerUpdate = (hooks: OpenBotServerUpdateHooks): void => {
    if (hooks.selfUpdate !== undefined) boundSelfUpdate = hooks.selfUpdate;
    if (hooks.npmRelease !== undefined) boundNpmRelease = hooks.npmRelease;
    if (hooks.launcherManaged !== undefined) boundLauncherManaged = hooks.launcherManaged;
    hostReleaseState = {
      ...hostReleaseState,
      method: serverReleaseMethod(),
      ...(hostReleaseState.phase === "unavailable" && boundNpmRelease !== null
        ? { phase: "idle" as const }
        : {}),
    };
    if (hostUpdatePhase === "unsupported" && canScheduleRemoteUpdate()) {
      hostUpdatePhase = hostReleaseState.phase === "available" ? "ready" : "idle";
    }
  };

  const escapeSqlLike = (value: string): string => value.replace(/[\\%_]/g, (ch) => `\\${ch}`);

  const SOFT_DELETED_DM_PLACEHOLDERS = new Set(["[deleted]", "[message deleted]"]);

  const mcpActionsHost = createOpenBotMcpActionsHost({
    agents: {
      listAgents: () => bots.list(),
      createAgentProfile: Effect.fn("OpenBot.mcpCreateAgentProfile")(function* (input) {
        if (!mcpBotMutator) {
          return yield* Effect.fail({
            cause: new Error("Agent creation is not bound on this host."),
          });
        }
        return yield* mcpBotMutator
          .create({
            name: input.name,
            title: input.title ?? "",
            description: input.description ?? "",
            ...(input.avatarSeed ? { avatarSeed: input.avatarSeed } : {}),
            ...(input.avatarHue !== undefined
              ? { avatarHue: input.avatarHue as OpenBotAvatarHue | null }
              : {}),
            workspaceOnly: input.workspaceOnly ?? true,
          })
          .pipe(Effect.mapError((error) => ({ cause: error })));
      }),
      updateAgent: Effect.fn("OpenBot.mcpUpdateAgent")(function* (input) {
        if (!mcpBotMutator) {
          return yield* Effect.fail({
            cause: new Error("Agent updates are not bound on this host."),
          });
        }
        return yield* mcpBotMutator
          .update({
            agentId: input.agentId,
            ...(input.name !== undefined ? { name: input.name } : {}),
            ...(input.title !== undefined ? { title: input.title } : {}),
            ...(input.description !== undefined ? { description: input.description } : {}),
            ...(input.model !== undefined ? { model: input.model } : {}),
            ...(input.reasoningEffort !== undefined
              ? { reasoningEffort: input.reasoningEffort }
              : {}),
          })
          .pipe(Effect.mapError((error) => ({ cause: error })));
      }),
      agentModels: () =>
        agentExtras.voiceAudioControl.gate(
          bots.workflowModels().map((model) => ({
            provider: model.provider,
            id: model.id,
            name: model.name,
            description: "",
            hearsAudio: AUDIO_HEARING_PROVIDERS.has(model.provider),
            defaultReasoningEffort: model.efforts[0] ?? "medium",
            supportedReasoningEfforts: model.efforts.length > 0 ? [...model.efforts] : ["medium"],
            reasoningEffortConfigurable: model.efforts.length > 0,
          })),
        ),
      readInstructions: (agentId) => {
        const bot = bots.get(agentId);
        if (!bot?.workspacePath) {
          return Promise.reject(new Error(`Unknown bot: ${agentId}`));
        }
        return runPromise(readAgentInstructionsFile(bot.workspacePath));
      },
      saveInstructions: (input) => {
        const bot = bots.get(input.agentId);
        if (!bot?.workspacePath) {
          return Promise.reject(new Error(`Unknown bot: ${input.agentId}`));
        }
        return runPromise(saveAgentInstructionsFile(bot.workspacePath, input.text, input.expected));
      },
    },
    routines: {
      listRoutines: (agentId) => agentRoutines.list(agentId),
      createRoutine: (input) => {
        const created = agentRoutines.create(input);
        runSync(PubSub.publish(events, { type: "botRoutines", botId: input.agentId }));
        return created;
      },
      listRoutineRuns: (input, withSkipped) =>
        agentRoutines.listRuns(input.agentId, input.routineId, input.limit, withSkipped),
      testRoutine: Effect.fn("OpenBot.mcpTestRoutine")(function* (input) {
        const run = yield* agentRoutines
          .test(input.agentId, input.routineId)
          .pipe(Effect.mapError((error) => ({ cause: error.cause })));
        if (!run) {
          return yield* Effect.fail({ cause: new Error("Unknown bot routine.") });
        }
        return run;
      }),
      stopRoutineRun: Effect.fn("OpenBot.mcpStopRoutineRun")(function* (input) {
        yield* agentRoutines.stopRun(input.agentId, input.routineId, input.runId);
      }),
      updateRoutine: (input) => {
        const updated = agentRoutines.update(input);
        runSync(PubSub.publish(events, { type: "botRoutines", botId: input.agentId }));
        return updated;
      },
      routineAnswer: (run) => {
        const queued = run.deliveryId ? mailbox.getDelivery(run.deliveryId)?.delivery : null;
        return queued && queued.recipientAgentId === run.agentId && queued.turnId
          ? resolveTurnAnswer(run.agentId, queued.turnId)
          : null;
      },
    },
    workflows: {
      startRun: workflows.runtime.startRun,
      run: workflows.runtime.run,
      runs: workflows.runtime.runs,
      workflowOf: workflows.runtime.workflowOf,
      stopRun: workflows.runtime.stopRun,
      setPaused: workflows.runtime.setPaused,
      list: () => workflowReadStore.list(),
      detail: (workflowId) => workflowReadStore.detail(workflowId),
    },
    chats: {
      sendMessage: mcpSendMessage,
      searchConversationMessages: Effect.fn("OpenBot.mcpSearchConversationMessages")(
        function* (query, agentId, cursor, limit) {
          const needle = query.trim();
          const cap = Math.max(1, Math.min(limit ?? 20, 50));
          const offset = cursor ? Math.max(0, Number.parseInt(cursor, 10) || 0) : 0;
          const matches: Array<{
            agentId: string;
            taskId?: string;
            message: {
              id: string;
              turnId?: string;
              author: "user" | "assistant" | "system";
              text: string;
              status: "completed";
              createdAt: string;
            };
          }> = [];
          const seenIds = new Set<string>();
          if (needle.length > 0) {
            const targetBots = agentId
              ? (() => {
                  const found = bots.get(agentId);
                  return found ? [found] : [];
                })()
              : bots.all();
            const botByProjectId = new Map(targetBots.map((bot) => [bot.projectId, bot] as const));
            const deletedByBot = new Map<string, ReadonlySet<string>>(
              targetBots.map((bot) => [bot.id, readDeletedMessageIdsForBot(bot.id)] as const),
            );
            if (Option.isSome(sqlClientOpt) && targetBots.length > 0) {
              const sql = sqlClientOpt.value;
              const likePattern = `%${escapeSqlLike(needle.toLowerCase())}%`;
              const projectIdsJson = encodeStringArrayJson(targetBots.map((bot) => bot.projectId));
              const sqlRows = yield* sql<{
                readonly messageId: string;
                readonly runId: string | null;
                readonly role: string;
                readonly createdAt: string;
                readonly text: string | null;
                readonly projectId: string;
              }>`
                SELECT
                  m.message_id AS messageId,
                  m.run_id AS runId,
                  m.role AS role,
                  m.created_at AS createdAt,
                  json_extract(m.payload_json, '$.text') AS text,
                  t.project_id AS projectId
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
              for (const row of sqlRows) {
                const bot = botByProjectId.get(row.projectId);
                if (!bot) continue;
                if (deletedByBot.get(bot.id)?.has(row.messageId)) continue;
                if (row.role !== "assistant" && row.role !== "user") continue;
                const trimmed = (row.text ?? "").trim();
                if (!trimmed || SOFT_DELETED_DM_PLACEHOLDERS.has(trimmed.toLowerCase())) continue;
                if (seenIds.has(row.messageId)) continue;
                seenIds.add(row.messageId);
                matches.push({
                  agentId: bot.id,
                  message: {
                    id: row.messageId,
                    ...(row.runId ? { turnId: row.runId } : {}),
                    author: row.role,
                    text: trimmed,
                    status: "completed",
                    createdAt: row.createdAt,
                  },
                });
              }
            }
            for (const bot of targetBots) {
              const deletedMessageIds = deletedByBot.get(bot.id) ?? new Set<string>();
              const dmHits = yield* delivery
                .searchBotDms({
                  projectId: bot.projectId,
                  query: needle,
                  limit: offset + cap + 50,
                  deletedMessageIds,
                })
                .pipe(Effect.orElseSucceed(() => []));
              for (const hit of dmHits) {
                if (seenIds.has(hit.messageId)) continue;
                seenIds.add(hit.messageId);
                matches.push({
                  agentId: bot.id,
                  message: {
                    id: hit.messageId,
                    ...(hit.turnId ? { turnId: hit.turnId } : {}),
                    author: hit.author,
                    text: hit.text,
                    status: "completed",
                    createdAt: hit.createdAt,
                  },
                });
              }
            }
          }
          matches.sort((a, b) => b.message.createdAt.localeCompare(a.message.createdAt));
          const sliced = matches.slice(offset, offset + cap);
          const nextCursor = offset + cap < matches.length ? String(offset + cap) : null;
          return {
            results: sliced,
            nextCursor,
            total: matches.length,
          };
        },
      ),
    },
    channels: {
      store: service.store,
      command: (cmd, author, beforeApply) => service.command(cmd, author, beforeApply),
    },
    memory: {
      listMemories: (agentId) => botMemories.list(agentId),
      createMemory: (input) => {
        const created = botMemories.createManual(input.agentId, input.text);
        runSync(PubSub.publish(events, { type: "botMemories", botId: input.agentId }));
        return created;
      },
      updateMemory: (input) => {
        const updated = botMemories.updateManual(input.agentId, input.memoryId, input.text);
        runSync(PubSub.publish(events, { type: "botMemories", botId: input.agentId }));
        return updated;
      },
      deleteMemory: (input) => {
        botMemories.delete(input.agentId, input.memoryId);
        runSync(PubSub.publish(events, { type: "botMemories", botId: input.agentId }));
      },
    },
    tables: {
      listTables: () => tables.listShared().pipe(Effect.mapError((cause) => ({ cause }))),
      query: (sql, parameters, maxResultBytes) => tables.query(sql, parameters, maxResultBytes),
      execute: (agentId, sql, parameters) =>
        tables
          .execute(agentId, sql, parameters)
          .pipe(Effect.tap(() => PubSub.publish(events, { type: "sharedTables" }))),
    },
    dashboard: {
      snapshot: () => dashboard.service.snapshot(),
      change: (change, actor) => dashboard.service.change(change, actor),
      forAgents: () => dashboard.service.forAgents(),
    },
    crm: {
      customers: crm.handle.customers,
      customersByIds: crm.handle.customersByIds,
      settings: crm.handle.settings,
      apply: crm.handle.apply,
    },
    library: {
      snapshot: () => ({
        revision: cachedLibrarySnapshot.revision,
        folders: cachedLibrarySnapshot.folders.map((folder) => ({ ...folder })),
        placement: { ...cachedLibrarySnapshot.placement },
      }),
      change: Effect.fn("OpenBot.mcpLibraryChange")(function* (change, assert) {
        if (!libraryHandle) {
          return yield* Effect.fail({ cause: new Error("Library is not ready.") });
        }
        const snap = yield* libraryHandle.snapshot();
        if (change.type === "rename") {
          const folder = snap.folders.find((f) => f.id === change.folderId);
          if (!folder) return yield* Effect.fail({ cause: new Error("Folder not found.") });
          assert?.({ agentIds: new Set([folder.ownerId]) });
          yield* libraryHandle
            .action({ _tag: "renameFolder", folderId: change.folderId, name: change.name })
            .pipe(Effect.mapError((error) => ({ cause: error })));
        } else if (change.type === "create") {
          const touchedAgents = new Set<string>([change.agentId]);
          for (const fileId of change.fileIds ?? []) {
            const existingFolderId = snap.placement[fileId];
            const existingFolder = existingFolderId
              ? snap.folders.find((f) => f.id === existingFolderId)
              : undefined;
            if (existingFolder) touchedAgents.add(existingFolder.ownerId);
            const entry = snap.entries.find((item) => item.id === fileId);
            if (entry) touchedAgents.add(entry.ownerId);
          }
          assert?.({ agentIds: touchedAgents });
          yield* libraryHandle
            .action({
              _tag: "createFolder",
              ownerId: change.agentId,
              name: change.name,
              ...(change.id ? { folderId: change.id } : {}),
              ...(change.parentId ? { parentId: change.parentId } : {}),
              ...(change.fileIds && change.fileIds.length > 0
                ? { fileIds: [...change.fileIds] }
                : {}),
            })
            .pipe(Effect.mapError((error) => ({ cause: error })));
        } else if (change.type === "move") {
          const folder = snap.folders.find((f) => f.id === change.folderId);
          if (!folder) return yield* Effect.fail({ cause: new Error("Folder not found.") });
          assert?.({ agentIds: new Set([folder.ownerId]) });
          yield* libraryHandle
            .action({
              _tag: "moveFolder",
              folderId: change.folderId,
              parentId: change.parentId,
              ...(change.beforeFolderId !== undefined
                ? { beforeFolderId: change.beforeFolderId }
                : {}),
            })
            .pipe(Effect.mapError((error) => ({ cause: error })));
        } else if (change.type === "place") {
          const targetFolder =
            change.folderId === null ? null : snap.folders.find((f) => f.id === change.folderId);
          if (change.folderId !== null && !targetFolder) {
            return yield* Effect.fail({ cause: new Error("Folder not found.") });
          }
          const touchedAgents = new Set<string>();
          if (targetFolder) touchedAgents.add(targetFolder.ownerId);
          for (const fileId of change.fileIds) {
            const existingFolderId = snap.placement[fileId];
            const existingFolder = existingFolderId
              ? snap.folders.find((f) => f.id === existingFolderId)
              : undefined;
            if (existingFolder) touchedAgents.add(existingFolder.ownerId);
            const entry = snap.entries.find((item) => item.id === fileId);
            if (entry) touchedAgents.add(entry.ownerId);
          }
          if (touchedAgents.size > 0) assert?.({ agentIds: touchedAgents });
          yield* libraryHandle
            .action({
              _tag: "placeFile",
              fileIds: [...change.fileIds],
              folderId: change.folderId,
            })
            .pipe(Effect.mapError((error) => ({ cause: error })));
        } else if (change.type === "restore") {
          const restoreFolders = change.folders.map((entry) => ({
            id: entry.folder.id,
            ownerId: entry.folder.agentId,
            name: entry.folder.name,
            ...(entry.folder.parentId !== undefined ? { parentId: entry.folder.parentId } : {}),
          }));
          const touchedAgents = new Set(restoreFolders.map((folder) => folder.ownerId));
          for (const fileId of Object.keys(change.placement)) {
            const entry = snap.entries.find((item) => item.id === fileId);
            if (entry) touchedAgents.add(entry.ownerId);
          }
          if (touchedAgents.size > 0) assert?.({ agentIds: touchedAgents });
          const rootId = restoreFolders[0]?.id;
          if (!rootId) return yield* Effect.fail({ cause: new Error("No folders to restore.") });
          yield* libraryHandle
            .restoreFolder({
              folderId: rootId,
              folders: restoreFolders,
              placement: change.placement,
            })
            .pipe(Effect.mapError((error) => ({ cause: error })));
        } else if (change.type === "delete") {
          const folder = snap.folders.find((f) => f.id === change.folderId);
          if (!folder) return yield* Effect.fail({ cause: new Error("Folder not found.") });
          assert?.({ agentIds: new Set([folder.ownerId]) });
          yield* libraryHandle
            .action({ _tag: "deleteFolder", folderId: change.folderId })
            .pipe(Effect.mapError((error) => ({ cause: error })));
        }
        yield* refreshCachedLibrary();
        return {
          revision: cachedLibrarySnapshot.revision,
          folders: cachedLibrarySnapshot.folders.map((folder) => ({ ...folder })),
          placement: { ...cachedLibrarySnapshot.placement },
        };
      }),
    },
    admin: {
      listMembers: () =>
        Effect.sync(() => {
          const ext = extensions.snapshot();
          return ext.orgs.flatMap((org) =>
            org.members.map((member) => ({
              id: member.id,
              username: member.email,
              email: member.email,
              name: member.displayName || member.email,
              role:
                member.role === "owner"
                  ? ("owner" as const)
                  : member.role === "admin"
                    ? ("admin" as const)
                    : ("member" as const),
              createdAt: member.joinedAt,
              disabled: member.disabled === true,
            })),
          );
        }),
      resolveActorRole: (actor) => {
        if (!actor) return "member";
        const ext = extensions.snapshot();
        for (const org of ext.orgs) {
          const found = org.members.find((m) => m.id === actor.id || m.displayName === actor.name);
          if (found) {
            return found.role === "owner" || found.role === "admin" ? found.role : "member";
          }
        }
        return "member";
      },
      updateMember: Effect.fn("OpenBot.mcpUpdateMember")(function* (input, actor) {
        const ext = extensions.snapshot();
        for (const org of ext.orgs) {
          const found = org.members.find((m) => m.id === input.memberId);
          if (found) {
            if (found.role === "owner") {
              return yield* Effect.fail({
                cause: new Error("Cannot demote or modify the organization owner."),
              });
            }
            const nextRole = input.role === "admin" ? "admin" : "member";
            yield* extensions
              .updateOrgMemberRole({
                orgId: org.id,
                memberId: found.id,
                role: nextRole,
                actorRole: actor.role,
              })
              .pipe(Effect.mapError((error) => ({ cause: error })));
            if (input.disabled !== undefined) {
              yield* extensions
                .updateOrgMemberDisabled({
                  orgId: org.id,
                  memberId: found.id,
                  disabled: input.disabled,
                  actorRole: actor.role,
                })
                .pipe(Effect.mapError((error) => ({ cause: error })));
            }
            return {
              id: found.id,
              username: found.email,
              email: found.email,
              name: found.displayName || found.email,
              role: nextRole,
              createdAt: found.joinedAt,
              disabled: input.disabled ?? found.disabled === true,
            };
          }
        }
        return yield* Effect.fail({ cause: new Error(`Unknown team member: ${input.memberId}`) });
      }),
      update: () => ({
        snapshot: hostUpdateSnapshot,
        requestWhenIdle: (member) => requestHostUpdateWhenIdle(member),
        cancel: cancelScheduledHostUpdate,
      }),
      releaseSnapshot: hostReleaseSnapshot,
      releaseCheck: () => checkHostRelease(),
    },
  });
  const vendorMcpCliPath = yield* Effect.try({
    try: () => new URL(import.meta.resolve("@t3tools/openbot-vendor")),
    catch: () => null,
  }).pipe(
    Effect.flatMap((url) => path.fromFileUrl(url)),
    Effect.map((vendorEntry) =>
      path.resolve(path.dirname(vendorEntry), "..", "resources", "cli", "openbot-mcp.mjs"),
    ),
    Effect.orElseSucceed(() => undefined),
  );
  yield* mcpAccess
    .bindRuntime({
      ...(vendorMcpCliPath ? { cli: vendorMcpCliPath } : {}),
      agents: {
        listAgents: () => bots.list(),
        listQueue: (agentId) => ({
          deliveries: [...mailbox.unfinished(), ...mailbox.queued()]
            .filter((ctx) => ctx.delivery.recipientAgentId === agentId)
            .map((ctx) => ctx.delivery),
        }),
        startTask: Effect.fn("OpenBot.mcpStartTask")(function* (input, sender) {
          if (adminPolicies.agentOverrides(input.agentId).allowNewChat === false) {
            return yield* Effect.fail({
              cause: new Error("New chats are disabled for this agent by host admin policy."),
            });
          }
          if (archivedThreadsHandle) {
            yield* archivedThreadsHandle.enforceAgentCapacity(input.agentId).pipe(Effect.ignore);
          }
          const created = yield* agentTasks
            .action({
              _tag: "start",
              agentId: input.agentId,
              title: input.text.trim().slice(0, 80) || "Task",
              brief: input.text,
              origin: "user",
              ...(input.attachmentDraftIds
                ? { attachmentDraftIds: [...input.attachmentDraftIds] }
                : {}),
            })
            .pipe(Effect.mapError((error) => ({ cause: new Error(error.message) })));
          if (created._tag !== "task") {
            return yield* Effect.fail({
              cause: new Error("Failed to start persistent agent task."),
            });
          }
          const tracked = agentTasks.latestDelivery(created.task.id);
          if (tracked && sender) {
            recordMcpSender(tracked.messageId ?? tracked.deliveryId, tracked.deliveryId, sender);
          }
          return {
            id: created.task.id,
            agentId: created.task.agentId,
            threadId: created.task.threadId,
            origin: created.task.origin === "agent" ? ("agent" as const) : ("user" as const),
            title: created.task.title,
            state: created.task.state,
            outcome: created.task.outcome,
            hold: null,
            activeTurnId: created.task.activeTurnId,
            progress: created.task.progress,
            error: created.task.error,
            queuedMessages: tracked
              ? [
                  {
                    deliveryId: tracked.deliveryId,
                    text: input.text,
                    createdAt: created.task.createdAt,
                  },
                ]
              : [],
            createdAt: created.task.createdAt,
            updatedAt: created.task.updatedAt,
            closedAt: created.task.closedAt,
          };
        }),
        sendMessage: mcpSendMessage,
        stopTask: Effect.fn("OpenBot.mcpStopTaskUnified")(function* (input) {
          const existing = agentTasks.get(input.taskId);
          if (existing && existing.agentId === input.agentId) {
            yield* agentTasks
              .action({ _tag: "stop", agentId: input.agentId, taskId: input.taskId })
              .pipe(Effect.ignore);
            return;
          }
          yield* stopMcpTask(input);
        }),
        closeTask: Effect.fn("OpenBot.mcpCloseTask")(function* (input) {
          const existing = agentTasks.get(input.taskId);
          if (existing && existing.agentId === input.agentId) {
            yield* agentTasks
              .action({ _tag: "close", agentId: input.agentId, taskId: input.taskId })
              .pipe(Effect.ignore);
          } else {
            yield* stopMcpTask(input);
          }
          notifyMcpAgentEvent();
        }),
        reopenTask: (input) => {
          const existing = agentTasks.get(input.taskId);
          if (existing && existing.agentId === input.agentId) {
            runSync(
              agentTasks
                .action({ _tag: "reopen", agentId: input.agentId, taskId: input.taskId })
                .pipe(Effect.ignore),
            );
          }
          notifyMcpAgentEvent();
        },
        taskWaitsForPerson: (agentId, taskId) =>
          askUi
            .snapshot()
            .pendingRequests.some(
              (req) => req.agentId === agentId && (!taskId || req.threadId === taskId),
            ),
        on: (_event, listener) => {
          mcpAgentEventListeners.add(listener as () => void);
          return undefined as never;
        },
        off: (_event, listener) => {
          mcpAgentEventListeners.delete(listener as () => void);
          return undefined as never;
        },
      },
      cost: (agentId, turnId) => readTurnCost(agentId, turnId),
      mailbox: {
        getDelivery: (id) => mailbox.getDelivery(id),
        deliveryForKey: (key) => mailbox.deliveryForKey(key),
        taskIdForDelivery: (id) =>
          mailbox.taskIdForDelivery(id) ?? mailbox.getDelivery(id)?.delivery.id ?? null,
        senderMember: (messageId) =>
          mcpSenderMembers.get(messageId) ?? mailbox.senderMember(messageId),
        deliveriesForMember: (memberId) => {
          const tracked = (mcpMemberDeliveries.get(memberId) ?? []).flatMap((deliveryId) => {
            const ctx = mailbox.getDelivery(deliveryId);
            if (!ctx) return [];
            const { delivery: row } = ctx;
            return [
              {
                id: row.id,
                recipientAgentId: row.recipientAgentId,
                turnId: row.turnId ?? null,
                status: row.status,
                createdAt: row.createdAt,
              },
            ];
          });
          const seen = new Set(tracked.map((row) => row.id));
          return [
            ...tracked,
            ...mailbox.deliveriesForMember(memberId).filter((row) => !seen.has(row.id)),
          ];
        },
        prepareImportedAttachments: (existing, attachments) =>
          mailbox.prepareImportedAttachments(existing, attachments),
        discardDraft: (draftId) => mailbox.discardDraft(draftId),
        resolveAttachment: (attachmentId) => mailbox.resolveAttachment(attachmentId),
      },
      turnAnswer: resolveTurnAnswer,
      files: resolveTurnFiles,
      actions: mcpActionsHost,
      resources: () => [
        ...cachedLibrarySnapshot.folders.map(({ id, name }) => ({ id, name, action: "library" })),
        ...workflowReadStore.list().map(({ id, title }) => ({
          id,
          name: title,
          action: "workflows",
        })),
        ...bots
          .all()
          .flatMap((bot) =>
            agentRoutines
              .list(bot.id)
              .map(({ id, name }) => ({ id, name: `${bot.name} · ${name}`, action: "routines" })),
          ),
        ...service.store
          .list("")
          .filter((item) => !item.archived)
          .map(({ id, name }) => ({ id, name, action: "channels" })),
        ...dashboard.service
          .snapshot()
          .cards.map(({ id, title }) => ({ id, name: title, action: "dashboard" })),
        ...(() => {
          const peers = new Map<string, { id: string; name: string; action: string }>();
          for (const entry of mcpAccess.peerServers()) {
            if (entry.enabled && entry.name.startsWith("peer-")) {
              peers.set(entry.id, { id: entry.id, name: entry.name, action: "delegate" });
            }
          }
          for (const [name, entry] of Object.entries(settings.mcpServers)) {
            if (entry.enabled && name.startsWith("peer-")) {
              peers.set(name, { id: name, name, action: "delegate" });
            }
          }
          return [...peers.values()];
        })(),
      ],
      resolvePeerOrigin: (hostId) => {
        for (const [name, entry] of Object.entries(settings.mcpServers)) {
          if (entry.transport.type !== "http") continue;
          if (
            name === hostId ||
            name === `peer-${hostId}` ||
            entry.transport.url.includes(hostId)
          ) {
            try {
              return new URL(entry.transport.url).origin;
            } catch {
              return null;
            }
          }
        }
        return null;
      },
      savePeer: Effect.fn("OpenBot.mcpSavePeer")(function* (input) {
        const name = sanitizeMcpServerName(input.config.name || input.config.id || "peer");
        const entry = {
          enabled: input.config.enabled,
          transport:
            input.config.transport === "stdio"
              ? {
                  type: "stdio" as const,
                  command: input.config.command,
                  ...(input.config.workingDirectory ? { cwd: input.config.workingDirectory } : {}),
                  args: [...input.config.args],
                  env: input.config.env.map((item) => ({
                    name: item.key,
                    value: item.value,
                    sensitive: false,
                  })),
                }
              : {
                  type: "http" as const,
                  url: input.config.url,
                  headers: input.config.headers.map((item) => ({
                    name: item.key,
                    value: item.value,
                    sensitive: /authorization|token|key|secret/i.test(item.key),
                  })),
                },
        };
        settings = yield* serverSettings
          .updateSettings({ mcpServers: { [name]: entry } })
          .pipe(Effect.mapError((cause) => ({ cause })));
        return { ...input.config, id: name, name };
      }),
      removeServer: Effect.fn("OpenBot.mcpRemoveServer")(function* (input) {
        if (input.mcpServerId in settings.mcpServers) {
          settings = yield* serverSettings
            .updateSettings({ mcpServers: { [input.mcpServerId]: null } })
            .pipe(Effect.mapError((cause) => ({ cause })));
        }
      }),
      listServers: () =>
        Object.entries(settings.mcpServers).map(([name, entry]) =>
          entry.transport.type === "stdio"
            ? {
                id: name,
                name,
                transport: "stdio" as const,
                enabled: entry.enabled,
                command: entry.transport.command,
                args: [...entry.transport.args],
                env: entry.transport.env.map((item) => ({ key: item.name, value: item.value })),
                envPassthrough: [],
                workingDirectory: entry.transport.cwd ?? "",
                url: "",
                headers: [],
              }
            : {
                id: name,
                name,
                transport: "http" as const,
                enabled: entry.enabled,
                command: "",
                args: [],
                env: [],
                envPassthrough: [],
                workingDirectory: "",
                url: entry.transport.url,
                headers: entry.transport.headers.map((item) => ({
                  key: item.name,
                  value: item.value,
                })),
              },
        ),
    })
    .pipe(Effect.ignore);
  const clientComputer = yield* makeBotClientComputer(
    () => runSync(PubSub.publish(events, { type: "clientComputer" })),
    {
      agentColor: (agentId) => {
        const hue = bots.get(agentId)?.avatarHue;
        return hue != null ? String(hue) : null;
      },
      remoteDriver: computerUse.createRemoteDriver(),
    },
  );
  const routineResults = yield* Effect.acquireRelease(
    makeBotRoutineResults(database, {
      listConnections: () =>
        messaging.snapshot().connections.map((conn) => ({
          id: conn.id,
          platform: conn.platform,
          name: conn.name,
          enabled: conn.enabled,
          defaultChatId: conn.defaultChatId ?? null,
        })),
      listPlaces: (connectionId) =>
        messaging
          .listPlaces({ connectionId })
          .pipe(
            Effect.map(({ places }) => places.map((place) => ({ id: place.id, name: place.name }))),
          ),
      post: (connectionId, placeId, markdown) => messaging.post(connectionId, placeId, markdown),
      runTurns: (deliveryId) => {
        const base = mailbox.routineRunTurns(deliveryId);
        if (!base) return null;
        const ctx = mailbox.getDelivery(deliveryId);
        const runId = ctx?.delivery.sender.kind === "routine" ? ctx.delivery.sender.runId : null;
        if (!runId) return base;
        const runningStep = database.connection
          .prepare(
            "SELECT 1 FROM routine_flow_steps WHERE run_id = ? AND status = 'running' LIMIT 1",
          )
          .get(runId);
        return {
          turnIds: base.turnIds,
          waiting: base.waiting || runningStep != null,
        };
      },
      turnAnswer: resolveTurnAnswer,
      changed: (agentIds) => runSync(PubSub.publish(events, { type: "routineResults", agentIds })),
    }),
    (created) => created.close(),
  );
  const library = yield* makeBotLibrary({
    stateDir: config.stateDir,
    roots: () => [
      { ownerId: "code", label: "Code", path: config.cwd, source: "workspace" as const },
      {
        ownerId: "attachments",
        label: "Attachments",
        path: config.attachmentsDir,
        source: "attachment" as const,
      },
      {
        ownerId: "shared",
        label: "Shared",
        path: folders.sharedRoot,
        source: "generated" as const,
      },
      ...bots
        .all()
        .filter((bot) => bot.workspacePath.length > 0)
        .map((bot) => ({
          ownerId: bot.id,
          label: bot.name,
          path: bot.workspacePath,
          source: "workspace" as const,
          ...(bot.excludedFolders?.length ? { excludedFolders: bot.excludedFolders } : {}),
        })),
    ],
    changed: () => {
      refreshCachedLibrarySync();
      runSync(PubSub.publish(events, { type: "library" }));
    },
  });
  libraryHandle = library;
  yield* library
    .reconcileAgents(new Set(["code", "attachments", "shared", ...bots.all().map((b) => b.id)]))
    .pipe(Effect.ignore);
  yield* refreshCachedLibrary();
  const webhooks = yield* makeBotWebhooks(
    database,
    config.stateDir,
    bots,
    agentRoutines,
    routines,
    (id) => service.store.exists(id),
    (owner) =>
      runSync(
        PubSub.publish(
          events,
          owner.kind == "agent"
            ? { type: "botRoutines", botId: owner.id }
            : { type: "routines", channelId: owner.id },
        ),
      ),
    serverSettings.managedPolicy?.limits?.webhookTasks != false,
    () => runSync(PubSub.publish(events, { type: "webhookDomain" })),
    { receive: workflows.runtime.receiveWebhook, changed: workflowChanged },
    vault.items,
  );
  yield* webhooks.keys.syncVault().pipe(Effect.ignore);
  const automationTeammateOps = new Map<string, string>();
  const routineAutomation = yield* makeBotRoutineAutomation(
    database,
    bots,
    agentRoutines,
    mailbox,
    () => delivery,
    placeProject,
    {
      onBotRoutinesChanged: (botId) => {
        runSync(PubSub.publish(events, { type: "botRoutines", botId }));
      },
      effectiveTimezone: () => adminPolicies.effectiveTimezone(),
      updateProfile: Effect.fn("OpenBot.automationUpdateProfile")(function* (input) {
        if (!mcpBotMutator) {
          const existing = bots.get(input.agentId);
          if (!existing) {
            return yield* Effect.fail({ cause: new Error("Unknown agent.") });
          }
          const next = {
            ...existing,
            ...(input.name !== undefined ? { name: input.name } : {}),
            ...(input.title !== undefined ? { title: input.title } : {}),
            ...(input.description !== undefined ? { description: input.description } : {}),
          };
          bots.upsert(next);
          const summary = bots.list().find((entry) => entry.id === next.id);
          if (!summary) {
            return yield* Effect.fail({ cause: new Error("Unknown agent.") });
          }
          return summary;
        }
        return yield* mcpBotMutator
          .update({
            agentId: input.agentId,
            ...(input.name !== undefined ? { name: input.name } : {}),
            ...(input.title !== undefined ? { title: input.title } : {}),
            ...(input.description !== undefined ? { description: input.description } : {}),
          })
          .pipe(Effect.mapError((cause) => ({ cause })));
      }),
      createTeammate: Effect.fn("OpenBot.automationCreateTeammate")(function* (input) {
        if (!mcpBotMutator) {
          return yield* Effect.fail({
            cause: new Error("Agent creation is not bound on this host."),
          });
        }
        if (input.operationId) {
          const existingId = automationTeammateOps.get(input.operationId);
          if (existingId) {
            const existing = bots.list().find((entry) => entry.id === existingId);
            if (existing) return existing;
          }
        }
        const parent = bots.profile(input.parentId);
        if (!parent) {
          return yield* Effect.fail({ cause: new Error("Unknown parent agent.") });
        }
        let modelSelection = parent.modelSelection ?? undefined;
        if (
          input.runtime.provider !== undefined ||
          input.runtime.model !== undefined ||
          input.runtime.reasoningEffort !== undefined
        ) {
          modelSelection = yield* Effect.try({
            try: () =>
              bots.scriptSelection(parent, {
                runtime: input.runtime,
                providerAccountId: undefined,
              }),
            catch: (cause) => ({ cause }),
          });
        }
        const sectionId = sidebar.getSnapshot().agentAssignments[parent.id] ?? null;
        const created = yield* mcpBotMutator
          .create({
            name: input.name,
            title: input.title ?? "",
            description: input.description,
            workspaceOnly: parent.access !== "full",
            sectionId,
            ...(modelSelection ? { modelSelection } : {}),
          })
          .pipe(Effect.mapError((cause) => ({ cause })));
        if (input.operationId) {
          automationTeammateOps.set(input.operationId, created.id);
        }
        const parentComputerUseDisabled =
          !bots.computerUseAvailable(parent.id) ||
          adminPolicies.agentOverrides(parent.id).allowComputerUse === false;
        if (parentComputerUseDisabled) {
          yield* adminPolicies
            .setAgentOverrides(
              created.id,
              {
                ...adminPolicies.agentOverrides(created.id),
                allowComputerUse: false,
              },
              `agent:${parent.id}`,
            )
            .pipe(Effect.ignore);
        }
        const parentAutoApprove = approvalAutomation.autoApproves(parent.id);
        yield* approvalAutomation
          .action({ _tag: "setAgent", agentId: created.id, autoApprove: parentAutoApprove })
          .pipe(Effect.ignore);
        if (input.initialMessage.trim().length > 0) {
          yield* mailbox
            .enqueue({
              localScript: true,
              recipientAgentIds: [created.id],
              sender: { kind: "user" },
              text: input.initialMessage,
              idempotencyKey: userSendKey(
                undefined,
                created.id,
                input.operationId ?? `teammate-init:${created.id}`,
              ),
            })
            .pipe(Effect.mapError((cause) => ({ cause })));
          delivery.schedule(created.id);
        }
        return parentComputerUseDisabled ? { ...created, computerUse: false } : created;
      }),
    },
  );
  // Reconcile open routine runs and pending handoff returns whenever a channel changes.
  const channelChanges = yield* PubSub.subscribe(events);
  yield* Stream.fromSubscription(channelChanges).pipe(
    Stream.runForEach((event) =>
      event.type == "changed"
        ? Effect.sync(() => routines.reconcile(event.channelId)).pipe(
            Effect.andThen(refreshReturnTaskStates(event.channelId)),
            Effect.andThen(returns.reconcile(event.channelId)),
          )
        : event.type == "bots"
          ? Effect.sync(() => {
              dashboard.permissionsChanged();
              widgets.permissionsChanged();
              library.invalidateCache();
            }).pipe(Effect.andThen(routineAutomation.sync()))
          : event.type == "library"
            ? refreshCachedLibrary()
            : event.type == "vault"
              ? webhooks.keys.syncVault().pipe(Effect.ignore)
              : Effect.void,
    ),
    Effect.forkScoped,
  );

  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      for (const opId of geminiLiveChannelOps.keys()) {
        deleteGeminiLiveChannelOp(opId);
      }
      watchedGitHubRepositories.clear();
      watchedGitHubSince.clear();
      seenGitHubWatchEventIds.clear();
      agentRoutines.holdOverRestart(DateTime.toDateUtc(DateTime.nowUnsafe()));
      agentRoutines.dispose();
    }),
  );

  const scheduler = yield* Effect.serviceOption(Scheduler.Scheduler);
  if (Option.isSome(scheduler)) {
    let botRoutinesRecovered = false;
    yield* scheduler.value.register(
      "openbot-bot-routines",
      Effect.gen(function* () {
        if (safeMode.isActive()) return;
        const now = DateTime.toDateUtc(yield* DateTime.now);
        if (!botRoutinesRecovered) {
          agentRoutines.skipMissed(now, agentRoutines.takeHold());
          for (const bot of bots.all()) agentRoutines.reconcile(bot.id);
          yield* flows.sweep();
          yield* workflows.sweep();
          yield* routineResults.recover();
          botRoutinesRecovered = true;
        }
        yield* agentRoutines.processDue(now);
        yield* workflows.triggers.processDue(now, () => !safeMode.isActive());
        yield* syncWatchedGitHubRepositories().pipe(Effect.asVoid, Effect.ignore);
        yield* routineResults.sweep();
        if (webhooks.routines.routes.pendingRevocations().length) {
          yield* webhooks.open.pipe(
            Effect.flatMap((events) => events.syncRoutes({ all: false })),
            Effect.ignore,
          );
        }
      }),
    );
    let recovered = false;
    yield* scheduler.value.register(
      "openbot-channel-routines",
      Effect.gen(function* () {
        if (safeMode.isActive()) return;
        if (!recovered) {
          routines.skipMissed(DateTime.toDateUtc(yield* DateTime.now));
          yield* routines.resumePendingRuns();
          routines.reconcileAll();
          recovered = true;
        }
        yield* routines.processDue();
      }),
    );
  }

  const MAX_FINISHED_TURNS = 2_000;
  const finishedTurnIds = new Set<string>();
  const activeTurnMetaByThread = new Map<string, OpenBotActiveTurnMeta>();
  const activeTurnMetaByTurnId = new Map<string, OpenBotActiveTurnMeta>();
  const markTurnStarted = (turnId: string, meta?: Omit<OpenBotActiveTurnMeta, "turnId">): void => {
    if (turnId.length > 0) finishedTurnIds.delete(turnId);
    if (turnId.length > 0 && meta) {
      const full: OpenBotActiveTurnMeta = { turnId, ...meta };
      activeTurnMetaByThread.set(meta.threadId, full);
      activeTurnMetaByTurnId.set(turnId, full);
    }
  };
  const markTurnFinished = (turnId: string): void => {
    if (turnId.length === 0) return;
    finishedTurnIds.delete(turnId);
    finishedTurnIds.add(turnId);
    const prev = activeTurnMetaByTurnId.get(turnId);
    if (prev) {
      activeTurnMetaByTurnId.delete(turnId);
      if (activeTurnMetaByThread.get(prev.threadId)?.turnId === turnId) {
        activeTurnMetaByThread.delete(prev.threadId);
      }
    }
    if (finishedTurnIds.size > MAX_FINISHED_TURNS) {
      const oldest = finishedTurnIds.values().next().value;
      if (oldest !== undefined) finishedTurnIds.delete(oldest);
    }
  };
  const activeTurnMeta = (threadId: string): OpenBotActiveTurnMeta | null =>
    activeTurnMetaByThread.get(threadId) ?? null;
  // Matches upstream `turnUnfinished(turnId)`: any active/unfinished turn stages memory mutations.
  const isTurnActive = (turnId: string): boolean =>
    turnId.length > 0 && !finishedTurnIds.has(turnId);

  const memorySecrets = yield* ServerSecretStore.ServerSecretStore;
  const memoryKey = yield* memorySecrets.getOrCreateRandom("openbot-memory-key", 32);
  const memoryCipher = routineCipher(memoryKey);

  const stmtReadAgentMemorySetting = database.connection.prepare(
    `SELECT mode, mcp_server_id, local_hindsight_url, bank_id, encrypted_api_key
     FROM t3_openbot_agent_memory_settings WHERE agent_id = ?`,
  );
  const stmtUpsertAgentMemorySetting = database.connection.prepare(
    `INSERT INTO t3_openbot_agent_memory_settings
       (agent_id, mode, mcp_server_id, local_hindsight_url, bank_id, encrypted_api_key, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(agent_id) DO UPDATE SET
       mode = excluded.mode,
       mcp_server_id = excluded.mcp_server_id,
       local_hindsight_url = excluded.local_hindsight_url,
       bank_id = excluded.bank_id,
       encrypted_api_key = excluded.encrypted_api_key,
       updated_at = excluded.updated_at`,
  );
  const parseMemoryMode = (raw: unknown): AgentMemoryMode =>
    raw === "off" || raw === "hindsight" || raw === "mem0" ? raw : "openbot";
  const readAgentMemorySetting = (
    agentId: string,
  ): {
    readonly mode: AgentMemoryMode;
    readonly mcpServerId: string | null;
    readonly localHindsightUrl: string | null;
    readonly bankId: string | null;
    readonly apiKey: string | null;
    readonly hasApiKey: boolean;
  } => {
    try {
      const row = stmtReadAgentMemorySetting.get(agentId) as
        | {
            mode?: unknown;
            mcp_server_id?: unknown;
            local_hindsight_url?: unknown;
            bank_id?: unknown;
            encrypted_api_key?: unknown;
          }
        | undefined;
      if (!row) {
        return {
          mode: "openbot",
          mcpServerId: null,
          localHindsightUrl: null,
          bankId: null,
          apiKey: null,
          hasApiKey: false,
        };
      }
      const mode = parseMemoryMode(row.mode);
      const mcpServerId =
        typeof row.mcp_server_id === "string" && row.mcp_server_id.trim().length > 0
          ? row.mcp_server_id.trim()
          : null;
      const localHindsightUrl =
        typeof row.local_hindsight_url === "string" && row.local_hindsight_url.trim().length > 0
          ? row.local_hindsight_url.trim()
          : null;
      const bankId =
        typeof row.bank_id === "string" && row.bank_id.trim().length > 0
          ? row.bank_id.trim()
          : null;
      let apiKey: string | null = null;
      if (typeof row.encrypted_api_key === "string" && row.encrypted_api_key.length > 0) {
        try {
          apiKey = memoryCipher.decrypt(Buffer.from(row.encrypted_api_key, "base64"));
        } catch {
          apiKey = null;
        }
      }
      return {
        mode,
        mcpServerId,
        localHindsightUrl,
        bankId,
        apiKey,
        hasApiKey: apiKey !== null,
      };
    } catch {
      return {
        mode: "openbot",
        mcpServerId: null,
        localHindsightUrl: null,
        bankId: null,
        apiKey: null,
        hasApiKey: false,
      };
    }
  };
  const agentMemorySettingsView = (agentId: string) => {
    const setting = readAgentMemorySetting(agentId);
    const serverEntry = setting.mcpServerId ? settings.mcpServers[setting.mcpServerId] : undefined;
    const serverConfigured =
      serverEntry !== undefined &&
      serverEntry.enabled &&
      (serverEntry.transport.type === "http"
        ? serverEntry.transport.url.trim().length > 0
        : serverEntry.transport.command.trim().length > 0);
    const selfHosted =
      setting.mode === "hindsight" &&
      Boolean(setting.localHindsightUrl && setting.localHindsightUrl.trim().length > 0);
    const signedIn =
      setting.mode === "openbot" || setting.mode === "off"
        ? true
        : selfHosted || serverConfigured || setting.hasApiKey;
    const accountName =
      setting.mode === "hindsight"
        ? selfHosted
          ? (setting.localHindsightUrl ?? null)
          : (setting.mcpServerId ?? "Hindsight")
        : setting.mode === "mem0"
          ? (setting.mcpServerId ?? "Mem0")
          : null;
    return {
      mode: setting.mode,
      mcpServerId: setting.mcpServerId,
      localHindsightUrl: setting.localHindsightUrl,
      bankId: setting.bankId,
      hasApiKey: setting.hasApiKey,
      signedIn,
      selfHosted,
      accountName,
    };
  };
  const agentMemoryChoice = (agentId: string): AgentMemoryMode =>
    readAgentMemorySetting(agentId).mode;
  const isAgentMemoryEnabled = (agentId: string): boolean => agentMemoryChoice(agentId) !== "off";
  const isOpenBotMemoryActive = (agentId: string): boolean =>
    agentMemoryChoice(agentId) === "openbot";
  const pendingChannelWorkThreads = new Set<string>();
  const markPendingChannelWorkThread = (t3ThreadId: string): void => {
    pendingChannelWorkThreads.add(t3ThreadId);
  };
  const clearPendingChannelWorkThread = (t3ThreadId: string): void => {
    pendingChannelWorkThreads.delete(t3ThreadId);
  };
  const isPendingChannelWorkThread = (t3ThreadId: string): boolean =>
    pendingChannelWorkThreads.has(t3ThreadId);
  const isChannelWorkThread = (t3ThreadId: string): boolean => {
    if (pendingChannelWorkThreads.has(t3ThreadId)) return true;
    const link = links.byT3Thread(t3ThreadId);
    if (link === undefined) return false;
    const channelId = service.store.channelForThread(link.openbotThreadId);
    return channelId !== null && service.store.exists(channelId);
  };
  const agentExternalMemory = (agentId: string): ExternalMemorySource | null => {
    const setting = readAgentMemorySetting(agentId);
    if (setting.mode === "hindsight" && (setting.mcpServerId || setting.localHindsightUrl)) {
      return {
        app: "hindsight",
        mcpServerId: setting.mcpServerId ?? `memory-hindsight-${agentId}`,
        localHindsightUrl: setting.localHindsightUrl,
        bankId: setting.bankId,
        apiKey: setting.apiKey,
      };
    }
    if (setting.mode === "mem0" && setting.mcpServerId) {
      return { app: "mem0", mcpServerId: setting.mcpServerId };
    }
    return null;
  };
  const setAgentMemorySetting = (
    agentId: string,
    setting: {
      readonly mode: AgentMemoryMode;
      readonly mcpServerId?: string | null;
      readonly localHindsightUrl?: string | null;
      readonly bankId?: string | null;
      readonly apiKey?: string | null;
    },
  ): void => {
    const existing = readAgentMemorySetting(agentId);
    const mcpServerId =
      setting.mode === "hindsight" || setting.mode === "mem0"
        ? setting.mcpServerId !== undefined
          ? setting.mcpServerId?.trim() || null
          : existing.mcpServerId
        : null;
    const localHindsightUrl =
      setting.mode === "hindsight"
        ? setting.localHindsightUrl !== undefined
          ? setting.localHindsightUrl?.trim() || null
          : existing.localHindsightUrl
        : null;
    const bankId =
      setting.mode === "hindsight"
        ? setting.bankId !== undefined
          ? setting.bankId?.trim() || null
          : existing.bankId
        : null;
    let encryptedApiKey: string | null =
      setting.mode === "hindsight" && existing.apiKey
        ? memoryCipher.encrypt(existing.apiKey).toString("base64")
        : null;
    if (setting.mode !== "hindsight") {
      encryptedApiKey = null;
    } else if (setting.apiKey !== undefined) {
      const trimmed = setting.apiKey?.trim() || null;
      encryptedApiKey = trimmed ? memoryCipher.encrypt(trimmed).toString("base64") : null;
    }
    stmtUpsertAgentMemorySetting.run(
      agentId,
      setting.mode,
      mcpServerId,
      localHindsightUrl,
      bankId,
      encryptedApiKey,
      DateTime.formatIso(DateTime.nowUnsafe()),
    );
    runSync(PubSub.publish(events, { type: "botMemories", botId: agentId }));
  };

  let externalMemoryInvoker: ExternalMemoryMcpInvoker | null = null;
  const httpClientOpt = yield* Effect.serviceOption(HttpClient.HttpClient);
  const mcpClientOAuthOpt = yield* Effect.serviceOption(McpClientOAuth.McpClientOAuth);
  const defaultExternalMemoryInvoker: ExternalMemoryMcpInvoker = Effect.fn(
    "OpenBot.defaultExternalMemoryInvoker",
  )(function* ({ mcpServerId, tool, arguments: toolArgs, overrideUrl, overrideApiKey, signal }) {
    if (signal?.aborted) {
      return { error: "External memory MCP call aborted." };
    }
    const serverConfig = settings.mcpServers[mcpServerId];
    const trimmedOverrideUrl = overrideUrl?.trim() ?? "";
    const usesOverrideUrl = trimmedOverrideUrl.length > 0;
    const targetUrl =
      trimmedOverrideUrl ||
      (serverConfig && serverConfig.enabled && serverConfig.transport.type === "http"
        ? serverConfig.transport.url.trim()
        : "");
    if (!targetUrl) {
      return {
        error: `External memory MCP server "${mcpServerId}" is not configured or signed in.`,
      };
    }
    if (Option.isNone(httpClientOpt)) {
      return { error: `HTTP client is unavailable for external memory server "${mcpServerId}".` };
    }
    const headers: Record<string, string> = {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    };
    if (!usesOverrideUrl && serverConfig && serverConfig.transport.type === "http") {
      for (const header of serverConfig.transport.headers) {
        if (header.name && header.value) headers[header.name] = header.value;
      }
    }
    if (overrideApiKey) {
      headers.authorization = `Bearer ${overrideApiKey}`;
    } else if (
      !usesOverrideUrl &&
      serverConfig &&
      serverConfig.transport.type === "http" &&
      !Object.keys(headers).some((key) => key.toLowerCase() === "authorization") &&
      Option.isSome(mcpClientOAuthOpt)
    ) {
      const oauthToken = yield* mcpClientOAuthOpt.value.accessToken({
        name: mcpServerId,
        transport: serverConfig.transport,
      });
      if (oauthToken) {
        headers.authorization = `Bearer ${oauthToken}`;
      }
    }
    if (signal?.aborted) {
      return { error: "External memory MCP call aborted." };
    }
    const body = yield* encodeUnknownJson({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: tool, arguments: toolArgs },
    }).pipe(Effect.orElseSucceed(() => "{}"));
    const request = HttpClientRequest.post(targetUrl).pipe(
      HttpClientRequest.setHeaders(headers),
      HttpClientRequest.bodyText(body, "application/json"),
    );
    const response = yield* Effect.result(
      httpClientOpt.value.execute(request).pipe(Effect.timeout("15 seconds")),
    );
    if (Result.isFailure(response)) {
      const cause = response.failure;
      return {
        error: `External memory MCP call failed: ${cause instanceof Error ? cause.message : String(cause)}`,
      };
    }
    if (response.success.status < 200 || response.success.status >= 300) {
      return { error: `External memory MCP server returned HTTP ${response.success.status}.` };
    }
    const rawBody = yield* Effect.result(response.success.text);
    if (Result.isFailure(rawBody)) {
      const cause = rawBody.failure;
      return {
        error: `Failed to read response from external memory server: ${cause instanceof Error ? cause.message : String(cause)}`,
      };
    }
    const contentType = response.success.headers["content-type"] ?? null;
    const parsed = parseMcpHttpResponse(rawBody.success, contentType, 1);
    if (!parsed.ok) {
      return { error: parsed.error };
    }
    const value = parsed.value;
    if ("error" in value && value.error) {
      const errObj = value.error as { message?: unknown };
      return {
        error:
          typeof errObj?.message === "string"
            ? errObj.message
            : "External memory MCP tool returned an error.",
      };
    }
    return { result: value.result ?? value };
  });

  const callExternalMemoryTool = Effect.fn("OpenBot.callExternalMemoryTool")(function* (input: {
    readonly tool: string;
    readonly arguments: unknown;
    readonly agentId: string;
    readonly source: ExternalMemorySource;
    readonly signal?: AbortSignal | undefined;
  }): Effect.fn.Return<ExternalMemoryCallResult> {
    if (!mcpAccess.canAgentUseServer(input.source.mcpServerId, input.agentId)) {
      return {
        ok: false,
        text: `Agent "${input.agentId}" does not have permission to use MCP server "${input.source.mcpServerId}".`,
      };
    }
    const configuredServer = settings.mcpServers[input.source.mcpServerId];
    let serverState: ExternalMemoryServerState | null | undefined;
    if (configuredServer && configuredServer.transport.type === "http") {
      const hasStaticAuth = configuredServer.transport.headers.some(
        (h) => h.name.trim().toLowerCase() === "authorization" && h.value.trim().length > 0,
      );
      const hasOAuthToken =
        !hasStaticAuth && Option.isSome(mcpClientOAuthOpt)
          ? yield* mcpClientOAuthOpt.value.holdsToken({
              name: input.source.mcpServerId,
              transport: configuredServer.transport,
            })
          : false;
      serverState = {
        enabled: configuredServer.enabled,
        url: configuredServer.transport.url,
        headers: configuredServer.transport.headers,
        signedIn: hasStaticAuth || hasOAuthToken,
      };
    } else {
      serverState = externalMemoryInvoker ? undefined : null;
    }
    return yield* handleExternalMemoryTool({
      ...input,
      ...(serverState !== undefined ? { server: serverState } : {}),
      invoke: externalMemoryInvoker ?? defaultExternalMemoryInvoker,
      redact: redactSecrets,
    });
  });

  const stmtInsertMessagingPing = database.connection.prepare(
    `INSERT INTO t3_openbot_messaging_pings (id, connection_id, chat_id, agent_id, target, message_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  const recordMessagingPing = (input: {
    readonly connectionId: string;
    readonly chatId: string;
    readonly agentId: string;
    readonly targets: ReadonlyArray<string>;
    readonly messageId?: string | null;
  }): void => {
    if (input.targets.length === 0) return;
    const createdAt = DateTime.formatIso(DateTime.nowUnsafe());
    for (const target of input.targets) {
      const trimmed = target.trim();
      if (!trimmed) continue;
      try {
        stmtInsertMessagingPing.run(
          runSync(random.uuidV4()),
          input.connectionId,
          input.chatId,
          input.agentId,
          trimmed,
          input.messageId ?? null,
          createdAt,
        );
      } catch {
        // Ignore persistence errors if database is closing.
      }
    }
  };

  const MAX_TRACKED_THREAD_CONTEXTS = 512;
  const threadDeliveredContexts = new Map<string, OpenBotThreadDeliveredContext>();
  const clearThreadDeliveredContext = (threadKey: string): void => {
    threadDeliveredContexts.delete(threadKey);
  };
  clearBotDeliveredContexts = (botId: string) => {
    clearThreadDeliveredContext(botId);
    const latest = latestBotThreadId.get(botId);
    if (latest) clearThreadDeliveredContext(latest);
    for (const link of links.all()) {
      if (link.agentId === botId) {
        clearThreadDeliveredContext(link.openbotThreadId);
        clearThreadDeliveredContext(link.t3ThreadId);
      }
    }
  };

  const resolveSectionTeammates = (agentId: string): OpenBotSectionTeammates | null => {
    const layout = sidebar.getSnapshot();
    const sectionId = layout.agentAssignments[agentId];
    if (!sectionId) return null;
    const section = layout.sections.find((candidate) => candidate.id === sectionId);
    if (!section) return null;
    const activeById = new Map(bots.all().map((bot) => [bot.id, bot] as const));
    const members = Object.entries(layout.agentAssignments)
      .filter(
        ([candidateId, assignedSection]) =>
          assignedSection === sectionId && candidateId !== agentId,
      )
      .flatMap(([candidateId]) => {
        const teammate = activeById.get(candidateId);
        return teammate
          ? [{ id: teammate.id, name: teammate.name, title: teammate.title.trim() }]
          : [];
      });
    if (members.length === 0) return null;
    return { name: section.name, members };
  };

  const googleApps = yield* makeBotGoogleApps(
    config.stateDir,
    () => runSync(PubSub.publish(events, { type: "googleApps" })),
    {
      onAudit: auditAdmin,
      resolveOrigin: () => resolveLiveOrigin(true),
      onStopCard: Effect.fn("OpenBot.googleAppsStopCard")(function* (card, agentId) {
        if (!agentId || !channelService) return;
        const archived = channelService.store.archivedIds();
        const cardJson = yield* encodeUnknownJson({ kind: "google-apps-stop", ...card }).pipe(
          Effect.orElseSucceed(() => ""),
        );
        if (!cardJson) return;
        const itemType = `google-apps-stop:${card.stop}:${card.app}`;
        const text = `${card.message}\n\n\`\`\`openbot-card\n${cardJson}\n\`\`\``;
        const actor = channelService.agentActor(agentId);
        const createdAt = DateTime.formatIso(yield* DateTime.now);
        for (const channelId of channelService.store.ids()) {
          if (archived.has(channelId)) continue;
          const activeAssignments = channelService.store
            .assignmentsInStates(channelId, ["starting", "running"])
            .filter((assignment) => assignment.agentId === agentId);
          if (activeAssignments.length === 0) continue;
          const existingMessages = channelService.store.messages(channelId);
          for (const assignment of activeAssignments) {
            const alreadyPosted = existingMessages.some(
              (msg) =>
                msg.message.itemType?.startsWith("google-apps-stop:") &&
                (assignment.turnId
                  ? msg.message.turnId === assignment.turnId
                  : msg.taskId === assignment.taskId),
            );
            if (alreadyPosted) continue;
            const id = `google-apps-stop-${yield* random.uuidV4()}`;
            const stopMessage: ChannelMessage = {
              id,
              channelId,
              taskId: assignment.taskId,
              author: { kind: "agent", id: actor.id, name: actor.name },
              sequence: 0,
              superseded: false,
              message: {
                id,
                text,
                author: "system",
                source: "system",
                createdAt,
                status: "completed",
                itemType,
                ...(assignment.turnId ? { turnId: assignment.turnId } : {}),
              },
            };
            const updated = channelService.store.update(channelService.store.get(channelId), {
              messages: [stopMessage],
            });
            runSync(
              PubSub.publish(events, {
                type: "changed",
                channelId,
                revision: updated.revision,
                messagesOnly: true,
              }),
            );
          }
        }
      }),
    },
  );
  googleAppsHandle = googleApps;
  const resolveBotDmThreadId = Effect.fn("OpenBot.resolveBotDmThreadId")(function* (
    agentId: string,
  ): Effect.fn.Return<string | null> {
    const cached = latestBotThreadId.get(agentId) ?? null;
    if (cached) return cached;
    const bot = bots.get(agentId);
    if (bot && Option.isSome(sqlClientOpt)) {
      const sql = sqlClientOpt.value;
      const rows = yield* sql<{ readonly threadId: string }>`
        SELECT thread_id AS threadId
        FROM orchestration_v2_projection_threads
        WHERE project_id = ${bot.projectId}
          AND deleted_at IS NULL
          AND thread_id NOT LIKE 'openbot:%'
          AND thread_id NOT LIKE 'inbox-%'
          AND thread_id NOT LIKE 'routine-%'
          AND COALESCE(json_extract(payload_json, '$.lineage.workflowStep'), 0) != 1
        ORDER BY updated_at DESC, thread_id DESC
        LIMIT 1
      `.pipe(Effect.orElseSucceed(() => []));
      const found = rows[0]?.threadId ?? null;
      if (found) {
        latestBotThreadId.set(agentId, found);
        return found;
      }
    }
    return agentId === "code" || bot ? `openbot:dm:${agentId}` : null;
  });
  const followUps = yield* makeBotFollowUps(database, {
    changed: () => runSync(PubSub.publish(events, { type: "followUps" })),
    isPaused: () => safeMode.isActive(),
    isSafeMode: () => safeMode.isActive(),
    redact: redactSecrets,
    isAgentBusy: (agentId) =>
      mailbox.unfinished().some((ctx) => ctx.delivery.recipientAgentId === agentId),
    isSoleViewer: (memberId, agentId) => {
      const activeMembers = extensions
        .snapshot()
        .orgs.flatMap((org) => org.members)
        .filter((member) => !member.disabled);
      if (activeMembers.length <= 1) return true;
      const accessState = agentAccess.levels(LOCAL_ACCESS_SERVER_ID);
      const viewers = activeMembers.filter(
        (member) =>
          agentAccessLevel(
            accessState,
            {
              id: member.id,
              role: member.role === "owner" || member.role === "admin" ? member.role : "member",
            },
            agentId,
          ) !== "none",
      );
      return viewers.length === 1 && viewers[0]?.id === memberId;
    },
    isUserChatting: (_memberId, agentId) => {
      for (const meta of activeTurnMetaByThread.values()) {
        if (meta.agentId === agentId && meta.source === "person") return true;
      }
      return mailbox
        .unfinished()
        .some(
          (ctx) =>
            ctx.delivery.recipientAgentId === agentId &&
            ctx.delivery.sender.kind === "user" &&
            ctx.delivery.status === "running",
        );
    },
    postToDm: Effect.fn("OpenBot.followUpsPostToDm")(function* ({
      agentId,
      message,
    }): Effect.fn.Return<string | null> {
      if (safeMode.isActive()) return null;
      const bot = bots.get(agentId);
      if (agentId !== "code" && !bot) return null;
      const targetThreadId = yield* resolveBotDmThreadId(agentId);
      if (!targetThreadId) return null;
      if (bot) {
        yield* mailbox
          .enqueue({
            sender: { kind: "agent", agentId },
            recipientAgentIds: [agentId],
            text: message.text,
            replyToMessageId: null,
            expectsReply: false,
            idempotencyKey: `follow-up-dm:${message.id}`,
          })
          .pipe(
            Effect.tap(() => Effect.sync(() => delivery.schedule(agentId))),
            Effect.ignore,
          );
      }
      runSync(PubSub.publish(events, { type: "botMessages", botId: agentId }));
      runSync(PubSub.publish(events, { type: "followUps" }));
      return targetThreadId;
    }),
    composeMessage: Effect.fn("OpenBot.followUpsComposeMessage")(function* ({
      agentId,
      agentName,
      items,
    }): Effect.fn.Return<string, OpenBotChannelError> {
      const fallback = items
        .map((item) => [item.title, item.reason].filter(Boolean).join(" · "))
        .join("\n");
      if (safeMode.isActive()) return redactSecrets(fallback);
      const bot = bots.profile(agentId);
      const modelSelection =
        bot?.modelSelection ??
        settings.textGenerationModelSelection ??
        bots.workflowSelection({ provider: null, model: null, effort: null });
      if (!modelSelection) return redactSecrets(fallback);
      const summaryLines = items
        .map((item, idx) => `${idx + 1}. ${item.title}${item.reason ? `: ${item.reason}` : ""}`)
        .join("\n");
      const locale = adminPolicies.policies().defaultLocale || "en";
      const prompt = [
        ANSWER_FRAME,
        `Write one brief, helpful proactive follow-up message as ${agentName} in ${locale}.`,
        "Mention only the open items below without inventing facts:",
        summaryLines,
      ].join("\n");
      const generated = yield* textGeneration
        .generateTranscriptionPostProcessing({
          cwd: bot?.workspacePath ?? config.cwd,
          prompt,
          modelSelection: modelSelection as Parameters<
            typeof textGeneration.generateTranscriptionPostProcessing
          >[0]["modelSelection"],
        })
        .pipe(
          Effect.timeoutOption("20 seconds"),
          Effect.orElseSucceed(() => Option.none()),
        );
      if (Option.isNone(generated)) return redactSecrets(fallback);
      const text = redactSecrets(generated.value.transcription.trim());
      return text.length > 0 ? text : redactSecrets(fallback);
    }),
    onAlert: () => {
      runSync(PubSub.publish(events, { type: "followUps" }));
    },
    readMail: Effect.fn("OpenBot.followUpsReadMail")(function* (ref, verifySender) {
      return yield* email.service
        .checkFollowUp(
          {
            mailboxId: ref.mailboxId,
            folderPath: ref.folderPath,
            uid: ref.uid,
            messageId: ref.messageId,
          },
          verifySender,
        )
        .pipe(Effect.orElseSucceed(() => ({ kind: "missing" as const })));
    }),
    triggerReminderTurn: Effect.fn("OpenBot.followUpsTriggerReminder")(
      function* (input): Effect.fn.Return<boolean> {
        if (safeMode.isActive()) return false;
        const bot = bots.get(input.agentId);
        if (!bot) return false;
        const enqueued = yield* mailbox
          .enqueue({
            recipientAgentIds: [input.agentId],
            sender: { kind: "user" },
            text: input.prompt,
            draftIds: [],
            replyToMessageId: null,
          })
          .pipe(Effect.option);
        if (Option.isNone(enqueued)) {
          followUpsHandle?.reminderFailed(input);
          return false;
        }
        delivery.schedule(input.agentId);
        return true;
      },
    ),
    listAgents: () => [
      { id: "code", name: "Code", threadId: latestBotThreadId.get("code") ?? null },
      ...bots.all().map((bot) => ({
        id: bot.id,
        name: bot.name,
        threadId: latestBotThreadId.get(bot.id) ?? null,
      })),
    ],
    listMailboxes: () => email.service.followUpMailboxes() ?? [],
    listRoutines: (agentId?: string) => {
      const targetBots = agentId ? bots.all().filter((bot) => bot.id === agentId) : bots.all();
      const collected: Array<{
        readonly id: string;
        readonly name: string;
        readonly expression: string | null;
        readonly nextRunAt: string;
        readonly timezone: string;
      }> = [];
      for (const bot of targetBots) {
        for (const routine of agentRoutines.list(bot.id)) {
          if (!routine.active) continue;
          collected.push({
            id: routine.id,
            name: routine.name,
            expression:
              routine.trigger.schedule.kind === "custom"
                ? routine.trigger.schedule.expression
                : null,
            nextRunAt: routine.trigger.nextRunAt,
            timezone: routine.timezone,
          });
        }
      }
      return collected;
    },
    githubAvailable: () => github.snapshot().connected,
    listRecentMessages: Effect.fn("OpenBot.followUpsListRecentMessages")(function* (
      agentIds: readonly string[],
    ) {
      const allowed = new Set(agentIds);
      if (allowed.size === 0) return [];
      const cutoffIso = DateTime.formatIso(DateTime.subtract(yield* DateTime.now, { days: 7 }));
      const collected: Array<{
        readonly agentId: string;
        readonly messageId: string | null;
        readonly text: string;
        readonly at: string;
        readonly source: "chat";
      }> = [];
      const seen = new Set<string>();

      // 1. Recent user DM messages from T3 SQLite across allowed bots.
      const targetBots = bots.all().filter((bot) => allowed.has(bot.id));
      if (Option.isSome(sqlClientOpt) && targetBots.length > 0) {
        const sql = sqlClientOpt.value;
        const botByProjectId = new Map(targetBots.map((bot) => [bot.projectId, bot] as const));
        const deletedByBot = new Map(
          targetBots.map((bot) => [bot.id, readDeletedMessageIdsForBot(bot.id)] as const),
        );
        const projectIdsJson = encodeStringArrayJson(targetBots.map((bot) => bot.projectId));
        const dmRows = yield* sql<{
          readonly messageId: string;
          readonly threadId: string;
          readonly createdAt: string;
          readonly text: string | null;
          readonly projectId: string;
        }>`
          SELECT
            m.message_id AS messageId,
            m.thread_id AS threadId,
            m.created_at AS createdAt,
            json_extract(m.payload_json, '$.text') AS text,
            t.project_id AS projectId
          FROM orchestration_v2_projection_messages AS m
          JOIN orchestration_v2_projection_threads AS t ON t.thread_id = m.thread_id
          WHERE t.project_id IN (SELECT value FROM json_each(${projectIdsJson}))
            AND t.deleted_at IS NULL
            AND t.thread_id NOT LIKE 'openbot:%'
            AND t.thread_id NOT LIKE 'inbox-%'
            AND t.thread_id NOT LIKE 'routine-%'
            AND COALESCE(json_extract(t.payload_json, '$.lineage.workflowStep'), 0) != 1
            AND m.streaming = 0
            AND m.role = 'user'
            AND m.created_at >= ${cutoffIso}
          ORDER BY m.created_at DESC, m.message_id DESC
          LIMIT 50
        `.pipe(Effect.orElseSucceed(() => []));
        for (const row of dmRows) {
          const bot = botByProjectId.get(row.projectId);
          if (!bot) continue;
          if (!latestBotThreadId.has(bot.id)) {
            latestBotThreadId.set(bot.id, row.threadId);
          }
          if (deletedByBot.get(bot.id)?.has(row.messageId)) continue;
          const text = (row.text ?? "").trim();
          if (!text || SOFT_DELETED_DM_PLACEHOLDERS.has(text.toLowerCase())) continue;
          const key = `dm:${bot.id}:${row.messageId}`;
          if (seen.has(key)) continue;
          seen.add(key);
          collected.push({
            agentId: bot.id,
            messageId: row.messageId,
            text,
            at: row.createdAt,
            source: "chat",
          });
        }
      }

      // 2. Recent human channel messages from OpenBot SQLite for channels including allowed bots.
      const channelRows = yield* Effect.try({
        try: () =>
          database.connection
            .prepare(
              `SELECT m.channel_id, m.message_id, m.message_json, c.channel_json
               FROM projection_channel_messages AS m
               JOIN projection_channels AS c ON c.channel_id = m.channel_id
               WHERE COALESCE(json_extract(m.message_json, '$.message.status'), '') != 'streaming'
                 AND COALESCE(json_extract(m.message_json, '$.message.itemType'), '') NOT IN ('plan', 'subagents', 'commentary', 'channel-change')
                 AND COALESCE(json_extract(m.message_json, '$.message.createdAt'), '') >= ?
               ORDER BY json_extract(m.message_json, '$.message.createdAt') DESC, m.sequence DESC
               LIMIT 50`,
            )
            .all(cutoffIso) as Array<{
            readonly channel_id: string;
            readonly message_id: string;
            readonly message_json: string;
            readonly channel_json: string;
          }>,
        catch: () =>
          new OpenBotChannelError({
            reason: "failed",
            message: "Could not read recent channel messages.",
          }),
      }).pipe(Effect.orElseSucceed(() => []));
      for (const row of channelRows) {
        const parsedChannelOpt = decodeUnknownJsonOption(row.channel_json);
        const parsedMsgOpt = decodeUnknownJsonOption(row.message_json);
        if (
          Option.isNone(parsedChannelOpt) ||
          Option.isNone(parsedMsgOpt) ||
          typeof parsedChannelOpt.value !== "object" ||
          parsedChannelOpt.value === null ||
          typeof parsedMsgOpt.value !== "object" ||
          parsedMsgOpt.value === null
        ) {
          continue;
        }
        const ch = parsedChannelOpt.value as { members?: Array<{ agentId?: unknown }> };
        const memberAgentIds = Array.isArray(ch.members)
          ? ch.members
              .map((m) => (typeof m?.agentId === "string" ? m.agentId : ""))
              .filter((id) => id.length > 0 && allowed.has(id))
          : [];
        const targetAgentId = memberAgentIds[0];
        if (!targetAgentId) continue;
        const entry = parsedMsgOpt.value as {
          id?: unknown;
          author?: { kind?: unknown };
          message?: { text?: unknown; createdAt?: unknown };
        };
        if (entry.author?.kind === "agent") continue;
        const text = typeof entry.message?.text === "string" ? entry.message.text.trim() : "";
        const at = typeof entry.message?.createdAt === "string" ? entry.message.createdAt : "";
        if (!text || !at) continue;
        const messageId = typeof entry.id === "string" ? entry.id : row.message_id;
        const key = `ch:${row.channel_id}:${messageId}`;
        if (seen.has(key)) continue;
        seen.add(key);
        collected.push({
          agentId: targetAgentId,
          messageId,
          text,
          at,
          source: "chat",
        });
      }

      // 3. Fallback to in-memory/database snapshots for any tracked active threads.
      for (const agentId of allowed) {
        const threadId = latestBotThreadId.get(agentId) ?? null;
        if (!threadId) continue;
        const snap = database.readConversation(agentId, threadId);
        for (const msg of snap.messages.slice(-30)) {
          if (msg.author !== "user" || msg.status !== "completed" || !msg.text.trim()) continue;
          if (msg.createdAt < cutoffIso) continue;
          const key = `dm:${agentId}:${msg.id}`;
          if (seen.has(key)) continue;
          seen.add(key);
          collected.push({
            agentId,
            messageId: msg.id,
            text: msg.text.trim(),
            at: msg.createdAt,
            source: "chat",
          });
        }
      }

      return collected;
    }),
    readRecentEmails: Effect.fn("OpenBot.followUpsReadRecentEmails")(function* (
      mailboxId: string,
      agentId: string,
    ) {
      const overview = yield* email.service.overview().pipe(Effect.orElseSucceed(() => null));
      const inboxFolder =
        overview?.folders.find(
          (folder) => folder.accountId === mailboxId && folder.role === "inbox",
        )?.path ?? "INBOX";
      const page = yield* email.service
        .list({ accountId: mailboxId, folderPath: inboxFolder })
        .pipe(Effect.orElseSucceed(() => ({ threads: [], next: null })));
      const cutoffIso = DateTime.formatIso(DateTime.subtract(yield* DateTime.now, { days: 7 }));
      return page.threads
        .filter((thread) => !thread.at || thread.at >= cutoffIso)
        .slice(0, 15)
        .map((thread) => {
          const fromLabel = thread.from.name
            ? thread.from.address
              ? `${thread.from.name} <${thread.from.address}>`
              : thread.from.name
            : thread.from.address;
          const header = fromLabel ? `From: ${fromLabel}: ` : "";
          const body = thread.preview ? `\n${thread.preview}` : "";
          return {
            agentId,
            messageId: thread.id,
            text: `${header}${thread.subject}${body}`.trim(),
            at: thread.at,
            source: "email" as const,
          };
        })
        .filter((entry) => entry.text.length > 0);
    }),
  });
  followUpsHandle = followUps;
  email.bindOnEmailArrival({
    wants: (accountId) => followUps.wantsMail(accountId),
    onArrival: (arrival, mail) =>
      followUps.onEmailArrived([
        {
          accountId: arrival.accountId,
          folderPath: arrival.folderPath,
          uid: arrival.uid,
          messageId: arrival.messageId,
          at: arrival.at,
          automatic: arrival.automatic,
          sender: arrival.from.address || arrival.from.name || undefined,
          sentName: arrival.from.name || undefined,
          sentSubject: arrival.subject || undefined,
          receivedAt: arrival.at,
          ...(mail
            ? {
                text: `${arrival.subject ? `Subject: ${arrival.subject}\n` : ""}${mail.text}`.trim(),
                truncated: mail.truncated,
              }
            : {}),
        },
      ]),
  });

  let clientBrowserHandle: Effect.Success<ReturnType<typeof makeBotClientBrowser>> | null = null;
  const siteMemoriesBlockForTurn = Effect.fn("OpenBotChannels.siteMemoriesBlockForTurn")(
    function* (input: {
      readonly agentId: string;
      readonly threadKey: string;
      readonly messageText?: string;
      readonly memberId?: string;
    }): Effect.fn.Return<string | null> {
      if (!isOpenBotMemoryActive(input.agentId)) return null;
      const hostnames = new Set<string>();
      for (const host of extractHostnamesFromText(input.messageText ?? "")) {
        hostnames.add(host);
      }
      if (Option.isSome(previewManagerOptForProfiles)) {
        const threadCandidates = new Set<string>([input.threadKey]);
        const linkedT3 = links.get(input.threadKey)?.t3ThreadId;
        if (linkedT3) threadCandidates.add(linkedT3);
        for (const candidateThreadId of threadCandidates) {
          const listed = yield* previewManagerOptForProfiles.value
            .list({ threadId: ThreadId.make(candidateThreadId) })
            .pipe(Effect.orElseSucceed(() => null));
          for (const session of listed?.sessions ?? []) {
            const sessionUrl = "url" in session.navStatus ? session.navStatus.url : null;
            if (!sessionUrl) continue;
            const parsed = URL.parse(sessionUrl);
            const host = parsed?.hostname?.trim().toLowerCase();
            if (host) hostnames.add(host);
          }
        }
      }
      if (clientBrowserHandle) {
        const browserSnap = clientBrowserHandle.snapshot(input.memberId);
        const prioritizedTabs = browserSnap.sessions.flatMap((session) => [
          ...session.tabs.filter((tab) => tab.active),
          ...session.tabs.filter((tab) => !tab.active),
        ]);
        for (const tab of prioritizedTabs) {
          const parsed = URL.parse(tab.url);
          const host = parsed?.hostname?.trim().toLowerCase();
          if (host) hostnames.add(host);
        }
      }
      if (hostnames.size === 0) return null;
      return botMemories.siteMemoriesBlock(input.agentId, [...hostnames]);
    },
  );

  const buildTurnContext = Effect.fn("OpenBotChannels.buildTurnContext")(function* (input: {
    readonly threadKey: string;
    readonly agentId: string;
    readonly inChannel?: boolean;
    readonly responseStyle?: OpenBotResponseStyle;
    readonly messageText?: string;
    readonly replyToMessageId?: string | null;
    readonly memberId?: string;
  }): Effect.fn.Return<ReadonlyArray<string>> {
    const bot = bots.get(input.agentId);
    if (!bot) return [];
    const policies = adminPolicies.policies();
    const vaultSnap = vault.snapshot();
    const hasPasswordManager =
      vaultSnap.bitwarden.connected ||
      vaultSnap.onePassword?.connected === true ||
      vaultSnap.protonPass.connected;
    const hasVaultLogins = vaultSnap.items.some((item) => item.kind === "login");
    const hasVaultCards = vaultSnap.items.some((item) => item.kind === "card");
    const hasVaultContacts = vaultSnap.items.some((item) => item.kind === "contact");
    const vaultAvailable =
      vaultSnap.agentScope && (vaultSnap.status === "ready" || hasPasswordManager);
    const instructionsFile = yield* readPromptInstructionsFile(bot.workspacePath);
    const previous = threadDeliveredContexts.get(input.threadKey);
    const { blocks, nextState } = buildIncrementalOpenBotTurnContext(previous, {
      agent: {
        id: bot.id,
        name: bot.name,
        title: bot.title,
        workspacePath: bot.workspacePath,
        access: bot.access,
      },
      responseStyle: input.responseStyle ?? "natural",
      sharedInstructions: {
        enabled:
          policies.sharedPersonality.trim().length > 0 ||
          policies.sharedInstructions.trim().length > 0,
        aboutUser: policies.sharedPersonality,
        rules: policies.sharedInstructions,
      },
      sectionTeammates: resolveSectionTeammates(bot.id),
      vault: {
        available: vaultAvailable,
        savedLogins: vaultAvailable && (hasVaultLogins || hasPasswordManager),
        cards: hasVaultCards,
        contacts: hasVaultContacts,
        link: vaultSnap.linkAccount?.state === "connected",
        near: extensions.snapshot().nearWallet.connected,
      },
      computerUse: computerUse.contextForAgent(bot.id, { serverHost: false }),
      memoryMode: agentMemoryChoice(bot.id),
      instructionsFile,
      inChannel: input.inChannel === true,
      timezone: adminPolicies.effectiveTimezone(),
    });
    threadDeliveredContexts.delete(input.threadKey);
    threadDeliveredContexts.set(input.threadKey, nextState);
    if (threadDeliveredContexts.size > MAX_TRACKED_THREAD_CONTEXTS) {
      const oldest = threadDeliveredContexts.keys().next().value;
      if (oldest !== undefined) threadDeliveredContexts.delete(oldest);
    }
    const extraBlocks: string[] = [];
    if (input.inChannel !== true) {
      const clientComputerNote = clientComputer.turnNoteForMember(
        input.memberId ?? OPENBOT_LOCAL_MEMBER_ID,
      );
      if (clientComputerNote) extraBlocks.push(clientComputerNote);
      latestBotThreadId.set(bot.id, input.threadKey);
      const followUpGuidance = followUps.getChatGuidance(bot.id, {
        threadId: input.threadKey,
        ...(input.memberId !== undefined ? { memberId: input.memberId } : {}),
        ...(input.messageText !== undefined ? { text: input.messageText } : {}),
        ...(input.replyToMessageId !== undefined ? { replyTo: input.replyToMessageId } : {}),
      });
      if (followUpGuidance !== null && followUpGuidance.length > 0) {
        extraBlocks.push(followUpGuidance);
      }
    }
    const savedMeet = meetHandle?.savedMeetingContext(input.threadKey, input.messageText ?? "");
    if (savedMeet) extraBlocks.push(savedMeet);
    const siteMemoriesBlock = yield* siteMemoriesBlockForTurn({
      agentId: bot.id,
      threadKey: input.threadKey,
      ...(input.messageText !== undefined ? { messageText: input.messageText } : {}),
      ...(input.memberId !== undefined ? { memberId: input.memberId } : {}),
    });
    if (siteMemoriesBlock) extraBlocks.push(siteMemoriesBlock);
    return extraBlocks.length > 0 ? [...blocks, ...extraBlocks] : blocks;
  });
  const outlook = yield* makeBotOutlook(
    config.stateDir,
    () => runSync(PubSub.publish(events, { type: "outlook" })),
    { resolveOrigin: () => resolveLiveOrigin(true) },
  );
  const archivedThreads = yield* makeBotArchivedThreads(database, {
    safeModeActive: () => safeMode.isActive(),
    changed: () => {
      runSync(PubSub.publish(events, { type: "archivedThreads" }));
      runSync(PubSub.publish(events, { type: "agentTasks" }));
    },
    isThreadBusy: (threadId, taskId) => {
      const task = agentTasks.get(taskId);
      if (task && (task.state === "running" || task.state === "queued")) return true;
      if (task?.activeTurnId && isTurnActive(task.activeTurnId)) return true;
      const linked = links.get(threadId);
      return mailbox
        .unfinished()
        .some(
          (ctx) =>
            ctx.taskId === taskId ||
            ctx.taskId === threadId ||
            (linked !== undefined && ctx.taskId === linked.t3ThreadId),
        );
    },
  });
  archivedThreadsHandle = archivedThreads;
  const spreadsheet = yield* makeBotSpreadsheet({
    resolveAgentWorkspace: (agentId) => bots.get(agentId)?.workspacePath ?? null,
    resolveCodeWorkspace: () => config.cwd,
    resolveExcludedFolders: (agentId) => bots.get(agentId)?.excludedFolders ?? [],
    sharedRoot: () => folders.sharedRoot,
  });
  const meet = yield* makeBotMeet(config.stateDir, () =>
    runSync(PubSub.publish(events, { type: "meet" })),
  );
  meetHandle = meet;
  meet.bindAvatarResolver((agentId) => {
    const bot = bots.get(agentId);
    if (!bot) return null;
    return {
      label: bot.name,
      seed: bot.avatarSeed ?? bot.id,
      hue: bot.avatarHue ?? null,
    };
  });
  const meetWorkThreadAgents = new Map<string, string>();
  meet.bindAssistant({
    generateReply: Effect.fn("OpenBotChannels.meetGenerateReply")(function* (input) {
      const bot = bots.get(input.agentId);
      const profile = bots.profile(input.agentId);
      const modelSelection =
        profile?.modelSelection ??
        bots.workflowSelection({ provider: null, model: null, effort: null });
      if (!modelSelection) {
        return yield* new OpenBotChannelError({
          reason: "failed",
          message: "No model configured for Google Meet assistant reply.",
        });
      }
      const generated = yield* textGeneration
        .generateTranscriptionPostProcessing({
          cwd: bot?.workspacePath ?? config.cwd,
          prompt: input.prompt,
          modelSelection: modelSelection as Parameters<
            typeof textGeneration.generateTranscriptionPostProcessing
          >[0]["modelSelection"],
        })
        .pipe(
          Effect.mapError(
            (cause) =>
              new OpenBotChannelError({
                reason: "failed",
                message: cause instanceof Error ? cause.message : String(cause),
              }),
          ),
        );
      return generated.transcription;
    }),
    searchWeb: Effect.fn("OpenBotChannels.meetSearchWeb")(function* (query) {
      if (safeMode.isActive()) {
        return yield* new OpenBotChannelError({
          reason: "refused",
          message: "Web search is unavailable while Safe Mode is active.",
        });
      }
      const modelSelection =
        settings.textGenerationModelSelection ??
        bots.workflowSelection({ provider: null, model: null, effort: null });
      if (!modelSelection) {
        return yield* new OpenBotChannelError({
          reason: "failed",
          message: "No model configured for Google Meet web search.",
        });
      }
      const generated = yield* textGeneration
        .generateTranscriptionPostProcessing({
          cwd: config.cwd,
          prompt: `${ANSWER_FRAME}Answer this public research query concisely with factual findings:\n${query}`,
          modelSelection: modelSelection as Parameters<
            typeof textGeneration.generateTranscriptionPostProcessing
          >[0]["modelSelection"],
        })
        .pipe(
          Effect.timeoutOption("30 seconds"),
          Effect.mapError(
            (cause) =>
              new OpenBotChannelError({
                reason: "failed",
                message: cause instanceof Error ? cause.message : String(cause),
              }),
          ),
        );
      if (Option.isNone(generated)) {
        return yield* new OpenBotChannelError({
          reason: "failed",
          message: "Google Meet web search timed out.",
        });
      }
      return redactSecrets(generated.value.transcription.trim());
    }),
    saveAttachment: Effect.fn("OpenBotChannels.meetSaveAttachment")(function* ({
      agentId,
      threadId,
      file,
    }) {
      const id = createAttachmentId(threadId) ?? `meet-att-${yield* random.uuidV4()}`;
      const image = file.mimeType.startsWith("image/");
      const attachment = {
        type: image ? ("image" as const) : ("file" as const),
        id: ChatAttachmentId.make(id),
        name: file.name,
        mimeType: file.mimeType,
        sizeBytes: file.bytes.byteLength,
      };
      const targetPath = resolveAttachmentPath({
        attachmentsDir: config.attachmentsDir,
        attachment,
      });
      if (!targetPath) {
        return yield* new OpenBotChannelError({
          reason: "failed",
          message: "Invalid Meet attachment file name.",
        });
      }
      yield* fs.makeDirectory(config.attachmentsDir, { recursive: true }).pipe(
        Effect.andThen(fs.writeFile(targetPath, file.bytes)),
        Effect.mapError(
          (cause) =>
            new OpenBotChannelError({
              reason: "failed",
              message: `Could not save Meet attachment: ${String(cause)}`,
            }),
        ),
      );
      const summary = {
        id,
        name: file.name,
        size: file.bytes.byteLength,
        mimeType: file.mimeType,
        kind: attachment.type,
        previewKind: image
          ? ("image" as const)
          : file.mimeType === "application/pdf"
            ? ("pdf" as const)
            : file.mimeType.startsWith("text/")
              ? ("text" as const)
              : ("none" as const),
        previewUrl: null,
      };
      const encodedSummary = yield* encodeUnknownJson(summary).pipe(
        Effect.orElseSucceed(() => "{}"),
      );
      database.connection
        .prepare(
          "INSERT OR REPLACE INTO t3_channel_attachments (attachment_id, path, summary_json) VALUES (?, ?, ?)",
        )
        .run(id, targetPath, encodedSummary);
      if (libraryHandle) {
        yield* libraryHandle
          .registerEntry({
            id,
            ownerId: agentId,
            name: file.name,
            absolutePath: targetPath,
            source: "attachment",
            mimeType: file.mimeType,
          })
          .pipe(Effect.ignore);
      }
      return id;
    }),
    ensureThread: Effect.fn("OpenBotChannels.meetEnsureThread")(function* (input) {
      const threadId = `openbot:meet:${input.agentId}:${yield* random.uuidV4()}`;
      meetWorkThreadAgents.set(threadId, input.agentId);
      runSync(PubSub.publish(events, { type: "meet" }));
      return threadId;
    }),
    onThreadMessage: (threadId, message) => {
      const task = agentTasks.getByThreadId(threadId);
      if (task && message.text.trim().length > 0) {
        agentTasks.recordAssistantMessage(task.id, message.text, message.id);
      }
      const agentId = meetWorkThreadAgents.get(threadId) ?? task?.agentId;
      if (agentId) {
        runSync(PubSub.publish(events, { type: "botMessages", botId: agentId }));
      }
      runSync(PubSub.publish(events, { type: "meet" }));
    },
    onStatusEvent: (event) => {
      runSync(PubSub.publish(events, { type: "meet" }));
      runSync(PubSub.publish(events, { type: "botMessages", botId: event.agentId }));
    },
    onSummary: Effect.fn("OpenBotChannels.meetOnSummary")(function* (event) {
      const summaryText = event.summary.trim();
      if (!summaryText) return;
      if (event.threadId) {
        const task = agentTasks.getByThreadId(event.threadId);
        if (task) {
          agentTasks.recordAssistantMessage(task.id, summaryText, `meet-summary:${event.callId}`);
        }
      }
      if (!safeMode.isActive() && bots.get(event.agentId)) {
        yield* mailbox
          .enqueue({
            sender: { kind: "agent", agentId: event.agentId },
            ...(event.threadId ? { senderTaskId: event.threadId } : {}),
            recipientAgentIds: [event.agentId],
            text: summaryText,
            replyToMessageId: null,
            expectsReply: false,
            idempotencyKey: `meet-summary:${event.callId}`,
          })
          .pipe(
            Effect.tap(() => Effect.sync(() => delivery.schedule(event.agentId))),
            Effect.ignore,
          );
      }
      runSync(PubSub.publish(events, { type: "meet" }));
      runSync(PubSub.publish(events, { type: "botMessages", botId: event.agentId }));
    }),
  });
  const approvalAutomation = yield* makeBotApprovalAutomation(
    config.stateDir,
    () => ["code", ...bots.all().map((bot) => bot.id)],
    () => runSync(PubSub.publish(events, { type: "approvalAutomation" })),
  );
  const queueControls = yield* makeBotQueueControls({
    database,
    mailbox,
    agentTasks,
    isChannelDelivery: (deliveryId) => service.store.assignmentForDelivery(deliveryId) !== null,
    scheduleDrain: (agentId) => delivery.schedule(agentId),
    enforceAgentCapacity: (agentId) => archivedThreads.enforceAgentCapacity(agentId),
    resolveActiveTurnId: (agentId) => {
      const running = mailbox
        .unfinished()
        .find(
          (ctx) =>
            ctx.delivery.recipientAgentId === agentId &&
            ctx.delivery.status === "running" &&
            ctx.delivery.turnId !== null,
        );
      if (running?.delivery.turnId) return running.delivery.turnId;
      for (const meta of activeTurnMetaByTurnId.values()) {
        if (meta.agentId === agentId && !finishedTurnIds.has(meta.turnId)) {
          return meta.turnId;
        }
      }
      return null;
    },
    isRoutineRunningTurn: (agentId, turnId) => {
      const running = mailbox
        .unfinished()
        .find(
          (ctx) =>
            ctx.delivery.recipientAgentId === agentId &&
            ctx.delivery.turnId === turnId &&
            ctx.delivery.sender.kind === "routine",
        );
      if (running) return true;
      const meta = activeTurnMetaByTurnId.get(turnId);
      return meta?.agentId === agentId && meta.source === "routine";
    },
    interruptRunningTurn: Effect.fn("OpenBot.queueInterruptRunningTurn")(function* (input) {
      const running = mailbox
        .unfinished()
        .find(
          (ctx) =>
            ctx.delivery.recipientAgentId === input.agentId && ctx.delivery.turnId === input.turnId,
        );
      if (running) {
        if (running.channelId && service.store.exists(running.channelId)) {
          const channelThreadId = service.store.context(running.channelId, input.agentId).threadId;
          yield* delivery
            .interrupt(input.agentId, input.turnId, channelThreadId)
            .pipe(Effect.ignore);
          return true;
        }
        if (running.taskId) {
          const task = agentTasks.get(running.taskId);
          const taskThreadId = task
            ? (links.get(task.threadId)?.t3ThreadId ?? task.threadId)
            : (links.get(`openbot:task:${running.taskId}`)?.t3ThreadId ??
              links.get(running.taskId)?.t3ThreadId ??
              running.taskId);
          yield* delivery.interruptTask(taskThreadId, input.turnId).pipe(Effect.ignore);
          return true;
        }
      }
      const meta = activeTurnMetaByTurnId.get(input.turnId);
      if (meta && meta.agentId === input.agentId && meta.threadId) {
        yield* delivery.interruptTask(meta.threadId, input.turnId).pipe(Effect.ignore);
        return true;
      }
      return false;
    }),
    steerRunningTurn: Effect.fn("OpenBot.queueSteerRunningTurn")(function* (input) {
      const running = mailbox
        .unfinished()
        .find(
          (ctx) =>
            ctx.delivery.recipientAgentId === input.agentId &&
            ctx.delivery.status === "running" &&
            ctx.delivery.turnId !== null &&
            (input.expectedTurnId === undefined || ctx.delivery.turnId === input.expectedTurnId),
        );
      if (running?.delivery.turnId) {
        let targetThreadId: string | null = null;
        if (running.channelId && service.store.exists(running.channelId)) {
          const channelThreadId = service.store.context(running.channelId, input.agentId).threadId;
          targetThreadId = links.get(channelThreadId)?.t3ThreadId ?? null;
        } else if (running.taskId) {
          const task = agentTasks.get(running.taskId);
          if (task) {
            targetThreadId = links.get(task.threadId)?.t3ThreadId ?? null;
          } else {
            targetThreadId =
              links.get(`openbot:task:${running.taskId}`)?.t3ThreadId ??
              links.get(running.taskId)?.t3ThreadId ??
              running.taskId;
          }
        }
        if (targetThreadId) {
          return yield* delivery
            .steerThread(targetThreadId, running.delivery.turnId, input.deliveryId, input.text)
            .pipe(Effect.orElseSucceed(() => "rejected" as const));
        }
      }
      // Also support steering active Bot DM turns tracked via activeTurnMetaByTurnId.
      const meta = input.expectedTurnId
        ? activeTurnMetaByTurnId.get(input.expectedTurnId)
        : [...activeTurnMetaByTurnId.values()].find(
            (entry) => entry.agentId === input.agentId && !finishedTurnIds.has(entry.turnId),
          );
      if (!meta || meta.agentId !== input.agentId || finishedTurnIds.has(meta.turnId)) {
        return "rejected" as const;
      }
      return yield* delivery
        .steerThread(meta.threadId, meta.turnId, input.deliveryId, input.text)
        .pipe(Effect.orElseSucceed(() => "rejected" as const));
    }),
    changed: () => runSync(PubSub.publish(events, { type: "queue" })),
  });
  const clientBrowser = yield* Effect.acquireRelease(
    makeBotClientBrowser(() => runSync(PubSub.publish(events, { type: "clientBrowser" })), {
      stateDir: config.stateDir,
    }),
    (created) => created.close(),
  );
  clientBrowserHandle = clientBrowser;
  const mobileBridge = yield* Effect.acquireRelease(
    makeBotMobileDeviceBridge(() => runSync(PubSub.publish(events, { type: "mobileBridge" })), {
      resolveInstallBaseUrl: () => resolveLiveOrigin(false),
      registerSecret: (value) => registerSecretValue(value),
    }),
    (created) => created.close(),
  );

  // Context compaction & cache-expiry metadata per thread (persisted to disk)
  // Matches OpenBot src/backend/agent/cache-expiry-compaction.ts:
  // only arm when prompt-cache TTL >= 60m (fire at 0.9x TTL) and compact only when usedTokens >= 100_000.
  const CACHE_EXPIRY_PREFERENCE_FILE = path.join(
    config.stateDir,
    "openbot-cache-expiry-compaction-v1.json",
  );
  const CACHE_EXPIRY_LATE_LIMIT_MS = 60_000;
  const CACHE_EXPIRY_FIRE_AT_TTL_SHARE = 0.9;
  const CACHE_EXPIRY_MIN_TOKENS = 100_000;
  const CACHE_EXPIRY_MIN_TTL_MS = 60 * 60_000;
  let cacheExpiryEnabled = true;
  let cacheExpiryDelayMs = Math.round(CACHE_EXPIRY_MIN_TTL_MS * CACHE_EXPIRY_FIRE_AT_TTL_SHARE);

  const loadedCacheExpiryRaw = yield* fs
    .readFileString(CACHE_EXPIRY_PREFERENCE_FILE)
    .pipe(Effect.orElseSucceed(() => ""));
  if (loadedCacheExpiryRaw.trim().length > 0) {
    const parsedOpt = decodeUnknownJsonOption(loadedCacheExpiryRaw);
    if (Option.isSome(parsedOpt)) {
      const parsed = parsedOpt.value;
      if (
        typeof parsed === "object" &&
        parsed !== null &&
        !Array.isArray(parsed) &&
        (parsed as Record<string, unknown>).version === 1
      ) {
        const record = parsed as Record<string, unknown>;
        if (typeof record.enabled === "boolean") {
          cacheExpiryEnabled = record.enabled;
        }
        if (
          typeof record.delayMs === "number" &&
          Number.isInteger(record.delayMs) &&
          record.delayMs >= 5_000 &&
          record.delayMs <= 3_600_000
        ) {
          cacheExpiryDelayMs = record.delayMs;
        }
      }
    }
  }

  const persistCacheExpiryPreference = Effect.fn("OpenBot.persistCacheExpiryPreference")(
    function* () {
      const serialized = yield* encodeUnknownJson({
        version: 1,
        enabled: cacheExpiryEnabled,
        delayMs: cacheExpiryDelayMs,
      }).pipe(
        Effect.mapError(
          (cause) =>
            new OpenBotChannelError({
              reason: "failed",
              message: `Could not encode cache-expiry preference: ${String(cause)}`,
            }),
        ),
      );
      yield* fs.makeDirectory(config.stateDir, { recursive: true }).pipe(
        Effect.mapError(
          (cause) =>
            new OpenBotChannelError({
              reason: "failed",
              message: `Could not create directory for cache-expiry preference: ${String(cause)}`,
            }),
        ),
      );
      yield* writeFileStringAtomically({
        filePath: CACHE_EXPIRY_PREFERENCE_FILE,
        contents: `${serialized}\n`,
      }).pipe(
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, path),
        Effect.mapError(
          (cause) =>
            new OpenBotChannelError({
              reason: "failed",
              message: `Could not persist cache-expiry preference: ${String(cause)}`,
            }),
        ),
      );
    },
  );

  const contextMeta = new Map<
    string,
    {
      lastCompactedAt: string | null;
      lastCompactionTrigger: OpenBotContextState["lastCompactionTrigger"];
      compactionStatus: OpenBotContextState["compactionStatus"];
      cacheExpiryAt: string | null;
    }
  >();
  const threadContextUsage = new Map<
    string,
    {
      usedTokens: number | null;
      windowTokens: number | null;
      promptCacheTtlMs: number | null;
    }
  >();
  const armedCacheExpiryTimers = new Map<
    string,
    {
      readonly agentId: string;
      readonly channelId: string | null;
      readonly timer: ReturnType<typeof setTimeout>;
      readonly dueAt: number;
    }
  >();

  const cancelCacheExpiryCompaction = (threadId: string): void => {
    const armed = armedCacheExpiryTimers.get(threadId);
    if (armed) {
      clearTimeout(armed.timer);
      armedCacheExpiryTimers.delete(threadId);
    }
    const meta = contextMeta.get(threadId);
    if (meta && meta.cacheExpiryAt !== null) {
      contextMeta.set(threadId, { ...meta, cacheExpiryAt: null });
    }
  };

  const cancelAllCacheExpiryTimers = (): void => {
    for (const threadId of armedCacheExpiryTimers.keys()) {
      cancelCacheExpiryCompaction(threadId);
    }
  };

  yield* Effect.addFinalizer(() => Effect.sync(cancelAllCacheExpiryTimers));

  const recordThreadContextUsage = (
    threadId: string,
    usage: {
      readonly usedTokens?: number | null | undefined;
      readonly windowTokens?: number | null | undefined;
      readonly promptCacheTtlMs?: number | null | undefined;
    },
  ): void => {
    if (!threadId) return;
    const existing = threadContextUsage.get(threadId) ?? {
      usedTokens: null,
      windowTokens: null,
      promptCacheTtlMs: null,
    };
    threadContextUsage.set(threadId, {
      usedTokens: usage.usedTokens !== undefined ? usage.usedTokens : existing.usedTokens,
      windowTokens: usage.windowTokens !== undefined ? usage.windowTokens : existing.windowTokens,
      promptCacheTtlMs:
        usage.promptCacheTtlMs !== undefined ? usage.promptCacheTtlMs : existing.promptCacheTtlMs,
    });
  };

  const parseContextWindowTokenCount = (raw: string | undefined): number | null => {
    if (!raw) return null;
    const normalized = raw.trim().toLowerCase().replaceAll(",", "").replaceAll("_", "");
    const match = /^(\d+(?:\.\d+)?)(k|m)?$/u.exec(normalized);
    if (!match) return null;
    const base = Number(match[1]);
    if (!Number.isFinite(base) || base <= 0) return null;
    const unit = match[2];
    const scaled = unit === "m" ? base * 1_000_000 : unit === "k" ? base * 1_000 : base;
    return scaled >= 1_000 ? Math.round(scaled) : null;
  };

  const resolveContextWindowFromDescriptors = (
    descriptors: ReadonlyArray<{ readonly id: string; readonly type: string }> | undefined,
    selection: ModelSelection,
  ): number | null => {
    const contextDescriptor = descriptors?.find(
      (candidate): candidate is SelectProviderOptionDescriptor =>
        candidate.type === "select" && candidate.id === "contextWindow",
    );
    if (!contextDescriptor) return null;
    const chosen =
      getModelSelectionStringOptionValue(selection, "contextWindow") ??
      contextDescriptor.currentValue ??
      contextDescriptor.options.find((opt) => opt.isDefault)?.id ??
      contextDescriptor.options[0]?.id;
    return parseContextWindowTokenCount(chosen);
  };

  const inferKnownModelContextWindowTokens = (
    driver: string | undefined,
    modelSlug: string,
  ): number | null => {
    const slug = modelSlug.trim().toLowerCase();
    if (slug.length === 0) return null;
    if (slug.includes("claude")) return 200_000;
    if (slug.includes("gemini")) return 1_000_000;
    if (slug.includes("grok-4") || slug.includes("grok-code")) return 256_000;
    if (slug.includes("grok-3") || slug.includes("grok")) return 131_072;
    if (slug.includes("codex-spark")) return 128_000;
    if (slug.includes("gpt-4.1")) return 1_000_000;
    if (slug.includes("gpt-4o")) return 128_000;
    if (slug.startsWith("gpt-5") || slug.startsWith("gpt-6") || slug.includes("codex")) {
      return 272_000;
    }
    if (slug.startsWith("o1") || slug.startsWith("o3") || slug.startsWith("o4")) return 200_000;
    if (slug.includes("deepseek")) return 128_000;
    if (driver === "codex") return 272_000;
    if (driver === "claudeAgent") return 200_000;
    if (driver === "antigravity") return 1_000_000;
    if (driver === "grok") return 256_000;
    return null;
  };

  const resolveModelWindowTokens = (agentId: string, threadId: string | null): number | null => {
    if (threadId !== null) {
      const direct = threadContextUsage.get(threadId)?.windowTokens;
      if (typeof direct === "number" && Number.isFinite(direct) && direct > 0) {
        return Math.round(direct);
      }
      const linked = links.get(threadId)?.t3ThreadId;
      if (linked) {
        const linkedTokens = threadContextUsage.get(linked)?.windowTokens;
        if (typeof linkedTokens === "number" && Number.isFinite(linkedTokens) && linkedTokens > 0) {
          return Math.round(linkedTokens);
        }
      }
    }
    const bot = bots.profile(agentId);
    const selection = bot?.modelSelection;
    if (!selection) return null;

    const directOptionTokens = parseContextWindowTokenCount(
      getModelSelectionStringOptionValue(selection, "contextWindow"),
    );

    const provider =
      providers.find((entry) => entry.instanceId === selection.instanceId) ??
      providers.find((entry) =>
        entry.models.some(
          (model) => model.slug === selection.model || model.aliases?.includes(selection.model),
        ),
      );
    const matchedModel = provider?.models.find(
      (model) => model.slug === selection.model || model.aliases?.includes(selection.model),
    );

    const descriptorTokens = resolveContextWindowFromDescriptors(
      matchedModel?.capabilities?.optionDescriptors,
      selection,
    );
    if (descriptorTokens !== null) return descriptorTokens;

    const claudeCatalogTokens = resolveClaudeCatalogContextWindowTokens(
      BUNDLED_CLAUDE_MODEL_CATALOG,
      selection,
    );
    if (
      typeof claudeCatalogTokens === "number" &&
      Number.isFinite(claudeCatalogTokens) &&
      claudeCatalogTokens > 0
    ) {
      return Math.round(claudeCatalogTokens);
    }

    if (directOptionTokens !== null) return directOptionTokens;

    const driver = provider?.driver;
    const manifestCatalog = driver ? BUNDLED_MODEL_MANIFEST.providers?.[driver] : undefined;
    const manifestModel = manifestCatalog?.models.find(
      (entry) => entry.slug === selection.model || entry.aliases?.includes(selection.model),
    );
    const manifestProfile = manifestModel?.profile
      ? manifestCatalog?.profiles[manifestModel.profile]
      : undefined;
    const manifestTokens = resolveContextWindowFromDescriptors(
      manifestProfile?.capabilities?.optionDescriptors,
      selection,
    );
    if (manifestTokens !== null) return manifestTokens;

    return inferKnownModelContextWindowTokens(driver, selection.model);
  };

  const resolveUsedTokens = (threadId: string | null): number | null => {
    if (threadId === null) return null;
    const direct = threadContextUsage.get(threadId)?.usedTokens;
    if (typeof direct === "number" && Number.isFinite(direct) && direct >= 0) {
      return Math.round(direct);
    }
    const linked = links.get(threadId)?.t3ThreadId;
    if (linked) {
      const linkedTokens = threadContextUsage.get(linked)?.usedTokens;
      if (typeof linkedTokens === "number" && Number.isFinite(linkedTokens) && linkedTokens >= 0) {
        return Math.round(linkedTokens);
      }
    }
    const chars = delivery.contextCharacters(threadId);
    return chars > 0 ? Math.max(0, Math.round(chars / 4)) : null;
  };

  const buildContextState = (agentId: string, threadId: string | null): OpenBotContextState => {
    const key = threadId ?? `agent:${agentId}`;
    const meta = contextMeta.get(key);
    return {
      agentId,
      threadId,
      usedTokens: resolveUsedTokens(threadId),
      windowTokens: resolveModelWindowTokens(agentId, threadId),
      autoCompactAt: 0.8,
      cacheExpiryAt: meta?.cacheExpiryAt ?? null,
      lastCompactedAt: meta?.lastCompactedAt ?? null,
      lastCompactionTrigger: meta?.lastCompactionTrigger ?? null,
      compactionStatus: meta?.compactionStatus ?? "idle",
    };
  };

  const resolvePromptCacheTtlMs = (threadId: string | null): number | null => {
    if (threadId === null) return null;
    const direct = threadContextUsage.get(threadId)?.promptCacheTtlMs;
    if (typeof direct === "number" && Number.isFinite(direct) && direct > 0) {
      return Math.round(direct);
    }
    const linked = links.get(threadId)?.t3ThreadId;
    if (linked) {
      const linkedTtl = threadContextUsage.get(linked)?.promptCacheTtlMs;
      if (typeof linkedTtl === "number" && Number.isFinite(linkedTtl) && linkedTtl > 0) {
        return Math.round(linkedTtl);
      }
    }
    return null;
  };

  const fireCacheExpiryCompaction = (
    agentId: string,
    threadId: string,
    channelId: string | null,
    dueAt: number,
  ): void => {
    armedCacheExpiryTimers.delete(threadId);
    if (!cacheExpiryEnabled || safeMode.isActive()) return;
    // oxlint-disable-next-line effecttsgo/global-date -- Timer callback checks wall-clock lateness outside an Effect fiber.
    if (Date.now() - dueAt > CACHE_EXPIRY_LATE_LIMIT_MS) return;
    if ((resolveUsedTokens(threadId) ?? 0) < CACHE_EXPIRY_MIN_TOKENS) return;
    const isBusy =
      (channelId ? delivery.busy(agentId, channelId) : false) ||
      mailbox
        .unfinished()
        .some(
          (ctx) =>
            ctx.delivery.recipientAgentId === agentId &&
            (ctx.delivery.status === "running" || ctx.delivery.status === "starting"),
        );
    if (isBusy) return;
    const targetThreadId = links.get(threadId)?.t3ThreadId ?? threadId;
    const runEffect = Effect.gen(function* () {
      const nowIso = DateTime.formatIso(yield* DateTime.now);
      if (contextCompactor) {
        yield* contextCompactor(targetThreadId, `idle-compact:cache_expiry:${nowIso}`).pipe(
          Effect.ignore,
        );
      }
      clearThreadDeliveredContext(threadId);
      if (targetThreadId !== threadId) {
        clearThreadDeliveredContext(targetThreadId);
      }
      limits.resetContextCharacters(threadId);
      const prevUsage = threadContextUsage.get(threadId);
      if (prevUsage) {
        threadContextUsage.set(threadId, { ...prevUsage, usedTokens: 0 });
      }
      contextMeta.set(threadId, {
        lastCompactedAt: nowIso,
        lastCompactionTrigger: "cache_expiry",
        compactionStatus: "completed",
        cacheExpiryAt: null,
      });
    }).pipe(Effect.ignore);
    runSync(Effect.forkIn(runEffect, scope));
  };

  const armCacheExpiryCompaction = (input: {
    readonly agentId: string;
    readonly threadId: string;
    readonly channelId?: string | null | undefined;
    readonly delayMs?: number | undefined;
    readonly promptCacheTtlMs?: number | null | undefined;
  }): void => {
    cancelCacheExpiryCompaction(input.threadId);
    if (!cacheExpiryEnabled || safeMode.isActive() || !input.threadId) return;
    const ttlMs =
      input.promptCacheTtlMs !== undefined
        ? input.promptCacheTtlMs
        : resolvePromptCacheTtlMs(input.threadId);
    if (ttlMs === null || ttlMs < CACHE_EXPIRY_MIN_TTL_MS) return;
    const effectiveDelayMs = Math.max(
      10,
      Math.round(input.delayMs ?? ttlMs * CACHE_EXPIRY_FIRE_AT_TTL_SHARE),
    );
    // oxlint-disable-next-line effecttsgo/global-date -- Computing wall-clock due timestamp for setTimeout.
    const dueAt = Date.now() + effectiveDelayMs;
    const expiryIso = DateTime.formatIso(
      DateTime.addDuration(DateTime.nowUnsafe(), `${effectiveDelayMs} millis`),
    );
    const existing = contextMeta.get(input.threadId);
    contextMeta.set(input.threadId, {
      lastCompactedAt: existing?.lastCompactedAt ?? null,
      lastCompactionTrigger: existing?.lastCompactionTrigger ?? null,
      compactionStatus: existing?.compactionStatus ?? "idle",
      cacheExpiryAt: expiryIso,
    });
    // oxlint-disable-next-line effecttsgo/global-timers -- Idle cache-expiry timer matches upstream CacheExpiryCompaction.
    const timer = setTimeout(() => {
      fireCacheExpiryCompaction(input.agentId, input.threadId, input.channelId ?? null, dueAt);
    }, effectiveDelayMs);
    timer.unref?.();
    armedCacheExpiryTimers.set(input.threadId, {
      agentId: input.agentId,
      channelId: input.channelId ?? null,
      timer,
      dueAt,
    });
  };

  const contextAction = Effect.fn("OpenBot.contextAction")(function* (
    input: OpenBotContextAction,
  ): Effect.fn.Return<OpenBotContextResult, OpenBotChannelError> {
    if (input._tag === "setCacheExpiry") {
      cacheExpiryEnabled = input.enabled;
      if (input.delayMs !== undefined) cacheExpiryDelayMs = input.delayMs;
      if (!cacheExpiryEnabled) {
        cancelAllCacheExpiryTimers();
      }
      yield* persistCacheExpiryPreference();
      return {
        state: buildContextState("code", null),
        cacheExpiryEnabled,
        cacheExpiryDelayMs,
      };
    }
    const bot = bots.get(input.agentId);
    if (!bot) {
      return yield* new OpenBotChannelError({
        reason: "not-found",
        message: `Agent ${input.agentId} was not found.`,
      });
    }
    let resolvedThreadId: string | null = null;
    if (input.channelId && service.store.exists(input.channelId)) {
      resolvedThreadId = service.store.context(input.channelId, input.agentId).threadId;
    } else if (input.taskId) {
      resolvedThreadId = agentTasks.get(input.taskId)?.threadId ?? input.taskId;
    }
    const metaKey = resolvedThreadId ?? `agent:${input.agentId}`;

    if (input._tag === "status") {
      return {
        state: buildContextState(input.agentId, resolvedThreadId),
        cacheExpiryEnabled,
        cacheExpiryDelayMs,
      };
    }

    const isBusy =
      (input.channelId ? delivery.busy(input.agentId, input.channelId) : false) ||
      mailbox
        .unfinished()
        .some(
          (ctx) =>
            ctx.delivery.recipientAgentId === input.agentId &&
            (ctx.delivery.status === "running" || ctx.delivery.status === "starting"),
        );

    if (input._tag === "reset") {
      if (isBusy) {
        return yield* new OpenBotChannelError({
          reason: "refused",
          message: "Cannot reset context while the agent is actively running a turn.",
        });
      }
      if (resolvedThreadId) {
        cancelCacheExpiryCompaction(resolvedThreadId);
        clearThreadDeliveredContext(resolvedThreadId);
        const linked = links.get(resolvedThreadId);
        if (linked) clearThreadDeliveredContext(linked.t3ThreadId);
        yield* delivery.forgetThread(resolvedThreadId, true).pipe(Effect.ignore);
        limits.resetContextCharacters(resolvedThreadId);
        threadContextUsage.delete(resolvedThreadId);
      }
      contextMeta.set(metaKey, {
        lastCompactedAt: null,
        lastCompactionTrigger: null,
        compactionStatus: "idle",
        cacheExpiryAt: null,
      });
      return {
        state: buildContextState(input.agentId, resolvedThreadId),
        cacheExpiryEnabled,
        cacheExpiryDelayMs,
      };
    }

    // input._tag === "compact"
    if (isBusy) {
      return yield* new OpenBotChannelError({
        reason: "refused",
        message: "Cannot compact context while the agent is actively running a turn.",
      });
    }
    const nowIso = DateTime.formatIso(yield* DateTime.now);
    const trigger: OpenBotContextState["lastCompactionTrigger"] =
      input.reason === "cacheExpiry" ? "cache_expiry" : "manual";
    if (resolvedThreadId) {
      cancelCacheExpiryCompaction(resolvedThreadId);
      const targetThreadId = links.get(resolvedThreadId)?.t3ThreadId ?? resolvedThreadId;
      if (contextCompactor) {
        yield* contextCompactor(targetThreadId, `idle-compact:${trigger}:${nowIso}`).pipe(
          Effect.ignore,
        );
      }
      clearThreadDeliveredContext(resolvedThreadId);
      if (targetThreadId !== resolvedThreadId) {
        clearThreadDeliveredContext(targetThreadId);
      }
      limits.resetContextCharacters(resolvedThreadId);
    }
    contextMeta.set(metaKey, {
      lastCompactedAt: nowIso,
      lastCompactionTrigger: trigger,
      compactionStatus: "completed",
      cacheExpiryAt: null,
    });
    if (cacheExpiryEnabled && resolvedThreadId) {
      armCacheExpiryCompaction({
        agentId: input.agentId,
        threadId: resolvedThreadId,
        channelId: input.channelId ?? null,
      });
    }
    return {
      state: buildContextState(input.agentId, resolvedThreadId),
      cacheExpiryEnabled,
      cacheExpiryDelayMs,
    };
  });

  const SIDE_QUESTION_SOFT_DELETED_PLACEHOLDERS = new Set(["[deleted]", "[message deleted]"]);
  const askSideQuestion = Effect.fn("OpenBot.askSideQuestion")(function* (
    input: OpenBotSideQuestionInput,
  ): Effect.fn.Return<OpenBotSideQuestionResult, OpenBotChannelError> {
    if (!safeMode.isOperationAllowed("chat")) {
      return yield* new OpenBotChannelError({
        reason: "refused",
        message: "Server is in safe mode; side questions are temporarily disabled.",
      });
    }
    const isCode = input.agentId === "code";
    const bot = isCode ? undefined : bots.profile(input.agentId);
    if (!isCode && !bot) {
      return yield* new OpenBotChannelError({
        reason: "not-found",
        message: `Agent ${input.agentId} was not found.`,
      });
    }
    const agentProfile = isCode
      ? { id: "code", name: "Code", title: "Coding assistant", workspacePath: config.cwd }
      : { id: bot!.id, name: bot!.name, title: bot!.title, workspacePath: bot!.workspacePath };

    let modelSelection: ModelSelection | null = null;
    if (isCode) {
      modelSelection =
        settings.defaultModelSelection ??
        bots.workflowSelection({ provider: null, model: null, effort: null });
      if (!modelSelection) {
        return yield* new OpenBotChannelError({
          reason: "refused",
          message: "Code has no model configured.",
        });
      }
    } else {
      const choice = limits.choose(bot!);
      if (choice._tag === "none") {
        return yield* new OpenBotChannelError({
          reason: "refused",
          message: `${bot!.name} has no model configured.`,
        });
      }
      if (choice._tag === "held") {
        return yield* new OpenBotChannelError({
          reason: "refused",
          message: `${bot!.name} is at its usage limit.`,
        });
      }
      modelSelection = choice.selection;
    }

    const messages: SideQuestionMessage[] = [];
    if (input.channelId && service.store.exists(input.channelId)) {
      for (const row of service.store
        .messages(input.channelId)
        .slice(-SIDE_QUESTION_CHAT_MESSAGES)) {
        messages.push({
          author: row.author.kind === "agent" ? "assistant" : "user",
          senderName: row.author.name,
          senderAgentId:
            row.author.kind === "agent" && row.author.id !== agentProfile.id ? row.author.id : null,
          text: row.message.text,
        });
      }
    } else if (input.threadId) {
      const deletedIds = readDeletedMessageIdsForBot(agentProfile.id, input.threadId);
      const linkByT3 = links.byT3Thread(input.threadId);
      const matchedTask =
        agentTasks.getByThreadId(input.threadId) ??
        agentTasks.get(input.threadId) ??
        (linkByT3 ? agentTasks.getByThreadId(linkByT3.openbotThreadId) : null);
      if (matchedTask && (isCode || matchedTask.agentId === agentProfile.id)) {
        const taskDeletedIds = new Set([
          ...deletedIds,
          ...readDeletedMessageIdsForBot(agentProfile.id, matchedTask.threadId),
        ]);
        const taskMessages = agentTasks
          .messages(matchedTask.id)
          .filter(
            (entry) =>
              !taskDeletedIds.has(entry.id) &&
              !SIDE_QUESTION_SOFT_DELETED_PLACEHOLDERS.has(entry.text.trim().toLowerCase()),
          )
          .slice(-SIDE_QUESTION_CHAT_MESSAGES);
        if (taskMessages.length > 0) {
          for (const entry of taskMessages) {
            messages.push({
              author: entry.role,
              text: entry.text,
            });
          }
        } else {
          const linkedT3 = links.get(matchedTask.threadId)?.t3ThreadId ?? input.threadId;
          const chat = yield* delivery
            .chatMessages(bot?.projectId ?? null, ThreadId.make(linkedT3), "latest", {
              includeWorkThreads: true,
              limit: SIDE_QUESTION_CHAT_MESSAGES,
              deletedMessageIds: taskDeletedIds,
            })
            .pipe(Effect.orElseSucceed(() => null));
          if (chat) {
            for (const row of chat.messages
              .filter(
                (entry) =>
                  !taskDeletedIds.has(entry.id) &&
                  !SIDE_QUESTION_SOFT_DELETED_PLACEHOLDERS.has(entry.text.trim().toLowerCase()),
              )
              .slice(-SIDE_QUESTION_CHAT_MESSAGES)) {
              messages.push({
                author: row.author,
                text: row.text,
              });
            }
          }
        }
      } else {
        const chat = yield* delivery
          .chatMessages(bot?.projectId ?? null, ThreadId.make(input.threadId), "latest", {
            includeWorkThreads: true,
            limit: SIDE_QUESTION_CHAT_MESSAGES,
            deletedMessageIds: deletedIds,
          })
          .pipe(Effect.orElseSucceed(() => null));
        if (chat) {
          for (const row of chat.messages
            .filter(
              (entry) =>
                !deletedIds.has(entry.id) &&
                !SIDE_QUESTION_SOFT_DELETED_PLACEHOLDERS.has(entry.text.trim().toLowerCase()),
            )
            .slice(-SIDE_QUESTION_CHAT_MESSAGES)) {
            messages.push({
              author: row.author,
              text: row.text,
            });
          }
        }
      }
    }

    const instructionsFile = yield* readPromptInstructionsFile(agentProfile.workspacePath).pipe(
      Effect.orElseSucceed(() => null),
    );
    const prompt =
      ANSWER_FRAME +
      sideQuestionPrompt(
        { name: agentProfile.name, title: agentProfile.title },
        messages,
        input,
        instructionsFile?.text ?? null,
      );
    const generated = yield* textGeneration
      .generateTranscriptionPostProcessing({
        cwd: agentProfile.workspacePath,
        modelSelection: modelSelection as Parameters<
          typeof textGeneration.generateTranscriptionPostProcessing
        >[0]["modelSelection"],
        prompt,
      })
      .pipe(
        Effect.timeoutOption("45 seconds"),
        Effect.mapError((cause) => {
          const message = String(cause);
          if (isUsageLimitError(message)) {
            limits.recordUsageLimit(modelSelection, parseUsageLimitResetAt(message));
          }
          return new OpenBotChannelError({
            reason: "failed",
            message: `Side question failed: ${message}`,
          });
        }),
      );
    if (Option.isNone(generated)) {
      return yield* new OpenBotChannelError({
        reason: "failed",
        message: "Side question timed out.",
      });
    }
    const answer = generated.value.transcription.trim().slice(0, SIDE_QUESTION_TEXT_LIMIT);
    return {
      answer,
      agentId: agentProfile.id,
      model: modelSelection.model,
    };
  });

  const runFinishCheck = Effect.fn("OpenBot.runFinishCheck")(function* (
    agentId: string,
    input: FinishCheckInput,
  ): Effect.fn.Return<{
    readonly verdict: FinishCheckResult["verdict"];
    readonly gap: string | null;
  }> {
    if (!approvalAutomation.finishCheckEnabled()) {
      return { verdict: "done" as const, gap: null };
    }
    const bot = bots.profile(agentId);
    if (!bot) return { verdict: "done" as const, gap: null };
    const choice = limits.choose(bot);
    const modelSelection =
      choice._tag === "none"
        ? null
        : choice._tag === "held"
          ? bot.modelSelection
          : choice.selection;
    if (!modelSelection) return { verdict: "done" as const, gap: null };
    const prompt = ANSWER_FRAME + finishCheckPrompt(input);
    const generated = yield* textGeneration
      .generateTranscriptionPostProcessing({
        cwd: bot.workspacePath,
        modelSelection: modelSelection as Parameters<
          typeof textGeneration.generateTranscriptionPostProcessing
        >[0]["modelSelection"],
        prompt,
      })
      .pipe(
        Effect.timeoutOption("30 seconds"),
        Effect.orElseSucceed(() => Option.none()),
      );
    if (Option.isNone(generated)) return { verdict: "done" as const, gap: null };
    const extracted = yield* Effect.try({
      try: () => extractJsonObject(generated.value.transcription),
      catch: () => null,
    }).pipe(Effect.orElseSucceed(() => null));
    if (!extracted) return { verdict: "done" as const, gap: null };
    const decoded = yield* decodeFinishCheckResult(extracted).pipe(
      Effect.orElseSucceed(() => null),
    );
    if (!decoded) return { verdict: "done" as const, gap: null };
    const rawGap = finishCheckGap(decoded);
    const gap = rawGap && !namesRoutineOnlyTool(rawGap) ? rawGap : null;
    return { verdict: decoded.verdict, gap };
  });

  const attentionRegistry = yield* makeAttentionRegistry({
    onChanged: () => runSync(PubSub.publish(attentionEvents, undefined)),
  });
  attentionRegistry.attachSource({
    source: "ask-ui",
    listPending: () =>
      askUi
        .snapshot()
        .pendingRequests.filter((req) => req.status === "pending")
        .map((req) => askUiRequestToAttentionEntry(req)),
    resolve: Effect.fn("OpenBot.resolveAskUiAttention")(function* (requestId, answer) {
      const rec =
        typeof answer === "object" && answer !== null ? (answer as Record<string, unknown>) : {};
      const actionId = typeof rec.actionId === "string" ? rec.actionId : "confirm";
      const rawValues =
        typeof rec.values === "object" && rec.values !== null
          ? (rec.values as Record<string, unknown>)
          : {};
      const values: Record<string, string | readonly string[]> = {};
      for (const [k, v] of Object.entries(rawValues)) {
        if (typeof v === "string") {
          values[k] = v;
        } else if (Array.isArray(v)) {
          values[k] = v.map(String);
        } else if (typeof v === "boolean" || typeof v === "number") {
          values[k] = String(v);
        }
      }
      if (rec.skip === true) {
        yield* askUi.action({ _tag: "skip", requestId });
      } else {
        yield* askUi.action({ _tag: "respond", requestId, actionId, values });
      }
    }),
  });
  attentionRegistry.attachSource({
    source: "vault",
    listPending: () =>
      vault.snapshot().pendingSecretRequests.map((req) => vaultRequestToAttentionEntry(req)),
    resolve: (requestId, answer) => {
      const approved =
        typeof answer === "boolean"
          ? answer
          : typeof answer === "object" && answer !== null
            ? (answer as Record<string, unknown>).approved === true
            : false;
      return vault
        .action({ _tag: "respondSecretRequest", requestId, approved })
        .pipe(Effect.asVoid);
    },
  });
  attentionRegistry.attachSource({
    source: "email",
    listPending: () => [
      ...email.listPendingConfirmations().map((conf) => emailConfirmationToAttentionEntry(conf)),
      ...outlook
        .snapshot()
        .pendingSendConfirmations.map((conf) => emailConfirmationToAttentionEntry(conf)),
    ],
    resolve: (requestId, answer) => {
      const approved =
        typeof answer === "boolean"
          ? answer
          : typeof answer === "object" && answer !== null
            ? (answer as Record<string, unknown>).approved === true ||
              (answer as Record<string, unknown>).decision === "send"
            : false;
      const decision = approved ? ("send" as const) : ("cancel" as const);
      if (outlook.snapshot().pendingSendConfirmations.some((conf) => conf.id === requestId)) {
        return outlook
          .action({ _tag: "respondSendConfirmation", confirmationId: requestId, decision })
          .pipe(Effect.asVoid);
      }
      return email
        .action({ _tag: "respondSendConfirmation", confirmationId: requestId, decision })
        .pipe(Effect.asVoid);
    },
  });
  attentionRegistry.attachSource({
    source: "near",
    listPending: () =>
      extensions
        .snapshot()
        .nearWallet.pendingRequests.filter((req) => req.status === "pending")
        .map((req) => nearSignRequestToAttentionEntry(req)),
    resolve: (requestId, answer) => {
      const approved =
        typeof answer === "boolean"
          ? answer
          : typeof answer === "object" && answer !== null
            ? (answer as Record<string, unknown>).approved === true
            : false;
      return extensions
        .action({ _tag: "respondNearSignRequest", requestId, approved })
        .pipe(Effect.asVoid);
    },
  });
  attentionRegistry.attachSource({
    source: "mobile-bridge",
    listPending: () =>
      mobileBridge
        .snapshot()
        .pendingRequests.filter((req) => req.status === "pending")
        .map((req) => mobileBridgeRequestToAttentionEntry(req)),
    resolve: (requestId, answer) => {
      const rec =
        typeof answer === "object" && answer !== null ? (answer as Record<string, unknown>) : {};
      return (
        rec.decline === true
          ? mobileBridge.action({
              _tag: "decline",
              requestId,
              ...(typeof rec.reason === "string" ? { reason: rec.reason } : {}),
            })
          : mobileBridge.action({
              _tag: "respond",
              requestId,
              status: rec.status === "saved" || rec.status === "declined" ? rec.status : "shared",
              ...(typeof rec.error === "string" ? { error: rec.error } : {}),
            })
      ).pipe(Effect.asVoid);
    },
  });

  const hostResourcesOpt = yield* Effect.serviceOption(HostResources.HostResources);
  const hostMemorySampler = Option.isSome(hostResourcesOpt)
    ? yield* makeHostMemoryFromHostResources(hostResourcesOpt.value, {
        onError: (msg, err) => logError(msg, err),
      })
    : null;
  if (hostMemorySampler) {
    yield* hostMemorySampler.start();
  }
  const memoryHold = yield* makeMemoryHold({
    memory: hostMemorySampler,
    hooks: {
      scheduleAll: () => {
        for (const bot of bots.all()) delivery.schedule(bot.id);
      },
      retryWaiting: () => {
        for (const bot of bots.all()) delivery.schedule(bot.id);
      },
      releaseIdleThreads: () => Effect.void,
      releaseQuietBackgroundThreads: () => Effect.void,
      releaseIdleBrowserTabs: () => Effect.void,
      emitError: (code, error, agentId) =>
        logError(`MemoryHold ${code}${agentId ? ` (${agentId})` : ""}`, error),
    },
  });
  yield* memoryHold.start();

  const bootRecovery = yield* makeBootRecovery({
    database,
    mailbox,
    listAgentIds: () => bots.all().map((bot) => bot.id),
    providerForAgent: (agentId) => {
      const profile = bots.profile(agentId);
      const instanceId = profile?.modelSelection?.instanceId;
      return instanceId ? (bots.driverOf(instanceId) ?? instanceId) : null;
    },
    recoverChannels: () =>
      service.recover().pipe(
        Effect.mapError(
          (error) =>
            new OpenBotChannelError({
              reason: "failed",
              message: `Channel boot recovery failed: ${String(error)}`,
            }),
        ),
      ),
    reconcileRoutines: () =>
      Effect.sync(() => {
        for (const bot of bots.all()) agentRoutines.reconcile(bot.id);
      }),
    emitQueue: () => runSync(PubSub.publish(events, { type: "queue" })),
    emitError: (code, error, agentId) =>
      logError(`BootRecovery ${code}${agentId ? ` (${agentId})` : ""}`, error),
  });

  const sendMessage = yield* makeBotMessages(bots, mailbox, config.attachmentsDir, (id) =>
    delivery.schedule(id),
  );

  const watchRelayKeyPath = path.join(config.stateDir, "openbot-watch-relay-key-v1.json");
  const watchRelayWantedPath = path.join(config.stateDir, "openbot-watch-relay-wanted-v1.json");
  const watchTicketSecret = yield* Config.option(
    Config.Redacted("OPENBOT_WATCH_TICKET_SECRET"),
  ).pipe(
    Effect.map((secretOpt) =>
      Option.isSome(secretOpt) ? Redacted.value(secretOpt.value).trim() : "",
    ),
    Effect.orElseSucceed(() => ""),
  );
  let watchWantedState: WatchRelayWanted = { wantedUntil: 0 };

  const loadWatchRelayKey = Effect.gen(function* (): Effect.fn.Return<WatchRelayKey | null> {
    const existingRaw = yield* fs
      .readFileString(watchRelayKeyPath)
      .pipe(Effect.orElseSucceed(() => null));
    if (existingRaw) {
      const decoded = Option.getOrNull(decodeUnknownJsonOption(existingRaw));
      const parsed =
        typeof decoded === "object" && decoded !== null
          ? (decoded as { publicKey?: unknown; privateKey?: unknown })
          : null;
      if (parsed && typeof parsed.publicKey === "string" && typeof parsed.privateKey === "string") {
        const privateKey = yield* Effect.tryPromise({
          try: () => importWatchRelayPrivateKey(parsed.privateKey as string),
          catch: () => null,
        }).pipe(Effect.orElseSucceed(() => null));
        if (privateKey) {
          return { publicKey: parsed.publicKey, privateKey };
        }
      }
    }
    const generated = yield* Effect.tryPromise({
      try: () => createStoredWatchRelayKeyPair(),
      catch: () => null,
    }).pipe(Effect.orElseSucceed(() => null));
    if (!generated) return null;
    const encoded = yield* encodeUnknownJson({
      publicKey: generated.publicKey,
      privateKey: generated.privateKey,
    }).pipe(Effect.orElseSucceed(() => null));
    if (encoded !== null) {
      yield* fs.writeFileString(watchRelayKeyPath, encoded).pipe(Effect.ignore);
      yield* fs.chmod(watchRelayKeyPath, 0o600).pipe(Effect.ignore);
    }
    const privateKey = yield* Effect.tryPromise({
      try: () => importWatchRelayPrivateKey(generated.privateKey),
      catch: () => null,
    }).pipe(Effect.orElseSucceed(() => null));
    return privateKey ? { publicKey: generated.publicKey, privateKey } : null;
  });

  const buildWatchSnapshot = (
    context: {
      readonly hostId: string;
      readonly watchKey: string;
      readonly language?: string | undefined;
    },
    generatedAt: number,
  ): WatchSnapshot => {
    const hostName = "T3 Code";
    const agents = bots.all().map((bot) => {
      const pending = attentionRegistry.pendingForAgent(bot.id);
      const first = pending[0];
      return {
        serverId: context.hostId,
        id: bot.id,
        name: bot.name,
        server: hostName,
        color: "#4f46e5",
        pinned: false,
        unread: 0,
        state: pending.length > 0 ? ("waiting" as const) : ("idle" as const),
        detail: first?.summary || null,
        updated: first?.createdAt ?? null,
        turnId: first?.turnId ?? null,
        reply: null,
        wait: first
          ? {
              kind: "approval" as const,
              requestId: first.requestId,
              title: first.title,
              body: first.summary,
              where: null,
              why: null,
              whole: true,
            }
          : null,
      };
    });
    const channelsList = service.store
      .ids()
      .filter((id) => service.store.exists(id))
      .map((id) => {
        const ch = service.store.get(id);
        return {
          serverId: context.hostId,
          id: ch.id,
          name: ch.name,
          server: hostName,
          color: "#4f46e5",
          members: ch.members.map((m) => m.agentId),
          unread: 0,
          working: false,
          updated: null,
          author: null,
          reply: null,
        };
      });
    return {
      version: WATCH_PROTOCOL_VERSION,
      state: "ready",
      generatedAt,
      live: true,
      paused: safeMode.isActive(),
      accent: "#4f46e5",
      language: context.language ?? "en",
      text: {},
      servers: [
        {
          id: context.hostId,
          name: hostName,
          online: true,
          watchKey: context.watchKey,
        },
      ],
      agents,
      channels: channelsList,
    };
  };

  const runWatchCommand = Effect.fn("WatchRelay.runCommand")(function* (
    member: { readonly id: string; readonly role: "owner" | "admin" | "member" },
    command: Parameters<
      NonNullable<ReturnType<ConstructorParameters<typeof WatchRelayService>[0]["commands"]>>["run"]
    >[1],
    context: Parameters<
      NonNullable<ReturnType<ConstructorParameters<typeof WatchRelayService>[0]["commands"]>>["run"]
    >[2],
  ) {
    const responder = {
      memberId: member.id,
      owner: member.role === "owner",
      canAdminister: member.role === "owner" || member.role === "admin",
      privileged: member.role === "owner" || member.role === "admin",
    };
    switch (command.type) {
      case "approve":
      case "deny": {
        yield* attentionRegistry
          .resolve(command.requestId, { approved: command.type === "approve" }, responder)
          .pipe(Effect.ignore);
        break;
      }
      case "answer": {
        yield* attentionRegistry
          .resolve(command.requestId, { values: command.answers }, responder)
          .pipe(Effect.ignore);
        break;
      }
      case "send": {
        if (bots.has(command.agentId)) {
          yield* mailbox
            .enqueue({
              recipientAgentIds: [command.agentId],
              sender: { kind: "user" },
              text: command.text,
            })
            .pipe(Effect.ignore);
          delivery.schedule(command.agentId);
        }
        break;
      }
      case "sendChannel": {
        if (service.store.exists(command.channelId)) {
          const operationId = command.messageId ?? (yield* random.uuidV4());
          yield* service
            .command(
              {
                type: "send",
                operationId,
                channelId: command.channelId,
                text: command.text,
                recipientAgentId: null,
                replyToMessageId: null,
                attachmentDraftIds: [],
              },
              { id: member.id, name: member.id },
            )
            .pipe(Effect.ignore);
        }
        break;
      }
      default:
        break;
    }
    const nowMs = yield* Clock.currentTimeMillis;
    return { result: { ok: true as const }, snapshot: buildWatchSnapshot(context, nowMs) };
  });

  const verifyWatchTicket = Effect.fn("WatchRelay.verifyTicket")(function* (ticket: string) {
    const parts = ticket.split(".");
    if (parts.length !== 3) {
      return yield* new WatchRelayError({ message: "Invalid watch ticket format." });
    }
    const payloadRaw = Buffer.from(parts[1]!, "base64url").toString("utf8");
    const decoded = Option.getOrNull(decodeUnknownJsonOption(payloadRaw));
    const payload =
      typeof decoded === "object" && decoded !== null
        ? (decoded as Partial<WatchTicketClaims>)
        : null;
    if (
      !payload ||
      payload.aud !== WATCH_TICKET_AUDIENCE ||
      typeof payload.jti !== "string" ||
      typeof payload.watchSessionId !== "string" ||
      typeof payload.hostId !== "string" ||
      typeof payload.userId !== "string" ||
      typeof payload.membershipId !== "string" ||
      (payload.role !== "owner" && payload.role !== "admin" && payload.role !== "member") ||
      typeof payload.authEpoch !== "number" ||
      typeof payload.clientPublicKey !== "string" ||
      typeof payload.iat !== "number" ||
      typeof payload.exp !== "number"
    ) {
      return yield* new WatchRelayError({ message: "Invalid watch ticket claims." });
    }
    if (!watchTicketSecret) {
      return yield* new WatchRelayError({
        message: "Watch ticket verification secret is not configured.",
      });
    }
    const signatureValid = yield* Effect.tryPromise({
      try: async () => {
        const key = await crypto.subtle.importKey(
          "raw",
          new TextEncoder().encode(watchTicketSecret),
          { name: "HMAC", hash: "SHA-256" },
          false,
          ["verify"],
        );
        return crypto.subtle.verify(
          "HMAC",
          key,
          Buffer.from(parts[2]!, "base64url"),
          new TextEncoder().encode(`${parts[0]}.${parts[1]}`),
        );
      },
      catch: (cause) =>
        new WatchRelayError({ message: "Watch ticket signature verification failed.", cause }),
    });
    if (!signatureValid) {
      return yield* new WatchRelayError({ message: "Watch ticket signature mismatch." });
    }
    const nowMs = yield* Clock.currentTimeMillis;
    if (payload.exp * 1000 <= nowMs) {
      return yield* new WatchRelayError({ message: "Watch ticket expired." });
    }
    return payload as WatchTicketClaims;
  });

  const watchRelay = new WatchRelayService({
    hostId: () => emailServerId,
    key: loadWatchRelayKey,
    wanted: {
      load: () =>
        fs.readFileString(watchRelayWantedPath).pipe(
          Effect.map((raw) => {
            const decoded = Option.getOrNull(decodeUnknownJsonOption(raw));
            if (
              typeof decoded === "object" &&
              decoded !== null &&
              typeof (decoded as { wantedUntil?: unknown }).wantedUntil === "number" &&
              Number.isFinite((decoded as { wantedUntil: number }).wantedUntil)
            ) {
              watchWantedState = { wantedUntil: (decoded as { wantedUntil: number }).wantedUntil };
            }
            return watchWantedState;
          }),
          Effect.orElseSucceed(() => watchWantedState),
        ),
      get: () => watchWantedState,
      set: (next) => {
        watchWantedState = next;
        return encodeUnknownJson(next).pipe(
          Effect.flatMap((serialized) => fs.writeFileString(watchRelayWantedPath, serialized)),
          Effect.mapError(
            (cause) =>
              new WatchRelayError({ message: "Failed to persist watch wanted state.", cause }),
          ),
        );
      },
    },
    ingress: {
      acquireWatchRelay: () => () => {},
      authEpoch: () => 1,
    },
    verifyTicket: verifyWatchTicket,
    member: (membershipId, role) => ({
      id: membershipId,
      userId: membershipId,
      role,
      disabled: false,
    }),
    commands: () => ({
      run: runWatchCommand,
    }),
  });
  yield* watchRelay.start();
  yield* Effect.addFinalizer(() => watchRelay.dispose());

  return OpenBotChannels.of({
    watchRelay,
    webhooks,
    workflows,
    routineAutomation,
    flows,
    routineFeed: yield* makeBotRoutineFeed(
      path.join(config.stateDir, "openbot-routine-feed-v1.json"),
      {
        channels: service,
        listAgents: () => bots.all(),
        listRoutines: (id) => agentRoutines.list(id),
        listChannelRoutines: (id) => routines.list(id),
        listRoutineRuns: ({ agentId, routineId, limit }) =>
          agentRoutines.listRuns(agentId, routineId, limit),
        listChannelRoutineRuns: ({ channelId, routineId, limit }) =>
          routines.listRuns(channelId, routineId, limit),
      },
    ),
    tables,
    dashboard,
    vault,
    crm,
    github,
    githubMcpProxy,
    agentTasks,
    messaging,
    email,
    computerUse,
    extensions,
    dashboardPages,
    widgets,
    agentExtras,
    askUi,
    mcpAccess,
    clientComputer,
    routineResults,
    library,
    adminPolicies,
    browserProfiles,
    googleApps,
    approvalAutomation,
    queueControls,
    clientBrowser,
    mobileBridge,
    followUps,
    outlook,
    archivedThreads,
    spreadsheet,
    meet,
    externalImBridge,
    agentAccess,
    safeMode,
    notificationRules,
    notificationRulesEvents,
    attentionRegistry,
    attentionEvents,
    memoryHold,
    bootRecovery,
    isSafeMode: () => safeMode.isActive(),
    handleMeetCommand: meet.handleCommand,
    askSideQuestion,
    contextAction,
    runFinishCheck,
    sidebar,
    sidebarChatIds,
    generateProfile: hooks.generateProfile,
    service,
    channelParallelLimit,
    setChannelParallelLimit,
    deleteChannelParallelLimit,
    agentRoutines,
    routines,
    returns,
    botMemories,
    browsingSteps,
    skills,
    reviewInterval: () => settings.openbotMemoryReviewInterval,
    folders,
    memoriesForProject: (projectId) => {
      const bot = bots.forProject(projectId);
      const agentId = bot ? bot.id : "code";
      return isOpenBotMemoryActive(agentId) ? botMemories.essentialBlock(agentId) : null;
    },
    mailbox,
    sendMessage,
    database,
    bots,
    links,
    clearThreadHistory: Effect.fn("OpenBotChannels.clearThreadHistory")((threadId) => {
      clearThreadDeliveredContext(threadId);
      const linked = links.get(threadId);
      if (linked) clearThreadDeliveredContext(linked.t3ThreadId);
      return delivery.forgetThread(threadId, true);
    }),
    chatCleared: Effect.fn("OpenBotChannels.chatCleared")((botId, threadId) => {
      clearThreadDeliveredContext(threadId);
      return delivery.chatCleared(botId, threadId);
    }),
    retireThread: (threadId) => {
      clearThreadDeliveredContext(threadId);
      const current = links.get(threadId);
      if (current) clearThreadDeliveredContext(current.t3ThreadId);
      delivery.retireThread(threadId, current?.t3ThreadId);
      links.retire(threadId);
    },
    limits,
    turns,
    placeProject,
    events,
    wakeBot: Effect.fn("OpenBotChannels.wakeBot")(function* (agentId: string) {
      delivery.schedule(agentId);
      yield* service.wake();
    }),
    runWith: (port) => {
      delivery = port;
    },
    bindOrchestratorBotCreator: (creator) => {
      orchestratorBotCreator = creator;
    },
    bindCodeScreenAsk: (handler) => {
      codeScreenAskHandler = handler;
    },
    bindCodeVoice: (handler) => {
      codeVoiceHandler = handler;
    },
    bindWorkflowBuilderRunner: (runner) => {
      workflowBuilderRunner = runner;
    },
    settleGeminiLiveChannelOps,
    pendingGeminiLiveChannelOpCount: () => geminiLiveChannelOps.size,
    siteMemoriesBlockForTurn,
    watchedGitHubRepositories: () => new Set(watchedGitHubRepositories),
    syncWatchedGitHubRepositories,
    gatedVoiceModels: () =>
      agentExtras.voiceAudioControl.gate(
        bots.workflowModels().map((model) => ({
          provider: model.provider,
          id: model.id,
          name: model.name,
          hearsAudio: AUDIO_HEARING_PROVIDERS.has(model.provider),
        })),
      ),
    canAgentHearAudio: (agentId) => {
      const profile = bots.profile(agentId);
      const driver = profile?.modelSelection
        ? (bots.driverOf(profile.modelSelection.instanceId) ?? profile.modelSelection.instanceId)
        : undefined;
      const provider = driver === "claudeAgent" ? "claude" : driver;
      if (!provider) return false;
      const gated = agentExtras.voiceAudioControl.gate([
        {
          provider,
          hearsAudio: AUDIO_HEARING_PROVIDERS.has(provider as AgentProviderId),
        },
      ]);
      return gated[0]?.hearsAudio === true;
    },
    bindContextCompactor: (compactor) => {
      contextCompactor = compactor;
    },
    bindMcpBotMutator: (mutator) => {
      mcpBotMutator = mutator;
    },
    bindBotDmOrchestrator: (hooks) => {
      botDmOrchestratorHooks = hooks;
    },
    botDmOrchestrator: () => botDmOrchestratorHooks,
    bindServerUpdate,
    recordThreadContextUsage,
    armCacheExpiryCompaction,
    cancelCacheExpiryCompaction,
    recordTurnCost,
    markTurnStarted,
    markTurnFinished,
    activeTurnMeta,
    isTurnActive,
    isAgentMemoryEnabled,
    isOpenBotMemoryActive,
    agentMemoryChoice,
    markPendingChannelWorkThread,
    clearPendingChannelWorkThread,
    isPendingChannelWorkThread,
    isChannelWorkThread,
    stopMcpTask,
    agentMemorySettingsView,
    agentExternalMemory,
    setAgentMemorySetting,
    callExternalMemoryTool,
    bindExternalMemoryInvoker: (invoker) => {
      externalMemoryInvoker = invoker;
    },
    buildTurnContext,
    recordMessagingPing,
    recordDeliveryAnswer: ({
      agentId,
      deliveryId,
      turnId,
      text,
      status,
      modelSelection,
      startedAt,
    }) => {
      if (text !== null && text.trim().length > 0) {
        recordTurnAnswer(agentId, turnId, text);
      }
      if (status === "completed") {
        const completedSelection =
          modelSelection !== undefined ? modelSelection : bots.profile(agentId)?.modelSelection;
        if (completedSelection) {
          limits.completed(completedSelection, { startedAt: startedAt ?? null });
        }
      }
      if (geminiLiveDeliveryIds.delete(deliveryId)) {
        agentExtras.recordGeminiLiveReply(agentId, deliveryId, {
          success: status === "completed" && text !== null && text.trim().length > 0,
          text:
            text !== null && text.trim().length > 0 ? text : "The agent did not finish an answer.",
          turnId,
        });
      }
      const deliveryChannelId = mailbox.getDelivery(deliveryId)?.channelId;
      if (deliveryChannelId !== undefined) {
        settleGeminiLiveChannelOps(deliveryChannelId, { status, text, turnId });
      }
      const linkedTaskId = mailbox.taskIdForDelivery(deliveryId);
      const existingTask = linkedTaskId ? agentTasks.get(linkedTaskId) : null;
      if (linkedTaskId && existingTask) {
        if (text !== null && text.trim().length > 0) {
          agentTasks.recordAssistantMessage(linkedTaskId, text, turnId);
        }
        const outcome =
          status === "completed"
            ? "completed"
            : status === "cancelled" || status === "interrupted"
              ? "interrupted"
              : "failed";
        if (existingTask.state === "running" || existingTask.state === "queued") {
          agentTasks.markCompleted(
            linkedTaskId,
            outcome,
            outcome === "failed" ? (text ?? "Task failed.") : null,
            { turnId, answer: text },
          );
        } else {
          agentTasks.reportCompletedTurn(linkedTaskId, {
            turnId,
            status: outcome,
            answer: text,
          });
        }
        const taskThreadId = agentTasks.get(linkedTaskId)?.threadId;
        if (outcome === "completed" && taskThreadId) {
          armCacheExpiryCompaction({ agentId, threadId: taskThreadId });
        }
      }
      notifyMcpAgentEvent();
    },
  });
});

export const layer = Layer.effect(OpenBotChannels, make).pipe(
  Layer.provide(ServerSecretStore.layer),
  Layer.provide(SecureRandom.layerWebCrypto),
);

/** Resolve against the live channel on each call, including after membership changes. */
export function currentBotChannel(channels: OpenBotChannels["Service"], link: ThreadLink) {
  const store = channels.service.store;
  const id = store.channelForThread(link.openbotThreadId);
  if (id == null || !store.exists(id)) return;
  const channel = store.get(id);
  if (channel.members.some((member) => member.agentId == link.agentId)) return channel;
}

export function channelBrowserAllowed(channels: OpenBotChannels["Service"], link: ThreadLink) {
  const channel = currentBotChannel(channels, link);
  return channel !== undefined && channelAllowsBrowser(channel, link.agentId);
}
