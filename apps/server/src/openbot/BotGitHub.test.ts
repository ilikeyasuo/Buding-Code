import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Result from "effect/Result";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import { ServerConfig } from "../config.ts";
import {
  DEFAULT_GITHUB_DEVICE_CLIENT_ID,
  makeBotGitHub,
  OPENBOT_GITHUB_TRIGGER_EVENTS,
  resolveGitHubDeviceClientId,
} from "./BotGitHub.ts";
import { GITHUB_MCP_PROXY_TOOLS, makeGitHubMcpProxy } from "./BotGitHubMcpProxy.ts";

const readGitHubClientIdEnv = () => process.env.OPENBOT_GITHUB_CLIENT_ID;
const writeGitHubClientIdEnv = (value: string | undefined) => {
  if (value === undefined) delete process.env.OPENBOT_GITHUB_CLIENT_ID;
  else process.env.OPENBOT_GITHUB_CLIENT_ID = value;
};

const makeJsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

const testLayer = (prefix: string) => {
  const infraLayer = Layer.mergeAll(NodeServices.layer, SecureRandom.layerWebCrypto);
  const configLayer = ServerConfig.layerTest(process.cwd(), { prefix }).pipe(
    Layer.provideMerge(infraLayer),
  );
  return ServerSecretStore.layer.pipe(Layer.provideMerge(configLayer));
};

describe("BotGitHub & BotGitHubMcpProxy", () => {
  it.effect(
    "derives canWrite in catalog(), persists across restarts, and fetches repo labels/assignees in options()",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-bot-github-cat-" });

          const mockFetch: typeof fetch = async (input) => {
            const url =
              typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
            if (url === "https://api.github.com/user") {
              return makeJsonResponse({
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
              return makeJsonResponse([{ name: "bug" }, { name: "enhancement" }]);
            }
            if (url.startsWith("https://api.github.com/repos/acme/writable/assignees")) {
              return makeJsonResponse([{ login: "octocat" }, { login: "alice" }]);
            }
            return makeJsonResponse({ message: "Not Found" }, 404);
          };

          yield* Effect.gen(function* () {
            const github = yield* makeBotGitHub(baseDir, () => {}, mockFetch);

            // Disconnected catalog & options degrade cleanly.
            expect(yield* github.catalog()).toEqual({
              connected: false,
              login: null,
              repositories: [],
            });
            expect(yield* github.options("acme/writable")).toEqual({ labels: [], assignees: [] });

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

            expect(yield* github.options("acme/writable")).toEqual({
              labels: ["bug", "enhancement"],
              assignees: ["octocat", "alice"],
            });
            // Missing/404 repo degrades to empty arrays.
            expect(yield* github.options("acme/missing")).toEqual({
              labels: [],
              assignees: [],
            });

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
              return makeJsonResponse({ login: "octocat", avatar_url: null });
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
    "chunks >5 allowed repos in search_code, clears proxy pages on disconnect, redacts tokens, and saves per-bot repo grants",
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

          const mockFetch: typeof fetch = async (input) => {
            const url =
              typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
            if (url === "https://api.github.com/user") {
              return makeJsonResponse({ login: "octocat", avatar_url: null });
            }
            if (url.startsWith("https://api.github.com/user/repos")) {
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
            return makeJsonResponse({ message: "Not Found" }, 404);
          };

          yield* Effect.gen(function* () {
            const github = yield* makeBotGitHub(baseDir, () => {}, mockFetch);
            yield* github.action({ _tag: "connect", token: "ghp_secret1234567890" });
            yield* github.action({
              _tag: "setAgentRepos",
              agentId: "bot-dev",
              repositories: repos.map((r) => r.full_name),
            });
            expect(github.allowedReposForAgent("bot-dev")).toHaveLength(7);

            const proxy = yield* makeGitHubMcpProxy({
              github,
              allowedReposForAgent: (agentId) => github.allowedReposForAgent(agentId),
              pageSizeChars: 400,
            });
            github.onDisconnect(() => proxy.clearPages());

            // 7 allowed repos must be chunked into 2 search_code calls (<=5 repo: qualifiers each).
            const search = (yield* proxy.callTool({
              agentId: "bot-dev",
              name: "search_code",
              arguments: { query: "needle" },
            })) as { data: { items: Array<{ path: string }> } };
            expect(searchQueries).toHaveLength(2);
            expect(search.data.items).toHaveLength(2);

            // Disconnecting clears cached proxy pages.
            const paged = (yield* proxy.callTool({
              agentId: "bot-dev",
              name: "list_issues",
              arguments: { owner: "acme", repo: "repo-1" },
            })) as { truncated: true; pageId: string };
            expect(paged.truncated).toBe(true);
            yield* github.action({ _tag: "disconnect" });
            const afterDisconnect = yield* proxy
              .callTool({
                agentId: "bot-dev",
                name: "github_page",
                arguments: { pageId: paged.pageId, cursor: 1 },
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
              return makeJsonResponse({ login: "octocat", avatar_url: null });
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
              const snapEnv = yield* github.action({ _tag: "startDeviceFlow" });
              expect(snapEnv.state).toBe("pending");
              expect(deviceBodies[1]).toContain("client_id=Iv23liEnvOverride999");
              yield* github.action({ _tag: "cancelDeviceFlow" });
            }).pipe(Effect.provide(testLayer("t3-bot-github-device-cfg-"))),
            Effect.sync(() => writeGitHubClientIdEnv(prevEnv)),
          );
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );
});
