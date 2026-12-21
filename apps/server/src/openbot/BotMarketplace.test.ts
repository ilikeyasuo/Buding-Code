import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import type { AgentSummary, SkillMarketplaceService } from "@t3tools/openbot-vendor";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";

import { ServerConfig } from "../config.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { makeBotInstallers } from "./BotMarketplace.ts";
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
