import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { EnvironmentId, ProjectId, ProviderInstanceId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";
import { ServerEnvironment } from "../environment/ServerEnvironment.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { BotProjects, OpenBotBots, layer } from "./OpenBotBots.ts";
import { OpenBotChannels } from "./OpenBotChannels.ts";
import { channelsAt } from "./OpenBotChannels.testkit.ts";

/** T3's projects, as far as bots use them. */
const fakeProjects = () => {
  const created: Array<{ readonly workspaceRoot: string; readonly title: string }> = [];
  const renamed: Array<readonly [string, string]> = [];
  const service = BotProjects.of({
    create: (input) =>
      Effect.sync(() => {
        created.push(input);
        return ProjectId.make(`project-${created.length}`);
      }),
    rename: (projectId, title) =>
      Effect.sync(() => {
        renamed.push([projectId, title]);
      }),
  });
  return { service, created, renamed };
};

const botsAt = (baseDir: string, projects: ReturnType<typeof fakeProjects>) =>
  layer.pipe(
    Layer.provide(Layer.succeed(BotProjects, projects.service)),
    Layer.provide(
      Layer.mock(ServerEnvironment)({
        getEnvironmentId: Effect.succeed(EnvironmentId.make("env-local")),
      }),
    ),
    Layer.provideMerge(channelsAt(baseDir)),
  );

const sonnet = { instanceId: ProviderInstanceId.make("claudeAgent"), model: "claude-sonnet-5-5" };

describe("OpenBotBots", () => {
  it.effect("creating a bot makes its project, space and rules file", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-bots-" });
      const projects = fakeProjects();

      const result = yield* Effect.gen(function* () {
        const bots = yield* OpenBotBots;
        const config = yield* ServerConfig.ServerConfig;
        const settings = yield* ServerSettingsService;
        const path = yield* Path.Path;
        const bot = yield* bots.create({
          name: "Dana",
          title: "Designer",
          modelSelection: sonnet,
          runtimeMode: "auto",
        });
        const rules = yield* bots.readInstructions(bot.id);
        const saved = yield* bots.saveInstructions({
          botId: bot.id,
          text: `${rules.text}- Use tabs.\n`,
          expected: rules.text,
        });
        const stale = yield* bots
          .saveInstructions({ botId: bot.id, text: "Overwrite.", expected: rules.text })
          .pipe(Effect.flip);
        return {
          bot,
          listed: bots.list(),
          workspace: path.join(config.stateDir, "bots", "bot-dana"),
          rules,
          saved,
          stale,
          spaces: (yield* settings.getSettings).projectSpaces,
        };
      }).pipe(Effect.scoped, Effect.provide(botsAt(baseDir, projects)));

      expect(result.bot).toMatchObject({
        id: "bot-dana",
        name: "Dana",
        title: "Designer",
        projectId: "project-1",
        workspacePath: result.workspace,
        modelSelection: sonnet,
        runtimeMode: "auto",
      });
      expect(result.listed).toEqual([result.bot]);
      expect(projects.created).toEqual([{ workspaceRoot: result.workspace, title: "Dana" }]);
      expect(result.rules).toMatchObject({ fileName: "AGENTS.md", exists: true });
      expect(result.rules.text).toMatch(/^# Dana\n/);
      expect(result.saved.text).toMatch(/- Use tabs\.\n$/);
      expect(result.stale).toMatchObject({ _tag: "OpenBotBotError", reason: "changed" });
      expect(result.spaces.spaces).toEqual([
        expect.objectContaining({ id: "openbot-bots", name: "Bots", deletedAt: null }),
      ]);
      expect(result.spaces.assignments["env-local:project-1"]).toMatchObject({
        spaceId: "openbot-bots",
      });
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("two bots with one name get separate workspaces", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-bots-" });
      const projects = fakeProjects();

      const created = yield* Effect.gen(function* () {
        const bots = yield* OpenBotBots;
        const first = yield* bots.create({ name: "Dana" });
        const second = yield* bots.create({ name: "Dana" });
        return [first, second] as const;
      }).pipe(Effect.scoped, Effect.provide(botsAt(baseDir, projects)));

      expect(created.map((bot) => bot.id)).toEqual(["bot-dana", "bot-dana-2"]);
      expect(created[0].workspacePath).not.toBe(created[1].workspacePath);
      expect(projects.created.map((project) => project.workspaceRoot)).toEqual(
        created.map((bot) => bot.workspacePath),
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("a renamed bot renames its project, and a removed bot leaves it", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-bots-" });
      const projects = fakeProjects();

      const result = yield* Effect.gen(function* () {
        const bots = yield* OpenBotBots;
        const { service } = yield* OpenBotChannels;
        const bot = yield* bots.create({ name: "Dana" });
        const renamed = yield* bots.update({ botId: bot.id, name: "Dana Lee", title: "Lead" });
        yield* bots.remove(bot.id);
        const missing = yield* bots.readInstructions(bot.id).pipe(Effect.flip);
        return {
          renamed,
          listed: bots.list(),
          agents: service.hooks.agents(),
          missing,
          rulesKept: yield* fs.exists(`${bot.workspacePath}/AGENTS.md`),
        };
      }).pipe(Effect.scoped, Effect.provide(botsAt(baseDir, projects)));

      expect(result.renamed).toMatchObject({ name: "Dana Lee", title: "Lead" });
      expect(projects.renamed).toEqual([["project-1", "Dana Lee"]]);
      expect(result.listed).toEqual([]);
      expect(result.agents).toEqual([]);
      expect(result.missing).toMatchObject({ _tag: "OpenBotBotError", reason: "not-found" });
      expect(result.rulesKept).toBe(true);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
