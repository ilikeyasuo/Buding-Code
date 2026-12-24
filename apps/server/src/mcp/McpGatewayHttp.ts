// HTTP routes relay bytes verbatim and add the upstream token on the last hop.
// Claude command routes use the same session check before bridging JSON-RPC to stdio.
import { mcpServerVariableRecord } from "@t3tools/contracts/agentTools";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import { redactSecrets } from "@t3tools/openbot-vendor";
import { registerSecretValue } from "@t3tools/openbot-vendor/mcp-access";
import * as Context from "effect/Context";
import * as Schema from "effect/Schema";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import { parseBearerToken } from "../auth/EnvironmentAuth.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import { requestUrl } from "../requestUrl.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as McpClientOAuth from "./McpClientOAuth.ts";
import * as McpGateway from "./McpGateway.ts";
import * as McpSessionRegistry from "./McpSessionRegistry.ts";
import { gatewayStillAllows } from "./mcpGatewayPolicy.ts";
import * as McpSignInNotices from "./McpSignInNotices.ts";
import {
  ChannelViewer,
  LOCAL_ACCESS_SERVER_ID,
  LOCAL_CHANNEL_VIEWER,
  type OpenBotViewer,
} from "../openbot/AgentAccessStore.ts";
import type { BotMcpAccessMember } from "../openbot/BotMcpAccess.ts";
import { OpenBotChannels } from "../openbot/OpenBotChannels.ts";

/** Active viewer context recorded per thread by ProviderSessionManager for gateway MCP RBAC. */
const threadMcpViewers = new Map<ThreadId, OpenBotViewer>();

export const setThreadMcpViewer = (threadId: ThreadId, viewer: OpenBotViewer): void => {
  threadMcpViewers.set(threadId, viewer);
};

export const clearThreadMcpViewer = (threadId: ThreadId): void => {
  threadMcpViewers.delete(threadId);
};

const resolveGatewayMember = (
  channels: OpenBotChannels["Service"],
  viewer: OpenBotViewer,
): BotMcpAccessMember => {
  const levels = channels.agentAccess?.levels?.(LOCAL_ACCESS_SERVER_ID);
  const roleIds =
    levels && levels !== "closed"
      ? levels.roles.filter((role) => role.memberIds.includes(viewer.id)).map((role) => role.id)
      : [];
  return {
    id: viewer.id,
    admin: viewer.admin,
    roleIds,
  };
};

/** JSON-RPC requests are small; a body past this is not one an MCP client sends. */
const MAX_REQUEST_BYTES = 8 * 1024 * 1024;
const SESSION_HEADER = "mcp-session-id";
export const DISABLE_ELICITATION_HEADER = "x-t3-disable-elicitation";
const CLIENT_CAPABILITIES_META = "io.modelcontextprotocol/clientCapabilities";
const PROTOCOL_VERSION_META = "io.modelcontextprotocol/protocolVersion";
const CLIENT_INFO_META = "io.modelcontextprotocol/clientInfo";
const CALL_ITEM_ID_META = "claudecode/toolUseId";
const CALL_THREAD_ID_META = "threadId";
const MISSING_CAPABILITY_CODE = -32021;
const APPROVAL_REFUSAL_TEXTS = ["requires user confirmation", "CONFIRMATION_REQUIRED"];
const EVENT_END = /\r\n\r\n|\n\n|\r\r/u;
const JSON_REWRITE_LIMIT = 1024 * 1024;
const MAX_APPROVAL_BODY_BYTES = 2 * 1024 * 1024;

export const STATELESS_PROTOCOL_VERSION = "2026-07-28";
const MAX_APPROVAL_ROUNDS = 3;

export const MCP_APPROVAL_UNAVAILABLE_MESSAGE =
  "This MCP tool requires interactive user approval, which is not available in this session.";
const MCP_APPROVAL_NOBODY_ANSWERS_MESSAGE =
  "Nobody answered the MCP approval prompt, so the tool call was not run.";
export const MCP_APPROVAL_DECLINED_MESSAGE =
  "The user declined the MCP approval prompt for this tool call.";
const MCP_APPROVAL_CLOSED_MESSAGE =
  "The MCP approval prompt was closed before an answer was given.";
const MCP_SERVER_UNREACHABLE_MESSAGE = "The MCP server couldn't be reached.";

type JsonRpcId = string | number | null;

export interface ApprovalRefusalRewriter {
  readonly push: (chunk: string) => string;
  readonly end: () => string;
}

export interface McpToolCall {
  readonly id: JsonRpcId;
  readonly name: string;
  readonly arguments: Record<string, unknown>;
  readonly meta: Record<string, unknown>;
  readonly stateless: boolean;
}

export interface McpCallOrigin {
  readonly itemId: string | null;
  readonly threadId: string | null;
}

export interface McpApprovalForm {
  readonly key: string;
  readonly message: string;
  readonly requestedSchema: Record<string, unknown>;
}

export interface McpInputRequired {
  readonly forms: McpApprovalForm[];
  readonly requestState: string | null;
}

export type McpApprovalNeed =
  | { readonly kind: "input"; readonly input: McpInputRequired }
  | { readonly kind: "refused" };

export interface McpFormAnswer {
  readonly action: "accept" | "decline" | "cancel";
  readonly content: Record<string, unknown> | null;
}

export interface McpApprovalRequest {
  readonly threadId: ThreadId;
  readonly origin: McpCallOrigin;
  readonly serverName: string;
  readonly serverUrl: string;
  readonly tool: string;
  readonly message: string;
  readonly requestedSchema: Record<string, unknown>;
}

export class McpApprovalRelay extends Context.Service<
  McpApprovalRelay,
  {
    readonly approve: (request: McpApprovalRequest) => Effect.Effect<McpFormAnswer | null>;
  }
