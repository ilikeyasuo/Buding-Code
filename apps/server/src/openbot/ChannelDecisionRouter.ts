import {
  type ChannelDecisionReasoningLevel,
  type OpenBotChannelDecisionRoute,
  type ServerSettings,
  type SettingsSecretValue,
  type TextGeneratorKind,
  textGeneratorForSelection,
} from "@t3tools/contracts";
import { leadingAddress } from "@t3tools/shared/chat-tag-references";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";

const DEFAULT_DECISION_TIMEOUT_MS = 10_000;
export const DEFAULT_DECISION_RECENT_MESSAGES = 6;

const ANTHROPIC_VERSION = "2023-06-01";
const MAX_TOPIC_CHARS = 1_200;
const MAX_ROLE_CHARS = 400;
const MAX_RECENT_MESSAGE_CHARS = 400;
const MAX_USER_MESSAGE_CHARS = 2_000;
const MAX_REASON_CHARS = 240;

export interface DecisionMemberBot {
  readonly id: string;
  readonly name: string;
  readonly title?: string | undefined;
  readonly roleSummary?: string | undefined;
}

export interface DecisionRecentMessage {
  readonly authorName: string;
  readonly authorKind: "member" | "agent" | "coordinator" | "system";
  readonly text: string;
}

export interface DecisionModelEndpoint {
  readonly kind: TextGeneratorKind;
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly model: string;
  readonly label?: string | undefined;
  readonly reasoningLevel?: ChannelDecisionReasoningLevel | undefined;
}

export interface DecideChannelRouteInput {
  readonly channelName: string;
  readonly channelTopic?: string | undefined;
  readonly decisionRoutingEnabled?: boolean | undefined;
  readonly members: ReadonlyArray<DecisionMemberBot>;
  readonly leadAgentId: string | null;
  readonly recentMessages: ReadonlyArray<DecisionRecentMessage>;
  readonly userMessage: string;
  /** Explicit recipient already chosen by the caller, if any. */
  readonly explicitRecipientAgentId?: string | null | undefined;
  /** Resolved decision model endpoint; null/undefined disables decision calls. */
  readonly model: DecisionModelEndpoint | null | undefined;
  /** Maximum wait before falling back to channel lead (defaults to 10000ms). */
  readonly timeoutMs?: number | undefined;
}

export interface DecisionHttpRequest {
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
  readonly signal: AbortSignal;
}

export interface DecisionHttpResponse {
  readonly ok: boolean;
  readonly status: number;
  readonly json: () => Promise<unknown>;
  readonly text: () => Promise<string>;
}

export type DecisionFetcher = (request: DecisionHttpRequest) => Promise<DecisionHttpResponse>;

export interface DecideChannelRouteOptions {
  readonly fetcher?: DecisionFetcher | undefined;
}

export type DecisionRouteOutcome =
  | {
      readonly kind: "bypass";
      readonly reason:
        | "explicit-recipient"
        | "explicit-mention"
        | "disabled"
        | "insufficient-members"
        | "no-model";
    }
  | {
      readonly kind: "decision";
      readonly mode: "decision";
      readonly targetBotIds: ReadonlyArray<string>;
      readonly targetBotNames: ReadonlyArray<string>;
      readonly confidence: number;
      readonly reason: string;
      readonly modelLabel: string;
      readonly metadata: OpenBotChannelDecisionRoute;
    }
  | {
      readonly kind: "fallback";
      readonly mode: "fallback";
      readonly targetBotIds: ReadonlyArray<string>;
      readonly targetBotNames: ReadonlyArray<string>;
      readonly confidence: number;
      readonly reason: string;
      readonly modelLabel: string;
      readonly metadata: OpenBotChannelDecisionRoute;
    };

class DecisionRequestFailure extends Schema.TaggedError<DecisionRequestFailure>()(
  "DecisionRequestFailure",
  {
    reason: Schema.String,
    httpStatus: Schema.optional(Schema.Number),
    cause: Schema.optional(Schema.Defect()),
  },
) {}

