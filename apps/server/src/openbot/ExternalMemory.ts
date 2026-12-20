import { OPENBOT_HINDSIGHT_LOCAL_DEFAULT_URL } from "@t3tools/contracts";
import { redactSecrets } from "@t3tools/openbot-vendor";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

export type ExternalMemoryApp = "hindsight" | "mem0";

export type AgentMemoryMode = "openbot" | "off" | ExternalMemoryApp;

export interface ExternalMemorySource {
  readonly app: ExternalMemoryApp;
  readonly mcpServerId: string;
  readonly localHindsightUrl?: string | null | undefined;
  readonly bankId?: string | null | undefined;
  readonly apiKey?: string | null | undefined;
}

export const EXTERNAL_MEMORY_APP_NAMES: Readonly<Record<ExternalMemoryApp, string>> = {
  hindsight: "Hindsight",
  mem0: "Mem0",
};

export const HINDSIGHT_LOCAL_DEFAULT_URL = OPENBOT_HINDSIGHT_LOCAL_DEFAULT_URL;

export function isValidLocalHindsightUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048) return false;
  for (let i = 0; i < trimmed.length; i += 1) {
    const code = trimmed.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return false;
  }
  const parsed = URL.parse(trimmed);
  return (
    parsed !== null &&
    (parsed.protocol === "http:" || parsed.protocol === "https:") &&
    parsed.hostname.length > 0 &&
    parsed.username === "" &&
    parsed.password === "" &&
    parsed.hash === ""
  );
}

const EXTERNAL_MEMORY_TEXT_LIMIT = 4_000;
const EXTERNAL_MEMORY_RESULT_LIMIT = 16_000;
const EXTERNAL_MEMORY_SUPPORTED_TOOLS: ReadonlySet<string> = new Set([
  "remember",
  "search_memories",
]);

export function agentMemoryAppAccountId(agentId: string): string {
  return `openbot-agent-${agentId}`;
}

export interface ExternalMemoryMcpCall {
  readonly tool: string;
  readonly arguments: Readonly<Record<string, unknown>>;
}

const EXTERNAL_MEMORY_TOOL_MAP: Readonly<
  Record<
    ExternalMemoryApp,
    {
      readonly remember: (text: string, scope: string) => ExternalMemoryMcpCall;
      readonly search: (query: string, limit: number, scope: string) => ExternalMemoryMcpCall;
    }
  >
> = {
  hindsight: {
    remember: (text, scope) => ({ tool: "retain", arguments: { bank_id: scope, content: text } }),
    search: (query, _limit, scope) => ({ tool: "recall", arguments: { bank_id: scope, query } }),
  },
  mem0: {
    remember: (text, scope) => ({ tool: "add_memory", arguments: { text, user_id: scope } }),
    search: (query, limit, scope) => ({
      tool: "search_memories",
      arguments: { query, limit, filters: { AND: [{ user_id: scope }] } },
    }),
  },
};

export interface ExternalMemoryCallResult {
  readonly ok: boolean;
  readonly text: string;
  readonly payload?: unknown;
}

export type ExternalMemoryMcpInvoker = (input: {
  readonly mcpServerId: string;
  readonly tool: string;
  readonly arguments: Readonly<Record<string, unknown>>;
  readonly overrideUrl?: string | undefined;
  readonly overrideApiKey?: string | undefined;
}) => Effect.Effect<{ readonly result: unknown } | { readonly error: string }>;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

function extractMcpAnswerText(answer: unknown): string {
  const content = isRecord(answer) && Array.isArray(answer.content) ? answer.content : [];
  const texts = content.flatMap((item) =>
    isRecord(item) && typeof item.text === "string" ? [item.text] : [],
  );
  const raw = texts.length > 0 ? texts.join("\n") : encodeJson(answer ?? null);
  return raw.slice(0, EXTERNAL_MEMORY_RESULT_LIMIT);
}

/**
 * Translates OpenBot memory tool invocations into Hindsight (cloud or local URL) or Mem0 MCP
 * calls with redaction, matching upstream `src/backend/agent/external-memory.ts`.
 */
export const handleExternalMemoryTool = Effect.fn("OpenBot.externalMemoryTool")(function* (input: {
  readonly tool: string;
  readonly arguments: unknown;
  readonly agentId: string;
  readonly source: ExternalMemorySource;
  readonly invoke: ExternalMemoryMcpInvoker;
  readonly redact?: (text: string) => string;
}): Effect.fn.Return<ExternalMemoryCallResult> {
  const redact = input.redact ?? redactSecrets;
  const appName = EXTERNAL_MEMORY_APP_NAMES[input.source.app];
  if (!EXTERNAL_MEMORY_SUPPORTED_TOOLS.has(input.tool)) {
    return {
      ok: false,
      text: `Your memory is in ${appName}. Only openbot.remember and openbot.search_memories work with it; manage single ${appName} memories in ${appName}.`,
    };
  }

  const scope =
    input.source.app === "hindsight" && input.source.bankId?.trim()
      ? input.source.bankId.trim()
      : agentMemoryAppAccountId(input.agentId);
  const mapper = EXTERNAL_MEMORY_TOOL_MAP[input.source.app];
  const args = isRecord(input.arguments) ? input.arguments : {};
  let call: ExternalMemoryMcpCall;

  if (input.tool === "search_memories") {
    const query = typeof args.query === "string" ? args.query.trim() : "";
    if (!query) {
      return { ok: false, text: "Search query must be a non-empty string." };
    }
    const rawLimit =
      typeof args.limit === "number" && Number.isInteger(args.limit) ? args.limit : 5;
    const limit = Math.min(50, Math.max(1, rawLimit));
    call = mapper.search(redact(redactSecrets(query)), limit, scope);
  } else {
    const text = typeof args.text === "string" ? args.text.trim() : "";
    if (!text) {
      return { ok: false, text: "Memory text must be a non-empty string." };
    }
    if (args.memoryId !== undefined) {
      return {
        ok: false,
        text: `Your memory is in ${appName}, so a memoryId does not work here. Save the corrected fact without memoryId.`,
      };
    }
    call = mapper.remember(redact(redactSecrets(text.slice(0, EXTERNAL_MEMORY_TEXT_LIMIT))), scope);
  }

  const overrideUrl =
    input.source.app === "hindsight" && input.source.localHindsightUrl?.trim()
      ? input.source.localHindsightUrl.trim()
      : undefined;
  const overrideApiKey =
    input.source.app === "hindsight" && input.source.apiKey?.trim()
      ? input.source.apiKey.trim()
      : undefined;

  const outcome = yield* input.invoke({
    mcpServerId: input.source.mcpServerId,
    tool: call.tool,
    arguments: call.arguments,
    ...(overrideUrl ? { overrideUrl } : {}),
    ...(overrideApiKey ? { overrideApiKey } : {}),
  });

  if ("error" in outcome) {
    return { ok: false, text: redact(redactSecrets(outcome.error)) };
  }

  const answerText = redact(redactSecrets(extractMcpAnswerText(outcome.result)));
  const failed = isRecord(outcome.result) && outcome.result.isError === true;
  if (failed) {
    return { ok: false, text: answerText };
  }

  const payload =
    input.tool === "remember"
      ? { status: "saved", savedIn: appName, result: answerText }
      : { source: appName, results: answerText };
  return {
    ok: true,
    text: encodeJson(payload),
    payload,
  };
});