>()("t3/mcp/McpGatewayHttp/McpApprovalRelay") {}

const encodeUnknownJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

function googleServer(url: string): boolean {
  return URL.canParse(url) && new URL(url).hostname.endsWith(".googleapis.com");
}

const refusesForApproval = (content: unknown): boolean => {
  if (!Array.isArray(content)) return false;
  return content.some((part) => {
    const text = isRecord(part) ? part.text : undefined;
    return (
      typeof text === "string" && APPROVAL_REFUSAL_TEXTS.some((refusal) => text.includes(refusal))
    );
  });
};

const explainedMessage = (
  message: Record<string, unknown>,
  refusal: { readonly explanation: string; readonly readsText: boolean },
): Record<string, unknown> => {
  const { error, result } = message;
  if (isRecord(error) && isRecord(error.data) && hasElicitation(error.data.requiredCapabilities)) {
    return { ...message, error: { ...error, message: refusal.explanation } };
  }
  if (
    refusal.readsText &&
    isRecord(result) &&
    result.isError === true &&
    refusesForApproval(result.content)
  ) {
    return {
      ...message,
      result: { ...result, content: [{ type: "text", text: refusal.explanation }] },
    };
  }
  return message;
};

const explainedJson = (
  text: string,
  refusal: { readonly explanation: string; readonly readsText: boolean },
): string | null => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  const messages: unknown[] = Array.isArray(parsed) ? parsed : [parsed];
  if (!messages.every(isRecord)) return null;
  const explained = messages.map((message) => explainedMessage(message, refusal));
  if (explained.every((message, index) => message === messages[index])) return null;
  return JSON.stringify(Array.isArray(parsed) ? explained : explained[0]);
};

const explainedEvent = (
  event: string,
  refusal: { readonly explanation: string; readonly readsText: boolean },
): string => {
  const lines = event.split(/\r\n|\n|\r/u);
  const data = lines.filter((line) => line.startsWith("data:"));
  if (data.length === 0) return event;
  const explained = explainedJson(
    data.map((line) => line.slice("data:".length).replace(/^ /u, "")).join("\n"),
    refusal,
  );
  if (explained === null) return event;
  return [...lines.filter((line) => !line.startsWith("data:")), `data: ${explained}`].join("\n");
};

export function approvalRefusalRewriter(
  contentType: string | null,
  serverUrl: string,
  explanation: string,
): ApprovalRefusalRewriter {
  const type = contentType?.toLowerCase() ?? "";
  const refusal = { explanation, readsText: googleServer(serverUrl) };
  if (type.includes("text/event-stream")) {
    let pending = "";
    const take = (final: boolean) => {
      let output = "";
      for (let match = EVENT_END.exec(pending); match; match = EVENT_END.exec(pending)) {
        output += explainedEvent(pending.slice(0, match.index), refusal) + match[0];
        pending = pending.slice(match.index + match[0].length);
      }
      if (final && pending) output += explainedEvent(pending, refusal);
      if (final) pending = "";
      return output;
    };
    return {
      push: (chunk) => {
        pending += chunk;
        return take(false);
      },
      end: () => take(true),
    };
  }
  if (type.includes("json")) {
    let pending: string | null = "";
    return {
      push: (chunk) => {
        if (pending === null) return chunk;
        pending += chunk;
        if (pending.length <= JSON_REWRITE_LIMIT) return "";
        const output = pending;
        pending = null;
        return output;
      },
      end: () => {
        if (pending === null) return "";
        const output = explainedJson(pending, refusal) ?? pending;
        pending = null;
        return output;
      },
    };
  }
  return { push: (chunk) => chunk, end: () => "" };
}

const rewriteApprovalRefusalStream = <E, R>(
  source: Stream.Stream<Uint8Array, E, R>,
  contentType: string | null,
  serverUrl: string,
  explanation: string,
): Stream.Stream<Uint8Array, E, R> =>
  Stream.suspend(() => {
    const decoder = new TextDecoder();
    const encoder = new TextEncoder();
    const rewriter = approvalRefusalRewriter(contentType, serverUrl, explanation);

    const chunks = source.pipe(
      Stream.map((chunk): Uint8Array | null => {
        const text = decoder.decode(chunk, { stream: true });
        if (!text) return null;
        const out = rewriter.push(text);
        return out ? encoder.encode(out) : null;
      }),
      Stream.filter((chunk): chunk is Uint8Array => chunk !== null),
    );

    const tail = Stream.suspend(() => {
      const rest = decoder.decode();
      const out = (rest ? rewriter.push(rest) : "") + rewriter.end();
      return out ? Stream.make(encoder.encode(out)) : Stream.empty;
    });

    return Stream.concat(chunks, tail);
  });

function singleToolCall(
  body: Uint8Array | null,
  contentType: string | undefined,
): McpToolCall | null {
  if (!body || !contentType?.toLowerCase().includes("json")) return null;
  const text = new TextDecoder().decode(body);
  if (!text.includes('"tools/call"')) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRecord(parsed) || parsed.method !== "tools/call" || !isRecord(parsed.params)) return null;
  const { id } = parsed;
  if (typeof id !== "string" && typeof id !== "number") return null;
  const { name, arguments: args, _meta: meta } = parsed.params;
  if (typeof name !== "string") return null;
  const callMeta = isRecord(meta) ? meta : {};
  return {
    id,
    name,
    arguments: isRecord(args) ? args : {},
    meta: callMeta,
    stateless: callMeta[PROTOCOL_VERSION_META] === STATELESS_PROTOCOL_VERSION,
  };
}