const RawDecisionPayload = Schema.Struct({
  targetBotIds: Schema.Array(Schema.String),
  confidence: Schema.Number,
  reason: Schema.optional(Schema.String),
});
const decodeRawDecisionPayload = Schema.decodeUnknownOption(RawDecisionPayload);

const OpenAIChatResponse = Schema.Struct({
  choices: Schema.Array(
    Schema.Struct({
      message: Schema.Struct({
        content: Schema.optional(
          Schema.NullOr(
            Schema.Union([
              Schema.String,
              Schema.Array(
                Schema.Struct({
                  type: Schema.optional(Schema.String),
                  text: Schema.optional(Schema.String),
                }),
              ),
            ]),
          ),
        ),
      }),
    }),
  ),
});
const decodeOpenAIChatResponse = Schema.decodeUnknownOption(OpenAIChatResponse);

const AnthropicResponse = Schema.Struct({
  content: Schema.Array(
    Schema.Struct({
      type: Schema.String,
      text: Schema.optional(Schema.String),
    }),
  ),
});
const decodeAnthropicResponse = Schema.decodeUnknownOption(AnthropicResponse);

const GeminiResponse = Schema.Struct({
  candidates: Schema.optional(
    Schema.Array(
      Schema.Struct({
        content: Schema.optional(
          Schema.Struct({
            parts: Schema.optional(
              Schema.Array(
                Schema.Struct({
                  text: Schema.optional(Schema.String),
                }),
              ),
            ),
          }),
        ),
      }),
    ),
  ),
});
const decodeGeminiResponse = Schema.decodeUnknownOption(GeminiResponse);

