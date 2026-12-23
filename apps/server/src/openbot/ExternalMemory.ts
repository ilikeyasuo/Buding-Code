import { redactSecrets } from "@t3tools/openbot-vendor";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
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

export interface ExternalMemoryServerState {
  readonly enabled: boolean;
  readonly url: string;
  readonly headers?: ReadonlyArray<{
    readonly key?: string | undefined;
    readonly name?: string | undefined;
    readonly value: string;
  }>;
  readonly signedIn?: boolean | undefined;
}

export const EXTERNAL_MEMORY_APP_NAMES: Readonly<Record<ExternalMemoryApp, string>> = {
  hindsight: "Hindsight",
  mem0: "Mem0",
};

const AGENT_MEMORY_APP_URLS: Readonly<Record<ExternalMemoryApp, string>> = {
  hindsight: "https://api.hindsight.vectorize.io/mcp/",
  mem0: "https://api.mem0.ai/v1/mcp/",
};

const withoutAccountFragment = (raw: string): string => {
  const hashIndex = raw.indexOf("#");
  return hashIndex >= 0 ? raw.slice(0, hashIndex) : raw;
};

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

/** Matches upstream `hindsightSingleBankUrl` (`/(?:^|\/)mcp\/[^/]+\/?$/iu`). */
export function hindsightSingleBankUrl(url: string): boolean {
  const parsed = URL.parse(withoutAccountFragment(url).trim());
  return parsed !== null && /(?:^|\/)mcp\/[^/]+\/?$/iu.test(parsed.pathname);
}

function hasAuthorizationHeader(headers: ExternalMemoryServerState["headers"]): boolean {
  return (headers ?? []).some((header) => {
    const headerName = (header.key ?? header.name ?? "").trim().toLowerCase();
    return headerName === "authorization" && header.value.trim().length > 0;
  });
}

/** Matches upstream `agentMemoryAppRequiresSignIn` for Hindsight/Mem0 MCP servers. */
export function externalMemoryRequiresSignIn(
  app: ExternalMemoryApp,
  server: Pick<ExternalMemoryServerState, "url" | "headers">,
): boolean {
  if (app !== "hindsight") return !hasAuthorizationHeader(server.headers);
  const base = withoutAccountFragment(server.url).trim();
  const isCustomUrl =
    base.length > 0 && base !== AGENT_MEMORY_APP_URLS[app] && isValidLocalHindsightUrl(base);
  if (isCustomUrl) return false;
  if (hasAuthorizationHeader(server.headers)) return false;
  return true;
}

const EXTERNAL_MEMORY_TEXT_LIMIT = 4_000;
const EXTERNAL_MEMORY_RESULT_LIMIT = 16_000;
const EXTERNAL_MEMORY_SUPPORTED_TOOLS: ReadonlySet<string> = new Set([
  "remember",
  "search_memories",
]);

function agentMemoryAppAccountId(agentId: string): string {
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
      readonly remember: (
        text: string,
        scope: string,
        singleBank: boolean,
      ) => ExternalMemoryMcpCall;
      readonly search: (
        query: string,
        limit: number,
        scope: string,
        singleBank: boolean,
      ) => ExternalMemoryMcpCall;
    }
  >
> = {
  hindsight: {
    remember: (text, scope, singleBank) => ({
      tool: "retain",
      arguments: singleBank ? { content: text } : { bank_id: scope, content: text },
    }),
    search: (query, _limit, scope, singleBank) => ({
      tool: "recall",
      arguments: singleBank ? { query } : { bank_id: scope, query },
    }),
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
  readonly signal?: AbortSignal | undefined;
}) => Effect.Effect<{ readonly result: unknown } | { readonly error: string }>;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const decodeJsonOption = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));

const SSE_EVENT_SPLIT = /\r\n\r\n|\n\n|\r\r/u;

function extractSsePayloads(bodyText: string): string[] {
  const payloads: string[] = [];
  for (const rawEvent of bodyText.split(SSE_EVENT_SPLIT)) {
    const dataLines = rawEvent
      .split(/\r\n|\n|\r/u)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice("data:".length).replace(/^ /u, ""));
    if (dataLines.length > 0) {
      const joined = dataLines.join("\n").trim();
      if (joined.length > 0 && joined !== "[DONE]") {
        payloads.push(joined);
      }
    }
  }
  return payloads;
}

/**
 * Parses either a plain JSON or `text/event-stream` StreamableHTTP MCP response into a JSON-RPC
 * response record, selecting the response matching `expectedId` (or carrying `result`/`error`).
 */
