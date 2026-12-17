import { it } from "@effect/vitest";
import { ProviderInstanceId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";
import { describe, expect } from "vite-plus/test";

import {
  clampConfidence,
  decideChannelRoute,
  hasExplicitBotMention,
  resolveDecisionModelFromSettings,
  resolveEffectiveReasoningLevel,
  type DecideChannelRouteInput,
  type DecisionFetcher,
  type DecisionHttpRequest,
  type DecisionMemberBot,
  type DecisionModelEndpoint,
} from "./ChannelDecisionRouter.ts";

const MEMBERS: ReadonlyArray<DecisionMemberBot> = [
  {
    id: "bot-backend",
    name: "后端开发",
    title: "Backend Engineer",
    roleSummary: "Owns APIs, SQLite schema, Effect services, and auth.",
  },
  {
    id: "bot-frontend",
    name: "前端开发",
    title: "Frontend Engineer",
    roleSummary: "Owns React components, CSS, and client state.",
  },
  {
    id: "bot-admin",
    name: "管理员",
    title: "Tech Lead",
    roleSummary: "Coordinates architecture, reviews, and fallback triage.",
  },
];

const GEMINI_NATIVE_MODEL: DecisionModelEndpoint = {
  kind: "openaiCompatible",
  baseUrl: "https://generativelanguage.googleapis.com",
  apiKey: "gem-test-key",
  model: "gemini-2.5-flash",
  label: "Gemini Decision",
};

const OPENAI_MODEL: DecisionModelEndpoint = {
  kind: "openaiCompatible",
  baseUrl: "https://api.openai.com/v1",
  apiKey: "sk-test",
  model: "gpt-4o-mini",
  label: "OpenAI",
};

const ANTHROPIC_MODEL: DecisionModelEndpoint = {
  kind: "anthropic",
  baseUrl: "https://api.anthropic.com/v1",
  apiKey: "ant-test",
  model: "claude-3-5-haiku-latest",
  label: "Anthropic",
};

function makeInput(overrides: Partial<DecideChannelRouteInput> = {}): DecideChannelRouteInput {
  return {
    channelName: "核心研发群",
    channelTopic: "Product engineering channel",
    decisionRoutingEnabled: true,
    members: MEMBERS,
    leadAgentId: "bot-admin",
    recentMessages: [
      { authorName: "You", authorKind: "member", text: "Let's ship v2 today." },
      { authorName: "管理员", authorKind: "agent", text: "Sounds good, ready to coordinate." },
    ],
    userMessage: "请优化登录接口的 SQL 查询性能",
    model: GEMINI_NATIVE_MODEL,
    ...overrides,
  };
}

function jsonResponse(payload: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => payload,
    text: async () => JSON.stringify(payload),
  };
}