const AGENT_TAG_PATTERN = /@\[[^\]\r\n]+\]\(agent(?:\+uri)?:[^)\r\n]+\)/u;
const EVERYONE_MENTION_PATTERN = /(?:^|[\s,，。：:;；(（])@everyone(?![\p{L}\p{N}_'’-])/iu;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function truncateText(value: string, maxChars: number): string {
  const trimmed = value.trim();
  if (trimmed.length <= maxChars) return trimmed;
  return `${trimmed.slice(0, Math.max(0, maxChars - 1)).trimEnd()}…`;
}

/**
 * Returns true when the message explicitly targets one or more bots via serialized tags,
 * `@everyone`, or a plain `@<bot name>` mention.
 */
export function hasExplicitBotMention(
  text: string,
  members: ReadonlyArray<Pick<DecisionMemberBot, "id" | "name">>,
): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  const address = leadingAddress(trimmed);
  if (address.everyone || address.mentions.length > 0) return true;
  if (AGENT_TAG_PATTERN.test(trimmed)) return true;
  if (EVERYONE_MENTION_PATTERN.test(trimmed)) return true;
  for (const member of members) {
    const name = member.name.trim();
    if (!name) continue;
    const pattern = new RegExp(
      `(?:^|[\\s,，。：:;；(（])@${escapeRegExp(name)}(?=$|[\\s,，。：:;；!！?？)）])`,
      "iu",
    );
    if (pattern.test(trimmed)) return true;
  }
  return false;
}

export function clampConfidence(value: number): number {
  if (!Number.isFinite(value)) return 0;
  // Normalize fractional probabilities like 0.85 into 0..100 percentages.
  const scaled = value > 0 && value < 1 ? value * 100 : value;
  return Math.round(Math.min(100, Math.max(0, scaled)));
}

function isGeminiHost(baseUrl: string): boolean {
  try {
    return new URL(baseUrl).hostname === "generativelanguage.googleapis.com";
  } catch {
    return false;
  }
}

function isGeminiNativeBaseUrl(baseUrl: string): boolean {
  try {
    const url = new URL(baseUrl);
    if (url.hostname !== "generativelanguage.googleapis.com") return false;
    return !url.pathname.toLowerCase().includes("/openai");
  } catch {
    return false;
  }
}

export function resolveEffectiveReasoningLevel(
  model: Pick<DecisionModelEndpoint, "baseUrl" | "model" | "reasoningLevel">,
): Exclude<ChannelDecisionReasoningLevel, "auto"> | undefined {
  const configured = model.reasoningLevel ?? "auto";
  if (configured !== "auto") return configured;
  if (!isGeminiHost(model.baseUrl)) return undefined;
  return /flash/i.test(model.model) ? "minimal" : "low";
}

function endpointPath(baseUrl: string, suffix: string): string {
  const url = new URL(baseUrl);
  url.search = "";
  url.hash = "";
  url.pathname = `${url.pathname.replace(/\/+$/, "")}${suffix}`;
  return url.toString();
}

function geminiGenerateContentUrl(baseUrl: string, model: string): string {
  const url = new URL(baseUrl);
  url.search = "";
  url.hash = "";
  const normalizedModel = model.trim().replace(/^models\//, "");
  const cleanPath = url.pathname.replace(/\/+$/, "");
  const versionPrefix = /^\/v1(?:beta)?$/i.test(cleanPath) ? cleanPath : "/v1beta";
  url.pathname = `${versionPrefix}/models/${encodeURIComponent(normalizedModel)}:generateContent`;
  return url.toString();
}

function decisionModelLabel(model: DecisionModelEndpoint): string {
  const label = model.label?.trim();
  if (label) return `${label} (${model.model})`;
  try {
    return `${new URL(model.baseUrl).host} (${model.model})`;
  } catch {
    return model.model;
  }
}

const SYSTEM_PROMPT = [
  "You are a fast, accurate multi-bot channel message router.",
  "Choose which member bot(s) should handle the user's newest message.",
  "Pick 1 bot for focused tasks, or multiple bots only when the request genuinely needs collaboration across distinct roles.",
  'Respond with ONLY a single JSON object matching: {"targetBotIds":["<id>"],"confidence":0,"reason":"<brief reason>"}',
  "Rules:",
  "- targetBotIds must contain at least 1 valid bot id from the provided member list.",
  "- confidence must be an integer from 0 to 100.",
  "- reason must be one short sentence.",
].join("\n");

function buildDecisionUserPrompt(input: DecideChannelRouteInput): string {
  const membersPayload = input.members.map((member) => ({
    id: member.id,
    name: member.name,
    ...(member.title?.trim() ? { title: truncateText(member.title, 120) } : {}),
    ...(member.roleSummary?.trim()
      ? { roleSummary: truncateText(member.roleSummary, MAX_ROLE_CHARS) }
      : {}),
    ...(input.leadAgentId === member.id ? { isChannelLead: true } : {}),
  }));

  const recentPayload = input.recentMessages
    .slice(-DEFAULT_DECISION_RECENT_MESSAGES)
    .map((message) => ({
      author: message.authorName,
      kind: message.authorKind,
      text: truncateText(message.text, MAX_RECENT_MESSAGE_CHARS),
    }));

  return JSON.stringify({
    channelName: input.channelName,
    ...(input.channelTopic?.trim()
      ? { channelTopic: truncateText(input.channelTopic, MAX_TOPIC_CHARS) }
      : {}),
    members: membersPayload,
    recentMessages: recentPayload,
    userMessage: truncateText(input.userMessage, MAX_USER_MESSAGE_CHARS),
  });
}

function buildProviderRequest(
  model: DecisionModelEndpoint,
  userPrompt: string,
  omitReasoningEffort = false,
): {
  readonly protocol: "openaiCompatible" | "anthropic" | "gemini";
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
  readonly hasReasoningEffort: boolean;
} {
  const effectiveReasoning = omitReasoningEffort
    ? undefined
    : resolveEffectiveReasoningLevel(model);

  if (model.kind === "anthropic") {
    return {
      protocol: "anthropic",
      url: endpointPath(model.baseUrl, "/messages"),
      headers: {
        "content-type": "application/json",
        "x-api-key": model.apiKey,
        "anthropic-version": ANTHROPIC_VERSION,
      },
      body: JSON.stringify({
        model: model.model,
        max_tokens: 512,
        temperature: 0,
        system: SYSTEM_PROMPT,
        messages: [{ role: "user", content: userPrompt }],
      }),
      hasReasoningEffort: false,
    };
  }

  if (isGeminiNativeBaseUrl(model.baseUrl)) {
    const thinkingConfig =
      effectiveReasoning === undefined
        ? undefined
        : effectiveReasoning === "none"
          ? { thinkingBudget: 0 }
          : { thinkingLevel: effectiveReasoning.toUpperCase() };
    return {
      protocol: "gemini",
      url: geminiGenerateContentUrl(model.baseUrl, model.model),
      headers: {
        "content-type": "application/json",
        ...(model.apiKey ? { "x-goog-api-key": model.apiKey } : {}),
      },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
        contents: [{ role: "user", parts: [{ text: userPrompt }] }],
        generationConfig: {
          temperature: 0,
          maxOutputTokens: 512,
          responseMimeType: "application/json",
          ...(thinkingConfig !== undefined ? { thinkingConfig } : {}),
        },
      }),
      hasReasoningEffort: thinkingConfig !== undefined,
    };
  }

  return {
    protocol: "openaiCompatible",
    url: endpointPath(model.baseUrl, "/chat/completions"),
    headers: {
      "content-type": "application/json",
      ...(model.apiKey ? { authorization: `Bearer ${model.apiKey}` } : {}),
    },
    body: JSON.stringify({
      model: model.model,
      temperature: 0,
      max_tokens: 512,
      response_format: { type: "json_object" },
      ...(effectiveReasoning !== undefined ? { reasoning_effort: effectiveReasoning } : {}),
      messages: [
        { role: "system", content: SYSTEM_PROMPT },
        { role: "user", content: userPrompt },
      ],
    }),
    hasReasoningEffort: effectiveReasoning !== undefined,
  };
}

