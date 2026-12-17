import {
  channelAllowsBrowser,
  ChannelRequestReturns,
  ChannelService,
  DASHBOARD_FILE,
  MailboxStore,
  OpenBotDatabase,
  SidebarLayoutStore,
  runRoutineCheckScript,
} from "@t3tools/openbot-vendor";
import * as DateTime from "effect/DateTime";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import * as Scope from "effect/Scope";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import type {
  ServerSettingsError,
  ProjectId,
  ModelSelection,
  RuntimeMode,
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
import { makeBotMessaging } from "./BotMessaging.ts";
import { makeBotEmail } from "./BotEmail.ts";
import { makeBotComputerUse } from "./BotComputerUse.ts";
import { makeBotExtensions } from "./BotExtensions.ts";
import { makeBotDashboardPages } from "./BotDashboardPages.ts";
import { makeBotWidgets } from "./BotWidgets.ts";
import { makeBotAgentExtras } from "./BotAgentExtras.ts";
import { makeBotMcpAccess } from "./BotMcpAccess.ts";
import { makeBotClientComputer } from "./BotClientComputer.ts";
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
    readonly flows: Effect.Success<ReturnType<typeof makeBotRoutineFlows>>;
    readonly webhooks: Effect.Success<ReturnType<typeof makeBotWebhooks>>;
    readonly routineAutomation: Effect.Success<ReturnType<typeof makeBotRoutineAutomation>>;
    readonly routineFeed: Effect.Success<ReturnType<typeof makeBotRoutineFeed>>;
    readonly tables: Effect.Success<ReturnType<typeof makeBotTables>>;
    readonly dashboard: Effect.Success<ReturnType<typeof makeBotDashboard>>;
    readonly sidebar: SidebarLayoutStore;
    readonly sidebarChatIds: () => Set<string>;
    readonly service: ChannelService;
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
  }
>()("t3/openbot/OpenBotChannels") {}

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const textGeneration = yield* TextGeneration;
  const serverSettings = yield* ServerSettingsService;
  const path = yield* Path.Path;
  const random = yield* SecureRandom.SecureRandom;
  const runSync = Effect.runSyncWith(yield* Effect.context<never>());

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
  let delivery = idleDeliveryPort;
  let channelService!: ChannelService;
  const logError = (message: string, error: unknown) => runSync(Effect.logError(message, error));
  const botMemories = new BotMemoryStore(
    database,
    (botId) => runSync(PubSub.publish(events, { type: "botMemories", botId })),
    logError,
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
  });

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
  const returns = new ChannelRequestReturns(service, mailbox, {
    agentExists: (agentId) => bots.has(agentId),
    taskOpen: (taskId) => taskId.length > 0,
    delivered: (recipientAgentId) => Effect.sync(() => delivery.schedule(recipientAgentId)),
    error: (error) => logError("Channel request return failed.", error),
  });
  returns.restore();

  const folders = yield* makeBotFolders(config.stateDir, bots, (id) =>
    service.store.memberFolders(id),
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
  let workflowsHandle: Effect.Success<ReturnType<typeof makeBotWorkflows>> | null = null;
  const messaging = yield* makeBotMessaging(config.stateDir, {
    changed: () => runSync(PubSub.publish(events, { type: "messaging" })),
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
      }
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
    },
  );
  workflowsHandle = workflows;
  yield* messaging
    .pollTelegramOnce()
    .pipe(Effect.ignore, Effect.repeat(Schedule.spaced("5 seconds")), Effect.forkScoped);
  const vault = yield* makeBotVault(config.stateDir, () =>
    runSync(PubSub.publish(events, { type: "vault" })),
  );
  const crm = yield* makeBotCrm(database, config.stateDir, () =>
    runSync(PubSub.publish(events, { type: "crm" })),
  );
  const email = yield* makeBotEmail(
    config.stateDir,
    () => runSync(PubSub.publish(events, { type: "email" })),
    { agentIds: () => ["code", ...bots.all().map((bot) => bot.id)] },
  );
  const computerUse = yield* makeBotComputerUse(config.stateDir, () =>
    runSync(PubSub.publish(events, { type: "computerUse" })),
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
      fullAccessAllowed: () => true,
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
  const mcpAccess = yield* makeBotMcpAccess(
    config.stateDir,
    () => runSync(PubSub.publish(events, { type: "mcpAccess" })),
    {
      listAgents: () => bots.all().map((bot) => ({ id: bot.id, name: bot.name })),
      mailbox,
    },
  );
  const clientComputer = yield* makeBotClientComputer(() =>
    runSync(PubSub.publish(events, { type: "clientComputer" })),
  );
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
          botRoutinesRecovered = true;
        }
        yield* agentRoutines.processDue(now);
        yield* workflows.triggers.processDue(now, () => true);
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
    tables: yield* makeBotTables(path.join(config.stateDir, "openbot-shared")),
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
    sidebar,
    sidebarChatIds,
    generateProfile: hooks.generateProfile,
    service,
    agentRoutines,
    routines,
    returns,
    botMemories,
    skills,
    reviewInterval: () => settings.openbotMemoryReviewInterval,
    folders,
    memoriesForProject: (projectId) => {
      const bot = bots.forProject(projectId);
      return bot ? botMemories.essentialBlock(bot.id) : null;
    },
    mailbox,
    sendMessage,
    database,
    bots,
    links,
    clearThreadHistory: Effect.fn("OpenBotChannels.clearThreadHistory")((threadId) =>
      delivery.forgetThread(threadId, true),
    ),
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