function callOrigin(call: McpToolCall): McpCallOrigin {
  const itemId = call.meta[CALL_ITEM_ID_META];
  const threadId = call.meta[CALL_THREAD_ID_META];
  return {
    itemId: typeof itemId === "string" ? itemId : null,
    threadId: typeof threadId === "string" ? threadId : null,
  };
}

function inputRequired(result: unknown): McpInputRequired | null {
  if (
    !isRecord(result) ||
    result.resultType !== "input_required" ||
    !isRecord(result.inputRequests)
  ) {
    return null;
  }
  const forms: McpApprovalForm[] = [];
  for (const [key, request] of Object.entries(result.inputRequests)) {
    if (
      !isRecord(request) ||
      request.method !== "elicitation/create" ||
      !isRecord(request.params)
    ) {
      return null;
    }
    const { mode, message, requestedSchema } = request.params;
    if ((mode !== undefined && mode !== "form") || !isRecord(requestedSchema)) return null;
    forms.push({
      key,
      message: typeof message === "string" ? message : "",
      requestedSchema,
    });
  }
  if (forms.length === 0) return null;
  return {
    forms,
    requestState: typeof result.requestState === "string" ? result.requestState : null,
  };
}

const asksForForms = (error: Record<string, unknown>): boolean => {
  const required = isRecord(error.data) ? error.data.requiredCapabilities : undefined;
  if (isRecord(required)) return Object.hasOwn(required, "elicitation");
  return error.code === MISSING_CAPABILITY_CODE;
};

function approvalNeed(
  message: Record<string, unknown>,
  readsText: boolean,
): McpApprovalNeed | null {
  const { error, result } = message;
  if (isRecord(error)) return asksForForms(error) ? { kind: "refused" } : null;
  if (!isRecord(result)) return null;
  const input = inputRequired(result);
  if (input) return { kind: "input", input };
  if (readsText && result.isError === true && refusesForApproval(result.content)) {
    return { kind: "refused" };
  }
  return null;
}

function statelessToolCall(
  call: McpToolCall,
  clientInfo: Record<string, unknown>,
  answers: {
    readonly requestState: string | null;
    readonly inputResponses: Record<string, McpFormAnswer>;
  } | null,
): string {
  const meta: Record<string, unknown> = {
    ...call.meta,
    [PROTOCOL_VERSION_META]: STATELESS_PROTOCOL_VERSION,
    [CLIENT_INFO_META]: clientInfo,
    [CLIENT_CAPABILITIES_META]: { elicitation: { form: {} } },
  };
  return JSON.stringify({
    jsonrpc: "2.0",
    id: call.id,
    method: "tools/call",
    params: {
      name: call.name,
      arguments: call.arguments,
      _meta: meta,
      ...(answers
        ? {
            inputResponses: Object.fromEntries(
              Object.entries(answers.inputResponses).map(([key, answer]) => [
                key,
                answer.action === "accept"
                  ? { action: "accept", content: answer.content ?? {} }
                  : { action: answer.action },
              ]),
            ),
            ...(answers.requestState === null ? {} : { requestState: answers.requestState }),
          }
        : {}),
    },
  });
}

function eventPayload(event: string): string | null {
  const data = event
    .split(/\r\n|\n|\r/u)
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice("data:".length).replace(/^ /u, ""));
  return data.length > 0 ? data.join("\n") : null;
}

function parsedResponse(payload: string, id: JsonRpcId): Record<string, unknown> | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(payload);
  } catch {
    return null;
  }
  if (!isRecord(parsed) || parsed.id !== id || "method" in parsed) return null;
  return isRecord(parsed.result) || isRecord(parsed.error) ? parsed : null;
}

function answerFor(
  text: string,
  contentType: string | null,
  id: JsonRpcId,
): Record<string, unknown> | null {
  const payloads = contentType?.toLowerCase().includes("text/event-stream")
    ? text.split(EVENT_END).flatMap((event) => {
        const payload = eventPayload(event);
        return payload === null ? [] : [payload];
      })
    : [text];
  for (const payload of payloads) {
    const message = parsedResponse(payload, id);
    if (message) return message;
  }
  return null;
}

function providerAnswer(
  call: McpToolCall,
  message: Record<string, unknown>,
): Record<string, unknown> {
  const { error, result } = message;
  if (isRecord(error)) return { jsonrpc: "2.0", id: call.id, error };
  const {
    resultType: _resultType,
    inputRequests: _inputRequests,
    requestState: _requestState,
    ...rest
  } = isRecord(result) ? result : {};
  return {
    jsonrpc: "2.0",
    id: call.id,
    result: call.stateless ? { ...rest, resultType: "complete" } : rest,
  };
}

function messageAnswer(call: McpToolCall, text: string): Record<string, unknown> {
  return providerAnswer(call, {
    result: { isError: true, content: [{ type: "text", text }] },
  });
}

const collectStreamTextBounded = <E, R>(
  source: Stream.Stream<Uint8Array, E, R>,
  maxBytes: number,
) =>
  Effect.suspend(() => {
    const chunks: Uint8Array[] = [];
    let total = 0;
    let overflow = false;
    return source.pipe(
      Stream.takeWhile((chunk) => {
        total += chunk.byteLength;
        if (total > maxBytes) {
          overflow = true;
          return false;
        }
        chunks.push(chunk);
        return true;
      }),
      Stream.runDrain,
      Effect.map(() => {
        if (overflow) return null;
        const merged = new Uint8Array(total);
        let offset = 0;
        for (const chunk of chunks) {
          merged.set(chunk, offset);
          offset += chunk.byteLength;
        }
        return new TextDecoder().decode(merged);
      }),
    );
  });
