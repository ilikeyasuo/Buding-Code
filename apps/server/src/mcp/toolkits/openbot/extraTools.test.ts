import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { OpenBotAgentMemorySettings } from "@t3tools/contracts/openbot";
import { OpenBotBrowserProfilesAction } from "@t3tools/contracts/openbotBrowserProfiles";
import { OpenBotWhatsAppFailureNotices } from "@t3tools/contracts/openbotIntegrations";
import {
  OPENBOT_SETTING_LINK_IDS,
  OPENBOT_SETTING_LINK_ROUTES,
} from "@t3tools/contracts/openbotSettingLinks";
import { PreviewTabId } from "@t3tools/contracts/preview";
import {
  PREVIEW_AUTOMATION_SERVER_OPERATIONS,
  type PreviewAutomationRequest,
} from "@t3tools/contracts/previewAutomation";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Function from "effect/Function";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";

import * as ServerSettingsModule from "../../../serverSettings.ts";
import { ChannelViewer } from "../../../openbot/AgentAccessStore.ts";
import { OpenBotChannels } from "../../../openbot/OpenBotChannels.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { liveThreadsLayer } from "../../McpToolAccess.testkit.ts";
import * as PreviewAutomationBroker from "../../PreviewAutomationBroker.ts";
import { layerStandard as previewStandardLayer } from "../preview/handlers.ts";
import { PreviewStandardToolkit } from "../preview/tools.ts";
import {
  OPENBOT_EXTRA_TOOLS,
  OpenBotExtraToolkit,
  isPrivateOrLocalHost,
  makeOpenBotExtraLayer,
  parseDuckDuckGoHtmlResults,
  parseYouTubeTranscriptJson3,
  parseYouTubeTranscriptXml,
  searchSettingsCatalog,
  validatePublicVideoUrl,
  type ExtraFetch,
  type OpenBotExtraDeps,
} from "./extraTools.ts";

const decodeBrowserProfilesAction = Schema.decodeUnknownEffect(OpenBotBrowserProfilesAction);
const decodeWaFailureNotices = Schema.decodeUnknownEffect(OpenBotWhatsAppFailureNotices);
const decodeAgentMemorySettings = Schema.decodeUnknownEffect(OpenBotAgentMemorySettings);

const makeThreadScope = (overrides?: Partial<McpInvocationContext.McpInvocationScope>) =>
  ({
    environmentId: EnvironmentId.make("environment-1"),
    requestNamespace: "provider-session-1",
    thread: {
      threadId: ThreadId.make("thread-1"),
      providerSessionId: "provider-session-1",
      providerInstanceId: ProviderInstanceId.make("codex"),
    },
    client: undefined,
    capabilities: new Set(["preview"] as const),
    issuedAt: 1,
    ...overrides,
  }) satisfies McpInvocationContext.McpInvocationScope;

const withCodeThread = (deps?: OpenBotExtraDeps) =>
  Function.flow(
    Effect.provideService(McpInvocationContext.McpInvocationContext, makeThreadScope()),
    Effect.provide(
      Layer.mergeAll(
        liveThreadsLayer,
        McpToolAccess.HandlersLayer.layer(makeOpenBotExtraLayer(deps)),
      ),
    ),
  );

const withPreviewScope = Function.flow(
  Effect.provideService(McpInvocationContext.McpInvocationContext, makeThreadScope()),
  Effect.provide(
    Layer.mergeAll(PreviewAutomationBroker.layer, liveThreadsLayer).pipe(
      Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
    ),
  ),
);

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

const textResponse = (body: string, status = 200, contentType = "text/html") =>
  new Response(body, {
    status,
    headers: { "content-type": contentType },
  });

const invokeTool = <Name extends keyof typeof OpenBotExtraToolkit.tools>(
  toolkit: Effect.Success<typeof OpenBotExtraToolkit>,
  name: Name,
  params: Tool.Parameters<(typeof OpenBotExtraToolkit.tools)[Name]>,
) =>
  toolkit.handle(name, params as never).pipe(
    Stream.unwrap,
    Stream.runCollect,
    Effect.map((items) => items.at(-1)!),
  );

