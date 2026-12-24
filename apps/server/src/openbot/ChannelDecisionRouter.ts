import type { OpenBotChannelDecisionRoute } from "@t3tools/contracts/openbotChannels";
import {
  GEMINI_DECISION_MODEL_ID,
  type ServerSettings,
  textGeneratorForSelection,
} from "@t3tools/contracts/settings";
import type { SettingsSecretValue } from "@t3tools/contracts/settingsSecretValue";
import { leadingAddress } from "@t3tools/shared/chat-tag-references";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

const DEFAULT_DECISION_TIMEOUT_MS = 5_000;
export const DEFAULT_DECISION_RECENT_MESSAGES = 6;
const MEMBER_ROUTE_THRESHOLD = 0.55;
const MULTI_REPLY_THRESHOLD = 0.7;
const MULTI_MEMBER_THRESHOLD = 0.7;
const REDIRECT_ROUTE_THRESHOLD = 0.6;
const REDIRECT_STRONG_MEMBER_THRESHOLD = 0.65;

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

export interface DecisionReplyContext {
  readonly authorId: string;
  readonly authorName: string;
  readonly authorKind: "member" | "agent" | "coordinator" | "system";
  readonly text: string;
}

export interface DecisionModelEndpoint {
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly model?: string | undefined;
  readonly label?: string | undefined;
}

export interface DecideChannelRouteInput {
  readonly channelName: string;
  readonly channelTopic?: string | undefined;
  readonly decisionRoutingEnabled?: boolean | undefined;
  readonly members: ReadonlyArray<DecisionMemberBot>;
  readonly leadAgentId: string | null;
  readonly recentMessages: ReadonlyArray<DecisionRecentMessage>;
  /** Quoted message when the user clicked Reply on a specific channel message. */
  readonly replyToMessage?: DecisionReplyContext | null | undefined;
  readonly userMessage: string;
  /** Explicit recipient already chosen by the caller, if any. */
  readonly explicitRecipientAgentId?: string | null | undefined;
  /** Resolved decision endpoint; null/undefined disables decision calls. */
  readonly model: DecisionModelEndpoint | null | undefined;
  /** Maximum wait before falling back to channel lead (defaults to 5000ms). */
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
    cause: Schema.optional(Schema.Defect()),
  },
) {}

const NoulAnswer = Schema.Struct({
  type: Schema.optional(Schema.String),
  noul: Schema.Number,
  confidence: Schema.optional(Schema.Number),
});
const decodeNoulAnswer = Schema.decodeUnknownOption(NoulAnswer);

const ChoiceAnswer = Schema.Struct({
  type: Schema.optional(Schema.String),
  choice: Schema.String,
  confidence: Schema.optional(Schema.Number),
  probabilities: Schema.optional(Schema.Record(Schema.String, Schema.Number)),
});
const decodeChoiceAnswer = Schema.decodeUnknownOption(ChoiceAnswer);

const DecisionsApiResponse = Schema.Struct({
  answers: Schema.Record(Schema.String, Schema.Unknown),
});
const decodeDecisionsApiResponse = Schema.decodeUnknownOption(DecisionsApiResponse);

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
  const scaled = value > 0 && value <= 1 ? value * 100 : value;
  return Math.round(Math.min(100, Math.max(0, scaled)));
}

/** Normalizes any Google Gemini or proxy base URL to the native `/v1beta/decisions` endpoint. */
export function buildGoogleDecisionsUrl(baseUrl: string): string {
  const url = new URL(baseUrl);
  url.search = "";
  url.hash = "";
  const stripped = url.pathname
    .replace(/\/+$/, "")
    .replace(/(?:\/v1(?:beta)?)?\/openai(?:\/chat\/completions)?$/i, "")
    .replace(/\/chat\/completions$/i, "")
    .replace(/(?:\/v1(?:beta)?)?\/decisions$/i, "")
    .replace(/\/v1(?:beta)?$/i, "");
  url.pathname = `${stripped}/v1beta/decisions`;
  return url.toString();
}

function memberDescription(member: DecisionMemberBot, isLead: boolean): string {
  const parts: string[] = [];
  if (member.title?.trim()) parts.push(truncateText(member.title, 120));
  if (member.roleSummary?.trim()) parts.push(truncateText(member.roleSummary, MAX_ROLE_CHARS));
  if (isLead) parts.push("channel lead");
  return parts.join("; ");
}

function findRepliedMember(input: DecideChannelRouteInput): DecisionMemberBot | null {
  const reply = input.replyToMessage;
  if (!reply || reply.authorKind !== "agent") return null;
  return input.members.find((member) => member.id === reply.authorId) ?? null;
}

