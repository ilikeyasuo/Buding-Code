import { OrchestratorMcpFailure } from "@t3tools/contracts";
import { CHANNEL_TOOL_SCHEMAS } from "@t3tools/openbot-vendor";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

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
