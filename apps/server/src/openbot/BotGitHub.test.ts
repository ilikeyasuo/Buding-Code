import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { OPENBOT_MAX_GITHUB_ACCOUNTS } from "@t3tools/contracts/openbotIntegrations";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import * as TestClock from "effect/testing/TestClock";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import { ServerConfig } from "../config.ts";
import {
  DEFAULT_GITHUB_DEVICE_CLIENT_ID,
  GitHubBotTokens,
  makeBotGitHub,
  MAX_GITHUB_ENVELOPE_BYTES,
  OPENBOT_GITHUB_TRIGGER_EVENTS,
  redactGitHubSecrets,
  resolveGitHubAppConfig,
  resolveGitHubDeviceClientId,
} from "./BotGitHub.ts";
import {
  GITHUB_MCP_PROXY_TOOLS,
  GITHUB_PAGE_TOOL,
  GITHUB_TEXT_PAGES_HEADER,
  GitHubMcpResults,
  makeGitHubMcpProxy,
  notVisibleHint,
  REPOSITORY_CREATION_HINT,
  singleSignOnHint,
  splitTextByUtf8JsonBytes,
} from "./BotGitHubMcpProxy.ts";

const readGitHubClientIdEnv = () => process.env.OPENBOT_GITHUB_CLIENT_ID;
const writeGitHubClientIdEnv = (value: string | undefined) => {
  if (value === undefined) delete process.env.OPENBOT_GITHUB_CLIENT_ID;
  else process.env.OPENBOT_GITHUB_CLIENT_ID = value;
};

const makeJsonResponse = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });

const testLayer = (prefix: string) => {
  const infraLayer = Layer.mergeAll(
    NodeServices.layer,
    SecureRandom.layerWebCrypto,
    FetchHttpClient.layer,
  );
  const configLayer = ServerConfig.layerTest(process.cwd(), { prefix }).pipe(
    Layer.provideMerge(infraLayer),
  );
  return ServerSecretStore.layer.pipe(Layer.provideMerge(configLayer));
};

const hasLoneSurrogate = (text: string): boolean => {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
      i += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
};

