// oxlint-disable-next-line effecttsgo/node-builtin-import -- Local loopback relay test server for verifying encrypted uploads.
import * as NodeHttp from "node:http";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as HttpRouter from "effect/http/HttpRouter";
import * as Layer from "effect/Layer";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as TestClock from "effect/testing/TestClock";

import {
  makeBotDashboardPages,
  OPENBOT_DASHBOARD_PAGE_PATH_PREFIX,
  type PublishedPageHttpRequest,
  type PublishedPageHttpResponse,
} from "./BotDashboardPages.ts";

const makeMockRes = () => {
  const headers: Record<string, string> = {};
  let body = "";
  const res: PublishedPageHttpResponse & {
    readonly headers: Record<string, string>;
    readonly readBody: () => string;
  } = {
    statusCode: 200,
    headers,
    setHeader(name, value) {
      headers[name.toLowerCase()] = value;
    },
    end(chunk) {
      if (chunk !== undefined) {
        body += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
      }
    },
    readBody: () => body,
  };
  return res;
};

let randomDraws = 0;
const testLayer = Layer.merge(
  NodeServices.layer,
  Layer.succeed(
    SecureRandom.SecureRandom,
    SecureRandom.make((size) => new Uint8Array(size).fill(++randomDraws)),
  ),
);

