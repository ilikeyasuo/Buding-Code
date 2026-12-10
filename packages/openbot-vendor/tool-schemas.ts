// T3 adapter code, not vendored: OpenBot's channel tools as MCP JSON Schemas, validated the way
// OpenBot's own MCP server validates them (strict objects, so no argument can name a channel).
import { z } from "zod";
import { CHANNEL_TOOL_DEFINITIONS } from "./src/backend/channel-tools";

export interface ChannelToolSchema {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
}

const strict = new Map(
  CHANNEL_TOOL_DEFINITIONS.map((definition) => [definition.name, z.strictObject(definition.shape)]),
);

export const CHANNEL_TOOL_SCHEMAS: readonly ChannelToolSchema[] = CHANNEL_TOOL_DEFINITIONS.map(
  (definition) => {
    const { $schema: _dialect, ...inputSchema } = z.toJSONSchema(strict.get(definition.name)!, {
      io: "input",
      unrepresentable: "any",
    });
    return { name: definition.name, description: definition.description, inputSchema };
  },
);

export type ChannelToolArguments =
  | { readonly ok: true; readonly args: Record<string, unknown> }
  | { readonly ok: false; readonly message: string };

export function parseChannelToolArguments(name: string, args: unknown): ChannelToolArguments {
  const schema = strict.get(name);
  if (!schema) return { ok: false, message: `${name} is not a channel tool.` };
  const parsed = schema.safeParse(args);
  return parsed.success
    ? { ok: true, args: parsed.data }
    : { ok: false, message: z.prettifyError(parsed.error) };
}
