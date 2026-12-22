import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { handleAgentSkillsAction } from "./AgentSkillsService.ts";

it.layer(NodeServices.layer)("AgentSkillsService", (it) => {
  it.effect(
    "stores Antigravity skills in ~/.gemini/config/skills and OpenCode in ~/.config/opencode/skills",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const homeDir = yield* fs.makeTempDirectoryScoped();

        const saved = yield* handleAgentSkillsAction(
          {
            _tag: "save",
            name: "brainstorming",
            description: "Plan before coding.",
            instructions: "Ask clarifying questions first.",
            targets: ["gemini", "opencode"],
          },
          { homeDir },
        );

        assert.equal(saved._tag, "listed");
        if (saved._tag !== "listed") return;
        assert.isTrue(
          yield* fs.exists(
            path.join(homeDir, ".gemini", "config", "skills", "brainstorming", "SKILL.md"),
          ),
        );
        assert.isTrue(
          yield* fs.exists(
            path.join(homeDir, ".config", "opencode", "skills", "brainstorming", "SKILL.md"),
          ),
        );
        assert.isFalse(
          yield* fs.exists(path.join(homeDir, ".gemini", "skills", "brainstorming", "SKILL.md")),
        );
        assert.isFalse(
          yield* fs.exists(path.join(homeDir, ".opencode", "skills", "brainstorming", "SKILL.md")),
        );
        assert.deepEqual(saved.skills[0]?.targets, ["opencode", "gemini"]);
      }),
  );

  it.effect("materializes symlinked skills into real directories on sync and save", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped();
      const homeDir = path.join(root, "home");
      const externalSkill = path.join(root, "external-plugin", "skills", "brainstorming");
      const codexSkill = path.join(homeDir, ".codex", "skills", "brainstorming");
      const geminiSkill = path.join(homeDir, ".gemini", "config", "skills", "brainstorming");

      yield* fs.makeDirectory(path.join(externalSkill, "scripts"), { recursive: true });
      yield* fs.writeFileString(
        path.join(externalSkill, "SKILL.md"),
        "---\nname: brainstorming\ndescription: Original\n---\nOriginal body\n",
      );
      yield* fs.writeFileString(path.join(externalSkill, "scripts", "helper.sh"), "#!/bin/sh\n");
      yield* fs.makeDirectory(path.dirname(codexSkill), { recursive: true });
      yield* fs.symlink(externalSkill, codexSkill);

      const synced = yield* handleAgentSkillsAction(
        {
          _tag: "syncTargets",
          skillId: "brainstorming",
          targets: ["codex", "gemini"],
        },
        { homeDir },
      );
      assert.equal(synced._tag, "listed");

      // Both synced destinations are real directories (not symlinks), with nested files copied.
      for (const dest of [codexSkill, geminiSkill]) {
        const isLink = yield* fs.readLink(dest).pipe(
          Effect.as(true),
          Effect.orElseSucceed(() => false),
        );
        assert.isFalse(isLink);
        assert.isTrue(yield* fs.exists(path.join(dest, "scripts", "helper.sh")));
      }

      // Editing the saved skill does not mutate the original external plugin file.
      yield* handleAgentSkillsAction(
        {
          _tag: "save",
          skillId: "brainstorming",
          name: "brainstorming",
          description: "Edited",
          instructions: "Updated body",
          targets: ["gemini"],
        },
        { homeDir },
      );
      const externalRaw = yield* fs.readFileString(path.join(externalSkill, "SKILL.md"));
      assert.include(externalRaw, "Original body");
    }),
  );

  it.effect("inspects, installs, syncs, and removes a multi-skill GitHub repository bundle", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped();
      const homeDir = path.join(root, "home");
      const repoDir = path.join(root, "mattpocock-skills");

      yield* fs.makeDirectory(path.join(repoDir, ".claude-plugin"), { recursive: true });
      yield* fs.writeFileString(
        path.join(repoDir, ".claude-plugin", "marketplace.json"),
        JSON.stringify({
          name: "mattpocock",
          description: "Matt Pocock's engineering skill bundle.",
          plugins: [
            {
              name: "mattpocock-skills",
              version: "1.3.2",
              description: "Matt Pocock's engineering skill bundle.",
            },
          ],
        }),
      );
      for (const [slug, desc] of [
        ["grill-me", "Relentless interview to sharpen a plan."],
        ["grilling", "Stress-test thinking branch by branch."],
        ["tdd", "Red-green-refactor loop."],
      ] as const) {
        const dir = path.join(repoDir, "skills", slug);
        yield* fs.makeDirectory(dir, { recursive: true });
        yield* fs.writeFileString(
          path.join(dir, "SKILL.md"),
          `---\nname: ${slug}\ndescription: ${desc}\n---\nInstructions for ${slug}\n`,
        );
      }

      const options = {
        homeDir,
        resolveLocalRepoDir: (source: string) =>
          source === "mattpocock/skills" ? repoDir : undefined,
      };

      const inspected = yield* handleAgentSkillsAction(
        { _tag: "inspectSource", source: "https://github.com/mattpocock/skills" },
        options,
      );
      assert.equal(inspected._tag, "sourceInspected");
      if (inspected._tag !== "sourceInspected") return;
      assert.equal(inspected.source, "mattpocock/skills");
      assert.equal(inspected.version, "1.3.2");
      assert.isTrue(inspected.hasPluginExtras);
      assert.deepEqual(
        inspected.skills.map((s) => s.skillId),
        ["grill-me", "grilling", "tdd"],
      );

      const installed = yield* handleAgentSkillsAction(
        {
          _tag: "installSource",
          source: "https://github.com/mattpocock/skills",
          targets: ["agents", "gemini"],
        },
        options,
      );
      assert.equal(installed._tag, "listed");
      if (installed._tag !== "listed") return;
      assert.equal(installed.skills.length, 3);
      for (const skill of installed.skills) {
        assert.equal(skill.source, "mattpocock/skills");
        assert.deepEqual(skill.targets, ["agents", "gemini"]);
      }

      const synced = yield* handleAgentSkillsAction(
        {
          _tag: "syncSource",
          source: "mattpocock/skills",
          targets: ["codex", "gemini"],
        },
        options,
      );
      assert.equal(synced._tag, "listed");
      if (synced._tag !== "listed") return;
      for (const skill of synced.skills) {
        assert.deepEqual(skill.targets, ["codex", "gemini"]);
      }

      const removed = yield* handleAgentSkillsAction(
        { _tag: "removeSource", source: "mattpocock/skills" },
        options,
      );
      assert.equal(removed._tag, "listed");
      if (removed._tag !== "listed") return;
      assert.equal(removed.skills.length, 0);
    }),
  );
});
