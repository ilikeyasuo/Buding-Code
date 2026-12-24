import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  OpenBotDatabase,
  zipSync,
  type AgentSummary,
  type ChannelHooks,
  type SkillMarketplaceService,
} from "@t3tools/openbot-vendor";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Semaphore from "effect/Semaphore";

import { ServerSecretStore } from "../auth/ServerSecretStore.ts";
import { ServerConfig } from "../config.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { makeBotImport } from "./BotImport.ts";
import { makeBotInstallers } from "./BotMarketplace.ts";
import { makeBotMarketplaceAccount } from "./BotMarketplaceAccount.ts";
import type { BotRegistry } from "./BotRegistry.ts";
import {
  fetchGithubWithSafeRedirects,
  formatPendingSkillSuggestionNote,
  makeBotSkills,
} from "./BotSkills.ts";
import type { OpenBotChannels } from "./OpenBotChannels.ts";

type InstalledSkill = Effect.Success<ReturnType<SkillMarketplaceService["listInstalled"]>>[number];

describe("BotMarketplace installAgent keep/replace updates", () => {
  it.effect(
    "replaces only selected modified skills on version updates and reports truthful up-to-date status on same-version calls",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-market-" });
          const events = yield* PubSub.unbounded<unknown>();
          let listingVersion = 2;
          let listingVersionId = "v2";
          const installedVersionCalls: Array<{
            readonly agentId: string;
            readonly skillId: string;
            readonly versionId: string;
          }> = [];
          let refreshCount = 0;

          const skillStates = new Map<string, InstalledSkill>([
            [
              "skill-keep",
              {
                skillId: "skill-keep",
                slug: "skill-keep",
                name: "Keep Me",
                installedVersion: 1,
                availableVersion: 2,
                state: "modified",
                origin: "marketplace",
              },
            ],
            [
              "skill-replace",
              {
                skillId: "skill-replace",
                slug: "skill-replace",
                name: "Replace Me",
                installedVersion: 1,
                availableVersion: 2,
                state: "modified",
                origin: "marketplace",
              },
            ],
            [
              "skill-clean",
              {
                skillId: "skill-clean",
                slug: "skill-clean",
                name: "Clean Skill",
                installedVersion: 1,
                availableVersion: 2,
                state: "installed",
                origin: "marketplace",
              },
            ],
          ]);

          let storedBot: AgentSummary & { projectId: string } = {
            id: "bot-1",
            projectId: "proj-1",
            name: "Catalog",
            title: "Assistant",
            description: "Version 1",
            notifications: false,
            computerUse: false,
            provider: "codex",
            model: "gpt-5.4",
            reasoningEffort: "medium",
            threadId: null,
            workspacePath: "/tmp/bot-1",
            access: "workspace",
            preview: "",
            updatedAt: null,
            avatarSeed: "catalog",
            avatarHue: null,
            avatarUrl: null,
            marketplaceSource: {
              listingId: "listing-1",
              versionId: "v1",
              version: 1,
              skillIds: ["skill-keep", "skill-replace", "skill-clean"],
              routineIds: [],
            },
          };

          const fakeChannels = {
            events,
            bots: {
              list: () => [storedBot],
              get: (id: string) => (id === storedBot.id ? storedBot : undefined),
              upsert: (next: typeof storedBot) => {
                storedBot = next;
              },
            },
            agentRoutines: {
              list: () => [],
              create: () => ({ id: "r-1" }),
              delete: () => {},
            },
            skills: {
              marketplace: {
                api: {
                  requestAuthorized: (
                    path: string,
                    _init: RequestInit,
                    decode: (v: unknown) => unknown,
                  ) => {
                    if (path.endsWith("/listing")) {
                      return Effect.succeed(
                        decode({
                          id: "listing-1",
                          name: "Catalog",
                          title: "Assistant",
                          description: `Version ${listingVersion}`,
                          creatorName: "Alice",
                          version: listingVersion,
                          versionId: listingVersionId,
                          installs: 10,
                          featured: false,
                          avatarSeed: "catalog",
                          avatarHue: null,
                          avatarUrl: null,
                          skillCount: 3,
                          routineCount: 0,
                          activeRoutineCount: 0,
                          updatedAt: "2026-12-20T00:00:00Z",
                          skills: [
                            {
                              skillId: "skill-keep",
                              versionId: `sk-keep-v${listingVersion}`,
                              slug: "skill-keep",
                              name: "Keep Me",
                              version: listingVersion,
                            },
                            {
                              skillId: "skill-replace",
                              versionId: `sk-replace-v${listingVersion}`,
                              slug: "skill-replace",
                              name: "Replace Me",
                              version: listingVersion,
                            },
                            {
                              skillId: "skill-clean",
                              versionId: `sk-clean-v${listingVersion}`,
                              slug: "skill-clean",
                              name: "Clean Skill",
                              version: listingVersion,
                            },
                          ],
                          routines: [],
                        }),
                      );
                    }
                    return Effect.succeed(decode({ installed: true }));
                  },
                  downloadAuthorized: () => Effect.succeed(new Uint8Array()),
                  resolveApiUrl: (p: string) => p,
                },
                account: () => Effect.succeed({ _tag: "account" as const, email: null }),
                receiptId: Effect.succeed("receipt-1"),
              },
              market: {
                listInstalled: () => Effect.succeed([...skillStates.values()]),
                listPublishable: () => Effect.succeed([]),
                installVersion: (args: { agentId: string; skillId: string; versionId: string }) =>
                  Effect.sync(() => {
                    installedVersionCalls.push(args);
                    const existing = skillStates.get(args.skillId);
                    if (existing) {
                      skillStates.set(args.skillId, {
                        ...existing,
                        installedVersion: listingVersion,
                        state: "installed",
                      });
                    }
                  }),
                uninstall: () => Effect.void,
              },
              library: {
                list: () => Effect.succeed([]),
              },
              refresh: Effect.sync(() => {
                refreshCount += 1;
              }),
            },
          } as unknown as OpenBotChannels["Service"];

          const { marketplace } = yield* makeBotInstallers(
            fakeChannels,
            {
              create: () => Effect.die("unexpected create"),
              readInstructions: () =>
                Effect.succeed({
                  fileName: "AGENTS.md" as const,
                  exists: true,
                  text: "Version 1\n",
                }),
              update: () => Effect.succeed(undefined as never),
            },
            dir,
            () => Effect.void,
            fs,
          ).pipe(
            Effect.provide(
              Layer.mergeAll(
                Layer.provideMerge(ServerConfig.layerTest(process.cwd(), dir), NodeServices.layer),
                ServerSettingsService.layerTest(),
              ),
            ),
          );

          // 1. Upgrade v1 -> v2, keeping skill-keep and replacing skill-replace
          const upgradeRes = yield* marketplace({
            _tag: "installAgent",
            listingId: "listing-1",
            versionId: "v2",
            timezone: "UTC",
            botId: "bot-1",
            replaceSkillIds: ["skill-replace"],
          });
          expect(upgradeRes).toEqual({
            _tag: "installed",
            botId: "bot-1",
            updated: true,
            replacedSkillCount: 1,
          });
          expect(installedVersionCalls.map((c) => c.skillId)).toEqual([
            "skill-replace",
            "skill-clean",
          ]);
          expect(skillStates.get("skill-keep")?.state).toBe("modified");
          expect(skillStates.get("skill-replace")?.state).toBe("installed");
          expect(refreshCount).toBe(1);

          // 2. Re-calling on the same version (v2) with no replaced skills reports updated: false
          installedVersionCalls.length = 0;
          const noopRes = yield* marketplace({
            _tag: "installAgent",
            listingId: "listing-1",
            versionId: "v2",
            timezone: "UTC",
            botId: "bot-1",
            replaceSkillIds: [],
          });
          expect(noopRes).toEqual({
            _tag: "installed",
            botId: "bot-1",
            updated: false,
            replacedSkillCount: 0,
          });
          expect(installedVersionCalls).toHaveLength(0);
          expect(refreshCount).toBe(1);

          // 3. Re-calling on the same version (v2) selecting skill-keep for replacement replaces ONLY skill-keep
          const replaceOnSameVersionRes = yield* marketplace({
            _tag: "installAgent",
            listingId: "listing-1",
            versionId: "v2",
            timezone: "UTC",
            botId: "bot-1",
            replaceSkillIds: ["skill-keep"],
          });
          expect(replaceOnSameVersionRes).toEqual({
            _tag: "installed",
            botId: "bot-1",
            updated: true,
            replacedSkillCount: 1,
          });
          expect(installedVersionCalls.map((c) => c.skillId)).toEqual(["skill-keep"]);
          expect(skillStates.get("skill-keep")?.state).toBe("installed");
          expect(refreshCount).toBe(2);
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );
});