describe("BotGitHub & BotGitHubMcpProxy", () => {
  it.effect(
    "derives canWrite in catalog(), persists across restarts, and delegates options() with pagination, colors, and error surfacing",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-bot-github-cat-" });

          const page1Labels = Array.from({ length: 100 }, (_, i) => ({
            name: `label-${i + 1}`,
            color: "d73a4a",
          }));
          const page2Labels = [{ name: "enhancement", color: "a2eeef" }];

          const mockFetch: typeof fetch = async (input) => {
            const url =
              typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
            if (url === "https://api.github.com/user") {
              return makeJsonResponse({
                id: 101,
                login: "octocat",
                avatar_url: "https://avatars.example.com/octocat.png",
              });
            }
            if (url.startsWith("https://api.github.com/user/repos")) {
              return makeJsonResponse([
                {
                  full_name: "acme/writable",
                  private: true,
                  permissions: { push: true, admin: false, maintain: false },
                },
                {
                  full_name: "acme/readonly",
                  private: false,
                  permissions: { push: false, admin: false, maintain: false },
                },
                {
                  full_name: "acme/maintained",
                  private: true,
                  permissions: { push: false, admin: false, maintain: true },
                },
              ]);
            }
            if (url.startsWith("https://api.github.com/repos/acme/writable/labels")) {
              return makeJsonResponse(url.includes("page=2") ? page2Labels : page1Labels);
            }
            if (url.startsWith("https://api.github.com/repos/acme/writable/assignees")) {
              return makeJsonResponse(
                url.includes("page=2") ? [] : [{ login: "octocat" }, { login: "alice" }],
              );
            }
            return makeJsonResponse({ message: "Not Found" }, 404);
          };

          yield* Effect.gen(function* () {
            const github = yield* makeBotGitHub(baseDir, () => {}, mockFetch, {
              env: {
                OPENBOT_GITHUB_APP_SLUG: "custom-app",
                OPENBOT_GITHUB_CLIENT_ID: "Iv23TestId",
              },
            });

            // Disconnected snapshot exposes available/installUrl/revokeUrl and options surfaces error.
            const disconnectedSnap = github.snapshot();
            expect(disconnectedSnap.available).toBe(true);
            expect(disconnectedSnap.installUrl).toBe(
              "https://github.com/apps/custom-app/installations/new",
            );
            expect(disconnectedSnap.revokeUrl).toBe(
              "https://github.com/settings/connections/applications/Iv23TestId",
            );
            expect(github.pages()).toEqual({
              installUrl: "https://github.com/apps/custom-app/installations/new",
              revokeUrl: "https://github.com/settings/connections/applications/Iv23TestId",
            });
            expect(resolveGitHubAppConfig({ OPENBOT_GITHUB_APP_SLUG: "BAD SLUG" })).toBeNull();

            expect(yield* github.catalog()).toEqual({
              connected: false,
              login: null,
              repositories: [],
            });
            const disconnectedOpts = yield* github.options("acme/writable");
            expect(disconnectedOpts.labels).toEqual([]);
            expect(disconnectedOpts.error).toBeTruthy();

            // Connect and inspect derived canWrite flags and supported events.
            yield* github.action({ _tag: "connect", token: "ghp_test_token" });
            const catalog = yield* github.catalog();
            expect(catalog.connected).toBe(true);
            expect(catalog.login).toBe("octocat");
            expect(catalog.repositories).toEqual([
              {
                fullName: "acme/writable",
                private: true,
                canWrite: true,
                events: [...OPENBOT_GITHUB_TRIGGER_EVENTS],
              },
              {
                fullName: "acme/readonly",
                private: false,
                canWrite: false,
                events: [...OPENBOT_GITHUB_TRIGGER_EVENTS],
              },
              {
                fullName: "acme/maintained",
                private: true,
                canWrite: true,
                events: [...OPENBOT_GITHUB_TRIGGER_EVENTS],
              },
            ]);

            // Multi-page options() fetches both page 1 and page 2 and preserves label color.
            const opts = yield* github.options("acme/writable");
            expect(opts.labels).toHaveLength(101);
            expect(opts.labels[0]).toBe("label-1");
            expect(opts.labels[100]).toBe("enhancement");
            expect(opts.labelDetails[100]).toEqual({ name: "enhancement", color: "a2eeef" });
            expect(opts.assignees).toEqual(["octocat", "alice"]);

            const detailed = yield* github.repositoryOptions("acme/writable");
            expect(detailed.labels).toHaveLength(101);
            expect(detailed.people).toEqual(["octocat", "alice"]);

            // Missing/404 repo surfaces an error in repositoryOptions() and options().error.
            const missingDetailed = yield* github
              .repositoryOptions("acme/missing")
              .pipe(Effect.result);
            expect(Result.isFailure(missingDetailed)).toBe(true);
            const missingOpts = yield* github.options("acme/missing");
            expect(missingOpts.labels).toEqual([]);
            expect(missingOpts.error).toBeTruthy();

            // Restarted instance preserves canWrite metadata from encrypted disk record.
            const restarted = yield* makeBotGitHub(baseDir, () => {}, mockFetch);
            const restoredCatalog = yield* restarted.catalog();
            expect(restoredCatalog.repositories.map((r) => [r.fullName, r.canWrite])).toEqual([
              ["acme/writable", true],
              ["acme/readonly", false],
              ["acme/maintained", true],
            ]);
          }).pipe(Effect.provide(testLayer("t3-bot-github-cat-cfg-")));
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "enforces per-agent repository whitelist isolation and paginates large results via github_page with TTL expiry",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-bot-github-proxy-" });
          let nowMs = Date.parse("2026-12-19T13:00:00.000Z");
          const fetchedUrls: string[] = [];

          const largeBody = "A".repeat(700) + "B".repeat(700) + "C".repeat(400);
          const mockFetch: typeof fetch = async (input, init) => {
            const url =
              typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
            fetchedUrls.push(`${init?.method ?? "GET"} ${url}`);
            if (url === "https://api.github.com/user") {
              return makeJsonResponse({ id: 1, login: "octocat", avatar_url: null });
            }
            if (url.startsWith("https://api.github.com/user/repos")) {
              return makeJsonResponse([
                { full_name: "Acme/Allowed", private: true, permissions: { push: true } },
                { full_name: "Acme/Secret", private: true, permissions: { push: true } },
              ]);
            }
            if (url.startsWith("https://api.github.com/repos/acme/allowed/issues?")) {
              return makeJsonResponse([{ number: 7, title: "Large issue", body: largeBody }]);
            }
            if (
              url === "https://api.github.com/repos/acme/allowed/issues" &&
              init?.method === "POST"
            ) {
              const payload = JSON.parse(String(init.body ?? "{}")) as { title?: string };
              return makeJsonResponse({ number: 99, title: payload.title }, 201);
            }
            if (url.startsWith("https://api.github.com/repos/acme/allowed/contents/README.md")) {
              return makeJsonResponse({
                name: "README.md",
                encoding: "base64",
                content: Buffer.from("# Hello Buding-Code", "utf8").toString("base64"),
              });
            }
            if (url.startsWith("https://api.github.com/search/code")) {
              return makeJsonResponse({
                total_count: 2,
                items: [
                  { path: "src/ok.ts", repository: { full_name: "Acme/Allowed" } },
                  { path: "src/leaked.ts", repository: { full_name: "Acme/Secret" } },
                ],
              });
            }
            return makeJsonResponse({ message: "Not Found" }, 404);
          };

          yield* Effect.gen(function* () {
            const github = yield* makeBotGitHub(baseDir, () => {}, mockFetch);
            yield* github.action({ _tag: "connect", token: "ghp_proxy_token" });

            const proxy = yield* makeGitHubMcpProxy({
              github,
              allowedReposForAgent: (agentId) =>
                agentId === "bot-dev"
                  ? ["Acme/Allowed"]
                  : agentId === "bot-other"
                    ? ["Acme/Secret"]
                    : [],
              pageSizeChars: 600,
              pageTtlMs: 10_000,
              now: () => nowMs,
              startServer: false,
            });

            expect(proxy.listTools()).toEqual([...GITHUB_MCP_PROXY_TOOLS]);

            // 1. Unauthorized repo access is refused before hitting GitHub API.
            const denied = yield* proxy
              .callTool({
                agentId: "bot-dev",
                name: "get_issue",
                arguments: { owner: "acme", repo: "secret", issue_number: 1 },
              })
              .pipe(Effect.result);
            expect(Result.isFailure(denied) && denied.failure.reason).toBe("refused");
            expect(fetchedUrls.some((u) => u.includes("acme/secret"))).toBe(false);

            // 2. search_code rejects explicit unauthorized repo qualifier and filters returned items.
            const deniedSearch = yield* proxy
              .callTool({
                agentId: "bot-dev",
                name: "search_code",
                arguments: { query: "secret repo:acme/secret" },
              })
              .pipe(Effect.result);
            expect(Result.isFailure(deniedSearch) && deniedSearch.failure.reason).toBe("refused");

            const searchRes = (yield* proxy.callTool({
              agentId: "bot-dev",
              name: "search_code",
              arguments: { query: "hello" },
            })) as {
              truncated: boolean;
              data: { total_count: number; items: Array<{ path: string }> };
            };
            expect(searchRes.truncated).toBe(false);
            expect(searchRes.data.items.map((item) => item.path)).toEqual(["src/ok.ts"]);

            // 3. get_file_contents decodes base64 content cleanly.
            const fileRes = (yield* proxy.callTool({
              agentId: "bot-dev",
              name: "get_file_contents",
              arguments: { owner: "acme", repo: "allowed", path: "README.md" },
            })) as { truncated: boolean; data: { decodedContent: string } };
            expect(fileRes.data.decodedContent).toBe("# Hello Buding-Code");

            // 4. create_issue posts to authorized repo.
            const createdIssue = (yield* proxy.callTool({
              agentId: "bot-dev",
              name: "create_issue",
              arguments: { owner: "acme", repo: "allowed", title: "Ship Batch 3" },
            })) as { truncated: boolean; data: { number: number; title: string } };
            expect(createdIssue.data).toEqual({ number: 99, title: "Ship Batch 3" });

            // 5. Large result is paginated via github_page and isolated per agent + TTL.
            const paged = (yield* proxy.callTool({
              agentId: "bot-dev",
              name: "list_issues",
              arguments: { owner: "acme", repo: "allowed", state: "open" },
            })) as {
              truncated: true;
              pageId: string;
              cursor: number;
              nextCursor: number | null;
              totalPages: number;
              content: string;
            };
            expect(paged.truncated).toBe(true);
            expect(paged.cursor).toBe(0);
            expect(paged.nextCursor).toBe(1);
            expect(paged.totalPages).toBeGreaterThanOrEqual(3);

            // Another agent cannot read bot-dev's cached page!
            const stolenPage = yield* proxy
              .callTool({
                agentId: "bot-other",
                name: "github_page",
                arguments: { pageId: paged.pageId, cursor: 1 },
              })
              .pipe(Effect.result);
            expect(Result.isFailure(stolenPage) && stolenPage.failure.reason).toBe("not-found");

            // Walk all remaining pages and reconstruct full JSON payload.
            let fullText = paged.content;
            let cursor = paged.nextCursor;
            while (cursor !== null) {
              const next = (yield* proxy.callTool({
                agentId: "bot-dev",
                name: "github_page",
                arguments: { pageId: paged.pageId, cursor },
              })) as {
                cursor: number;
                nextCursor: number | null;
                content: string;
              };
              fullText += next.content;
              cursor = next.nextCursor;
            }
            const reconstructed = JSON.parse(fullText) as Array<{ number: number; body: string }>;
            expect(reconstructed[0]?.number).toBe(7);
            expect(reconstructed[0]?.body).toBe(largeBody);

            // Advancing clock past TTL expires cached page.
            nowMs += 15_000;
            const expired = yield* proxy
              .callTool({
                agentId: "bot-dev",
                name: "github_page",
                arguments: { pageId: paged.pageId, cursor: 1 },
              })
              .pipe(Effect.result);
            expect(Result.isFailure(expired) && expired.failure.reason).toBe("not-found");
          }).pipe(Effect.provide(testLayer("t3-bot-github-proxy-cfg-")));
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "chunks >5 allowed repos in search_code, invalidates cached pages on setAgentRepos, removeAccount, and disconnect",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-bot-github-waveb-" });
          const searchQueries: string[] = [];
          const repos = Array.from({ length: 7 }, (_, i) => ({
            full_name: `acme/repo-${i + 1}`,
            private: false,
            default_branch: "main",
            permissions: { push: true },
          }));

          const mockFetch: typeof fetch = async (input, init) => {
            const url =
              typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
            const auth = new Headers(init?.headers).get("authorization") ?? "";
            if (url === "https://api.github.com/user") {
              if (auth.includes("second_acct")) {
                return makeJsonResponse({ id: 202, login: "bob", avatar_url: null });
              }
              return makeJsonResponse({ id: 101, login: "octocat", avatar_url: null });
            }
            if (url.startsWith("https://api.github.com/user/repos")) {
              if (auth.includes("second_acct")) {
                return makeJsonResponse(
                  url.includes("page=1")
                    ? [{ full_name: "bob/other", private: true, permissions: { push: true } }]
                    : [],
                );
              }
              return makeJsonResponse(url.includes("page=1") ? repos : []);
            }
            if (url.startsWith("https://api.github.com/search/code")) {
              const q = new URL(url).searchParams.get("q") ?? "";
              searchQueries.push(q);
              const repoCount = (q.match(/repo:/gu) ?? []).length;
              expect(repoCount).toBeLessThanOrEqual(5);
              return makeJsonResponse({
                total_count: 1,
                items: [
                  {
                    path: `src/hit-${searchQueries.length}.ts`,
                    repository: { full_name: `acme/repo-${searchQueries.length}` },
                  },
                ],
              });
            }
            if (url.startsWith("https://api.github.com/repos/acme/repo-1/issues")) {
              return makeJsonResponse([{ number: 1, title: "Big", body: "Z".repeat(2_000) }]);
            }
            if (url.startsWith("https://api.github.com/repos/bob/other/issues")) {
              return makeJsonResponse([{ number: 2, title: "BobBig", body: "Y".repeat(2_000) }]);
            }
            return makeJsonResponse({ message: "Not Found" }, 404);
          };

          yield* Effect.gen(function* () {
            const github = yield* makeBotGitHub(baseDir, () => {}, mockFetch);
            yield* github.action({ _tag: "connect", token: "ghp_secret1234567890" });
            yield* github.action({ _tag: "addAccount", token: "ghp_second_acct_9999" });
            yield* github.action({
              _tag: "setAgentRepos",
              agentId: "bot-dev",
              repositories: [...repos.map((r) => r.full_name), "bob/other"],
            });
            expect(github.allowedReposForAgent("bot-dev")).toHaveLength(8);

            const proxy = yield* makeGitHubMcpProxy({
              github,
              allowedReposForAgent: (agentId) => github.allowedReposForAgent(agentId),
              pageSizeChars: 400,
              startServer: false,
            });

            // 8 allowed repos must be chunked into 2 search_code calls (<=5 repo: qualifiers each).
            const search = (yield* proxy.callTool({
              agentId: "bot-dev",
              name: "search_code",
              arguments: { query: "needle" },
            })) as { data: { items: Array<{ path: string }> } };
            expect(searchQueries).toHaveLength(2);
            expect(search.data.items).toHaveLength(2);

            // setAgentRepos automatically invalidates that agent's cached pages.
            const pagedBeforeRevoke = (yield* proxy.callTool({
              agentId: "bot-dev",
              name: "list_issues",
              arguments: { owner: "acme", repo: "repo-1" },
            })) as { truncated: true; pageId: string };
            expect(pagedBeforeRevoke.truncated).toBe(true);
            yield* github.action({
              _tag: "setAgentRepos",
              agentId: "bot-dev",
              repositories: ["acme/repo-1", "bob/other"],
            });
            const afterSetRepos = yield* proxy
              .callTool({
                agentId: "bot-dev",
                name: "github_page",
                arguments: { pageId: pagedBeforeRevoke.pageId, cursor: 1 },
              })
              .pipe(Effect.result);
            expect(Result.isFailure(afterSetRepos) && afterSetRepos.failure.reason).toBe(
              "not-found",
            );

            // removeAccount automatically invalidates only that removed account's cached pages.
            const bobPage = (yield* proxy.callTool({
              agentId: "bot-dev",
              name: "list_issues",
              arguments: { owner: "bob", repo: "other" },
            })) as { truncated: true; pageId: string };
            const octoPage = (yield* proxy.callTool({
              agentId: "bot-dev",
              name: "list_issues",
              arguments: { owner: "acme", repo: "repo-1" },
            })) as { truncated: true; pageId: string };
            yield* github.action({ _tag: "removeAccount", login: "bob" });
            const bobAfterRemove = yield* proxy
              .callTool({
                agentId: "bot-dev",
                name: "github_page",
                arguments: { pageId: bobPage.pageId, cursor: 1 },
              })
              .pipe(Effect.result);
            expect(Result.isFailure(bobAfterRemove) && bobAfterRemove.failure.reason).toBe(
              "not-found",
            );
            const octoStillValid = (yield* proxy.callTool({
              agentId: "bot-dev",
              name: "github_page",
              arguments: { pageId: octoPage.pageId, cursor: 1 },
            })) as { content: string };
            expect(octoStillValid.content.length).toBeGreaterThan(0);

            // Full disconnect clears all remaining cached pages.
            yield* github.action({ _tag: "disconnect" });
            const afterDisconnect = yield* proxy
              .callTool({
                agentId: "bot-dev",
                name: "github_page",
                arguments: { pageId: octoPage.pageId, cursor: 1 },
              })
              .pipe(Effect.result);
            expect(Result.isFailure(afterDisconnect) && afterDisconnect.failure.reason).toBe(
              "not-found",
            );
          }).pipe(Effect.provide(testLayer("t3-bot-github-waveb-cfg-")));
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "blocks SSRF origins in restRequest and enforces redirect: 'error' on GitHub REST calls",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-bot-github-ssrf-" });
          const seenRequests: Array<{ url: string; redirect?: string }> = [];

          const mockFetch: typeof fetch = async (input, init) => {
            const url =
              typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
            seenRequests.push({ url, ...(init?.redirect ? { redirect: init.redirect } : {}) });
            if (url === "https://api.github.com/user") {
              return makeJsonResponse({ id: 7, login: "octocat", avatar_url: null });
            }
            if (url.startsWith("https://api.github.com/user/repos")) {
              return makeJsonResponse([]);
            }
            if (url === "https://api.github.com/repos/acme/app") {
              return makeJsonResponse({ full_name: "acme/app" });
            }
            return makeJsonResponse({ message: "Not Found" }, 404);
          };

          yield* Effect.gen(function* () {
            const github = yield* makeBotGitHub(baseDir, () => {}, mockFetch);
            yield* github.action({ _tag: "connect", token: "ghp_ssrf_secret" });

            for (const badPath of [
              "https://evil.example/steal",
              "http://api.github.com/repos/acme/app",
              "//evil.example/steal",
            ]) {
              const res = yield* github
                .restRequest({ method: "GET", apiPath: badPath })
                .pipe(Effect.result);
              expect(Result.isFailure(res) && res.failure.reason).toBe("refused");
            }
            expect(seenRequests.some((r) => r.url.includes("evil.example"))).toBe(false);

            const ok = yield* github.restRequest({
              method: "GET",
              apiPath: "https://api.github.com/repos/acme/app",
            });
            expect(ok).toEqual({ full_name: "acme/app" });
            const restCall = seenRequests.find(
              (r) => r.url === "https://api.github.com/repos/acme/app",
            );
            expect(restCall?.redirect).toBe("error");
          }).pipe(Effect.provide(testLayer("t3-bot-github-ssrf-cfg-")));
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "uses OpenBot's GitHub device flow client ID by default and respects OPENBOT_GITHUB_CLIENT_ID",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          expect(DEFAULT_GITHUB_DEVICE_CLIENT_ID).toBe("Iv23lik5pzHz70cb0RUL");
          expect(resolveGitHubDeviceClientId(undefined, {})).toBe("Iv23lik5pzHz70cb0RUL");
          expect(
            resolveGitHubDeviceClientId(undefined, {
              OPENBOT_GITHUB_CLIENT_ID: "Iv23liCustomEnvClient",
            }),
          ).toBe("Iv23liCustomEnvClient");
          expect(
            resolveGitHubDeviceClientId("Iv23liExplicitOverride", {
              OPENBOT_GITHUB_CLIENT_ID: "Iv23liCustomEnvClient",
            }),
          ).toBe("Iv23liExplicitOverride");
          expect(resolveGitHubDeviceClientId("invalid client id with spaces", {})).toBeNull();

          const fs = yield* FileSystem.FileSystem;
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-bot-github-device-" });
          const deviceBodies: string[] = [];
          const mockFetch: typeof fetch = async (input, init) => {
            const url =
              typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
            if (url === "https://github.com/login/device/code") {
              deviceBodies.push(String(init?.body ?? ""));
              return makeJsonResponse({
                device_code: "dev-code-1",
                user_code: "ABCD-1234",
                verification_uri: "https://github.com/login/device",
                expires_in: 900,
                interval: 60,
              });
            }
            if (url === "https://github.com/login/oauth/access_token") {
              return makeJsonResponse({ error: "authorization_pending" });
            }
            return makeJsonResponse({ message: "Not Found" }, 404);
          };

          const prevEnv = readGitHubClientIdEnv();
          yield* Effect.ensuring(
            Effect.gen(function* () {
              writeGitHubClientIdEnv(undefined);
              const github = yield* makeBotGitHub(baseDir, () => {}, mockFetch);
              const snap = yield* github.action({ _tag: "startDeviceFlow" });
              expect(snap.state).toBe("pending");
              expect(snap.userCode).toBe("ABCD-1234");
              expect(deviceBodies[0]).toContain("client_id=Iv23lik5pzHz70cb0RUL");
              yield* github.action({ _tag: "cancelDeviceFlow" });

              writeGitHubClientIdEnv("Iv23liEnvOverride999");
              const snapEnv = yield* makeBotGitHub(baseDir, () => {}, mockFetch);
              const snap2 = yield* snapEnv.action({ _tag: "startDeviceFlow" });
              expect(snap2.state).toBe("pending");
              expect(deviceBodies[1]).toContain("client_id=Iv23liEnvOverride999");
              yield* snapEnv.action({ _tag: "cancelDeviceFlow" });
            }).pipe(Effect.provide(testLayer("t3-bot-github-device-cfg-"))),
            Effect.sync(() => writeGitHubClientIdEnv(prevEnv)),
          );
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "filters expired accounts from defaultAccount, accountForRepo, catalog, and CLI credential files",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-bot-github-exp-" });
          let aliceRevoked = false;

          const mockFetch: typeof fetch = async (input, init) => {
            const url =
              typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
            const auth = new Headers(init?.headers).get("authorization") ?? "";
            if (url === "https://api.github.com/user") {
              if (auth.includes("tok_alice")) {
                return aliceRevoked
                  ? makeJsonResponse({ message: "Bad credentials" }, 401)
                  : makeJsonResponse({ id: 1, login: "alice", avatar_url: null });
              }
              return makeJsonResponse({ id: 2, login: "bob", avatar_url: null });
            }
            if (url.startsWith("https://api.github.com/user/repos")) {
              if (auth.includes("tok_alice")) {
                return makeJsonResponse([
                  { full_name: "alice/app", private: true, permissions: { push: true } },
                ]);
              }
              return makeJsonResponse([
                { full_name: "bob/app", private: true, permissions: { push: true } },
              ]);
            }
            if (url === "https://api.github.com/repos/alice/app") {
              return makeJsonResponse({ usedAuth: auth });
            }
            return makeJsonResponse({ message: "Not Found" }, 404);
          };

          yield* Effect.gen(function* () {
            const github = yield* makeBotGitHub(baseDir, () => {}, mockFetch);
            yield* github.action({ _tag: "connect", token: "tok_alice_12345" });
            yield* github.action({ _tag: "addAccount", token: "tok_bob_67890" });
            expect(github.login()).toBe("alice");

            // Expire alice via refresh failure while bob stays connected.
            aliceRevoked = true;
            const snap = yield* github.action({ _tag: "refresh", login: "alice" });
            expect(snap.connected).toBe(true);
            expect(snap.login).toBe("bob");
            expect(github.login()).toBe("bob");
            expect(github.token()).toBe("tok_bob_67890");
            expect(github.token("alice")).toBe("tok_bob_67890");
            expect(github.tokenForRepo("alice/app")).toBe("tok_bob_67890");

            const rest = (yield* github.restRequest({
              method: "GET",
              apiPath: "/repos/alice/app",
            })) as { usedAuth?: string };
            expect(rest.usedAuth).toBe("Bearer tok_bob_67890");

            // hosts.yml and token must omit expired alice and contain only connected bob.
            const hosts = yield* fs.readFileString(
              path.join(baseDir, "openbot-github-cli", "gh", "hosts.yml"),
            );
            expect(hosts).not.toContain("tok_alice_12345");
            expect(hosts).toContain("tok_bob_67890");
            expect(hosts).toContain("user: bob");
          }).pipe(Effect.provide(testLayer("t3-bot-github-exp-cfg-")));
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "proactively refreshes expiring OAuth tokens on API calls & 60s timer, persists refreshTokenExpiresAt, and clears refreshToken on refresh_rejected",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-bot-github-refresh-" });
          let nowMs = Date.parse("2026-12-20T00:00:00.000Z");
          let refreshCount = 0;
          let rejectNextRefresh = false;
          const seenAuthHeaders: string[] = [];

          const mockFetch: typeof fetch = async (input, init) => {
            const url =
              typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
            const auth = new Headers(init?.headers).get("authorization") ?? "";
            if (url === "https://github.com/login/device/code") {
              return makeJsonResponse({
                device_code: "dev-code-refresh",
                user_code: "REFR-1111",
                verification_uri: "https://github.com/login/device",
                expires_in: 900,
                interval: 1,
              });
            }
            if (url === "https://github.com/login/oauth/access_token") {
              const body = String(init?.body ?? "");
              if (body.includes("grant_type=refresh_token")) {
                refreshCount += 1;
                if (rejectNextRefresh) {
                  return makeJsonResponse({ error: "bad_refresh_token" });
                }
                return makeJsonResponse({
                  access_token: `ghu_refreshed_${refreshCount}`,
                  expires_in: 3600,
                  refresh_token: `ghr_rotated_${refreshCount}`,
                  refresh_token_expires_in: 86_400,
                });
              }
              return makeJsonResponse({
                access_token: "ghu_initial_token_0001",
                expires_in: 3600,
                refresh_token: "ghr_initial_refresh_01",
                refresh_token_expires_in: 86_400,
              });
            }
            if (url === "https://api.github.com/user") {
              return makeJsonResponse({ id: 55, login: "octorefresh", avatar_url: null });
            }
            if (url.startsWith("https://api.github.com/user/repos")) {
              return makeJsonResponse([
                { full_name: "octorefresh/demo", private: false, permissions: { push: true } },
              ]);
            }
            if (url === "https://api.github.com/repos/octorefresh/demo") {
              seenAuthHeaders.push(auth);
              return makeJsonResponse({ ok: true });
            }
            return makeJsonResponse({ message: "Not Found" }, 404);
          };

          yield* Effect.gen(function* () {
            const connectedDeferred = Deferred.makeUnsafe<void>();
            const secondRefreshDeferred = Deferred.makeUnsafe<void>();
            let githubHandle: Effect.Success<ReturnType<typeof makeBotGitHub>> | null = null;
            const github = yield* makeBotGitHub(
              baseDir,
              () => {
                if (githubHandle?.snapshot().connected) {
                  Deferred.doneUnsafe(connectedDeferred, Exit.void);
                }
              },
              mockFetch,
              { now: () => nowMs },
            );
            githubHandle = github;
            github.onAccessChange((event) => {
              if (event.kind === "tokenChanged" && refreshCount >= 2) {
                Deferred.doneUnsafe(secondRefreshDeferred, Exit.void);
              }
            });

            yield* github.action({ _tag: "startDeviceFlow" });
            yield* Deferred.await(connectedDeferred);
            expect(github.snapshot().connected).toBe(true);
            expect(github.token()).toBe("ghu_initial_token_0001");

            // Move within the 10-minute REFRESH_MARGIN_MS window -> restRequest proactively refreshes!
            nowMs += 55 * 60_000;
            yield* github.restRequest({ method: "GET", apiPath: "/repos/octorefresh/demo" });
            expect(refreshCount).toBe(1);
            expect(seenAuthHeaders[0]).toBe("Bearer ghu_refreshed_1");

            // Advance another 55 minutes and tick the 60s background refresh loop via TestClock.
            nowMs += 55 * 60_000;
            yield* TestClock.adjust("60 seconds");
            yield* Deferred.await(secondRefreshDeferred);
            expect(refreshCount).toBe(2);
            expect(github.token()).toBe("ghu_refreshed_2");

            // Now simulate bad_refresh_token (refresh_rejected) -> expires account & clears refreshToken.
            rejectNextRefresh = true;
            nowMs += 55 * 60_000;
            const afterRejectToken = yield* github.accessToken();
            expect(afterRejectToken).toBeNull();
            expect(github.snapshot().state).toBe("expired");

            // Reloading from disk keeps account expired and does NOT retry a cleared refreshToken.
            const countBeforeReload = refreshCount;
            const reloaded = yield* makeBotGitHub(baseDir, () => {}, mockFetch, {
              now: () => nowMs,
            });
            expect(reloaded.snapshot().state).toBe("expired");
            expect(reloaded.token()).toBeNull();
            expect(refreshCount).toBe(countBeforeReload);
          }).pipe(Effect.provide(testLayer("t3-bot-github-refresh-cfg-")));
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "caches and renews installation tokens in GitHubBotTokens and wires them into workflowApi with graceful fallback",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-bot-github-bot-tok-" });
          let nowMs = Date.parse("2026-12-20T12:00:00.000Z");
          let installationStatus = 200;
          const registered: string[] = [];
          const commentAuthHeaders: string[] = [];

          const mockFetch: typeof fetch = async (input, init) => {
            const url =
              typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
            const auth = new Headers(init?.headers).get("authorization") ?? "";
            if (url === "https://relay.openbot.test/v1/github/installation-tokens") {
              if (installationStatus !== 200) {
                return makeJsonResponse({ error: "unavailable" }, installationStatus);
              }
              return makeJsonResponse({
                installations: [
                  {
                    installationId: 9001,
                    account: "AcmeOrg",
                    token: "ghs_bot_install_token_abc123",
                    expiresAt: DateTime.formatIso(DateTime.makeUnsafe(nowMs + 60 * 60_000)),
                    repositories: ["AcmeOrg/Service"],
                  },
                ],
              });
            }
            if (url === "https://api.github.com/user") {
              return makeJsonResponse({ id: 77, login: "octo", avatar_url: null });
            }
            if (url.startsWith("https://api.github.com/user/repos")) {
              return makeJsonResponse([
                { full_name: "AcmeOrg/Service", private: true, permissions: { push: true } },
              ]);
            }
            if (url === "https://api.github.com/repos/AcmeOrg/Service/issues/1/comments") {
              commentAuthHeaders.push(auth);
              return makeJsonResponse(
                { id: 500, html_url: "https://github.com/AcmeOrg/Service/issues/1#c" },
                201,
              );
            }
            return makeJsonResponse({ message: "Not Found" }, 404);
          };

          // Direct GitHubBotTokens unit checks (cache, owner lookup, 503 retry, 401 refused).
          const botTokens = new GitHubBotTokens({
            apiUrl: "https://relay.openbot.test",
            fetch: mockFetch,
            now: () => nowMs,
            registerSecretValue: (val) => registered.push(val),
          });
          expect(botTokens.due()).toBe(true);
          expect(yield* botTokens.renew("ghu_user_12345678")).toBe(false);
          expect(botTokens.forRepository("acmeorg", "service")).toBe(
            "ghs_bot_install_token_abc123",
          );
          expect(botTokens.reachesOwner("acmeorg")).toBe(true);
          expect(botTokens.due()).toBe(false);
          expect(registered).toContain("ghs_bot_install_token_abc123");

          // 503 clears cached tokens and schedules retry.
          installationStatus = 503;
          botTokens.invalidate();
          expect(yield* botTokens.renew("ghu_user_12345678")).toBe(false);
          expect(botTokens.forRepository("acmeorg", "service")).toBeNull();

          // 401 returns refused=true.
          installationStatus = 401;
          botTokens.invalidate();
          expect(yield* botTokens.renew("ghu_user_12345678")).toBe(true);

          // Wired into BotGitHub: uses bot installation token when available, falls back when unavailable.
          yield* Effect.gen(function* () {
            installationStatus = 200;
            const github = yield* makeBotGitHub(baseDir, () => {}, mockFetch, {
              apiUrl: "https://relay.openbot.test",
              now: () => nowMs,
            });
            yield* github.action({ _tag: "connect", token: "ghu_user_token_999" });
            yield* github.renewBotTokens();

            const pair = yield* github.repositoryTokens("AcmeOrg/Service");
            expect(pair).toEqual({
              user: "ghu_user_token_999",
              bot: "ghs_bot_install_token_abc123",
            });

            yield* github.workflowApi.change({
              action: "comment",
              repository: "AcmeOrg/Service",
              number: 1,
              body: "Bot comment",
              title: "",
              labels: [],
              people: [],
              reason: "completed",
              files: null,
            });
            expect(commentAuthHeaders[0]).toBe("Bearer ghs_bot_install_token_abc123");

            // Fallback when relay returns 503: workflowApi.change falls back to user token.
            const fallbackDir = yield* fs.makeTempDirectoryScoped({
              prefix: "t3-bot-github-bot-fb-",
            });
            installationStatus = 503;
            const githubFallback = yield* makeBotGitHub(fallbackDir, () => {}, mockFetch, {
              apiUrl: "https://relay.openbot.test",
              now: () => nowMs,
            });
            yield* githubFallback.action({ _tag: "connect", token: "ghu_fallback_user_1" });
            yield* githubFallback.workflowApi.change({
              action: "comment",
              repository: "AcmeOrg/Service",
              number: 1,
              body: "Fallback comment",
              title: "",
              labels: [],
              people: [],
              reason: "completed",
              files: null,
            });
            expect(commentAuthHeaders[1]).toBe("Bearer ghu_fallback_user_1");
          }).pipe(Effect.provide(testLayer("t3-bot-github-bot-cfg-")));
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "guards against stale device flow races and surfaces OPENBOT_MAX_GITHUB_ACCOUNTS errors instead of swallowing them",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-bot-github-race-" });
          let releaseStaleUser: (() => void) | null = null;
          const staleUserReached = Deferred.makeUnsafe<void>();
          const staleReposServed = Deferred.makeUnsafe<void>();
          let deviceFlowNum = 0;

          const mockFetch: typeof fetch = async (input, init) => {
            const url =
              typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
            const auth = new Headers(init?.headers).get("authorization") ?? "";
            if (url === "https://github.com/login/device/code") {
              deviceFlowNum += 1;
              return makeJsonResponse({
                device_code: `dev-code-${deviceFlowNum}`,
                user_code: `CODE-000${deviceFlowNum}`,
                verification_uri: "https://github.com/login/device",
                expires_in: 900,
                interval: 1,
              });
            }
            if (url === "https://github.com/login/oauth/access_token") {
              const body = String(init?.body ?? "");
              if (body.includes("dev-code-1")) {
                return makeJsonResponse({ access_token: "ghu_stale_flow_token" });
              }
              if (body.includes("dev-code-2")) {
                return makeJsonResponse({ error: "authorization_pending" });
              }
              return makeJsonResponse({ access_token: "ghu_overflow_token_11" });
            }
            if (url === "https://api.github.com/user") {
              if (auth.includes("ghu_stale_flow_token")) {
                await new Promise<void>((resolve) => {
                  releaseStaleUser = resolve;
                  Deferred.doneUnsafe(staleUserReached, Exit.void);
                });
                return makeJsonResponse({ id: 999, login: "stale-user", avatar_url: null });
              }
              if (auth.includes("ghu_overflow_token_11")) {
                return makeJsonResponse({ id: 1011, login: "user-11", avatar_url: null });
              }
              const match = /tok_user_(\d+)/u.exec(auth);
              const idx = Number(match?.[1] ?? 1);
              return makeJsonResponse({ id: idx, login: `user-${idx}`, avatar_url: null });
            }
            if (url.startsWith("https://api.github.com/user/repos")) {
              if (auth.includes("ghu_stale_flow_token")) {
                Deferred.doneUnsafe(staleReposServed, Exit.void);
              }
              return makeJsonResponse([]);
            }
            return makeJsonResponse({ message: "Not Found" }, 404);
          };

          yield* Effect.gen(function* () {
            let changeCount = 0;
            let watchOverflow = false;
            const overflowDone = Deferred.makeUnsafe<void>();
            let githubHandle: Effect.Success<ReturnType<typeof makeBotGitHub>> | null = null;
            const github = yield* makeBotGitHub(
              baseDir,
              () => {
                changeCount += 1;
                if (watchOverflow && githubHandle && githubHandle.snapshot().state !== "pending") {
                  Deferred.doneUnsafe(overflowDone, Exit.void);
                }
              },
              mockFetch,
            );
            githubHandle = github;

            // 1. Start device flow 1, wait until it reaches /user, then supersede with flow 2.
            yield* github.action({ _tag: "startDeviceFlow" });
            yield* Deferred.await(staleUserReached);
            expect(releaseStaleUser).not.toBeNull();
            const flow2Snap = yield* github.action({ _tag: "startDeviceFlow" });
            expect(flow2Snap.userCode).toBe("CODE-0002");

            // Release stale flow 1: it MUST NOT overwrite pendingDevice or add "stale-user".
            const release = releaseStaleUser as (() => void) | null;
            release?.();
            yield* Effect.yieldNow;
            expect(github.snapshot().state).toBe("pending");
            expect(github.snapshot().userCode).toBe("CODE-0002");
            expect(github.accounts()).toHaveLength(0);
            yield* github.action({ _tag: "cancelDeviceFlow" });

            // 2. Fill up to OPENBOT_MAX_GITHUB_ACCOUNTS (10), then try adding an 11th via device flow.
            for (let i = 1; i <= OPENBOT_MAX_GITHUB_ACCOUNTS; i += 1) {
              yield* github.action({
                _tag: i === 1 ? "connect" : "addAccount",
                token: `tok_user_${i}_abcdef`,
              });
            }
            expect(github.accounts()).toHaveLength(OPENBOT_MAX_GITHUB_ACCOUNTS);
            const beforeOverflowChanges = changeCount;
            watchOverflow = true;
            yield* github.action({ _tag: "startDeviceFlow" });
            yield* Deferred.await(overflowDone);
            const afterOverflow = github.snapshot();
            expect(afterOverflow.state).toBe("connected");
            expect(afterOverflow.error).toContain(String(OPENBOT_MAX_GITHUB_ACCOUNTS));
            expect(changeCount).toBeGreaterThan(beforeOverflowChanges);
            expect(github.accounts()).toHaveLength(OPENBOT_MAX_GITHUB_ACCOUNTS);
            void staleReposServed;
          }).pipe(Effect.provide(testLayer("t3-bot-github-race-cfg-")));
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "runs loopback StreamableHTTP MCP proxy with SSE/JSON, Mcp-Session-Id, 404 retry, 401 refusal, hints, repo scoping, and openbot_read_result_page",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-bot-github-loopback-" });
          let upstreamSessionSeq = 0;
          let failNextCallWith404 = false;
          let failNextCallWith401 = false;
          const upstreamTokensSeen: string[] = [];

          const mockFetch: typeof fetch = async (input, init) => {
            const url =
              typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
            const headers = new Headers(init?.headers);
            const auth = headers.get("authorization") ?? "";

            if (url === "https://api.github.com/user") {
              if (auth.includes("tok_bob")) {
                return makeJsonResponse({ id: 2, login: "bob", avatar_url: null });
              }
              return makeJsonResponse({ id: 1, login: "alice", avatar_url: null });
            }
            if (url.startsWith("https://api.github.com/user/repos")) {
              if (auth.includes("tok_bob")) {
                return makeJsonResponse([
                  { full_name: "bob/private-repo", private: true, permissions: { push: true } },
                ]);
              }
              return makeJsonResponse([
                { full_name: "alice/app", private: false, permissions: { push: true } },
              ]);
            }
            if (url === "https://api.github.com/repos/alice/missing-repo") {
              return makeJsonResponse({ message: "Not Found" }, 404);
            }

            // Mock upstream GitHub Copilot StreamableHTTP MCP server.
            if (url === "https://api.githubcopilot.com/mcp/") {
              const rpc = JSON.parse(String(init?.body ?? "{}")) as {
                id?: number;
                method?: string;
                params?: Record<string, unknown>;
              };
              if (rpc.method === "initialize") {
                upstreamSessionSeq += 1;
                return makeJsonResponse(
                  {
                    jsonrpc: "2.0",
                    id: rpc.id,
                    result: {
                      protocolVersion: "2025-03-26",
                      capabilities: { tools: {}, prompts: {}, resources: {} },
                      serverInfo: { name: "github-copilot-mcp", version: "1.0.0" },
                      instructions: "Use GitHub MCP carefully.",
                    },
                  },
                  200,
                  { "Mcp-Session-Id": `sess-${upstreamSessionSeq}` },
                );
              }
              if (rpc.method === "notifications/initialized") {
                return new Response("", { status: 202 });
              }
              if (failNextCallWith404) {
                failNextCallWith404 = false;
                return new Response("Session expired", { status: 404 });
              }
              if (failNextCallWith401) {
                failNextCallWith401 = false;
                return new Response("Unauthorized", { status: 401 });
              }
              if (rpc.method === "tools/list") {
                // Return SSE response to verify text/event-stream parsing!
                const ssePayload = {
                  jsonrpc: "2.0",
                  id: rpc.id,
                  result: {
                    tools: [
                      {
                        name: "get_commit",
                        description: "Get commit",
                        outputSchema: { type: "object" },
                      },
                      {
                        name: "hidden_ui_tool",
                        _meta: { ui: { visibility: ["app"] } },
                      },
                      { name: "create_repository", description: "Create repo" },
                    ],
                  },
                };
                return new Response(`event: message\ndata: ${JSON.stringify(ssePayload)}\n\n`, {
                  status: 200,
                  headers: { "Content-Type": "text/event-stream" },
                });
              }
              if (rpc.method === "prompts/list") {
                return makeJsonResponse({
                  jsonrpc: "2.0",
                  id: rpc.id,
                  result: { prompts: [{ name: "review_pr" }] },
                });
              }
              if (rpc.method === "resources/read") {
                upstreamTokensSeen.push(auth);
                return makeJsonResponse({
                  jsonrpc: "2.0",
                  id: rpc.id,
                  result: { contents: [{ uri: rpc.params?.uri, text: "resource-ok" }] },
                });
              }
              if (rpc.method === "tools/call") {
                upstreamTokensSeen.push(auth);
                const toolName = String(rpc.params?.name ?? "");
                const toolArgs = (rpc.params?.arguments ?? {}) as Record<string, unknown>;
                if (toolName === "create_repository") {
                  return makeJsonResponse({
                    jsonrpc: "2.0",
                    id: rpc.id,
                    result: {
                      isError: true,
                      content: [{ type: "text", text: "Resource not accessible by integration" }],
                    },
                  });
                }
                if (toolName === "saml_tool") {
                  return makeJsonResponse({
                    jsonrpc: "2.0",
                    id: rpc.id,
                    result: {
                      isError: true,
                      content: [
                        {
                          type: "text",
                          text: "Resource protected by organization SAML enforcement.",
                        },
                      ],
                    },
                  });
                }
                if (toolName === "missing_tool") {
                  return makeJsonResponse({
                    jsonrpc: "2.0",
                    id: rpc.id,
                    result: {
                      isError: true,
                      content: [{ type: "text", text: "404 Not Found" }],
                    },
                  });
                }
                if (toolName === "big_tool") {
                  return makeJsonResponse({
                    jsonrpc: "2.0",
                    id: rpc.id,
                    result: {
                      content: [{ type: "text", text: "X".repeat(2_500) }],
                    },
                  });
                }
                return makeJsonResponse({
                  jsonrpc: "2.0",
                  id: rpc.id,
                  result: {
                    content: [
                      {
                        type: "text",
                        text: JSON.stringify({
                          toolName,
                          sessionId: headers.get("mcp-session-id"),
                          owner: toolArgs.owner,
                          repo: toolArgs.repo,
                        }),
                      },
                    ],
                  },
                });
              }
            }
            return makeJsonResponse({ message: "Not Found" }, 404);
          };

          yield* Effect.gen(function* () {
            const github = yield* makeBotGitHub(baseDir, () => {}, mockFetch);
            yield* github.action({ _tag: "connect", token: "tok_alice_12345" });
            yield* github.action({ _tag: "addAccount", token: "tok_bob_67890" });

            const proxy = yield* makeGitHubMcpProxy({
              github,
              allowedReposForAgent: (agentId) =>
                agentId === "bot-dev"
                  ? ["alice/app", "alice/missing-repo", "bob/private-repo"]
                  : [],
              httpFetch: mockFetch,
              pageSizeBytes: 1_200,
              startServer: true,
            });

            const proxyUrl = proxy.url();
            expect(proxyUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/u);

            const cfg = proxy.mcpConfigForAgent("bot-dev");
            expect(cfg).not.toBeNull();
            expect(cfg?.id).toBe("openbot-github");
            expect(cfg?.url).toBe(proxyUrl);
            expect(proxy.mcpConfigForAgent("unauthorized-bot")).toBeNull();

            // Auth and method checks on loopback endpoint.
            const httpClient = yield* HttpClient.HttpClient;
            const unauthRes = yield* httpClient.execute(
              HttpClientRequest.post(proxyUrl!).pipe(HttpClientRequest.bodyText("{}")),
            );
            expect(unauthRes.status).toBe(401);
            const methodRes = yield* httpClient.execute(
              HttpClientRequest.get(proxyUrl!).pipe(HttpClientRequest.setHeaders(cfg!.headers)),
            );
            expect(methodRes.status).toBe(405);

            const postMcp = Effect.fn("Test.postMcp")(function* (
              body: Record<string, unknown>,
              extraHeaders: Record<string, string> = {},
            ) {
              const res = yield* httpClient.execute(
                HttpClientRequest.post(proxyUrl!).pipe(
                  HttpClientRequest.setHeaders({
                    ...cfg!.headers,
                    "Content-Type": "application/json",
                    ...extraHeaders,
                  }),
                  HttpClientRequest.bodyJsonUnsafe(body),
                ),
              );
              const json = (yield* res.json) as Record<string, unknown>;
              return { status: res.status, json };
            });

            // 1. initialize forwards capabilities & instructions.
            const initRes = yield* postMcp({
              jsonrpc: "2.0",
              id: 1,
              method: "initialize",
              params: { protocolVersion: "2025-03-26" },
            });
            expect(initRes.status).toBe(200);
            expect(
              (
                initRes.json.result as {
                  instructions?: string;
                  capabilities?: Record<string, unknown>;
                }
              ).instructions,
            ).toBe("Use GitHub MCP carefully.");
            expect(
              (initRes.json.result as { capabilities?: { prompts?: unknown; resources?: unknown } })
                .capabilities?.prompts,
            ).toBeDefined();

            // 2. tools/list parses upstream SSE, filters hidden UI tools, appends openbot_read_result_page, strips outputSchema with header.
            const listRes = yield* postMcp(
              { jsonrpc: "2.0", id: 2, method: "tools/list" },
              { [GITHUB_TEXT_PAGES_HEADER]: "1" },
            );
            const listedTools = (
              listRes.json.result as { tools: Array<{ name: string; outputSchema?: unknown }> }
            ).tools;
            expect(listedTools.map((t) => t.name)).toEqual([
              "get_commit",
              "create_repository",
              GITHUB_PAGE_TOOL.name,
            ]);
            expect(listedTools[0]?.outputSchema).toBeUndefined();

            // 3. prompts/list and resources/read with repo scoping.
            const promptsRes = yield* postMcp({ jsonrpc: "2.0", id: 3, method: "prompts/list" });
            expect(
              (promptsRes.json.result as { prompts: Array<{ name: string }> }).prompts,
            ).toEqual([{ name: "review_pr" }]);
            const readAllowed = yield* postMcp({
              jsonrpc: "2.0",
              id: 4,
              method: "resources/read",
              params: { uri: "repo://bob/private-repo/README.md" },
            });
            expect(readAllowed.json.result).toBeDefined();
            expect(upstreamTokensSeen.at(-1)).toBe("Bearer tok_bob_67890");
            const readDenied = yield* postMcp({
              jsonrpc: "2.0",
              id: 5,
              method: "resources/read",
              params: { uri: "repo://evil/secret/README.md" },
            });
            expect(readDenied.json.error).toBeDefined();

            // Non-repo:// resource URIs must be rejected for restricted agents
            const readNonRepoDenied = yield* postMcp({
              jsonrpc: "2.0",
              id: 501,
              method: "resources/read",
              params: { uri: "https://github.com/evil/secret/blob/main/README.md" },
            });
            expect(readNonRepoDenied.json.error).toBeDefined();

            const readGistDenied = yield* postMcp({
              jsonrpc: "2.0",
              id: 502,
              method: "resources/read",
              params: { uri: "gist://12345" },
            });
            expect(readGistDenied.json.error).toBeDefined();

            // Nested object/array repo & owner refs in tools/call arguments must be rejected
            const nestedArrayRepoDenied = yield* postMcp({
              jsonrpc: "2.0",
              id: 503,
              method: "tools/call",
              params: {
                name: "get_commit",
                arguments: { repos: ["evil/secret"] },
              },
            });
            expect(
              (nestedArrayRepoDenied.json.result as { isError?: boolean } | undefined)?.isError,
            ).toBe(true);

            const nestedUrlDenied = yield* postMcp({
              jsonrpc: "2.0",
              id: 504,
              method: "tools/call",
              params: {
                name: "get_commit",
                arguments: {
                  nested: {
                    items: [{ note: "check https://github.com/evil/secret/pull/1" }],
                  },
                },
              },
            });
            expect(
              (nestedUrlDenied.json.result as { isError?: boolean } | undefined)?.isError,
            ).toBe(true);

            const nestedQueryDenied = yield* postMcp({
              jsonrpc: "2.0",
              id: 505,
              method: "tools/call",
              params: {
                name: "get_commit",
                arguments: { filters: ["repo:evil/secret is:open"] },
              },
            });
            expect(
              (nestedQueryDenied.json.result as { isError?: boolean } | undefined)?.isError,
            ).toBe(true);

            // 4. tools/call uses repo-scoped token and auto-retries once on HTTP 404 session expiry.
            failNextCallWith404 = true;
            const retryCall = yield* postMcp({
              jsonrpc: "2.0",
              id: 6,
              method: "tools/call",
              params: { name: "get_commit", arguments: { owner: "bob", repo: "private-repo" } },
            });
            const retryText = (retryCall.json.result as { content: Array<{ text: string }> })
              .content[0]?.text;
            expect(JSON.parse(retryText ?? "{}")).toMatchObject({
              toolName: "get_commit",
              owner: "bob",
              repo: "private-repo",
            });
            expect(upstreamTokensSeen.at(-1)).toBe("Bearer tok_bob_67890");

            // 5. create_repository permission hint, SAML hint, and canRead=false notVisible hint.
            const createHintRes = yield* postMcp({
              jsonrpc: "2.0",
              id: 7,
              method: "tools/call",
              params: {
                name: "create_repository",
                arguments: { owner: "alice", name: "new-repo" },
              },
            });
            expect(
              (createHintRes.json.result as { content: Array<{ text: string }> }).content[0]?.text,
            ).toBe(REPOSITORY_CREATION_HINT);

            const samlRes = yield* postMcp({
              jsonrpc: "2.0",
              id: 8,
              method: "tools/call",
              params: { name: "saml_tool", arguments: { owner: "alice", repo: "app" } },
            });
            expect(
              (samlRes.json.result as { content: Array<{ text: string }> }).content[0]?.text,
            ).toBe(singleSignOnHint("alice"));

            const notVisibleRes = yield* postMcp({
              jsonrpc: "2.0",
              id: 9,
              method: "tools/call",
              params: { name: "missing_tool", arguments: { owner: "alice", repo: "missing-repo" } },
            });
            expect(
              (notVisibleRes.json.result as { content: Array<{ text: string }> }).content[0]?.text,
            ).toBe(notVisibleHint("alice/missing-repo"));

            // 6. Large response splits via openbot_read_result_page cursor <uuid>.<n>.
            const bigRes = yield* postMcp({
              jsonrpc: "2.0",
              id: 10,
              method: "tools/call",
              params: { name: "big_tool", arguments: { owner: "alice", repo: "app" } },
            });
            const bigBlocks = (bigRes.json.result as { content: Array<{ text: string }> }).content;
            const cursorMatch = /cursor "([a-f0-9-]{36}\.1)"/u.exec(bigBlocks.at(-1)?.text ?? "");
            expect(cursorMatch?.[1]).toBeTruthy();

            const page2Res = yield* postMcp({
              jsonrpc: "2.0",
              id: 11,
              method: "tools/call",
              params: {
                name: GITHUB_PAGE_TOOL.name,
                arguments: { cursor: cursorMatch![1] },
              },
            });
            const page2Blocks = (page2Res.json.result as { content: Array<{ text: string }> })
              .content;
            expect(page2Blocks.some((b) => b.text.includes("X"))).toBe(true);

            // 7. Strict repo scoping on partial owner-only, repo-only, and nested params in direct callTool.
            for (const badArgs of [
              { owner: "evil-org" },
              { repo: "secret-only" },
              { repo: "evil-org/secret" },
              { nested: { owner: "evil-org", repo: "app" } },
              { repository: "evil-org/secret" },
              { org: "evil-org" },
            ]) {
              const blocked = yield* proxy
                .callTool({
                  agentId: "bot-dev",
                  name: "get_commit",
                  arguments: badArgs,
                })
                .pipe(Effect.result);
              expect(Result.isFailure(blocked) && blocked.failure.reason).toBe("refused");
            }

            // 8. Upstream HTTP 401 refuses token and invalidates pending pages.
            failNextCallWith401 = true;
            const res401 = yield* postMcp({
              jsonrpc: "2.0",
              id: 12,
              method: "tools/call",
              params: { name: "get_commit", arguments: { owner: "alice", repo: "app" } },
            });
            expect((res401.json.result as { isError?: boolean }).isError).toBe(true);
            const pageAfter401 = yield* postMcp({
              jsonrpc: "2.0",
              id: 13,
              method: "tools/call",
              params: { name: GITHUB_PAGE_TOOL.name, arguments: { cursor: cursorMatch![1] } },
            });
            expect((pageAfter401.json.result as { isError?: boolean }).isError).toBe(true);
          }).pipe(Effect.provide(testLayer("t3-bot-github-loopback-cfg-")));
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );

  it("enforces UTF-8 byte splits with surrogate-pair safety and 8 MiB/bounded cache eviction in GitHubMcpResults", () => {
    // 1. Surrogate-pair safety on 4-byte emoji characters.
    const emojiText = "🚀🔥✨".repeat(500);
    const chunks = splitTextByUtf8JsonBytes(emojiText, 61);
    expect(chunks.join("")).toBe(emojiText);
    for (const chunk of chunks) {
      expect(hasLoneSurrogate(chunk)).toBe(false);
      expect(Buffer.byteLength(JSON.stringify(chunk), "utf8") - 2).toBeLessThanOrEqual(61);
    }

    // 2. Total pending bytes cap evicts oldest cached results FIFO and rejects oversized single replies.
    let now = 1_000_000;
    const pager = new GitHubMcpResults({
      maxResultBytes: 1_024,
      maxPendingBytes: 4_000,
      pageLifetimeMs: 300_000,
      now: () => now,
    });
    const access = {
      user: Symbol("u"),
      source: Symbol("s"),
      agentId: "bot-1",
      owner: "acme",
      name: "app",
    };

    const tooBig = pager.first(
      { content: [{ type: "text", text: "Z".repeat(5_000) }] },
      "text",
      access,
    );
    expect(tooBig.isError).toBe(true);
    expect(tooBig.content[0]?.text).toContain("too large");

    const firstPaged = pager.first(
      { content: [{ type: "text", text: "A".repeat(2_200) }] },
      "text",
      access,
    );
    const firstCursor = /cursor "([a-f0-9-]{36}\.1)"/u.exec(
      firstPaged.content.at(-1)?.text ?? "",
    )?.[1];
    expect(firstCursor).toBeTruthy();
    expect(pager.pendingBytes()).toBeLessThanOrEqual(4_000);

    // Adding a second 2.2 KB entry exceeds the 4 KB cap and must evict the first entry.
    const secondPaged = pager.first(
      { content: [{ type: "text", text: "B".repeat(2_200) }] },
      "text",
      access,
    );
    const secondCursor = /cursor "([a-f0-9-]{36}\.1)"/u.exec(
      secondPaged.content.at(-1)?.text ?? "",
    )?.[1];
    expect(secondCursor).toBeTruthy();
    expect(pager.pendingBytes()).toBeLessThanOrEqual(4_000);
    expect(pager.read(firstCursor, () => true).isError).toBe(true);
    expect(pager.read(secondCursor, () => true).isError).toBeUndefined();

    // Advancing clock past 5-minute TTL expires the remaining page.
    now += 300_001;
    expect(pager.read(secondCursor, () => true).isError).toBe(true);
    pager.clearAll();
    expect(pager.pendingBytes()).toBe(0);
  });

  it.effect(
    "builds agentEnvironment() without raw GH_TOKEN, writes routing/config files atomically at 0o600, keys accounts by userId, caps envelopes at 256KB, and registers secrets",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-bot-github-env-" });
          let renamedLogin = "octo-old";
          const registeredSecrets: string[] = [];

          const mockFetch: typeof fetch = async (input, init) => {
            const url =
              typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
            const auth = new Headers(init?.headers).get("authorization") ?? "";
            if (url === "https://api.github.com/user") {
              if (auth.includes("second_custom_secret")) {
                return makeJsonResponse({ id: 200, login: "teammate", avatar_url: null });
              }
              return makeJsonResponse({ id: 100, login: renamedLogin, avatar_url: null });
            }
            if (url.startsWith("https://api.github.com/user/repos")) {
              if (auth.includes("second_custom_secret")) {
                return makeJsonResponse([
                  { full_name: "teammate/service", private: true, permissions: { push: true } },
                ]);
              }
              return makeJsonResponse([
                { full_name: `${renamedLogin}/core`, private: false, permissions: { push: true } },
              ]);
            }
            return makeJsonResponse({ message: "Not Found" }, 404);
          };

          yield* Effect.gen(function* () {
            const github = yield* makeBotGitHub(baseDir, () => {}, mockFetch, {
              registerSecretValue: (val) => registeredSecrets.push(val),
            });

            yield* github.action({
              _tag: "connect",
              token: "custom_unprefixed_secret_alpha",
            });
            yield* github.action({
              _tag: "addAccount",
              token: "second_custom_secret_beta",
            });

            // 1. Secret registration & redaction for custom non-prefixed tokens.
            expect(registeredSecrets).toContain("custom_unprefixed_secret_alpha");
            expect(registeredSecrets).toContain("second_custom_secret_beta");
            expect(redactGitHubSecrets("leaked custom_unprefixed_secret_alpha here")).toBe(
              "leaked [redacted] here",
            );

            // 2. agentEnvironment() & cliEnvironment() emit GH_CONFIG_DIR + GIT_CONFIG_PARAMETERS/COUNT and NEVER raw GH_TOKEN.
            const envParams = github.agentEnvironment();
            expect(envParams.GH_CONFIG_DIR).toBe(path.join(baseDir, "openbot-github-cli", "gh"));
            expect(envParams.GIT_CONFIG_PARAMETERS).toContain(
              "credential.https://github.com.useHttpPath=true",
            );
            expect(envParams.GIT_CONFIG_PARAMETERS).toContain("repositories");
            expect(envParams.GIT_CONFIG_PARAMETERS).toContain("owners");
            expect("GH_TOKEN" in envParams).toBe(false);
            expect("GH_TOKEN" in github.cliEnvironment()).toBe(false);

            const envCount = github.agentEnvironment(undefined, { GIT_CONFIG_COUNT: "1" }, "count");
            expect(envCount.GIT_CONFIG_COUNT).toBe("4");
            expect(envCount.GIT_CONFIG_KEY_1).toBe("credential.https://github.com.helper");
            expect(envCount.GIT_CONFIG_KEY_3).toBe("credential.https://github.com.useHttpPath");
            expect("GH_TOKEN" in envCount).toBe(false);

            // Explicit empty repo grant returns empty env for that agent.
            yield* github.action({
              _tag: "setAgentRepos",
              agentId: "locked-bot",
              repositories: [],
            });
            expect(github.agentEnvironment("locked-bot")).toEqual({});

            // 3. CLI files + store file written atomically with mode 0o600 and proper routing content.
            const configYml = yield* fs.readFileString(
              path.join(baseDir, "openbot-github-cli", "gh", "config.yml"),
            );
            expect(configYml).toBe('version: "1"\n');
            const reposTsv = yield* fs.readFileString(
              path.join(baseDir, "openbot-github-cli", "repositories"),
            );
            expect(reposTsv).toContain("teammate/service\tsecond_custom_secret_beta");
            const ownersTsv = yield* fs.readFileString(
              path.join(baseDir, "openbot-github-cli", "owners"),
            );
            expect(ownersTsv).toContain("octo-old\tcustom_unprefixed_secret_alpha");
            expect(ownersTsv).toContain("teammate\tsecond_custom_secret_beta");

            const platform = yield* HostProcess.Platform;
            if (platform !== "win32") {
              for (const secretFile of [
                path.join(baseDir, "openbot-github.json"),
                path.join(baseDir, "openbot-github-cli", "token"),
                path.join(baseDir, "openbot-github-cli", "gh", "hosts.yml"),
              ]) {
                const stat = yield* fs.stat(secretFile);
                expect(stat.mode & 0o777).toBe(0o600);
              }
            }

            // 4. userId keying prevents duplicating accounts on GitHub username rename.
            renamedLogin = "octo-renamed";
            yield* github.action({
              _tag: "connect",
              token: "custom_unprefixed_secret_alpha",
            });
            expect(github.accounts()).toHaveLength(2);
            expect(github.login()).toBe("octo-renamed");
            expect(github.accounts().map((a) => a.login)).toEqual(["octo-renamed", "teammate"]);

            // 5. Enforces 256 KB envelope limit when loading openbot-github.json.
            const oversizeDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-bot-github-big-" });
            yield* fs.writeFileString(
              path.join(oversizeDir, "openbot-github.json"),
              "x".repeat(MAX_GITHUB_ENVELOPE_BYTES + 10),
            );
            const oversizeGh = yield* makeBotGitHub(oversizeDir, () => {}, mockFetch);
            expect(oversizeGh.snapshot().connected).toBe(false);
            expect(oversizeGh.snapshot().error).toContain("256 KB");
          }).pipe(Effect.provide(testLayer("t3-bot-github-env-cfg-")));
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );
});
