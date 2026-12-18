import {
  channelAllowsBrowser,
  ChannelRequestReturns,
  ChannelService,
  DASHBOARD_FILE,
  folderInside,
  MailboxStore,
  OpenBotDatabase,
  readAgentInstructionsFile,
  saveAgentInstructionsFile,
  SidebarLayoutStore,
  StoredStateFailure,
  runRoutineCheckScript,
  userSendKey,
  workflowScheduleDueAt,
  WorkflowStore,
  type AgentProviderId,
  type AttachmentSummary,
  type EmailError,
  type EmailErrorCode,
  type MessagingPostFailure,
} from "@t3tools/openbot-vendor";
import * as DateTime from "effect/DateTime";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Mime from "effect/http/Mime";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import * as Scope from "effect/Scope";

import { createAttachmentId, resolveAttachmentPath } from "../attachmentStore.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import {
  ChatAttachmentId,
  isOpenBotWorkThreadId,
  McpServerName,
  OPENBOT_CHANNEL_PARALLEL_LIMIT_DEFAULT,
  OPENBOT_CHANNEL_PARALLEL_LIMIT_MAX,
  OPENBOT_CHANNEL_PARALLEL_LIMIT_MIN,
  OpenBotChannelError,
  ProjectId,
  PROVIDER_SEND_TURN_MAX_FILE_BYTES,
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
  type ServerSettingsError,
  type ModelSelection,
  type RuntimeMode,
} from "@t3tools/contracts";
import { ProviderRegistry } from "../provider/ProviderRegistry.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { TextGeneration } from "../textGeneration/TextGeneration.ts";
import { makeBotTables } from "./BotTables.ts";
import { makeBotDashboard } from "./BotDashboard.ts";
import { makeBotFolders } from "./BotFolders.ts";
import { makeBotSkills } from "./BotSkills.ts";
import { makeBotMessages } from "./BotMessages.ts";
import { BotMemoryStore } from "./BotMemories.ts";
import { BotRegistry } from "./BotRegistry.ts";
import { BotUsageLimits } from "./BotUsageLimits.ts";
import { ChannelPictures } from "./ChannelPictures.ts";
import { makeBotWorkflows } from "./BotWorkflows.ts";
import { makeBotVault } from "./BotVault.ts";
import { makeBotCrm } from "./BotCrm.ts";
import { makeBotGitHub } from "./BotGitHub.ts";
import { makeBotMessaging, type PlatformOrchestratorPreset } from "./BotMessaging.ts";
import { makeBotEmail } from "./BotEmail.ts";
import { makeBotComputerUse } from "./BotComputerUse.ts";
import { makeBotExtensions } from "./BotExtensions.ts";
import { makeBotDashboardPages } from "./BotDashboardPages.ts";
import { makeBotWidgets } from "./BotWidgets.ts";
import { makeBotAgentExtras } from "./BotAgentExtras.ts";
import { createOpenBotMcpActionsHost, makeBotMcpAccess } from "./BotMcpAccess.ts";
import { makeBotClientComputer } from "./BotClientComputer.ts";
import { makeBotRoutineResults } from "./BotRoutineResults.ts";
import { makeBotLibrary } from "./BotLibrary.ts";
import { makeBotAdminPolicies, type AppendAuditInput } from "./BotAdminPolicies.ts";
import { makeBotRoutineFlows } from "./BotRoutineFlows.ts";
import { makeBotRoutineAutomation } from "./BotRoutineAutomation.ts";
import { makeBotRoutineFeed } from "./BotRoutineFeed.ts";
import { makeBotWebhooks } from "./BotWebhooks.ts";
import { BotRoutines } from "./BotRoutines.ts";
import { ChannelRoutines } from "./ChannelRoutines.ts";
import { ChannelTurnState } from "./ChannelTurnState.ts";
import { ThreadLinks, type ThreadLink } from "./ThreadLinks.ts";
import {
  type ChannelEvent,
  type DeliveryPort,
  idleDeliveryPort,
  makeChannelHooks,
} from "./channelHooks.ts";

