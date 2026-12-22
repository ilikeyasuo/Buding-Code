import * as NodeEvents from "node:events";
import * as NodeNet from "node:net";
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
import {
  BrowserEgressHost,
  isPublicAddress,
  makeBotBrowserProfiles,
  type BotBrowserProfileClearTarget,
  type BrowserEgressBridge,
  type BrowserEgressFrame,
} from "./BotBrowserProfiles.ts";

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

  it.effect(
    "routes computer proxies through BrowserEgressHost relay with SSRF guard, enriched views, and failure tracking",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          expect(isPublicAddress("127.0.0.1")).toBe(false);
          expect(isPublicAddress("10.0.0.5")).toBe(false);
          expect(isPublicAddress("169.254.169.254")).toBe(false);
          expect(isPublicAddress("192.168.1.1")).toBe(false);
          expect(isPublicAddress("::1")).toBe(false);
          expect(isPublicAddress("::ffff:127.0.0.1")).toBe(false);
          expect(isPublicAddress("fe80::1")).toBe(false);
          expect(isPublicAddress("93.184.216.34")).toBe(true);
          expect(isPublicAddress("2606:2800:220:1:248:1893:25c8:1946")).toBe(true);

          const fs = yield* FileSystem.FileSystem;
          const baseDir = yield* fs.makeTempDirectoryScoped({
            prefix: "t3-openbot-browser-egress-",
          });
          const database = yield* Effect.acquireRelease(
            Effect.sync(() => new OpenBotDatabase(baseDir)),
            (opened) => Effect.sync(() => opened.close()),
          );
          yield* database.initialize();

          const emitter = new NodeEvents.EventEmitter();
          const sentFrames: Array<{ readonly peerId: string; readonly frame: BrowserEgressFrame }> =
            [];
          const bridge: BrowserEgressBridge = {
            openEgress: () => Effect.void,
            closeEgress: () => Effect.void,
            sendEgress: (peerId, frame) =>
              Effect.sync(() => {
                sentFrames.push({ peerId, frame });
              }),
            on: (event: string, listener: (...args: never[]) => void) => {
              emitter.on(event, listener as (...args: unknown[]) => void);
            },
            off: (event: string, listener: (...args: never[]) => void) => {
              emitter.off(event, listener as (...args: unknown[]) => void);
            },
          };
          const egressHost = new BrowserEgressHost(bridge);
          yield* Effect.addFinalizer(() => Effect.sync(() => egressHost.dispose()));

          yield* Effect.gen(function* () {
            const service = yield* makeBotBrowserProfiles(database, () => {}, {
              egressHost,
              memberName: (id) => (id === "member-alice" ? "Alice's Mac" : null),
            });

            const profileRes = yield* service.action({
              _tag: "createProfile",
              name: "Alice Remote",
            });
            if (profileRes._tag !== "profile") return;
            const profileId = profileRes.profile.id;

            const compRes = yield* service.action({
              _tag: "ensureComputerProxy",
              memberId: "member-alice",
            });
            expect(compRes._tag).toBe("proxy");
            if (compRes._tag !== "proxy" || compRes.proxy.kind !== "computer") return;
            expect(compRes.proxy).toMatchObject({
              kind: "computer",
              memberId: "member-alice",
              name: "Alice's Mac",
              online: false,
              mine: true,
              profileIds: [],
              failure: null,
            });

            yield* service.action({
              _tag: "assignProfileProxy",
              profileId,
              proxyId: compRes.proxy.id,
            });

            // Computer proxy MUST resolve to a local HTTP relay (never null / silent direct fallback).
            const pwProxy = yield* service.resolvePlaywrightProxy(profileId);
            expect(pwProxy).not.toBeNull();
            expect(pwProxy?.proxy.server).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/u);
            const relay = yield* service.openRelayForProfile(profileId);
            expect(relay).not.toBeNull();
            if (!relay) return;

            // Send a CONNECT to a loopback IP through the relay -> SSRF guard refuses with "address"!
            const authHeader = Buffer.from(`${relay.username}:${relay.password}`).toString(
              "base64",
            );
            const responseHead = yield* Effect.promise(
              () =>
                new Promise<string>((resolve, reject) => {
                  const socket = NodeNet.connect({ host: relay.host, port: relay.port });
                  let buf = "";
                  socket.on("data", (chunk) => {
                    buf += chunk.toString("latin1");
                    if (buf.includes("\r\n\r\n")) {
                      socket.destroy();
                      resolve(buf);
                    }
                  });
                  socket.on("error", reject);
                  socket.on("connect", () => {
                    socket.write(
                      `CONNECT 127.0.0.1:8080 HTTP/1.1\r\nHost: 127.0.0.1:8080\r\nProxy-Authorization: Basic ${authHeader}\r\n\r\n`,
                    );
                  });
                }),
            );
            expect(responseHead).toContain("502 Bad Gateway");
            expect(relay.exitFailure()).toBe("address");
            expect(service.proxyFailure(compRes.proxy.id)).toBe("address");

            // When Alice's computer connects over the egress bridge, online becomes true and failures clear.
            egressHost.peerMemberChanged("peer-1", "member-alice");
            emitter.emit("egressOpen", "peer-1");
            expect(egressHost.online("member-alice")).toBe(true);
            expect(service.proxyFailure(compRes.proxy.id)).toBeNull();
            const aliceSnap = service.snapshot("member-alice");
            const aliceProxy = aliceSnap.proxies.find((p) => p.id === compRes.proxy.id);
            expect(aliceProxy).toMatchObject({
              kind: "computer",
              online: true,
              mine: true,
              name: "Alice's Mac",
              profileIds: [profileId],
              failure: null,
            });
            const bobSnap = service.snapshot("member-bob");
            expect(bobSnap.proxies.find((p) => p.id === compRes.proxy.id)).toMatchObject({
              mine: false,
            });

            yield* service.releaseAllRelays();
          }).pipe(Effect.provide(depsAt(baseDir)));
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "enforces clearProfileData callbacks, deleteProxy optimistic profileIds, previousAddress, password clearing, separate proxy limits, viewer projection, and batch setAgentProfiles",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const baseDir = yield* fs.makeTempDirectoryScoped({
            prefix: "t3-openbot-browser-rules-",
          });
          const database = yield* Effect.acquireRelease(
            Effect.sync(() => new OpenBotDatabase(baseDir)),
            (opened) => Effect.sync(() => opened.close()),
          );
          yield* database.initialize();

          const closedTargets: BotBrowserProfileClearTarget[] = [];
          const clearedTargets: BotBrowserProfileClearTarget[] = [];
          const knownAgents = new Set(["agent-1", "agent-2"]);

          yield* Effect.gen(function* () {
            const service = yield* makeBotBrowserProfiles(database, () => {}, {
              agentExists: (id) => knownAgents.has(id),
              listTabProfiles: () => [{ tabId: "tab-1", name: "Work", hue: 204 }],
              onCloseProfileTabs: (target) =>
                Effect.sync(() => {
                  closedTargets.push(target);
                }),
              onClearProfileData: (target) =>
                Effect.sync(() => {
                  clearedTargets.push(target);
                }),
            });

            const p1Res = yield* service.action({ _tag: "createProfile", name: "Work", hue: 204 });
            if (p1Res._tag !== "profile") return;
            const p1 = p1Res.profile.id;

            // Unknown agent rejected in setAgentProfile
            const badAgent = yield* service
              .action({
                _tag: "setAgentProfile",
                agentId: "agent-unknown",
                profile: { kind: "agent" },
              })
              .pipe(Effect.flip);
            expect(badAgent.reason).toBe("not-found");

            // clearProfileData works for both profileId and agentId and invokes hooks
            yield* service.action({ _tag: "clearProfileData", profileId: p1 });
            yield* service.action({ _tag: "clear", agentId: "agent-1" });
            expect(closedTargets).toEqual([
              { kind: "profile", profileId: p1 },
              { kind: "agent", agentId: "agent-1" },
            ]);
            expect(clearedTargets).toEqual([
              { kind: "profile", profileId: p1 },
              { kind: "agent", agentId: "agent-1" },
            ]);

            // Save authenticated proxy
            const saved = yield* service.action({
              _tag: "saveProxy",
              address: "http://alice:topsecret@proxy.example.test:8080",
            });
            if (saved._tag !== "proxy" || saved.proxy.kind !== "address") return;
            const proxyId = saved.proxy.id;
            const originalAddress = saved.proxy.address;

            yield* service.action({ _tag: "assignProfileProxy", profileId: p1, proxyId });

            // Editing without previousAddress is refused
            const missingPrev = yield* service
              .action({
                _tag: "saveProxy",
                proxyId,
                address: "http://alice@proxy.example.test:8080",
                keepPassword: true,
              })
              .pipe(Effect.flip);
            expect(missingPrev.reason).toBe("refused");

            // Keeping username + keepPassword preserves stored password
            const kept = yield* service.action({
              _tag: "saveProxy",
              proxyId,
              previousAddress: originalAddress,
              address: "http://alice@proxy.example.test:8081",
              keepPassword: true,
            });
            expect(kept._tag).toBe("proxy");
            if (kept._tag !== "proxy" || kept.proxy.kind !== "address") return;
            expect(kept.proxy.hasPassword).toBe(true);
            expect(service.connectionForProfile(p1)).toMatchObject({ password: "topsecret" });

            // Clearing username with keepPassword: true MUST clear stale password!
            const clearedUser = yield* service.action({
              _tag: "saveProxy",
              proxyId,
              previousAddress: kept.proxy.address,
              address: "http://proxy.example.test:8081",
              keepPassword: true,
            });
            expect(clearedUser._tag).toBe("proxy");
            if (clearedUser._tag !== "proxy" || clearedUser.proxy.kind !== "address") return;
            expect(clearedUser.proxy.username).toBeNull();
            expect(clearedUser.proxy.hasPassword).toBe(false);
            expect(service.connectionForProfile(p1)).toMatchObject({
              username: null,
              password: null,
            });

            // deleteProxy optimistic profileIds check rejects stale list, accepts exact list
            const staleDelete = yield* service
              .action({ _tag: "deleteProxy", proxyId, profileIds: [] })
              .pipe(Effect.flip);
            expect(staleDelete.reason).toBe("refused");
            yield* service.action({ _tag: "deleteProxy", proxyId, profileIds: [p1] });
            expect(service.snapshot().proxies).toHaveLength(0);

            // Separate address-proxy and computer-proxy limits (50 each)
            for (let i = 0; i < 50; i += 1) {
              yield* service.action({
                _tag: "saveProxy",
                address: `http://p${i}.example.test:8080`,
              });
            }
            const addr51 = yield* service
              .action({ _tag: "saveProxy", address: "http://p50.example.test:8080" })
              .pipe(Effect.flip);
            expect(addr51.reason).toBe("refused");
            // Computer proxies still have their own separate budget of 50!
            const comp1 = yield* service.action({
              _tag: "ensureComputerProxy",
              memberId: "comp-0",
            });
            expect(comp1._tag).toBe("proxy");
            for (let i = 1; i < 50; i += 1) {
              yield* service.action({ _tag: "ensureComputerProxy", memberId: `comp-${i}` });
            }
            const comp51 = yield* service
              .action({ _tag: "ensureComputerProxy", memberId: "comp-50" })
              .pipe(Effect.flip);
            expect(comp51.reason).toBe("refused");

            // Non-admin projection returns ONLY tabProfiles badges, no admin profiles/proxies
            const memberView = service.snapshotForViewer({ id: "comp-0", admin: false });
            expect(memberView.profiles).toEqual([]);
            expect(memberView.proxies).toEqual([]);
            expect(memberView.assignments).toEqual({});
            expect(memberView.agentProfiles).toEqual({});
            expect(memberView.tabProfiles).toEqual([{ tabId: "tab-1", name: "Work", hue: 204 }]);

            // Batch setAgentProfiles with unchanged fast-path + approval gate
            let approvalCalls = 0;
            const unchangedShared = yield* service.setAgentProfiles({
              agentIds: ["agent-1", "agent-2"],
              profile: "shared",
              approve: () => {
                approvalCalls += 1;
                return Effect.succeed("accept");
              },
            });
            expect(unchangedShared.status).toBe("unchanged");
            expect(approvalCalls).toBe(0);

            const movedNamed = yield* service.setAgentProfiles({
              agentIds: ["agent-1", "agent-2"],
              profile: "named",
              name: "Research",
              approve: () => {
                approvalCalls += 1;
                return Effect.succeed("accept");
              },
            });
            expect(movedNamed.status).toBe("changed");
            if (movedNamed.status === "changed") {
              expect(movedNamed.created).toBe(true);
              expect(movedNamed.moved).toBe(2);
              expect(movedNamed.profileName).toBe("Research");
            }
            expect(approvalCalls).toBe(1);

            const unchangedNamed = yield* service.setAgentProfiles({
              agentIds: ["agent-1"],
              profile: "named",
              name: "research",
              approve: () => {
                approvalCalls += 1;
                return Effect.succeed("accept");
              },
            });
            expect(unchangedNamed.status).toBe("unchanged");
            expect(approvalCalls).toBe(1);
          }).pipe(Effect.provide(depsAt(baseDir)));
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );
});