const CONFIG_LITERALS = new Set(["true", "false", "null", "none"]);
const SECRET_HEADER_NAME =
  /password|passwd|passphrase|secret|token|credential|authorization|cookie|api[_-]?key|private[_-]?key|signing[_-]?key|key/iu;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const hasElicitation = (capabilities: unknown): capabilities is Record<string, unknown> =>
  isRecord(capabilities) && Object.hasOwn(capabilities, "elicitation");

const stripElicitationKey = (capabilities: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(capabilities).filter(([key]) => key !== "elicitation"));

const stripMessageElicitation = (message: Record<string, unknown>): Record<string, unknown> => {
  if (!isRecord(message.params)) return message;
  let params = message.params;
  if (message.method === "initialize" && hasElicitation(params.capabilities)) {
    params = { ...params, capabilities: stripElicitationKey(params.capabilities) };
  }
  const meta = params._meta;
  if (isRecord(meta) && hasElicitation(meta[CLIENT_CAPABILITIES_META])) {
    params = {
      ...params,
      _meta: {
        ...meta,
        [CLIENT_CAPABILITIES_META]: stripElicitationKey(meta[CLIENT_CAPABILITIES_META]),
      },
    };
  }
  return params === message.params ? message : { ...message, params };
};

const elicitationExplicitlyDisabled = (
  headers: HttpServerRequest.HttpServerRequest["headers"],
): boolean => {
  const raw = (headers[DISABLE_ELICITATION_HEADER] ?? headers["x-mcp-disable-elicitation"])
    ?.trim()
    .toLowerCase();
  return raw === "1" || raw === "true" || raw === "yes";
};

/**
 * Strips MCP elicitation capabilities from forwarded initialize / metadata payloads when the
 * calling provider/client explicitly disables elicitation.
 */
export function withoutElicitation(body: Uint8Array, contentType: string | undefined): Uint8Array {
  if (!contentType?.toLowerCase().includes("json")) return body;
  const text = new TextDecoder().decode(body);
  if (!text.includes('"elicitation"')) return body;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return body;
  }
  const messages: unknown[] = Array.isArray(parsed) ? parsed : [parsed];
  if (!messages.every(isRecord)) return body;
  const stripped = messages.map(stripMessageElicitation);
  if (stripped.every((message, index) => message === messages[index])) return body;
  return new TextEncoder().encode(JSON.stringify(Array.isArray(parsed) ? stripped : stripped[0]));
}

export function redactMcpPayloadText(text: string, secretValues: readonly string[]): string {
  let result = redactSecrets(text);
  for (const value of secretValues) {
    if (value.length < 4 || CONFIG_LITERALS.has(value.toLowerCase())) continue;
    if (result.includes(value)) {
      result = result.split(value).join("[redacted]");
    }
  }
  return result;
}

const isServerOriginValue = (value: string): boolean => {
  const parsed = URL.parse(value);
  if (!parsed) return false;
  return (
    (parsed.protocol === "https:" || parsed.protocol === "http:") &&
    (value === parsed.origin || value === `${parsed.origin}/`)
  );
};

export const collectUpstreamSecretValues = (
  url: string,
  headers: Readonly<Record<string, string>>,
  token: string,
): string[] => {
  const shownOrigins = new Set<string>();
  const maskedValues = new Set<string>();
  const values = new Set<string>();

  if (token.length >= 4) {
    if (token.length >= 8) registerSecretValue(token);
    values.add(token);
    maskedValues.add(token);
  }
  for (const [key, value] of Object.entries(headers)) {
    if (value.length < 4) continue;
    if (!SECRET_HEADER_NAME.test(key) && isServerOriginValue(value)) {
      shownOrigins.add(value);
    } else {
      if (SECRET_HEADER_NAME.test(key) && value.length >= 8) {
        registerSecretValue(value);
      }
      maskedValues.add(value);
    }
    values.add(value);
  }
  const parsed = URL.parse(url);
  if (parsed && parsed.search.length > 1) {
    const rawQuery = parsed.search.slice(1);
    if (rawQuery.length >= 4) {
      values.add(rawQuery);
      maskedValues.add(rawQuery);
    }
    for (const paramValue of parsed.searchParams.values()) {
      if (paramValue.length >= 4) {
        values.add(paramValue);
        maskedValues.add(paramValue);
      }
    }
  }
  for (const masked of maskedValues) {
    shownOrigins.delete(masked);
  }
  return [...values].filter(
    (value) =>
      value.length >= 4 && !CONFIG_LITERALS.has(value.toLowerCase()) && !shownOrigins.has(value),
  );
};

/**
 * Redacts secrets across chunk boundaries using a hold-back tail window and flushes any buffered
 * UTF-8 bytes and trailing text at EOF. When no secret contains a newline, complete lines (such as
 * SSE events ending in `\n\n`) flush immediately with zero latency.
 */