function buildDecisionInputText(input: DecideChannelRouteInput): string {
  const lines: string[] = [`Channel: ${truncateText(input.channelName, 120)}`];
  if (input.channelTopic?.trim()) {
    lines.push(`Topic: ${truncateText(input.channelTopic, MAX_TOPIC_CHARS)}`);
  }
  lines.push("Channel members:");
  for (const member of input.members) {
    const desc = memberDescription(member, input.leadAgentId === member.id);
    lines.push(
      desc ? `- ${member.name} (${member.id}): ${desc}` : `- ${member.name} (${member.id})`,
    );
  }
  const recent = input.recentMessages
    .slice(-DEFAULT_DECISION_RECENT_MESSAGES)
    .filter((message) => message.text.trim().length > 0);
  if (recent.length > 0) {
    lines.push("", "Recent messages:");
    for (const message of recent) {
      lines.push(
        `[${message.authorKind}] ${truncateText(message.authorName, 80)}: ${truncateText(message.text, MAX_RECENT_MESSAGE_CHARS)}`,
      );
    }
  }
  if (input.replyToMessage) {
    const reply = input.replyToMessage;
    lines.push(
      "",
      `Replying to message from [${reply.authorKind}] ${truncateText(reply.authorName, 80)} (${reply.authorId}):`,
      truncateText(reply.text, MAX_RECENT_MESSAGE_CHARS) || "(attachment)",
    );
  }
  lines.push("", "Latest user message:", truncateText(input.userMessage, MAX_USER_MESSAGE_CHARS));
  return lines.join("\n");
}

function buildDecisionsRequest(
  input: DecideChannelRouteInput,
  endpoint: DecisionModelEndpoint,
): {
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
} {
  const questions: Record<string, unknown> = {};
  const primaryCriteria: Record<string, string> = {};
  const repliedMember = findRepliedMember(input);
  const leadMember = input.leadAgentId
    ? input.members.find((member) => member.id === input.leadAgentId)
    : undefined;

  for (const [index, member] of input.members.entries()) {
    const key = `member_${index}`;
    const desc = memberDescription(member, input.leadAgentId === member.id);
    const identity = desc ? `${member.name} (${desc})` : member.name;
    let instructions: string;
    if (repliedMember && member.id === repliedMember.id) {
      instructions = `The user directly replied to ${identity}. Should ${member.name} directly reply to the latest user message? Answer yes if the user is talking to ${member.name} or needs ${member.name} involved; answer no only if the user is merely quoting ${member.name} as context while addressing a different member.`;
    } else if (repliedMember) {
      instructions = `The user replied to ${repliedMember.name}, not ${member.name}. Should ${identity} directly reply to the latest user message? Answer yes only if the user explicitly addresses ${member.name}, asks for ${member.name} by role, or clearly needs ${member.name}'s expertise instead of (or in addition to) ${repliedMember.name}. Never answer yes just because a channel lead oversees the channel when a single specialist owns the task.`;
    } else {
      instructions = `Should member ${identity} directly reply to the latest user message? Answer yes only if the message directly addresses them, explicitly asks everyone or multiple named members for parallel views, or specifically requires their role. Never answer yes just because a channel lead oversees everything when a single specialist owns the task.`;
    }
    questions[key] = {
      type: "noul",
      instructions,
    };
    primaryCriteria[key] = desc ? `${member.name}: ${desc}` : member.name;
  }

  if (repliedMember) {
    questions.redirect = {
      type: "noul",
      instructions: `Even though the user replied to ${repliedMember.name}'s message, is the user actually redirecting the request to a DIFFERENT member (using ${repliedMember.name}'s message only as a quote/reference)?`,
    };
  } else {
    questions.multi_reply = {
      type: "noul",
      instructions:
        "Is the user explicitly asking multiple members to independently share separate opinions, feedback, or brainstorm in parallel (such as asking everyone, greeting multiple named members, or asking for each role's perspective)? Answer no for any normal bug report, feature request, implementation task, question, or multi-role project work: those should go to ONE single owner (a specialist or the channel lead, who coordinates teammates).",
    };
  }

  questions.primary = {
    type: "choice",
    instructions: repliedMember
      ? `Which single member is the primary intended recipient of the latest user message? Remember the user directly replied to ${repliedMember.name}, so prefer ${repliedMember.name} unless the message clearly addresses another member or role.`
      : leadMember
        ? `Which single member should own the latest user message? If one specialist clearly owns the area, pick that specialist. If the request spans multiple roles, needs coordination or team discussion, or is ambiguous, pick the channel lead (${leadMember.name}) so they can coordinate teammates via channel_assign or channel_reply instead of parallel duplicate replies.`
        : "Which single member should own the latest user message? If one specialist clearly owns the area, pick that specialist. If the request spans multiple roles, needs coordination or discussion, or is ambiguous, pick the single best owner to coordinate teammates instead of parallel duplicate replies.",
    criteria: primaryCriteria,
  };

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (endpoint.apiKey.trim()) {
    headers["x-goog-api-key"] = endpoint.apiKey.trim();
  }

  return {
    url: buildGoogleDecisionsUrl(endpoint.baseUrl),
    headers,
    body: JSON.stringify({
      model: GEMINI_DECISION_MODEL_ID,
      input: buildDecisionInputText(input),
      questions,
    }),
  };
}

