import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { GEMINI_DECISION_MODEL_ID } from "@t3tools/contracts/settings";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";

import {
  buildGoogleDecisionsUrl,
  clampConfidence,
  decideChannelRoute,
  hasExplicitBotMention,
  resolveDecisionModelFromSettings,
  type DecideChannelRouteInput,
  type DecisionFetcher,
  type DecisionHttpRequest,
  type DecisionMemberBot,
  type DecisionModelEndpoint,
} from "./ChannelDecisionRouter.ts";

const MEMBERS: ReadonlyArray<DecisionMemberBot> = [
  {
    id: "bot-frontend",
    name: "Frontend",
    title: "UI / React Specialist",
    roleSummary: "Owns web UI, CSS, React components, and animations.",
  },
  {
    id: "bot-backend",
    name: "Backend",
    title: "API & Database Engineer",
    roleSummary: "Owns Node APIs, SQLite/Postgres queries, and backend services.",
  },
  {
    id: "bot-admin",
    name: "Lead",
    title: "Engineering Lead",
    roleSummary: "Coordinates architecture and general channel tasks.",
  },
];

const DEFAULT_MODEL: DecisionModelEndpoint = {
  baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
  apiKey: "test-gemini-key",
  model: GEMINI_DECISION_MODEL_ID,
  label: "Gemini Decision",
};

function makeInput(overrides: Partial<DecideChannelRouteInput> = {}): DecideChannelRouteInput {
  return {
    channelName: "eng-team",
    channelTopic: "Ship v2 product",
    decisionRoutingEnabled: true,
    members: MEMBERS,
    leadAgentId: "bot-admin",
    recentMessages: [
      { authorName: "Alice", authorKind: "member", text: "Let's check the login latency." },
      { authorName: "Backend", authorKind: "agent", text: "Profiling the query now." },
    ],
    userMessage: "Can we add a database index for the sessions table?",
    model: DEFAULT_MODEL,
    ...overrides,
  };
}

function jsonResponse(payload: unknown, status = 200) {
  return Promise.resolve({
    ok: status >= 200 && status < 300,
    status,
    json: () => Promise.resolve(payload),
    text: () => Promise.resolve(JSON.stringify(payload)),
  });
}

