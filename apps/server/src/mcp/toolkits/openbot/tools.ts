import {
  OPENBOT_BOT_MEMORY_MAX_LENGTH,
  OpenBotBotMemoryInclusion,
  OrchestratorMcpFailure,
  RuntimeMode,
  TrimmedNonEmptyString,
} from "@t3tools/contracts";
import { CHANNEL_TOOL_SCHEMAS } from "@t3tools/openbot-vendor";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const channelTool = (tool: (typeof CHANNEL_TOOL_SCHEMAS)[number]) =>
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

export const NoUpdateInput = Schema.Record(Schema.String, Schema.Never);
export const ReportFailureInput = Schema.Struct({
  reason: Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(500)).annotate({
    description: "Why the task could not be done, in one short sentence.",
  }),
});

/** OpenBot's channel tools, including routines, for the bot thread a channel delivery runs in. */
export const OpenBotToolkit = Toolkit.make(
  ...CHANNEL_TOOL_SCHEMAS.map(channelTool),
  channelTool({
    name: "routine_no_update",
    description:
      "Only when nothing is for the user: a scheduled, script or webhook routine run with nothing to report, or a teammate's update with nothing new. Write no text before or with it; OpenBot sends no notification. A requested reminder, message or result is a report, unless the task's notification conditions say to send nothing. A Test run shows your answer.",
    inputSchema: { ...Schema.toJsonSchemaDocument(NoUpdateInput).schema, properties: {} },
  }),
  channelTool({
    name: "routine_report_failure",
    description:
      "Only in a routine run whose task could not be done, such as when a server, file or service it needs is not available. OpenBot ends the run as failed with your reason. Still give your answer. Not when the task was done, also when its result is bad news.",
    inputSchema: {
      ...Schema.toJsonSchemaDocument(ReportFailureInput).schema,
      additionalProperties: false,
    },
  }),
);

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

const BotChannelInfo = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  title: Schema.String,
  leadAgentId: Schema.NullOr(Schema.String),
  members: Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String })),
  instructions: Schema.String,
});

const BotMemoryInfo = Schema.Struct({
  id: Schema.String,
  text: Schema.String,
  origin: Schema.Literals(["automatic", "manual"]),
  inclusion: OpenBotBotMemoryInclusion,
  updatedAt: Schema.String,
});

const ListChannelsTool = Tool.make("openbot_list_channels", {
  description:
    "List open channels: id, name, title, lead, members, and instructions (first 300 characters).",
  parameters: Schema.Struct({
    includeArchived: Schema.optional(Schema.Boolean),
  }),
  success: Schema.Struct({ channels: Schema.Array(BotChannelInfo) }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "List OpenBot channels")
  .annotate(Tool.Readonly, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenUnlessOpenBotBotDm);

const SendToChannelTool = Tool.make("openbot_send_to_channel", {
  description:
    "Post a request into a channel when the user gives it work. Members do not see this conversation: write the whole brief. paths attaches local files. recipientAgentIds names members; without it, the lead chooses. Results come back to this chat. In a channel task, use channel_assign or channel_transfer instead.",
  parameters: Schema.Struct({
    channelId: TrimmedNonEmptyString,
    text: TrimmedNonEmptyString,
    recipientAgentIds: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
    paths: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
  }),
  success: Schema.Struct({
    channelId: Schema.String,
    channelName: Schema.String,
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Send request to channel")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenUnlessOpenBotBotDm);

const CreateChannelTool = Tool.make("openbot_create_channel", {
  description:
    "Create a channel: a shared chat where member bots take requests and work together. Returns the created channel.",
  parameters: Schema.Struct({
    name: TrimmedNonEmptyString,
    title: Schema.optional(Schema.String),
    instructions: Schema.optional(Schema.String),
    memberAgentIds: Schema.Array(TrimmedNonEmptyString),
    leadAgentId: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
  }),
  success: Schema.Struct({ channel: BotChannelInfo }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Create OpenBot channel")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenUnlessOpenBotBotDm);

const UpdateChannelTool = Tool.make("openbot_update_channel", {
  description:
    "Change or archive a channel from openbot_list_channels. Pass only the values to change. Returns the updated channel.",
  parameters: Schema.Struct({
    channelId: TrimmedNonEmptyString,
    name: Schema.optional(TrimmedNonEmptyString),
    title: Schema.optional(Schema.String),
    instructions: Schema.optional(Schema.String),
    memberAgentIds: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
    leadAgentId: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
    archive: Schema.optional(Schema.Boolean),
  }),
  success: Schema.Struct({ channel: BotChannelInfo }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Update OpenBot channel")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenUnlessOpenBotBotDm);

const RememberTool = Tool.make("openbot_remember", {
  description: `Save one durable memory for yourself, up to ${OPENBOT_BOT_MEMORY_MAX_LENGTH} characters. Pass memoryId to correct or merge an existing memory. Use inclusion "essential" only for cross-task facts needed in almost every chat; use "searchable" for other facts.`,
  parameters: Schema.Struct({
    text: TrimmedNonEmptyString.check(Schema.isMaxLength(OPENBOT_BOT_MEMORY_MAX_LENGTH)),
    memoryId: Schema.optional(TrimmedNonEmptyString),
    inclusion: Schema.optional(OpenBotBotMemoryInclusion),
  }),
  success: Schema.Struct({
    memory: BotMemoryInfo,
    essentialBytes: Schema.Number,
    essentialBudgetBytes: Schema.Number,
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Remember bot memory")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenUnlessOpenBotBot);

const ForgetMemoryTool = Tool.make("openbot_forget_memory", {
  description:
    "Delete one of your saved memories when asked to forget it or when it is stale or merged into another memory.",
  parameters: Schema.Struct({
    memoryId: TrimmedNonEmptyString,
  }),
  success: Schema.Struct({ deleted: Schema.Boolean }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Forget bot memory")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenUnlessOpenBotBot);

const SearchMemoriesTool = Tool.make("openbot_search_memories", {
  description:
    "Search your saved memories by keywords (empty query lists recent memories). Use this to recall searchable facts not already in your prompt.",
  parameters: Schema.Struct({
    query: Schema.String,
    limit: Schema.optional(Schema.Number),
  }),
  success: Schema.Struct({
    memories: Schema.Array(BotMemoryInfo),
    total: Schema.Number,
    essentialBytes: Schema.Number,
    essentialBudgetBytes: Schema.Number,
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Search bot memories")
  .annotate(Tool.Readonly, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenUnlessOpenBotBot);

/** Tools for an OpenBot bot: DM channel handoff/management and personal memory recall/storage. */
export const OpenBotBotToolkit = Toolkit.make(
  ListChannelsTool,
  SendToChannelTool,
  CreateChannelTool,
  UpdateChannelTool,
  RememberTool,
  ForgetMemoryTool,
  SearchMemoriesTool,
);
