import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import * as Argument from "effect/cli/Argument";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";

import { channelLines, type ChannelView } from "../openbot/OpenBotAdmin.ts";
import { projectLocationFlags } from "./config.ts";
import { jsonFlag, printJson, reportThreadErrors, withThreadTools } from "./thread.ts";

const Bot = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  title: Schema.String,
  projectId: Schema.String,
  workspacePath: Schema.String,
  providerInstanceId: Schema.String,
  model: Schema.String,
  permission: RuntimeMode,
});

const PERMISSIONS = ["approval-required", "auto-accept-edits", "auto", "full-access"] as const;

const botLine = (bot: typeof Bot.Type) =>
  `${bot.id}  ${bot.name}${bot.title ? ` (${bot.title})` : ""}  ${
    bot.model ? `${bot.providerInstanceId}/${bot.model}` : "default model"
  }  ${bot.permission}  ${bot.workspacePath}`;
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
const BotListResult = Schema.Struct({
  bots: Schema.Array(Bot),
  removed: Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String })),
});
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
  provider: Flag.String("provider").pipe(
    Flag.withDescription(
      "The provider instance it runs on, such as claudeAgent or codex. Give --model with it.",
    ),
    Flag.optional,
  ),
  model: Flag.String("model").pipe(Flag.withDescription("The model it runs on."), Flag.optional),
  permission: Flag.Literals("permission", PERMISSIONS).pipe(
    Flag.withDescription("Its permission mode. Defaults to the environment's."),
    Flag.optional,
  ),
  json: jsonFlag,
}).pipe(
  Command.withDescription(
    "Add a bot: a project in the Bots space whose AGENTS.md holds its identity and rules.",
  ),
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
            ...(Option.isSome(flags.provider) ? { provider: flags.provider.value } : {}),
            ...(Option.isSome(flags.model) ? { model: flags.model.value } : {}),
            ...(Option.isSome(flags.permission) ? { permission: flags.permission.value } : {}),
          },
          BotResult,
        );
        if (flags.json) return yield* printJson(bot);
        yield* Console.log(botLine(bot));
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
        const listed = yield* tools.call("t3_openbot", { action: "bots" }, BotListResult);
        if (flags.json) return yield* printJson(listed);
        for (const bot of listed.bots) yield* Console.log(botLine(bot));
        for (const bot of listed.removed) yield* Console.log(`${bot.id}  ${bot.name}  (removed)`);
      }),
    ).pipe(reportThreadErrors),
  ),
);

const botRemoveCommand = Command.make("remove", {
  ...projectLocationFlags,
  botId: Argument.String("bot").pipe(Argument.withDescription("The bot's id.")),
  json: jsonFlag,
}).pipe(
  Command.withDescription("Remove a bot. Its project, threads and files stay."),
  Command.withHandler((flags) =>
    withThreadTools(
      flags,
      Effect.fn("cli.openbot.bot.remove")(function* (tools) {
        const { bots } = yield* tools.call(
          "t3_openbot",
          { action: "bot_remove", botId: flags.botId },
          BotsResult,
        );
        if (flags.json) return yield* printJson(bots);
        yield* Console.log(`Removed ${flags.botId}.`);
      }),
    ).pipe(reportThreadErrors),
  ),
);

const botRestoreCommand = Command.make("restore", {
  ...projectLocationFlags,
  botId: Argument.String("bot").pipe(Argument.withDescription("The removed bot's id.")),
  json: jsonFlag,
}).pipe(
  Command.withDescription("Bring back a removed bot."),
  Command.withHandler((flags) =>
    withThreadTools(
      flags,
      Effect.fn("cli.openbot.bot.restore")(function* (tools) {
        const { bot } = yield* tools.call(
          "t3_openbot",
          { action: "bot_restore", botId: flags.botId },
          BotResult,
        );
        if (flags.json) return yield* printJson(bot);
        yield* Console.log(botLine(bot));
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
      Command.withSubcommands([botAddCommand, botListCommand, botRemoveCommand, botRestoreCommand]),
    ),
    Command.make("channel").pipe(
      Command.withDescription("Create and list channels."),
      Command.withSubcommands([channelCreateCommand, channelListCommand]),
    ),
    sendCommand,
    showCommand,
  ]),
);