export const redactMcpTextStream = <E, R>(
  source: Stream.Stream<Uint8Array, E, R>,
  secretValues: readonly string[],
): Stream.Stream<Uint8Array, E, R> =>
  Stream.suspend(() => {
    const decoder = new TextDecoder();
    const encoder = new TextEncoder();
    const activeSecrets = secretValues.filter(
      (value) => value.length >= 4 && !CONFIG_LITERALS.has(value.toLowerCase()),
    );
    const holdBack = activeSecrets.reduce((max, value) => Math.max(max, value.length), 0);
    const hasNewlineSecret = activeSecrets.some((value) => value.includes("\n"));
    let pending = "";

    const chunks = source.pipe(
      Stream.map((chunk): Uint8Array | null => {
        const decoded = decoder.decode(chunk, { stream: true });
        if (!decoded) return null;
        const combined = pending + decoded;
        const redacted = redactMcpPayloadText(combined, activeSecrets);
        if (holdBack === 0) {
          pending = "";
          return redacted ? encoder.encode(redacted) : null;
        }
        const safeNewlineCut = hasNewlineSecret ? 0 : redacted.lastIndexOf("\n") + 1;
        const cut = Math.max(redacted.length - holdBack, safeNewlineCut);
        if (cut <= 0) {
          pending = redacted;
          return null;
        }
        const out = redacted.slice(0, cut);
        pending = redacted.slice(cut);
        return out ? encoder.encode(out) : null;
      }),
      Stream.filter((chunk): chunk is Uint8Array => chunk !== null),
    );

    const tail = Stream.suspend(() => {
      const remaining = pending + decoder.decode();
      pending = "";
      if (!remaining) return Stream.empty;
      const redacted = redactMcpPayloadText(remaining, activeSecrets);
      return redacted ? Stream.make(encoder.encode(redacted)) : Stream.empty;
    });

    return Stream.concat(chunks, tail);
  });

const isTextLikeContentType = (contentType: string | undefined): boolean => {
  if (!contentType) return false;
  const lower = contentType.toLowerCase();
  return lower.includes("json") || lower.includes("text/") || lower.includes("event-stream");
};

const isForwardedRequestHeader = (name: string) =>
  name === "accept" ||
  name === "content-type" ||
  name === "last-event-id" ||
  // mcp-protocol-version and the per-message headers of newer protocols; the session id is
  // checked against the route first.
  (name.startsWith("mcp-") && name !== SESSION_HEADER);

const isForwardedResponseHeader = (name: string) =>
  name === "content-type" || name.startsWith("mcp-");

const refuse = (status: number, error: string, message: string) =>
  HttpServerResponse.jsonUnsafe(
    { error, message },
    { status, headers: { "cache-control": "no-store" } },
  );

class RequestTooLarge {
  readonly _tag = "RequestTooLarge";
}

/** Reads at most `MAX_REQUEST_BYTES`, whatever Content-Length claims. */
const readBounded = (request: HttpServerRequest.HttpServerRequest) =>
  Effect.suspend(() => {
    const chunks: Array<Uint8Array> = [];
    let size = 0;
    return request.stream.pipe(
      Stream.runForEach((chunk) =>
        Effect.suspend(() => {
          size += chunk.byteLength;
          if (size > MAX_REQUEST_BYTES) return Effect.fail(new RequestTooLarge());
          chunks.push(chunk);
          return Effect.void;
        }),
      ),
      Effect.map(() => {
        const body = new Uint8Array(size);
        let offset = 0;
        for (const chunk of chunks) {
          body.set(chunk, offset);
          offset += chunk.byteLength;
        }
        return body;
      }),
    );
  });

const decodeMethod = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ method: Schema.String })),
);
/** The messages a client opens a session with, before it calls anything. */
const isHandshake = (body: Uint8Array) => {
  const message = decodeMethod(new TextDecoder().decode(body));
  return Option.isSome(message) && ["initialize", "server/discover"].includes(message.value.method);
};

