import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import {
  type OpenBotBotList,
  ProjectSpaceId,
  ProviderInstanceId,
  type ServerSettingsPatch,
} from "@t3tools/contracts";
import { serializeEssentialMemories } from "@t3tools/openbot-vendor";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Queue from "effect/Queue";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as ServerConfig from "../config.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { OpenBotBots } from "./OpenBotBots.ts";
import { ChannelViewer } from "./OpenBotChannelsApi.ts";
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
  it.effect("creating a bot makes its project and rules file", () =>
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
          duties: "Review every logo.",
        });
        for (const folder of [".agents", ".claude"]) {
          const file = path.join(
            bot.workspacePath,
            folder,
            "skills",
            "openbot-skill-creator",
            "SKILL.md",
          );
          expect(yield* fs.readFileString(file)).toContain("name: openbot-skill-creator");
        }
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
      expect(result.rules.text).toMatch(/^# Dana\n[^]*## Duties\n\nReview every logo\.\n$/);
      expect(result.saved.text).toMatch(/- Use tabs\.\n$/);
      expect(result.stale).toMatchObject({ _tag: "OpenBotBotError", reason: "changed" });
      // Bots live in the sidebar's Bots tab, not in a project space.
      expect(result.spaces.spaces).toEqual([]);
      expect(result.spaces.assignments).toEqual({});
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
        const { service, sidebar } = yield* OpenBotChannels;
        const bot = yield* bots.create({ name: "Dana" });
        const sectionId = (yield* sidebar.mutate({ type: "create", name: "Drafts" }, new Set()))
          .sections[0]!.id;
        const before = yield* bots.readInstructions(bot.id);
        const proposed = {
          sectionId,
          botId: bot.id,
          name: "Dana Lee",
          title: "Lead",
          avatarSeed: "dana-lead",
          avatarHue: 150,
        } as const;
        const text = before.text + "Review every logo.\n\n## Notes\nPreserve this.\n";
        expect(
          (yield* bots
            .update({ ...proposed, reviewedRules: { text, expected: "stale" } })
            .pipe(Effect.flip)).reason,
        ).toBe("changed");
        expect(bots.list().bots[0]?.name).toBe("Dana");
        expect(sidebar.getSnapshot().agentAssignments[bot.id]).toBeUndefined();
        const renamed = yield* bots.update({
          ...proposed,
          reviewedRules: { text, expected: before.text },
        });
        expect(renamed.avatarSeed).toBe("dana-lead");
        const after = yield* bots.readInstructions(bot.id);
        expect(after.text).toContain("You are Dana Lee (Lead)");
        expect(after.text).toContain("Review every logo.\n\n## Notes\nPreserve this.");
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

  it.effect("an update keeps the bot's backup models, in order, until they are cleared", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-bots-" });
      const opus = { instanceId: ProviderInstanceId.make("claudeAgent"), model: "claude-opus-5-5" };
      const backups = { automatic: true, order: [opus, sonnet] };

      const result = yield* Effect.gen(function* () {
        const bots = yield* OpenBotBots;
        const { sidebar } = yield* OpenBotChannels;
        const sectionId = (yield* sidebar.mutate({ type: "create", name: "Team" }, new Set()))
          .sections[0]!.id;
        const bot = yield* bots.create({ name: "Dana", modelSelection: sonnet, sectionId });
        expect(sidebar.getSnapshot().agentAssignments[bot.id]).toBe(sectionId);
        yield* bots.update({ botId: bot.id, backupModels: backups });
        const kept = bots.list().bots[0]?.backupModels;
        yield* bots.update({ botId: bot.id, title: "Lead" });
        const afterTitle = bots.list().bots[0]?.backupModels;
        const copy = yield* bots.create({ name: "Dana 2", copyFromBotId: bot.id });
        expect(sidebar.getSnapshot().agentAssignments[copy.id]).toBe(sectionId);
        yield* bots.update({ botId: copy.id, sectionId: null });
        expect(sidebar.getSnapshot().agentAssignments[copy.id]).toBeUndefined();
        expect(copy).toMatchObject({
          title: "Lead",
          modelSelection: sonnet,
          backupModels: backups,
        });
        expect(copy.workspacePath).not.toBe(bot.workspacePath);
        expect((yield* bots.readInstructions(copy.id)).text).toBe(
          (yield* bots.readInstructions(bot.id)).text,
        );
        const cleared = yield* bots.update({ botId: bot.id, backupModels: null });
        return { created: bot.backupModels, kept, afterTitle, cleared: cleared.backupModels };
      }).pipe(Effect.scoped, Effect.provide(botsAt(baseDir, fakeProjects())));

      expect(result).toEqual({ created: null, kept: backups, afterTitle: backups, cleared: null });
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("a copy takes the whole workspace and its own copy of the picture", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-bots-" });
      const projects = fakeProjects();
      const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]).toString(
        "base64",
      );

      const result = yield* Effect.gen(function* () {
        const bots = yield* OpenBotBots;
        const config = yield* ServerConfig.ServerConfig;
        const bot = yield* bots.create({ name: "Dana" });
        yield* fs.makeDirectory(path.join(bot.workspacePath, "notes"));
        yield* fs.writeFileString(path.join(bot.workspacePath, "notes", "plan.md"), "ship it");
        const pictured = yield* bots.update({
          botId: bot.id,
          avatarHue: 150,
          avatarImage: { mimeType: "image/png", base64: png },
        });
        const copy = yield* bots.create({ name: "Dana copy", copyFromBotId: bot.id });
        const copiedNote = yield* fs.readFileString(
          path.join(copy.workspacePath, "notes", "plan.md"),
        );
        // The copy's id starts with the source's, so deleting the source must spare its picture.
        // Subscribe before deletion so we wait for the event emitted after attachment cleanup.
        yield* bots.changes.pipe(
          Stream.tap((list) =>
            list.bots.length == 2
              ? projects.emit({ type: "deleted", projectId: bot.projectId })
              : Effect.void,
          ),
          Stream.filter((list) => list.bots.length == 1),
          Stream.runHead,
        );
        return {
          pictured,
          copy,
          copiedNote,
          files: yield* fs.readDirectory(config.attachmentsDir),
          listed: bots.list().bots,
        };
      }).pipe(Effect.scoped, Effect.provide(botsAt(baseDir, projects)));

      expect(result.pictured.avatarUrl).toMatch(/^t3-attachment:/);
      expect(result.copiedNote).toBe("ship it");
      expect(result.copy.avatarHue).toBe(150);
      expect(result.copy.avatarUrl).toMatch(/^t3-attachment:/);
      expect(result.copy.avatarUrl).not.toBe(result.pictured.avatarUrl);
      expect(result.files).toEqual([
        `${result.copy.avatarUrl?.slice("t3-attachment:".length)}.png`,
      ]);
      expect(result.listed.map((bot) => bot.avatarUrl)).toEqual([result.copy.avatarUrl]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("a new picture replaces the old file, and clearing it goes back to the initial", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-bots-" });
      const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]).toString(
        "base64",
      );

      const result = yield* Effect.gen(function* () {
        const bots = yield* OpenBotBots;
        const config = yield* ServerConfig.ServerConfig;
        const bot = yield* bots.create({ name: "Dana" });
        const image = { mimeType: "image/png" as const, base64: png };
        yield* bots.update({ botId: bot.id, avatarImage: image });
        const second = yield* bots.update({ botId: bot.id, avatarImage: image });
        const filesAfterSecond = yield* fs.readDirectory(config.attachmentsDir);
        const notImage = yield* bots
          .update({ botId: bot.id, avatarImage: { mimeType: "image/png", base64: "aGVsbG8=" } })
          .pipe(Effect.flip);
        const cleared = yield* bots.update({ botId: bot.id, avatarImage: null });
        return {
          second,
          filesAfterSecond,
          notImage,
          cleared,
          filesAfterClear: yield* fs.readDirectory(config.attachmentsDir),
        };
      }).pipe(Effect.scoped, Effect.provide(botsAt(baseDir, fakeProjects())));

      expect(result.filesAfterSecond).toEqual([
        `${result.second.avatarUrl?.slice("t3-attachment:".length)}.png`,
      ]);
      expect(result.notImage).toMatchObject({ _tag: "OpenBotBotError", reason: "failed" });
      expect(result.cleared.avatarUrl).toBeNull();
      expect(result.filesAfterClear).toEqual([]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("an update changes the model and permissions the bot runs on", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-bots-" });
      const projects = fakeProjects();
      const opus = { instanceId: ProviderInstanceId.make("claudeAgent"), model: "claude-opus-5-5" };

      const updated = yield* Effect.gen(function* () {
        const bots = yield* OpenBotBots;
        const bot = yield* bots.create({ name: "Dana", modelSelection: sonnet });
        return yield* bots.update({ botId: bot.id, modelSelection: opus, runtimeMode: "auto" });
      }).pipe(Effect.scoped, Effect.provide(botsAt(baseDir, projects)));

      expect(updated).toMatchObject({ name: "Dana", modelSelection: opus, runtimeMode: "auto" });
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

  it.effect("bot mutes survive restart, stay private and revert to the default on unmute", () =>
    Effect.gen(function* () {
      const baseDir = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped({
        prefix: "t3-bot-notify-",
      });
      const layer = botsAt(baseDir, fakeProjects());
      const member = { id: "other", name: "Other", admin: false };
      const paired = { id: "phone", name: "Phone", admin: true };
      const read = Effect.gen(function* () {
        const list = yield* (yield* OpenBotBots).changes.pipe(
          Stream.runHead,
          Effect.map(Option.getOrThrow),
        );
        return list.bots[0]?.notificationLevel;
      });
      const botId = yield* Effect.gen(function* () {
        const bots = yield* OpenBotBots;
        const bot = yield* bots.create({ name: "Dana" });
        yield* bots.setMuted(bot.id, true).pipe(Effect.provideService(ChannelViewer, paired));
        expect(yield* read).toBe("nothing");
        expect(yield* bots.ownerNotificationLevel(bot.projectId)).toBe("nothing");
        expect(yield* read.pipe(Effect.provideService(ChannelViewer, member))).toBeNull();
        expect(bots.list().bots[0]?.notificationLevel).toBeUndefined();
        return bot.id;
      }).pipe(Effect.scoped, Effect.provide(layer));
      yield* Effect.gen(function* () {
        const bots = yield* OpenBotBots;
        expect(yield* read).toBe("nothing");
        yield* bots.setMuted(botId, true).pipe(Effect.provideService(ChannelViewer, member));
        yield* bots.setMuted(botId, false);
        expect(yield* read).toBeNull();
        const projectId = bots.list().bots[0]!.projectId;
        expect(yield* bots.ownerNotificationLevel(projectId)).toBe("all");
        yield* bots.setHidden(botId, true);
        expect(yield* bots.ownerNotificationLevel(projectId)).toBe("needs-me");
        expect(yield* read.pipe(Effect.provideService(ChannelViewer, member))).toBe("nothing");
      }).pipe(Effect.scoped, Effect.provide(layer));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
  it.effect("hiding is idempotent, survives restart and leaves the bot available to channels", () =>
    Effect.gen(function* () {
      const baseDir = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped({
        prefix: "t3-openbot-visibility-",
      });
      const layer = botsAt(baseDir, fakeProjects());
      const hidden = yield* Effect.gen(function* () {
        const bots = yield* OpenBotBots;
        const bot = yield* bots.create({ name: "Dana" });
        const first = yield* bots.setHidden(bot.id, true);
        expect(first.hiddenAt).toEqual(expect.any(String));
        expect(yield* bots.setHidden(bot.id, true)).toEqual(first);
        expect((yield* OpenBotChannels).service.hooks.agents().map((agent) => agent.id)).toEqual([
          bot.id,
        ]);
        return first;
      }).pipe(Effect.scoped, Effect.provide(layer));
      yield* Effect.gen(function* () {
        const bots = yield* OpenBotBots;
        expect(bots.list().bots[0]?.hiddenAt).toBe(hidden.hiddenAt);
        yield* bots.update({ botId: hidden.id, title: "Design" });
        expect(bots.list().bots[0]?.hiddenAt).toBe(hidden.hiddenAt);
        yield* bots.setHidden(hidden.id, false);
        expect(bots.list().bots[0]).toMatchObject({ hiddenAt: null, title: "Design" });
      }).pipe(Effect.scoped, Effect.provide(layer));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("a delayed profile save preserves a concurrent visibility change", () =>
    Effect.gen(function* () {
      const baseDir = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped({
        prefix: "t3-openbot-profile-",
      });
      const started = yield* Deferred.make<void>();
      const resume = yield* Deferred.make<void>();
      const projects = fakeProjects();
      const service = {
        ...projects.service,
        rename: () =>
          Deferred.succeed(started, undefined).pipe(Effect.andThen(Deferred.await(resume))),
      };
      yield* Effect.gen(function* () {
        const bots = yield* OpenBotBots;
        const bot = yield* bots.create({ name: "Dana" });
        const saving = yield* bots.update({ botId: bot.id, name: "Dan" }).pipe(Effect.forkChild);
        yield* Deferred.await(started);
        const hidden = yield* bots.setHidden(bot.id, true);
        yield* Deferred.succeed(resume, undefined);
        expect(yield* Fiber.join(saving)).toMatchObject({ name: "Dan", hiddenAt: hidden.hiddenAt });
      }).pipe(Effect.scoped, Effect.provide(botsAt(baseDir, { ...projects, service })));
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

  it.effect("a Bots space from earlier builds is retired on start", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-bots-" });
      const earlier = {
        projectSpaces: {
          spaces: [
            {
              id: ProjectSpaceId.make("openbot-bots"),
              name: "Bots",
              order: 0,
              updatedAt: "2026-12-01T00:00:00.000Z",
              deletedAt: null,
            },
            {
              id: ProjectSpaceId.make("work"),
              name: "Work",
              order: 1,
              updatedAt: "2026-12-01T00:00:00.000Z",
              deletedAt: null,
            },
          ],
          assignments: {
            "env-local:project-1": {
              spaceId: ProjectSpaceId.make("openbot-bots"),
              updatedAt: "2026-12-01T00:00:00.000Z",
            },
            "env-local:project-9": {
              spaceId: ProjectSpaceId.make("work"),
              updatedAt: "2026-12-01T00:00:00.000Z",
            },
          },
        },
      } satisfies ServerSettingsPatch;
      yield* TestClock.setTime(Date.parse("2026-12-10T00:00:00.000Z"));
      const spaces = yield* Effect.gen(function* () {
        const settings = yield* ServerSettingsService;
        yield* OpenBotBots;
        return (yield* settings.getSettings).projectSpaces;
      }).pipe(Effect.scoped, Effect.provide(botsAt(baseDir, fakeProjects(), earlier)));

      expect(spaces.spaces).toEqual([
        expect.objectContaining({ id: "openbot-bots", deletedAt: expect.any(String) }),
        expect.objectContaining({ id: "work", deletedAt: null }),
      ]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("channel folder changes sync to each member bot project's tracked folders", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-bots-" });
      const workDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-shared-" });
      const repoA = `${workDir}/repo-a`;
      yield* fs.makeDirectory(repoA, { recursive: true });
      const projects = fakeProjects();

      yield* Effect.gen(function* () {
        const bots = yield* OpenBotBots;
        const { service } = yield* OpenBotChannels;
        const bot = yield* bots.create({ name: "Dana" });
        const channel = yield* service.command(
          {
            type: "save",
            operationId: "save-folders-ch",
            channelId: "ch-folders",
            draft: {
              name: "Engineering",
              title: "",
              instructions: "",
              members: [{ agentId: bot.id }],
              leadAgentId: bot.id,
            },
          },
          { id: "local", name: "Me" },
        );
        yield* service.setFolders(channel.id, [repoA]);
        const added = yield* Queue.take(projects.trackedFoldersUpdates);
        expect(added).toEqual([bot.projectId, [{ path: repoA, name: "repo-a" }]]);
        yield* service.setFolders(channel.id, []);
        const cleared = yield* Queue.take(projects.trackedFoldersUpdates);
        expect(cleared).toEqual([bot.projectId, []]);
      }).pipe(Effect.scoped, Effect.provide(botsAt(baseDir, projects)));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "bot memories support CRUD, essential/searchable toggle, 8KB budget, and FTS5/CJK search",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-bots-" });
        const projects = fakeProjects();

        const result = yield* Effect.gen(function* () {
          const bots = yield* OpenBotBots;
          const { botMemories } = yield* OpenBotChannels;
          const bot = yield* bots.create({ name: "Dana" });
          const readOnce = () => bots.memories(bot.id).pipe(Stream.take(1), Stream.runCollect);

          const initial = (yield* readOnce())[0]!;
          yield* bots.memory({
            botId: bot.id,
            change: {
              _tag: "create",
              text: "Always reply in concise Chinese.",
              inclusion: "essential",
            },
          });
          yield* bots.memory({
            botId: bot.id,
            change: { _tag: "create", text: "默认使用简体中文回复", inclusion: "searchable" },
          });
          const afterCreate = (yield* readOnce())[0]!;
          const first = afterCreate.memories.find((m) => m.text.includes("concise"))!;
          const second = afterCreate.memories.find((m) => m.text.includes("简体中文"))!;

          yield* bots.memory({
            botId: bot.id,
            change: {
              _tag: "update",
              memoryId: first.id,
              text: "Always reply concisely in Chinese.",
            },
          });
          yield* bots.memory({
            botId: bot.id,
            change: { _tag: "set-inclusion", memoryId: second.id, inclusion: "essential" },
          });
          const afterToggle = (yield* readOnce())[0]!;
          const englishHit = botMemories.search(bot.id, "concise").memories;
          const cjkHit = botMemories.search(bot.id, "简体中文").memories;
          const block = botMemories.essentialBlock(bot.id);

          // Fill up the 8KB essential budget and verify an extra essential create fails cleanly.
          const entryBytes =
            Buffer.byteLength(
              serializeEssentialMemories([
                { id: first.id, text: "x".repeat(500), origin: "manual" },
              ]),
            ) -
            initial.essentialBytes +
            1;
          const remaining = afterToggle.essentialBudgetBytes - afterToggle.essentialBytes;
          const slots = Math.floor((remaining - 1) / entryBytes);
          expect(slots).toBeGreaterThan(0);
          for (let index = 0; index < slots; index += 1) {
            yield* bots.memory({
              botId: bot.id,
              change: {
                _tag: "create",
                text: `Rule ${index}: `.padEnd(500, "x"),
                inclusion: "essential",
              },
            });
          }
          const beforeOverflowCount = (yield* readOnce())[0]!.memories.length;
          const overflow = yield* bots
            .memory({
              botId: bot.id,
              change: {
                _tag: "create",
                text: "Overflow: ".padEnd(500, "y"),
                inclusion: "essential",
              },
            })
            .pipe(Effect.flip);
          const afterOverflowCount = (yield* readOnce())[0]!.memories.length;

          yield* bots.memory({
            botId: bot.id,
            change: { _tag: "delete", memoryId: second.id },
          });
          const afterDelete = (yield* readOnce())[0]!;
          yield* bots.memory({ botId: bot.id, change: { _tag: "clear" } });
          const afterClear = (yield* readOnce())[0]!;

          return {
            initial,
            afterCreate,
            afterToggle,
            englishHit,
            cjkHit,
            block,
            beforeOverflowCount,
            overflow,
            afterOverflowCount,
            afterDelete,
            afterClear,
          };
        }).pipe(Effect.scoped, Effect.provide(botsAt(baseDir, projects)));

        expect(result.initial).toEqual({
          memories: [],
          essentialBytes: Buffer.byteLength(serializeEssentialMemories([])),
          essentialBudgetBytes: 8192,
        });
        expect(result.afterCreate.memories).toHaveLength(2);
        expect(result.afterCreate.essentialBytes).toBeGreaterThan(0);
        expect(result.afterToggle.memories.every((m) => m.inclusion == "essential")).toBe(true);
        expect(result.englishHit.map((m) => m.text)).toEqual([
          "Always reply concisely in Chinese.",
        ]);
        expect(result.cjkHit.map((m) => m.text)).toEqual(["默认使用简体中文回复"]);
        expect(result.block).toContain('<agent_memories count="2">');
        expect(result.overflow).toMatchObject({ _tag: "OpenBotBotError", reason: "failed" });
        expect(result.afterOverflowCount).toBe(result.beforeOverflowCount);
        expect(result.afterDelete.memories).toHaveLength(result.beforeOverflowCount - 1);
        expect(result.afterClear).toEqual({
          memories: [],
          essentialBytes: Buffer.byteLength(serializeEssentialMemories([])),
          essentialBudgetBytes: 8192,
        });
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
