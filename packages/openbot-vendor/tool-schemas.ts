// T3 adapter code, not vendored: OpenBot's channel tools as MCP JSON Schemas, validated the way
// OpenBot's own MCP server validates them (strict objects, so no argument can name a channel).
import { z } from "zod";
import {
  AWAIT_EVENT_TOOL,
  CLOSE_WAIT_TOOL,
  LIST_WAITS_TOOL,
  awaitEventToolSchema,
  closeWaitToolSchema,
  listWaitsToolSchema,
} from "./src/backend/agent-waits/agent-waits";
import { routineToolDefinitions } from "./routine-tools";
import { ROUTINE_FLOW_TOOL_DEFINITIONS } from "./src/backend/routine-flows/routine-flow-tools";
import {
  WORKFLOW_TOOL_DEFINITIONS,
  WORKFLOW_ANSWER_TOOL_DEFINITION,
} from "./src/backend/workflows/workflow-tools";
import { DATA_TOOL_DEFINITIONS } from "./src/backend/agent/data-tools";
import { dashboardToolSchema } from "./src/backend/agent/dashboard-tools";
import { CHANNEL_TOOL_DEFINITIONS } from "./src/backend/channel-tools";
import { CRM_TOOL_DEFINITIONS } from "./src/backend/agent/crm-tool";
import {
  API_KEY_NAME_PATTERN,
  VAULT_API_KEY_LIMIT,
  VAULT_NOTES_LIMIT,
  VAULT_PASSWORD_LIMIT,
  VAULT_TEXT_LIMIT,
} from "./packages/contracts/src/ipc-vault";
import { TWO_STEP_KEY_LIMIT } from "./packages/contracts/src/two-step-code";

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

const { $schema: _dashboardDialect, ...dashboardInput } = z.toJSONSchema(dashboardToolSchema, {
  io: "input",
});
export const DASHBOARD_TOOL: ChannelToolSchema = {
  name: "dashboard",
  description:
    "Keep cards on the user's Dashboard, a 4-column grid in its own tab. list gives the cardId, title, content and size of each card; with cardId, also its chart lines. add needs title and one of chart (the lines inside a ```chart block), number (optional caption) or text; give request, the user's words that the card answers. update changes title, request or content; move puts cardId before before, or last; resize sets cols and rows (1 to 4); remove deletes cardId. A size that does not fit the chart is refused with the nearest size that fits. refresh {command, everySeconds} keeps a card current with no model turn: OpenBot runs the shell command in your workspace at once and every everySeconds (10 to 86400), and puts its output in the card: chart lines, a number with an optional caption on line 2, or text. Use it for CPU use or an API call with curl and jq; use a routine for data that needs your judgment. refresh null stops it. Add or remove a card only when the user asks.",
  inputSchema: dashboardInput,
};

