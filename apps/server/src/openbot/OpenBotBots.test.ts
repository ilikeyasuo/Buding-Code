import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { type OpenBotBotList, ProviderInstanceId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { OpenBotBots } from "./OpenBotBots.ts";
import { OpenBotChannels } from "./OpenBotChannels.ts";
import { botsAt, fakeProjects } from "./OpenBotChannels.testkit.ts";

/** Waits on the bots' change stream, which starts with the list as it is now. */
const until = (predicate: (list: OpenBotBotList) => boolean) =>
  Effect.gen(function* () {
    const bots = yield* OpenBotBots;
    yield* bots.changes.pipe(Stream.filter(predicate), Stream.runHead);
  });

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
      expect(result.listed).toEqual({ bots: [result.bot], removed: [] });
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
      expect(result.listed.bots).toEqual([]);
      expect(result.agents).toEqual([]);
      expect(result.missing).toMatchObject({ _tag: "OpenBotBotError", reason: "not-found" });
      expect(result.rulesKept).toBe(true);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("a name in another script keeps its letters in the bot's id", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-bots-" });
      const bot = yield* Effect.gen(function* () {
        return yield* (yield* OpenBotBots).create({ name: "小明 Design" });
      }).pipe(Effect.scoped, Effect.provide(botsAt(baseDir, fakeProjects())));

      expect(bot.id).toBe("bot-小明-design");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("renaming the bot's project elsewhere renames the bot", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-bots-" });
      const projects = fakeProjects();

      const listed = yield* Effect.gen(function* () {
        const bots = yield* OpenBotBots;
        const bot = yield* bots.create({ name: "Dana" });
        yield* projects.emit({ type: "renamed", projectId: bot.projectId, title: "Dana Lee" });
        yield* until((list) => list.bots[0]?.name == "Dana Lee");
        return bots.list();
      }).pipe(Effect.scoped, Effect.provide(botsAt(baseDir, projects)));

      expect(listed.bots).toEqual([expect.objectContaining({ name: "Dana Lee" })]);
      expect(projects.renamed).toEqual([]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("a removed bot is listed as removed and can be restored", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-bots-" });

      const result = yield* Effect.gen(function* () {
        const bots = yield* OpenBotBots;
        const { service } = yield* OpenBotChannels;
        const bot = yield* bots.create({ name: "Dana", title: "Designer" });
        yield* bots.remove(bot.id);
        const afterRemove = bots.list();
        const sameName = yield* bots.create({ name: "Dana" });
        const restored = yield* bots.restore(bot.id);
        return {
          afterRemove,
          sameName,
          restored,
          afterRestore: bots.list(),
          agents: service.hooks.agents().map((agent) => agent.id),
        };
      }).pipe(Effect.scoped, Effect.provide(botsAt(baseDir, fakeProjects())));

      expect(result.afterRemove).toEqual({
        bots: [],
        removed: [{ id: "bot-dana", name: "Dana", title: "Designer", projectId: "project-1" }],
      });
      expect(result.sameName.id).toBe("bot-dana-2");
      expect(result.restored).toMatchObject({ id: "bot-dana", name: "Dana" });
      expect(result.afterRestore.removed).toEqual([]);
      expect(result.afterRestore.bots.map((bot) => bot.id)).toEqual(["bot-dana", "bot-dana-2"]);
      expect(result.agents).toEqual(["bot-dana", "bot-dana-2"]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("deleting the bot's project forgets the bot, removed or not", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-bots-" });
      const projects = fakeProjects();

      const result = yield* Effect.gen(function* () {
        const bots = yield* OpenBotBots;
        const kept = yield* bots.create({ name: "Dana" });
        const removed = yield* bots.create({ name: "Eli" });
        yield* bots.remove(removed.id);
        yield* projects.emit({ type: "deleted", projectId: kept.projectId });
        yield* projects.emit({ type: "deleted", projectId: removed.projectId });
        yield* until((list) => list.bots.length == 0 && list.removed.length == 0);
        return {
          listed: bots.list(),
          restore: yield* bots.restore(removed.id).pipe(Effect.flip),
        };
      }).pipe(Effect.scoped, Effect.provide(botsAt(baseDir, projects)));

      expect(result.listed).toEqual({ bots: [], removed: [] });
      expect(result.restore).toMatchObject({ _tag: "OpenBotBotError", reason: "not-found" });
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("a create that fails leaves no workspace and no bot behind", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-bots-" });

      const result = yield* Effect.gen(function* () {
        const bots = yield* OpenBotBots;
        const config = yield* ServerConfig.ServerConfig;
        const path = yield* Path.Path;
        const error = yield* bots.create({ name: "Dana" }).pipe(Effect.flip);
        return {
          error,
          listed: bots.list(),
          workspaceLeft: yield* fs.exists(path.join(config.stateDir, "bots", "bot-dana")),
        };
      }).pipe(Effect.scoped, Effect.provide(botsAt(baseDir, fakeProjects({ failCreate: true }))));

      expect(result.error).toMatchObject({ _tag: "OpenBotBotError", reason: "failed" });
      expect(result.listed).toEqual({ bots: [], removed: [] });
      expect(result.workspaceLeft).toBe(false);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
