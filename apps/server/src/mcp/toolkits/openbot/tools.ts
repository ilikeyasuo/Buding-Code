import { OrchestratorMcpFailure, RuntimeMode, TrimmedNonEmptyString } from "@t3tools/contracts";
import { CHANNEL_TOOL_SCHEMAS } from "@t3tools/openbot-vendor";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

// P6 gives channels routines through T3 scheduled tasks; until then their tools stay hidden.
const offered = CHANNEL_TOOL_SCHEMAS.filter((tool) => !tool.name.includes("routine"));

const channelTool = (tool: (typeof offered)[number]) =>
  (
    Tool.dynamic(tool.name, {
      description: tool.description,
      parameters: tool.inputSchema,
      success: Schema.Unknown,
      failure: OrchestratorMcpFailure,
      failureMode: "return",
    }) as Tool.Dynamic<
      string,
      {
        readonly parameters: Record<string, unknown>;
        readonly success: typeof Schema.Unknown;
        readonly failure: typeof OrchestratorMcpFailure;
        readonly failureMode: "return";
      },
      McpInvocationContext.McpInvocationContext
    >
  )
    .annotate(Tool.Title, tool.name.replace(/^channel_/u, "Channel ").replaceAll("_", " "))
    // Only a bot's thread in a channel has a channel; every other caller is offered none.
    .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenUnlessOpenBotChannel);

/** OpenBot's channel tools, as they are, for the bot thread a channel delivery runs in. */
export const OpenBotToolkit = Toolkit.make(...offered.map(channelTool));

const BotView = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  title: Schema.String,
  projectId: Schema.String,
  workspacePath: Schema.String,
  providerInstanceId: Schema.String,
  model: Schema.String,
  permission: RuntimeMode,
});
const ChannelSummary = Schema.Struct({ id: Schema.String, name: Schema.String });
const ChannelView = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  messages: Schema.Array(
    Schema.Struct({ author: Schema.String, text: Schema.String, status: Schema.String }),
  ),
  tasks: Schema.Array(Schema.Struct({ id: Schema.String, state: Schema.String })),
});

export const OPENBOT_READ_ACTIONS = ["bots", "channels", "show"] as const;

const OpenBotAdminTool = Tool.make("t3_openbot", {
  description:
    "OpenBot channels on this server, for the person who runs them. bot_add: `name`, optional `title`, `provider` (a provider instance id) with `model`, and `permission`; it makes the bot's project and rules file. bots: list them, and the removed ones. bot_remove: `botId`; its project stays. bot_restore: `botId` of a removed bot. channel_create: `name`, `members` (bot ids), `lead` (a member). channels: list them. send: `text` to `channelId` as the person; mention a bot with @Name. show: `channelId`'s messages and open tasks.",
  parameters: Schema.Struct({
    action: Schema.Literals([
      ...OPENBOT_READ_ACTIONS,
      "bot_add",
      "bot_remove",
      "bot_restore",
      "channel_create",
      "send",
    ]),
    name: Schema.optional(TrimmedNonEmptyString),
    title: Schema.optional(Schema.String),
    provider: Schema.optional(TrimmedNonEmptyString),
    model: Schema.optional(TrimmedNonEmptyString),
    permission: Schema.optional(RuntimeMode),
    botId: Schema.optional(TrimmedNonEmptyString),
    members: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
    lead: Schema.optional(TrimmedNonEmptyString),
    channelId: Schema.optional(TrimmedNonEmptyString),
    text: Schema.optional(TrimmedNonEmptyString),
  }),
  success: Schema.Struct({
    bot: Schema.optional(BotView),
    bots: Schema.optional(Schema.Array(BotView)),
    removed: Schema.optional(
      Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String })),
    ),
    channel: Schema.optional(ChannelSummary),
    channels: Schema.optional(Schema.Array(ChannelSummary)),
    view: Schema.optional(ChannelView),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "OpenBot channels")
  .annotate(Tool.Destructive, true)
  // The person drives channels from the CLI; bots act in them through the channel tools.
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromThreads);

export const OpenBotAdminToolkit = Toolkit.make(OpenBotAdminTool);