describe("ChannelDecisionRouter", () => {
  it.effect("dispatches to a single bot via Gemini native generateContent endpoint", () =>
    Effect.gen(function* () {
      const requests: DecisionHttpRequest[] = [];
      const fetcher: DecisionFetcher = async (request) => {
        requests.push(request);
        return jsonResponse({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      targetBotIds: ["bot-backend"],
                      confidence: 94,
                      reason: "SQL and login API performance belongs to the backend engineer.",
                    }),
                  },
                ],
              },
            },
          ],
        });
      };

      const outcome = yield* decideChannelRoute(makeInput(), { fetcher });

      expect(outcome.kind).toBe("decision");
      if (outcome.kind !== "decision") return;
      expect(outcome.targetBotIds).toEqual(["bot-backend"]);
      expect(outcome.targetBotNames).toEqual(["后端开发"]);
      expect(outcome.confidence).toBe(94);
      expect(outcome.modelLabel).toBe("Gemini Decision (gemini-2.5-flash)");
      expect(outcome.metadata).toEqual({
        mode: "decision",
        targetBotIds: ["bot-backend"],
        targetBotNames: ["后端开发"],
        confidence: 94,
        reason: "SQL and login API performance belongs to the backend engineer.",
        modelLabel: "Gemini Decision (gemini-2.5-flash)",
      });

      expect(requests).toHaveLength(1);
      expect(requests[0]?.url).toBe(
        "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent",
      );
      expect(requests[0]?.headers["x-goog-api-key"]).toBe("gem-test-key");
    }),
  );

  it.effect(
    "dispatches to multiple bots via OpenAI-compatible endpoint and deduplicates invalid ids",
    () =>
      Effect.gen(function* () {
        const requests: DecisionHttpRequest[] = [];
        const fetcher: DecisionFetcher = async (request) => {
          requests.push(request);
          return jsonResponse({
            choices: [
              {
                message: {
                  content: [
                    "```json",
                    JSON.stringify({
                      targetBotIds: ["bot-frontend", "bot-backend", "bot-frontend", "unknown-bot"],
                      confidence: 0.86,
                      reason: "Needs both UI layout changes and a new API field.",
                    }),
                    "```",
                  ].join("\n"),
                },
              },
            ],
          });
        };

        const outcome = yield* decideChannelRoute(
          makeInput({
            model: OPENAI_MODEL,
            userMessage: "Add a confidence badge to the UI and return confidence from the API",
          }),
          { fetcher },
        );

        expect(outcome.kind).toBe("decision");
        if (outcome.kind !== "decision") return;
        expect(outcome.targetBotIds).toEqual(["bot-frontend", "bot-backend"]);
        expect(outcome.targetBotNames).toEqual(["前端开发", "后端开发"]);
        expect(outcome.confidence).toBe(86);
        expect(requests[0]?.url).toBe("https://api.openai.com/v1/chat/completions");
        expect(requests[0]?.headers.authorization).toBe("Bearer sk-test");
      }),
  );

  it.effect("dispatches via Anthropic messages endpoint and clamps out-of-range confidence", () =>
    Effect.gen(function* () {
      const requests: DecisionHttpRequest[] = [];
      const fetcher: DecisionFetcher = async (request) => {
        requests.push(request);
        return jsonResponse({
          content: [
            {
              type: "text",
              text: JSON.stringify({
                targetBotIds: ["bot-frontend"],
                confidence: 145,
                reason: "Pure React styling tweak.",
              }),
            },
          ],
        });
      };

      const outcome = yield* decideChannelRoute(
        makeInput({
          model: ANTHROPIC_MODEL,
          userMessage: "Fix the padding on the channel composer pill bar",
        }),
        { fetcher },
      );

      expect(outcome.kind).toBe("decision");
      if (outcome.kind !== "decision") return;
      expect(outcome.targetBotIds).toEqual(["bot-frontend"]);
      expect(outcome.confidence).toBe(100);
      expect(requests[0]?.url).toBe("https://api.anthropic.com/v1/messages");
      expect(requests[0]?.headers["x-api-key"]).toBe("ant-test");
      expect(requests[0]?.headers["anthropic-version"]).toBe("2023-06-01");
    }),
  );

  it.effect("sends at most the 6 most recent messages to the decision model", () =>
    Effect.gen(function* () {
      let sentBody = "";
      const fetcher: DecisionFetcher = async (request) => {
        sentBody = request.body;
        return jsonResponse({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  targetBotIds: ["bot-backend"],
                  confidence: 90,
                  reason: "Backend task.",
                }),
              },
            },
          ],
        });
      };

      const tenMessages = Array.from({ length: 10 }, (_, index) => ({
        authorName: "You",
        authorKind: "member" as const,
        text: `message-${index + 1}`,
      }));

      yield* decideChannelRoute(
        makeInput({
          model: OPENAI_MODEL,
          recentMessages: tenMessages,
        }),
        { fetcher },
      );

      const parsed = JSON.parse(sentBody) as {
        readonly messages: ReadonlyArray<{ readonly content: string }>;
      };
      const userPayload = JSON.parse(parsed.messages[1]!.content) as {
        readonly recentMessages: ReadonlyArray<{ readonly text: string }>;
      };
      expect(userPayload.recentMessages.map((entry) => entry.text)).toEqual([
        "message-5",
        "message-6",
        "message-7",
        "message-8",
        "message-9",
        "message-10",
      ]);
    }),
  );

  it.effect(
    "bypasses decision routing on explicit @mention, serialized tag, @everyone, or recipient",
    () =>
      Effect.gen(function* () {
        let called = false;
        const fetcher: DecisionFetcher = async () => {
          called = true;
          return jsonResponse({});
        };

        const plainMention = yield* decideChannelRoute(
          makeInput({ userMessage: "@后端开发 帮我看下这个报错" }),
          { fetcher },
        );
        expect(plainMention).toEqual({ kind: "bypass", reason: "explicit-mention" });

        const tagMention = yield* decideChannelRoute(
          makeInput({ userMessage: "@[前端开发](agent:bot-frontend) 改一下按钮样式" }),
          { fetcher },
        );
        expect(tagMention).toEqual({ kind: "bypass", reason: "explicit-mention" });

        const everyoneMention = yield* decideChannelRoute(
          makeInput({ userMessage: "@everyone 同步一下进度" }),
          { fetcher },
        );
        expect(everyoneMention).toEqual({ kind: "bypass", reason: "explicit-mention" });

        const explicitRecipient = yield* decideChannelRoute(
          makeInput({ explicitRecipientAgentId: "bot-backend" }),
          { fetcher },
        );
        expect(explicitRecipient).toEqual({ kind: "bypass", reason: "explicit-recipient" });

        expect(called).toBe(false);
      }),
  );

  it.effect("does not treat email addresses as explicit @mentions", () =>
    Effect.gen(function* () {
      const fetcher: DecisionFetcher = async () =>
        jsonResponse({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  targetBotIds: ["bot-backend"],
                  confidence: 88,
                  reason: "Email delivery setup is backend.",
                }),
              },
            },
          ],
        });

      expect(hasExplicitBotMention("Send alerts to ops@example.com", MEMBERS)).toBe(false);

      const outcome = yield* decideChannelRoute(
        makeInput({
          model: OPENAI_MODEL,
          userMessage: "Configure SMTP alerts for ops@example.com",
        }),
        { fetcher },
      );
      expect(outcome.kind).toBe("decision");
    }),
  );

  it.effect("bypasses when disabled, fewer than 2 members, or no decision model configured", () =>
    Effect.gen(function* () {
      let called = false;
      const fetcher: DecisionFetcher = async () => {
        called = true;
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

      expect(called).toBe(false);
    }),
  );

  it.effect("falls back to channel lead on timeout and aborts the in-flight request", () =>
    Effect.gen(function* () {
      let aborted = false;
      const fetcher: DecisionFetcher = (request) =>
        new Promise((_resolve, reject) => {
          request.signal.addEventListener("abort", () => {
            aborted = true;
            reject(new Error("aborted"));
          });
        });

      const fiber = yield* Effect.forkChild(
        decideChannelRoute(makeInput({ timeoutMs: 4_000 }), { fetcher }),
      );
      yield* TestClock.adjust("5 seconds");
      const outcome = yield* Fiber.join(fiber);

      expect(aborted).toBe(true);
      expect(outcome.kind).toBe("fallback");
      if (outcome.kind !== "fallback") return;
      expect(outcome.targetBotIds).toEqual(["bot-admin"]);
      expect(outcome.targetBotNames).toEqual(["管理员"]);
      expect(outcome.confidence).toBe(0);
      expect(outcome.reason).toContain("timed out");
    }),
  );

  it.effect(
    "falls back to channel lead on HTTP errors and malformed output, or first member when no lead",
    () =>
      Effect.gen(function* () {
        const httpError = yield* decideChannelRoute(makeInput(), {
          fetcher: async () => jsonResponse({ error: "rate limited" }, 429),
        });
        expect(httpError.kind).toBe("fallback");
        if (httpError.kind === "fallback") {
          expect(httpError.targetBotIds).toEqual(["bot-admin"]);
          expect(httpError.reason).toContain("429");
        }

        const malformed = yield* decideChannelRoute(makeInput({ leadAgentId: null }), {
          fetcher: async () =>
            jsonResponse({
              candidates: [{ content: { parts: [{ text: "not valid json" }] } }],
            }),
        });
        expect(malformed.kind).toBe("fallback");
        if (malformed.kind === "fallback") {
          expect(malformed.targetBotIds).toEqual(["bot-backend"]);
          expect(malformed.targetBotNames).toEqual(["后端开发"]);
        }
      }),
  );

  it.effect("resolves decision model endpoint from settings only when generator is enabled", () =>
    Effect.gen(function* () {
      const generatorId = ProviderInstanceId.make("gemini-decision");
      const resolved = yield* resolveDecisionModelFromSettings({
        channelDecisionModel: {
          instanceId: generatorId,
          model: "gemini-2.5-flash",
        },
        textGenerators: {
          [generatorId]: {
            kind: "openaiCompatible",
            preset: "gemini-decision",
            label: "Gemini Decision",
            baseUrl: "https://generativelanguage.googleapis.com",
            apiKey: "secret-key",
            enabled: true,
          },
        },
      });
      expect(resolved).toEqual({
        kind: "openaiCompatible",
        baseUrl: "https://generativelanguage.googleapis.com",
        apiKey: "secret-key",
        model: "gemini-2.5-flash",
        label: "Gemini Decision",
        reasoningLevel: "auto",
      });

      const disabled = yield* resolveDecisionModelFromSettings({
        channelDecisionModel: {
          instanceId: generatorId,
          model: "gemini-2.5-flash",
        },
        textGenerators: {
          [generatorId]: {
            kind: "openaiCompatible",
            baseUrl: "https://generativelanguage.googleapis.com",
            apiKey: "secret-key",
            enabled: false,
          },
        },
      });
      expect(disabled).toBeNull();
    }),
  );

  it.effect(
    "selects minimal/low reasoning effort automatically for Gemini and retries without it on HTTP 400",
    () =>
      Effect.gen(function* () {
        expect(
          resolveEffectiveReasoningLevel({
            baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
            model: "models/gemini-3.5-flash-lite",
            reasoningLevel: "auto",
          }),
        ).toBe("minimal");
        expect(
          resolveEffectiveReasoningLevel({
            baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
            model: "models/gemini-4-neon",
            reasoningLevel: "auto",
          }),
        ).toBe("low");
        expect(
          resolveEffectiveReasoningLevel({
            baseUrl: "https://api.openai.com/v1",
            model: "gpt-4o-mini",
            reasoningLevel: "auto",
          }),
        ).toBeUndefined();

        const bodies: Array<Record<string, unknown>> = [];
        const fetcher: DecisionFetcher = async (request) => {
          const parsed = JSON.parse(request.body) as Record<string, unknown>;
          bodies.push(parsed);
          if (parsed.reasoning_effort !== undefined) {
            const payload = { error: { message: "Thinking level not supported" } };
            return {
              ok: false,
              status: 400,
              json: async () => payload,
              text: async () => JSON.stringify(payload),
            };
          }
          const okPayload = {
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    targetBotIds: ["bot-backend"],
                    confidence: 96,
                    reason: "Backend handles database queries.",
                  }),
                },
              },
            ],
          };
          return {
            ok: true,
            status: 200,
            json: async () => okPayload,
            text: async () => JSON.stringify(okPayload),
          };
        };

        const outcome = yield* decideChannelRoute(
          makeInput({
            model: {
              kind: "openaiCompatible",
              baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
              apiKey: "gemini-key",
              model: "models/gemini-4-neon",
              reasoningLevel: "minimal",
            },
          }),
          { fetcher },
        );

        expect(bodies).toHaveLength(2);
        expect(bodies[0]?.reasoning_effort).toBe("minimal");
        expect(bodies[1]?.reasoning_effort).toBeUndefined();
        expect(outcome.kind).toBe("decision");
        if (outcome.kind === "decision") {
          expect(outcome.targetBotIds).toEqual(["bot-backend"]);
        }
      }),
  );

  it("clamps and normalizes confidence values cleanly", () => {
    expect(clampConfidence(92.4)).toBe(92);
    expect(clampConfidence(0.87)).toBe(87);
    expect(clampConfidence(-10)).toBe(0);
    expect(clampConfidence(180)).toBe(100);
    expect(clampConfidence(Number.NaN)).toBe(0);
  });
});
