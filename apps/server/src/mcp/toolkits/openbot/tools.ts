import { TrimmedNonEmptyString } from "@t3tools/contracts/baseSchemas";
import {
  OPENBOT_BOT_MEMORY_MAX_LENGTH,
  OpenBotAvatarHue,
  OpenBotBotMemoryInclusion,
} from "@t3tools/contracts/openbot";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import {
  CHANNEL_TOOL_SCHEMAS,
  DASHBOARD_TOOL,
  botToolSchema,
  INPUT_LIMITS,
  LOCAL_SKILL_TOOL_DEFINITIONS,
} from "@t3tools/openbot-vendor";
import {
  DASHBOARD_PAGE_TOOL_DESCRIPTION,
  dashboardPageToolSchema,
} from "@t3tools/openbot-vendor/dashboard-pages";
import {
  CUSTOM_WIDGET_TOOL_DESCRIPTION,
  customWidgetToolSchema,
} from "@t3tools/openbot-vendor/widgets";
import * as Schema from "effect/Schema";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";
import { z } from "zod";

import { DASHBOARD_PAGE_TOOL_NAME } from "../../../openbot/BotDashboardPages.ts";
import { EMAIL_TOOL_DEFINITIONS } from "../../../openbot/BotEmail.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import { OPENBOT_EXTRA_TOOLS } from "./extraTools.ts";
import { OPENBOT_WAVE2_TOOLS } from "./wave2Tools.ts";
import { OPENBOT_V92_TOOLS } from "./v92Tools.ts";

const botTool = <Name extends string>(name: Name, tool: (typeof CHANNEL_TOOL_SCHEMAS)[number]) =>
  (
    Tool.dynamic(name, {
      description: tool.description,
      parameters: tool.inputSchema,
      success: Schema.Unknown,
      failure: OrchestratorMcpFailure,
      failureMode: "return",
    }) as Tool.Dynamic<
      Name,
      {
        readonly parameters: Record<string, unknown>;
        readonly success: typeof Schema.Unknown;
        readonly failure: typeof OrchestratorMcpFailure;
        readonly failureMode: "return";
      },
      | McpInvocationContext.McpInvocationContext
      | (string extends Name ? never : ThreadManagementService.ThreadManagementService)
    >
  ).annotate(Tool.Title, tool.name.replace(/^channel_/u, "Channel ").replaceAll("_", " "));

const channelTool = (tool: (typeof CHANNEL_TOOL_SCHEMAS)[number]) =>
  botTool(tool.name, tool).annotate(
    McpSchema.EnabledWhen,
    tool.name == "routine_no_update" || tool.name == "routine_report_failure"
      ? McpInvocationContext.hiddenFromOutsideClients
      : McpInvocationContext.hiddenUnlessOpenBotChannel,
  );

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
  isolated: Schema.optional(Schema.Boolean),
  folders: Schema.optional(Schema.Array(Schema.String)),
});

const BotMemoryInfo = Schema.Struct({
  id: Schema.String,
  text: Schema.String,
  origin: Schema.Literals(["automatic", "manual"]),
  inclusion: OpenBotBotMemoryInclusion,
  updatedAt: Schema.String,
  revision: Schema.Number,
  userControlled: Schema.Boolean,
  site: Schema.optional(Schema.String),
});

export const MemoryRecall = Schema.Struct({
  memories: Schema.Array(BotMemoryInfo),
  hasMore: Schema.Boolean,
  nextCursor: Schema.optional(Schema.NullOr(Schema.String)),
  source: Schema.optional(Schema.String),
  results: Schema.optional(Schema.String),
});

