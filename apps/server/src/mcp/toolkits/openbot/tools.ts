import {
  OPENBOT_BOT_MEMORY_MAX_LENGTH,
  OpenBotBotMemoryInclusion,
  OrchestratorMcpFailure,
  RuntimeMode,
  TrimmedNonEmptyString,
} from "@t3tools/contracts";
import {
  CHANNEL_TOOL_SCHEMAS,
  DASHBOARD_TOOL,
  botToolSchema,
  INPUT_LIMITS,
  LOCAL_SKILL_TOOL_DEFINITIONS,
} from "@t3tools/openbot-vendor";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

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
      ? McpInvocationContext.hiddenUnlessOpenBotBot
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
});

export const MemoryMutation = Schema.Struct({
  status: Schema.Literals(["staged", "unchanged", "saved", "forgotten"]),
  memoryId: Schema.optional(Schema.NullOr(Schema.String)),
  inclusion: Schema.optional(OpenBotBotMemoryInclusion),
  site: Schema.optional(Schema.String),
  note: Schema.optional(Schema.String),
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

const ListAgentsTool = Tool.make("openbot_list_agents", {
  description: "List active OpenBot teammates and the agent ids to use for direct messages.",
  parameters: Schema.Struct({ query: Schema.optional(TrimmedNonEmptyString) }),
  success: Schema.Struct({
    agents: Schema.Array(
      Schema.Struct({ id: Schema.String, name: Schema.String, title: Schema.String }),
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
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenUnlessOpenBotBotDm);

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
}).annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenUnlessOpenBotBotDm);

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
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenUnlessOpenBotBot);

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
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenUnlessOpenBotBot);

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
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenUnlessOpenBotBot);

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
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenUnlessOpenBotBot);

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
}).annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenUnlessOpenBotBot);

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
  }).annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenUnlessOpenBotBot);
  return name == "list_local_skills" || name == "read_local_skill"
    ? tool.annotate(Tool.Readonly, true)
    : tool;
}

const openBotTool = <Name extends string>(name: Name) =>
  botTool(name, botToolSchema(name)).annotate(
    McpSchema.EnabledWhen,
    McpInvocationContext.hiddenUnlessOpenBotBot,
  );

const ListExternalConnectionsTool = Tool.make("openbot_list_external_connections", {
  description:
    "List connected external messaging platforms (Telegram, Discord, Slack, WhatsApp) so you can send updates to a connected channel or chat.",
  parameters: Schema.Struct({
    platform: Schema.optional(Schema.Literals(["telegram", "discord", "slack", "whatsapp"])),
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
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenUnlessOpenBotBot);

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
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenUnlessOpenBotBot);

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
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenUnlessOpenBotBot);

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
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenUnlessOpenBotBot);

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
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenUnlessOpenBotBot);

const VaultLookupLoginTool = Tool.make("vault_lookup_login", {
  description:
    "Look up authorized logins (across OpenBot Vault, Bitwarden, and 1Password) for a website origin (e.g. https://github.com). Pass loginId to fetch credentials for browser sign-in.",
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
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenUnlessOpenBotBot);

const VaultTwoStepCodeTool = Tool.make("vault_two_step_code", {
  description:
    "Generate a live 6-digit TOTP two-step verification code for an authorized loginId returned by vault_lookup_login.",
  parameters: Schema.Struct({
    loginId: TrimmedNonEmptyString,
    origin: TrimmedNonEmptyString.check(Schema.isMaxLength(2048)),
  }),
  success: Schema.Struct({ code: Schema.NullOr(Schema.String) }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Generate 2FA code")
  .annotate(Tool.Readonly, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenUnlessOpenBotBot);

const ScreenCaptureTool = Tool.make("openbot_screen_capture", {
  description:
    "Capture a screenshot of the host desktop when Computer Use and Screen Capture are enabled in Settings → Bots.",
  parameters: NoUpdateInput,
  success: Schema.Struct({
    path: Schema.String,
    mimeType: Schema.String,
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
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenUnlessOpenBotBot);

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
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenUnlessOpenBotBot);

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
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenUnlessOpenBotBot);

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
    McpInvocationContext.hiddenUnlessOpenBotBot,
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
  RememberTool,
  ForgetMemoryTool,
  SearchMemoriesTool,
  ListMemoriesTool,
  SetMemoryInclusionTool,
  ListExternalConnectionsTool,
  SendExternalMessageTool,
  EmailListTool,
  EmailReadTool,
  EmailSendTool,
  VaultLookupLoginTool,
  VaultTwoStepCodeTool,
  ScreenCaptureTool,
  DesktopWindowsTool,
  DesktopActionTool,
);