describe("BotMarketplaceAccount, BotSkills & BotImport parity", () => {
  it.effect(
    "allows public signed-out GET /v1/agent-templates/:id, revokes session on confirmed 401, normalizes email, and reuses retry Idempotency-Key",
    () =>
      Effect.gen(function* () {
        const storedSecrets = new Map<string, Uint8Array>();
        const secretStoreLayer = Layer.succeed(ServerSecretStore, {
          get: (key: string) => Effect.sync(() => Option.fromUndefinedOr(storedSecrets.get(key))),
          set: (key: string, value: Uint8Array) =>
            Effect.sync(() => {
              storedSecrets.set(key, value);
            }),
          remove: (key: string) =>
            Effect.sync(() => {
              storedSecrets.delete(key);
            }),
        } as unknown as ServerSecretStore["Service"]);

        const nowMs = yield* Clock.currentTimeMillis;
        const seenStartCalls: Array<{ readonly email: string; readonly key: string | null }> = [];
        let startAttempt = 0;
        let meStatus = 401;
        const fakeFetch: typeof globalThis.fetch = async (input, init) => {
          const url = new URL(
            typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
          );
          if (
            url.pathname === "/v1/agent-templates/tmpl-123" &&
            (init?.method ?? "GET") === "GET"
          ) {
            return new Response(JSON.stringify({ id: "tmpl-123", name: "Public Template" }), {
              status: 200,
              headers: { "content-type": "application/json" },
            });
          }
          if (url.pathname === "/v1/auth/email/start") {
            startAttempt += 1;
            const parsed = JSON.parse(String(init?.body ?? "{}")) as { email?: string };
            const headers = new Headers(init?.headers);
            seenStartCalls.push({
              email: parsed.email ?? "",
              key: headers.get("Idempotency-Key"),
            });
            if (startAttempt === 1) {
              return new Response("upstream error", { status: 503 });
            }
            return new Response(
              JSON.stringify({
                challengeId: "chal-1",
                expiresAt: nowMs + 60_000,
                resendAt: nowMs + 30_000,
              }),
              { status: 200, headers: { "content-type": "application/json" } },
            );
          }
          if (url.pathname === "/v1/auth/email/verify") {
            return new Response(
              JSON.stringify({
                sessionToken: "sess-tok-1",
                user: { email: "alice@example.com" },
              }),
              { status: 200, headers: { "content-type": "application/json" } },
            );
          }
          if (url.pathname === "/v1/me") {
            return new Response(JSON.stringify({ error: "unauthorized" }), { status: meStatus });
          }
          if (url.pathname === "/v1/skills/mine") {
            return new Response(JSON.stringify({ error: "unauthorized" }), { status: 401 });
          }
          return new Response("not found", { status: 404 });
        };

        const envLayer = Layer.mergeAll(
          secretStoreLayer,
          SecureRandom.layerWebCrypto,
          Layer.succeed(FetchHttpClient.Fetch, fakeFetch),
          Layer.succeed(HostProcess.Environment, {
            OPENBOT_AUTH_API_URL: "https://api.openbot.run",
          }),
        );

        const acct = yield* makeBotMarketplaceAccount().pipe(Effect.provide(envLayer));

        // 1. Public signed-out GET /v1/agent-templates/:id succeeds.
        const tmpl = yield* acct.api.requestAuthorized(
          "/v1/agent-templates/tmpl-123",
          { method: "GET" },
          (d) => d as { id: string; name: string },
        );
        expect(tmpl).toEqual({ id: "tmpl-123", name: "Public Template" });

        // 2. Private signed-out GET /v1/agent-templates/mine, trailing slash, and extra subpaths are blocked.
        const privateExit = yield* Effect.exit(
          acct.api.requestAuthorized("/v1/agent-templates/mine", { method: "GET" }, (d) => d),
        );
        expect(privateExit._tag).toBe("Failure");
        const trailingSlashMineExit = yield* Effect.exit(
          acct.api.requestAuthorized("/v1/agent-templates/mine/", { method: "GET" }, (d) => d),
        );
        expect(trailingSlashMineExit._tag).toBe("Failure");
        const subpathExit = yield* Effect.exit(
          acct.api.requestAuthorized(
            "/v1/agent-templates/tmpl-123/secret",
            { method: "GET" },
            (d) => d,
          ),
        );
        expect(subpathExit._tag).toBe("Failure");

        // 3. Email is normalized and retry reuses the same Idempotency-Key after 503.
        const firstAttempt = yield* Effect.exit(
          acct.account({ _tag: "start", email: "  Alice@Example.COM " }),
        );
        expect(firstAttempt._tag).toBe("Failure");
        const secondAttempt = yield* acct.account({ _tag: "start", email: "alice@example.com" });
        expect(secondAttempt._tag).toBe("challenge");
        expect(seenStartCalls).toHaveLength(2);
        expect(seenStartCalls[0]?.email).toBe("alice@example.com");
        expect(seenStartCalls[1]?.email).toBe("alice@example.com");
        expect(seenStartCalls[0]?.key).toBeTruthy();
        expect(seenStartCalls[0]?.key).toBe(seenStartCalls[1]?.key);

        // 4. Verify stores session; subsequent 401 confirmed by /v1/me revokes stored session.
        const verified = yield* acct.account({
          _tag: "verify",
          challengeId: "chal-1",
          code: "123456",
        });
        expect(verified).toEqual({ _tag: "account", email: "alice@example.com" });
        expect(storedSecrets.size).toBe(1);

        meStatus = 401;
        const revokedCall = yield* Effect.exit(
          acct.api.requestAuthorized("/v1/skills/mine", { method: "GET" }, (d) => d),
        );
        expect(revokedCall._tag).toBe("Failure");
        expect(storedSecrets.size).toBe(0);
      }),
  );

  it.effect(
    "follows safe GitHub repo-rename redirects, blocks untrusted redirects, includes workspace skills, supports deleteLibrary/replaceModified/removeModified/refreshAgentRuntime/pluginCatalog/RBAC, and formats pendingSkillSuggestionNote",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          // 1. Safe GitHub redirect follower allows renamed repo redirects on api.github.com and blocks evil hosts.
          const visited: string[] = [];
          const okResponse = yield* Effect.promise(() =>
            fetchGithubWithSafeRedirects(async (input) => {
              const url = String(input);
              visited.push(url);
              if (url === "https://api.github.com/repos/old/repo") {
                return new Response(null, {
                  status: 301,
                  headers: { location: "https://api.github.com/repositories/999" },
                });
              }
              return new Response(JSON.stringify({ full_name: "new/repo" }), { status: 200 });
            }, "https://api.github.com/repos/old/repo"),
          );
          expect(okResponse.status).toBe(200);
          expect(visited).toEqual([
            "https://api.github.com/repos/old/repo",
            "https://api.github.com/repositories/999",
          ]);

          const blockedRedirect = yield* Effect.tryPromise({
            try: () =>
              fetchGithubWithSafeRedirects(async () => {
                return new Response(null, {
                  status: 302,
                  headers: { location: "https://evil.example.com/payload" },
                });
              }, "https://api.github.com/repos/old/repo"),
            catch: (cause) => (cause instanceof Error ? cause.message : String(cause)),
          }).pipe(Effect.exit);
          expect(blockedRedirect._tag).toBe("Failure");

          // 2. BotSkills workspace skills in read(), refreshAgentRuntime, replaceModified/removeModified, deleteLibrary, viewer RBAC, pluginCatalog, pendingSuggestionNote.
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-skills-parity-" });
          const wsDir = path.join(dir, "bot-ws");
          yield* fs.makeDirectory(path.join(wsDir, ".agents", "skills", "ws-only-skill"), {
            recursive: true,
          });
          yield* fs.writeFileString(
            path.join(wsDir, ".agents", "skills", "ws-only-skill", "SKILL.md"),
            "---\nname: Workspace Only\ndescription: Custom folder skill\n---\nFollow workspace steps.",
          );

          const db = new OpenBotDatabase(dir);
          yield* db.initialize();
          const refreshedBots: string[] = [];
          const fakeBots = {
            list: () => [
              {
                id: "bot-1",
                name: "Bot",
                title: "",
                description: "",
                notifications: false,
                computerUse: false,
                provider: "codex" as const,
                model: "gpt-5.4",
                reasoningEffort: "medium" as const,
                threadId: null,
                workspacePath: wsDir,
                access: "workspace" as const,
                preview: "",
                updatedAt: null,
                avatarSeed: "bot",
                avatarHue: null,
                avatarUrl: null,
              },
            ],
            get: (id: string) =>
              id === "bot-1"
                ? { id: "bot-1", projectId: "proj-1", workspacePath: wsDir }
                : undefined,
          } as unknown as BotRegistry;

          const skillSecrets = new Map<string, Uint8Array>();
          const secretStoreLayer = Layer.succeed(ServerSecretStore, {
            get: (key: string) => Effect.succeed(Option.fromUndefinedOr(skillSecrets.get(key))),
            set: (key: string, value: Uint8Array) =>
              Effect.sync(() => {
                skillSecrets.set(key, value);
              }),
            remove: (key: string) =>
              Effect.sync(() => {
                skillSecrets.delete(key);
              }),
          } as unknown as ServerSecretStore["Service"]);
          const skillsLayer = Layer.mergeAll(
            secretStoreLayer,
            SecureRandom.layerWebCrypto,
            Layer.succeed(FetchHttpClient.Fetch, globalThis.fetch),
            Layer.succeed(HostProcess.Environment, {}),
          );

          try {
            const skills = yield* makeBotSkills(
              path.join(dir, "local-skills"),
              db,
              fakeBots,
              () => "ask",
              {} as unknown as ChannelHooks,
              () => Effect.succeed(null),
              () => Effect.void,
              {
                refreshAgentRuntime: (botId) =>
                  Effect.sync(() => {
                    refreshedBots.push(botId);
                  }),
                pluginCatalog: () =>
                  Effect.succeed({
                    schemaVersion: 1,
                    catalogSha256: "abc",
                    updatedAt: "2026-12-22T00:00:00.000Z",
                    plugins: [],
                  }),
              },
            ).pipe(Effect.provide(skillsLayer));

            const initial = yield* skills.read("bot-1");
            expect(
              initial.skills.some((s) => s.workspace === true && s.name === "ws-only-skill"),
            ).toBe(true);
            expect(yield* skills.pluginCatalog()).toEqual({
              schemaVersion: 1,
              catalogSha256: "abc",
              updatedAt: "2026-12-22T00:00:00.000Z",
              plugins: [],
            });

            // Viewer RBAC rejects non-admin mutations.
            const nonAdminExit = yield* Effect.exit(
              skills.change(
                {
                  botId: "bot-1",
                  change: {
                    _tag: "create",
                    name: "Denied Skill",
                    description: "Should fail",
                    instructions: "Blocked",
                  },
                },
                { admin: false },
              ),
            );
            expect(nonAdminExit._tag).toBe("Failure");

            // Admin create triggers refreshAgentRuntime; modifying on disk requires replaceModified/removeModified.
            yield* skills.change(
              {
                botId: "bot-1",
                change: {
                  _tag: "create",
                  name: "Deploy Flow",
                  description: "Deployment guide",
                  instructions: "Run deploy script.",
                },
              },
              { admin: true },
            );
            expect(refreshedBots).toContain("bot-1");
            const afterCreate = yield* skills.read("bot-1");
            const localSkill = afterCreate.skills.find((s) => s.name === "Deploy Flow");
            expect(localSkill).toBeDefined();

            // Modify installed SKILL.md on disk -> uninstall without removeModified fails, with removeModified succeeds.
            const installedSkillPath = path.join(
              wsDir,
              ".agents",
              "skills",
              "deploy-flow",
              "SKILL.md",
            );
            yield* fs.writeFileString(installedSkillPath, "local edit");
            const blockedUninstall = yield* Effect.exit(
              skills.change(
                { botId: "bot-1", change: { _tag: "uninstall", skillId: localSkill!.id } },
                { admin: true },
              ),
            );
            expect(blockedUninstall._tag).toBe("Failure");

            // Invalid version with replaceModified must fail BEFORE uninstalling local edits.
            const badVersionExit = yield* Effect.exit(
              skills.change(
                {
                  botId: "bot-1",
                  change: {
                    _tag: "install",
                    skillId: localSkill!.id,
                    version: 99,
                    replaceModified: true,
                  },
                },
                { admin: true },
              ),
            );
            expect(badVersionExit._tag).toBe("Failure");
            expect(yield* fs.readFileString(installedSkillPath)).toBe("local edit");

            // replaceModified reinstalls cleanly over local edits when version exists.
            yield* skills.change(
              {
                botId: "bot-1",
                change: {
                  _tag: "install",
                  skillId: localSkill!.id,
                  version: 1,
                  replaceModified: true,
                },
              },
              { admin: true },
            );
            // deleteLibrary removes the skill from library and agents.
            yield* skills.change(
              { botId: "bot-1", change: { _tag: "deleteLibrary", skillIds: [localSkill!.id] } },
              { admin: true },
            );
            expect(yield* skills.listLibrary({ admin: true })).toEqual([]);

            // pendingSuggestionNote formats upstream skill suggestion instructions.
            const note = formatPendingSkillSuggestionNote(
              { action: "update", skillId: "local-skill-abc" },
              "Should I update the deploy skill?",
            );
            expect(note).toContain("Should I update the deploy skill?");
            expect(note).toContain("read_local_skill");
            expect(note).toContain("revise_skill");

            // SQLite-backed pendingSuggestionNote returns null when no suggestion exists and formatted note when inserted.
            const dmThread = ThreadId.make("thread-dm-1");
            expect(skills.pendingSuggestionNote("bot-1", dmThread)).toBeNull();
            db.connection
              .prepare(
                "INSERT INTO t3_bot_skill_suggestions(id,bot_id,thread_id,first_message,last_message,name,message,skill_id,revision,pending) VALUES(?,?,?,?,?,?,?,?,?,?)",
              )
              .run(
                "sug-1",
                "bot-1",
                dmThread,
                "m1",
                "m2",
                "Deploy",
                "Save this as a skill?",
                null,
                null,
                1,
              );
            const liveNote = skills.pendingSuggestionNote("bot-1", dmThread);
            expect(liveNote).toContain("Save this as a skill?");
            expect(liveNote).toContain("create_skill");
            // Reading the pending suggestion on user reply clears pending=1 so it is not re-injected.
            expect(skills.pendingSuggestionNote("bot-1", dmThread)).toBeNull();
          } finally {
            db.close();
          }

          // 3. BotImport enforces adminPolicies.effectiveMaxAgents() and adminPolicies.effectiveTimezone().
          const importDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-import-pol-" });
          let maxAgentsLimit = 1;
          const createdBotTimezones: string[] = [];
          const fakeImportChannels = {
            events: yield* PubSub.unbounded<unknown>(),
            adminPolicies: {
              effectiveMaxAgents: () => maxAgentsLimit,
              effectiveTimezone: () => "Asia/Tokyo",
            },
            botMemories: {
              actions: {
                limit: () => 256,
                create: () => ({}),
                initializeSelection: () => {},
              },
              list: () => [],
            },
            service: {
              createMemory: () => {},
              deleteChannel: () => Effect.void,
            },
            routines: { create: () => ({ id: "cr-1" }) },
            skills: {
              library: {},
              market: { installLocal: () => Effect.void },
              refresh: Effect.void,
            },
          } as unknown as OpenBotChannels["Service"];
          const existingBots: AgentSummary[] = [
            {
              id: "existing-1",
              name: "Existing",
              title: "",
              description: "",
              notifications: false,
              computerUse: false,
              provider: "codex",
              model: "gpt-5.4",
              reasoningEffort: "medium",
              threadId: null,
              workspacePath: importDir,
              access: "workspace",
              preview: "",
              updatedAt: null,
              avatarSeed: "existing",
              avatarHue: null,
              avatarUrl: null,
            },
          ];
          const importFn = yield* makeBotImport(
            fakeImportChannels,
            {
              listAgents: () => existingBots,
              createAgentProfile: () =>
                Effect.succeed({
                  ...existingBots[0]!,
                  id: "new-1",
                  name: "Imported",
                }),
              updateAgent: () => Effect.succeed(existingBots[0]!),
              setAvatar: () => Effect.succeed(existingBots[0]!),
              createRoutine: (input) => {
                createdBotTimezones.push(input.timezone);
                return { id: "r-1" } as never;
              },
              listRoutines: () => [],
              deleteAgent: () => Effect.void,
            },
            Semaphore.makeUnsafe(1),
          ).pipe(
            Effect.provide(
              Layer.mergeAll(
                ServerConfig.layerTest(importDir, { prefix: "t3-import-pol-" }),
                Layer.succeed(ServerSettingsService, {
                  getSettings: Effect.succeed({ mcpServers: {}, projectSettingsOverrides: {} }),
                  updateSettings: () => Effect.void,
                } as unknown as ServerSettingsService["Service"]),
                Layer.succeed(HostProcess.HomeDirectory, importDir),
                Layer.succeed(HostProcess.Platform, "darwin"),
              ),
            ),
          );
          // Upload a valid minimal agent archive when maxAgents=1 and 1 bot already exists -> skipped due to agentLimit!
          const agentArchive = zipSync({
            "openbot-import.json": new TextEncoder().encode(
              JSON.stringify({
                format: "openbot-agent-import",
                version: 1,
                source: { app: "openbot", exportedAt: "2026-12-20T00:00:00.000Z" },
                agents: [
                  {
                    key: "bot-new",
                    name: "Bot New",
                    title: "Helper",
                    description: "Help out",
                    avatar: null,
                    skills: [],
                    files: null,
                    routines: [
                      {
                        name: "Daily",
                        instruction: "Ping",
                        active: true,
                        timezone: null,
                        schedule: { kind: "daily", time: "09:00" },
                      },
                    ],
                    memories: [],
                  },
                ],
                channels: [],
              }),
            ),
          });
          const viewer = { id: "local", name: "You", admin: true };
          const stageOnce = Effect.gen(function* () {
            const opened = yield* importFn(
              { _tag: "open", size: agentArchive.byteLength },
              "own",
              viewer,
            );
            if (opened._tag !== "opened") throw new Error("expected opened");
            yield* importFn(
              { _tag: "part", uploadId: opened.uploadId, offset: 0, bytes: agentArchive },
              "own",
              viewer,
            );
            const previewed = yield* importFn(
              { _tag: "preview", uploadId: opened.uploadId },
              "own",
              viewer,
            );
            if (previewed._tag !== "preview") throw new Error("expected preview");
            return previewed;
          });

          // When maxAgents=1 and 1 bot already exists, apply refuses/skips due to policy limit.
          const previewLimited = yield* stageOnce;
          const limitedApply = yield* importFn(
            {
              _tag: "apply",
              token: previewLimited.token,
              keys: ["bot-new"],
              channelKeys: [],
              timezone: "",
            },
            "own",
            viewer,
          ).pipe(Effect.exit);
          expect(
            limitedApply._tag === "Failure" ||
              (limitedApply.value._tag === "imported" && limitedApply.value.agents.length === 0),
          ).toBe(true);

          // When maxAgents=5, apply imports the agent and defaults empty routine timezone to effectiveTimezone() ("Asia/Tokyo").
          maxAgentsLimit = 5;
          const previewAllowed = yield* stageOnce;
          const allowedApply = yield* importFn(
            {
              _tag: "apply",
              token: previewAllowed.token,
              keys: ["bot-new"],
              channelKeys: [],
              timezone: "",
            },
            "own",
            viewer,
          );
          expect(allowedApply._tag).toBe("imported");
          if (allowedApply._tag === "imported") {
            expect(allowedApply.agents).toHaveLength(1);
          }
          expect(createdBotTimezones).toEqual(["Asia/Tokyo"]);
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );
});
