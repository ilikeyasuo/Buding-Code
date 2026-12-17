import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as SecureRandom from "effect/crypto/SecureRandom";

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
            markdown: "# Launch\n\nAll systems **green**.",
          });
          expect(created._tag).toBe("saved");
          if (created._tag !== "saved") return;
          const pageId = created.pageId;

          const published = yield* pages.action({ _tag: "publish", pageId });
          expect(published._tag).toBe("list");
          const publicUrl = pages.read(pageId)?.publicUrl ?? "";
          expect(publicUrl.startsWith(`${OPENBOT_DASHBOARD_PAGE_PATH_PREFIX}/`)).toBe(true);
          const slug = publicUrl.slice(`${OPENBOT_DASHBOARD_PAGE_PATH_PREFIX}/`.length);

          // Public GET serves rendered HTML
          const publicRes = makeMockRes();
          yield* pages.servePublishedPage(slug, { method: "GET" }, publicRes);
          expect(publicRes.statusCode).toBe(200);
          expect(publicRes.readBody()).toContain("<strong>green</strong>");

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

          // Unauthenticated GET returns 401 password gate and never leaks page content
          const lockedRes = makeMockRes();
          yield* reloaded.servePublishedPage(slug, { method: "GET" }, lockedRes);
          expect(lockedRes.statusCode).toBe(401);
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
});
