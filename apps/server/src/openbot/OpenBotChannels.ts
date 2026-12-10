import {
  ChannelImages,
  ChannelService,
  MailboxStore,
  OpenBotDatabase,
} from "@t3tools/openbot-vendor";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";

import * as ServerConfig from "../config.ts";
import { TextGeneration } from "../textGeneration/TextGeneration.ts";
import { BotRegistry } from "./BotRegistry.ts";
import { ThreadLinks } from "./ThreadLinks.ts";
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
    readonly service: ChannelService;
    readonly mailbox: MailboxStore;
    readonly database: OpenBotDatabase;
    readonly bots: BotRegistry;
    readonly links: ThreadLinks;
    readonly events: PubSub.PubSub<ChannelEvent>;
    /** Installs what runs deliveries; channels hold them in the mailbox until one is set. */
    readonly runWith: (port: DeliveryPort) => void;
  }
>()("t3/openbot/OpenBotChannels") {}

export const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const textGeneration = yield* TextGeneration;
  const path = yield* Path.Path;
  const runSync = Effect.runSyncWith(yield* Effect.context<never>());

  const database = yield* Effect.acquireRelease(
    Effect.sync(() => new OpenBotDatabase(config.stateDir)),
    (opened) => Effect.sync(() => opened.close()),
  );
  yield* database.initialize();
  const mailbox = new MailboxStore(database);
  const bots = new BotRegistry(database.connection);
  const links = new ThreadLinks(database.connection);
  const events = yield* PubSub.unbounded<ChannelEvent>();
  let delivery = idleDeliveryPort;

  const hooks = makeChannelHooks({
    bots,
    textGeneration,
    cwd: config.stateDir,
    delivery: () => delivery,
    emit: (event) => runSync(PubSub.publish(events, event)),
    logError: (message, error) => runSync(Effect.logError(message, error)),
  });
  const images = new ChannelImages(path.join(config.stateDir, "openbot-channel-images"));
  const service = yield* Effect.acquireRelease(
    Effect.sync(() => new ChannelService(database, mailbox, images, hooks)),
    (channels) => channels.stop().pipe(Effect.ignore),
  );

  return OpenBotChannels.of({
    service,
    mailbox,
    database,
    bots,
    links,
    events,
    runWith: (port) => {
      delivery = port;
    },
  });
});

export const layer = Layer.effect(OpenBotChannels, make);
