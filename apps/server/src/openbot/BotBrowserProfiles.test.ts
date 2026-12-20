import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { OpenBotDatabase } from "@t3tools/openbot-vendor";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as SecureRandom from "effect/crypto/SecureRandom";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import { makeBotBrowserProfiles } from "./BotBrowserProfiles.ts";

const depsAt = (baseDir: string) =>
  ServerSecretStore.layer.pipe(
    Layer.provideMerge(ServerConfig.layerTest(baseDir, baseDir)),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, SecureRandom.layerWebCrypto)),
  );

describe("BotBrowserProfiles", () => {
  it.effect(
    "manages profiles, encrypted proxies, agent assignments, and resets bindings on delete",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const baseDir = yield* fs.makeTempDirectoryScoped({
            prefix: "t3-openbot-browser-profiles-",
          });
          const database = yield* Effect.acquireRelease(
            Effect.sync(() => new OpenBotDatabase(baseDir)),
            (opened) => Effect.sync(() => opened.close()),
          );
          yield* database.initialize();

          let changes = 0;
          yield* Effect.gen(function* () {
            const service = yield* makeBotBrowserProfiles(database, () => {
              changes += 1;
            });

            // Create a profile and assign it to an agent.
            const created = yield* service.action({
              _tag: "createProfile",
              name: "Work Chrome",
              hue: 204,
            });
            expect(created._tag).toBe("profile");
            if (created._tag !== "profile") return;
            expect(created.profile.name).toBe("Work Chrome");
            expect(created.profile.partition).toContain(created.profile.id);

            const assigned = yield* service.action({
              _tag: "setAgentProfile",
              agentId: "bot-ops",
              profile: { kind: "profile", profileId: created.profile.id },
            });
            expect(assigned._tag).toBe("snapshot");
            expect(service.snapshot().agentProfiles["bot-ops"]).toEqual({
              kind: "profile",
              profileId: created.profile.id,
            });

            // Save an authenticated proxy and attach it to the profile.
            const savedProxy = yield* service.action({
              _tag: "saveProxy",
              address: "socks5://alice:super-secret@proxy.example.test:1080",
            });
            expect(savedProxy._tag).toBe("proxy");
            if (savedProxy._tag !== "proxy") return;
            expect(savedProxy.proxy.kind).toBe("address");
            if (savedProxy.proxy.kind === "address") {
              expect(savedProxy.proxy.hasPassword).toBe(true);
            }
            // Password must never leak in the public snapshot/summary.
            expect(JSON.stringify(service.snapshot())).not.toContain("super-secret");

            yield* service.action({
              _tag: "assignProfileProxy",
              profileId: created.profile.id,
              proxyId: savedProxy.proxy.id,
            });
            expect(service.snapshot().profiles[0]?.proxyId).toBe(savedProxy.proxy.id);
            expect(service.findProfileByNameOrId("work chrome")?.id).toBe(created.profile.id);
            expect(service.findProfileByNameOrId(created.profile.id)?.name).toBe("Work Chrome");
            expect(service.resolveForAgent("bot-ops")).toMatchObject({
              kind: "profile",
              profileId: created.profile.id,
              profileName: "Work Chrome",
              proxy: {
                kind: "address",
                scheme: "socks5",
                host: "proxy.example.test",
                port: 1080,
              },
            });
            expect(service.resolveForAgent("bot-unbound")).toMatchObject({
              kind: "shared",
              profileId: null,
            });

            // Deleting the proxy clears the profile's proxyId.
            yield* service.action({ _tag: "deleteProxy", proxyId: savedProxy.proxy.id });
            expect(service.snapshot().proxies).toHaveLength(0);
            expect(service.snapshot().profiles[0]?.proxyId).toBeNull();

            // Deleting the profile resets agents bound to it back to shared.
            yield* service.action({ _tag: "deleteProfile", profileId: created.profile.id });
            expect(service.snapshot().profiles).toHaveLength(0);
            expect(service.snapshot().agentProfiles["bot-ops"]).toEqual({ kind: "shared" });
            expect(changes).toBeGreaterThan(0);

            yield* service.releaseAllRelays();
          }).pipe(Effect.provide(depsAt(baseDir)));
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );
});
