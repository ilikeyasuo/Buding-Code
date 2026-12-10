import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";

import * as ServerConfig from "../config.ts";
import { TextGeneration } from "../textGeneration/TextGeneration.ts";
import { OpenBotChannels, layer } from "./OpenBotChannels.ts";

const layerAt = (baseDir: string) =>
  layer.pipe(
    Layer.provide(Layer.mock(TextGeneration)({})),
    Layer.provide(ServerConfig.layerTest(process.cwd(), baseDir)),
    Layer.provide(NodeServices.layer),
  );

const designBot = {
  id: "bot-design",
  name: "Dana",
  title: "Designer",
  avatar: null,
  providerInstanceId: "claudeAgent",
  model: "claude-haiku-5-5",
  options: null,
  projectId: "project-dana",
  runtimeMode: "full-access",
} as const;

describe("OpenBotChannels", () => {
  it.effect("starts, recovers, and lists bots", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-" });

        yield* Effect.gen(function* () {
          const { bots } = yield* OpenBotChannels;
          bots.upsert(designBot);
        }).pipe(Effect.provide(layerAt(baseDir)));

        const listed = yield* Effect.gen(function* () {
          const { service, bots } = yield* OpenBotChannels;
          yield* service.recover();
          return { agents: service.hooks.agents(), bot: bots.get("bot-design") };
        }).pipe(Effect.provide(layerAt(baseDir)));

        expect(listed.agents.map((agent) => [agent.id, agent.name, agent.title])).toEqual([
          ["bot-design", "Dana", "Designer"],
        ]);
        expect(listed.bot).toEqual(designBot);
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  );
});