function buildFallbackOutcome(
  input: DecideChannelRouteInput,
  modelLabel: string,
  reason: string,
): DecisionRouteOutcome {
  const target =
    findRepliedMember(input) ??
    (input.leadAgentId
      ? input.members.find((member) => member.id === input.leadAgentId)
      : undefined) ??
    input.members[0]!;
  const targetBotIds = [target.id];
  const targetBotNames = [target.name];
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
 * Always targets `gemini-decision-2` via Google's Decisions API.
 */
export const resolveDecisionModelFromSettings = Effect.fn(
  "ChannelDecisionRouter.resolveDecisionModelFromSettings",
)(function* (
  settings: Pick<ServerSettings, "channelDecisionModel" | "textGenerators">,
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
    baseUrl: generator.baseUrl,
    apiKey,
    model: GEMINI_DECISION_MODEL_ID,
    label: generator.label,
  };
});

/**
 * Routes a multi-bot channel message through Google's native `gemini-decision-2` Decisions API
 * when no explicit `@mention` or recipient is present. Never fails: timeouts and upstream errors
 * safely fall back to the channel lead (or first member bot).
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

  const endpoint = input.model;
  const modelLabel = GEMINI_DECISION_MODEL_ID;
  const timeoutMs = Math.max(1, input.timeoutMs ?? DEFAULT_DECISION_TIMEOUT_MS);
  const customFetcher = options?.fetcher;
  const requestSpec = buildDecisionsRequest(input, endpoint);

  const callModel = Effect.gen(function* () {
    let rawBody: unknown;
    if (customFetcher) {
      const response = yield* Effect.tryPromise({
        try: (signal) =>
          customFetcher({
            url: requestSpec.url,
            headers: requestSpec.headers,
            body: requestSpec.body,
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
        });
      }
      rawBody = yield* Effect.tryPromise({
        try: () => response.json(),
        catch: (cause) =>
          new DecisionRequestFailure({
            reason: "Decision model returned invalid JSON.",
            cause,
          }),
      });
    } else {
      rawBody = yield* executeDefaultHttpRequest(requestSpec);
    }

    const decoded = decodeDecisionsApiResponse(rawBody);
    if (Option.isNone(decoded)) {
      return yield* new DecisionRequestFailure({
        reason: "Decisions API response did not match expected schema.",
      });
    }

    const answers = decoded.value.answers;
    const primaryAnswer = decodeChoiceAnswer(answers.primary);
    const primaryKey = Option.isSome(primaryAnswer) ? primaryAnswer.value.choice : null;
    const redirectAnswer = decodeNoulAnswer(answers.redirect);
    const redirectedAway =
      Option.isSome(redirectAnswer) && redirectAnswer.value.noul >= REDIRECT_ROUTE_THRESHOLD;
    const multiReplyAnswer = decodeNoulAnswer(answers.multi_reply);
    const allowsMultiReply =
      Option.isSome(multiReplyAnswer) && multiReplyAnswer.value.noul >= MULTI_REPLY_THRESHOLD;
    const repliedMember = findRepliedMember(input);

    const scoredMembers = input.members
      .flatMap((member, index) => {
        const key = `member_${index}`;
        const answer = decodeNoulAnswer(answers[key]);
        if (Option.isNone(answer)) return [];
        return [{ member, key, probability: answer.value.noul }];
      })
      .toSorted((left, right) => {
        const diff = right.probability - left.probability;
        if (Math.abs(diff) > 0.005) return diff;
        if (left.key === primaryKey) return -1;
        if (right.key === primaryKey) return 1;
        return diff;
      });

    const primaryEntry = (() => {
      if (Option.isNone(primaryAnswer)) return undefined;
      const match = /^member_(\d+)$/.exec(primaryAnswer.value.choice);
      const idx = match ? Number(match[1]) : -1;
      const primaryMember = idx >= 0 && idx < input.members.length ? input.members[idx] : undefined;
      if (!primaryMember) return undefined;
      const key = primaryAnswer.value.choice;
      const primaryProb =
        primaryAnswer.value.probabilities?.[key] ?? primaryAnswer.value.confidence ?? 0.5;
      const noulProb = scoredMembers.find((entry) => entry.key === key)?.probability;
      const score =
        noulProb !== undefined && noulProb >= MEMBER_ROUTE_THRESHOLD ? noulProb : primaryProb;
      return { member: primaryMember, key, primaryProb, noulProb, score };
    })();

    const multiSelected = allowsMultiReply
      ? scoredMembers
          .filter((entry) => entry.probability >= MULTI_MEMBER_THRESHOLD)
          .map((entry) => ({ member: entry.member, score: entry.probability }))
      : [];

    const pickSingleOwner = (
      candidates: ReadonlyArray<(typeof scoredMembers)[number]>,
      preferredPrimary: typeof primaryEntry,
    ): ReadonlyArray<{ readonly member: DecisionMemberBot; readonly score: number }> => {
      const topScored = candidates[0];
      if (preferredPrimary) {
        const primarySupport = Math.max(
          preferredPrimary.noulProb ?? 0,
          preferredPrimary.primaryProb,
        );
        const topDominatesPrimary =
          topScored !== undefined &&
          topScored.member.id !== preferredPrimary.member.id &&
          topScored.probability >= MEMBER_ROUTE_THRESHOLD &&
          (primarySupport < MEMBER_ROUTE_THRESHOLD ||
            (preferredPrimary.primaryProb < 0.65 &&
              topScored.probability - (preferredPrimary.noulProb ?? preferredPrimary.primaryProb) >=
                0.25));
        if (topDominatesPrimary) {
          return [{ member: topScored.member, score: topScored.probability }];
        }
        return [{ member: preferredPrimary.member, score: preferredPrimary.score }];
      }
      if (topScored && topScored.probability >= MEMBER_ROUTE_THRESHOLD) {
        return [{ member: topScored.member, score: topScored.probability }];
      }
      return [];
    };

    let chosen: ReadonlyArray<{ readonly member: DecisionMemberBot; readonly score: number }> = [];

    if (repliedMember) {
      if (multiSelected.length >= 2) {
        chosen = multiSelected;
      } else if (redirectedAway) {
        const otherMembers = scoredMembers.filter((entry) => entry.member.id !== repliedMember.id);
        const otherPrimary =
          primaryEntry && primaryEntry.member.id !== repliedMember.id ? primaryEntry : undefined;
        chosen = pickSingleOwner(otherMembers, otherPrimary);
        if (chosen.length === 0) {
          chosen = pickSingleOwner(scoredMembers, primaryEntry);
        }
      } else {
        const repliedScored = scoredMembers.find((entry) => entry.member.id === repliedMember.id);
        const repliedAboveThreshold =
          repliedScored !== undefined && repliedScored.probability >= MEMBER_ROUTE_THRESHOLD;
        const strongOthers = scoredMembers.filter(
          (entry) =>
            entry.member.id !== repliedMember.id &&
            entry.probability >= REDIRECT_STRONG_MEMBER_THRESHOLD,
        );
        if (!repliedAboveThreshold && strongOthers.length > 0) {
          const strongPrimary =
            primaryEntry && strongOthers.some((entry) => entry.member.id === primaryEntry.member.id)
              ? primaryEntry
              : undefined;
          chosen = pickSingleOwner(strongOthers, strongPrimary);
        } else {
          const repliedScore =
            repliedScored?.probability ??
            (Option.isSome(primaryAnswer) ? primaryAnswer.value.confidence : undefined) ??
            0.7;
          chosen = [{ member: repliedMember, score: Math.max(repliedScore, 0.5) }];
        }
      }
    } else if (multiSelected.length >= 2) {
      chosen = multiSelected;
    } else {
      chosen = pickSingleOwner(scoredMembers, primaryEntry);
    }

    if (chosen.length === 0) {
      return yield* new DecisionRequestFailure({
        reason: "Decision model selected no valid channel member bots.",
      });
    }

    const targetBotIds = chosen.map((entry) => entry.member.id);
    const targetBotNames = chosen.map((entry) => entry.member.name);
    const avgScore = chosen.reduce((sum, entry) => sum + entry.score, 0) / chosen.length;
    const confidence = clampConfidence(avgScore);
    const reason = truncateText(
      chosen.map((entry) => `${entry.member.name} ${clampConfidence(entry.score)}%`).join(", "),
      MAX_REASON_CHARS,
    );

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