const botTools = [
  ...DATA_TOOL_DEFINITIONS,
  ...WORKFLOW_TOOL_DEFINITIONS,
  WORKFLOW_ANSWER_TOOL_DEFINITION,
  ...ROUTINE_FLOW_TOOL_DEFINITIONS,
  {
    name: "list_api_keys",
    description:
      'List the API keys you can use, from request_api_key or the Vault ("source":"vault"): the name and the file path of each. Values are never shown.',
    shape: {},
  },
  {
    name: "save_api_key",
    description: [
      "Save a key, token or password that you have, such as one the user pasted, in the OpenBot Vault for every agent; list_api_keys gives its path.",
      "It replaces a Vault key with this name and deletes your own key with this name.",
      'Returns {"status":"added"|"updated","name","path"}, never the key. Do not repeat the key. Only for a request of a person in your OpenBot chat.',
    ].join(" "),
    shape: {
      name: z
        .string()
        .trim()
        .regex(API_KEY_NAME_PATTERN)
        .describe("Environment-variable style name, such as OPENAI_API_KEY."),
      key: z.string().trim().min(1).max(VAULT_API_KEY_LIMIT).describe("The value, as you got it."),
      notes: z
        .string()
        .max(VAULT_NOTES_LIMIT)
        .optional()
        .describe("What the key is for. Never a secret. Omit it to keep the saved notes."),
    },
  },
  {
    name: "remove_api_key",
    description:
      "Delete one API key that the user saved for you. Use it only when the user asks, or when the user replaced the key with a new one in another way.",
    shape: {
      name: z.string().trim().regex(API_KEY_NAME_PATTERN),
    },
  },
  {
    name: "list_vault_items",
    description:
      "List what the user saved in the OpenBot Vault, not a password manager. A login shows id, website, username and hasTwoStepKey; its secrets and notes are never returned. A card shows id, label, nameOnCard, brand, last4, expiry and hasSecurityCode; its number and security code are never returned. A contact shows every field. addedBy, when present, names the agent that added the item.",
    shape: {},
  },
  {
    name: "save_vault_item",
    description:
      "Add contact info or a login to the OpenBot Vault, or change a saved item. Without id, the item is new; a login needs website, username and password, and a saved login for that site and username gets it. With an id from list_vault_items, a login changes its username, password and twoStepKey, and a card only fields that are not secret. An omitted field keeps its value. Returns status, id, kind and name. Do not repeat a secret.",
    shape: {
      kind: z.enum(["contact", "login", "card"]),
      id: z
        .string()
        .min(1)
        .max(64)
        .optional()
        .describe("The item to change. Omit it to add a contact or a login."),
      label: z
        .string()
        .max(VAULT_TEXT_LIMIT)
        .optional()
        .describe("Contact or card: a short name, such as Home or Work card."),
      fullName: z.string().max(VAULT_TEXT_LIMIT).optional(),
      address: z.string().max(VAULT_TEXT_LIMIT).optional(),
      address2: z.string().max(VAULT_TEXT_LIMIT).optional(),
      city: z.string().max(VAULT_TEXT_LIMIT).optional(),
      region: z.string().max(VAULT_TEXT_LIMIT).optional(),
      postalCode: z.string().max(VAULT_TEXT_LIMIT).optional(),
      country: z.string().max(VAULT_TEXT_LIMIT).optional(),
      phone: z.string().max(VAULT_TEXT_LIMIT).optional(),
      email: z.string().max(VAULT_TEXT_LIMIT).optional(),
      website: z.string().max(VAULT_TEXT_LIMIT).optional().describe("New login: the website URL."),
      username: z
        .string()
        .max(VAULT_TEXT_LIMIT)
        .optional()
        .describe("Login: the username or email."),
      password: z.string().max(VAULT_PASSWORD_LIMIT).optional().describe("Login: the password."),
      twoStepKey: z
        .string()
        .max(TWO_STEP_KEY_LIMIT)
        .optional()
        .describe("Login: the authenticator setup key or otpauth:// link. Empty removes it."),
      nameOnCard: z
        .string()
        .max(VAULT_TEXT_LIMIT)
        .optional()
        .describe("Card: the name on the card."),
      expMonth: z.number().int().min(1).max(12).optional().describe("Card: the expiry month."),
      expYear: z
        .number()
        .int()
        .min(2000)
        .max(2099)
        .optional()
        .describe("Card: the four-digit expiry year."),
      billingContactId: z.string().min(1).max(64).nullable().optional(),
    },
  },
  {
    name: "delete_vault_item",
    description:
      "Delete a login, card or contact from the OpenBot Vault by its id from list_vault_items. A card that uses a deleted contact for billing keeps no billing address. This cannot be undone: ask first unless you added the item or the user asked for the delete.",
    shape: { id: z.string().min(1).max(64) },
  },
  ...CRM_TOOL_DEFINITIONS,
  ...routineToolDefinitions,
  {
    name: AWAIT_EVENT_TOOL,
    description:
      "Open a wait when the current request waits for something outside this turn that takes over about 15 minutes, such as a long build or a later check. OpenBot shows the wait to the user until you close it. The next run of one of your routines wakes the wait, or a local script event that names its waitId. The run that wakes it repeats the request and your note. Give routineId to let only that routine wake it. Then tell the user what you wait for and end your turn.",
    shape: awaitEventToolSchema.shape,
  },
  {
    name: CLOSE_WAIT_TOOL,
    description:
      "Close an open wait when its request is done, or when it can no longer be done. Leave it open to wait for the next run again. Give agentId to close a finished wait of another local agent.",
    shape: closeWaitToolSchema.shape,
  },
  {
    name: LIST_WAITS_TOOL,
    description:
      "List your open waits, or another local agent's when you give agentId: waitId, note, openedAt, routineId (null: any of its routines wakes it), and wokenAt. Use it to find and close waits whose request is done. Read-only.",
    shape: listWaitsToolSchema.shape,
  },
];
export function botToolSchema(name: string): ChannelToolSchema {
  const tool = botTools.find((tool) => tool.name == name);
  if (!tool) throw new Error("Unknown OpenBot tool: " + name);
  const { $schema: _dialect, ...inputSchema } = z.toJSONSchema(z.strictObject(tool.shape), {
    io: "input",
  });
  return { name, description: tool.description, inputSchema };
}
