import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { Argument, Command, Flag } from "effect/cli";

import { channelLines, type ChannelView } from "../openbot/OpenBotAdmin.ts";
import { projectLocationFlags } from "./config.ts";
import { jsonFlag, printJson, reportThreadErrors, withThreadTools } from "./thread.ts";

const Bot = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  title: Schema.String,
  projectId: Schema.String,
  providerInstanceId: Schema.String,
  model: Schema.String,
});
const ChannelSummary = Schema.Struct({ id: Schema.String, name: Schema.String });
const View = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  messages: Schema.Array(
    Schema.Struct({ author: Schema.String, text: Schema.String, status: Schema.String }),
  ),
  tasks: Schema.Array(Schema.Struct({ id: Schema.String, state: Schema.String })),
});
const BotResult = Schema.Struct({ bot: Bot });
const BotsResult = Schema.Struct({ bots: Schema.Array(Bot) });
const ChannelResult = Schema.Struct({ channel: ChannelSummary });
const ChannelsResult = Schema.Struct({ channels: Schema.Array(ChannelSummary) });
const ViewResult = Schema.Struct({ view: View });

const printView = Effect.fn("cli.openbot.printView")(function* (view: ChannelView, json: boolean) {
  if (json) return yield* printJson(view);
  for (const line of channelLines(view)) yield* Console.log(line);
});

const botAddCommand = Command.make("add", {
  ...projectLocationFlags,
  name: Flag.String("name").pipe(
    Flag.withDescription("What the bot is called; mention it as @Name."),
  ),
  title: Flag.String("title").pipe(
    Flag.withDescription("Its role, such as Designer."),
    Flag.optional,
  ),
  project: Flag.String("project").pipe(
    Flag.withDescription("The project id its threads run in (see `t3 project list`)."),
  ),
  provider: Flag.String("provider").pipe(
    Flag.withDescription("The provider instance it runs on, such as claudeAgent or codex."),
  ),
  model: Flag.String("model").pipe(Flag.withDescription("The model it runs on.")),
  json: jsonFlag,
}).pipe(
  Command.withDescription("Add a bot, or change the one with this name."),
  Command.withHandler((flags) =>
    withThreadTools(
      flags,
      Effect.fn("cli.openbot.bot.add")(function* (tools) {
        const { bot } = yield* tools.call(
          "t3_openbot",
          {
            action: "bot_add",
            name: flags.name,
            ...(Option.isSome(flags.title) ? { title: flags.title.value } : {}),
            project: flags.project,
            provider: flags.provider,
            model: flags.model,
          },
          BotResult,
        );
        if (flags.json) return yield* printJson(bot);
        yield* Console.log(`${bot.id}  ${bot.name}  ${bot.providerInstanceId}/${bot.model}`);
      }),
    ).pipe(reportThreadErrors),
  ),
);

const botListCommand = Command.make("list", { ...projectLocationFlags, json: jsonFlag }).pipe(
  Command.withDescription("List bots."),
  Command.withHandler((flags) =>
    withThreadTools(
      flags,
      Effect.fn("cli.openbot.bot.list")(function* (tools) {
        const { bots } = yield* tools.call("t3_openbot", { action: "bots" }, BotsResult);
        if (flags.json) return yield* printJson(bots);
        for (const bot of bots) {
          yield* Console.log(
            `${bot.id}  ${bot.name}${bot.title ? ` (${bot.title})` : ""}  ${bot.providerInstanceId}/${bot.model}`,
          );
        }
      }),
    ).pipe(reportThreadErrors),
  ),
);

const channelCreateCommand = Command.make("create", {
  ...projectLocationFlags,
  name: Flag.String("name").pipe(Flag.withDescription("The channel's name.")),
  members: Flag.String("member").pipe(
    Flag.withDescription("A bot id in the channel. Repeat for each member."),
    Flag.atLeast(1),
  ),
  lead: Flag.String("lead").pipe(
    Flag.withDescription("The member that routes work nobody was mentioned for."),
  ),
  json: jsonFlag,
}).pipe(
  Command.withDescription("Create a channel of bots."),
  Command.withHandler((flags) =>
    withThreadTools(
      flags,
      Effect.fn("cli.openbot.channel.create")(function* (tools) {
        const { channel } = yield* tools.call(
          "t3_openbot",
          { action: "channel_create", name: flags.name, members: flags.members, lead: flags.lead },
          ChannelResult,
        );
        if (flags.json) return yield* printJson(channel);
        yield* Console.log(`${channel.id}  #${channel.name}`);
      }),
    ).pipe(reportThreadErrors),
  ),
);

const channelListCommand = Command.make("list", { ...projectLocationFlags, json: jsonFlag }).pipe(
  Command.withDescription("List channels."),
  Command.withHandler((flags) =>
    withThreadTools(
      flags,
      Effect.fn("cli.openbot.channel.list")(function* (tools) {
        const { channels } = yield* tools.call(
          "t3_openbot",
          { action: "channels" },
          ChannelsResult,
        );
        if (flags.json) return yield* printJson(channels);
        for (const channel of channels) yield* Console.log(`${channel.id}  #${channel.name}`);
      }),
    ).pipe(reportThreadErrors),
  ),
);

const channelArgument = Argument.String("channel").pipe(Argument.withDescription("Channel id."));

const sendCommand = Command.make("send", {
  ...projectLocationFlags,
  channel: channelArgument,
  text: Argument.String("text").pipe(
    Argument.withDescription("The message. Mention a bot with @Name to ask it."),
  ),
  json: jsonFlag,
}).pipe(
  Command.withDescription("Send a message to a channel as yourself, then show the channel."),
  Command.withHandler((flags) =>
    withThreadTools(
      flags,
      Effect.fn("cli.openbot.send")(function* (tools) {
        const { view } = yield* tools.call(
          "t3_openbot",
          { action: "send", channelId: flags.channel, text: flags.text },
          ViewResult,
        );
        yield* printView(view, flags.json);
      }),
    ).pipe(reportThreadErrors),
  ),
);

const showCommand = Command.make("show", {
  ...projectLocationFlags,
  channel: channelArgument,
  json: jsonFlag,
}).pipe(
  Command.withDescription("Show a channel's messages and open tasks."),
  Command.withHandler((flags) =>
    withThreadTools(
      flags,
      Effect.fn("cli.openbot.show")(function* (tools) {
        const { view } = yield* tools.call(
          "t3_openbot",
          { action: "show", channelId: flags.channel },
          ViewResult,
        );
        yield* printView(view, flags.json);
      }),
    ).pipe(reportThreadErrors),
  ),
);

export const openbotCommand = Command.make("openbot").pipe(
  Command.withDescription("Bots with their own habits and memory, working together in channels."),
  Command.withSubcommands([
    Command.make("bot").pipe(
      Command.withDescription("Add and list bots."),
      Command.withSubcommands([botAddCommand, botListCommand]),
    ),
    Command.make("channel").pipe(
      Command.withDescription("Create and list channels."),
      Command.withSubcommands([channelCreateCommand, channelListCommand]),
    ),
    sendCommand,
    showCommand,
  ]),
);