export function parseMcpHttpResponse(
  bodyText: string,
  contentType: string | null | undefined,
  expectedId?: string | number,
):
  | { readonly ok: true; readonly value: Record<string, unknown> }
  | { readonly ok: false; readonly error: string } {
  const trimmed = bodyText.trim();
  const isEventStream =
    contentType?.toLowerCase().includes("text/event-stream") === true ||
    (!trimmed.startsWith("{") && !trimmed.startsWith("[") && /(?:^|\r|\n)data:/u.test(trimmed));

  if (isEventStream) {
    const payloads = extractSsePayloads(bodyText);
    let fallbackRecord: Record<string, unknown> | null = null;
    for (const payload of payloads) {
      const parsedOpt = decodeJsonOption(payload);
      if (Option.isNone(parsedOpt) || !isRecord(parsedOpt.value)) continue;
      const candidate = parsedOpt.value;
      const isNotification =
        "method" in candidate && !("result" in candidate) && !("error" in candidate);
      if (isNotification) continue;
      if (
        expectedId !== undefined &&
        candidate.id === expectedId &&
        ("result" in candidate || "error" in candidate)
      ) {
        return { ok: true, value: candidate };
      }
      if ("result" in candidate || "error" in candidate) {
        fallbackRecord = candidate;
      } else if (fallbackRecord === null) {
        fallbackRecord = candidate;
      }
    }
    if (fallbackRecord !== null) {
      return { ok: true, value: fallbackRecord };
    }
    return {
      ok: false,
      error: "Invalid SSE response from external memory server: no JSON-RPC payload found.",
    };
  }

  const parsedOpt = decodeJsonOption(trimmed);
  if (Option.isNone(parsedOpt) || !isRecord(parsedOpt.value)) {
    return { ok: false, error: "Invalid JSON response from external memory server." };
  }
  return { ok: true, value: parsedOpt.value };
}

function extractMcpAnswerText(answer: unknown): string {
  const content = isRecord(answer) && Array.isArray(answer.content) ? answer.content : [];
  const texts = content.flatMap((item) =>
    isRecord(item) && typeof item.text === "string" ? [item.text] : [],
  );
  const raw = texts.length > 0 ? texts.join("\n") : encodeJson(answer ?? null);
  return raw.slice(0, EXTERNAL_MEMORY_RESULT_LIMIT);
}

function requestAborted(signal: AbortSignal | undefined): Effect.Effect<never> {
  return Effect.callback<never>((resume) => {
    const abort = () => resume(Effect.interrupt);
    if (signal?.aborted) abort();
    else signal?.addEventListener("abort", abort, { once: true });
    return Effect.sync(() => signal?.removeEventListener("abort", abort));
  });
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
  readonly server?: ExternalMemoryServerState | null | undefined;
  readonly signal?: AbortSignal | undefined;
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

  const overrideUrl =
    input.source.app === "hindsight" && input.source.localHindsightUrl?.trim()
      ? input.source.localHindsightUrl.trim()
      : undefined;
  const overrideApiKey =
    input.source.app === "hindsight" && input.source.apiKey?.trim()
      ? input.source.apiKey.trim()
      : undefined;

  if (!overrideUrl && input.server !== undefined) {
    const server = input.server;
    const requiresSignIn =
      !server || (!overrideApiKey && externalMemoryRequiresSignIn(input.source.app, server));
    const signedIn = server?.signedIn === true;
    if (!server || !server.enabled || (requiresSignIn && !signedIn)) {
      return {
        ok: false,
        text: requiresSignIn
          ? `${appName} memory is signed out. Sign in to ${appName} in Settings to use memory.`
          : `${appName} memory is currently unavailable. Check its MCP server settings.`,
      };
    }
  }

  const targetServerUrl = overrideUrl ?? input.server?.url ?? "";
  const singleBank =
    input.source.app === "hindsight" &&
    targetServerUrl.length > 0 &&
    hindsightSingleBankUrl(targetServerUrl);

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
    call = mapper.search(redact(redactSecrets(query)), limit, scope, singleBank);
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
    call = mapper.remember(
      redact(redactSecrets(text.slice(0, EXTERNAL_MEMORY_TEXT_LIMIT))),
      scope,
      singleBank,
    );
  }

  const invokeEffect = input.invoke({
    mcpServerId: input.source.mcpServerId,
    tool: call.tool,
    arguments: call.arguments,
    ...(overrideUrl ? { overrideUrl } : {}),
    ...(overrideApiKey ? { overrideApiKey } : {}),
    ...(input.signal ? { signal: input.signal } : {}),
  });
  const outcome = input.signal
    ? yield* invokeEffect.pipe(Effect.raceFirst(requestAborted(input.signal)))
    : yield* invokeEffect;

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
