import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { OpenBotDatabase } from "@t3tools/openbot-vendor";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import {
  listSkillLoads,
  recordItemSkillLoads,
  skillLoads,
  skillLoadTokens,
  summarizeSkillLoads,
  turnSkillLoadTokens,
} from "./SkillLoads.ts";

describe("SkillLoads", () => {
  it("detects SKILL.md reads from Skill, Bash, and Read tool calls while rejecting writes and failed calls", () => {
    expect(
      skillLoads({
        type: "toolCall",
        name: "Skill",
        skill: "openbot:deploy-check",
        status: "completed",
      }),
    ).toEqual([{ skill: "deploy-check", path: null }]);

    expect(
      skillLoads({
        type: "commandExecution",
        command:
          "cat .agents/skills/code-review/SKILL.md && sed -i 's/a/b/' .agents/skills/ignored/SKILL.md",
        status: "completed",
      }),
    ).toEqual([{ skill: "code-review", path: ".agents/skills/code-review/SKILL.md" }]);

    expect(
      skillLoads(
        {
          type: "toolCall",
          name: "Read",
          arguments: { file_path: "/repo/.claude/skills/triage/SKILL.md" },
        },
        [],
      ),
    ).toEqual([{ skill: "triage", path: "/repo/.claude/skills/triage/SKILL.md" }]);

    expect(
      skillLoads({
        type: "commandExecution",
        command: "cat .agents/skills/code-review/SKILL.md",
        status: "failed",
      }),
    ).toEqual([]);
  });

  it.effect(
    "computes skillLoadTokens from SKILL.md size and persists idempotent turn summaries",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-skill-loads-" });
        const workspace = path.join(root, "ws");
        const skillFile = path.join(workspace, ".agents", "skills", "release-notes", "SKILL.md");
        yield* fs.makeDirectory(path.dirname(skillFile), { recursive: true });
        yield* fs.writeFileString(skillFile, "a".repeat(401)); // ceil(401 / 4) = 101 tokens

        const tokens = yield* skillLoadTokens(
          { skill: "release-notes", path: null },
          { cwd: workspace, workspace, provider: "codex", homeDir: root },
        );
        expect(tokens).toBe(101);

        const database = new OpenBotDatabase(root);
        yield* database.initialize();
        yield* Effect.addFinalizer(() => Effect.sync(() => database.close()));

        const first = yield* recordItemSkillLoads({
          db: database.connection,
          item: {
            type: "toolCall",
            name: "Bash",
            arguments: { command: "head -n 50 .agents/skills/release-notes/SKILL.md" },
          },
          agentId: "bot-alpha",
          sessionId: "sess-1",
          turnId: "turn-1",
          itemId: "item-1",
          provider: "codex",
          model: "gpt-5",
          cwd: workspace,
          workspace,
          homeDir: root,
          occurredAt: "2026-06-01T10:00:00.000Z",
          estimateInputCostUsd: ({ tokens: count }) => count * 0.00001,
        });

        // Recording the exact same (sessionId, itemId, skill) again is idempotent via primary key.
        yield* recordItemSkillLoads({
          db: database.connection,
          item: {
            type: "toolCall",
            name: "Bash",
            arguments: { command: "head -n 50 .agents/skills/release-notes/SKILL.md" },
          },
          agentId: "bot-alpha",
          sessionId: "sess-1",
          turnId: "turn-1",
          itemId: "item-1",
          provider: "codex",
          model: "gpt-5",
          cwd: workspace,
          workspace,
          homeDir: root,
          occurredAt: "2026-06-01T10:00:00.000Z",
        });

        expect(first.totalTokens).toBe(101);
        expect(listSkillLoads(database.connection, { agentId: "bot-alpha" })).toHaveLength(1);
        expect(
          turnSkillLoadTokens(database.connection, { agentId: "bot-alpha", turnId: "turn-1" }),
        ).toBe(101);

        const summary = summarizeSkillLoads(database.connection);
        expect(summary.totalLoads).toBe(1);
        expect(summary.totalTokens).toBe(101);
        expect(summary.skills[0]).toMatchObject({
          skill: "release-notes",
          loads: 1,
          tokens: 101,
          agents: 1,
          share: 1,
        });
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
