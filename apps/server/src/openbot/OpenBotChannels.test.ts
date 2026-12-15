import * as NodeServices from "@effect/platform-node/NodeServices";
import { FetchHttpClient, HttpClient, HttpBody } from "effect/http";
import { automationRoot } from "@t3tools/openbot-vendor";
import * as Layer from "effect/Layer";
import { describe, expect, it } from "@effect/vitest";
import {
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Fiber from "effect/Fiber";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as PubSub from "effect/PubSub";

import { ServerSettingsService } from "../serverSettings.ts";
import { OpenBotChannels } from "./OpenBotChannels.ts";
import * as Queue from "effect/Queue";
import {
  channelsAt,
  designBot,
  startRunner,
  fakeThreads,
  listen,
  openChannel,
} from "./OpenBotChannels.testkit.ts";

const provider = (instanceId: string, status: ServerProvider["status"]) =>
  ({
    instanceId: ProviderInstanceId.make(instanceId),
    driver: ProviderDriverKind.make(instanceId),
    enabled: true,
    installed: true,
    version: "1.0.0",
    status,
    auth: { status: "authenticated" },
    checkedAt: "2026-12-11T00:00:00.000Z",
    models: [
      { slug: `${instanceId}-custom`, name: "Custom", isCustom: true, capabilities: null },
      { slug: `${instanceId}-small`, name: "Small", isCustom: false, capabilities: null },
      {
        slug: `${instanceId}-default`,
        name: "Default",
        isCustom: false,
        isDefault: true,
        capabilities: null,
      },
    ],
    slashCommands: [],
    skills: [],
  }) satisfies ServerProvider;

describe("OpenBotChannels", () => {
  it.effect(
    "local scripts switch only the enabled bot's model, effort and available accounts",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const root = yield* fs.makeTempDirectoryScoped();
        const first = provider("codex", "ready");
        const account = (id: string, status: ServerProvider["status"]): ServerProvider => ({
          ...provider(id, status),
          driver: first.driver,
          models: [
            {
              slug: "test-model",
              name: "Model",
              isCustom: false,
              capabilities: {
                optionDescriptors: [
                  {
                    id: "reasoningEffort",
                    label: "Reasoning",
                    type: "select",
                    options: [
                      { id: "medium", label: "Medium", isDefault: true },
                      { id: "high", label: "High" },
                    ],
                  },
                ],
              },
            },
          ],
        });
        yield* Effect.gen(function* () {
          const channels = yield* OpenBotChannels;
          const { bots, routineAutomation } = channels;
          const botId = designBot.id;
          bots.upsert(designBot);
          const other = { ...designBot, id: "second-bot", projectId: "second-project" };
          bots.upsert(other);
          const unchanged = bots.profile(other.id);
          yield* routineAutomation.change({ _tag: "configure", botId, enabled: true });
          const path = automationRoot(channels.database.userDataPath);
          const headers = {
            authorization: "Bearer " + (yield* fs.readFileString(path + "/token")),
          };
          const base = (yield* fs.readFileString(path + "/url")) + "/v1/agents/";
          const set = (body: object, id: string = botId) =>
            HttpClient.post(base + id + "/settings", {
              headers,
              body: HttpBody.text(JSON.stringify(body), "application/json"),
            });
          const update = {
            provider: "codex",
            model: "test-model",
            reasoningEffort: "high",
            providerAccountId: "second",
          };
          expect((yield* set(update, other.id)).status).toBe(403);
          expect((yield* set({ runtimeMode: "full-access" })).status).toBe(400);
          expect((yield* set({ ...update, providerAccountId: "disabled" })).status).toBe(409);
          expect((yield* set({ ...update, model: "missing" })).status).toBe(409);
          expect((yield* set({ ...update, reasoningEffort: "max" })).status).toBe(409);
          expect(bots.profile(botId)?.modelSelection?.model).toBe("claude-haiku-5-5");
          expect(yield* (yield* set(update)).json).toEqual({
            ...update,
            id: botId,
            name: designBot.name,
          });
          expect(bots.profile(botId)).toMatchObject({
            modelSelection: {
              instanceId: "second",
              model: "test-model",
              options: [{ id: "reasoningEffort", value: "high" }],
            },
            runtimeMode: "full-access",
          });
          expect(yield* (yield* set({ providerAccountId: null })).json).toMatchObject({
            providerAccountId: null,
            reasoningEffort: "high",
          });
          expect(bots.profile(botId)?.modelSelection?.instanceId).toBe("codex");
          expect(bots.profile(other.id)).toEqual(unchanged);
        }).pipe(
          Effect.provide(
            channelsAt(
              root,
              {
                projectSettingsOverrides: {
                  [ProjectId.make(designBot.projectId)]: {
                    defaultModelSelection: {
                      instanceId: ProviderInstanceId.make("claudeAgent"),
                      model: "claude-haiku-5-5",
                    },
                    defaultRuntimeMode: "full-access",
                    providerInstances: {
                      [ProviderInstanceId.make("second")]: { enabled: true },
                      [ProviderInstanceId.make("disabled")]: { enabled: true },
                    },
                  },
                },
              },
              [
                account("codex", "ready"),
                account("second", "ready"),
                account("disabled", "disabled"),
              ],
            ),
          ),
        );
      }).pipe(
        Effect.scoped,
        Effect.provide(Layer.merge(FetchHttpClient.layer, NodeServices.layer)),
      ),
  );

  it.effect("background summaries leave a generation slot free and cannot spend a user retry", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-" });
      const release = yield* Deferred.make<void>();
      yield* Effect.gen(function* () {
        const { service, bots, limits } = yield* OpenBotChannels;
        bots.upsert(designBot);
        const hooks = service.hooks;
        const agent = hooks.agents()[0]!;
        const generate = hooks.generate(agent, "Summarize", [], true);
        const first = yield* generate.pipe(Effect.forkScoped({ startImmediately: true }));
        expect(hooks.spareGeneration!()).toBe(true);
        const second = yield* generate.pipe(Effect.forkScoped({ startImmediately: true }));
        expect(hooks.spareGeneration!()).toBe(false);
        yield* Deferred.succeed(release, undefined);
        yield* Fiber.join(first);
        yield* Fiber.join(second);
        expect(hooks.spareGeneration!()).toBe(true);
        limits.limit(bots.profile(agent.id)!.modelSelection!, 60_000);
        hooks.retry!(agent.id);
        expect(yield* Effect.isFailure(generate)).toBe(true);
        expect(yield* hooks.generate(agent, "Route")).toBe("ok");
        expect(hooks.usageLimited!(agent.id)).toBe(true);
      }).pipe(
        Effect.provide(
          channelsAt(baseDir, undefined, [], {
            generateTranscriptionPostProcessing: () =>
              Deferred.await(release).pipe(Effect.as({ transcription: "ok" })),
          }),
        ),
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("profile generation validates the face and folder before creating anything", () =>
    Effect.gen(function* () {
      const baseDir = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped({
        prefix: "t3-openbot-profile-",
      });
      const input = {
        modelSelection: {
          instanceId: ProviderInstanceId.make("claudeAgent"),
          model: "claude-sonnet-5-5",
        },
        prompt: "Review design changes",
        sections: [{ id: "team", name: "Team" }],
      };
      let transcription =
        '{"name":"Dana","title":" Designer ","description":"Review every logo.","avatarSeed":"dana:designer","avatarHue":150,"sectionId":"team"}';
      yield* Effect.gen(function* () {
        const channels = yield* OpenBotChannels;
        const profile = yield* channels.generateProfile(input);
        expect(profile).toMatchObject({
          title: "Designer",
          avatarSeed: "dana:designer",
          sectionId: "team",
        });
        expect(yield* Effect.isFailure(channels.generateProfile({ ...input, sections: [] }))).toBe(
          true,
        );
        transcription = transcription.replace("dana:designer", "invalid seed");
        expect(yield* Effect.isFailure(channels.generateProfile(input))).toBe(true);
        expect(channels.bots.all()).toHaveLength(0);
      }).pipe(
        Effect.provide(
          channelsAt(baseDir, undefined, [], {
            generateTranscriptionPostProcessing: ({ prompt }) => {
              expect(prompt).toContain(input.prompt);
              return Effect.succeed({ transcription });
            },
          }),
        ),
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("starts, recovers, and lists bots", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-" });

        yield* Effect.gen(function* () {
          const { bots } = yield* OpenBotChannels;
          bots.upsert(designBot);
        }).pipe(Effect.scoped, Effect.provide(channelsAt(baseDir)));

        const listed = yield* Effect.gen(function* () {
          const { service, bots } = yield* OpenBotChannels;
          yield* service.recover();
          return { agents: service.hooks.agents(), bot: bots.get("bot-design") };
        }).pipe(Effect.scoped, Effect.provide(channelsAt(baseDir)));

        expect(listed.agents.map((agent) => [agent.id, agent.name, agent.title])).toEqual([
          ["bot-design", "Dana", "Designer"],
        ]);
        expect(listed.bot).toEqual(designBot);
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("a project's model override is the bot's model", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-" });

        const models = yield* Effect.gen(function* () {
          const { service, bots, events } = yield* OpenBotChannels;
          const settings = yield* ServerSettingsService;
          bots.upsert(designBot);
          const model = () =>
            service.hooks.agents().map((agent) => [agent.provider, agent.model] as const);
          const before = model();
          const changes = yield* PubSub.subscribe(events);
          yield* settings.updateSettings({
            projectSettingsOverrides: {
              [ProjectId.make(designBot.projectId)]: {
                defaultModelSelection: {
                  instanceId: ProviderInstanceId.make("codex"),
                  model: "gpt-6.1-sol",
                },
              },
            },
          });
          while ((yield* PubSub.take(changes)).type != "bots");
          return { before, after: model(), profile: bots.profile(designBot.id) };
        }).pipe(Effect.scoped, Effect.provide(channelsAt(baseDir)));

        expect(models.before).toEqual([["claude", "claude-haiku-5-5"]]);
        expect(models.after).toEqual([["codex", "gpt-6.1-sol"]]);
        expect(models.profile?.modelSelection?.model).toBe("gpt-6.1-sol");
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect.each(["fillFirst", "spread"] as const)(
    "routes through the %s account pool before switching models",
    (strategy) =>
      Effect.gen(function* () {
        const root = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
        const driver = ProviderDriverKind.make("claudeAgent");
        const account = (id: string, usedPercent: number): ServerProvider => ({
          ...provider(id, "ready"),
          driver,
          auth: { status: "authenticated", type: "pro" },
          models: [
            { slug: "claude-haiku-5-5", name: "Haiku", isCustom: false, capabilities: null },
          ],
          usageLimits: {
            checkedAt: "2026-12-11T00:00:00.000Z",
            windows: [
              {
                id: "session",
                kind: "session",
                label: "Session",
                usedPercent,
                windowDurationMins: 300,
              },
            ],
          },
        });
        const primary = account("claudeAgent", 90);
        const spare = account("second", 5);
        const excluded = account("excluded", 0);
        const key = {
          ...account("key", 0),
          auth: { status: "authenticated", type: "apiKey" },
        } satisfies ServerProvider;
        const other = { ...account("other", 0), driver: ProviderDriverKind.make("other") };
        const incompatible = { ...account("wrong-model", 0), models: [] };
        yield* Effect.gen(function* () {
          const threads = fakeThreads();
          const {
            channels: { bots, limits },
          } = yield* startRunner(threads);
          const { replyLanded } = yield* listen();
          yield* openChannel();
          const bot = bots.profile(designBot.id)!;
          const first = yield* Queue.take(threads.startedTurns);
          expect([...threads.turns.values()][0]?.modelSelection?.instanceId).toBe(spare.instanceId);
          threads.limit(first.turnId, "1970-01-01T00:01:00.000Z");
          const retry = yield* Queue.take(threads.startedTurns);
          expect([...threads.turns.values()][1]?.modelSelection).toEqual(bot.modelSelection);
          threads.finish(retry.turnId, "Continued on the other account.");
          yield* replyLanded;
          expect(
            limits.continueChat(bot.projectId, bot.modelSelection!, "1970-01-01T00:02:00.000Z"),
          ).toBeUndefined();
          expect(limits.take(bot)).toMatchObject({ _tag: "held" });
          expect(bots.profile(designBot.id)?.modelSelection?.instanceId).toBe(primary.instanceId);
        }).pipe(
          Effect.scoped,
          Effect.provide(
            channelsAt(
              root,
              {
                projectSettingsOverrides: {
                  [ProjectId.make(designBot.projectId)]: {
                    defaultModelSelection: {
                      instanceId: primary.instanceId,
                      model: "claude-haiku-5-5",
                    },
                    providerInstances: Object.fromEntries(
                      [spare, excluded, key, incompatible, other].map((item) => [
                        item.instanceId,
                        { enabled: true },
                      ]),
                    ),
                  },
                },
                openbotAccountPools: { [driver]: { strategy, leftOut: [excluded.instanceId] } },
              },
              [primary, excluded, key, incompatible, other, spare],
            ),
          ),
        );
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("a bot whose project names no model runs on the first ready provider's default", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-" });

        const resolved = yield* Effect.gen(function* () {
          const { service, bots } = yield* OpenBotChannels;
          bots.upsert(designBot);
          expect(service.hooks.provisionalAnswers!(designBot.id)).toBe(false);
          expect(bots.provisionalAnswers("pi")).toBe(true);
          expect(bots.provisionalAnswers("opencode")).toBe(true);
          return {
            profile: bots.profile(designBot.id)?.modelSelection,
            agents: service.hooks.agents().map((agent) => [agent.provider, agent.model]),
          };
        }).pipe(
          Effect.scoped,
          Effect.provide(
            channelsAt(
              baseDir,
              { projectSettingsOverrides: { [ProjectId.make(designBot.projectId)]: null } },
              [
                provider("codex", "error"),
                provider("claudeAgent", "ready"),
                provider("pi", "ready"),
                provider("opencode", "ready"),
              ],
            ),
          ),
        );

        expect(resolved.profile).toEqual({
          instanceId: ProviderInstanceId.make("claudeAgent"),
          model: "claudeAgent-default",
        });
        expect(resolved.agents).toEqual([["claude", "claudeAgent-default"]]);
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  );
});
