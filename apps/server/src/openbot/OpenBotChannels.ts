import {
  channelAllowsBrowser,
  ChannelRequestReturns,
  ChannelService,
  MailboxStore,
  OpenBotDatabase,
  SidebarLayoutStore,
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
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import type { ServerSettingsError } from "@t3tools/contracts";
import { ProviderRegistry } from "../provider/ProviderRegistry.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { TextGeneration } from "../textGeneration/TextGeneration.ts";
import { makeBotSkills } from "./BotSkills.ts";
import { makeBotMessages } from "./BotMessages.ts";
import { BotMemoryStore } from "./BotMemories.ts";
import { BotRegistry } from "./BotRegistry.ts";
import { BotUsageLimits } from "./BotUsageLimits.ts";
import { ChannelPictures } from "./ChannelPictures.ts";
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
    readonly sidebar: SidebarLayoutStore;
    readonly sidebarChatIds: () => Set<string>;
    readonly service: ChannelService;
    readonly routines: ChannelRoutines;
    readonly returns: ChannelRequestReturns;
    readonly skills: Effect.Success<ReturnType<typeof makeBotSkills>>;
    readonly botMemories: BotMemoryStore;
    readonly reviewInterval: () => number;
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
    readonly refreshSettings: Effect.Effect<void, ServerSettingsError>;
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
  const limits = new BotUsageLimits(() => runSync(Clock.currentTimeMillis), database.connection);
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

  // Reconcile open routine runs and pending handoff returns whenever a channel changes.
  const channelChanges = yield* PubSub.subscribe(events);
  yield* Stream.fromSubscription(channelChanges).pipe(
    Stream.runForEach((event) =>
      event.type == "changed"
        ? Effect.sync(() => routines.reconcile(event.channelId)).pipe(
            Effect.andThen(returns.reconcile(event.channelId)),
          )
        : Effect.void,
    ),
    Effect.forkScoped,
  );

  const scheduler = yield* Effect.serviceOption(Scheduler.Scheduler);
  if (Option.isSome(scheduler)) {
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
    sidebar,
    sidebarChatIds,
    generateProfile: hooks.generateProfile,
    service,
    routines,
    returns,
    botMemories,
    skills,
    reviewInterval: () => settings.openbotMemoryReviewInterval,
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
    refreshSettings: serverSettings.getSettings.pipe(
      Effect.map((next) => {
        settings = next;
      }),
    ),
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
