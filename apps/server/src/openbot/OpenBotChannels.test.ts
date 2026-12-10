import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { ProjectId, ProviderInstanceId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as PubSub from "effect/PubSub";

import { ServerSettingsService } from "../serverSettings.ts";
import { OpenBotChannels } from "./OpenBotChannels.ts";
import { channelsAt, designBot } from "./OpenBotChannels.testkit.ts";

describe("OpenBotChannels", () => {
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
});