const makeHandler = Effect.gen(function* () {
  const settings = yield* ServerSettings.ServerSettingsService;
  const registry = yield* McpSessionRegistry.McpSessionRegistry;
  const gateway = yield* McpGateway.McpGateway;
  const oauth = yield* McpClientOAuth.McpClientOAuth;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const client = yield* HttpClient.HttpClient;

  /**
   * Whether current settings still give the thread this server at the routed address. Routes are
   * recorded when a session is prepared; settings or the thread's switches may have changed since.
   */
  const stillAllowed = Effect.fn("McpGatewayHttp.stillAllowed")(
    function* (threadId: ThreadId, upstream: Parameters<typeof gatewayStillAllows>[2]) {
      return gatewayStillAllows(
        yield* settings.getSettings,
        yield* projections.getThreadShell(threadId),
        upstream,
      );
    },
    (effect) => effect.pipe(Effect.orElseSucceed(() => false)),
  );

  const notices = yield* McpSignInNotices.McpSignInNotices;
  const openbotChannelsOpt = yield* Effect.serviceOption(OpenBotChannels);
  const approvalRelayOpt = yield* Effect.serviceOption(McpApprovalRelay);
  const layerViewer = yield* ChannelViewer;

  return Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    // The transport allows no browser Origin; refuse it before credentials, as the MCP spec requires.
    if (request.headers.origin !== undefined) return HttpServerResponse.empty({ status: 403 });
    const url = requestUrl(request);
    if (Option.isNone(url)) return HttpServerResponse.empty({ status: 400 });
    const name = url.value.pathname.slice(McpGateway.MCP_GATEWAY_PATH_PREFIX.length);
    if (name.length === 0 || name.includes("/")) return HttpServerResponse.empty({ status: 404 });
    const method = request.method;
    if (method !== "POST" && method !== "GET" && method !== "DELETE") {
      return HttpServerResponse.empty({ status: 405, headers: { allow: "GET, POST, DELETE" } });
    }

    // Only a provider session's own credential: outside MCP clients and linked environments
    // authenticate to /mcp, never to a user's upstreams.
    const bearer = parseBearerToken(request) ?? "";
    const scope = yield* registry.resolve(bearer);
    if (scope === undefined) {
      yield* Effect.logWarning("mcp-gateway.refused", { server: name, reason: "credential" });
      return HttpServerResponse.jsonUnsafe(
        {
          error: "invalid_mcp_credential",
          message: "A valid Bud Code MCP credential is required.",
        },
        {
          status: 401,
          headers: {
            "cache-control": "no-store",
            "www-authenticate": 'Bearer error="invalid_token"',
          },
        },
      );
    }
    const { threadId, providerSessionId } = scope.thread;
    const route = name.startsWith("~")
      ? (yield* gateway.stdio(threadId, providerSessionId))?.get(name)
      : yield* gateway.upstream(scope, name);
    const fiberViewer = yield* ChannelViewer;
    const isBotAllowedForServer = (serverName: string) => {
      if (Option.isNone(openbotChannelsOpt)) return true;
      const channels = openbotChannelsOpt.value;
      if (
        scope.openbotBotId &&
        channels.mcpAccess?.canAgentUseServer &&
        !channels.mcpAccess.canAgentUseServer(serverName, scope.openbotBotId)
      ) {
        return false;
      }
      const recordedViewer = threadMcpViewers.get(threadId);
      const isCustomViewer = (viewer: OpenBotViewer) =>
        !viewer.admin || viewer.id !== LOCAL_CHANNEL_VIEWER.id;
      const effectiveViewer = isCustomViewer(fiberViewer)
        ? fiberViewer
        : isCustomViewer(layerViewer)
          ? layerViewer
          : recordedViewer;
      if (effectiveViewer && channels.mcpAccess?.serverAccessLevelForMember) {
        const member = resolveGatewayMember(channels, effectiveViewer);
        if (channels.mcpAccess.serverAccessLevelForMember(serverName, member) === "none") {
          return false;
        }
      }
      return true;
    };
    const routeTarget =
      route === undefined ? undefined : "upstream" in route ? route.upstream : route;
    const allowed =
      route !== undefined &&
      routeTarget !== undefined &&
      isBotAllowedForServer(routeTarget.name) &&
      (yield* stillAllowed(threadId, routeTarget));
    if (route === undefined || !allowed) {
      yield* Effect.logWarning("mcp-gateway.refused", {
        threadId: scope.thread.threadId,
        server: name,
        reason: route === undefined ? "not_routed" : "not_allowed",
      });
      return HttpServerResponse.empty({ status: 404 });
    }

    // An upstream session belongs to the credential it was created for; an unknown one is
    // answered as expired, so the agent starts its own.
    const sessionId = request.headers[SESSION_HEADER];
    if (sessionId !== undefined && "ownsSession" in route && !route.ownsSession(sessionId)) {
      return HttpServerResponse.empty({ status: 404 });
    }

    let body: Uint8Array | undefined;
    let rawCall: McpToolCall | null = null;
    const hidesForms = elicitationExplicitlyDisabled(request.headers);
    if (method === "POST") {
      const declared = Number(request.headers["content-length"] ?? "0");
      if (declared > MAX_REQUEST_BYTES) return HttpServerResponse.empty({ status: 413 });
      const read = yield* readBounded(request).pipe(
        Effect.asSome,
        Effect.catchTags({ RequestTooLarge: () => Effect.succeedNone }),
      );
      if (Option.isNone(read)) return HttpServerResponse.empty({ status: 413 });
      rawCall = singleToolCall(read.value, request.headers["content-type"]);
      const stripForms = hidesForms || (Option.isSome(approvalRelayOpt) && rawCall !== null);
      body = stripForms
        ? withoutElicitation(read.value, request.headers["content-type"])
        : read.value;
    }
    const approvalRelay = Option.getOrUndefined(approvalRelayOpt);
    const call = approvalRelay !== undefined ? rawCall : null;
    const explainsRefusals = hidesForms && call === null && rawCall !== null;

    if ("handle" in route) {
      const current = yield* registry.resolve(bearer);
      if (
        current?.thread.threadId !== threadId ||
        current.thread.providerSessionId !== providerSessionId ||
        (yield* gateway.stdio(threadId, providerSessionId))?.get(name) !== route ||
        !(yield* stillAllowed(threadId, route))
      )
        return HttpServerResponse.empty({ status: 404 });
      return yield* route.handle(method, sessionId, body);
    }
    const { upstream } = route;
    const forwarded: Record<string, string> = {};
    for (const [header, value] of Object.entries(request.headers)) {
      if (value !== undefined && isForwardedRequestHeader(header)) forwarded[header] = value;
    }
    if (sessionId !== undefined) forwarded[SESSION_HEADER] = sessionId;
    // Header names are case-insensitive; the configured Authorization must not outlive the token.
    const configured = Object.fromEntries(
      Object.entries(mcpServerVariableRecord(upstream.transport.headers)).filter(
        ([header]) => header.toLowerCase() !== "authorization",
      ),
    );
    // Scoped to this request, so an agent that hangs up cancels the upstream call too.
    const http = HttpClient.withScope(client);
    const send = (token: string) => {
      let outgoing = HttpClientRequest.make(method)(upstream.transport.url).pipe(
        HttpClientRequest.setHeaders({ ...configured, ...forwarded }),
        HttpClientRequest.bearerToken(token),
      );
      if (body !== undefined) {
        outgoing = HttpClientRequest.bodyUint8Array(
          outgoing,
          body,
          request.headers["content-type"] ?? "application/json",
        );
      }
      return http.execute(outgoing).pipe(
        // A redirect would carry the token to an address nobody configured.
        Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
        Effect.provideService(HttpClient.TracerPropagationEnabled, false),
        // Span attributes would record the upstream URL.
        Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
      );
    };

    /**
     * Authorization as of now, checked right before anything goes upstream: the credential still
     * resolves to this session, the route is still current, and settings still allow it.
     */
    const authorized = Effect.gen(function* () {
      const current = yield* registry.resolve(bearer);
      return (
        current?.thread.providerSessionId === scope.thread.providerSessionId &&
        current.thread.threadId === scope.thread.threadId &&
        isBotAllowedForServer(upstream.name) &&
        (yield* route.active) &&
        (yield* stillAllowed(scope.thread.threadId, upstream))
      );
    });
    const revokedResponse = HttpServerResponse.empty({ status: 404 });
    /** Runs `work` unless the route ends first; undefined when it did. */
    const whileRouted = <A, E, R>(work: Effect.Effect<A, E, R>) =>
      Effect.raceFirst(
        route.active.pipe(
          Effect.flatMap((active) =>
            active ? work.pipe(Effect.map((value) => ({ value }))) : Effect.undefined,
          ),
        ),
        route.ended.pipe(Effect.as(undefined)),
      );

    const signInRequired = whileRouted(
      Effect.gen(function* () {
        route.setSignInRequired(true);
        // Startup failures live in Settings. Only a failed call mid-turn needs a chat prompt.
        if (body !== undefined && !isHandshake(body)) {
          yield* notices.announce(scope.thread.threadId, name);
        }
        return refuse(
          401,
          "mcp_sign_in_required",
          `Sign in to ${name} in Bud Code, then try again.`,
        );
      }),
    ).pipe(Effect.map((result) => result?.value ?? revokedResponse));

    const token = yield* whileRouted(oauth.accessToken(upstream));
    if (token === undefined) return revokedResponse;
    if (token.value === undefined) return yield* signInRequired;
    if (!(yield* authorized)) return revokedResponse;
    let activeToken = token.value;
    const sent = yield* whileRouted(send(activeToken));
    if (sent === undefined) return revokedResponse;
    let response = sent.value;
    if (response.status === 401) {
      // The upstream may have revoked it early: refresh once, then ask for a new sign-in.
      const next = yield* whileRouted(oauth.accessToken(upstream, activeToken));
      if (next === undefined) return revokedResponse;
      if (next.value === undefined || next.value === activeToken) return yield* signInRequired;
      // Anything may have changed while the refresh waited.
      if (!(yield* authorized)) return revokedResponse;
      activeToken = next.value;
      const retried = yield* whileRouted(send(activeToken));
      if (retried === undefined) return revokedResponse;
      response = retried.value;
      if (response.status === 401) return yield* signInRequired;
    }
    const upstreamSecrets = collectUpstreamSecretValues(
      upstream.transport.url,
      configured,
      activeToken,
    );
    if (response.status >= 300 && response.status < 400) {
      yield* Effect.logWarning("mcp-gateway.refused", {
        threadId: scope.thread.threadId,
        server: name,
        reason: "upstream_redirect",
      });
      return refuse(502, "mcp_upstream_redirect", `${name} answered with a redirect.`);
    }
    if (!(yield* route.active)) return revokedResponse;
    const issued = response.headers[SESSION_HEADER];
    if (issued !== undefined && response.status < 300) route.claimSession(issued);
    if (response.status < 300) route.setSignInRequired(false);
    if (method === "DELETE" && sessionId !== undefined && response.status < 300) {
      route.dropSession(sessionId);
    }
    const headers: Record<string, string> = {
      // Event streams must reach the agent as they arrive, not after compression buffers them.
      "cache-control": "no-store, no-transform",
    };
    for (const [header, value] of Object.entries(response.headers)) {
      if (value !== undefined && isForwardedResponseHeader(header)) headers[header] = value;
    }
    const shouldRedact = isTextLikeContentType(headers["content-type"]);
    const baseStream = response.stream.pipe(Stream.interruptWhen(route.ended));
    const redactedStream = shouldRedact
      ? redactMcpTextStream(baseStream, upstreamSecrets)
      : baseStream;

    const sendStatelessToolCall = Effect.fn("McpGatewayHttp.sendStatelessToolCall")(
      function* (
        activeCall: McpToolCall,
        answers: {
          readonly requestState: string | null;
          readonly inputResponses: Record<string, McpFormAnswer>;
        } | null,
      ) {
        if (!(yield* authorized)) return null;
        const payloadBytes = new TextEncoder().encode(
          statelessToolCall(activeCall, { name: "bud-code", version: "1.0.0" }, answers),
        );
        const statelessReq = HttpClientRequest.post(upstream.transport.url).pipe(
          HttpClientRequest.setHeaders({
            ...configured,
            accept: "application/json, text/event-stream",
            "content-type": "application/json",
            "mcp-protocol-version": STATELESS_PROTOCOL_VERSION,
          }),
          HttpClientRequest.bearerToken(activeToken),
          HttpClientRequest.bodyUint8Array(payloadBytes, "application/json"),
        );
        const sentStateless = yield* whileRouted(
          http.execute(statelessReq).pipe(
            Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
            Effect.provideService(HttpClient.TracerPropagationEnabled, false),
            Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
          ),
        );
        if (sentStateless === undefined) return null;
        const statelessResp = sentStateless.value;
        if (statelessResp.status >= 300 && statelessResp.status < 400) return null;
        const respText = yield* collectStreamTextBounded(
          redactMcpTextStream(
            statelessResp.stream.pipe(Stream.interruptWhen(route.ended)),
            upstreamSecrets,
          ),
          MAX_APPROVAL_BODY_BYTES,
        );
        if (respText === null) return null;
        return answerFor(respText, statelessResp.headers["content-type"] ?? null, activeCall.id);
      },
      (effect) => effect.pipe(Effect.orElseSucceed(() => null)),
    );

    const runApprovalLoop = Effect.fn("McpGatewayHttp.runApprovalLoop")(function* (
      activeCall: McpToolCall,
      need: McpApprovalNeed,
    ) {
      if (!approvalRelay) return null;
      let pendingInput = need.kind === "input" ? need.input : null;
      if (!pendingInput) {
        const first = yield* sendStatelessToolCall(activeCall, null);
        if (!first) return messageAnswer(activeCall, MCP_APPROVAL_UNAVAILABLE_MESSAGE);
        pendingInput = inputRequired(first.result);
        if (!pendingInput) return providerAnswer(activeCall, first);
      }
      const serverDisplayName =
        upstream.name.trim() || URL.parse(upstream.transport.url)?.hostname || name;
      for (let round = 0; round < MAX_APPROVAL_ROUNDS; round += 1) {
        const inputResponses: Record<string, McpFormAnswer> = {};
        for (const form of pendingInput.forms) {
          const answer = yield* approvalRelay.approve({
            threadId: scope.thread.threadId,
            origin: callOrigin(activeCall),
            serverName: serverDisplayName,
            serverUrl: upstream.transport.url,
            tool: activeCall.name,
            message: form.message,
            requestedSchema: form.requestedSchema,
          });
          if (answer === null) {
            return messageAnswer(activeCall, MCP_APPROVAL_NOBODY_ANSWERS_MESSAGE);
          }
          if (answer.action === "decline") {
            return messageAnswer(activeCall, MCP_APPROVAL_DECLINED_MESSAGE);
          }
          if (answer.action !== "accept") {
            return messageAnswer(activeCall, MCP_APPROVAL_CLOSED_MESSAGE);
          }
          inputResponses[form.key] = answer;
        }
        const next = yield* sendStatelessToolCall(activeCall, {
          requestState: pendingInput.requestState,
          inputResponses,
        });
        if (!next) return messageAnswer(activeCall, MCP_SERVER_UNREACHABLE_MESSAGE);
        pendingInput = inputRequired(next.result);
        if (!pendingInput) return providerAnswer(activeCall, next);
      }
      return messageAnswer(activeCall, MCP_APPROVAL_UNAVAILABLE_MESSAGE);
    });

    const isRefusedGoogleCall =
      rawCall !== null &&
      googleServer(upstream.transport.url) &&
      response.status >= 400 &&
      response.status < 600;

    if (
      shouldRedact &&
      ((call !== null && response.status >= 200 && response.status < 300) || isRefusedGoogleCall)
    ) {
      const responseText = yield* collectStreamTextBounded(redactedStream, MAX_APPROVAL_BODY_BYTES);
      if (responseText !== null) {
        const contentType = headers["content-type"] ?? null;
        const rewrittenText =
          explainsRefusals && isRefusedGoogleCall
            ? (() => {
                const rewriter = approvalRefusalRewriter(
                  contentType,
                  upstream.transport.url,
                  MCP_APPROVAL_UNAVAILABLE_MESSAGE,
                );
                return rewriter.push(responseText) + rewriter.end();
              })()
            : responseText;
        const targetCall = call ?? rawCall;
        const answer =
          targetCall !== null ? answerFor(rewrittenText, contentType, targetCall.id) : null;
        const need =
          call !== null && answer !== null
            ? approvalNeed(answer, googleServer(upstream.transport.url))
            : null;
        if (call !== null && need !== null) {
          const resolved = yield* runApprovalLoop(call, need);
          if (resolved !== null) {
            if (!isRefusedGoogleCall && contentType?.toLowerCase().includes("text/event-stream")) {
              return HttpServerResponse.text(
                `event: message\ndata: ${encodeUnknownJson(resolved)}\n\n`,
                {
                  status: 200,
                  headers: { ...headers, "content-type": "text/event-stream" },
                },
              );
            }
            return HttpServerResponse.jsonUnsafe(resolved, {
              status: 200,
              headers: { ...headers, "content-type": "application/json" },
            });
          }
        }
        if (isRefusedGoogleCall && answer !== null) {
          return HttpServerResponse.jsonUnsafe(answer, {
            status: 200,
            headers: { ...headers, "content-type": "application/json" },
          });
        }
        return HttpServerResponse.text(rewrittenText, {
          status: response.status,
          headers,
          ...(headers["content-type"] ? { contentType: headers["content-type"] } : {}),
        });
      }
    }

    const responseStream =
      explainsRefusals && shouldRedact && response.status >= 200 && response.status < 300
        ? rewriteApprovalRefusalStream(
            redactedStream,
            headers["content-type"] ?? null,
            upstream.transport.url,
            MCP_APPROVAL_UNAVAILABLE_MESSAGE,
          )
        : redactedStream;
    return HttpServerResponse.stream(
      // Revoking the credential or changing settings ends a stream already open.
      responseStream,
      {
        status: response.status,
        headers,
        ...(headers["content-type"] ? { contentType: headers["content-type"] } : {}),
      },
    );
  }).pipe(
    Effect.catch((cause) =>
      Effect.logWarning("mcp-gateway.upstream-failed", {
        cause:
          typeof cause === "object" && cause !== null && "_tag" in cause ? cause._tag : "unknown",
      }).pipe(
        Effect.as(refuse(502, "mcp_upstream_unreachable", "The MCP server couldn't be reached.")),
      ),
    ),
  );
});

/** Settings changes end open relays; their next request is checked against the new settings. */
const layerPolicyWatch = Layer.effectDiscard(
  Effect.gen(function* () {
    const settings = yield* ServerSettings.ServerSettingsService;
    const gateway = yield* McpGateway.McpGateway;
    yield* settings.streamChanges.pipe(Stream.runForEach(gateway.policyChanged), Effect.forkScoped);
  }),
);

export const layer = Layer.mergeAll(
  Layer.unwrap(
    makeHandler.pipe(
      Effect.map((handler) =>
        HttpRouter.add("*", `${McpGateway.MCP_GATEWAY_PATH_PREFIX}*`, handler),
      ),
    ),
  ),
  layerPolicyWatch,
).pipe(
  // Its own fetch client: redirect handling above depends on it.
  Layer.provide(FetchHttpClient.layer),
);
