import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { dismissT3Import, getT3ImportStatus, importFromT3Code } from "./t3Import.ts";

describe("t3Import", () => {
  it.effect(
    "detects categories, copies selected files read-only, skips lock/id files, and backs up overwritten target files",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "bud-t3-import-" });
        const sourceDir = path.join(root, "t3-userdata");
        const targetDir = path.join(root, "bud-userdata");

        yield* fs.makeDirectory(path.join(sourceDir, "themes"), { recursive: true });
        yield* fs.makeDirectory(path.join(sourceDir, "secrets"), { recursive: true });
        yield* fs.makeDirectory(path.join(sourceDir, "bots", "fe"), { recursive: true });
        yield* fs.makeDirectory(
          path.join(sourceDir, "providers", "antigravity", "profile-1", "antigravity-acp", "cache"),
          { recursive: true },
        );
        yield* fs.makeDirectory(
          path.join(sourceDir, "providers", "antigravity", "profile-1", "antigravity-acp", "brain"),
          { recursive: true },
        );
        yield* fs.makeDirectory(targetDir, { recursive: true });

        yield* fs.writeFileString(path.join(sourceDir, "settings.json"), '{"theme":"ocean"}');
        yield* fs.writeFileString(path.join(sourceDir, "themes", "custom.json"), "{}");
        yield* fs.writeFileString(path.join(sourceDir, "secrets", "key.bin"), "secret");
        yield* fs.writeFileString(
          path.join(
            sourceDir,
            "providers",
            "antigravity",
            "profile-1",
            "antigravity-acp",
            "antigravity-oauth-token",
          ),
          "oauth-token",
        );
        yield* fs.writeFileString(
          path.join(
            sourceDir,
            "providers",
            "antigravity",
            "profile-1",
            "antigravity-acp",
            "brain",
            "huge.bin",
          ),
          "skip-me",
        );
        yield* fs.writeFileString(path.join(sourceDir, "statev2.sqlite"), "sqlite-v2");
        yield* fs.writeFileString(path.join(sourceDir, "openbot.db"), "openbot-db");
        yield* fs.writeFileString(path.join(sourceDir, "bots", "fe", "AGENTS.md"), "# FE");
        // Runtime/identity files that must never be copied into Bud Code.
        yield* fs.writeFileString(path.join(sourceDir, "server-owner.sqlite"), "lock");
        yield* fs.writeFileString(path.join(sourceDir, "environment-id"), "t3-env-id");

        const before = yield* getT3ImportStatus({ sourceDir, targetDir });
        expect(before.available).toBe(true);
        expect(before.targetIsFresh).toBe(true);
        expect(before.alreadyImported).toBe(false);
        expect(before.categories.settings).toEqual({ available: true, itemCount: 4 });
        expect(before.categories.history).toEqual({ available: true, itemCount: 1 });
        expect(before.categories.bots).toEqual({ available: true, itemCount: 2 });

        // Pre-seed a file in target to verify backup behavior.
        yield* fs.writeFileString(path.join(targetDir, "settings.json"), '{"theme":"default"}');

        const result = yield* importFromT3Code(
          { sourceDir, targetDir },
          { includeSettings: true, includeHistory: true, includeBots: true },
        );

        expect(result.requiresRestart).toBe(true);
        expect(result.backupDir).not.toBeNull();
        expect(result.importedItems).toContain("settings.json");
        expect(result.importedItems).toContain("statev2.sqlite");
        expect(result.importedItems).toContain("openbot.db");

        expect(yield* fs.readFileString(path.join(targetDir, "settings.json"))).toBe(
          '{"theme":"ocean"}',
        );
        expect(yield* fs.readFileString(path.join(result.backupDir!, "settings.json"))).toBe(
          '{"theme":"default"}',
        );
        expect(yield* fs.exists(path.join(targetDir, "server-owner.sqlite"))).toBe(false);
        expect(yield* fs.exists(path.join(targetDir, "environment-id"))).toBe(false);
        expect(
          yield* fs.readFileString(
            path.join(
              targetDir,
              "providers",
              "antigravity",
              "profile-1",
              "antigravity-acp",
              "antigravity-oauth-token",
            ),
          ),
        ).toBe("oauth-token");
        expect(
          yield* fs.exists(
            path.join(
              targetDir,
              "providers",
              "antigravity",
              "profile-1",
              "antigravity-acp",
              "brain",
              "huge.bin",
            ),
          ),
        ).toBe(false);
        // Source remained intact.
        expect(yield* fs.readFileString(path.join(sourceDir, "environment-id"))).toBe("t3-env-id");

        const after = yield* getT3ImportStatus({ sourceDir, targetDir });
        expect(after.alreadyImported).toBe(true);
        expect(after.targetIsFresh).toBe(false);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("refuses self-import and persists dismissal marker", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "bud-t3-self-" });

      const status = yield* getT3ImportStatus({ sourceDir: dir, targetDir: dir });
      expect(status.available).toBe(false);

      const err = yield* importFromT3Code(
        { sourceDir: dir, targetDir: dir },
        { includeSettings: true, includeHistory: false, includeBots: false },
      ).pipe(Effect.flip);
      expect(err._tag).toBe("T3ImportError");

      yield* dismissT3Import(dir);
      const afterDismiss = yield* getT3ImportStatus({ sourceDir: dir, targetDir: dir });
      expect(afterDismiss.dismissed).toBe(true);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