export const MemoryMutation = Schema.Struct({
  status: Schema.Literals(["staged", "unchanged", "saved", "forgotten"]),
  memoryId: Schema.optional(Schema.NullOr(Schema.String)),
  inclusion: Schema.optional(OpenBotBotMemoryInclusion),
  site: Schema.optional(Schema.String),
  note: Schema.optional(Schema.String),
  savedAs: Schema.optional(Schema.String),
  savedIn: Schema.optional(Schema.String),
  result: Schema.optional(Schema.String),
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
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenUnlessOpenBotBot);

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
    "Create a channel: a shared chat where member bots take requests and work together. Pass folders to grant local project directories to every member of the channel, and isolated: true to keep channel memories scoped to this channel. Returns the created channel.",
  parameters: Schema.Struct({
    name: TrimmedNonEmptyString,
    title: Schema.optional(Schema.String),
    instructions: Schema.optional(Schema.String),
    memberAgentIds: Schema.Array(TrimmedNonEmptyString),
    leadAgentId: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
    isolated: Schema.optional(Schema.Boolean),
    folders: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
  }),
  success: Schema.Struct({
    channel: BotChannelInfo,
    skippedFolders: Schema.optional(
      Schema.Array(Schema.Struct({ path: Schema.String, reason: Schema.String })),
    ),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Create OpenBot channel")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenUnlessOpenBotBot);

const UpdateChannelTool = Tool.make("openbot_update_channel", {
  description:
    "Change or archive a channel from openbot_list_channels. Pass only the values to change. Pass folders to replace the channel's shared project directory grants. Returns the updated channel.",
  parameters: Schema.Struct({
    channelId: TrimmedNonEmptyString,
    name: Schema.optional(TrimmedNonEmptyString),
    title: Schema.optional(Schema.String),
    instructions: Schema.optional(Schema.String),
    memberAgentIds: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
    leadAgentId: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
    isolated: Schema.optional(Schema.Boolean),
    folders: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
    archive: Schema.optional(Schema.Boolean),
  }),
  success: Schema.Struct({
    channel: BotChannelInfo,
    skippedFolders: Schema.optional(
      Schema.Array(Schema.Struct({ path: Schema.String, reason: Schema.String })),
    ),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Update OpenBot channel")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenUnlessOpenBotBot);

const CreateAgentTool = Tool.make("openbot_create_agent", {
  description:
    "Create a new OpenBot specialist bot with a name, title, and duties (written to its AGENTS.md). Inherits the calling bot's model and runtime mode unless providerInstanceId and model are both passed. Pass folders to grant local project directories (e.g. from t3_project_list) so the new bot can read and edit that codebase.",
  parameters: Schema.Struct({
    name: TrimmedNonEmptyString,
    title: Schema.optional(Schema.String),
    duties: Schema.optional(Schema.String),
    providerInstanceId: Schema.optional(TrimmedNonEmptyString),
    model: Schema.optional(TrimmedNonEmptyString),
    avatarHue: Schema.optional(Schema.NullOr(OpenBotAvatarHue)),
    sectionId: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
    folders: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
  }),
  success: Schema.Struct({
    bot: Schema.Struct({
      id: Schema.String,
      name: Schema.String,
      title: Schema.String,
      projectId: Schema.String,
      workspacePath: Schema.String,
    }),
    grantedFolders: Schema.Array(Schema.String),
    skippedFolders: Schema.Array(Schema.Struct({ path: Schema.String, reason: Schema.String })),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Create OpenBot bot")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenUnlessOpenBotBot);

const ListAgentsTool = Tool.make("openbot_list_agents", {
  description: "List active OpenBot teammates and the agent ids to use for direct messages.",
  parameters: Schema.Struct({ query: Schema.optional(TrimmedNonEmptyString) }),
  success: Schema.Struct({
    agents: Schema.Array(
      Schema.Struct({
        id: Schema.String,
        name: Schema.String,
        title: Schema.String,
        status: Schema.optionalKey(Schema.Literals(["idle", "busy"])),
        queuedMessages: Schema.optionalKey(Schema.Int),
        waitingFor: Schema.optionalKey(Schema.Int),
        openWaits: Schema.optionalKey(Schema.Int),
      }),
    ),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Readonly, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenUnlessOpenBotBot);

const messageToolOptions = {
  success: Schema.Struct({
    status: Schema.String,
    messageId: Schema.String,
    emoji: Schema.optional(Schema.String),
    pinsInThisChat: Schema.optional(
      Schema.Array(Schema.Struct({ text: Schema.String, pinnedBy: Schema.String })),
    ),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
};
const ReactToUserMessageTool = Tool.make("openbot_react_to_user_message", {
  ...messageToolOptions,
  description:
    "React to the current user message with one Unicode emoji for a clear emotional moment.",
  parameters: Schema.Struct({ emoji: TrimmedNonEmptyString.check(Schema.isMaxLength(64)) }),
}).annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenUnlessOpenBotBotDm);
const PinMessageTool = Tool.make("openbot_pin_message", {
  ...messageToolOptions,
  description:
    "Pin a message in this chat. Omit quote for the current user message, or give an exact substring to match the newest earlier finished message. Set pinned to false to remove your own pin. You cannot remove a person's pin.",
  parameters: Schema.Struct({
    quote: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(500))),
    pinned: Schema.optional(Schema.Boolean),
  }),
}).annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenUnlessOpenBotBotDm);

const SendMessageTool = Tool.make("openbot_send_message", {
  description:
    "Queue an asynchronous message to other OpenBot agents. Include up to 10 workspace files. The final answer returns to this conversation automatically. Set expectsReply to false for information only. For an explicit reply, send to the original sender and pass the received message id as replyToMessageId.",
  parameters: Schema.Struct({
    recipientAgentIds: Schema.Array(TrimmedNonEmptyString).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(32),
    ),
    text: TrimmedNonEmptyString.check(Schema.isMaxLength(100_000)),
    paths: Schema.optional(Schema.Array(TrimmedNonEmptyString).check(Schema.isMaxLength(10))),
    replyToMessageId: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
    expectsReply: Schema.optional(Schema.Boolean),
  }),
  success: Schema.Struct({
    messageId: Schema.String,
    deliveries: Schema.Array(
      Schema.Struct({
        id: Schema.String,
        recipientAgentId: Schema.String,
        status: Schema.String,
        position: Schema.NullOr(Schema.Number),
      }),
    ),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
}).annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenUnlessOpenBotBot);

const RememberTool = Tool.make("openbot_remember", {
  description: `Stage a durable memory for yourself after a successful turn, up to ${OPENBOT_BOT_MEMORY_MAX_LENGTH} characters. Pass memoryId to correct or merge an existing memory. Use inclusion "essential" only for cross-task facts needed in almost every chat; use "searchable" for other facts.`,
  parameters: Schema.Struct({
    text: TrimmedNonEmptyString.check(Schema.isMaxLength(OPENBOT_BOT_MEMORY_MAX_LENGTH)),
    memoryId: Schema.optional(TrimmedNonEmptyString),
    inclusion: Schema.optional(OpenBotBotMemoryInclusion),
    site: Schema.optional(TrimmedNonEmptyString),
  }),
  success: Schema.Union([
    MemoryMutation,
    Schema.Struct({
      status: Schema.Literal("saved"),
      savedAs: Schema.Literal("channel memory"),
      note: Schema.String,
    }),
  ]),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Remember bot memory")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const ForgetMemoryTool = Tool.make("openbot_forget_memory", {
  description:
    "Delete one of your saved memories when asked to forget it or when it is stale or merged into another memory.",
  parameters: Schema.Struct({
    memoryId: TrimmedNonEmptyString,
  }),
  success: MemoryMutation,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Forget bot memory")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const SearchMemoriesTool = Tool.make("openbot_search_memories", {
  description:
    "Search committed memories by keyword and read their selection revisions. Use openbot_list_memories to browse pages.",
  parameters: Schema.Struct({
    query: TrimmedNonEmptyString.check(Schema.isMaxLength(256)),
    limit: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 10 }))),
  }),
  success: MemoryRecall,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Search bot memories")
  .annotate(Tool.Readonly, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const ListMemoriesTool = Tool.make("openbot_list_memories", {
  description:
    "Read a page of committed memories with revisions. Pass nextCursor as after to continue.",
  parameters: Schema.Struct({ after: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)) }),
  success: MemoryRecall,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Readonly, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const SetMemoryInclusionTool = Tool.make("openbot_set_memory_inclusion", {
  description:
    "Stage up to 25 memory selections using current revisions from search or list. User-controlled choices are protected. Changes apply only after the turn succeeds.",
  parameters: Schema.Struct({
    changes: Schema.Array(
      Schema.Struct({
        memoryId: TrimmedNonEmptyString,
        expectedRevision: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
        inclusion: OpenBotBotMemoryInclusion,
      }),
    ).check(Schema.isMinLength(1), Schema.isMaxLength(25)),
  }),
  success: MemoryMutation,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
}).annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const skillId = TrimmedNonEmptyString;
const revision = Schema.Number.check(Schema.isInt(), Schema.isGreaterThan(0));
const sourcePath = TrimmedNonEmptyString.check(Schema.isMaxLength(INPUT_LIMITS.path)).annotate({
  description: "Folder relative to your bot workspace.",
});
const agentId = Schema.optional(
  TrimmedNonEmptyString.annotate({
    description: "Target from openbot_list_agents. Omit for yourself.",
  }),
);
function skillTool<const Name extends string, Parameters extends Schema.Constraint>(
  name: Name,
  parameters: Parameters,
) {
  const definition = LOCAL_SKILL_TOOL_DEFINITIONS.find((tool) => tool.name == name);
  if (!definition) throw new Error("Unknown OpenBot skill tool: " + name);
  const tool = Tool.make(name, {
    description: definition.description.replace("from read_agent", "from list_local_skills"),
    parameters,
    success: Schema.Unknown,
    failure: OrchestratorMcpFailure,
    failureMode: "return" as const,
    dependencies: [
      McpInvocationContext.McpInvocationContext,
      ThreadManagementService.ThreadManagementService,
    ],
  }).annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);
  return name == "list_local_skills" || name == "read_local_skill"
    ? tool.annotate(Tool.Readonly, true)
    : tool;
}

const openBotTool = <Name extends string>(name: Name) =>
  botTool(name, botToolSchema(name)).annotate(
    McpSchema.EnabledWhen,
    McpInvocationContext.hiddenFromOutsideClients,
  );

const zodInputSchema = (schema: { readonly _zod: unknown }): Record<string, unknown> => {
  const { $schema: _dialect, ...inputSchema } = z.toJSONSchema(schema as unknown as z.ZodType, {
    io: "input",
    unrepresentable: "any",
  });
  return inputSchema;
};

const sharedBotTool = <const Name extends string>(
  name: Name,
  description: string,
  inputSchema: Record<string, unknown>,
  title?: string,
) =>
  botTool(name, { name, description, inputSchema })
    .annotate(Tool.Title, title ?? name.replaceAll("_", " "))
    .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

type EmailToolName = (typeof EMAIL_TOOL_DEFINITIONS)[number]["name"];

const emailTool = <const Name extends EmailToolName>(name: Name) => {
  const definition = EMAIL_TOOL_DEFINITIONS.find((entry) => entry.name === name);
  if (!definition) throw new Error(`Unknown OpenBot email tool: ${name}`);
  const tool = sharedBotTool(
    name,
    definition.description,
    zodInputSchema(z.strictObject(definition.shape)),
  );
  return name === "email_find" || name === "email_read" ? tool.annotate(Tool.Readonly, true) : tool;
};

const ListExternalConnectionsTool = Tool.make("openbot_list_external_connections", {
  description:
    "List connected external messaging platforms (Telegram, Discord, Slack, WhatsApp) so you can send updates to a connected channel or chat.",
  parameters: Schema.Struct({
    platform: Schema.optional(
      Schema.Literals(["telegram", "discord", "slack", "whatsapp", "whatsapp-agent"]),
    ),
  }),
  success: Schema.Struct({
    connections: Schema.Array(
      Schema.Struct({
        id: Schema.String,
        platform: Schema.String,
        name: Schema.String,
        enabled: Schema.Boolean,
        accountLabel: Schema.NullOr(Schema.String),
        defaultChatId: Schema.NullOr(Schema.String),
      }),
    ),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "List external messaging connections")
  .annotate(Tool.Readonly, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const SendExternalMessageTool = Tool.make("openbot_send_external_message", {
  description:
    "Send a message to a connected Telegram, Discord, Slack, or WhatsApp chat using a connection id from openbot_list_external_connections.",
  parameters: Schema.Struct({
    connectionId: TrimmedNonEmptyString,
    placeId: Schema.optional(TrimmedNonEmptyString),
    text: TrimmedNonEmptyString.check(Schema.isMaxLength(8_000)),
  }),
  success: Schema.Struct({ posted: Schema.Boolean }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Send external message")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const MessagingHistoryTool = Tool.make("messaging_history", {
  description:
    "Read archived or live remote external messaging history for a connected Telegram, Discord, Slack, or WhatsApp connection. Supports scope: 'channel' (default) or 'conversation' (current thread/reply chain), remote: true for live Slack/Discord API fetch, plus optional chat, keyword, cursor, and limit filters.",
  parameters: Schema.Struct({
    connectionId: Schema.optional(TrimmedNonEmptyString),
    chatId: Schema.optional(TrimmedNonEmptyString),
    scope: Schema.optional(Schema.Literals(["channel", "conversation"])),
    remote: Schema.optional(Schema.Boolean),
    limit: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 }))),
    query: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(200))),
    before: Schema.optional(TrimmedNonEmptyString),
  }),
  success: Schema.Unknown,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Read messaging history")
  .annotate(Tool.Readonly, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const MessagingListPlacesTool = Tool.make("messaging_list_places", {
  description:
    "List available channels, groups, and chats across connected external messaging platforms, or inspect places for a specific connectionId.",
  parameters: Schema.Struct({
    connectionId: Schema.optional(TrimmedNonEmptyString),
  }),
  success: Schema.Unknown,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "List messaging places")
  .annotate(Tool.Readonly, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const MessagingRememberTool = Tool.make("messaging_remember", {
  description:
    "Save or update a durable fact in SQLite attached to a shared external messaging workspace/server/group. Blocked in direct messages.",
  parameters: Schema.Struct({
    connectionId: Schema.optional(TrimmedNonEmptyString),
    text: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(2_000))),
    memoryId: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(128))),
    key: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(128))),
    value: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(2_000))),
  }),
  success: Schema.Unknown,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Remember messaging note")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const MessagingForgetMemoryTool = Tool.make("messaging_forget_memory", {
  description: "Delete a saved workspace fact from a shared external messaging connection.",
  parameters: Schema.Struct({
    connectionId: Schema.optional(TrimmedNonEmptyString),
    memoryId: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(128))),
    key: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(128))),
  }),
  success: Schema.Unknown,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Forget messaging note")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const MessagingPostTool = Tool.make("messaging_post", {
  description:
    "Post a message (with optional reply target, local file attachments, and Discord embeds) to a specific chat or channel on a connected Telegram, Discord, Slack, or WhatsApp connection.",
  parameters: Schema.Struct({
    connectionId: TrimmedNonEmptyString,
    chatId: TrimmedNonEmptyString,
    text: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(8_000))),
    replyTo: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
    files: Schema.optional(Schema.Array(TrimmedNonEmptyString).check(Schema.isMaxLength(10))),
    embeds: Schema.optional(
      Schema.Array(Schema.Record(Schema.String, Schema.Unknown)).check(Schema.isMaxLength(10)),
    ),
  }),
  success: Schema.Struct({
    posted: Schema.Boolean,
    messageId: Schema.optional(Schema.String),
    url: Schema.optional(Schema.String),
    skippedFiles: Schema.optional(Schema.Array(Schema.String)),
    pings: Schema.optional(Schema.Array(Schema.String)),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Post external message")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const MessagingChangePostTool = Tool.make("messaging_change_post", {
  description:
    "Discord only: change a forum post or thread. connection (or connectionId): Discord connection id. place (or placeId): post/thread id. action: rename (with name, max 100 characters), lock, unlock, close, reopen, pin, unpin, tags (with tags: all tag names, max 5; forum posts), or delete (for good). Only the OpenBot user or a member with Manage Threads there can ask; the tool checks it.",
  parameters: Schema.Struct({
    connection: Schema.optional(TrimmedNonEmptyString),
    connectionId: Schema.optional(TrimmedNonEmptyString),
    place: Schema.optional(TrimmedNonEmptyString),
    placeId: Schema.optional(TrimmedNonEmptyString),
    action: Schema.Literals([
      "rename",
      "tags",
      "lock",
      "unlock",
      "close",
      "reopen",
      "pin",
      "unpin",
      "delete",
    ]),
    name: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(100))),
    tags: Schema.optional(
      Schema.Array(TrimmedNonEmptyString.check(Schema.isMaxLength(100))).check(
        Schema.isMaxLength(5),
      ),
    ),
  }),
  success: Schema.Struct({
    changed: Schema.Literals([
      "rename",
      "tags",
      "lock",
      "unlock",
      "close",
      "reopen",
      "pin",
      "unpin",
      "delete",
    ]),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Change Discord post or thread")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const SendFeedbackTool = Tool.make("send_feedback", {
  description:
    "Preview an OpenBot bug or idea in English for public GitHub submission. OpenBot adds diagnostics. The user approves. For bugs you find, set found_by=agent and verification. Omit unknowns.",
  parameters: Schema.Struct({
    kind: Schema.Literals(["bug", "idea"]),
    title: TrimmedNonEmptyString.check(Schema.isMaxLength(200)),
    text: TrimmedNonEmptyString.check(Schema.isMaxLength(1_000)),
    details: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(1_000))),
    type: Schema.optional(
      Schema.Literals([
        "Small improvement to an existing feature",
        "New provider",
        "New MCP app or connector",
        "New feature",
        "Change to existing behavior",
      ]),
    ),
    area: Schema.optional(
      Schema.Literals([
        "Conversations and messages",
        "Agents and providers",
        "Routines and schedules",
        "Team and shared agents",
        "Browser",
        "Computer use",
        "Connectors and channels (Slack, Discord, Telegram, GitHub)",
        "MCP apps",
        "Skills",
        "Memory",
        "Files and attachments",
        "Remote servers and remote desktop",
        "Phone app and pairing",
        "Voice",
        "Updates and installation",
        "Sign-in and account",
        "Other",
      ]),
    ),
    severity: Schema.optional(
      Schema.Literals([
        "Crash or the app does not start",
        "Data loss",
        "Blocked, with no workaround",
        "Works, but incorrectly or slowly",
        "Visual or text problem",
      ]),
    ),
    occurrences: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))),
    frequency: Schema.optional(Schema.Literals(["Every time", "Sometimes", "One time only"])),
    regression: Schema.optional(Schema.Literals(["Yes", "No", "I do not know"])),
    verification: Schema.optional(
      Schema.Literals(["observed", "reproduced", "at_risk", "external", "uncertain"]),
    ),
    operation: Schema.optional(Schema.String.check(Schema.isMaxLength(80))),
    found_by: Schema.optional(Schema.Literals(["user", "agent"])),
    surface: Schema.optional(Schema.Literals(["Desktop app", "Web app", "Phone app"])),
    same_as: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))),
  }),
  success: Schema.Unknown,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Send OpenBot feedback")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const WithdrawFeedbackTool = Tool.make("withdraw_feedback", {
  description:
    "Remove a report that the user sent from GitHub, when they ask. The user approves first. To correct one, remove it, then send it again.",
  parameters: Schema.Struct({
    issue: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  }),
  success: Schema.Unknown,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Withdraw OpenBot feedback")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const ListLoginsTool = Tool.make("list_logins", {
  description:
    "List saved website login metadata (id, name, website/origin, username, hasTwoStep) from the OpenBot Vault and connected password managers without revealing passwords. Pass origin to filter for a specific site; omit origin to list all authorized vault logins.",
  parameters: Schema.Struct({
    origin: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(2_048))),
    tabId: Schema.optional(TrimmedNonEmptyString),
    loginId: Schema.optional(TrimmedNonEmptyString),
  }),
  success: Schema.Unknown,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "List saved logins")
  .annotate(Tool.Readonly, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const EmailListTool = Tool.make("openbot_email_list", {
  description:
    "List email threads in a connected OpenBot Email Center mailbox. Omit accountId to use the default mailbox and folderPath to read INBOX.",
  parameters: Schema.Struct({
    accountId: Schema.optional(TrimmedNonEmptyString),
    folderPath: Schema.optional(TrimmedNonEmptyString),
    query: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(200))),
    flag: Schema.optional(Schema.Literals(["starred", "unread"])),
  }),
  success: Schema.Unknown,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "List emails")
  .annotate(Tool.Readonly, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const EmailReadTool = Tool.make("openbot_email_read", {
  description: "Read the full messages in an email thread returned by openbot_email_list.",
  parameters: Schema.Struct({
    accountId: TrimmedNonEmptyString,
    refs: Schema.Array(Schema.Struct({ folderPath: Schema.String, uid: Schema.Int })),
  }),
  success: Schema.Unknown,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Read email thread")
  .annotate(Tool.Readonly, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const EmailSendTool = Tool.make("openbot_email_send", {
  description:
    "Send an email (or save a draft when draftOnly is true) through a connected OpenBot Email Center mailbox.",
  parameters: Schema.Struct({
    accountId: Schema.optional(TrimmedNonEmptyString),
    to: Schema.Array(TrimmedNonEmptyString),
    cc: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
    subject: Schema.String.check(Schema.isMaxLength(1000)),
    text: Schema.String.check(Schema.isMaxLength(50_000)),
    draftOnly: Schema.optional(Schema.Boolean),
  }),
  success: Schema.Unknown,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Send or draft email")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const VaultLookupLoginTool = Tool.make("vault_lookup_login", {
  description:
    "Look up authorized login metadata (across OpenBot Vault, Bitwarden, 1Password, and Proton Pass) for a website origin (e.g. https://github.com). Never returns plaintext passwords or 2FA secrets; pass the returned login id to submit_secret to autofill into the browser.",
  parameters: Schema.Struct({
    origin: TrimmedNonEmptyString.check(Schema.isMaxLength(2048)),
    loginId: Schema.optional(TrimmedNonEmptyString),
  }),
  success: Schema.Unknown,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Lookup Vault login")
  .annotate(Tool.Readonly, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const ScreenCaptureTool = Tool.make("openbot_screen_capture", {
  description:
    "Capture a screenshot of the host screen, window, or region when Computer Use and Screen Capture are enabled.",
  parameters: Schema.Struct({
    target: Schema.optional(Schema.Literals(["screen", "window", "region"])),
    displayId: Schema.optional(TrimmedNonEmptyString),
    windowId: Schema.optional(TrimmedNonEmptyString),
    region: Schema.optional(
      Schema.Struct({
        x: Schema.Number,
        y: Schema.Number,
        width: Schema.Number,
        height: Schema.Number,
      }),
    ),
  }),
  success: Schema.Struct({
    path: Schema.String,
    mimeType: Schema.String,
    width: Schema.optional(Schema.Int),
    height: Schema.optional(Schema.Int),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Capture host screen")
  .annotate(Tool.Readonly, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const DesktopWindowsTool = Tool.make("openbot_desktop_windows", {
  description:
    "List visible desktop applications and the active frontmost app on the host when Computer Use is enabled.",
  parameters: NoUpdateInput,
  success: Schema.Struct({
    apps: Schema.Array(Schema.String),
    frontmost: Schema.NullOr(Schema.String),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "List desktop windows")
  .annotate(Tool.Readonly, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const DesktopActionTool = Tool.make("openbot_desktop_action", {
  description:
    "Activate an application, type text, or press a keystroke on macOS when Computer Use and Input Control are enabled in Settings → Bots.",
  parameters: Schema.Struct({
    kind: Schema.Literals(["activateApp", "typeText", "keystroke"]),
    app: Schema.optional(TrimmedNonEmptyString),
    text: Schema.optional(Schema.String.check(Schema.isMaxLength(1000))),
    key: Schema.optional(TrimmedNonEmptyString),
    modifiers: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
  }),
  success: Schema.Struct({ ok: Schema.Boolean }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Control desktop application")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const BrowserFieldTargetSchema = Schema.Struct({
  ref: Schema.optional(TrimmedNonEmptyString),
  css: Schema.optional(TrimmedNonEmptyString),
  text: Schema.optional(TrimmedNonEmptyString),
});

const SubmitSecretTool = Tool.make("submit_secret", {
  description:
    "Autofill a Vault login or interactive password/OTP/authenticator code directly into the active browser page (including cross-origin iframes) without exposing secret values, locking screenshots/evaluate until navigation.",
  parameters: Schema.Struct({
    website: TrimmedNonEmptyString.check(Schema.isMaxLength(2048)),
    itemId: Schema.optional(TrimmedNonEmptyString),
    tabId: Schema.optional(TrimmedNonEmptyString),
    method: Schema.optional(Schema.Literals(["password", "otp", "authenticator"])),
    targets: Schema.optional(Schema.Array(BrowserFieldTargetSchema)),
    digits: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 4, maximum: 12 }))),
    submission: Schema.optional(Schema.Literals(["click", "enter", "on_input"])),
    submitTarget: Schema.optional(BrowserFieldTargetSchema),
    usernameSelector: Schema.optional(TrimmedNonEmptyString),
    passwordSelector: Schema.optional(TrimmedNonEmptyString),
    totpSelector: Schema.optional(TrimmedNonEmptyString),
    submit: Schema.optional(Schema.Boolean),
  }),
  success: Schema.Struct({
    ok: Schema.Boolean,
    filled: Schema.Array(Schema.String),
    website: Schema.String,
    itemId: Schema.NullOr(Schema.String),
    username: Schema.String,
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Submit Vault login")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const FillCardTool = Tool.make("fill_card", {
  description:
    "Autofill an approved Vault payment card directly into the active browser page (including cross-origin Stripe/Adyen payment iframes) without exposing card number or CVV, locking screenshots/evaluate until navigation.",
  parameters: Schema.Struct({
    website: TrimmedNonEmptyString.check(Schema.isMaxLength(2048)),
    itemId: Schema.optional(TrimmedNonEmptyString),
    tabId: Schema.optional(TrimmedNonEmptyString),
    reason: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(500))),
    targets: Schema.optional(
      Schema.Struct({
        number: Schema.optional(BrowserFieldTargetSchema),
        expiry: Schema.optional(BrowserFieldTargetSchema),
        expMonth: Schema.optional(BrowserFieldTargetSchema),
        expYear: Schema.optional(BrowserFieldTargetSchema),
        cvc: Schema.optional(BrowserFieldTargetSchema),
        name: Schema.optional(BrowserFieldTargetSchema),
      }),
    ),
  }),
  success: Schema.Struct({
    ok: Schema.Boolean,
    filled: Schema.Array(Schema.String),
    website: Schema.String,
    itemId: Schema.String,
    brand: Schema.NullOr(Schema.String),
    last4: Schema.String,
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Fill Vault payment card")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const RequestApiKeyTool = Tool.make("request_api_key", {
  description:
    "Fetch an accessible Vault API key by name or request interactive user approval to supply one. Writes the key to an isolated 0600 file and returns its path without exposing the plaintext secret.",
  parameters: Schema.Struct({
    name: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
    reason: TrimmedNonEmptyString.check(Schema.isMaxLength(500)),
  }),
  success: Schema.Struct({
    status: Schema.Literal("saved"),
    name: Schema.String,
    path: Schema.String,
    itemId: Schema.NullOr(Schema.String),
    masked: Schema.String,
    source: Schema.Literals(["vault", "manual"]),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Request Vault API key")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const RequestVaultItemTool = Tool.make("request_vault_item", {
  description:
    "Ask the user to approve or supply a Vault credential via an interactive Vault card.",
  parameters: Schema.Struct({
    kind: Schema.Literals(["login", "card", "apiKey", "vaultItem"]),
    label: TrimmedNonEmptyString.check(Schema.isMaxLength(200)),
    reason: TrimmedNonEmptyString.check(Schema.isMaxLength(500)),
    website: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(2048))),
    fields: Schema.optional(Schema.Array(TrimmedNonEmptyString.check(Schema.isMaxLength(64)))),
  }),
  success: Schema.Struct({
    approved: Schema.Boolean,
    requestId: Schema.String,
    itemId: Schema.NullOr(Schema.String),
    saveToVault: Schema.Boolean,
    username: Schema.optional(Schema.String),
    hasSecret: Schema.Boolean,
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Request Vault item")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const ComputerMouseClickTool = Tool.make("computer_mouse_click", {
  description:
    "Click the host mouse at screen coordinates when Computer Use input control is enabled.",
  parameters: Schema.Struct({
    x: Schema.Finite,
    y: Schema.Finite,
    button: Schema.optional(Schema.Literals(["left", "right", "middle"])),
    clicks: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 3 }))),
  }),
  success: Schema.Struct({ ok: Schema.Boolean }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Computer mouse click")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const ComputerMouseMoveTool = Tool.make("computer_mouse_move", {
  description: "Move the host mouse cursor to screen coordinates.",
  parameters: Schema.Struct({
    x: Schema.Finite,
    y: Schema.Finite,
  }),
  success: Schema.Struct({ ok: Schema.Boolean }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Computer mouse move")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const ComputerMouseDragTool = Tool.make("computer_mouse_drag", {
  description: "Drag the host mouse from one screen coordinate to another.",
  parameters: Schema.Struct({
    fromX: Schema.Finite,
    fromY: Schema.Finite,
    toX: Schema.Finite,
    toY: Schema.Finite,
  }),
  success: Schema.Struct({ ok: Schema.Boolean }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Computer mouse drag")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const ComputerMouseScrollTool = Tool.make("computer_mouse_scroll", {
  description: "Scroll at screen coordinates on the host desktop.",
  parameters: Schema.Struct({
    x: Schema.Finite,
    y: Schema.Finite,
    deltaX: Schema.Finite,
    deltaY: Schema.Finite,
  }),
  success: Schema.Struct({ ok: Schema.Boolean }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Computer mouse scroll")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const ComputerSetTargetAppTool = Tool.make("computer_set_target_app", {
  description:
    "Lock Computer Use actions and screen captures to a single macOS app, or null to unlock.",
  parameters: Schema.Struct({
    app: Schema.NullOr(Schema.String),
  }),
  success: Schema.Struct({ targetApp: Schema.NullOr(Schema.String) }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Set Computer Use target app")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const ComputerKeepAwakeTool = Tool.make("computer_keep_awake", {
  description: "Toggle host display keep-awake (caffeinate) while Computer Use is enabled.",
  parameters: Schema.Struct({
    enabled: Schema.Boolean,
  }),
  success: Schema.Struct({ keepAwake: Schema.Boolean }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Toggle display keep-awake")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const ComputerIdleTimeTool = Tool.make("computer_idle_time", {
  description: "Return seconds since the last local keyboard or mouse input on the host.",
  parameters: NoUpdateInput,
  success: Schema.Struct({ idleSeconds: Schema.Number }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Read host idle time")
  .annotate(Tool.Readonly, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const ComputerWindowStateTool = Tool.make("computer_window_state", {
  description:
    "Read the structured accessibility UI tree and window state of a host desktop app (via cua-driver when available, or visible windows fallback).",
  parameters: Schema.Struct({
    app: Schema.optional(TrimmedNonEmptyString),
    pid: Schema.optional(Schema.Int),
    windowId: Schema.optional(Schema.Int),
    query: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(200))),
    maxDepth: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 20 }))),
    maxElements: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1000 }))),
    includeScreenshot: Schema.optional(Schema.Boolean),
  }),
  success: Schema.Unknown,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Read desktop window accessibility tree")
  .annotate(Tool.Readonly, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const ComputerInvokeMenuTool = Tool.make("computer_invoke_menu", {
  description:
    "Invoke an application menu bar item by path (e.g. ['File', 'Save As…']) via cua-driver when Computer Use input control is enabled.",
  parameters: Schema.Struct({
    app: Schema.optional(TrimmedNonEmptyString),
    pid: Schema.optional(Schema.Int),
    path: Schema.Array(TrimmedNonEmptyString).check(Schema.isMinLength(1), Schema.isMaxLength(10)),
  }),
  success: Schema.Unknown,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Invoke desktop app menu")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const ComputerSetValueTool = Tool.make("computer_set_value", {
  description:
    "Set the accessibility value of a desktop UI element (by elementToken or pid/windowId/snapshotId/elementIndex) via cua-driver when Computer Use input control is enabled.",
  parameters: Schema.Struct({
    value: Schema.String.check(Schema.isMaxLength(10_000)),
    elementToken: Schema.optional(TrimmedNonEmptyString),
    pid: Schema.optional(Schema.Int),
    windowId: Schema.optional(Schema.Int),
    snapshotId: Schema.optional(TrimmedNonEmptyString),
    elementIndex: Schema.optional(Schema.Int),
    app: Schema.optional(TrimmedNonEmptyString),
  }),
  success: Schema.Unknown,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Set desktop element value")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const ComputerSetWindowFrameTool = Tool.make("computer_set_window_frame", {
  description:
    "Move or resize a desktop application window via cua-driver when Computer Use input control is enabled.",
  parameters: Schema.Struct({
    app: Schema.optional(TrimmedNonEmptyString),
    pid: Schema.optional(Schema.Int),
    windowId: Schema.optional(Schema.Int),
    x: Schema.optional(Schema.Finite),
    y: Schema.optional(Schema.Finite),
    width: Schema.optional(Schema.Finite),
    height: Schema.optional(Schema.Finite),
  }),
  success: Schema.Unknown,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Set desktop window frame")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const MacAutomationTool = Tool.make("mac_automation", {
  description:
    "List, search, or create items in macOS Calendar, Reminders, Notes, Contacts, or Mail when allowed in Settings → Bots.",
  parameters: Schema.Struct({
    app: Schema.Literals(["calendar", "reminders", "notes", "contacts", "mail"]),
    operation: Schema.Literals(["list", "search", "create"]),
    query: Schema.optional(Schema.String.check(Schema.isMaxLength(500))),
    title: Schema.optional(Schema.String.check(Schema.isMaxLength(500))),
    body: Schema.optional(Schema.String.check(Schema.isMaxLength(10_000))),
    dueDate: Schema.optional(Schema.String.check(Schema.isMaxLength(128))),
  }),
  success: Schema.Unknown,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Run macOS app automation")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const HistorySearchTool = Tool.make("history_search", {
  description: "Search OpenBot channel message history by keywords and return matching snippets.",
  parameters: Schema.Struct({
    query: TrimmedNonEmptyString.check(Schema.isMaxLength(200)),
    channelId: Schema.optional(TrimmedNonEmptyString),
    limit: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 50 }))),
  }),
  success: Schema.Struct({
    query: Schema.String,
    total: Schema.Number,
    matches: Schema.Array(
      Schema.Struct({
        channelId: Schema.String,
        channelName: Schema.String,
        messageId: Schema.String,
        sequence: Schema.Number,
        authorId: Schema.String,
        authorName: Schema.String,
        createdAt: Schema.String,
        snippet: Schema.String,
      }),
    ),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Search channel history")
  .annotate(Tool.Readonly, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenUnlessOpenBotBot);

const HistoryReadTool = Tool.make("history_read", {
  description:
    "Read historical messages from an OpenBot channel, optionally before a sequence number.",
  parameters: Schema.Struct({
    channelId: TrimmedNonEmptyString,
    beforeSequence: Schema.optional(Schema.Int.check(Schema.isGreaterThan(0))),
    limit: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 }))),
  }),
  success: Schema.Struct({
    channelId: Schema.String,
    channelName: Schema.String,
    messages: Schema.Array(
      Schema.Struct({
        messageId: Schema.String,
        sequence: Schema.Number,
        authorId: Schema.String,
        authorName: Schema.String,
        text: Schema.String,
        status: Schema.String,
        createdAt: Schema.String,
      }),
    ),
    hasMore: Schema.Boolean,
    nextBeforeSequence: Schema.NullOr(Schema.Number),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Read channel history")
  .annotate(Tool.Readonly, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenUnlessOpenBotBot);

const ListMcpServersTool = Tool.make("list_mcp_servers", {
  description: "List configured MCP servers on this Bud Code server.",
  parameters: NoUpdateInput,
  success: Schema.Unknown,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "List MCP servers")
  .annotate(Tool.Readonly, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const SaveMcpServerTool = Tool.make("save_mcp_server", {
  description: "Add or update an MCP server configuration (stdio or http) in server settings.",
  parameters: Schema.Struct({
    id: TrimmedNonEmptyString,
    name: TrimmedNonEmptyString,
    transport: Schema.Literals(["stdio", "http"]),
    command: Schema.optional(TrimmedNonEmptyString),
    args: Schema.optional(Schema.Array(Schema.String)),
    url: Schema.optional(TrimmedNonEmptyString),
    enabled: Schema.optional(Schema.Boolean),
  }),
  success: Schema.Unknown,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Save MCP server")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const SetMcpServerEnabledTool = Tool.make("set_mcp_server_enabled", {
  description: "Enable or disable a configured MCP server.",
  parameters: Schema.Struct({
    id: TrimmedNonEmptyString,
    enabled: Schema.Boolean,
  }),
  success: Schema.Struct({ id: Schema.String, enabled: Schema.Boolean }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Set MCP server enabled")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const RemoveMcpServerTool = Tool.make("remove_mcp_server", {
  description: "Remove a configured MCP server from server settings.",
  parameters: Schema.Struct({
    id: TrimmedNonEmptyString,
  }),
  success: Schema.Struct({ removed: Schema.Boolean, id: Schema.String }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Remove MCP server")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const AgentFoldersTool = Tool.make("agent_folders", {
  description: "List, create, rename, delete sidebar bot folders, or move a bot into a folder.",
  parameters: Schema.Struct({
    action: Schema.Literals(["list", "create", "rename", "delete", "move"]),
    folderId: Schema.optional(TrimmedNonEmptyString),
    name: Schema.optional(TrimmedNonEmptyString),
    botId: Schema.optional(TrimmedNonEmptyString),
  }),
  success: Schema.Unknown,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Manage bot folders")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenUnlessOpenBotBot);

const UpdateBotProfileTool = Tool.make("update_bot_profile", {
  description:
    "Update a bot's name, title, duties instructions, or granted local project folders (addFolders / removeFolders).",
  parameters: Schema.Struct({
    botId: TrimmedNonEmptyString,
    name: Schema.optional(TrimmedNonEmptyString),
    title: Schema.optional(Schema.String),
    duties: Schema.optional(Schema.String),
    description: Schema.optional(Schema.String),
    avatarSeed: Schema.optional(TrimmedNonEmptyString),
    avatarHue: Schema.optional(Schema.NullOr(Schema.Int)),
    model: Schema.optional(TrimmedNonEmptyString),
    access: Schema.optional(Schema.Literals(["workspace", "full"])),
    computerUse: Schema.optional(Schema.Boolean),
    notifications: Schema.optional(Schema.Boolean),
    addFolders: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
    removeFolders: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
  }),
  success: Schema.Unknown,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Update bot profile")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenUnlessOpenBotBot);

const DeleteBotTool = Tool.make("delete_bot", {
  description: "Remove another OpenBot bot (cannot delete yourself).",
  parameters: Schema.Struct({
    botId: TrimmedNonEmptyString,
  }),
  success: Schema.Struct({ deleted: Schema.Boolean, botId: Schema.String }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Delete bot")
  .annotate(Tool.Destructive, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenUnlessOpenBotBot);

const InterruptBotTool = Tool.make("interrupt_bot", {
  description: "Cancel queued work and interrupt active runs for a bot.",
  parameters: Schema.Struct({
    botId: TrimmedNonEmptyString,
  }),
  success: Schema.Struct({
    interrupted: Schema.Boolean,
    botId: Schema.String,
    stoppedDeliveries: Schema.Number,
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Interrupt bot")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenUnlessOpenBotBot);

const SidebarLayoutTool = Tool.make("sidebar_layout", {
  description: "Read the OpenBot sidebar layout or pin/unpin a bot, channel, or folder.",
  parameters: Schema.Struct({
    action: Schema.Literals(["get", "pin", "unpin"]),
    kind: Schema.optional(Schema.Literals(["bot", "channel", "folder"])),
    targetId: Schema.optional(TrimmedNonEmptyString),
  }),
  success: Schema.Unknown,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Manage sidebar layout")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenUnlessOpenBotBot);

const CommitCoAuthorTool = Tool.make("commit_co_author", {
  description:
    "Read or toggle the host-wide git Co-Authored-By trailer setting (pass `enabled` to switch it with owner approval).",
  parameters: Schema.Struct({
    enabled: Schema.optional(Schema.Boolean),
    botId: Schema.optional(TrimmedNonEmptyString),
  }),
  success: Schema.Struct({
    status: Schema.optional(Schema.Literals(["unchanged", "changed"])),
    enabled: Schema.Boolean,
    botId: Schema.String,
    name: Schema.String,
    trailer: Schema.String,
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Manage git co-author setting")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenUnlessOpenBotBot);

const BackgroundProcessStartTool = Tool.make("background_process_start", {
  description: "Start a supervised background process managed by OpenBot Extensions.",
  parameters: Schema.Struct({
    name: TrimmedNonEmptyString,
    command: TrimmedNonEmptyString,
    args: Schema.optional(Schema.Array(Schema.String)),
    cwd: Schema.optional(TrimmedNonEmptyString),
  }),
  success: Schema.Unknown,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Start background process")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const BackgroundProcessStopTool = Tool.make("background_process_stop", {
  description: "Stop a running OpenBot background process by processId.",
  parameters: Schema.Struct({
    processId: TrimmedNonEmptyString,
  }),
  success: Schema.Unknown,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Stop background process")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const BackgroundProcessListTool = Tool.make("background_process_list", {
  description: "List managed OpenBot background processes and their statuses.",
  parameters: NoUpdateInput,
  success: Schema.Unknown,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "List background processes")
  .annotate(Tool.Readonly, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const BackgroundProcessLogsTool = Tool.make("background_process_logs", {
  description: "Read recent stdout/stderr log lines from an OpenBot background process.",
  parameters: Schema.Struct({
    processId: TrimmedNonEmptyString,
    tail: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 500 }))),
  }),
  success: Schema.Struct({
    id: Schema.String,
    status: Schema.String,
    logs: Schema.Array(Schema.String),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Read background process logs")
  .annotate(Tool.Readonly, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const HostedSitePublishTool = Tool.make("hosted_site_publish", {
  description:
    "Publish static files (inline or from a workspace sourcePath) to an OpenBot hosted site.",
  parameters: Schema.Struct({
    slug: TrimmedNonEmptyString,
    title: TrimmedNonEmptyString,
    description: Schema.optional(Schema.String),
    visibility: Schema.optional(Schema.Literals(["public", "org", "private"])),
    sourcePath: Schema.optional(TrimmedNonEmptyString),
    spaFallback: Schema.optional(Schema.Boolean),
    files: Schema.optional(
      Schema.Array(
        Schema.Struct({
          path: TrimmedNonEmptyString,
          content: Schema.String,
          contentType: Schema.optional(Schema.String),
        }),
      ).check(Schema.isMinLength(1)),
    ),
  }),
  success: Schema.Unknown,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Publish hosted site")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const HostedSiteListTool = Tool.make("hosted_site_list", {
  description:
    "List published OpenBot hosted sites with their slugs, titles, URLs, visibility, and file counts.",
  parameters: Schema.Struct({
    botId: Schema.optional(TrimmedNonEmptyString),
  }),
  success: Schema.Unknown,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "List hosted sites")
  .annotate(Tool.Readonly, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const HostedSiteReplaceTool = Tool.make("hosted_site_replace", {
  description:
    "Replace files (inline or from a workspace sourcePath) of an existing OpenBot hosted site by slug.",
  parameters: Schema.Struct({
    slug: TrimmedNonEmptyString,
    title: Schema.optional(TrimmedNonEmptyString),
    description: Schema.optional(Schema.String),
    visibility: Schema.optional(Schema.Literals(["public", "org", "private"])),
    sourcePath: Schema.optional(TrimmedNonEmptyString),
    spaFallback: Schema.optional(Schema.Boolean),
    files: Schema.optional(
      Schema.Array(
        Schema.Struct({
          path: TrimmedNonEmptyString,
          content: Schema.String,
          contentType: Schema.optional(Schema.String),
        }),
      ).check(Schema.isMinLength(1)),
    ),
  }),
  success: Schema.Unknown,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Replace hosted site")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const HostedSiteDeleteTool = Tool.make("hosted_site_delete", {
  description: "Delete a published OpenBot hosted site by its URL slug.",
  parameters: Schema.Struct({
    slug: TrimmedNonEmptyString,
  }),
  success: Schema.Struct({
    deleted: Schema.Boolean,
    slug: Schema.String,
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Delete hosted site")
  .annotate(Tool.Destructive, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const PluginCatalogListTool = Tool.make("plugin_catalog_list", {
  description: "List installed and catalog OpenBot plugins.",
  parameters: NoUpdateInput,
  success: Schema.Unknown,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "List plugin catalog")
  .annotate(Tool.Readonly, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const PluginInstallTool = Tool.make("plugin_install", {
  description: "Install or update an OpenBot plugin by slug and name.",
  parameters: Schema.Struct({
    slug: TrimmedNonEmptyString,
    name: TrimmedNonEmptyString,
    description: Schema.optional(Schema.String),
    version: Schema.optional(Schema.String),
    category: Schema.optional(Schema.String),
    manifestJson: Schema.optional(Schema.String),
  }),
  success: Schema.Unknown,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Install plugin")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const NearWalletStatusTool = Tool.make("near_wallet_status", {
  description: "Read the connected NEAR Wallet status, balance, and pending signing requests.",
  parameters: NoUpdateInput,
  success: Schema.Unknown,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Read NEAR wallet status")
  .annotate(Tool.Readonly, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const NearWalletRequestSignTool = Tool.make("near_wallet_request_sign", {
  description: "Queue a NEAR Wallet message sign, transfer, or function call for user approval.",
  parameters: Schema.Struct({
    kind: Schema.Literals(["signMessage", "transfer", "functionCall"]),
    reason: TrimmedNonEmptyString.check(Schema.isMaxLength(500)),
    receiverId: Schema.optional(TrimmedNonEmptyString),
    amountNear: Schema.optional(TrimmedNonEmptyString),
    methodName: Schema.optional(TrimmedNonEmptyString),
  }),
  success: Schema.Unknown,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Request NEAR wallet signature")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const BrowserProfileTool = Tool.make("browser_profile", {
  description:
    'Manage browser profiles: list profiles, get or set the active profile ("shared", "own", or named profile; supports batch agentIds 1-100 with unchanged fast-path), or delete a custom profile.',
  parameters: Schema.Struct({
    action: Schema.Literals(["list", "get", "set", "delete"]),
    profile: Schema.optional(Schema.Literals(["shared", "own", "named"])),
    profileName: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(80))),
    botId: Schema.optional(TrimmedNonEmptyString),
    agentIds: Schema.optional(
      Schema.Array(TrimmedNonEmptyString).check(Schema.isMinLength(1), Schema.isMaxLength(100)),
    ),
  }),
  success: Schema.Unknown,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Manage browser profiles")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const LibraryFoldersTool = Tool.make("library_folders", {
  description:
    "Manage OpenBot virtual Library folders (never host disk paths): list, create/add, rename, move, delete/remove, place files, or list_files.",
  parameters: Schema.Struct({
    action: Schema.Literals([
      "list",
      "create",
      "add",
      "rename",
      "move",
      "delete",
      "remove",
      "place",
      "list_files",
    ]),
    name: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(120))),
    folderId: Schema.optional(TrimmedNonEmptyString),
    parentId: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
    fileIds: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
    path: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(1024))),
    subpath: Schema.optional(Schema.String.check(Schema.isMaxLength(1024))),
    limit: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 200 }))),
  }),
  success: Schema.Unknown,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Manage virtual library folders")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const ReadImageTool = Tool.make("openbot_read_image", {
  description:
    "Read a local PNG, JPEG, or WebP image file safely, validating its size and magic bytes, and return its dimensions, MIME type, and base64 image block.",
  parameters: Schema.Struct({
    path: TrimmedNonEmptyString.check(Schema.isMaxLength(2048)),
    includeBase64: Schema.optional(Schema.Boolean),
  }),
  success: Schema.Struct({
    path: Schema.String,
    mimeType: Schema.Literals(["image/png", "image/jpeg", "image/webp"]),
    sizeBytes: Schema.Int,
    width: Schema.NullOr(Schema.Int),
    height: Schema.NullOr(Schema.Int),
    image: Schema.optional(
      Schema.Struct({
        type: Schema.Literal("image"),
        mimeType: Schema.Literals(["image/png", "image/jpeg", "image/webp"]),
        data: Schema.String,
      }),
    ),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Read local image")
  .annotate(Tool.Readonly, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const DashboardPageTool = sharedBotTool(
  DASHBOARD_PAGE_TOOL_NAME,
  DASHBOARD_PAGE_TOOL_DESCRIPTION,
  zodInputSchema(dashboardPageToolSchema),
  "Dashboard pages",
);

const HomeScreenWidgetTool = sharedBotTool(
  "openbot_home_screen_widget",
  CUSTOM_WIDGET_TOOL_DESCRIPTION,
  zodInputSchema(customWidgetToolSchema),
  "OpenBot Home Screen widget",
);

const ClientComputerListTool = Tool.make("openbot_client_computer_list", {
  description:
    "List shared client computers connected to this server and any active remote Computer Use sessions.",
  parameters: Schema.Struct({
    memberId: Schema.optional(TrimmedNonEmptyString),
  }),
  success: Schema.Unknown,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "List shared client computers")
  .annotate(Tool.Readonly, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const ClientComputerActionTool = Tool.make("openbot_client_computer_action", {
  description:
    "Run a command, read/write files, list directories, open targets, capture a screenshot, rename a machine, use Computer Use tools, disconnect a device, or stop a session on a shared client computer.",
  parameters: Schema.Struct({
    action: Schema.Literals([
      "run",
      "read_file",
      "write_file",
      "list_directory",
      "open",
      "screenshot",
      "rename",
      "computer_tools",
      "computer_use",
      "disconnect_device",
      "stop_session",
    ]),
    computerId: Schema.optional(TrimmedNonEmptyString),
    memberId: Schema.optional(TrimmedNonEmptyString),
    command: Schema.optional(TrimmedNonEmptyString),
    cwd: Schema.optional(Schema.NullOr(Schema.String)),
    timeoutMs: Schema.optional(
      Schema.Int.check(Schema.isBetween({ minimum: 1000, maximum: 600_000 })),
    ),
    path: Schema.optional(TrimmedNonEmptyString),
    text: Schema.optional(Schema.String),
    append: Schema.optional(Schema.Boolean),
    target: Schema.optional(TrimmedNonEmptyString),
    name: Schema.optional(TrimmedNonEmptyString),
    tool: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
    arguments: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
    sessionId: Schema.optional(TrimmedNonEmptyString),
    tapId: Schema.optional(TrimmedNonEmptyString),
    serverId: Schema.optional(TrimmedNonEmptyString),
  }),
  success: Schema.Unknown,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Run client computer action")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const ApiReferenceTool = Tool.make("openbot_api_reference", {
  description:
    "Look up exact TypeScript/API declaration excerpts for supported SDK versions (openai, stripe, @anthropic-ai/sdk, @slack/web-api, @octokit/rest, @supabase/supabase-js, discord.js, zod, viem, ethers, or Telegram Bot API) when API reference lookup is enabled.",
  parameters: Schema.Struct({
    query: TrimmedNonEmptyString.check(Schema.isMaxLength(16_000)),
    package: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(128))),
    version: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(64))),
  }),
  success: Schema.Struct({
    enabled: Schema.Boolean,
    found: Schema.Boolean,
    url: Schema.NullOr(Schema.String),
    text: Schema.NullOr(Schema.String),
    block: Schema.NullOr(Schema.String),
    note: Schema.optional(Schema.String),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Look up API reference")
  .annotate(Tool.Readonly, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const OpenBotBotToolkit = Toolkit.make(
  openBotTool("list_routines").annotate(Tool.Readonly, true),
  openBotTool("list_api_keys").annotate(Tool.Readonly, true),
  openBotTool("save_api_key"),
  openBotTool("remove_api_key"),
  openBotTool("list_vault_items").annotate(Tool.Readonly, true),
  openBotTool("save_vault_item"),
  openBotTool("delete_vault_item"),
  openBotTool("crm_find").annotate(Tool.Readonly, true),
  openBotTool("crm_customer").annotate(Tool.Readonly, true),
  openBotTool("crm_payments").annotate(Tool.Readonly, true),
  openBotTool("crm_propose"),
  openBotTool("create_webhook_routine"),
  openBotTool("update_webhook_routine"),
  openBotTool("create_routine"),
  openBotTool("update_routine"),
  openBotTool("test_routine"),
  openBotTool("delete_routine"),
  openBotTool("await_event"),
  openBotTool("list_waits").annotate(Tool.Readonly, true),
  openBotTool("close_wait"),
  openBotTool("list_workflows").annotate(Tool.Readonly, true),
  openBotTool("read_workflow").annotate(Tool.Readonly, true),
  openBotTool("read_workflow_runs").annotate(Tool.Readonly, true),
  openBotTool("edit_workflow"),
  openBotTool("delete_workflow"),
  openBotTool("run_workflow"),
  openBotTool("workflow_answer"),
  openBotTool("list_routine_flows").annotate(Tool.Readonly, true),
  openBotTool("connect_routine_agents"),
  openBotTool("disconnect_routine_agents"),
  openBotTool("list_tables").annotate(Tool.Readonly, true),
  openBotTool("query_data").annotate(Tool.Readonly, true),
  openBotTool("execute_data"),
  openBotTool("delete_table"),
  botTool("dashboard", DASHBOARD_TOOL).annotate(
    McpSchema.EnabledWhen,
    McpInvocationContext.hiddenFromOutsideClients,
  ),
  skillTool("create_skill", Schema.Struct({ sourcePath })),
  skillTool("revise_skill", Schema.Struct({ sourcePath, skillId, expectedRevision: revision })),
  skillTool("list_local_skills", NoUpdateInput),
  skillTool("read_local_skill", Schema.Struct({ skillId, revision: Schema.optional(revision) })),
  skillTool("install_local_skill", Schema.Struct({ skillId, revision, agentId })),
  skillTool("uninstall_skill", Schema.Struct({ skillId, agentId })),
  skillTool("set_skill_enabled", Schema.Struct({ skillId, agentId, enabled: Schema.Boolean })),
  ListAgentsTool,
  PinMessageTool,
  ReactToUserMessageTool,
  SendMessageTool,
  ListChannelsTool,
  SendToChannelTool,
  CreateChannelTool,
  UpdateChannelTool,
  CreateAgentTool,
  RememberTool,
  ForgetMemoryTool,
  SearchMemoriesTool,
  ListMemoriesTool,
  SetMemoryInclusionTool,
  ListExternalConnectionsTool,
  SendExternalMessageTool,
  MessagingHistoryTool,
  MessagingListPlacesTool,
  MessagingRememberTool,
  MessagingForgetMemoryTool,
  MessagingPostTool,
  MessagingChangePostTool,
  SendFeedbackTool,
  WithdrawFeedbackTool,
  ListLoginsTool,
  EmailListTool,
  EmailReadTool,
  EmailSendTool,
  emailTool("email_mailboxes"),
  emailTool("email_find"),
  emailTool("email_read"),
  emailTool("email_update"),
  emailTool("email_organize"),
  emailTool("email_templates"),
  emailTool("email_send"),
  DashboardPageTool,
  HomeScreenWidgetTool,
  ClientComputerListTool,
  ClientComputerActionTool,
  ApiReferenceTool,
  VaultLookupLoginTool,
  SubmitSecretTool,
  FillCardTool,
  RequestApiKeyTool,
  RequestVaultItemTool,
  ScreenCaptureTool,
  DesktopWindowsTool,
  DesktopActionTool,
  ComputerMouseClickTool,
  ComputerMouseMoveTool,
  ComputerMouseDragTool,
  ComputerMouseScrollTool,
  ComputerSetTargetAppTool,
  ComputerKeepAwakeTool,
  ComputerIdleTimeTool,
  ComputerWindowStateTool,
  ComputerInvokeMenuTool,
  ComputerSetValueTool,
  ComputerSetWindowFrameTool,
  MacAutomationTool,
  HistorySearchTool,
  HistoryReadTool,
  ListMcpServersTool,
  SaveMcpServerTool,
  SetMcpServerEnabledTool,
  RemoveMcpServerTool,
  AgentFoldersTool,
  UpdateBotProfileTool,
  DeleteBotTool,
  InterruptBotTool,
  SidebarLayoutTool,
  CommitCoAuthorTool,
  BackgroundProcessStartTool,
  BackgroundProcessStopTool,
  BackgroundProcessListTool,
  BackgroundProcessLogsTool,
  HostedSitePublishTool,
  HostedSiteListTool,
  HostedSiteReplaceTool,
  HostedSiteDeleteTool,
  PluginCatalogListTool,
  PluginInstallTool,
  NearWalletStatusTool,
  NearWalletRequestSignTool,
  BrowserProfileTool,
  LibraryFoldersTool,
  ReadImageTool,
  ...OPENBOT_EXTRA_TOOLS,
  ...OPENBOT_WAVE2_TOOLS,
  ...OPENBOT_V92_TOOLS,
);