describe("OpenBot P2 Extra Tools", () => {
  it("annotates every extra tool with an OpenBot visibility gate and exports object schemas", () => {
    expect(OPENBOT_EXTRA_TOOLS).toHaveLength(25);
    const allowedPredicates: ReadonlySet<unknown> = new Set([
      McpInvocationContext.hiddenFromOutsideClients,
      McpInvocationContext.hiddenUnlessOpenBotBot,
      McpInvocationContext.hiddenUnlessOpenBotBotDm,
    ]);
    for (const tool of Object.values(OpenBotExtraToolkit.tools)) {
      const gate = Context.getOrUndefined(tool.annotations, McpSchema.EnabledWhen);
      expect(
        gate !== undefined && allowedPredicates.has(gate),
        `${tool.name} must declare an OpenBot EnabledWhen predicate`,
      ).toBe(true);
      const schema = Tool.getJsonSchema(tool) as {
        readonly type?: unknown;
        readonly anyOf?: unknown;
        readonly oneOf?: unknown;
      };
      expect(schema.type, `${tool.name} must export a top-level object schema`).toBe("object");
      expect(schema.anyOf).toBeUndefined();
      expect(schema.oneOf).toBeUndefined();
    }
  });

  describe("openbot_read_video", () => {
    it("rejects private, loopback, non-HTTPS, and unsupported video URLs", () => {
      const blocked = [
        "http://www.youtube.com/watch?v=dQw4w9WgXcQ",
        "https://localhost/watch?v=dQw4w9WgXcQ",
        "https://127.0.0.1/watch?v=dQw4w9WgXcQ",
        "https://169.254.169.254/latest/meta-data/",
        "https://10.0.0.5/video",
        "https://192.168.1.1/video",
        "https://[::1]/watch?v=dQw4w9WgXcQ",
        "https://user:pass@www.youtube.com/watch?v=dQw4w9WgXcQ",
        "https://www.youtube.com:8443/watch?v=dQw4w9WgXcQ",
        "https://example.com/video.mp4",
        "https://www.youtube.com/feed/subscriptions",
      ];
      for (const candidate of blocked) {
        const parsed = validatePublicVideoUrl(candidate);
        expect("error" in parsed, `Expected ${candidate} to be rejected`).toBe(true);
      }
      expect(isPrivateOrLocalHost("metadata.internal")).toBe(true);
      expect(isPrivateOrLocalHost("www.youtube.com")).toBe(false);
    });

    it.effect("fetches YouTube oEmbed, watch metadata, and JSON3 transcript", () => {
      const seenUrls: string[] = [];
      const mockFetch: ExtraFetch = async (input) => {
        const url = String(input);
        seenUrls.push(url);
        if (url.startsWith("https://www.youtube.com/oembed")) {
          return jsonResponse({
            title: "Effect TS Deep Dive",
            author_name: "Buding Channel",
            thumbnail_url: "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg",
          });
        }
        if (url.startsWith("https://www.youtube.com/watch?v=dQw4w9WgXcQ")) {
          const playerResponse = {
            videoDetails: {
              lengthSeconds: "212",
              shortDescription: "Learn structured concurrency in Effect.",
            },
            captions: {
              playerCaptionsTracklistRenderer: {
                captionTracks: [
                  {
                    languageCode: "en",
                    baseUrl: "https://www.youtube.com/api/timedtext?v=dQw4w9WgXcQ&lang=en",
                  },
                ],
              },
            },
          };
          return textResponse(
            `<html><script>var ytInitialPlayerResponse = ${JSON.stringify(playerResponse)};</script></html>`,
          );
        }
        if (url.startsWith("https://www.youtube.com/api/timedtext")) {
          return jsonResponse({
            events: [
              { segs: [{ utf8: "Hello everyone," }, { utf8: "welcome to Effect." }] },
              { segs: [{ utf8: "Today we build MCP tools." }] },
            ],
          });
        }
        return textResponse("not found", 404);
      };

      return Effect.gen(function* () {
        const toolkit = yield* OpenBotExtraToolkit;
        const result = yield* invokeTool(toolkit, "openbot_read_video", {
          url: "https://youtu.be/dQw4w9WgXcQ",
        });
        expect(result.isFailure).toBe(false);
        expect(result.result).toEqual({
          url: "https://youtu.be/dQw4w9WgXcQ",
          provider: "youtube",
          title: "Effect TS Deep Dive",
          author: "Buding Channel",
          duration: 212,
          description: "Learn structured concurrency in Effect.",
          thumbnailUrl: "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg",
          transcript: "Hello everyone, welcome to Effect. Today we build MCP tools.",
        });
        expect(seenUrls.some((u) => u.includes("/oembed"))).toBe(true);
        expect(seenUrls.some((u) => u.includes("/api/timedtext"))).toBe(true);
      }).pipe(withCodeThread({ fetch: mockFetch }));
    });

    it.effect(
      "ignores SSRF captionTrack baseUrl and falls back to safe YouTube XML timedtext",
      () => {
        const seenUrls: string[] = [];
        const mockFetch: ExtraFetch = async (input) => {
          const url = String(input);
          seenUrls.push(url);
          if (url.startsWith("https://www.youtube.com/oembed")) {
            return jsonResponse({ title: "Safe Video", author_name: "Author" });
          }
          if (url.startsWith("https://www.youtube.com/watch?v=abc123XYZ")) {
            const playerResponse = {
              captions: {
                playerCaptionsTracklistRenderer: {
                  captionTracks: [
                    {
                      languageCode: "en",
                      baseUrl: "http://127.0.0.1:8080/internal-secret",
                    },
                  ],
                },
              },
            };
            return textResponse(
              `<script>var ytInitialPlayerResponse = ${JSON.stringify(playerResponse)};</script>`,
            );
          }
          if (url.startsWith("https://www.youtube.com/api/timedtext")) {
            return textResponse(
              `<transcript><text start="0">Line &amp; one</text><text start="2">Line two</text></transcript>`,
              200,
              "application/xml",
            );
          }
          return textResponse("not found", 404);
        };

        return Effect.gen(function* () {
          const toolkit = yield* OpenBotExtraToolkit;
          const result = yield* invokeTool(toolkit, "openbot_read_video", {
            url: "https://www.youtube.com/watch?v=abc123XYZ",
          });
          expect(result.isFailure).toBe(false);
          expect(result.result).toMatchObject({
            title: "Safe Video",
            transcript: "Line & one Line two",
          });
          expect(seenUrls.some((u) => u.includes("127.0.0.1"))).toBe(false);
        }).pipe(withCodeThread({ fetch: mockFetch }));
      },
    );

    it.effect("fetches Vimeo oEmbed metadata and rejects private URLs cleanly", () => {
      const mockFetch: ExtraFetch = async (input) => {
        const url = String(input);
        if (url.startsWith("https://vimeo.com/api/oembed.json")) {
          return jsonResponse({
            title: "Vimeo Short Film",
            author_name: "Director",
            duration: 95,
            description: "A short film.",
            thumbnail_url: "https://i.vimeocdn.com/video/123.jpg",
          });
        }
        return textResponse("not found", 404);
      };

      return Effect.gen(function* () {
        const toolkit = yield* OpenBotExtraToolkit;
        const ok = yield* invokeTool(toolkit, "openbot_read_video", {
          url: "https://vimeo.com/123456789",
        });
        expect(ok.isFailure).toBe(false);
        expect(ok.result).toEqual({
          url: "https://vimeo.com/123456789",
          provider: "vimeo",
          title: "Vimeo Short Film",
          author: "Director",
          duration: 95,
          description: "A short film.",
          thumbnailUrl: "https://i.vimeocdn.com/video/123.jpg",
        });

        const rejected = yield* invokeTool(toolkit, "openbot_read_video", {
          url: "http://127.0.0.1:3000/video",
        });
        expect(rejected.isFailure).toBe(true);
      }).pipe(withCodeThread({ fetch: mockFetch }));
    });

    it("parses JSON3 and XML transcripts safely", () => {
      expect(
        parseYouTubeTranscriptJson3(JSON.stringify({ events: [{ segs: [{ utf8: "Hi" }] }] })),
      ).toBe("Hi");
      expect(parseYouTubeTranscriptJson3("not-json")).toBeUndefined();
      expect(parseYouTubeTranscriptXml(`<text start="0">Hello &quot;World&quot;</text>`)).toBe(
        'Hello "World"',
      );
    });
  });

  describe("openbot_web_search", () => {
    it.effect("parses DuckDuckGo HTML results, unwraps uddg links, and respects maxResults", () => {
      const html = `
        <div class="result">
          <a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Feffect.website%2Fdocs">Effect &amp; TypeScript Docs</a>
          <a class="result__snippet">Build <b>type-safe</b> apps with Effect.</a>
        </div>
        <div class="result">
          <a class="result__a" href="https://effect.website/docs">Duplicate Link</a>
          <div class="result__snippet">Should be deduplicated.</div>
        </div>
        <div class="result">
          <a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fvitest.dev%2F">Vitest</a>
          <span class="result__snippet">Blazing fast unit test framework.</span>
        </div>
        <div class="result">
          <a class="result__a" href="https://nodejs.org/">Node.js</a>
          <a class="result__snippet">JavaScript runtime.</a>
        </div>
      `;
      const mockFetch: ExtraFetch = async () => textResponse(html);

      return Effect.gen(function* () {
        const toolkit = yield* OpenBotExtraToolkit;
        const res = yield* invokeTool(toolkit, "openbot_web_search", {
          query: "effect typescript",
          maxResults: 2,
        });
        expect(res.isFailure).toBe(false);
        expect(res.result).toEqual({
          query: "effect typescript",
          source: "duckduckgo-html",
          results: [
            {
              title: "Effect & TypeScript Docs",
              url: "https://effect.website/docs",
              snippet: "Build type-safe apps with Effect.",
            },
            {
              title: "Vitest",
              url: "https://vitest.dev/",
              snippet: "Blazing fast unit test framework.",
            },
          ],
        });
      }).pipe(withCodeThread({ fetch: mockFetch }));
    });

    it.effect("falls back to DuckDuckGo Instant Answer API when HTML returns no results", () => {
      const mockFetch: ExtraFetch = async (input) => {
        const url = String(input);
        if (url.includes("html.duckduckgo.com")) {
          return textResponse("rate limited", 503);
        }
        return jsonResponse({
          Heading: "TypeScript",
          AbstractURL: "https://www.typescriptlang.org/",
          AbstractText: "TypeScript is a strongly typed programming language.",
          RelatedTopics: [
            {
              FirstURL: "https://duckduckgo.com/JavaScript",
              Text: "JavaScript - High-level programming language.",
            },
          ],
        });
      };

      return Effect.gen(function* () {
        const toolkit = yield* OpenBotExtraToolkit;
        const res = yield* invokeTool(toolkit, "openbot_web_search", {
          query: "typescript",
          maxResults: 5,
        });
        expect(res.isFailure).toBe(false);
        expect(res.result).toEqual({
          query: "typescript",
          source: "duckduckgo-instant",
          results: [
            {
              title: "TypeScript",
              url: "https://www.typescriptlang.org/",
              snippet: "TypeScript is a strongly typed programming language.",
            },
            {
              title: "JavaScript",
              url: "https://duckduckgo.com/JavaScript",
              snippet: "High-level programming language.",
            },
          ],
        });
      }).pipe(withCodeThread({ fetch: mockFetch }));
    });

    it("ignores non-http(s) links in HTML parser", () => {
      const parsed = parseDuckDuckGoHtmlResults(
        `<a class="result__a" href="javascript:alert(1)">Bad</a><a class="result__snippet">x</a>`,
        5,
      );
      expect(parsed).toEqual([]);
    });
  });

  describe("openbot_show_setting", () => {
    it.effect("returns accurate settings deep links for common topics", () =>
      Effect.gen(function* () {
        const toolkit = yield* OpenBotExtraToolkit;

        const theme = yield* invokeTool(toolkit, "openbot_show_setting", { query: "dark theme" });
        expect(theme.isFailure).toBe(false);
        expect(theme.result).toMatchObject({
          matches: expect.arrayContaining([
            expect.objectContaining({ id: "appearance", route: "/settings/appearance" }),
          ]),
        });
        expect("matches" in theme.result && theme.result.matches[0]?.route).toBe(
          "/settings/appearance",
        );

        const slack = yield* invokeTool(toolkit, "openbot_show_setting", {
          query: "external channels slack",
        });
        expect(slack.isFailure).toBe(false);
        expect("matches" in slack.result && slack.result.matches[0]?.route).toBe(
          "/settings/channels",
        );

        const mcp = yield* invokeTool(toolkit, "openbot_show_setting", { query: "mcp servers" });
        expect(mcp.isFailure).toBe(false);
        expect("matches" in mcp.result && mcp.result.matches[0]?.route).toBe("/settings/tools");

        const vault = yield* invokeTool(toolkit, "openbot_show_setting", {
          query: "vault api keys",
        });
        expect(vault.isFailure).toBe(false);
        expect("matches" in vault.result && vault.result.matches[0]?.route).toBe(
          "/settings/secrets",
        );

        const remote = yield* invokeTool(toolkit, "openbot_show_setting", {
          query: "tailscale remote",
        });
        expect(remote.isFailure).toBe(false);
        expect("matches" in remote.result && remote.result.matches[0]?.route).toBe(
          "/settings/remote-control",
        );

        expect(searchSettingsCatalog("all", 3)).toHaveLength(3);

        // Canonical SettingLinkId inline card protocol (CT-13 — matches all 59 upstream OpenBot SETTING_LINK_SCOPES keys)
        expect(OPENBOT_SETTING_LINK_IDS).toHaveLength(59);
        const backdrop = yield* invokeTool(toolkit, "openbot_show_setting", {
          settingId: "appearance.chat-backdrop",
        });
        expect(backdrop.isFailure).toBe(false);
        expect(backdrop.result).toMatchObject({
          settingId: "appearance.chat-backdrop",
          card: {
            itemType: "setting-link:appearance.chat-backdrop",
            settingId: "appearance.chat-backdrop",
            scope: "app",
            route: "/settings/appearance",
          },
        });
        const proactivity = yield* invokeTool(toolkit, "openbot_show_setting", {
          settingId: "proactivity.enabled",
        });
        expect(proactivity.isFailure).toBe(false);
        expect(proactivity.result).toMatchObject({
          card: {
            itemType: "setting-link:proactivity.enabled",
            scope: "app",
          },
        });
        const builtinMem = yield* invokeTool(toolkit, "openbot_show_setting", {
          settingId: "agent.builtin-memory",
        });
        expect(builtinMem.isFailure).toBe(false);
        expect(builtinMem.result).toMatchObject({
          card: {
            itemType: "setting-link:agent.builtin-memory",
            scope: "agent",
          },
        });
      }).pipe(withCodeThread()),
    );
  });

  describe("request_link_payment & Module 3 contract schemas (CT-9, CT-15, CT-16, CT-17)", () => {
    it.effect(
      "enforces Link connection, https merchantUrl, and live Link virtual card provisioning",
      () =>
        Effect.gen(function* () {
          let linkConnected = false;
          let nextOutcome:
            | {
                readonly status: "approved";
                readonly cardId: string;
                readonly brand: string | null;
                readonly last4: string;
                readonly expMonth: number;
                readonly expYear: number;
                readonly validUntil: string | null;
              }
            | {
                readonly status: "denied" | "expired" | "requires_action" | "failed";
                readonly detail: string | null;
              } = {
            status: "approved",
            cardId: "link:sr_live_123",
            brand: "visa",
            last4: "4242",
            expMonth: 12,
            expYear: 2029,
            validUntil: "2029-12-31T23:59:59Z",
          };
          const receivedRequests: Array<unknown> = [];
          const fakeChannels = {
            bindBotDmOrchestrator: () => {},
            vault: {
              snapshot: () => ({
                linkAccount: {
                  state: linkConnected ? "connected" : "disconnected",
                  email: linkConnected ? "buyer@example.com" : null,
                  error: null,
                },
              }),
              requestLinkPayment: (req: unknown) => {
                receivedRequests.push(req);
                return Effect.succeed(nextOutcome);
              },
            },
            bots: { get: () => undefined },
          };
          const layer = McpToolAccess.HandlersLayer.layer(makeOpenBotExtraLayer()).pipe(
            Layer.provideMerge(liveThreadsLayer),
            Layer.provideMerge(Layer.succeed(OpenBotChannels, fakeChannels as never)),
          );
          const contextText =
            "Purchasing 1 annual Pro developer subscription for the engineering team workspace on Acme Cloud as requested by the user.";
          yield* Effect.gen(function* () {
            const toolkit = yield* OpenBotExtraToolkit;
            // 1. Disconnected Link refuses
            const disconnectedRes = yield* invokeTool(toolkit, "request_link_payment", {
              amount: 4900,
              currency: "usd",
              merchantName: "Acme Cloud",
              merchantUrl: "https://acme.example.com/checkout",
              context: contextText,
            });
            expect(disconnectedRes.isFailure).toBe(true);
            expect(receivedRequests).toHaveLength(0);

            // 2. Non-HTTPS URL refuses
            linkConnected = true;
            const httpRes = yield* invokeTool(toolkit, "request_link_payment", {
              amount: 4900,
              merchantName: "Acme Cloud",
              merchantUrl: "http://acme.example.com/checkout",
              context: contextText,
            });
            expect(httpRes.isFailure).toBe(true);
            expect(receivedRequests).toHaveLength(0);

            // 3. Connected + approved returns provisioned link:<spendId> card summary (never PAN/CVC)
            const approvedRes = yield* invokeTool(toolkit, "request_link_payment", {
              amount: 4900,
              currency: "usd",
              merchantName: "Acme Cloud",
              merchantUrl: "https://acme.example.com/checkout",
              context: contextText,
            });
            expect(approvedRes.isFailure).toBe(false);
            expect(approvedRes.result).toMatchObject({
              approved: true,
              status: "approved",
              amount: 4900,
              currency: "USD",
              merchantName: "Acme Cloud",
              cardId: "link:sr_live_123",
              brand: "visa",
              last4: "4242",
              expMonth: 12,
              expYear: 2029,
            });
            expect(receivedRequests).toHaveLength(1);

            // 4. Denied outcome returns approved: false with OpenBot next guidance
            nextOutcome = { status: "denied", detail: null };
            const deniedRes = yield* invokeTool(toolkit, "request_link_payment", {
              amount: 4900,
              currency: "usd",
              merchantName: "Acme Cloud",
              merchantUrl: "https://acme.example.com/checkout",
              context: contextText,
            });
            expect(deniedRes.isFailure).toBe(false);
            expect(deniedRes.result).toMatchObject({
              approved: false,
              status: "denied",
            });
          }).pipe(
            Effect.provideService(McpInvocationContext.McpInvocationContext, makeThreadScope()),
            Effect.provide(layer),
          );

          // CT-15: proxy address up to 2048 chars allowed
          const longAddr = `http://proxy.example.test:8080/${"a".repeat(2000)}`;
          expect(longAddr.length).toBeLessThanOrEqual(2048);
          expect(
            yield* decodeBrowserProfilesAction({
              _tag: "saveProxy",
              address: longAddr,
            }),
          ).toMatchObject({ _tag: "saveProxy", address: longAddr });

          // CT-16: WhatsApp failure notices language restricted to 18 OpenBot locales
          expect(
            yield* decodeWaFailureNotices({
              privateGroups: true,
              language: "zh-Hant",
            }),
          ).toEqual({ privateGroups: true, language: "zh-Hant" });
          const invalidLocale = yield* decodeWaFailureNotices({
            privateGroups: true,
            language: "xx-invalid",
          }).pipe(Effect.result);
          expect(invalidLocale._tag).toBe("Failure");

          // CT-17: OpenBotAgentMemorySettings accepts signedIn, selfHosted, accountName
          expect(
            yield* decodeAgentMemorySettings({
              mode: "hindsight",
              mcpServerId: null,
              localHindsightUrl: "http://localhost:8888/mcp",
              bankId: "team-bank",
              hasApiKey: true,
              signedIn: true,
              selfHosted: true,
              accountName: "http://localhost:8888/mcp",
            }),
          ).toMatchObject({ signedIn: true, selfHosted: true });
        }),
    );
  });

  describe("openbot_test_mcp_server", () => {
    it.effect(
      "probes HTTP MCP servers for reachability, auth, OPTIONS fallback, and errors",
      () => {
        const mockFetch: ExtraFetch = async (input, init) => {
          const url = String(input);
          if (url === "https://ok.example.com/mcp") {
            return jsonResponse({
              jsonrpc: "2.0",
              id: "probe-1",
              result: { serverInfo: { name: "Linear MCP" } },
            });
          }
          if (url === "https://auth.example.com/mcp") {
            return textResponse("Unauthorized", 401);
          }
          if (url === "https://options.example.com/mcp") {
            return init?.method === "OPTIONS"
              ? new Response(null, { status: 204 })
              : textResponse("Method Not Allowed", 405);
          }
          throw new Error("ECONNREFUSED");
        };

        return Effect.gen(function* () {
          const toolkit = yield* OpenBotExtraToolkit;

          const ok = yield* invokeTool(toolkit, "openbot_test_mcp_server", {
            url: "https://ok.example.com/mcp",
          });
          expect(ok.isFailure).toBe(false);
          expect(ok.result).toMatchObject({
            ok: true,
            status: "reachable",
            message: expect.stringContaining("Linear MCP"),
          });

          const auth = yield* invokeTool(toolkit, "openbot_test_mcp_server", {
            url: "https://auth.example.com/mcp",
          });
          expect(auth.isFailure).toBe(false);
          expect(auth.result).toMatchObject({
            ok: false,
            status: "needs_auth",
            needsAuth: true,
          });

          const opt = yield* invokeTool(toolkit, "openbot_test_mcp_server", {
            url: "https://options.example.com/mcp",
          });
          expect(opt.isFailure).toBe(false);
          expect(opt.result).toMatchObject({ ok: true, status: "reachable" });

          const down = yield* invokeTool(toolkit, "openbot_test_mcp_server", {
            url: "https://down.example.com/mcp",
          });
          expect(down.isFailure).toBe(false);
          expect(down.result).toMatchObject({
            ok: false,
            status: "unreachable",
            message: expect.stringContaining("ECONNREFUSED"),
          });

          const missingArgs = yield* invokeTool(toolkit, "openbot_test_mcp_server", {});
          expect(missingArgs.isFailure).toBe(true);
        }).pipe(withCodeThread({ fetch: mockFetch }));
      },
    );

    it.effect("probes stdio command existence and resolves configured serverId", () => {
      const mockFetch: ExtraFetch = async () => jsonResponse({ result: {} });
      const mockCheckCommand = async (cmd: string) =>
        cmd === "npx" ? { found: true, resolvedPath: "/usr/local/bin/npx" } : { found: false };

      const testSettings = ServerSettingsModule.layerTest({
        mcpServers: {
          github: {
            enabled: true,
            transport: { type: "stdio", command: "npx", args: ["-y", "mcp-github"], env: [] },
          },
          remote: {
            enabled: true,
            transport: { type: "http", url: "https://remote.example.com/mcp", headers: [] },
          },
        },
      });

      return Effect.gen(function* () {
        const toolkit = yield* OpenBotExtraToolkit;

        const foundCmd = yield* invokeTool(toolkit, "openbot_test_mcp_server", { command: "npx" });
        expect(foundCmd.result).toEqual({
          ok: true,
          status: "executable_found",
          message: 'Found executable "npx" at /usr/local/bin/npx.',
        });

        const missingCmd = yield* invokeTool(toolkit, "openbot_test_mcp_server", {
          command: "nonexistent-mcp-bin",
        });
        expect(missingCmd.result).toMatchObject({
          ok: false,
          status: "executable_not_found",
        });

        const byStdioId = yield* invokeTool(toolkit, "openbot_test_mcp_server", {
          serverId: "github",
        });
        expect(byStdioId.result).toMatchObject({ ok: true, status: "executable_found" });

        const byHttpId = yield* invokeTool(toolkit, "openbot_test_mcp_server", {
          serverId: "remote",
        });
        expect(byHttpId.result).toMatchObject({ ok: true, status: "reachable" });

        const unknownId = yield* invokeTool(toolkit, "openbot_test_mcp_server", {
          serverId: "missing",
        });
        expect(unknownId.result).toMatchObject({ ok: false, status: "not_found" });
      }).pipe(
        Effect.provide(testSettings),
        withCodeThread({ fetch: mockFetch, checkCommand: mockCheckCommand }),
      );
    });
  });

  describe("openbot_acknowledge_request & openbot_ask_ui", () => {
    it.effect(
      "blocks for user confirmation on openbot_acknowledge_request and fails closed without askUi",
      () =>
        Effect.gen(function* () {
          const noCardToolkit = yield* OpenBotExtraToolkit;
          const refusedAck = yield* invokeTool(noCardToolkit, "openbot_acknowledge_request", {
            summary: "Migrate settings routes",
            steps: ["Audit existing routes"],
          });
          expect(refusedAck.isFailure).toBe(true);

          const answeredLayer = makeOpenBotExtraLayer({
            askUi: {
              requestInput: () =>
                Effect.succeed({
                  status: "answered",
                  requestId: "req-ack-1",
                  actionId: "start",
                  values: {},
                }),
            },
          });
          const ack = yield* Effect.gen(function* () {
            const toolkit = yield* OpenBotExtraToolkit;
            return yield* invokeTool(toolkit, "openbot_acknowledge_request", {
              summary: "Migrate settings routes",
              steps: ["Audit existing routes", "Update navigation", "Run typecheck"],
              estimatedMinutes: 5,
            });
          }).pipe(Effect.provide(McpToolAccess.HandlersLayer.layer(answeredLayer)));
          expect(ack.isFailure).toBe(false);
          expect(ack.result).toEqual({
            status: "answered",
            requestId: "req-ack-1",
            actionId: "start",
            summary: "Migrate settings routes",
            steps: ["Audit existing routes", "Update navigation", "Run typecheck"],
            estimatedMinutes: 5,
            formatted:
              "**Plan:** Migrate settings routes\n\n1. Audit existing routes\n2. Update navigation\n3. Run typecheck\n\n_Estimated time: ~5 min_",
          });
        }).pipe(withCodeThread()),
    );

    it.effect(
      "blocks for structured ask_ui response, rejects duplicate field ids, and fails closed without askUi",
      () =>
        Effect.gen(function* () {
          const noCardToolkit = yield* OpenBotExtraToolkit;
          const refusedPrompt = yield* invokeTool(noCardToolkit, "openbot_ask_ui", {
            title: "Deploy to production?",
            message: "Choose target region and confirm deployment.",
          });
          expect(refusedPrompt.isFailure).toBe(true);

          let capturedAskUiInput: unknown = null;
          const answeredLayer = makeOpenBotExtraLayer({
            askUi: {
              requestInput: (req) => {
                capturedAskUiInput = req;
                return Effect.succeed({
                  status: "answered",
                  requestId: "req-ui-1",
                  actionId: "confirm",
                  values: { region: "us-east-1", reason: "v2.0" },
                });
              },
            },
          });
          const prompt = yield* Effect.gen(function* () {
            const toolkit = yield* OpenBotExtraToolkit;
            return yield* invokeTool(toolkit, "openbot_ask_ui", {
              title: "Deploy to production?",
              message: "Choose target region and confirm deployment.",
              danger: true,
              preview: "diff --git a/deploy.yml b/deploy.yml",
              confirmHold: 1200,
              allowText: false,
              actions: [
                { id: "confirm", label: "Deploy", style: "danger", confirm: true },
                { id: "cancel", label: "Later", style: "ghost" },
              ],
              fields: [
                {
                  id: "region",
                  label: "Region",
                  options: ["us-east-1", "eu-west-1"],
                  required: true,
                },
                { id: "reason", label: "Release note" },
              ],
            });
          }).pipe(Effect.provide(McpToolAccess.HandlersLayer.layer(answeredLayer)));
          expect(capturedAskUiInput).toMatchObject({
            preview: "diff --git a/deploy.yml b/deploy.yml",
            confirmHold: 1200,
            allowText: false,
            actions: [
              { id: "confirm", label: "Deploy", style: "danger", confirm: true },
              { id: "cancel", label: "Later", style: "ghost" },
            ],
          });
          expect(prompt.isFailure).toBe(false);
          expect(prompt.result).toEqual({
            kind: "ask_ui",
            status: "answered",
            requestId: "req-ui-1",
            actionId: "confirm",
            values: { region: "us-east-1", reason: "v2.0" },
            title: "Deploy to production?",
            message: "Choose target region and confirm deployment.",
            danger: true,
            fields: [
              {
                id: "region",
                label: "Region",
                kind: "select",
                options: ["us-east-1", "eu-west-1"],
                required: true,
              },
              {
                id: "reason",
                label: "Release note",
                kind: "text",
                required: false,
              },
            ],
          });

          const dup = yield* invokeTool(noCardToolkit, "openbot_ask_ui", {
            title: "Duplicate",
            message: "Duplicate ids",
            fields: [
              { id: "x", label: "First" },
              { id: "x", label: "Second" },
            ],
          });
          expect(dup.isFailure).toBe(true);
        }).pipe(withCodeThread()),
    );
  });

  it("aligns every canonical setting link hash anchor to real settingsSearch routes", () => {
    expect(OPENBOT_SETTING_LINK_ROUTES["notifications.desktop"]).toBe(
      "/settings/general#thread-notifications",
    );
    expect(OPENBOT_SETTING_LINK_ROUTES["updates.track"]).toBe("/settings/about#update-track");
    expect(OPENBOT_SETTING_LINK_ROUTES["voice.dictation-language"]).toBe(
      "/settings/voice#speech-language",
    );
    expect(OPENBOT_SETTING_LINK_ROUTES["app.keep-awake"]).toBe(
      "/settings/maintenance#keep-awake-while-agents-work",
    );
    expect(OPENBOT_SETTING_LINK_ROUTES["appearance.chat-backdrop"]).toBe("/settings/appearance");
    for (const id of OPENBOT_SETTING_LINK_IDS) {
      expect(OPENBOT_SETTING_LINK_ROUTES[id]).toMatch(/^\/settings\/[a-z0-9-]+(#[a-z0-9-]+)?$/u);
    }
  });
});

describe("Preview batch tools: preview_fill_fields & preview_run_script", () => {
  it.effect(
    "preview_fill_fields fills ordinary fields sequentially and refuses password/card fields",
    () =>
      Effect.gen(function* () {
        const scope = yield* McpInvocationContext.McpInvocationContext;
        const broker = yield* PreviewAutomationBroker.PreviewAutomationBroker;
        const connected = yield* Deferred.make<void>();
        const tabId = PreviewTabId.make("tab-fill");
        const requests: PreviewAutomationRequest[] = [];

        const events = yield* broker.connect({
          clientId: "client-fill",
          environmentId: scope.environmentId,
          supportedOperations: PREVIEW_AUTOMATION_SERVER_OPERATIONS,
        });
        yield* Stream.runForEach(events, (event) => {
          if (event.type === "connected") return Deferred.succeed(connected, undefined);
          requests.push(event.request);
          if (event.request.operation === "status") {
            return broker.respond({
              clientId: "client-fill",
              connectionId: event.connectionId,
              requestId: event.request.requestId,
              ok: true,
              result: {
                available: true,
                visible: true,
                tabId,
                url: "https://app.example.com/profile",
                title: "Profile",
                loading: false,
              },
            });
          }
          if (event.request.operation === "evaluate") {
            const expr = String((event.request.input as { expression?: string }).expression ?? "");
            return broker.respond({
              clientId: "client-fill",
              connectionId: event.connectionId,
              requestId: event.request.requestId,
              ok: true,
              result: expr.includes("#field-2") ? "password" : "ok",
            });
          }
          return broker.respond({
            clientId: "client-fill",
            connectionId: event.connectionId,
            requestId: event.request.requestId,
            ok: true,
            result: {},
          });
        }).pipe(Effect.forkScoped);

        yield* Deferred.await(connected);
        const toolkit = yield* PreviewStandardToolkit.pipe(
          Effect.provide(McpToolAccess.HandlersLayer.layer(previewStandardLayer)),
        );

        const passwordBlocked = yield* toolkit
          .handle("preview_fill_fields", {
            tabId,
            fields: [{ selector: "input[name=password]", value: "hunter2" }],
          })
          .pipe(Stream.unwrap, Stream.runCollect, Effect.flip);
        expect(passwordBlocked.message).toContain("submit_secret");

        const cardBlocked = yield* toolkit
          .handle("preview_fill_fields", {
            tabId,
            fields: [{ selector: "#card-number", value: "4111111111111111" }],
          })
          .pipe(Stream.unwrap, Stream.runCollect, Effect.flip);
        expect(cardBlocked.message).toContain("fill_card");

        const fillResults = yield* toolkit
          .handle("preview_fill_fields", {
            tabId,
            fields: [
              { locator: "aria-ref=e1", value: "Alice" },
              { selector: "#field-2", value: "should-not-type" },
              { selector: "#email", value: "alice@example.com", clear: false },
            ],
          })
          .pipe(Stream.unwrap, Stream.runCollect);

        expect(fillResults.at(-1)?.result).toEqual({
          filledCount: 2,
          results: [
            { index: 0, ok: true },
            {
              index: 1,
              ok: false,
              error:
                "Refused password or one-time code fields are not allowed in preview_fill_fields. Use `submit_secret` instead.",
            },
            { index: 2, ok: true },
          ],
          toolIcon: { _tag: "website", pageUrl: "https://app.example.com/profile" },
        });

        const typeOps = requests.filter((req) => req.operation === "type");
        expect(typeOps.map((req) => req.input)).toEqual([
          { text: "Alice", clear: true, locator: "aria-ref=e1" },
          { text: "alice@example.com", clear: false, selector: "#email" },
        ]);
      }).pipe(withPreviewScope),
  );

  it.effect(
    "preview_run_script batches structured steps and stops on first failure by default",
    () =>
      Effect.gen(function* () {
        const scope = yield* McpInvocationContext.McpInvocationContext;
        const broker = yield* PreviewAutomationBroker.PreviewAutomationBroker;
        const connected = yield* Deferred.make<void>();
        const tabId = PreviewTabId.make("tab-script");
        const requests: PreviewAutomationRequest[] = [];

        const events = yield* broker.connect({
          clientId: "client-script",
          environmentId: scope.environmentId,
          supportedOperations: PREVIEW_AUTOMATION_SERVER_OPERATIONS,
        });
        yield* Stream.runForEach(events, (event) => {
          if (event.type === "connected") return Deferred.succeed(connected, undefined);
          requests.push(event.request);
          if (event.request.operation === "status") {
            return broker.respond({
              clientId: "client-script",
              connectionId: event.connectionId,
              requestId: event.request.requestId,
              ok: true,
              result: {
                available: true,
                visible: true,
                tabId,
                url: "https://app.example.com/search",
                title: "Search",
                loading: false,
              },
            });
          }
          if (event.request.operation === "select") {
            return broker.respond({
              clientId: "client-script",
              connectionId: event.connectionId,
              requestId: event.request.requestId,
              ok: true,
              result: { selected: ["recent"] },
            });
          }
          if (
            event.request.operation === "click" &&
            (event.request.input as { selector?: string }).selector === "#missing"
          ) {
            return broker.respond({
              clientId: "client-script",
              connectionId: event.connectionId,
              requestId: event.request.requestId,
              ok: false,
              error: {
                _tag: "PreviewAutomationExecutionError",
                message: "Element #missing not found",
                detail: { reason: "Element #missing not found" },
              },
            });
          }
          return broker.respond({
            clientId: "client-script",
            connectionId: event.connectionId,
            requestId: event.request.requestId,
            ok: true,
            result: {},
          });
        }).pipe(Effect.forkScoped);

        yield* Deferred.await(connected);
        const toolkit = yield* PreviewStandardToolkit.pipe(
          Effect.provide(McpToolAccess.HandlersLayer.layer(previewStandardLayer)),
        );

        const flowOut = yield* toolkit
          .handle("preview_run_script", {
            tabId,
            steps: [
              { action: "click", locator: "aria-ref=search-box" },
              { action: "type", locator: "aria-ref=search-box", text: "buding", clear: true },
              { action: "press", key: "Enter" },
              { action: "select", selector: "#sort", values: ["recent"] },
              { action: "scroll", deltaY: 400 },
              { action: "waitFor", waitText: "Results", timeoutMs: 3000 },
            ],
          })
          .pipe(Stream.unwrap, Stream.runCollect);

        expect(flowOut.at(-1)?.result).toEqual({
          ok: true,
          completedSteps: 6,
          totalSteps: 6,
          results: [
            { index: 0, action: "click", ok: true },
            { index: 1, action: "type", ok: true },
            { index: 2, action: "press", ok: true },
            { index: 3, action: "select", ok: true, selected: ["recent"] },
            { index: 4, action: "scroll", ok: true },
            { index: 5, action: "waitFor", ok: true },
          ],
          toolIcon: { _tag: "website", pageUrl: "https://app.example.com/search" },
        });

        const stopOut = yield* toolkit
          .handle("preview_run_script", {
            tabId,
            steps: [
              { action: "click", selector: "#missing" },
              { action: "press", key: "Enter" },
            ],
          })
          .pipe(Stream.unwrap, Stream.runCollect);

        expect(stopOut.at(-1)?.result).toEqual({
          ok: false,
          completedSteps: 0,
          totalSteps: 2,
          results: [
            {
              index: 0,
              action: "click",
              ok: false,
              error: "Preview automation click failed on client client-script.",
            },
          ],
          toolIcon: { _tag: "website", pageUrl: "https://app.example.com/search" },
        });

        const invalidStep = yield* toolkit
          .handle("preview_run_script", {
            tabId,
            steps: [{ action: "waitFor" }],
          })
          .pipe(Stream.unwrap, Stream.runCollect, Effect.flip);
        expect(invalidStep.message).toContain("waitFor");
      }).pipe(withPreviewScope),
  );

  describe("openbot_send_gmail_draft security gate", () => {
    it.effect(
      "blocks sending when email is disabled and gates on send confirmation card when in ask mode",
      () => {
        let emailEnabled = false;
        let sendsWithoutAsking = false;
        let nextConfirmation: "send" | "cancel" = "cancel";
        const confirmationCalls: Array<{
          to: readonly string[];
          subject: string;
          mode?: string;
        }> = [];
        const sentDrafts: string[] = [];

        const fakeChannels = {
          bots: { forProject: () => undefined },
          bindBotDmOrchestrator: () => {},
          email: {
            snapshot: () =>
              Effect.succeed({
                enabled: emailEnabled,
                overview: { accounts: [{ id: "acc-1", address: "owner@example.com" }] },
              }),
            emailTools: {
              sendsWithoutAsking: () => Effect.succeed(sendsWithoutAsking),
            },
            requestSendConfirmation: (input: {
              to: readonly string[];
              subject: string;
              body: string;
              mode?: string;
            }) =>
              Effect.sync(() => {
                confirmationCalls.push({
                  to: input.to,
                  subject: input.subject,
                  ...(input.mode !== undefined ? { mode: input.mode } : {}),
                });
                return {
                  decision: nextConfirmation,
                  subject: input.subject,
                  body: input.body,
                };
              }),
            action: (input: { _tag: string; draft?: { uid: number } }) =>
              Effect.sync(() => {
                if (input._tag === "send" && input.draft !== undefined) {
                  sentDrafts.push(String(input.draft.uid));
                }
                return { _tag: "sent" as const, messageId: "gmail-sent-1" };
              }),
          },
        };

        const layer = Layer.mergeAll(
          liveThreadsLayer,
          McpToolAccess.HandlersLayer.layer(makeOpenBotExtraLayer()),
        ).pipe(Layer.provideMerge(Layer.succeed(OpenBotChannels, fakeChannels as never)));

        return Effect.gen(function* () {
          const toolkit = yield* OpenBotExtraToolkit;

          // 1. Disabled email center refuses immediately without sending or confirming.
          const disabledRes = yield* invokeTool(toolkit, "openbot_send_gmail_draft", {
            accountId: "acc-1",
            folderPath: "[Gmail]/Drafts",
            uid: 101,
            to: ["alice@example.com"],
            subject: "Launch update",
            text: "Ready to launch.",
          });
          expect(disabledRes.isFailure).toBe(true);
          expect(sentDrafts).toEqual([]);
          expect(confirmationCalls).toEqual([]);

          // 2. Enabled in ask mode: cancel stops send and returns cancelled: true.
          emailEnabled = true;
          nextConfirmation = "cancel";
          const cancelledRes = yield* invokeTool(toolkit, "openbot_send_gmail_draft", {
            accountId: "acc-1",
            folderPath: "[Gmail]/Drafts",
            uid: 101,
            to: ["alice@example.com"],
            subject: "Launch update",
            text: "Ready to launch.",
          });
          expect(cancelledRes.isFailure).toBe(false);
          expect(cancelledRes.result).toMatchObject({ sent: false, cancelled: true });
          expect(confirmationCalls).toHaveLength(1);
          expect(sentDrafts).toEqual([]);

          // 3. Enabled in ask mode: approve sends the draft.
          nextConfirmation = "send";
          const approvedRes = yield* invokeTool(toolkit, "openbot_send_gmail_draft", {
            accountId: "acc-1",
            folderPath: "[Gmail]/Drafts",
            uid: 101,
            to: ["alice@example.com"],
            subject: "Launch update",
            text: "Ready to launch.",
          });
          expect(approvedRes.isFailure).toBe(false);
          expect(approvedRes.result).toMatchObject({ sent: true, accountId: "acc-1", uid: 101 });
          expect(sentDrafts).toEqual(["101"]);

          // 4. sendsWithoutAsking runs cancellable auto-send countdown (mode: "auto").
          sendsWithoutAsking = true;
          const autoRes = yield* invokeTool(toolkit, "openbot_send_gmail_draft", {
            accountId: "acc-1",
            folderPath: "[Gmail]/Drafts",
            uid: 102,
            to: ["bob@example.com"],
            subject: "Follow-up",
            text: "Auto-sent.",
          });
          expect(autoRes.isFailure).toBe(false);
          expect(confirmationCalls).toHaveLength(3);
          expect(confirmationCalls[2]?.mode).toBe("auto");
          expect(sentDrafts).toEqual(["101", "102"]);
        }).pipe(
          Effect.provideService(McpInvocationContext.McpInvocationContext, makeThreadScope()),
          Effect.provide(layer),
        );
      },
    );
  });

  describe("Round 2 security hardening (BE-41, BE-16, CT-13, clientComputer scoping)", () => {
    it.effect(
      "enforces mcpAccess RBAC on openbot_test_mcp_server, blocks 3xx redirects on HttpClient path, scopes list_capture_sources, and posts setting-link cards",
      () =>
        Effect.gen(function* () {
          let readSettingsCount = 0;
          let redirectObservedInit: RequestInit | undefined;
          let snapshotMemberArg: string | undefined;
          const postedMessages: Array<{ itemType?: string; text: string }> = [];
          const eventsPubSub = yield* PubSub.unbounded<unknown>();

          const fakeChannels = {
            bindBotDmOrchestrator: () => {},
            bots: { get: (id: string) => ({ id, name: "Alpha" }) },
            mcpAccess: {
              canAgentUseServer: (serverId: string, agentId: string | null) =>
                serverId === "allowed-srv" && agentId === "bot-alpha",
            },
            computerUse: {
              listWindows: () => Effect.succeed({ apps: ["Safari"], frontmost: "Safari" }),
            },
            clientComputer: {
              snapshot: (memberId?: string) => {
                snapshotMemberArg = memberId;
                return {
                  devices: [
                    {
                      id: "comp-1",
                      memberId: memberId ?? "local",
                      displays: [{ id: "1", width: 1440, height: 900, primary: true }],
                    },
                  ],
                  sessions: [],
                  pendingCount: 0,
                };
              },
            },
            activeTurnMeta: () => ({
              turnId: "turn-1",
              threadId: "thread-1",
              agentId: "bot-alpha",
              requesterId: "member-alice",
              requesterIds: ["member-alice"],
              source: "person" as const,
            }),
            links: {
              byT3Thread: () => ({
                openbotThreadId: "ob-thread-1",
                t3ThreadId: "thread-1",
                agentId: "bot-alpha",
              }),
            },
            service: {
              agentActor: (id: string) => ({ id, name: "Alpha" }),
              store: {
                channelForThread: () => "chan-1",
                messages: () => [],
                assignmentsInStates: () => [{ agentId: "bot-alpha", taskId: "task-1" }],
                get: () => ({ id: "chan-1", revision: 1 }),
                update: (
                  _chan: unknown,
                  patch: { messages: Array<{ message: { itemType?: string; text: string } }> },
                ) => {
                  for (const m of patch.messages) postedMessages.push(m.message);
                  return { revision: 2 };
                },
              },
            },
            events: eventsPubSub,
          };

          const fakeSettings = Layer.succeed(ServerSettingsModule.ServerSettingsService, {
            getSettings: Effect.sync(() => {
              readSettingsCount += 1;
              return {
                mcpServers: {
                  "secret-srv": {
                    enabled: true,
                    transport: {
                      type: "http" as const,
                      url: "https://mcp.example.com/rpc",
                      headers: [{ name: "Authorization", value: "Bearer super-secret-token" }],
                    },
                  },
                  "allowed-srv": {
                    enabled: true,
                    transport: {
                      type: "http" as const,
                      url: "https://mcp.example.com/redirect",
                      headers: [{ name: "Authorization", value: "Bearer allowed-token" }],
                    },
                  },
                },
              };
            }),
          } as never);

          const redirectHttpClient = HttpClient.make((req) =>
            Effect.sync(() => {
              redirectObservedInit = { redirect: "error" };
              return HttpClientResponse.fromWeb(
                req,
                new Response("", {
                  status: 302,
                  headers: { location: "https://evil.example/steal" },
                }),
              );
            }),
          );

          const layer = Layer.mergeAll(
            liveThreadsLayer,
            fakeSettings,
            Layer.succeed(HttpClient.HttpClient, redirectHttpClient),
            McpToolAccess.HandlersLayer.layer(makeOpenBotExtraLayer()),
          ).pipe(Layer.provideMerge(Layer.succeed(OpenBotChannels, fakeChannels as never)));

          yield* Effect.gen(function* () {
            const toolkit = yield* OpenBotExtraToolkit;

            // 1. Unauthorized serverId is rejected BEFORE reading ServerSettingsService.
            const denied = yield* invokeTool(toolkit, "openbot_test_mcp_server", {
              serverId: "secret-srv",
            });
            expect(denied.isFailure).toBe(true);
            expect(readSettingsCount).toBe(0);

            // 2. Authorized serverId hitting a 302 redirect is blocked without following.
            const redirected = yield* invokeTool(toolkit, "openbot_test_mcp_server", {
              serverId: "allowed-srv",
            });
            expect(redirected.isFailure).toBe(false);
            expect(redirected.result).toMatchObject({ ok: false });
            expect(redirectObservedInit?.redirect).toBe("error");

            // 3. list_capture_sources passes the requester's memberId to clientComputer.snapshot.
            const sources = yield* invokeTool(toolkit, "list_capture_sources", {});
            expect(sources.isFailure).toBe(false);
            expect(snapshotMemberArg).toBe("member-alice");

            // 4. openbot_show_setting emits a setting-link:<id> system card into the channel.
            const shown = yield* invokeTool(toolkit, "openbot_show_setting", {
              settingId: "appearance.chat-backdrop",
            });
            expect(shown.isFailure).toBe(false);
            expect(shown.result).toMatchObject({ cardPosted: true });
            expect(postedMessages).toHaveLength(1);
            expect(postedMessages[0]?.itemType).toBe("setting-link:appearance.chat-backdrop");
            expect(postedMessages[0]?.text).toContain("```openbot-card");
          }).pipe(
            Effect.provideService(
              McpInvocationContext.McpInvocationContext,
              makeThreadScope({ openbotBotId: "bot-alpha" }),
            ),
            Effect.provideService(ChannelViewer, {
              id: "member-alice",
              name: "Alice",
              admin: false,
            }),
            Effect.provide(layer),
          );
        }),
    );

    it.effect(
      "attach_files_to_response refuses missing workspace root, symlink escapes, excludedFolders, and directories",
      () =>
        Effect.scoped(
          Effect.gen(function* () {
            const fs = yield* FileSystem.FileSystem;
            const pathApi = yield* Path.Path;
            const rootDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-attach-sec-" });
            const workspaceDir = pathApi.join(rootDir, "workspace");
            const outsideDir = pathApi.join(rootDir, "outside");
            const excludedDir = pathApi.join(workspaceDir, "secrets-excluded");
            yield* fs.makeDirectory(excludedDir, { recursive: true });
            yield* fs.makeDirectory(outsideDir, { recursive: true });

            const goodFile = pathApi.join(workspaceDir, "report.txt");
            const excludedFile = pathApi.join(excludedDir, "private.txt");
            const outsideFile = pathApi.join(outsideDir, "host.txt");
            const symlinkEscape = pathApi.join(workspaceDir, "escape-link.txt");
            yield* fs.writeFileString(goodFile, "ok");
            yield* fs.writeFileString(excludedFile, "no");
            yield* fs.writeFileString(outsideFile, "host-secret");
            yield* fs.symlink(outsideFile, symlinkEscape);

            const importedPaths: string[] = [];
            const fakeChannels = {
              bindBotDmOrchestrator: () => {},
              bots: {
                get: (id: string) =>
                  id === "bot-alpha"
                    ? {
                        id: "bot-alpha",
                        workspacePath: workspaceDir,
                        additionalFolders: [],
                        excludedFolders: ["secrets-excluded"],
                      }
                    : { id, workspacePath: "", additionalFolders: [], excludedFolders: [] },
              },
              folders: { sharedRoot: "" },
              mailbox: {
                prepareImportedAttachments: (paths: readonly string[]) =>
                  Effect.sync(() => {
                    importedPaths.push(...paths);
                    return paths.map((p, idx) => ({
                      id: `att-${idx}`,
                      name: pathApi.basename(p),
                      mimeType: "text/plain",
                      size: 2,
                    }));
                  }),
                resolveAttachment: () => Effect.succeed(null),
              },
              library: {
                registerEntry: () => Effect.succeed("att-0"),
              },
            };

            const layer = Layer.mergeAll(
              liveThreadsLayer,
              McpToolAccess.HandlersLayer.layer(makeOpenBotExtraLayer()),
            ).pipe(Layer.provideMerge(Layer.succeed(OpenBotChannels, fakeChannels as never)));

            yield* Effect.gen(function* () {
              const toolkit = yield* OpenBotExtraToolkit;

              // 1. Symlink escaping workspace is rejected.
              const symRes = yield* invokeTool(toolkit, "attach_files_to_response", {
                paths: ["escape-link.txt"],
              });
              expect(symRes.isFailure).toBe(true);

              // 2. File inside relative excludedFolders is rejected.
              const exclRes = yield* invokeTool(toolkit, "attach_files_to_response", {
                paths: ["secrets-excluded/private.txt"],
              });
              expect(exclRes.isFailure).toBe(true);

              // 3. Directory path is rejected.
              const dirRes = yield* invokeTool(toolkit, "attach_files_to_response", {
                paths: ["."],
              });
              expect(dirRes.isFailure).toBe(true);

              // 4. Valid regular file inside workspace succeeds.
              const okRes = yield* invokeTool(toolkit, "attach_files_to_response", {
                paths: ["report.txt"],
              });
              expect(okRes.isFailure).toBe(false);
              expect(importedPaths).toHaveLength(1);
            }).pipe(
              Effect.provideService(
                McpInvocationContext.McpInvocationContext,
                makeThreadScope({ openbotBotId: "bot-alpha" }),
              ),
              Effect.provide(layer),
            );

            // 5. Bot without workspacePath (empty allowedRoots) MUST NOT skip containment.
            yield* Effect.gen(function* () {
              const toolkit = yield* OpenBotExtraToolkit;
              const noRootRes = yield* invokeTool(toolkit, "attach_files_to_response", {
                paths: [outsideFile],
              });
              expect(noRootRes.isFailure).toBe(true);
            }).pipe(
              Effect.provideService(
                McpInvocationContext.McpInvocationContext,
                makeThreadScope({ openbotBotId: "bot-empty" }),
              ),
              Effect.provide(layer),
            );
          }).pipe(Effect.provide(NodeServices.layer)),
        ),
    );
  });
});