describe("ChannelDecisionRouter", () => {
  it("normalizes Gemini and proxy base URLs to /v1beta/decisions", () => {
    expect(buildGoogleDecisionsUrl("https://generativelanguage.googleapis.com/v1beta/openai")).toBe(
      "https://generativelanguage.googleapis.com/v1beta/decisions",
    );
    expect(buildGoogleDecisionsUrl("https://generativelanguage.googleapis.com")).toBe(
      "https://generativelanguage.googleapis.com/v1beta/decisions",
    );
    expect(buildGoogleDecisionsUrl("https://generativelanguage.googleapis.com/v1beta")).toBe(
      "https://generativelanguage.googleapis.com/v1beta/decisions",
    );
    expect(buildGoogleDecisionsUrl("https://proxy.example.com/gemini/v1beta/openai")).toBe(
      "https://proxy.example.com/gemini/v1beta/decisions",
    );
    expect(buildGoogleDecisionsUrl("https://proxy.example.com/v1beta/decisions")).toBe(
      "https://proxy.example.com/v1beta/decisions",
    );
  });

  it.effect("routes a single-bot question via Google Decisions API (gemini-decision-2)", () =>
    Effect.gen(function* () {
      const captured: DecisionHttpRequest[] = [];
      const fetcher: DecisionFetcher = (req) => {
        captured.push(req);
        return jsonResponse({
          answers: {
            member_0: { type: "noul", noul: 0.04, confidence: 0.96 },
            member_1: { type: "noul", noul: 0.96, confidence: 0.96 },
            member_2: { type: "noul", noul: 0.12, confidence: 0.88 },
            primary: {
              type: "choice",
              choice: "member_1",
              confidence: 0.94,
              probabilities: { member_0: 0.02, member_1: 0.94, member_2: 0.04 },
            },
          },
          usage: { total_tokens: 200, total_output_tokens: 0 },
        });
      };

      const outcome = yield* decideChannelRoute(makeInput(), { fetcher });

      expect(outcome.kind).toBe("decision");
      if (outcome.kind === "decision") {
        expect(outcome.targetBotIds).toEqual(["bot-backend"]);
        expect(outcome.targetBotNames).toEqual(["Backend"]);
        expect(outcome.confidence).toBe(96);
        expect(outcome.modelLabel).toBe(GEMINI_DECISION_MODEL_ID);
        expect(outcome.metadata).toEqual({
          mode: "decision",
          targetBotIds: ["bot-backend"],
          targetBotNames: ["Backend"],
          confidence: 96,
          reason: "Backend 96%",
          modelLabel: GEMINI_DECISION_MODEL_ID,
        });
      }

      expect(captured).toHaveLength(1);
      expect(captured[0]!.url).toBe("https://generativelanguage.googleapis.com/v1beta/decisions");
      expect(captured[0]!.headers["x-goog-api-key"]).toBe("test-gemini-key");
      const parsedBody = JSON.parse(captured[0]!.body) as {
        model: string;
        input: string;
        questions: Record<string, { type: string; criteria?: Record<string, string> }>;
      };
      expect(parsedBody.model).toBe("gemini-decision-2");
      expect(parsedBody.questions.member_0?.type).toBe("noul");
      expect(parsedBody.questions.member_1?.type).toBe("noul");
      expect(parsedBody.questions.member_2?.type).toBe("noul");
      expect(parsedBody.questions.multi_reply?.type).toBe("noul");
      expect(parsedBody.questions.primary?.type).toBe("choice");
      expect(Object.keys(parsedBody.questions.primary?.criteria ?? {})).toEqual([
        "member_0",
        "member_1",
        "member_2",
      ]);
    }),
  );

  it.effect(
    "routes ordinary bug or feature requests to a single owner even when lead and specialist both score above 0.55",
    () =>
      Effect.gen(function* () {
        const fetcher: DecisionFetcher = () =>
          jsonResponse({
            answers: {
              member_0: { type: "noul", noul: 0.81, confidence: 0.81 },
              member_1: { type: "noul", noul: 0.14, confidence: 0.86 },
              member_2: { type: "noul", noul: 0.76, confidence: 0.76 },
              multi_reply: { type: "noul", noul: 0.18, confidence: 0.82 },
              primary: {
                type: "choice",
                choice: "member_0",
                confidence: 0.79,
                probabilities: { member_0: 0.79, member_1: 0.04, member_2: 0.17 },
              },
            },
          });

        const outcome = yield* decideChannelRoute(
          makeInput({ userMessage: "The settings modal overlaps the sidebar on narrow screens." }),
          { fetcher },
        );

        expect(outcome.kind).toBe("decision");
        if (outcome.kind === "decision") {
          expect(outcome.targetBotIds).toEqual(["bot-frontend"]);
          expect(outcome.targetBotNames).toEqual(["Frontend"]);
          expect(outcome.confidence).toBe(81);
        }
      }),
  );

  it.effect(
    "routes cross-role coordination tasks to the channel lead alone when lead is primary",
    () =>
      Effect.gen(function* () {
        const fetcher: DecisionFetcher = () =>
          jsonResponse({
            answers: {
              member_0: { type: "noul", noul: 0.78, confidence: 0.78 },
              member_1: { type: "noul", noul: 0.74, confidence: 0.74 },
              member_2: { type: "noul", noul: 0.72, confidence: 0.72 },
              multi_reply: { type: "noul", noul: 0.22, confidence: 0.78 },
              primary: {
                type: "choice",
                choice: "member_2",
                confidence: 0.68,
                probabilities: { member_0: 0.18, member_1: 0.14, member_2: 0.68 },
              },
            },
          });

        const outcome = yield* decideChannelRoute(
          makeInput({
            userMessage: "Design and build the new billing settings UI together with its API.",
          }),
          { fetcher },
        );

        expect(outcome.kind).toBe("decision");
        if (outcome.kind === "decision") {
          expect(outcome.targetBotIds).toEqual(["bot-admin"]);
          expect(outcome.targetBotNames).toEqual(["Lead"]);
          expect(outcome.confidence).toBe(72);
        }
      }),
  );

  it.effect(
    "fans out to multiple members only when multi_reply >= 0.7 and 2+ members score >= 0.7",
    () =>
      Effect.gen(function* () {
        const fetcher: DecisionFetcher = () =>
          jsonResponse({
            answers: {
              member_0: { type: "noul", noul: 0.92, confidence: 0.92 },
              member_1: { type: "noul", noul: 0.86, confidence: 0.86 },
              member_2: { type: "noul", noul: 0.62, confidence: 0.62 },
              multi_reply: { type: "noul", noul: 0.88, confidence: 0.88 },
              primary: {
                type: "choice",
                choice: "member_0",
                confidence: 0.54,
                probabilities: { member_0: 0.54, member_1: 0.44, member_2: 0.02 },
              },
            },
          });

        const outcome = yield* decideChannelRoute(
          makeInput({
            userMessage: "What does each role think about our new caching plan? Share your views.",
          }),
          { fetcher },
        );

        expect(outcome.kind).toBe("decision");
        if (outcome.kind === "decision") {
          expect(outcome.targetBotIds).toEqual(["bot-frontend", "bot-backend"]);
          expect(outcome.targetBotNames).toEqual(["Frontend", "Backend"]);
          expect(outcome.confidence).toBe(89);
        }
      }),
  );

  it.effect("uses the primary choice when no individual noul score clears the threshold", () =>
    Effect.gen(function* () {
      const fetcher: DecisionFetcher = () =>
        jsonResponse({
          answers: {
            member_0: { type: "noul", noul: 0.25 },
            member_1: { type: "noul", noul: 0.41 },
            member_2: { type: "noul", noul: 0.3 },
            primary: {
              type: "choice",
              choice: "member_1",
              confidence: 0.62,
              probabilities: { member_0: 0.15, member_1: 0.62, member_2: 0.23 },
            },
          },
        });

      const outcome = yield* decideChannelRoute(makeInput(), { fetcher });

      expect(outcome.kind).toBe("decision");
      if (outcome.kind === "decision") {
        expect(outcome.targetBotIds).toEqual(["bot-backend"]);
        expect(outcome.confidence).toBe(62);
      }
    }),
  );

  it.effect(
    "bypasses decision model when message has explicit @mentions or explicit recipient",
    () =>
      Effect.gen(function* () {
        let calls = 0;
        const fetcher: DecisionFetcher = () => {
          calls += 1;
          return jsonResponse({});
        };

        const plainMention = yield* decideChannelRoute(
          makeInput({ userMessage: "@Frontend please adjust the button padding." }),
          { fetcher },
        );
        expect(plainMention).toEqual({ kind: "bypass", reason: "explicit-mention" });

        const tagMention = yield* decideChannelRoute(
          makeInput({ userMessage: "@[Backend](agent:bot-backend) inspect the slow query" }),
          { fetcher },
        );
        expect(tagMention).toEqual({ kind: "bypass", reason: "explicit-mention" });

        const everyoneMention = yield* decideChannelRoute(
          makeInput({ userMessage: "@everyone standup in 5 minutes" }),
          { fetcher },
        );
        expect(everyoneMention).toEqual({ kind: "bypass", reason: "explicit-mention" });

        const explicitRecipient = yield* decideChannelRoute(
          makeInput({ explicitRecipientAgentId: "bot-frontend" }),
          { fetcher },
        );
        expect(explicitRecipient).toEqual({ kind: "bypass", reason: "explicit-recipient" });

        expect(calls).toBe(0);
      }),
  );

  it.effect("bypasses when disabled, single-member, or no decision model configured", () =>
    Effect.gen(function* () {
      let calls = 0;
      const fetcher: DecisionFetcher = () => {
        calls += 1;
        return jsonResponse({});
      };

      const disabled = yield* decideChannelRoute(makeInput({ decisionRoutingEnabled: false }), {
        fetcher,
      });
      expect(disabled).toEqual({ kind: "bypass", reason: "disabled" });

      const singleMember = yield* decideChannelRoute(makeInput({ members: [MEMBERS[0]!] }), {
        fetcher,
      });
      expect(singleMember).toEqual({ kind: "bypass", reason: "insufficient-members" });

      const noModel = yield* decideChannelRoute(makeInput({ model: null }), { fetcher });
      expect(noModel).toEqual({ kind: "bypass", reason: "no-model" });

      expect(calls).toBe(0);
    }),
  );

  it.effect("falls back to channel lead on timeout without throwing", () =>
    Effect.gen(function* () {
      const fetcher: DecisionFetcher = (req) =>
        new Promise((_resolve, reject) => {
          req.signal.addEventListener("abort", () => reject(new Error("aborted")));
        });

      const fiber = yield* Effect.forkChild(
        decideChannelRoute(makeInput({ timeoutMs: 4_000 }), { fetcher }),
      );
      yield* TestClock.adjust("5 seconds");
      const outcome = yield* Fiber.join(fiber);

      expect(outcome.kind).toBe("fallback");
      if (outcome.kind === "fallback") {
        expect(outcome.targetBotIds).toEqual(["bot-admin"]);
        expect(outcome.targetBotNames).toEqual(["Lead"]);
        expect(outcome.confidence).toBe(0);
        expect(outcome.reason).toContain("timed out");
      }
    }),
  );

  it.effect("falls back to channel lead (or first member) on HTTP or schema errors", () =>
    Effect.gen(function* () {
      const httpError = yield* decideChannelRoute(makeInput(), {
        fetcher: () => jsonResponse({ error: "rate limited" }, 429),
      });
      expect(httpError.kind).toBe("fallback");
      if (httpError.kind === "fallback") {
        expect(httpError.targetBotIds).toEqual(["bot-admin"]);
      }

      const malformed = yield* decideChannelRoute(makeInput({ leadAgentId: null }), {
        fetcher: () => jsonResponse({ unexpected: true }),
      });
      expect(malformed.kind).toBe("fallback");
      if (malformed.kind === "fallback") {
        expect(malformed.targetBotIds).toEqual(["bot-frontend"]);
      }
    }),
  );

  it.effect("resolveDecisionModelFromSettings always locks model to gemini-decision-2", () =>
    Effect.gen(function* () {
      const generatorId = ProviderInstanceId.make("gemini-decision");
      const resolved = yield* resolveDecisionModelFromSettings({
        channelDecisionModel: {
          instanceId: generatorId,
          model: "models/gemini-4-neon",
        },
        textGenerators: {
          [generatorId]: {
            kind: "openaiCompatible",
            preset: "gemini-decision",
            label: "Gemini Decision",
            baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
            apiKey: "secret-key",
            enabled: true,
          },
        },
      });
      expect(resolved).toEqual({
        baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
        apiKey: "secret-key",
        model: GEMINI_DECISION_MODEL_ID,
        label: "Gemini Decision",
      });

      const disabled = yield* resolveDecisionModelFromSettings({
        channelDecisionModel: {
          instanceId: generatorId,
          model: GEMINI_DECISION_MODEL_ID,
        },
        textGenerators: {
          [generatorId]: {
            kind: "openaiCompatible",
            baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
            apiKey: "secret-key",
            enabled: false,
          },
        },
      });
      expect(disabled).toBeNull();
    }),
  );

  it.effect(
    "keeps direct replies on the replied bot by default, while allowing quote-redirection to another bot",
    () =>
      Effect.gen(function* () {
        const replyToFrontend = {
          authorId: "bot-frontend",
          authorName: "Frontend",
          authorKind: "agent" as const,
          text: "Frontend online, send any UI request my way.",
        };

        // 1. Ambiguous direct reply ("有需求找你") stays with replied bot even if noul scores are muted.
        const capturedDirect: DecisionHttpRequest[] = [];
        const direct = yield* decideChannelRoute(
          makeInput({
            replyToMessage: replyToFrontend,
            userMessage: "有需求找你",
          }),
          {
            fetcher: (req) => {
              capturedDirect.push(req);
              return jsonResponse({
                answers: {
                  member_0: { type: "noul", noul: 0.48 },
                  member_1: { type: "noul", noul: 0.1 },
                  member_2: { type: "noul", noul: 0.56 },
                  redirect: { type: "noul", noul: 0.08 },
                  primary: { type: "choice", choice: "member_2", confidence: 0.52 },
                },
              });
            },
          },
        );
        expect(direct.kind).toBe("decision");
        if (direct.kind === "decision") {
          expect(direct.targetBotIds).toEqual(["bot-frontend"]);
        }
        const parsedDirect = JSON.parse(capturedDirect[0]!.body) as {
          input: string;
          questions: Record<string, { type: string }>;
        };
        expect(parsedDirect.input).toContain("Replying to message from [agent] Frontend");
        expect(parsedDirect.questions.redirect?.type).toBe("noul");
        expect(parsedDirect.questions.multi_reply).toBeUndefined();

        // 1b. Direct reply stays single-owner even when both replied bot and lead score > 0.55.
        const directNoFanout = yield* decideChannelRoute(
          makeInput({
            replyToMessage: replyToFrontend,
            userMessage: "Can you tighten the spacing in that card too?",
          }),
          {
            fetcher: () =>
              jsonResponse({
                answers: {
                  member_0: { type: "noul", noul: 0.88 },
                  member_1: { type: "noul", noul: 0.12 },
                  member_2: { type: "noul", noul: 0.72 },
                  redirect: { type: "noul", noul: 0.05 },
                  primary: { type: "choice", choice: "member_0", confidence: 0.85 },
                },
              }),
          },
        );
        expect(directNoFanout.kind).toBe("decision");
        if (directNoFanout.kind === "decision") {
          expect(directNoFanout.targetBotIds).toEqual(["bot-frontend"]);
        }

        // 2. Quote-reply redirecting to Backend routes solely to Backend (single owner).
        const redirected = yield* decideChannelRoute(
          makeInput({
            replyToMessage: replyToFrontend,
            userMessage: "后端看下他说的接口格式",
          }),
          {
            fetcher: () =>
              jsonResponse({
                answers: {
                  member_0: { type: "noul", noul: 0.04 },
                  member_1: { type: "noul", noul: 0.97 },
                  member_2: { type: "noul", noul: 0.65 },
                  redirect: { type: "noul", noul: 0.98 },
                  primary: { type: "choice", choice: "member_1", confidence: 0.98 },
                },
              }),
          },
        );
        expect(redirected.kind).toBe("decision");
        if (redirected.kind === "decision") {
          expect(redirected.targetBotIds).toEqual(["bot-backend"]);
        }

        // 3. Upstream failure on a direct reply falls back to the replied bot instead of channel lead.
        const fallbackOnReply = yield* decideChannelRoute(
          makeInput({
            replyToMessage: replyToFrontend,
            userMessage: "有需求找你",
          }),
          {
            fetcher: () => jsonResponse({ error: "unavailable" }, 503),
          },
        );
        expect(fallbackOnReply.kind).toBe("fallback");
        if (fallbackOnReply.kind === "fallback") {
          expect(fallbackOnReply.targetBotIds).toEqual(["bot-frontend"]);
        }
      }),
  );

  it("detects explicit mentions and clamps confidence cleanly", () => {
    expect(hasExplicitBotMention("hello @Frontend!", MEMBERS)).toBe(true);
    expect(hasExplicitBotMention("hello world", MEMBERS)).toBe(false);
    expect(hasExplicitBotMention("email test@frontend.com", MEMBERS)).toBe(false);
    expect(clampConfidence(0.876)).toBe(88);
    expect(clampConfidence(1)).toBe(100);
    expect(clampConfidence(150)).toBe(100);
    expect(clampConfidence(-5)).toBe(0);
    expect(clampConfidence(Number.NaN)).toBe(0);
  });
});