/** OpenBot's channel layer, vendored as is, on its own database beside T3's state. */
export class OpenBotChannels extends Context.Service<
  OpenBotChannels,
  {
    readonly generateProfile: ReturnType<typeof makeChannelHooks>["generateProfile"];
    readonly workflows: Effect.Success<ReturnType<typeof makeBotWorkflows>>;
    readonly vault: Effect.Success<ReturnType<typeof makeBotVault>>;
    readonly crm: Effect.Success<ReturnType<typeof makeBotCrm>>;
    readonly github: Effect.Success<ReturnType<typeof makeBotGitHub>>;
    readonly messaging: Effect.Success<ReturnType<typeof makeBotMessaging>>;
    readonly email: Effect.Success<ReturnType<typeof makeBotEmail>>;
    readonly computerUse: Effect.Success<ReturnType<typeof makeBotComputerUse>>;
    readonly extensions: Effect.Success<ReturnType<typeof makeBotExtensions>>;
    readonly dashboardPages: Effect.Success<ReturnType<typeof makeBotDashboardPages>>;
    readonly widgets: Effect.Success<ReturnType<typeof makeBotWidgets>>;
    readonly agentExtras: Effect.Success<ReturnType<typeof makeBotAgentExtras>>;
    readonly mcpAccess: Effect.Success<ReturnType<typeof makeBotMcpAccess>>;
    readonly clientComputer: Effect.Success<ReturnType<typeof makeBotClientComputer>>;
    readonly routineResults: Effect.Success<ReturnType<typeof makeBotRoutineResults>>;
    readonly library: Effect.Success<ReturnType<typeof makeBotLibrary>>;
    readonly adminPolicies: Effect.Success<ReturnType<typeof makeBotAdminPolicies>>;
    readonly flows: Effect.Success<ReturnType<typeof makeBotRoutineFlows>>;
    readonly webhooks: Effect.Success<ReturnType<typeof makeBotWebhooks>>;
    readonly routineAutomation: Effect.Success<ReturnType<typeof makeBotRoutineAutomation>>;
    readonly routineFeed: Effect.Success<ReturnType<typeof makeBotRoutineFeed>>;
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
    readonly reviewInterval: () => number;
    readonly folders: Effect.Success<ReturnType<typeof makeBotFolders>>;
    readonly memoriesForProject: (projectId: string) => string | null;
    readonly mailbox: MailboxStore;
    readonly sendMessage: Effect.Success<ReturnType<typeof makeBotMessages>>;
    readonly database: OpenBotDatabase;
    readonly bots: BotRegistry;
    readonly links: ThreadLinks;
    readonly clearThreadHistory: (threadId: string) => ReturnType<DeliveryPort["forgetThread"]>;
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
    readonly recordDeliveryAnswer: (input: {
      readonly agentId: string;
      readonly deliveryId: string;
      readonly turnId: string;
      readonly text: string | null;
      readonly status: string;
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

  const database = yield* Effect.acquireRelease(
    Effect.sync(() => new OpenBotDatabase(config.stateDir)),
    (opened) => Effect.sync(() => opened.close()),
  );
  yield* database.initialize();
  const mailbox = new MailboxStore(database);
  const events = yield* PubSub.unbounded<ChannelEvent>();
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
  yield* providerRegistry.streamChanges.pipe(
    Stream.runForEach((next) =>
      Effect.sync(() => {
        providers = next;
      }).pipe(Effect.andThen(PubSub.publish(events, { type: "bots" }))),
    ),
    Effect.forkScoped,
  );
  const bots = new BotRegistry(
    database.connection,
    () => settings,
    () => providers,
  );

  const links = new ThreadLinks(database.connection);
  const limits = new BotUsageLimits(
    () => runSync(Clock.currentTimeMillis),
    database.connection,
    bots,
  );
  const turns = new ChannelTurnState();
  const adminPolicies = yield* makeBotAdminPolicies({
    stateDir: config.stateDir,
    changed: () => runSync(PubSub.publish(events, { type: "adminPolicies" })),
  });
  const auditAdmin = (entry: AppendAuditInput) =>
    adminPolicies.appendAudit(entry).pipe(Effect.asVoid, Effect.ignore);
  let delivery = idleDeliveryPort;
  let channelService!: ChannelService;
  const logError = (message: string, error: unknown) => runSync(Effect.logError(message, error));
  const botMemories = new BotMemoryStore(
    database,
    (botId) => runSync(PubSub.publish(events, { type: "botMemories", botId })),
    logError,
    () => adminPolicies.policies().browsingMemoryEnabled,
  );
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
  parallelLimitDb.exec(
    "CREATE TABLE IF NOT EXISTS t3_channel_parallel_config (channel_id TEXT PRIMARY KEY, parallel_limit INTEGER NOT NULL)",
  );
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
    emit: (event) => runSync(PubSub.publish(events, event)),
    logError,
  });
  const skills = yield* makeBotSkills(
    path.join(config.stateDir, "openbot-local-skills"),
    database,
    bots,
    () => settings.openbotSkillLearning,
    hooks,
    (threadId, projectId) => delivery.reviewChat(threadId, projectId),
    (botId) => PubSub.publish(events, { type: "botMessages", botId }).pipe(Effect.asVoid),
  );
  const images = new ChannelPictures(
    config.attachmentsDir,
    path.join(config.stateDir, "openbot-channel-images"),
  );
  const service = yield* Effect.acquireRelease(
    Effect.sync(() => {
      channelService = new ChannelService(database, mailbox, images, hooks);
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
    fullAccessAllowed,
    () => runSync(PubSub.publish(events, { type: "dashboard" })),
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
  const email = yield* makeBotEmail(
    config.stateDir,
    () => runSync(PubSub.publish(events, { type: "email" })),
    { agentIds: () => ["code", ...bots.all().map((bot) => bot.id)] },
  );
  let workflowsHandle: Effect.Success<ReturnType<typeof makeBotWorkflows>> | null = null;
  let orchestratorBotCreator:
    | ((
        preset: PlatformOrchestratorPreset,
      ) => Effect.Effect<{ readonly botId: string }, OpenBotChannelError>)
    | null = null;
  const messaging = yield* makeBotMessaging(config.stateDir, {
    changed: () => runSync(PubSub.publish(events, { type: "messaging" })),
    isAgentExternalMessagingAllowed: (agentId) =>
      adminPolicies.agentOverrides(agentId).allowExternalMessaging !== false,
    onAudit: auditAdmin,
    onSlackMention: (mention) =>
      workflowsHandle
        ? workflowsHandle.runtime.receiveSlack(mention).pipe(Effect.asVoid, Effect.ignore)
        : Effect.void,
    onTelegramMention: (mention) =>
      workflowsHandle
        ? workflowsHandle.runtime.receiveTelegram(mention).pipe(Effect.asVoid, Effect.ignore)
        : Effect.void,
    onDiscordMention: (mention) =>
      workflowsHandle
        ? workflowsHandle.runtime.receiveDiscord(mention).pipe(Effect.asVoid, Effect.ignore)
        : Effect.void,
    onInboundMessage: Effect.fn("OpenBot.messagingInbound")(function* (msg) {
      if (workflowsHandle) {
        yield* workflowsHandle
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
          .pipe(Effect.asVoid, Effect.ignore);
      }
      if (msg.channelId && service.store.exists(msg.channelId)) {
        const opId = yield* random.uuidV4();
        yield* service
          .command(
            {
              type: "send",
              operationId: opId,
              channelId: msg.channelId,
              text: `[${msg.platform}:${msg.senderName}] ${msg.text}`,
              recipientAgentId: msg.botId,
              replyToMessageId: null,
              attachmentDraftIds: [],
            },
            { id: `external:${msg.platform}:${msg.senderName}`, name: msg.senderName },
          )
          .pipe(Effect.ignore);
      } else if (msg.botId && bots.get(msg.botId)) {
        const targetBotId = msg.botId;
        yield* mailbox
          .enqueue({
            sender: { kind: "user" },
            recipientAgentIds: [targetBotId],
            text: `[${msg.platform}:${msg.senderName}] ${msg.text}`,
            draftIds: [],
            replyToMessageId: null,
          })
          .pipe(
            Effect.tap(() => Effect.sync(() => delivery.schedule(targetBotId))),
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
      githubApi: github.workflowApi,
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
    wants: (accountId) => workflows.runtime.wantsEmail(accountId),
    matches: (arrival) => workflows.runtime.matchesEmail(arrival),
    onArrival: (arrival, mail) =>
      mail
        ? workflows.runtime.receiveEmail(arrival, mail).pipe(Effect.asVoid, Effect.ignore)
        : Effect.void,
  });
  yield* messaging
    .pollTelegramOnce()
    .pipe(Effect.ignore, Effect.repeat(Schedule.spaced("5 seconds")), Effect.forkScoped);
  const vault = yield* makeBotVault(
    config.stateDir,
    () => runSync(PubSub.publish(events, { type: "vault" })),
    { onAudit: auditAdmin },
  );
  const crm = yield* makeBotCrm(database, config.stateDir, () =>
    runSync(PubSub.publish(events, { type: "crm" })),
  );
  const tables = yield* makeBotTables(path.join(config.stateDir, "openbot-shared"));
  const computerUse = yield* makeBotComputerUse(
    config.stateDir,
    () => runSync(PubSub.publish(events, { type: "computerUse" })),
    {
      canAgentUseComputer: (agentId) =>
        adminPolicies.agentOverrides(agentId).allowComputerUse !== false,
      onAudit: auditAdmin,
    },
  );
  const extensions = yield* makeBotExtensions(config.stateDir, () =>
    runSync(PubSub.publish(events, { type: "extensions" })),
  );
  const dashboardPages = yield* makeBotDashboardPages({
    stateDir: config.stateDir,
    knownAgentIds: () => new Set(["code", ...bots.all().map((bot) => bot.id)]),
    routines: (agentId) => agentRoutines.list(agentId),
    changed: () => runSync(PubSub.publish(events, { type: "dashboardPages" })),
  });
  const widgets = yield* Effect.acquireRelease(
    makeBotWidgets({
      stateDir: config.stateDir,
      knownAgentIds: () => new Set(["code", ...bots.all().map((bot) => bot.id)]),
      workspaceForAgent: (agentId) =>
        agentId === "code" ? config.cwd : bots.get(agentId)?.workspacePath,
      fullAccessAllowed,
      changed: () => runSync(PubSub.publish(events, { type: "widgets" })),
    }),
    (created) => created.close(),
  );
  const agentExtras = yield* Effect.acquireRelease(
    makeBotAgentExtras({
      stateDir: config.stateDir,
      changed: () => runSync(PubSub.publish(events, { type: "agentExtras" })),
    }),
    (created) => created.close(),
  );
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
      if (!bot) return null;
      const resolved = { id: bot.id, name: bot.name, workspacePath: bot.workspacePath };
      return resolved;
    },
    sendToAgent: Effect.fn("OpenBot.agentExtrasSendToAgent")(function* (input) {
      const prompt = input.text || input.request;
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
            { id: "local", name: "Voice" },
          )
          .pipe(
            Effect.mapError(
              (error) =>
                new OpenBotChannelError({
                  reason: "failed",
                  message: `Could not send voice request to channel: ${String(error.cause)}`,
                }),
            ),
          );
        return opId;
      }
      return yield* new OpenBotChannelError({
        reason: "not-found",
        message: `Unknown agent: ${input.agentId}.`,
      });
    }),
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
        return { accepted: true };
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
  });

  const mcpAccess = yield* makeBotMcpAccess(
    config.stateDir,
    () => runSync(PubSub.publish(events, { type: "mcpAccess" })),
    {
      listAgents: () => bots.all().map((bot) => ({ id: bot.id, name: bot.name })),
      mailbox,
      onAudit: auditAdmin,
    },
  );
  const mcpSenderMembers = new Map<string, { id: string; name: string }>();
  const mcpMemberDeliveries = new Map<string, string[]>();
  const closedMcpTasks = new Set<string>();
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
    const activeDeliveries = [...mailbox.unfinished(), ...mailbox.queued()].filter(
      (ctx) =>
        ctx.delivery.recipientAgentId === input.agentId &&
        (ctx.taskId === input.taskId || ctx.delivery.id === input.taskId),
    );
    for (const ctx of activeDeliveries) {
      if (ctx.delivery.status === "queued") {
        mailbox.cancelNow(input.agentId, ctx.delivery.id);
      } else if (ctx.delivery.status === "running" && ctx.delivery.turnId && ctx.taskId) {
        yield* delivery
          .interruptTask(ctx.taskId, ctx.delivery.turnId)
          .pipe(Effect.mapError((error) => ({ cause: error.cause })));
      }
    }
  });
  const workflowReadStore = new WorkflowStore({
    database,
    nextDueAt: workflowScheduleDueAt(adminPolicies.effectiveTimezone),
  });
  const mcpActionsHost = createOpenBotMcpActionsHost({
    agents: {
      listAgents: () => bots.list(),
      agentModels: () =>
        bots.workflowModels().map((model) => ({
          provider: model.provider,
          id: model.id,
          name: model.name,
          description: "",
          defaultReasoningEffort: model.efforts[0] ?? "medium",
          supportedReasoningEfforts: model.efforts.length > 0 ? [...model.efforts] : ["medium"],
          reasoningEffortConfigurable: model.efforts.length > 0,
        })),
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
        const run = agentRoutines
          .activeRuns(input.agentId, input.routineId)
          .find((row) => row.id === input.runId);
        if (!run) return;
        agentRoutines.updateRunStatus(input.runId, "cancelled");
        if (run.deliveryId) {
          yield* flows
            .stopDelivery(input.agentId, run.deliveryId)
            .pipe(Effect.mapError((error) => ({ cause: error.cause })));
        }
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
    },
    channels: {
      store: service.store,
      command: (cmd, author) => service.command(cmd, author),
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
      execute: (agentId, sql, parameters) => tables.execute(agentId, sql, parameters),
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
  });
  yield* mcpAccess
    .bindRuntime({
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
          const receipt = yield* mcpSendMessage(input, sender);
          const first = receipt.deliveries[0];
          if (!first) {
            return yield* Effect.fail({ cause: new Error("Failed to enqueue MCP task.") });
          }
          const nowIso = DateTime.formatIso(yield* DateTime.now);
          const taskId = mailbox.taskIdForDelivery(first.id) ?? first.id;
          return {
            id: taskId,
            agentId: input.agentId,
            threadId: taskId,
            origin: "user" as const,
            title: input.text.slice(0, 80),
            state: "queued" as const,
            outcome: null,
            hold: null,
            activeTurnId: null,
            progress: null,
            error: null,
            queuedMessages: [
              {
                deliveryId: first.id,
                text: input.text,
                createdAt: nowIso,
              },
            ],
            createdAt: nowIso,
            updatedAt: nowIso,
            closedAt: null,
          };
        }),
        sendMessage: mcpSendMessage,
        stopTask: stopMcpTask,
        closeTask: Effect.fn("OpenBot.mcpCloseTask")(function* (input) {
          closedMcpTasks.add(`${input.agentId}:${input.taskId}`);
          yield* stopMcpTask(input);
        }),
        reopenTask: (input) => {
          closedMcpTasks.delete(`${input.agentId}:${input.taskId}`);
        },
        taskWaitsForPerson: () => false,
      },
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
  const clientComputer = yield* makeBotClientComputer(() =>
    runSync(PubSub.publish(events, { type: "clientComputer" })),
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
        const ctx = mailbox.getDelivery(deliveryId);
        if (!ctx) return null;
        const turnIds = ctx.delivery.turnId ? [ctx.delivery.turnId] : [];
        const waiting =
          ctx.delivery.status === "queued" ||
          ctx.delivery.status === "starting" ||
          ctx.delivery.status === "running";
        return { turnIds, waiting };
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
      { ownerId: "state", label: "State", path: config.stateDir, source: "generated" as const },
      ...bots
        .all()
        .filter((bot) => bot.workspacePath.length > 0)
        .map((bot) => ({
          ownerId: bot.id,
          label: bot.name,
          path: bot.workspacePath,
          source: "workspace" as const,
        })),
    ],
    changed: () => runSync(PubSub.publish(events, { type: "library" })),
  });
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
  const routineAutomation = yield* makeBotRoutineAutomation(
    database,
    bots,
    agentRoutines,
    mailbox,
    () => delivery,
    placeProject,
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
            }).pipe(Effect.andThen(routineAutomation.sync()))
          : event.type == "vault"
            ? webhooks.keys.syncVault().pipe(Effect.ignore)
            : Effect.void,
    ),
    Effect.forkScoped,
  );

  const scheduler = yield* Effect.serviceOption(Scheduler.Scheduler);
  if (Option.isSome(scheduler)) {
    let botRoutinesRecovered = false;
    yield* scheduler.value.register(
      "openbot-bot-routines",
      Effect.gen(function* () {
        const now = DateTime.toDateUtc(yield* DateTime.now);
        if (!botRoutinesRecovered) {
          agentRoutines.skipMissed(now);
          for (const bot of bots.all()) agentRoutines.reconcile(bot.id);
          yield* flows.sweep();
          yield* workflows.sweep();
          yield* routineResults.recover();
          botRoutinesRecovered = true;
        }
        yield* agentRoutines.processDue(now);
        yield* workflows.triggers.processDue(now, () => true);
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

  const sendMessage = yield* makeBotMessages(bots, mailbox, config.attachmentsDir, (id) =>
    delivery.schedule(id),
  );
  return OpenBotChannels.of({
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
    messaging,
    email,
    computerUse,
    extensions,
    dashboardPages,
    widgets,
    agentExtras,
    mcpAccess,
    clientComputer,
    routineResults,
    library,
    adminPolicies,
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
    skills,
    reviewInterval: () => settings.openbotMemoryReviewInterval,
    folders,
    memoriesForProject: (projectId) => {
      const bot = bots.forProject(projectId);
      return botMemories.essentialBlock(bot ? bot.id : "code");
    },
    mailbox,
    sendMessage,
    database,
    bots,
    links,
    clearThreadHistory: Effect.fn("OpenBotChannels.clearThreadHistory")((threadId) =>
      delivery.forgetThread(threadId, true),
    ),
    retireThread: (threadId) => {
      const current = links.get(threadId);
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
    recordDeliveryAnswer: ({ agentId, deliveryId, turnId, text, status }) => {
      if (text !== null && text.trim().length > 0) {
        recordTurnAnswer(agentId, turnId, text);
      }
      if (geminiLiveDeliveryIds.delete(deliveryId)) {
        agentExtras.recordGeminiLiveReply(agentId, deliveryId, {
          success: status === "completed" && text !== null && text.trim().length > 0,
          text:
            text !== null && text.trim().length > 0 ? text : "The agent did not finish an answer.",
          turnId,
        });
      }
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
