import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { saveAgentInstructionsFile } from "@t3tools/openbot-vendor";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { copyBotWorkspace, seedBotWorkspace } from "./BotWorkspace.ts";

describe("BotWorkspace", () => {
  it.effect(
    "copies workspace atomically and rewrites internal absolute symlinks while keeping external links",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-bot-workspace-copy-" });
        const source = path.join(root, "bots", "bot-src");
        const target = path.join(root, "bots", "bot-dst");
        const externalFile = path.join(root, "external.txt");
        yield* fs.writeFileString(externalFile, "external");

        yield* seedBotWorkspace(source, { name: "Dana", title: "Designer" });
        yield* fs.makeDirectory(path.join(source, "notes"), { recursive: true });
        yield* fs.writeFileString(path.join(source, "notes", "spec.md"), "spec");
        yield* fs.symlink(path.join(source, "notes", "spec.md"), path.join(source, "abs-link.md"));
        yield* fs.symlink("notes/spec.md", path.join(source, "rel-link.md"));
        yield* fs.symlink(externalFile, path.join(source, "ext-link.txt"));

        yield* copyBotWorkspace(source, target);

        const absTarget = yield* fs.readLink(path.join(target, "abs-link.md"));
        expect(absTarget).toBe(path.join(target, "notes", "spec.md"));
        const relTarget = yield* fs.readLink(path.join(target, "rel-link.md"));
        expect(relTarget).toBe(path.join("notes", "spec.md"));
        const extTarget = yield* fs.readLink(path.join(target, "ext-link.txt"));
        expect(extTarget).toBe(externalFile);

        // No leftover staging directory remains.
        const siblings = yield* fs.readDirectory(path.join(root, "bots"));
        expect(siblings.some((name) => name.includes(".openbot-stage"))).toBe(false);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
  it.effect("seeds a bot workspace once", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-bot-workspace-" });
      const workspace = path.join(root, "bots", "bot-dana");

      yield* seedBotWorkspace(workspace, { name: "Dana", title: "Designer" });
      const rules = yield* fs.readFileString(path.join(workspace, "AGENTS.md"));
      expect(rules).toMatch(/^# Dana\n\nYou are Dana \(Designer\), .+\n\n## Duties\n\n$/);
      expect(yield* fs.readFileString(path.join(workspace, "CLAUDE.md"))).toBe("@AGENTS.md\n");

      yield* fs.writeFileString(path.join(workspace, "AGENTS.md"), "# Dana\n\nAlways use tabs.\n");
      yield* seedBotWorkspace(workspace, { name: "Dana", title: "Designer" });
      expect(yield* fs.readFileString(path.join(workspace, "AGENTS.md"))).toBe(
        "# Dana\n\nAlways use tabs.\n",
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("a new bot's duties go under its Duties heading", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const workspace = yield* fs.makeTempDirectoryScoped({ prefix: "t3-bot-workspace-" });

      yield* seedBotWorkspace(workspace, { name: "Dana", title: "" }, "  Review every logo.\n\n");
      expect(yield* fs.readFileString(path.join(workspace, "AGENTS.md"))).toMatch(
        /\n## Duties\n\nReview every logo\.\n$/,
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("a stale save is refused", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const workspace = yield* fs.makeTempDirectoryScoped({ prefix: "t3-bot-workspace-" });
      yield* seedBotWorkspace(workspace, { name: "Dana", title: "" });

      const refused = yield* saveAgentInstructionsFile(workspace, "new rules", "old rules").pipe(
        Effect.flip,
      );
      expect(refused).toMatchObject({ _tag: "AgentInstructionsFileRefused", reason: "changed" });
      expect(yield* fs.readFileString(path.join(workspace, "AGENTS.md"))).toContain("## Duties");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