describe("BotDashboardPages", () => {
  it.effect("creates, reads, updates, sets main/icon, deletes, and persists dashboard pages", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-pages-" });
        let changeCount = 0;

        const pages = yield* makeBotDashboardPages({
          stateDir,
          changed: () => {
            changeCount += 1;
          },
        });

        expect(pages.list().pages).toEqual([]);

        const created = yield* pages.action({
          _tag: "create",
          agentId: "bot-alpha",
          title: "Weekly Metrics",
          markdown: "# Metrics\n\nAll green.",
          icon: "chart",
          sources: ["stripe", "github"],
        });
        expect(created._tag).toBe("saved");
        if (created._tag !== "saved") return;

        const pageId = created.pageId;
        expect(created.list.pages).toHaveLength(1);
        expect(created.list.pages[0]?.title).toBe("Weekly Metrics");
        expect(created.list.pages[0]?.icon).toBe("chart");
        expect(changeCount).toBeGreaterThan(0);

        const readResult = yield* pages.action({ _tag: "read", pageId });
        expect(readResult._tag).toBe("page");
        if (readResult._tag === "page") {
          expect(readResult.page?.markdown).toBe("# Metrics\n\nAll green.");
          expect(readResult.page?.sources).toEqual(["stripe", "github"]);
        }

        const updated = yield* pages.action({
          _tag: "update",
          pageId,
          title: "Weekly Metrics v2",
          markdown: "# Metrics v2",
        });
        expect(updated._tag).toBe("saved");
        expect(pages.read(pageId)?.title).toBe("Weekly Metrics v2");
        expect(pages.read(pageId)?.markdown).toBe("# Metrics v2");

        const setMain = yield* pages.action({ _tag: "setMain", pageId });
        expect(setMain._tag).toBe("list");
        if (setMain._tag === "list") {
          expect(setMain.list.mainPageId).toBe(pageId);
        }

        const setIcon = yield* pages.action({ _tag: "setIcon", pageId, icon: "sparkles" });
        expect(setIcon._tag).toBe("list");
        expect(pages.read(pageId)?.icon).toBe("sparkles");

        // Reload from disk to verify persistence.
        const reloaded = yield* makeBotDashboardPages({ stateDir });
        expect(reloaded.list().mainPageId).toBe(pageId);
        expect(reloaded.read(pageId)?.title).toBe("Weekly Metrics v2");

        const deleted = yield* reloaded.action({ _tag: "delete", pageId });
        expect(deleted._tag).toBe("list");
        if (deleted._tag === "list") {
          expect(deleted.list.pages).toHaveLength(0);
        }
        expect(reloaded.read(pageId)).toBeNull();
      }),
    ).pipe(Effect.provide(testLayer)),
  );

  it.effect("runs dashboard_page agent tool and removes agent pages cleanly", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-pages-tool-" });
        const savedEvents: Array<{ pageId: string; action: string }> = [];

        const pages = yield* makeBotDashboardPages({
          stateDir,
          onSaved: (saved) => {
            savedEvents.push({ pageId: saved.pageId, action: saved.action });
            return true;
          },
        });

        const writeResult = yield* pages.runTool("bot-alpha", {
          action: "write",
          title: "Ops Overview",
          icon: "shield",
          markdown: "## Status\nOperational",
        });
        expect(writeResult.success).toBe(true);
        expect(savedEvents).toHaveLength(1);
        expect(savedEvents[0]?.action).toBe("created");

        const listResult = yield* pages.runTool("bot-alpha", { action: "list" });
        expect(listResult.success).toBe(true);

        const invalidResult = yield* pages.runTool("bot-alpha", { action: "not-a-valid-action" });
        expect(invalidResult.success).toBe(false);

        const published = yield* pages.action({
          _tag: "publish",
          pageId: savedEvents[0]!.pageId,
        });
        expect(published._tag).toBe("list");
        if (published._tag === "list") {
          expect(published.list.canPublish).toBe(true);
          expect(published.list.pages[0]?.publicUrl).toMatch(
            new RegExp(`^${OPENBOT_DASHBOARD_PAGE_PATH_PREFIX}/[a-z0-9-]+$`),
          );
        }

        yield* pages.action({
          _tag: "create",
          agentId: "bot-beta",
          title: "Beta Report",
          html: "<section>Beta</section>",
        });
        expect(pages.list().pages).toHaveLength(2);

        const afterRemove = yield* pages.removeAgent("bot-alpha");
        expect(afterRemove.pages).toHaveLength(1);
        expect(afterRemove.pages[0]?.agentId).toBe("bot-beta");
        expect(afterRemove.pages[0]?.html).toBe(true);
      }),
    ).pipe(Effect.provide(testLayer)),
  );

  it.effect(
    "publishes locally, enforces password cookie/form auth via servePublishedPage, persists across reload, and unpublishes",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const stateDir = yield* fs.makeTempDirectoryScoped({
            prefix: "t3-openbot-pages-publish-",
          });

          const pages = yield* makeBotDashboardPages({ stateDir });
          expect(pages.list().canPublish).toBe(true);

          const created = yield* pages.action({
            _tag: "create",
            agentId: "bot-alpha",
            title: "Launch Status",
            markdown:
              "# Launch\n\nAll systems **green**.\n\n| Service | Status |\n| --- | --- |\n| API | OK |\n\n![Badge](https://example.com/ok.png) ![Bad](javascript:alert(1))",
          });
          expect(created._tag).toBe("saved");
          if (created._tag !== "saved") return;
          const pageId = created.pageId;

          const published = yield* pages.action({ _tag: "publish", pageId });
          expect(published._tag).toBe("list");
          const publicUrl = pages.read(pageId)?.publicUrl ?? "";
          expect(publicUrl.startsWith(`${OPENBOT_DASHBOARD_PAGE_PATH_PREFIX}/`)).toBe(true);
          const slug = publicUrl.slice(`${OPENBOT_DASHBOARD_PAGE_PATH_PREFIX}/`.length);

          // Public GET serves rendered HTML with strict sandbox CSP & referrer policy
          const publicRes = makeMockRes();
          yield* pages.servePublishedPage(slug, { method: "GET" }, publicRes);
          expect(publicRes.statusCode).toBe(200);
          const body = publicRes.readBody();
          expect(body).toContain("<strong>green</strong>");
          expect(body).toContain("<table>");
          expect(body).toContain("<th>Service</th>");
          expect(body).toContain("<td>API</td>");
          expect(body).toContain('<img src="https://example.com/ok.png"');
          expect(body).not.toContain('src="javascript:');
          expect(publicRes.headers["content-security-policy"]).toContain("sandbox");
          expect(publicRes.headers["content-security-policy"]).toContain("default-src 'none'");
          expect(publicRes.headers["referrer-policy"]).toBe("no-referrer");

          // Protect with password
          const protectedList = yield* pages.action({
            _tag: "setProtection",
            pageId,
            password: "correct-horse-battery",
          });
          expect(protectedList._tag).toBe("list");
          expect(pages.read(pageId)?.protected).toBe(true);

          // Reload from disk preserves publication & protection cleanly
          const reloaded = yield* makeBotDashboardPages({ stateDir });
          expect(reloaded.read(pageId)?.publicUrl).toBe(publicUrl);
          expect(reloaded.read(pageId)?.protected).toBe(true);

          // Unauthenticated GET returns 401 password gate with CSP and never leaks page content
          const lockedRes = makeMockRes();
          yield* reloaded.servePublishedPage(slug, { method: "GET" }, lockedRes);
          expect(lockedRes.statusCode).toBe(401);
          expect(lockedRes.headers["content-security-policy"]).toContain("form-action 'self'");
          expect(lockedRes.readBody()).toContain('type="password"');
          expect(lockedRes.readBody()).not.toContain("<strong>green</strong>");

          // Wrong password POST returns 401
          const wrongRes = makeMockRes();
          yield* reloaded.servePublishedPage(
            slug,
            {
              method: "POST",
              headers: { "content-type": "application/x-www-form-urlencoded" },
              body: "password=wrong-pass",
            },
            wrongRes,
          );
          expect(wrongRes.statusCode).toBe(401);
          expect(wrongRes.readBody()).toContain("Incorrect password");

          // Correct password POST sets auth cookie and redirects 303
          const loginRes = makeMockRes();
          const loginReq: PublishedPageHttpRequest = {
            method: "POST",
            headers: { "content-type": "application/x-www-form-urlencoded" },
            body: "password=correct-horse-battery",
          };
          yield* reloaded.servePublishedPage(slug, loginReq, loginRes);
          expect(loginRes.statusCode).toBe(303);
          const setCookie = loginRes.headers["set-cookie"] ?? "";
          expect(setCookie).toContain("HttpOnly");
          const cookiePair = setCookie.split(";")[0] ?? "";

          // Authenticated GET with cookie serves full HTML
          const unlockedRes = makeMockRes();
          yield* reloaded.servePublishedPage(
            slug,
            { method: "GET", headers: { cookie: cookiePair } },
            unlockedRes,
          );
          expect(unlockedRes.statusCode).toBe(200);
          expect(unlockedRes.readBody()).toContain("<strong>green</strong>");

          // Unpublish removes public page and returns 404
          yield* reloaded.action({ _tag: "unpublish", pageId });
          expect(reloaded.read(pageId)?.publicUrl).toBeUndefined();
          const goneRes = makeMockRes();
          yield* reloaded.servePublishedPage(slug, { method: "GET" }, goneRes);
          expect(goneRes.statusCode).toBe(404);
        }),
      ).pipe(Effect.provide(testLayer)),
  );

  it.live(
    "renders SVG charts for chart blocks and encrypts password-protected HTML before uploading to Relay",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const stateDir = yield* fs.makeTempDirectoryScoped({
            prefix: "t3-openbot-pages-chart-relay-",
          });
          const uploadedToRelay: Array<{
            readonly slug: string;
            readonly title: string;
            readonly html: string;
            readonly protected: boolean;
          }> = [];

          const relayServer = yield* Effect.acquireRelease(
            Effect.callback<{ readonly server: NodeHttp.Server; readonly url: string }>(
              (resume) => {
                const server = NodeHttp.createServer((req, res) => {
                  const chunks: Buffer[] = [];
                  req.on("data", (chunk: Buffer) => chunks.push(chunk));
                  req.on("end", () => {
                    if (req.method === "POST" && req.url === "/v1/openbot/pages") {
                      const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
                        slug: string;
                        title: string;
                        html: string;
                        protected: boolean;
                      };
                      uploadedToRelay.push(parsed);
                      res.writeHead(200, { "content-type": "application/json" });
                      res.end(JSON.stringify({ url: `https://pages.example.test/${parsed.slug}` }));
                      return;
                    }
                    res.writeHead(204);
                    res.end();
                  });
                });
                server.listen(0, "127.0.0.1", () => {
                  const addr = server.address();
                  const port = typeof addr === "object" && addr ? addr.port : 0;
                  resume(Effect.succeed({ server, url: `http://127.0.0.1:${port}` }));
                });
              },
            ),
            ({ server }) =>
              Effect.callback<void>((resume) => {
                server.close(() => resume(Effect.void));
              }),
          );

          const pages = yield* makeBotDashboardPages({
            stateDir,
            relayUrl: relayServer.url,
            relayAuthToken: () => "test-relay-token",
          });

          const created = yield* pages.action({
            _tag: "create",
            agentId: "bot-alpha",
            title: "Revenue Chart",
            markdown: [
              "# Quarterly Revenue",
              "",
              "SECRET_KPI_MARKER_98765",
              "",
              "```chart",
              "type: bar",
              "title: Revenue",
              "Quarter, Revenue",
              "Q1, 10",
              "Q2, 25",
              "```",
            ].join("\n"),
          });
          expect(created._tag).toBe("saved");
          if (created._tag !== "saved") return;
          const pageId = created.pageId;

          // Unprotected publish uploads rendered SVG chart HTML.
          yield* pages.action({ _tag: "publish", pageId });
          expect(uploadedToRelay).toHaveLength(1);
          expect(uploadedToRelay[0]?.protected).toBe(false);
          expect(uploadedToRelay[0]?.html).toContain("<svg");
          expect(uploadedToRelay[0]?.html).toContain("SECRET_KPI_MARKER_98765");

          // Adding password protection MUST encrypt the HTML before syncing to Relay.
          yield* pages.action({
            _tag: "setProtection",
            pageId,
            password: "relay-secret-password",
          });
          expect(uploadedToRelay).toHaveLength(2);
          const sealedUpload = uploadedToRelay[1]!;
          expect(sealedUpload.protected).toBe(true);
          expect(sealedUpload.title).not.toContain("Revenue Chart");
          expect(sealedUpload.html).toContain('id="sealed"');
          expect(sealedUpload.html).not.toContain("SECRET_KPI_MARKER_98765");
          expect(sealedUpload.html).not.toContain("Quarterly Revenue");
        }),
      ).pipe(Effect.provide(testLayer)),
  );

  it.effect(
    "formats publicUrl cleanly in runTool, validates password length without trimming, serializes localPublish, and cleans slugs in reconcileAgents",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-pages-m4-" });
          const pages = yield* makeBotDashboardPages({ stateDir });

          // 1. runTool write + publish formats publicUrl without raw 127.0.0.1/artifacts leak.
          const created = yield* pages.runTool("bot-alpha", {
            action: "write",
            title: "Status Report",
            markdown: "# Status\n\nAll systems green.",
          });
          expect(created.success).toBe(true);
          const list = pages.list();
          const pageId = list.pages[0]!.id;
          const published = yield* pages.runTool(
            "bot-alpha",
            {
              action: "publish",
              pageId,
            },
            { mayPublish: () => true },
          );
          expect(published.success).toBe(true);
          const publishedText = published.contentItems
            .map((part) => (part.type === "inputText" ? part.text : ""))
            .join("\n");
          expect(publishedText).not.toContain("http://127.0.0.1/artifacts/");
          expect(publishedText).toContain("/api/openbot/pages/");

          // 2. Password validation rejects <8 chars, whitespace-only, and CR/LF; accepts NFC & spaces.
          const shortErr = yield* pages
            .action({ _tag: "setProtection", pageId, password: "1234567" })
            .pipe(Effect.flip);
          expect(shortErr.reason).toBe("refused");

          const blankErr = yield* pages
            .action({ _tag: "setProtection", pageId, password: "        " })
            .pipe(Effect.flip);
          expect(blankErr.reason).toBe("refused");

          const newlineErr = yield* pages
            .action({ _tag: "setProtection", pageId, password: "secret\npass123" })
            .pipe(Effect.flip);
          expect(newlineErr.reason).toBe("refused");

          const crErr = yield* pages
            .action({ _tag: "setProtection", pageId, password: "secret\rpass123" })
            .pipe(Effect.flip);
          expect(crErr.reason).toBe("refused");

          // NFD password normalizes to NFC cleanly and verifies via NFC
          yield* pages.action({ _tag: "setProtection", pageId, password: "cafe\u03011234" });
          const publicUrl = pages.read(pageId)?.publicUrl ?? "";
          expect(publicUrl.startsWith(`${OPENBOT_DASHBOARD_PAGE_PATH_PREFIX}/`)).toBe(true);
          const slug = publicUrl.slice(`${OPENBOT_DASHBOARD_PAGE_PATH_PREFIX}/`.length);
          const httpsRes = makeMockRes();
          yield* pages.servePublishedPage(
            slug,
            {
              method: "POST",
              headers: {
                "content-type": "application/x-www-form-urlencoded",
                "x-forwarded-proto": "https",
              },
              body: `password=${encodeURIComponent("caf\u00e91234")}`,
            },
            httpsRes,
          );
          expect(httpsRes.statusCode).toBe(303);
          expect(httpsRes.headers["set-cookie"]).toContain("; Secure");

          // Updating page content and reverting to same rendered hash still updates pageUpdatedAt so publicOutdated clears
          yield* pages.action({ _tag: "setProtection", pageId, password: "  spaces  " });
          const beforeUpdate = pages.read(pageId)!;
          yield* TestClock.adjust("2 seconds");
          yield* pages.action({
            _tag: "update",
            pageId,
            title: beforeUpdate.title,
            markdown: "# Status\n\nTemporary edit.",
          });
          yield* TestClock.adjust("2 seconds");
          yield* pages.action({
            _tag: "update",
            pageId,
            title: beforeUpdate.title,
            markdown: beforeUpdate.markdown ?? "",
          });
          const afterUpdate = pages.read(pageId)!;
          expect(afterUpdate.updatedAt).not.toBe(beforeUpdate.updatedAt);
          expect(afterUpdate.publicOutdated).toBe(true);
          yield* pages.action({ _tag: "publish", pageId });
          const afterRepublish = pages.read(pageId)!;
          expect(afterRepublish.publicOutdated).toBeUndefined();

          const lockedRes = makeMockRes();
          yield* pages.servePublishedPage(slug, { method: "GET" }, lockedRes);
          expect(lockedRes.statusCode).toBe(401);

          // 3. webhookRoute rate-limits password POSTs per slug+IP and sets Secure cookie on HTTPS
          const { layerBotWebhookRoute } = yield* Effect.promise(() => import("./webhookRoute.ts"));
          const { OpenBotChannels } = yield* Effect.promise(() => import("./OpenBotChannels.ts"));
          const fakeChannels = Layer.succeed(OpenBotChannels, {
            dashboardPages: pages,
            safeMode: { isActive: () => false },
          } as unknown as (typeof OpenBotChannels)["Service"]);
          const { handler, dispose } = HttpRouter.toWebHandler(
            layerBotWebhookRoute.pipe(Layer.provide(fakeChannels)),
            { disableLogger: true },
          );
          try {
            let saw429 = false;
            for (let i = 0; i < 12; i += 1) {
              const res = yield* Effect.promise(() =>
                handler(
                  new Request(`http://t3.local${OPENBOT_DASHBOARD_PAGE_PATH_PREFIX}/${slug}`, {
                    method: "POST",
                    headers: {
                      "content-type": "application/x-www-form-urlencoded",
                      "x-forwarded-for": "203.0.113.10",
                    },
                    body: "password=wrong-pass",
                  }),
                ),
              );
              if (res.status === 429) {
                saw429 = true;
                break;
              }
            }
            expect(saw429).toBe(true);

            // A different client IP succeeds and gets Secure cookie when x-forwarded-proto: https
            const httpsWebhookRes = yield* Effect.promise(() =>
              handler(
                new Request(`http://t3.local${OPENBOT_DASHBOARD_PAGE_PATH_PREFIX}/${slug}`, {
                  method: "POST",
                  headers: {
                    "content-type": "application/x-www-form-urlencoded",
                    "x-forwarded-for": "203.0.113.99",
                    "x-forwarded-proto": "https",
                  },
                  body: `password=${encodeURIComponent("  spaces  ")}`,
                }),
              ),
            );
            expect(httpsWebhookRes.status).toBe(303);
            expect(httpsWebhookRes.headers.get("set-cookie")).toContain("; Secure");
          } finally {
            yield* Effect.promise(dispose);
          }

          // 4. Concurrent publish calls serialize cleanly.
          yield* Effect.all(
            [pages.action({ _tag: "publish", pageId }), pages.action({ _tag: "publish", pageId })],
            { concurrency: 2 },
          );

          // 5. reconcileAgents removes published slugs for removed agents.
          yield* pages.reconcileAgents(new Set(["bot-other"]));
          expect(pages.list().pages).toEqual([]);
          const goneRes = makeMockRes();
          yield* pages.servePublishedPage(slug, { method: "GET" }, goneRes);
          expect(goneRes.statusCode).toBe(404);
        }),
      ).pipe(Effect.provide(testLayer)),
  );
});
