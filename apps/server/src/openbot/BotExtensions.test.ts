import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Deferred from "effect/Deferred";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import { ServerConfig } from "../config.ts";
import { makeBotExtensions } from "./BotExtensions.ts";

const makeTestLayer = (prefix: string) => {
  const infraLayer = Layer.mergeAll(NodeServices.layer, SecureRandom.layerWebCrypto);
  const configLayer = ServerConfig.layerTest(process.cwd(), { prefix }).pipe(
    Layer.provideMerge(infraLayer),
  );
  return ServerSecretStore.layer.pipe(Layer.provideMerge(configLayer));
};

const jsonResponse = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

describe("OpenBot Extensions Platform", () => {
  it.effect("installs, toggles, persists, merges relay catalog, and uninstalls plugins", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-ext-plugins-" });

        const ext = yield* makeBotExtensions(baseDir, () => {});
        expect(ext.snapshot().plugins).toEqual([]);

        const installed = yield* ext.installPlugin({
          slug: "slack-digest",
          name: "Slack Digest",
          description: "Daily channel digests.",
          category: "communication",
          version: "0.3.0",
          manifestJson: '{"entry":"index.js"}',
        });
        expect(installed.slug).toBe("slack-digest");
        expect(installed.enabled).toBe(true);

        const disabled = yield* ext.action({
          _tag: "setPluginEnabled",
          id: installed.id,
          enabled: false,
        });
        expect(disabled._tag).toBe("snapshot");
        if (disabled._tag === "snapshot") {
          expect(disabled.snapshot.plugins[0]?.enabled).toBe(false);
        }

        const catalog = yield* ext.action({ _tag: "listCatalog" });
        expect(catalog._tag).toBe("catalog");
        if (catalog._tag === "catalog") {
          expect(catalog.relayConnected).toBe(true);
          const slugs = catalog.plugins.map((plugin) => plugin.slug);
          expect(slugs).toContain("slack-digest");
          expect(slugs).toContain("linear-sync");
          expect(catalog.plugins.find((p) => p.slug === "linear-sync")?.installed).toBe(false);
        }

        // Reload from disk and verify disabled state persisted
        const reloaded = yield* makeBotExtensions(baseDir, () => {});
        expect(reloaded.snapshot().plugins).toHaveLength(1);
        expect(reloaded.snapshot().plugins[0]?.id).toBe(installed.id);
        expect(reloaded.snapshot().plugins[0]?.enabled).toBe(false);

        // Re-enable and uninstall
        yield* reloaded.action({
          _tag: "setPluginEnabled",
          id: installed.id,
          enabled: true,
        });
        expect(reloaded.snapshot().plugins[0]?.enabled).toBe(true);

        yield* reloaded.action({ _tag: "uninstallPlugin", id: installed.id });
        expect(reloaded.snapshot().plugins).toEqual([]);

        const reloadedAfterRemove = yield* makeBotExtensions(baseDir, () => {});
        expect(reloadedAfterRemove.snapshot().plugins).toEqual([]);
      }).pipe(
        Effect.provideService(HostProcess.Environment, {
          ...process.env,
          T3CODE_RELAY_URL: "https://relay.example.test",
        }),
        Effect.provideService(FetchHttpClient.Fetch, async (input) => {
          const url =
            typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
          if (url.startsWith("https://relay.example.test/v1/plugins")) {
            return jsonResponse({
              plugins: [
                {
                  id: "relay-linear-sync",
                  slug: "linear-sync",
                  name: "Linear Sync",
                  description: "Sync Linear issues with OpenBot.",
                  category: "productivity",
                  version: "1.2.0",
                },
              ],
            });
          }
          return jsonResponse({ error: "not found" }, 404);
        }),
      ),
    ).pipe(Effect.provide(makeTestLayer("t3-ext-plugins-"))),
  );

  it.effect(
    "publishes hosted sites, serves index.html via readSiteFile, and strictly rejects path traversal",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-ext-sites-" });

          const ext = yield* makeBotExtensions(baseDir, () => {});

          const published = yield* ext.action({
            _tag: "publishSite",
            slug: "status-page",
            title: "Bot Status",
            description: "Live bot status page",
            visibility: "public",
            files: [
              { path: "index.html", content: "<!doctype html><h1>Healthy</h1>" },
              { path: "assets/app.js", content: "console.log('ready');" },
            ],
          });
          expect(published._tag).toBe("sitePublished");
          if (published._tag === "sitePublished") {
            expect(published.site.slug).toBe("status-page");
            expect(published.site.url).toBe("/api/openbot/sites/status-page");
            expect(published.site.fileCount).toBe(2);
            expect(published.site.remoteSynced).toBe(false);
          }

          const indexFile = yield* ext.readSiteFile("status-page", "index.html");
          expect(indexFile.contentType).toBe("text/html; charset=utf-8");
          expect(new TextDecoder().decode(indexFile.bytes)).toContain("<h1>Healthy</h1>");

          const defaultIndex = yield* ext.readSiteFile("status-page");
          expect(defaultIndex.path).toBe("index.html");

          const nestedJs = yield* ext.readSiteFile("status-page", "assets/app.js");
          expect(nestedJs.contentType).toBe("application/javascript; charset=utf-8");
          expect(new TextDecoder().decode(nestedJs.bytes)).toContain("ready");

          // Strict path traversal rejections on readSiteFile
          const dotDotRead = yield* ext
            .readSiteFile("status-page", "../sites.json")
            .pipe(Effect.exit);
          expect(dotDotRead._tag).toBe("Failure");

          const nestedDotDotRead = yield* ext
            .readSiteFile("status-page", "assets/../../plugins.json")
            .pipe(Effect.exit);
          expect(nestedDotDotRead._tag).toBe("Failure");

          const absRead = yield* ext.readSiteFile("status-page", "/etc/passwd").pipe(Effect.exit);
          expect(absRead._tag).toBe("Failure");

          const backslashRead = yield* ext
            .readSiteFile("status-page", "..\\sites.json")
            .pipe(Effect.exit);
          expect(backslashRead._tag).toBe("Failure");

          // Strict path traversal rejection on publishSite
          const traversalPublish = yield* ext
            .publishSite({
              slug: "evil-site",
              title: "Evil",
              files: [{ path: "../../escape.txt", content: "nope" }],
            })
            .pipe(Effect.exit);
          expect(traversalPublish._tag).toBe("Failure");
          expect(ext.snapshot().sites.some((s) => s.slug === "evil-site")).toBe(false);

          // Delete site removes files and metadata
          yield* ext.action({ _tag: "deleteSite", slug: "status-page" });
          expect(ext.snapshot().sites).toEqual([]);
          const afterDelete = yield* ext
            .readSiteFile("status-page", "index.html")
            .pipe(Effect.exit);
          expect(afterDelete._tag).toBe("Failure");
        }).pipe(
          Effect.provideService(HostProcess.Environment, {
            ...process.env,
            T3CODE_RELAY_URL: "",
          }),
        ),
      ).pipe(Effect.provide(makeTestLayer("t3-ext-sites-"))),
  );

  it.effect(
    "configures NEAR Wallet with secret-stored private key, fetches RPC balance, and handles sign request approval and rejection without leaking key",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-ext-near-" });
          const secretPrivateKey = "ed25519:super-secret-private-key-material-never-expose";

          const ext = yield* makeBotExtensions(baseDir, () => {});
          expect(ext.snapshot().nearWallet.connected).toBe(false);

          // Must refuse sign request while disconnected
          const blockedReq = yield* ext
            .requestNearSign({
              kind: "signMessage",
              message: "hello",
              reason: "Verify ownership",
            })
            .pipe(Effect.exit);
          expect(blockedReq._tag).toBe("Failure");

          const configured = yield* ext.action({
            _tag: "configureNearWallet",
            network: "testnet",
            accountId: "openbot.testnet",
            publicKey: "ed25519:PublicKeyExample123",
            privateKey: secretPrivateKey,
          });
          expect(configured._tag).toBe("snapshot");
          if (configured._tag === "snapshot") {
            expect(configured.snapshot.nearWallet.connected).toBe(true);
            expect(configured.snapshot.nearWallet.accountId).toBe("openbot.testnet");
            expect(configured.snapshot.nearWallet.balanceNear).toBe("12.5");
            expect(configured.snapshot.nearWallet.hasPrivateKey).toBe(true);
          }

          // Verify private key is NEVER present in snapshot or on-disk near-wallet.json
          const snapshotJson = JSON.stringify(ext.snapshot());
          expect(snapshotJson).not.toContain(secretPrivateKey);
          const diskJson = yield* fs.readFileString(
            path.join(baseDir, "openbot-extensions", "near-wallet.json"),
          );
          expect(diskJson).not.toContain(secretPrivateKey);

          // Request transfer and approve
          const transferReq = yield* ext.requestNearSign({
            kind: "transfer",
            receiverId: "bob.testnet",
            amountNear: "1.25",
            reason: "Pay for API credits",
          });
          expect(transferReq.status).toBe("pending");

          const approved = yield* ext.action({
            _tag: "respondNearSignRequest",
            requestId: transferReq.id,
            approved: true,
          });
          expect(approved._tag).toBe("nearSigned");
          if (approved._tag === "nearSigned") {
            expect(approved.request.status).toBe("approved");
            expect(approved.signature).toMatch(/^ed25519:[0-9a-f]{64}$/);
            expect(approved.signature).not.toContain(secretPrivateKey);
          }

          // Request function call and reject
          const callReq = yield* ext.requestNearSign({
            kind: "functionCall",
            receiverId: "contract.testnet",
            methodName: "mint",
            argsJson: '{"qty":1}',
            reason: "Mint badge",
          });
          const rejected = yield* ext.action({
            _tag: "respondNearSignRequest",
            requestId: callReq.id,
            approved: false,
          });
          expect(rejected._tag).toBe("nearSigned");
          if (rejected._tag === "nearSigned") {
            expect(rejected.request.status).toBe("rejected");
            expect(rejected.signature).toBeNull();
          }

          // Disconnect clears wallet state and secret key
          yield* ext.action({ _tag: "disconnectNearWallet" });
          expect(ext.snapshot().nearWallet.connected).toBe(false);
          expect(ext.snapshot().nearWallet.hasPrivateKey).toBe(false);
          expect(ext.snapshot().nearWallet.pendingRequests).toEqual([]);
        }).pipe(
          Effect.provideService(FetchHttpClient.Fetch, async (input) => {
            const url =
              typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
            if (url === "https://rpc.testnet.near.org") {
              // 12.5 NEAR in yoctoNEAR = 12_500_000_000_000_000_000_000_000
              return jsonResponse({
                jsonrpc: "2.0",
                id: "t3-openbot",
                result: { amount: "12500000000000000000000000" },
              });
            }
            return jsonResponse({ error: "unexpected" }, 500);
          }),
        ),
      ).pipe(Effect.provide(makeTestLayer("t3-ext-near-"))),
  );

  it.effect(
    "configures Remote Desktop, transitions running/stopped states, and persists paired clients",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-ext-rd-" });

          const ext = yield* makeBotExtensions(baseDir, () => {});
          expect(ext.snapshot().remoteDesktop.enabled).toBe(false);
          expect(ext.snapshot().remoteDesktop.running).toBe(false);

          // Pairing while disabled must fail
          const blockedPair = yield* ext
            .action({ _tag: "pairRemoteDesktop", pin: "1234", clientName: "iPad" })
            .pipe(Effect.exit);
          expect(blockedPair._tag).toBe("Failure");

          // Configure screen-gateway and start
          yield* ext.action({
            _tag: "configureRemoteDesktop",
            enabled: true,
            provider: "screen-gateway",
            port: 48000,
            fps: 30,
            bitrateKbps: 8000,
          });
          const started = yield* ext.action({ _tag: "startRemoteDesktop" });
          expect(started._tag).toBe("snapshot");
          if (started._tag === "snapshot") {
            expect(started.snapshot.remoteDesktop.running).toBe(true);
            expect(started.snapshot.remoteDesktop.port).toBe(48000);
            expect(started.snapshot.remoteDesktop.fps).toBe(30);
          }

          const paired = yield* ext.action({
            _tag: "pairRemoteDesktop",
            pin: "4821",
            clientName: "MacBook Pro",
          });
          expect(paired._tag).toBe("snapshot");
          if (paired._tag === "snapshot") {
            expect(paired.snapshot.remoteDesktop.pairedClients).toHaveLength(1);
            expect(paired.snapshot.remoteDesktop.pairedClients[0]?.name).toBe("MacBook Pro");
          }

          const stopped = yield* ext.action({ _tag: "stopRemoteDesktop" });
          expect(stopped._tag).toBe("snapshot");
          if (stopped._tag === "snapshot") {
            expect(stopped.snapshot.remoteDesktop.running).toBe(false);
          }

          // Reload verifies config & paired clients persist
          const reloaded = yield* makeBotExtensions(baseDir, () => {});
          expect(reloaded.snapshot().remoteDesktop.port).toBe(48000);
          expect(reloaded.snapshot().remoteDesktop.pairedClients).toHaveLength(1);
        }).pipe(
          Effect.provideService(HostProcess.Environment, {
            ...process.env,
            PATH: "",
          }),
        ),
      ).pipe(Effect.provide(makeTestLayer("t3-ext-rd-"))),
  );

  it.live("starts a real background process, captures stdout logs, and stops it cleanly", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-ext-proc-" });
        const logReady = yield* Deferred.make<void>();
        let extRef: Effect.Success<ReturnType<typeof makeBotExtensions>> | null = null;
        let targetId: string | null = null;

        const ext = yield* makeBotExtensions(baseDir, () => {
          if (!extRef || !targetId) return;
          const found = extRef.listProcesses().find((proc) => proc.id === targetId);
          if (found && found.recentLogs.includes("hi")) {
            Deferred.doneUnsafe(logReady, Exit.void);
          }
        });
        extRef = ext;

        const started = yield* ext.startProcess({
          name: "echo-sleeper",
          command: process.execPath,
          args: ["-e", "console.log('hi'); setTimeout(() => {}, 5000);"],
        });
        targetId = started.id;
        expect(started.status).toBe("running");
        expect(started.pid).not.toBeNull();

        // Check if log already arrived before awaiting the deferred
        const immediate = yield* ext.readProcessLogs(started.id);
        if (!immediate.logs.includes("hi")) {
          yield* Deferred.await(logReady);
        }

        const logsRes = yield* ext.action({
          _tag: "readProcessLogs",
          id: started.id,
        });
        expect(logsRes._tag).toBe("processLogs");
        if (logsRes._tag === "processLogs") {
          expect(logsRes.logs).toContain("hi");
        }

        const stopped = yield* ext.stopProcess(started.id);
        expect(stopped.status).toBe("stopped");
        expect(stopped.stoppedAt).not.toBeNull();

        yield* ext.action({ _tag: "removeProcess", id: started.id });
        expect(ext.listProcesses()).toEqual([]);
      }),
    ).pipe(Effect.provide(makeTestLayer("t3-ext-proc-"))),
  );

  it.effect("creates organizations, persists them locally, and enforces member seat limits", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-ext-orgs-" });

        const ext = yield* makeBotExtensions(baseDir, () => {});
        const created = yield* ext.createOrg({
          name: "Acme Robotics",
          edition: "team",
          seatLimit: 2,
          ownerEmail: "alice@acme.test",
          ownerName: "Alice",
        });
        expect(created.slug).toBe("acme-robotics");
        expect(created.edition).toBe("team");
        expect(created.seatLimit).toBe(2);
        expect(created.memberCount).toBe(1);

        // Add second member (hits seatLimit = 2)
        const withBob = yield* ext.addOrgMember({
          orgId: created.id,
          email: "bob@acme.test",
          displayName: "Bob",
          role: "admin",
        });
        expect(withBob.memberCount).toBe(2);

        // Adding a third member must fail because seatLimit is 2
        const overLimit = yield* ext
          .addOrgMember({
            orgId: created.id,
            email: "carol@acme.test",
            displayName: "Carol",
          })
          .pipe(Effect.exit);
        expect(overLimit._tag).toBe("Failure");

        // Shrinking seatLimit below current memberCount must fail
        const shrinkBlocked = yield* ext
          .updateOrg({ id: created.id, seatLimit: 1 })
          .pipe(Effect.exit);
        expect(shrinkBlocked._tag).toBe("Failure");

        // Removing Bob frees a seat so Carol can join
        const bob = withBob.members.find((m) => m.email === "bob@acme.test");
        expect(bob).toBeDefined();
        yield* ext.removeOrgMember(created.id, bob!.id);
        const withCarol = yield* ext.addOrgMember({
          orgId: created.id,
          email: "carol@acme.test",
          displayName: "Carol",
        });
        expect(withCarol.memberCount).toBe(2);

        // Persists across reload
        const reloaded = yield* makeBotExtensions(baseDir, () => {});
        const listed = yield* reloaded.action({ _tag: "listOrgs" });
        expect(listed._tag).toBe("orgs");
        if (listed._tag === "orgs") {
          expect(listed.orgs).toHaveLength(1);
          expect(listed.orgs[0]?.memberCount).toBe(2);
        }
      }).pipe(
        Effect.provideService(HostProcess.Environment, {
          ...process.env,
          T3CODE_RELAY_URL: "",
        }),
      ),
    ).pipe(Effect.provide(makeTestLayer("t3-ext-orgs-"))),
  );
});
