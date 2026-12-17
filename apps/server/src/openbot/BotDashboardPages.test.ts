import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Result from "effect/Result";
import * as SecureRandom from "effect/crypto/SecureRandom";

import { makeBotDashboardPages } from "./BotDashboardPages.ts";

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

        const unpublishAttempt = yield* pages
          .action({
            _tag: "publish",
            pageId: savedEvents[0]!.pageId,
          })
          .pipe(Effect.result);
        expect(Result.isFailure(unpublishAttempt)).toBe(true);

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
});
