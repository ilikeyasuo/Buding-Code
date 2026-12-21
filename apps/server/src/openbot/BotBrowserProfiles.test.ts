import * as NodeEvents from "node:events";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { OpenBotDatabase } from "@t3tools/openbot-vendor";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as SecureRandom from "effect/crypto/SecureRandom";
import type { BrowserContext } from "playwright-core";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import { ServerBrowserContexts } from "../preview/ServerBrowserContexts.ts";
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

  it.effect(
    "supports HTTP, HTTPS, and SOCKS5 proxies and wires them into ServerBrowserContexts Playwright launch",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const baseDir = yield* fs.makeTempDirectoryScoped({
            prefix: "t3-openbot-browser-proxy-pw-",
          });
          const database = yield* Effect.acquireRelease(
            Effect.sync(() => new OpenBotDatabase(baseDir)),
            (opened) => Effect.sync(() => opened.close()),
          );
          yield* database.initialize();

          yield* Effect.gen(function* () {
            const service = yield* makeBotBrowserProfiles(database, () => {});
            const created = yield* service.action({
              _tag: "createProfile",
              name: "Proxy Profile",
              hue: 120,
            });
            expect(created._tag).toBe("profile");
            if (created._tag !== "profile") return;
            const profileId = created.profile.id;

            // 1. Authenticated HTTP proxy -> direct Playwright proxy config & relay support
            const httpProxy = yield* service.action({
              _tag: "saveProxy",
              address: "http://user1:pass1@http-proxy.example.test:8080",
            });
            if (httpProxy._tag !== "proxy") return;
            yield* service.action({
              _tag: "assignProfileProxy",
              profileId,
              proxyId: httpProxy.proxy.id,
            });
            const pwHttp = yield* service.resolvePlaywrightProxy(profileId);
            expect(pwHttp?.proxy).toEqual({
              server: "http://http-proxy.example.test:8080",
              username: "user1",
              password: "pass1",
            });
            const httpRelay = yield* service.openRelayForProfile(profileId);
            expect(httpRelay).not.toBeNull();
            expect(httpRelay?.host).toBe("127.0.0.1");
            yield* service.releaseRelay(profileId);

            // 2. HTTPS proxy -> direct Playwright proxy config & relay support
            const httpsProxy = yield* service.action({
              _tag: "saveProxy",
              address: "https://user2:pass2@https-proxy.example.test:8443",
            });
            if (httpsProxy._tag !== "proxy") return;
            yield* service.action({
              _tag: "assignProfileProxy",
              profileId,
              proxyId: httpsProxy.proxy.id,
            });
            const pwHttps = yield* service.resolvePlaywrightProxy(profileId);
            expect(pwHttps?.proxy).toEqual({
              server: "https://https-proxy.example.test:8443",
              username: "user2",
              password: "pass2",
            });

            // 3. Authenticated SOCKS5 proxy -> local HTTP relay wired into Playwright launchPersistentContext
            const socksProxy = yield* service.action({
              _tag: "saveProxy",
              address: "socks5://alice:s3cr3t@socks.example.test:1080",
            });
            if (socksProxy._tag !== "proxy") return;
            yield* service.action({
              _tag: "assignProfileProxy",
              profileId,
              proxyId: socksProxy.proxy.id,
            });

            const launchCalls: Array<{
              readonly dir: string;
              readonly proxy: unknown;
            }> = [];
            const makeMockContext = () => {
              const events = new NodeEvents.EventEmitter();
              let closed = false;
              return {
                on: (event: string, listener: () => void) => events.on(event, listener),
                pages: () => [],
                close: async () => {
                  if (!closed) {
                    closed = true;
                    events.emit("close");
                  }
                },
              };
            };

            const pool = new ServerBrowserContexts({
              profilesDir: `${baseDir}/profiles`,
              executable: async () => "/fake/chromium",
              env: {},
              chrome: { version: "136.0.0.0", platform: "darwin" },
              browserType: {
                launch: async () => {
                  throw new Error("unexpected shared launch");
                },
                launchPersistentContext: async (dir, opts) => {
                  launchCalls.push({ dir, proxy: opts?.proxy });
                  return makeMockContext() as unknown as BrowserContext;
                },
              },
              fs: {
                mkdir: async () => undefined,
                rm: async () => undefined,
              },
            });

            const ctx1 = yield* Effect.promise(() => pool.contextFor(profileId));
            expect(launchCalls).toHaveLength(1);
            expect(launchCalls[0]?.proxy).toMatchObject({
              server: expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+$/u),
              username: "openbot",
              password: expect.any(String),
            });

            // Re-assigning the profile to the HTTP proxy invalidates the stale context and relaunches with HTTP proxy
            yield* service.action({
              _tag: "assignProfileProxy",
              profileId,
              proxyId: httpProxy.proxy.id,
            });
            const ctx2 = yield* Effect.promise(() => pool.contextFor(profileId));
            expect(ctx2).not.toBe(ctx1);
            expect(launchCalls).toHaveLength(2);
            expect(launchCalls[1]?.proxy).toEqual({
              server: "http://http-proxy.example.test:8080",
              username: "user1",
              password: "pass1",
            });

            yield* Effect.promise(() => pool.close());
            yield* service.releaseAllRelays();
          }).pipe(Effect.provide(depsAt(baseDir)));
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );
});
