import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { saveAgentInstructionsFile } from "@t3tools/openbot-vendor";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { seedBotWorkspace } from "./BotWorkspace.ts";

describe("BotWorkspace", () => {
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
