import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import {
  type OpenBotBotList,
  OpenBotBotPurgeInput,
  OpenBotBotPurgeResult,
} from "@t3tools/contracts/openbot";
import { ProjectSpaceId } from "@t3tools/contracts/projectSpaces";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerSettingsPatch } from "@t3tools/contracts/settings";
import { archiveDirectory, serializeEssentialMemories } from "@t3tools/openbot-vendor";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Queue from "effect/Queue";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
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

const decodePurgeInput = Schema.decodeEffect(OpenBotBotPurgeInput);
const decodePurgeResult = Schema.decodeEffect(OpenBotBotPurgeResult);

const sonnet = { instanceId: ProviderInstanceId.make("claudeAgent"), model: "claude-sonnet-5-5" };

describe("OpenBotBots", () => {
  it.effect("pins template previews and rolls back a failed import including its T3 project", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const base = yield* fs.makeTempDirectoryScoped();
      const projects = fakeProjects();
      const id = "A".repeat(22);
      const email = "test@example.com";
      const updatedAt = "2026-01-01T00:00:00Z";
      const template = {
        id,
        updatedAt,
        creatorName: "Alice",
        name: "Reporter",
        title: "Reports",
        description: "Summarize changes.",
        avatarSeed: "reporter",
        avatarHue: null,
        avatarUrl: null,
        routines: [
          {
            name: "Morning",
            instruction: "Prepare the report.",
            active: true,
            schedule: { kind: "daily", time: "09:00" },
          },
        ],
      };
      let broken = true;
      let version = 1;
      let published = false;
      const posts: FormData[] = [];
      const upstream: typeof globalThis.fetch = async (url, init) => {
        const path = new URL(String(url)).pathname;
        if (path == "/v1/auth/email/start")
          return Response.json({ challengeId: "challenge", expiresAt: 600000 });
        if (path == "/v1/auth/email/verify")
          return Response.json({ sessionToken: "session", user: { email } });
        if (new Headers(init?.headers).get("Authorization") != "Bearer session")
          return new Response(null, { status: 401 });
        if (path == "/v1/auth/logout") return Response.json({});
        if (path == "/v1/marketplace/agents/listing/listing")
          return Response.json({
            ...template,
            id: "listing",
            name: "Catalog",
            description: "Version " + version,
            versionId: "v" + version,
            version,
            featured: false,
            installs: 12,
            skillCount: 0,
            routineCount: 1,
            activeRoutineCount: 1,
            skills: [],
          });
        if (path == "/v1/marketplace/agents/listing/install")
          return Response.json({ installed: true });
        const owned = { id, sourceAgentId: "bot-reporter", updatedAt };
        if (path == "/v1/agent-templates/mine") return Response.json(published ? [owned] : []);
        if (
          path == "/v1/agent-templates/" &&
          init?.method == "POST" &&
          init.body instanceof FormData
        ) {
          published = true;
          posts.push(init.body);
          return Response.json(owned);
        }
        if (path == "/v1/agent-templates/" + id && init?.method == "DELETE") {
          published = false;
          return Response.json({ deleted: true });
        }
        if (path == "/v1/agent-templates/" + id)
          return Response.json({
            ...template,
            skills: broken
              ? [
                  {
                    kind: "marketplace",
                    name: "Missing",
                    skillId: "missing",
                    slug: "missing",
                    versionId: "v1",
                    version: 1,
                  },
                ]
              : [],
          });
        return new Response(null, { status: 404 });
      };
      const layer = botsAt(base, projects);
      yield* Effect.gen(function* () {
        const { marketplace } = yield* OpenBotBots;
        expect(yield* marketplace({ _tag: "account" })).toEqual({ _tag: "account", email: null });
        expect(yield* marketplace({ _tag: "start", email })).toMatchObject({
          _tag: "challenge",
          challengeId: "challenge",
        });
        expect(
          yield* marketplace({ _tag: "verify", challengeId: "challenge", code: "123456" }),
        ).toEqual({ _tag: "account", email });
      }).pipe(
        Effect.scoped,
        Effect.provide(layer),
        Effect.provideService(FetchHttpClient.Fetch, upstream),
      );
      yield* Effect.gen(function* () {
        const bots = yield* OpenBotBots;
        const { marketplace } = bots;
        const channels = yield* OpenBotChannels;
        expect(yield* marketplace({ _tag: "account" })).toEqual({ _tag: "account", email });
        yield* marketplace({ _tag: "template", link: "https://other.example/agents/" + id }).pipe(
          Effect.flip,
        );
        const preview = yield* marketplace({
          _tag: "template",
          link: "https://openbot.run/agents/" + id,
        });
        expect(preview).toMatchObject({ _tag: "template", id, updatedAt, name: "Reporter" });
        const install = {
          _tag: "installTemplate",
          templateId: id,
          expectedUpdatedAt: updatedAt,
          timezone: "Asia/Shanghai",
        } as const;
        yield* marketplace({ ...install, expectedUpdatedAt: "old" }).pipe(Effect.flip);
        expect(projects.created).toHaveLength(0);
        yield* marketplace(install).pipe(Effect.flip);
        expect(projects.deleted).toEqual(["project-1"]);
        expect(bots.list()).toEqual({ bots: [], removed: [] });
        expect(yield* fs.exists(projects.created[0]!.workspaceRoot)).toBe(false);
        broken = false;
        const result = yield* marketplace(install);
        expect(result).toEqual({ _tag: "installed", botId: "bot-reporter" });
        expect((yield* bots.readInstructions("bot-reporter")).text).toContain(template.description);
        expect(channels.agentRoutines.list("bot-reporter")).toMatchObject([
          { name: "Morning", active: true },
        ]);
        const botId = "bot-reporter";
        const share = yield* marketplace({ _tag: "prepareTemplate", botId });
        if (share._tag != "preparedTemplate")
          return yield* Effect.die("Expected a publication preview");
        expect(share.description).toBe(template.description);
        const publish = { _tag: "publishTemplate", botId, expectedPreview: share.preview } as const;
        yield* marketplace({ ...publish, expectedPreview: "changed" }).pipe(Effect.flip);
        expect(posts).toHaveLength(0);
        expect(yield* marketplace(publish)).toEqual({
          _tag: "published",
          shareUrl: "https://openbot.run/agents/" + id,
        });
        expect(posts[0]?.get("snapshot")).toContain(template.description);
        yield* marketplace({ _tag: "unpublishTemplate", botId });
        expect(published).toBe(false);
        const listing = { _tag: "agent", listingId: "listing" } as const;
        const canonical = "https://openbot.run/marketplace/agents/listing";
        for (const link of ["openbot://marketplace/agents/listing", canonical]) {
          expect(yield* marketplace({ _tag: "listingLink", kind: "agent", link })).toMatchObject({
            id: "listing",
            shareUrl: canonical,
            versionId: "v1",
          });
        }
        yield* marketplace({ _tag: "listingLink", kind: "skill", link: canonical }).pipe(
          Effect.flip,
        );
        yield* marketplace({
          _tag: "listingLink",
          kind: "agent",
          link: "https://invalid.example/marketplace/agents/listing",
        }).pipe(Effect.flip);
        expect(yield* marketplace(listing)).toMatchObject({
          versionId: "v1",
          installedBotId: null,
        });
        const fromList = {
          _tag: "installAgent",
          listingId: "listing",
          versionId: "v1",
          timezone: "Asia/Shanghai",
        } as const;
        version = 2;
        yield* marketplace(fromList).pipe(Effect.flip);
        expect(bots.list().bots).toHaveLength(1);
        expect(yield* marketplace({ ...fromList, versionId: "v2" })).toEqual({
          _tag: "installed",
          botId: "bot-catalog",
        });
        expect(yield* marketplace(listing)).toMatchObject({
          installedVersionId: "v2",
          installedBotId: "bot-catalog",
        });
        version = 3;
        yield* marketplace({ ...fromList, botId: "bot-catalog", versionId: "v3" });
        expect((yield* bots.readInstructions("bot-catalog")).text).toContain("Version 3");
        expect(channels.agentRoutines.list("bot-catalog")).toHaveLength(1);
        expect(bots.list().bots).toHaveLength(2);
        expect(yield* marketplace({ _tag: "logout" })).toEqual({ _tag: "account", email: null });
        yield* marketplace({ _tag: "template", link: id }).pipe(Effect.flip);
      }).pipe(
        Effect.scoped,
        Effect.provide(layer),
        Effect.provideService(FetchHttpClient.Fetch, upstream),
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  );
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

  it.effect(
    "imports only reviewed ZIP members once and keeps previews private to the uploading session",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const base = yield* fs.makeTempDirectoryScoped();
        const source = yield* fs.makeTempDirectoryScoped();
        const folder = path.join(source, "agents", "dana", "files");
        yield* fs.makeDirectory(folder, { recursive: true });
        yield* fs.writeFileString(path.join(folder, "notes.txt"), "archive contents");
        const skill = path.join(source, "agents", "dana", "skills", "digest");
        yield* fs.makeDirectory(skill, { recursive: true });
        yield* fs.writeFileString(
          path.join(skill, "SKILL.md"),
          "---\nname: digest\ndescription: Summarize the day.\n---\nRead the notes.",
        );
        const routine = {
          name: "Digest",
          instruction: "Summarize the day.",
          active: false,
          schedule: { kind: "daily", time: "09:00" },
        };
        yield* fs.writeFileString(
          path.join(source, "openbot-import.json"),
          JSON.stringify({
            format: "openbot-agent-import",
            version: 1,
            source: { app: "grok-bot" },
            agents: [
              {
                key: "dana",
                name: "Dana",
                description: "Read notes.",
                files: "agents/dana/files",
                skills: ["agents/dana/skills/digest"],
                memories: ["Remember the blue notebook."],
                routines: [routine],
              },
              { key: "skip", name: "Skip", description: "Unused." },
            ],
            channels: [
              {
                key: "team",
                name: "Team",
                members: ["dana", "skip"],
                lead: "dana",
                routines: [routine],
                memories: ["Record decisions."],
              },
            ],
          }),
        );
        const bytes = yield* archiveDirectory(source);
        yield* Effect.gen(function* () {
          const bots = yield* OpenBotBots;
          const channels = yield* OpenBotChannels;
          const actor = yield* ChannelViewer;
          const first = yield* bots.create({ name: "Dana" });
          const opened = yield* bots.importArchive(
            { _tag: "open", size: bytes.length },
            "owner",
            actor,
          );
          if (opened._tag != "opened") throw new Error("Upload did not start");
          const { uploadId } = opened;
          const part = { _tag: "part", uploadId, offset: 0, bytes: bytes.subarray(0, 22) } as const;
          yield* Effect.flip(bots.importArchive(part, "other", actor));
          yield* bots.importArchive(part, "owner", actor);
          yield* Effect.flip(bots.importArchive(part, "owner", actor));
          yield* bots.importArchive(
            { ...part, offset: 22, bytes: bytes.subarray(22) },
            "owner",
            actor,
          );
          const preview = yield* bots.importArchive({ _tag: "preview", uploadId }, "owner", actor);
          if (preview._tag != "preview") throw new Error("Missing preview");
          expect(preview.agents[0]).toMatchObject({
            nameExists: true,
            fileCount: 1,
            skillCount: 1,
          });
          const input = {
            _tag: "apply",
            token: preview.token,
            keys: ["dana"],
            channelKeys: ["team"],
            timezone: "Asia/Shanghai",
          } as const;
          yield* Effect.flip(bots.importArchive(input, "other", actor));
          expect(bots.list().bots).toHaveLength(1);
          const result = yield* bots.importArchive(input, "owner", actor);
          expect(result).toMatchObject({
            _tag: "imported",
            skipped: [],
            skippedChannels: [],
            warnings: [],
          });
          if (result._tag != "imported") throw new Error("Import failed");
          yield* Effect.flip(bots.importArchive(input, "owner", actor));
          expect(bots.list().bots).toHaveLength(2);
          const id = result.agents[0]!.id;
          expect(id).not.toBe(first.id);
          expect(channels.botMemories.list(id)[0]?.text).toBe("Remember the blue notebook.");
          expect(channels.agentRoutines.list(id)[0]).toMatchObject({
            timezone: "Asia/Shanghai",
            active: false,
          });
          const channelId = result.channels[0]!.id;
          expect(channels.service.store.get(channelId)).toMatchObject({
            leadAgentId: id,
            members: [{ agentId: id }],
          });
          expect(channels.routines.list(channelId)[0]?.name).toBe("Digest");
          const bot = channels.bots.get(id)!;
          expect(
            yield* fs.readFileString(path.join(bot.workspacePath, "imported", "notes.txt")),
          ).toBe("archive contents");
          const config = yield* ServerConfig.ServerConfig;
          expect(
            yield* fs.readDirectory(path.join(config.stateDir, "openbot-import-uploads")),
          ).toEqual([]);
        }).pipe(Effect.scoped, Effect.provide(botsAt(base, fakeProjects())));
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "binds Hermes review to the session and reimports into the same project with explicit approvals",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const base = yield* fs.makeTempDirectoryScoped();
        const root = yield* fs.makeTempDirectoryScoped();
        const directory = path.join(root, "profiles", "report_bot");
        const write = Effect.fn("test.writeHermesFile")(function* (name: string, text: string) {
          const file = path.join(directory, name);
          yield* fs.makeDirectory(path.dirname(file), { recursive: true });
          yield* fs.writeFileString(file, text);
        });
        yield* fs.writeFileString(path.join(root, "SOUL.md"), "Leave this profile out.");
        yield* write("SOUL.md", "Summarize the day.\n\n## Old rules\n\n```md\n## Example\n```");
        yield* write(".env", "TOKEN=private-value");
        yield* write("memories/MEMORY.md", "Use short headings.\n§\nUse plain language.");
        yield* write("memories/USER.md", "Use plain language.");
        yield* write(
          "cron/jobs.json",
          JSON.stringify([
            {
              name: "Digest",
              prompt: "Read notes",
              state: "paused",
              schedule: { kind: "interval", minutes: 60 },
            },
            { name: "Script", script: "run.sh" },
          ]),
        );
        yield* write(
          "config.yaml",
          [
            "mcp_servers:",
            "  tracker:",
            "    command: npx",
            "    cwd: /tracker",
            "    args: [tracker-mcp, --token, private-value]",
            "    env:",
            "      TRACKER_TOKEN: private-value",
            "  Remote API:",
            "    url: https://example.com/mcp?key=private-value",
            "    headers:",
            "      Authorization: private-value",
          ].join("\n"),
        );
        for (const name of ["notes", "digest"])
          yield* write(
            "skills/" + name + "/SKILL.md",
            "---\nname: " + name + "\ndescription: Summarize.\n---\nRead notes.",
          );
        yield* write("skills/digest/scripts/run.sh", "echo digest");
        const projects = fakeProjects();
        yield* Effect.gen(function* () {
          const bots = yield* OpenBotBots;
          const channels = yield* OpenBotChannels;
          const settings = yield* ServerSettingsService;
          const actor = yield* ChannelViewer;
          const sameName = yield* bots.create({ name: "Report bot", duties: "Unrelated." });
          const read = { _tag: "readHermes", directory } as const;
          const phone = { ...actor, id: "remote" };
          yield* Effect.flip(bots.importArchive(read, "owner", { ...actor, admin: false }));
          yield* Effect.flip(bots.importArchive(read, "phone", phone));
          const remote = yield* bots
            .importArchive({ _tag: "readHermes" }, "phone", phone)
            .pipe(Effect.provideService(HostProcess.Environment, { HERMES_HOME: directory }));
          if (remote._tag != "hermesPreview") throw new Error("Missing remote preview");
          const preview = yield* bots.importArchive(read, "owner", actor);
          if (preview._tag != "hermesPreview") throw new Error("Missing Hermes preview");
          expect(preview.profiles.map((p) => p.key)).toEqual(["default", "report_bot"]);
          expect(JSON.stringify(preview)).not.toContain("private-value");
          expect(preview.profiles[1]?.items).toEqual(
            expect.arrayContaining([
              expect.objectContaining({ id: "skill:digest", status: "approve" }),
              expect.objectContaining({ id: "mcp:tracker", status: "approve" }),
              expect.objectContaining({ id: "memories", count: 2 }),
              expect.objectContaining({ reason: "routineScript", status: "skipped" }),
              expect.objectContaining({ reason: "secrets", names: ["TOKEN"] }),
            ]),
          );
          const apply = (token: string, allow: string[]) =>
            ({
              _tag: "applyHermes",
              token,
              profiles: [{ key: "report_bot", allow }],
            }) as const;
          const selection = apply(preview.token, []);
          yield* Effect.flip(bots.importArchive(selection, "other", actor));
          yield* Effect.flip(bots.importArchive(selection, "owner", { ...actor, id: "other" }));
          yield* write("skills/notes/scripts/new.py", "print('changed')");
          yield* Effect.flip(
            bots.importArchive(apply(preview.token, ["skill:notes"]), "owner", actor),
          );
          const result = yield* bots.importArchive(selection, "owner", actor);
          if (result._tag != "imported") throw new Error("Missing Hermes result");
          expect(result.agents).toHaveLength(1);
          yield* Effect.flip(bots.importArchive(selection, "owner", actor));
          yield* Effect.flip(bots.importArchive(apply(remote.token, []), "phone", phone));
          const id = result.agents[0]!.id;
          expect(id).not.toBe(sameName.id);
          expect(yield* channels.skills.library.list()).toEqual([]);
          expect((yield* settings.getSettings).mcpServers).toEqual({});
          const before = (yield* bots.readInstructions(id)).text;
          expect(before).toContain("Summarize the day.\n\n### Old rules\n\n```md\n## Example\n```");
          yield* bots.saveInstructions({
            botId: id,
            expected: before,
            text: before + "\n## Project rules\nKeep this section.",
          });
          yield* write("SOUL.md", "## New rules\n\nUse a weekly summary.");
          const second = yield* bots.importArchive(read, "owner", actor);
          if (second._tag != "hermesPreview") throw new Error("Missing reimport preview");
          expect(second.profiles[1]?.agent?.id).toBe(id);
          const updated = yield* bots.importArchive(
            apply(second.token, ["skill:digest", "mcp:tracker", "mcp:Remote API"]),
            "owner",
            actor,
          );
          expect(updated).toMatchObject({ agents: [{ id }], skipped: [] });
          expect(projects.created).toHaveLength(2);
          const after = (yield* bots.readInstructions(id)).text;
          expect(after).toContain("### New rules\n\nUse a weekly summary.");
          expect(after).toContain("## Project rules\nKeep this section.");
          expect(after).not.toMatch(/Old rules|Example/);
          expect((yield* bots.readInstructions(sameName.id)).text).toContain("Unrelated.");
          expect(channels.botMemories.list(id)).toHaveLength(2);
          expect(channels.agentRoutines.list(id)).toMatchObject([
            { name: "Digest", active: false },
          ]);
          expect(yield* channels.skills.library.list()).toMatchObject([{ slug: "digest" }]);
          const { mcpServers } = yield* settings.getSettings;
          expect(JSON.stringify(mcpServers)).not.toContain("private-value");
          expect(mcpServers).toMatchObject({
            tracker: {
              enabled: false,
              transport: {
                type: "stdio",
                cwd: "/tracker",
                env: [{ name: "TRACKER_TOKEN", value: "" }],
              },
            },
            "remote-api": {
              enabled: false,
              transport: {
                type: "http",
                url: "https://example.com",
                headers: [{ name: "Authorization", value: "" }],
              },
            },
          });
          const next = yield* bots.importArchive(read, "owner", actor);
          if (next._tag != "hermesPreview") throw new Error("Missing reimport preview");
          for (const name of ["tracker", "Remote API"])
            expect(next.profiles[1]?.items.find((item) => item.id == "mcp:" + name)?.reason).toBe(
              "mcpNameTaken",
            );
          yield* bots.importArchive({ _tag: "discardHermes", token: next.token }, "owner", actor);
          yield* Effect.flip(bots.importArchive(apply(next.token, []), "owner", actor));
        }).pipe(Effect.scoped, Effect.provide(botsAt(base, projects)));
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
        const { bots: registry, folders, botMemories, agentRoutines } = yield* OpenBotChannels;
        const grant = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
        const memory = botMemories.createWithInclusion(
          bot.id,
          "Always show the release notes.",
          "essential",
        );
        const task = agentRoutines.create({
          agentId: bot.id,
          name: "Reports",
          instruction: "Review today's reports",
          active: true,
          timezone: "Asia/Shanghai",
          schedule: { kind: "daily", time: "09:00" },
        });
        registry.upsert({
          ...registry.get(bot.id)!,
          marketplaceSource: {
            listingId: "source",
            versionId: "v1",
            version: 1,
            skillIds: [],
            routineIds: [task.id],
          },
          access: "workspace",
          additionalFolders: [grant],
          excludedFolders: [path.join(bot.workspacePath, "notes"), path.join(grant, "private")],
        });
        yield* fs.makeDirectory(path.join(bot.workspacePath, "notes"));
        yield* fs.writeFileString(path.join(bot.workspacePath, "notes", "plan.md"), "ship it");
        const pictured = yield* bots.update({
          botId: bot.id,
          avatarHue: 150,
          avatarImage: { mimeType: "image/png", base64: png },
        });
        const copy = yield* bots.create({ name: "Dana copy", copyFromBotId: bot.id });
        registry.upsert({ ...registry.get(bot.id)!, additionalFolders: [] });
        const [copiedTask] = agentRoutines.list(copy.id);
        expect(copiedTask).toMatchObject({
          active: true,
          name: task.name,
          timezone: task.timezone,
        });
        expect(copiedTask?.id).not.toBe(task.id);
        expect(registry.get(copy.id)?.marketplaceSource?.routineIds).toEqual([copiedTask!.id]);
        const [copiedMemory] = botMemories.listWithSelection(copy.id);
        expect(copiedMemory).toMatchObject({ inclusion: "essential", text: memory.text });
        expect(copiedMemory?.id).not.toBe(memory.id);
        expect(copy.access).toBe("workspace");
        expect(registry.get(copy.id)?.excludedFolders).toEqual([
          path.join(copy.workspacePath, "notes"),
          path.join(grant, "private"),
        ]);
        expect(yield* folders.forProject(copy.projectId)).toEqual([
          expect.objectContaining({ path: grant }),
        ]);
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
      const repoA = `${yield* fs.realPath(workDir)}/repo-a`;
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
          archivedMemories: [],
          archivedCount: 0,
          essentialBytes: Buffer.byteLength(serializeEssentialMemories([])),
          essentialBudgetBytes: 8192,
          memorySettings: {
            mode: "openbot",
            mcpServerId: null,
            localHindsightUrl: null,
            bankId: null,
            hasApiKey: false,
            signedIn: true,
            selfHosted: false,
            accountName: null,
          },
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
          archivedMemories: [],
          archivedCount: 0,
          essentialBytes: Buffer.byteLength(serializeEssentialMemories([])),
          essentialBudgetBytes: 8192,
          memorySettings: {
            mode: "openbot",
            mcpServerId: null,
            localHindsightUrl: null,
            bankId: null,
            hasApiKey: false,
            signedIn: true,
            selfHosted: false,
            accountName: null,
          },
        });
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "enforces maxAgents, applies notification and accentColor policy overrides, and appends audit entries",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-policy-bots-" });
        const projects = fakeProjects();

        yield* Effect.gen(function* () {
          const bots = yield* OpenBotBots;
          const channels = yield* OpenBotChannels;

          yield* channels.adminPolicies.updatePolicies({
            maxAgents: 1,
            notificationDefaults: { mode: "mentions", sound: false },
          });

          const first = yield* bots.create({ name: "Alpha" });
          expect(yield* bots.ownerNotificationLevel(first.projectId)).toBe("needs-me");

          // Second bot exceeds maxAgents = 1.
          const refused = yield* bots.create({ name: "Beta" }).pipe(Effect.flip);
          expect(refused.message).toContain("Agent limit reached");

          // Policy overrides for notification exception & accentColor take effect.
          yield* channels.adminPolicies.setNotificationException(first.id, {
            mode: "muted",
            sound: false,
          });
          expect(yield* bots.ownerNotificationLevel(first.projectId)).toBe("nothing");

          yield* channels.adminPolicies.setAgentOverrides(first.id, { accentColor: "215" });
          expect(bots.list().bots.find((b) => b.id === first.id)?.avatarHue).toBe(215);

          // Removing and restoring records audit entries.
          yield* bots.remove(first.id);
          yield* bots.restore(first.id);
          const auditActions = channels.adminPolicies.listAudit().entries.map((e) => e.action);
          expect(auditActions).toContain("bot.create");
          expect(auditActions).toContain("bot.remove");
          expect(auditActions).toContain("bot.restore");
        }).pipe(Effect.scoped, Effect.provide(botsAt(baseDir, projects)));
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("updates bot duties in AGENTS.md while preserving custom sections", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-bot-update-duties-" });
      const projects = fakeProjects();
      yield* Effect.gen(function* () {
        const bots = yield* OpenBotBots;
        const created = yield* bots.create({
          name: "Ops Bot",
          title: "SRE",
          duties: "Initial duties.",
        });
        const initial = yield* bots.readInstructions(created.id);
        yield* bots.saveInstructions({
          botId: created.id,
          expected: initial.text,
          text: `${initial.text}\n## Guardrails\n\nNever drop production databases.\n`,
        });

        yield* bots.update({
          botId: created.id,
          title: "Principal SRE",
          duties: "Monitor deploys and triage alerts.",
        });
        const after = yield* bots.readInstructions(created.id);
        expect(after.text).toContain("Principal SRE");
        expect(after.text).toContain("Monitor deploys and triage alerts.");
        expect(after.text).not.toContain("Initial duties.");
        expect(after.text).toContain("## Guardrails");
        expect(after.text).toContain("Never drop production databases.");
      }).pipe(Effect.scoped, Effect.provide(botsAt(baseDir, projects)));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("enforces ServerSafeMode and AgentAccessStore RBAC on bot operations", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-bot-rbac-safemode-" });
      const projects = fakeProjects();
      yield* Effect.gen(function* () {
        const bots = yield* OpenBotBots;
        const channels = yield* OpenBotChannels;
        const created = yield* bots.create({ name: "SecBot", title: "Security" });

        // ServerSafeMode blocks mutating bot RPCs while allowing reads.
        yield* channels.safeMode.enter({ reason: "safe_mode_check" });
        const safeErr = yield* bots
          .update({ botId: created.id, title: "Blocked" })
          .pipe(Effect.flip);
        expect(safeErr._tag).toBe("OpenBotBotError");
        expect(safeErr.message).toContain("safe mode");
        const readDuringSafe = yield* bots.readInstructions(created.id);
        expect(readDuringSafe.exists).toBe(true);
        yield* channels.safeMode.exit();

        // AgentAccessStore RBAC: none -> blocked from read & write; chat -> read ok, manage blocked; manage -> update ok.
        const memberNone = { id: "member-none", name: "NoAccess", admin: false };
        const memberChat = { id: "member-chat", name: "ChatOnly", admin: false };
        const memberMgr = { id: "member-mgr", name: "Manager", admin: false };
        const shown = new Set([created.id]);
        yield* channels.agentAccess.set(
          "local",
          {
            revision: 0,
            everyone: { [created.id]: "none" },
            roles: [
              {
                id: "role-chat",
                name: "Chatters",
                memberIds: [memberChat.id],
                agents: { [created.id]: "chat" },
              },
              {
                id: "role-mgr",
                name: "Managers",
                memberIds: [memberMgr.id],
                agents: { [created.id]: "manage" },
              },
            ],
          },
          shown,
          shown,
          "owner",
        );

        const noneRead = yield* bots
          .readInstructions(created.id)
          .pipe(Effect.provideService(ChannelViewer, memberNone), Effect.flip);
        expect(noneRead.message).toContain("Only administrators can read bot instructions");

        const noneList = Option.getOrThrow(
          yield* Stream.runHead(
            bots.changes.pipe(Stream.provideService(ChannelViewer, memberNone)),
          ),
        );
        expect(noneList.bots.map((b) => b.id)).not.toContain(created.id);

        // Non-admin cannot readInstructions, saveInstructions, or remove even with chat/manage access.
        const chatRead = yield* bots
          .readInstructions(created.id)
          .pipe(Effect.provideService(ChannelViewer, memberChat), Effect.flip);
        expect(chatRead.message).toContain("Only administrators");
        const mgrSave = yield* bots
          .saveInstructions({ botId: created.id, text: "nope", expected: "" })
          .pipe(Effect.provideService(ChannelViewer, memberMgr), Effect.flip);
        expect(mgrSave.message).toContain("Only administrators");
        const mgrRemove = yield* bots
          .remove(created.id)
          .pipe(Effect.provideService(ChannelViewer, memberMgr), Effect.flip);
        expect(mgrRemove.message).toContain("Only administrators");

        // "view" level can see the bot and set notification level, but cannot update it.
        const memberView = { id: "member-view", name: "Viewer", admin: false };
        yield* channels.agentAccess.set(
          "local",
          {
            revision: 1,
            everyone: { [created.id]: "none" },
            roles: [
              {
                id: "role-view",
                name: "Viewers",
                memberIds: [memberView.id],
                agents: { [created.id]: "view" },
              },
              {
                id: "role-chat",
                name: "Chatters",
                memberIds: [memberChat.id],
                agents: { [created.id]: "chat" },
              },
              {
                id: "role-mgr",
                name: "Managers",
                memberIds: [memberMgr.id],
                agents: { [created.id]: "manage" },
              },
            ],
          },
          shown,
          shown,
          "owner",
        );
        const viewList = Option.getOrThrow(
          yield* Stream.runHead(
            bots.changes.pipe(Stream.provideService(ChannelViewer, memberView)),
          ),
        );
        expect(viewList.bots.map((b) => b.id)).toContain(created.id);
        yield* bots
          .setNotificationLevel(created.id, "needs-me")
          .pipe(Effect.provideService(ChannelViewer, memberView));
        const viewListAfterNotif = Option.getOrThrow(
          yield* Stream.runHead(
            bots.changes.pipe(Stream.provideService(ChannelViewer, memberView)),
          ),
        );
        expect(viewListAfterNotif.bots.find((b) => b.id === created.id)?.notificationLevel).toBe(
          "needs-me",
        );

        const chatUpdate = yield* bots
          .update({ botId: created.id, title: "Nope" })
          .pipe(Effect.provideService(ChannelViewer, memberChat), Effect.flip);
        expect(chatUpdate.message).toContain("manage access");

        // Profile fields (avatarColor, chatColor, liveVoice, spokenVoice, sessionSettingOverrides, fastMode, quickAcknowledgement).
        const mgrUpdate = yield* bots
          .update({
            botId: created.id,
            title: "Updated by Manager",
            avatarColor: "#2563eb",
            chatColor: "#1d4ed8",
            liveVoice: "ash",
            spokenVoice: "nova",
            sessionSettingOverrides: { effort: "high" },
            fastMode: true,
            quickAcknowledgement: true,
          })
          .pipe(Effect.provideService(ChannelViewer, memberMgr));
        expect(mgrUpdate.title).toBe("Updated by Manager");
        expect(mgrUpdate.avatarColor).toBe("#2563eb");
        expect(mgrUpdate.chatColor).toBe("#1d4ed8");
        expect(mgrUpdate.liveVoice).toBe("ash");
        expect(mgrUpdate.spokenVoice).toBe("nova");
        expect(mgrUpdate.sessionSettingOverrides).toEqual({ effort: "high" });
        expect(mgrUpdate.fastMode).toBe(true);
        expect(mgrUpdate.quickAcknowledgement).toBe(true);

        // Copying a bot copies its agent access rules and profile fields.
        const copied = yield* bots.create({ name: "SecBotCopy", copyFromBotId: created.id });
        expect(copied.avatarColor).toBe("#2563eb");
        expect(copied.liveVoice).toBe("ash");
        expect(channels.agentAccess.levelForPerson(memberView.id, copied.id, "manage")).toBe(
          "view",
        );
        expect(channels.agentAccess.levelForPerson(memberNone.id, copied.id, "manage")).toBe(
          "none",
        );

        // Deleting a non-existent memory returns a clear failure when delete() returns false.
        const missingDelete = yield* bots
          .memory({
            botId: created.id,
            change: { _tag: "delete", memoryId: "does-not-exist" },
          })
          .pipe(Effect.flip);
        expect(missingDelete.message).toContain("no longer exists");

        // Restoring a removed bot requires admin even when a non-admin has "manage" access.
        yield* bots.remove(copied.id);
        const mgrRestore = yield* bots
          .restore(copied.id)
          .pipe(Effect.provideService(ChannelViewer, memberMgr), Effect.flip);
        expect(mgrRestore.message).toContain("Only administrators");
      }).pipe(Effect.scoped, Effect.provide(botsAt(baseDir, projects)));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "cleans up runtime state on remove, refuses removal while workspace is held, and permanently deletes on purge",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const baseDir = yield* fs.makeTempDirectoryScoped();
        const projects = fakeProjects();

        yield* Effect.gen(function* () {
          const bots = yield* OpenBotBots;
          const channels = yield* OpenBotChannels;

          const alpha = yield* bots.create({ name: "AlphaBot", title: "Lead" });
          const beta = yield* bots.create({ name: "BetaBot", title: "Helper" });

          // Seed a channel with both bots and an active context thread for alpha.
          const channel = yield* channels.service.agentSave(
            {
              channelId: "chan-ops",
              operationId: "create-ops",
              agentId: alpha.id,
              create: true,
            },
            () => ({
              name: "Ops",
              title: "Ops",
              instructions: "Team ops",
              members: [
                { agentId: alpha.id, role: "" },
                { agentId: beta.id, role: "" },
              ],
              leadAgentId: alpha.id,
              routing: "lead",
              imageUrl: null,
            }),
          );
          channels.service.store.context(channel.id, alpha.id);
          expect(channels.service.store.contextThreadsForAgent(alpha.id)).toHaveLength(1);

          // Seed an active scheduled routine and a routine flow link from alpha -> beta.
          const routine = channels.agentRoutines.create({
            agentId: alpha.id,
            name: "Daily Digest",
            instruction: "Send summary",
            active: true,
            schedule: { kind: "daily", time: "09:00" },
            timezone: "UTC",
          });
          const activeRun = channels.agentRoutines.createRun(
            routine,
            null,
            "test",
            "2026-01-01T09:00:00.000Z",
          );
          const flowLink = yield* channels.flows.runtime.connect({
            routineId: routine.id,
            fromAgentId: alpha.id,
            toAgentId: beta.id,
            instruction: "Review summary",
          });
          expect(flowLink.fromAgentId).toBe(alpha.id);

          // Seed a queued mailbox delivery for alpha.
          const queued = yield* channels.mailbox.enqueue({
            idempotencyKey: "remove-test-queued-1",
            sender: { kind: "user" },
            recipientAgentIds: [alpha.id],
            text: "Queued task",
          });
          const queuedDeliveryId = queued.deliveries[0]!.id;
          expect(channels.mailbox.queuedDeliveryIds(alpha.id)).toContain(queuedDeliveryId);

          // Seed approval automation override, browsing step, hosted site, messaging binding, and pending AskUI request.
          yield* channels.approvalAutomation.action({
            _tag: "setAgent",
            agentId: alpha.id,
            autoApprove: true,
          });
          channels.browsingSteps.record(alpha.id, {
            at: 1_000,
            kind: "page",
            host: "example.com",
            path: "/docs",
            title: "Docs",
          });
          expect(channels.browsingSteps.recent(alpha.id)).toHaveLength(1);

          yield* channels.extensions.publishSite({
            slug: "alpha-status",
            title: "Alpha Status",
            description: "Status page",
            botId: alpha.id,
            visibility: "public",
            files: [{ path: "index.html", content: "<h1>Alpha</h1>" }],
          });
          expect(channels.extensions.snapshot().sites.some((s) => s.slug === "alpha-status")).toBe(
            true,
          );

          yield* channels.messaging.action({
            _tag: "connect",
            platform: "whatsapp",
            whatsappMode: "personal",
            name: "Alpha WhatsApp",
            botId: alpha.id,
          });
          const connectedMsg = channels.messaging
            .snapshot()
            .connections.find((c) => c.botId === alpha.id);
          expect(connectedMsg).toBeDefined();

          yield* channels.adminPolicies.setAgentOverrides(
            alpha.id,
            { accentColor: "215" },
            "owner",
          );

          const askFiber = yield* channels.askUi
            .requestInput({
              kind: "ask_ui",
              agentId: alpha.id,
              agentName: alpha.name,
              title: "Confirm",
              message: "Proceed?",
              actions: [{ id: "ok", label: "OK" }],
            })
            .pipe(Effect.forkScoped);
          yield* Effect.yieldNow;
          expect(
            channels.askUi.snapshot().pendingRequests.some((req) => req.agentId === alpha.id),
          ).toBe(true);

          // Start a background process holding alpha's workspace -> remove must be refused.
          const proc = yield* channels.extensions.startProcess({
            name: "alpha-holder",
            command: process.execPath,
            args: ["-e", "setInterval(() => {}, 60_000)"],
            cwd: alpha.workspacePath,
            botId: alpha.id,
          });
          try {
            const heldError = yield* bots.remove(alpha.id).pipe(Effect.flip);
            expect(heldError.message).toContain("workspace");
          } finally {
            yield* channels.extensions.stopProcess(proc.id).pipe(Effect.ignore);
          }

          // Purging an active (not-yet-removed) bot is refused.
          const activePurgeError = yield* bots.purge(alpha.id).pipe(Effect.flip);
          expect(activePurgeError.message).toContain("Remove the bot before permanently purging");

          // Remove alpha cleanly and verify full runtime cleanup.
          yield* bots.remove(alpha.id);

          const askOutcome = yield* Fiber.join(askFiber);
          expect(askOutcome.status).toBe("skipped");
          expect(channels.mailbox.queuedDeliveryIds(alpha.id)).toEqual([]);
          expect(channels.agentRoutines.get(alpha.id, routine.id)?.active).toBe(false);
          expect(channels.agentRoutines.run(activeRun.id)?.status).toBe("cancelled");
          const alphaCanvas = yield* channels.flows.runtime.canvas(alpha.id);
          expect(
            alphaCanvas.links.filter(
              (link) => link.fromAgentId === alpha.id || link.toAgentId === alpha.id,
            ),
          ).toEqual([]);
          expect(channels.extensions.snapshot().sites.some((s) => s.slug === "alpha-status")).toBe(
            false,
          );
          const afterMsg = channels.messaging
            .snapshot()
            .connections.find((c) => c.id === connectedMsg?.id);
          expect(afterMsg?.botId).toBeNull();
          expect(afterMsg?.enabled).toBe(false);
          expect(channels.browsingSteps.recent(alpha.id)).toEqual([]);
          expect(
            channels.approvalAutomation.snapshot().autoApproveOverrides[alpha.id],
          ).toBeUndefined();
          expect(channels.service.store.contextThreadsForAgent(alpha.id)).toEqual([]);
          expect(
            channels.service.store
              .get(channel.id)
              .members.some((member) => member.agentId === alpha.id),
          ).toBe(false);

          // Workspace still exists after soft-remove until permanently purged.
          expect(yield* fs.exists(alpha.workspacePath)).toBe(true);
          expect(bots.list().removed.some((entry) => entry.id === alpha.id)).toBe(true);

          // Permanently purge alpha and verify schemas + full deletion.
          const purgePayload = yield* decodePurgeInput({ botId: alpha.id });
          const purgeResult = yield* bots.purge(purgePayload.botId);
          expect(yield* decodePurgeResult(purgeResult)).toEqual({
            botId: alpha.id,
            purged: true,
          });
          expect(bots.list().removed.some((entry) => entry.id === alpha.id)).toBe(false);
          expect(yield* fs.exists(alpha.workspacePath)).toBe(false);
          expect(channels.agentRoutines.listRecords(alpha.id)).toEqual([]);
          expect(channels.adminPolicies.agentOverrides(alpha.id)).toEqual({});

          // Purging a missing bot returns not-found.
          const missingPurge = yield* bots.purge(alpha.id).pipe(Effect.flip);
          expect(missingPurge.reason).toBe("not-found");
        }).pipe(Effect.scoped, Effect.provide(botsAt(baseDir, projects)));
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "enforces duplication gate, copies skills/approvals/policies/browser profile, and rolls back on failure",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const baseDir = yield* fs.makeTempDirectoryScoped();
        const projects = fakeProjects();

        yield* Effect.gen(function* () {
          const bots = yield* OpenBotBots;
          const channels = yield* OpenBotChannels;

          const source = yield* bots.create({ name: "SourceBot", title: "Specialist" });

          // Create & install a local skill on source, and disable it so we verify enabled=false is preserved.
          yield* channels.skills.change({
            botId: source.id,
            change: {
              _tag: "create",
              name: "Release Checklist",
              description: "Verify release artifacts",
              instructions: "Check build and changelog.",
            },
          });
          const sourceSkillsBefore = yield* channels.skills.read(source.id);
          const createdSkill = sourceSkillsBefore.skills.find(
            (skill) => skill.name === "Release Checklist",
          );
          expect(createdSkill?.installed).not.toBeNull();
          if (createdSkill?.installed) {
            yield* channels.skills.change({
              botId: source.id,
              change: {
                _tag: "enable",
                skillId: createdSkill.id,
                enabled: false,
              },
            });
          }

          // Configure approval automation override, admin policy overrides, notification exception, and named browser profile.
          yield* channels.approvalAutomation.action({
            _tag: "setAgent",
            agentId: source.id,
            autoApprove: true,
          });
          yield* channels.adminPolicies.setAgentOverrides(
            source.id,
            { accentColor: "150", allowAutomation: false },
            "owner",
          );
          yield* channels.adminPolicies.setNotificationException(
            `agent:${source.id}`,
            { mode: "mentions", sound: false },
            "owner",
          );
          const profileResult = yield* channels.browserProfiles.setAgentProfiles({
            agentIds: [source.id],
            profile: "named",
            name: "QA Profile",
          });
          expect(profileResult.status).toBe("changed");
          const expectedProfile = channels.browserProfiles.snapshot().agentProfiles[source.id];
          expect(expectedProfile?.kind).toBe("profile");

          // Pending attention request blocks duplication.
          const askFiber = yield* channels.askUi
            .requestInput({
              kind: "ask_ui",
              agentId: source.id,
              agentName: source.name,
              title: "Hold",
              message: "Waiting for user",
              actions: [{ id: "done", label: "Done" }],
            })
            .pipe(Effect.forkScoped);
          yield* Effect.yieldNow;
          const blockedByAttention = yield* bots
            .create({ name: "BlockedCopy", copyFromBotId: source.id })
            .pipe(Effect.flip);
          expect(blockedByAttention.message).toContain("pending attention");

          const pendingReq = channels.askUi
            .snapshot()
            .pendingRequests.find((req) => req.agentId === source.id);
          expect(pendingReq).toBeDefined();
          if (pendingReq) {
            yield* channels.askUi.action({ _tag: "skip", requestId: pendingReq.requestId });
          }
          yield* Fiber.join(askFiber);

          // Duplicate now succeeds and copies skills, approval override, admin overrides, notification policy, and browser profile.
          const [copyA, copyB] = yield* Effect.all(
            [
              bots.create({ name: "Copy One", copyFromBotId: source.id }),
              bots.create({ name: "Copy Two", copyFromBotId: source.id }),
            ],
            { concurrency: 2 },
          );
          expect(copyA.id).not.toBe(copyB.id);

          for (const copy of [copyA, copyB]) {
            const copySkills = yield* channels.skills.read(copy.id);
            const copiedSkill = copySkills.skills.find(
              (skill) => skill.name === "Release Checklist",
            );
            expect(copiedSkill?.installed?.enabled).toBe(false);
            expect(channels.approvalAutomation.snapshot().autoApproveOverrides[copy.id]).toBe(true);
            expect(channels.adminPolicies.agentOverrides(copy.id)).toEqual({
              accentColor: "150",
              allowAutomation: false,
            });
            expect(
              channels.adminPolicies.policies().notificationExceptions[`agent:${copy.id}`],
            ).toEqual({ mode: "mentions", sound: false });
            expect(channels.browserProfiles.snapshot().agentProfiles[copy.id]).toEqual(
              expectedProfile,
            );
          }

          // Rollback cleans up all state if a downstream step fails (invalid sectionId fails withFolder or placeProject).
          const beforeBotIds = new Set(bots.list().bots.map((b) => b.id));
          yield* channels.adminPolicies.updatePolicies({ maxAgents: bots.list().bots.length + 1 });
          const missingSectionFailure = yield* bots
            .create({
              name: "RollbackBot",
              copyFromBotId: source.id,
              sectionId: "non-existent-folder-id",
            })
            .pipe(Effect.flip);
          expect(missingSectionFailure._tag).toBe("OpenBotBotError");
          const afterBotIds = new Set(bots.list().bots.map((b) => b.id));
          expect([...afterBotIds]).toEqual([...beforeBotIds]);
        }).pipe(Effect.scoped, Effect.provide(botsAt(baseDir, projects)));
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