function extractResponseText(
  protocol: "openaiCompatible" | "anthropic" | "gemini",
  rawBody: unknown,
): string | null {
  if (protocol === "anthropic") {
    const parsed = decodeAnthropicResponse(rawBody);
    if (Option.isNone(parsed)) return null;
    const text = parsed.value.content
      .flatMap((block) => (block.type === "text" && block.text ? [block.text] : []))
      .join("")
      .trim();
    return text || null;
  }

  if (protocol === "gemini") {
    const parsed = decodeGeminiResponse(rawBody);
    if (Option.isNone(parsed)) return null;
    const parts = parsed.value.candidates?.[0]?.content?.parts ?? [];
    const text = parts
      .flatMap((part) => (part.text ? [part.text] : []))
      .join("")
      .trim();
    return text || null;
  }

  const parsed = decodeOpenAIChatResponse(rawBody);
  if (Option.isNone(parsed)) return null;
  const content = parsed.value.choices[0]?.message.content;
  if (typeof content === "string") {
    return content.trim() || null;
  }
  if (Array.isArray(content)) {
    const text = content
      .flatMap((part) => (part.text ? [part.text] : []))
      .join("")
      .trim();
    return text || null;
  }
  return null;
}

function extractJsonObject(rawText: string): unknown {
  const cleaned = rawText
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    const start = cleaned.indexOf("{");
    const end = cleaned.lastIndexOf("}");
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(cleaned.slice(start, end + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

function resolveMemberTargets(
  rawIds: ReadonlyArray<string>,
  members: ReadonlyArray<DecisionMemberBot>,
): ReadonlyArray<DecisionMemberBot> {
  const byId = new Map(members.map((member) => [member.id, member]));
  const byName = new Map(members.map((member) => [member.name.trim().toLowerCase(), member]));
  const seen = new Set<string>();
  const resolved: DecisionMemberBot[] = [];

  for (const candidate of rawIds) {
    const trimmed = candidate.trim();
    if (!trimmed) continue;
    const matched = byId.get(trimmed) ?? byName.get(trimmed.toLowerCase());
    if (matched && !seen.has(matched.id)) {
      seen.add(matched.id);
      resolved.push(matched);
    }
  }
  return resolved;
}

function buildFallbackOutcome(
  input: DecideChannelRouteInput,
  modelLabel: string,
  reason: string,
): DecisionRouteOutcome {
  const lead =
    (input.leadAgentId
      ? input.members.find((member) => member.id === input.leadAgentId)
      : undefined) ?? input.members[0]!;
  const targetBotIds = [lead.id];
  const targetBotNames = [lead.name];
  const shortReason = truncateText(reason, MAX_REASON_CHARS);
  return {
    kind: "fallback",
    mode: "fallback",
    targetBotIds,
    targetBotNames,
    confidence: 0,
    reason: shortReason,
    modelLabel,
    metadata: {
      mode: "fallback",
      targetBotIds,
      targetBotNames,
      confidence: 0,
      reason: shortReason,
      modelLabel,
    },
  };
}

const executeDefaultHttpRequest = Effect.fn("ChannelDecisionRouter.executeHttp")(
  function* (requestSpec: {
    readonly url: string;
    readonly headers: Readonly<Record<string, string>>;
    readonly body: string;
  }): Effect.fn.Return<unknown, DecisionRequestFailure> {
    const http = yield* HttpClient.HttpClient.pipe(Effect.provide(FetchHttpClient.layer));
    let req = HttpClientRequest.post(requestSpec.url).pipe(
      HttpClientRequest.bodyText(requestSpec.body, "application/json"),
    );
    for (const [header, value] of Object.entries(requestSpec.headers)) {
      req = HttpClientRequest.setHeader(req, header, value);
    }
    const response = yield* http.execute(req).pipe(
      // A redirect could forward the API key to a different origin.
      Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
      Effect.provideService(HttpClient.TracerPropagationEnabled, false),
      Effect.mapError(
        (cause) =>
          new DecisionRequestFailure({
            reason: cause instanceof Error ? cause.message : "Decision model request failed.",
            cause,
          }),
      ),
    );
    if (response.status < 200 || response.status >= 300) {
      return yield* new DecisionRequestFailure({
        reason: `Decision model returned HTTP ${response.status}.`,
        httpStatus: response.status,
      });
    }
    return yield* response.json.pipe(
      Effect.mapError(
        (cause) =>
          new DecisionRequestFailure({
            reason: "Decision model returned invalid JSON.",
            cause,
          }),
      ),
    );
  },
);

/**
 * Resolves the configured `ServerSettings.channelDecisionModel` against `textGenerators`.
 * Returns `null` when no decision model is configured or its text generator is missing/disabled.
 */
export const resolveDecisionModelFromSettings = Effect.fn(
  "ChannelDecisionRouter.resolveDecisionModelFromSettings",
)(function* (
  settings: Pick<ServerSettings, "channelDecisionModel" | "textGenerators"> &
    Partial<Pick<ServerSettings, "channelDecisionReasoningLevel">>,
  resolveSecret?: (secret: SettingsSecretValue) => Effect.Effect<string>,
): Effect.fn.Return<DecisionModelEndpoint | null> {
  const selection = settings.channelDecisionModel;
  if (!selection) return null;
  const generator = textGeneratorForSelection(settings, selection.instanceId);
  if (!generator || !generator.enabled) return null;
  const apiKey = resolveSecret
    ? yield* resolveSecret(generator.apiKey).pipe(Effect.orElseSucceed(() => ""))
    : typeof generator.apiKey === "string"
      ? generator.apiKey
      : "";
  return {
    kind: generator.kind,
    baseUrl: generator.baseUrl,
    apiKey,
    model: selection.model,
    label: generator.label,
    reasoningLevel: settings.channelDecisionReasoningLevel ?? "auto",
  };
});

/**
 * Routes a multi-bot channel message through the configured decision model when no explicit
 * `@mention` or recipient is present. Never fails: timeouts and upstream errors safely fall back
 * to the channel lead (or first member bot).
 */
export const decideChannelRoute = Effect.fn("ChannelDecisionRouter.decideChannelRoute")(function* (
  input: DecideChannelRouteInput,
  options?: DecideChannelRouteOptions,
): Effect.fn.Return<DecisionRouteOutcome> {
  if (input.explicitRecipientAgentId) {
    return { kind: "bypass", reason: "explicit-recipient" };
  }
  if (hasExplicitBotMention(input.userMessage, input.members)) {
    return { kind: "bypass", reason: "explicit-mention" };
  }
  if (input.decisionRoutingEnabled === false) {
    return { kind: "bypass", reason: "disabled" };
  }
  if (input.members.length < 2) {
    return { kind: "bypass", reason: "insufficient-members" };
  }
  if (!input.model) {
    return { kind: "bypass", reason: "no-model" };
  }

  const model = input.model;
  const modelLabel = decisionModelLabel(model);
  const timeoutMs = Math.max(1, input.timeoutMs ?? DEFAULT_DECISION_TIMEOUT_MS);
  const customFetcher = options?.fetcher;
  const userPrompt = buildDecisionUserPrompt(input);
  const requestSpec = buildProviderRequest(model, userPrompt);

  const runRequest = Effect.fnUntraced(function* (spec: ReturnType<typeof buildProviderRequest>) {
    if (customFetcher) {
      const response = yield* Effect.tryPromise({
        try: (signal) =>
          customFetcher({
            url: spec.url,
            headers: spec.headers,
            body: spec.body,
            signal,
          }),
        catch: (cause) =>
          new DecisionRequestFailure({
            reason: cause instanceof Error ? cause.message : "Decision model request failed.",
            cause,
          }),
      });
      if (!response.ok) {
        return yield* new DecisionRequestFailure({
          reason: `Decision model returned HTTP ${response.status}.`,
          httpStatus: response.status,
        });
      }
      return yield* Effect.tryPromise({
        try: () => response.json(),
        catch: (cause) =>
          new DecisionRequestFailure({
            reason: "Decision model returned invalid JSON.",
            cause,
          }),
      });
    }
    return yield* executeDefaultHttpRequest(spec);
  });

  const callModel = Effect.gen(function* () {
    const rawBody = yield* runRequest(requestSpec).pipe(
      Effect.catchIf(
        (error) => requestSpec.hasReasoningEffort && error.httpStatus === 400,
        () => runRequest(buildProviderRequest(model, userPrompt, true)),
      ),
    );

    const contentText = extractResponseText(requestSpec.protocol, rawBody);
    if (!contentText) {
      return yield* new DecisionRequestFailure({ reason: "Decision model returned empty output." });
    }

    const parsedJson = extractJsonObject(contentText);
    const decoded = decodeRawDecisionPayload(parsedJson);
    if (Option.isNone(decoded)) {
      return yield* new DecisionRequestFailure({
        reason: "Decision model response did not match expected JSON schema.",
      });
    }

    const matchedMembers = resolveMemberTargets(decoded.value.targetBotIds, input.members);
    if (matchedMembers.length === 0) {
      return yield* new DecisionRequestFailure({
        reason: "Decision model selected no valid channel member bots.",
      });
    }

    const targetBotIds = matchedMembers.map((member) => member.id);
    const targetBotNames = matchedMembers.map((member) => member.name);
    const confidence = clampConfidence(decoded.value.confidence);
    const reason = truncateText(decoded.value.reason ?? "", MAX_REASON_CHARS);

    const metadata: OpenBotChannelDecisionRoute = {
      mode: "decision",
      targetBotIds,
      targetBotNames,
      confidence,
      ...(reason ? { reason } : {}),
      modelLabel,
    };

    return {
      kind: "decision",
      mode: "decision",
      targetBotIds,
      targetBotNames,
      confidence,
      reason,
      modelLabel,
      metadata,
    } satisfies DecisionRouteOutcome;
  }).pipe(
    Effect.timeoutOrElse({
      duration: Duration.millis(timeoutMs),
      orElse: () =>
        Effect.fail(
          new DecisionRequestFailure({
            reason: `Decision model timed out after ${timeoutMs}ms.`,
          }),
        ),
    }),
  );

  return yield* callModel.pipe(
    Effect.catch((error) => Effect.succeed(buildFallbackOutcome(input, modelLabel, error.reason))),
  );
});

export class ChannelDecisionRouter extends Context.Service<
  ChannelDecisionRouter,
  {
    readonly decide: (input: DecideChannelRouteInput) => Effect.Effect<DecisionRouteOutcome>;
  }
>()("t3/openbot/ChannelDecisionRouter") {}
