// oxlint-disable effecttsgo/node-builtin-import -- Test fixtures use local Node HTTP/TCP servers.
import * as NodeFSP from "node:fs/promises";
import * as NodeHttp from "node:http";
import * as NodeNet from "node:net";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { AuthAccessWriteScope, AuthOrchestrationReadScope } from "@t3tools/contracts/auth";
import * as HostProcess from "@t3tools/shared/HostProcess";
import {
  openBotDeepLink,
  openBotPluginLink,
  openBotPluginPath,
  parsePluginUrl,
} from "@t3tools/shared/openbotLinks";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpRouter from "effect/http/HttpRouter";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import { ServerConfig } from "../config.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { ChannelViewer } from "./AgentAccessStore.ts";
import {
  HOSTED_SITE_UPLOAD_LIMITS,
  MAX_CLIPBOARD_BYTES,
  REMOTE_DESKTOP_MAX_SESSIONS,
  checkHostedSitePath,
  checkRemoteDesktopOsGuards,
  isSensitivePluginEnvVar,
  listOrphanedBackgroundProcesses,
  makeBotExtensions,
  matchProcessOwner,
  parseBackgroundProcessTable,
  parseLsofOutput,
  prepareHostedSiteFromDirectory,
  redactBackgroundCommand,
  resolveClipboardWriteCandidates,
  resolveMacosVersion,
  resolveMacosVersionAsync,
  resolveRemoteDesktopIceServers,
  resolveRemoteDesktopProxyBindHost,
  resolveRemoteDesktopViewerOrigin,
  verifyOrgHostKeyHandover,
} from "./BotExtensions.ts";

const makeTestLayer = (prefix: string) => {
  const infraLayer = Layer.mergeAll(NodeServices.layer, SecureRandom.layerWebCrypto);
  const configLayer = ServerConfig.layerTest(process.cwd(), { prefix }).pipe(
    Layer.provideMerge(infraLayer),
  );
  return ServerSecretStore.layer.pipe(Layer.provideMerge(configLayer));
};

const localHttpRequest = (
  url: string,
  options?: {
    readonly method?: string;
    readonly headers?: Readonly<Record<string, string>>;
    readonly body?: string;
  },
): Effect.Effect<
  {
    readonly status: number;
    readonly headers: NodeHttp.IncomingHttpHeaders;
    readonly body: string;
  },
  Error
> =>
  Effect.callback((resume) => {
    const req = NodeHttp.request(
      url,
      {
        method: options?.method ?? "GET",
        ...(options?.headers ? { headers: { ...options.headers } } : {}),
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.once("end", () => {
          resume(
            Effect.succeed({
              status: res.statusCode ?? 0,
              headers: res.headers,
              body: Buffer.concat(chunks).toString("utf8"),
            }),
          );
        });
        res.once("error", (err) => resume(Effect.fail(err)));
      },
    );
    req.once("error", (err) => resume(Effect.fail(err)));
    if (options?.body !== undefined) {
      req.end(options.body);
    } else {
      req.end();
    }
    return Effect.sync(() => req.destroy());
  });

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

          // Private hosted sites require authenticated access
          yield* ext.action({
            _tag: "publishSite",
            slug: "internal-board",
            title: "Internal Board",
            visibility: "private",
            files: [{ path: "index.html", content: "<h1>Secret Board</h1>" }],
          });
          expect(ext.siteVisibility("status-page")).toBe("public");
          expect(ext.siteVisibility("internal-board")).toBe("private");
          const unauthPrivate = yield* ext
            .readSiteFile("internal-board", "index.html")
            .pipe(Effect.flip);
          expect(unauthPrivate.reason).toBe("refused");
          const authPrivate = yield* ext.readSiteFile("internal-board", "index.html", {
            authenticated: true,
          });
          expect(new TextDecoder().decode(authPrivate.bytes)).toContain("Secret Board");
          yield* ext.action({ _tag: "deleteSite", slug: "internal-board" });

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
            // Genuine 64-byte Ed25519 signature (128 hex chars)
            expect(approved.signature).toMatch(/^ed25519:[0-9a-f]{128}$/);
            expect(approved.signature).not.toContain(secretPrivateKey);
            expect(approved.txHash).toBe("9hB3x9K2zR5tV7wX1yZ4mN6pQ8rS0uV2wX4yZ6aB8cD0");
            expect(approved.snapshot.nearWallet.lastTxHash).toBe(
              "9hB3x9K2zR5tV7wX1yZ4mN6pQ8rS0uV2wX4yZ6aB8cD0",
            );
          }

          // NEAR Intents quote & wallet lifecycle actions
          const quote = yield* ext.action({
            _tag: "nearIntentsQuote",
            originAsset: "nep141:wrap.near",
            destinationAsset: "nep141:usdc.near",
            amount: "1000000000000000000000000",
            dryRun: true,
          });
          expect(quote._tag).toBe("nearQuote");
          if (quote._tag === "nearQuote") {
            expect(quote.amountOut).toBe("4500000");
            expect(quote.amountOutUsd).toBe("4.50");
            expect(quote.depositAddress).toBe("intents-deposit.testnet");
          }

          // Without relay/auth, nearWalletCreate must NOT persist stale dailyBudgetUsd
          const created = yield* ext.action({
            _tag: "nearWalletCreate",
            dailyBudgetUsd: "25.00",
          });
          expect(created._tag).toBe("snapshot");
          if (created._tag === "snapshot") {
            expect(created.snapshot.nearWallet.dailyBudgetUsd).toBeNull();
            expect(created.snapshot.nearWallet.error).toBeTruthy();
          }

          const backup = yield* ext.action({ _tag: "nearWalletBackup" });
          expect(backup._tag).toBe("ok");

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
          Effect.provideService(FetchHttpClient.Fetch, async (input, init) => {
            const url =
              typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
            if (url === "https://rpc.testnet.near.org") {
              const bodyText = typeof init?.body === "string" ? init.body : "";
              const body = bodyText ? (JSON.parse(bodyText) as Record<string, unknown>) : {};
              const params = (body.params ?? {}) as Record<string, unknown>;
              if (body.method === "broadcast_tx_commit") {
                return jsonResponse({
                  jsonrpc: "2.0",
                  id: "t3-openbot-broadcast",
                  result: {
                    transaction: { hash: "9hB3x9K2zR5tV7wX1yZ4mN6pQ8rS0uV2wX4yZ6aB8cD0" },
                  },
                });
              }
              if (params.request_type === "view_access_key") {
                return jsonResponse({
                  jsonrpc: "2.0",
                  id: "t3-openbot-ak",
                  result: {
                    nonce: 42,
                    block_hash: "11111111111111111111111111111111",
                  },
                });
              }
              // 12.5 NEAR in yoctoNEAR = 12_500_000_000_000_000_000_000_000
              return jsonResponse({
                jsonrpc: "2.0",
                id: "t3-openbot",
                result: { amount: "12500000000000000000000000" },
              });
            }
            if (url.endsWith("/v0/quote")) {
              return jsonResponse({
                quote: {
                  amountOut: "4500000",
                  amountOutUsd: "4.50",
                  depositAddress: "intents-deposit.testnet",
                  deadline: "2026-12-17T00:00:00.000Z",
                },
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

          // Configure screen-gateway WITHOUT binary or URL -> must refuse instead of silently flipping running=true
          yield* ext.action({
            _tag: "configureRemoteDesktop",
            enabled: true,
            provider: "screen-gateway",
            port: 48000,
            fps: 30,
            bitrateKbps: 8000,
          });
          const refusedGateway = yield* ext
            .action({ _tag: "startRemoteDesktop" })
            .pipe(Effect.exit);
          expect(refusedGateway._tag).toBe("Failure");
          expect(ext.snapshot().remoteDesktop.running).toBe(false);

          // Configure vnc WITHOUT binary -> must refuse instead of silently flipping running=true
          yield* ext.action({
            _tag: "configureRemoteDesktop",
            enabled: true,
            provider: "vnc",
          });
          const refusedVnc = yield* ext.action({ _tag: "startRemoteDesktop" }).pipe(Effect.exit);
          expect(refusedVnc._tag).toBe("Failure");
          expect(ext.snapshot().remoteDesktop.running).toBe(false);

          // Now provide a real executable screen-gateway script and verify full process lifecycle
          const path = yield* Path.Path;
          const gatewayBin = path.join(baseDir, "fake-screen-gateway.sh");
          yield* fs.writeFileString(
            gatewayBin,
            `#!/bin/sh\nexec "${process.execPath}" -e "setInterval(() => {}, 5000)"\n`,
          );
          yield* fs.chmod(gatewayBin, 0o755);

          const extWithGateway = yield* makeBotExtensions(baseDir, () => {}, {
            remoteDesktopDisplays: () => [
              { id: "display-1", label: "Display 1", width: 1920, height: 1080, primary: true },
              { id: "display-2", label: "Display 2", width: 2560, height: 1440, primary: false },
            ],
          }).pipe(
            Effect.provideService(HostProcess.Environment, {
              ...process.env,
              PATH: "",
              OPENBOT_SCREEN_GATEWAY_BIN: gatewayBin,
            }),
          );
          yield* extWithGateway.action({
            _tag: "configureRemoteDesktop",
            enabled: true,
            provider: "screen-gateway",
            port: 48000,
            fps: 30,
            bitrateKbps: 8000,
          });
          const started = yield* extWithGateway.action({ _tag: "startRemoteDesktop" });
          expect(started._tag).toBe("snapshot");
          if (started._tag === "snapshot") {
            expect(started.snapshot.remoteDesktop.running).toBe(true);
            expect(started.snapshot.remoteDesktop.port).toBe(48000);
            expect(started.snapshot.remoteDesktop.fps).toBe(30);
          }

          const paired = yield* extWithGateway.action({
            _tag: "pairRemoteDesktop",
            pin: "4821",
            clientName: "MacBook Pro",
          });
          expect(paired._tag).toBe("snapshot");
          if (paired._tag === "snapshot") {
            expect(paired.snapshot.remoteDesktop.pairedClients).toHaveLength(1);
            expect(paired.snapshot.remoteDesktop.pairedClients[0]?.name).toBe("MacBook Pro");
            expect(
              paired.snapshot.remoteDesktop.remoteDesktopCapabilities?.keyboardScriptReady,
            ).toBe(true);
            expect(paired.snapshot.remoteDesktop.remoteDesktopCapabilities?.activeSessions).toBe(0);
          }

          // Create, select display on, and close a RemoteDesktopManager session
          const createdSession = yield* extWithGateway.action({
            _tag: "createRemoteSession",
            serverId: "workstation-1",
          });
          expect(createdSession._tag).toBe("remoteSessionCreated");
          let sessionId = "";
          if (createdSession._tag === "remoteSessionCreated") {
            expect(createdSession.session.viewerGrant).toBeTruthy();
            expect(createdSession.snapshot.remoteDesktop.sessions).toHaveLength(1);
            // Broadcast snapshot must NEVER leak one-time viewerGrant.
            expect(
              createdSession.snapshot.remoteDesktop.sessions?.[0]?.viewerGrant,
            ).toBeUndefined();
            expect(
              createdSession.snapshot.remoteDesktop.remoteDesktopCapabilities?.activeSessions,
            ).toBe(1);
            sessionId = createdSession.session.id;
            expect(sessionId).toMatch(
              /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu,
            );
          }

          // Unknown display must be rejected
          const invalidDisplay = yield* extWithGateway
            .action({
              _tag: "selectRemoteDisplay",
              serverId: "workstation-1",
              displayId: "display-nonexistent",
            })
            .pipe(Effect.exit);
          expect(invalidDisplay._tag).toBe("Failure");

          const selectedDisplay = yield* extWithGateway.action({
            _tag: "selectRemoteDisplay",
            serverId: "workstation-1",
            displayId: "display-2",
          });
          expect(selectedDisplay._tag).toBe("snapshot");
          if (selectedDisplay._tag === "snapshot") {
            expect(selectedDisplay.snapshot.remoteDesktop.selectedDisplayId).toBe("display-2");
            expect(selectedDisplay.snapshot.remoteDesktop.sessions?.[0]?.selectedDisplayId).toBe(
              "display-2",
            );
          }

          const closedSession = yield* extWithGateway.action({
            _tag: "closeRemoteSession",
            sessionId,
          });
          expect(closedSession._tag).toBe("snapshot");
          if (closedSession._tag === "snapshot") {
            expect(closedSession.snapshot.remoteDesktop.sessions).toEqual([]);
            expect(
              closedSession.snapshot.remoteDesktop.remoteDesktopCapabilities?.activeSessions,
            ).toBe(0);
          }

          const stopped = yield* extWithGateway.action({ _tag: "stopRemoteDesktop" });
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
        // Missing actor context must fail closed on createOrg
        const missingActorCreate = yield* ext
          .createOrg({ name: "No Actor Org", edition: "team", seatLimit: 2 })
          .pipe(Effect.exit);
        expect(missingActorCreate._tag).toBe("Failure");

        const created = yield* ext.createOrg({
          name: "Acme Robotics",
          edition: "team",
          seatLimit: 2,
          ownerEmail: "alice@acme.test",
          ownerName: "Alice",
          actorRole: "owner",
        });
        expect(created.slug).toBe("acme-robotics");
        expect(created.edition).toBe("team");
        expect(created.seatLimit).toBe(2);
        expect(created.memberCount).toBe(1);

        // Missing actor context must fail closed on addOrgMember
        const missingActorAdd = yield* ext
          .addOrgMember({ orgId: created.id, email: "noactor@acme.test" })
          .pipe(Effect.exit);
        expect(missingActorAdd._tag).toBe("Failure");

        // Add second member (hits seatLimit = 2)
        const withBob = yield* ext.addOrgMember({
          orgId: created.id,
          email: "bob@acme.test",
          displayName: "Bob",
          role: "admin",
          actorRole: "owner",
        });
        expect(withBob.memberCount).toBe(2);

        // Adding a third member must fail because seatLimit is 2
        const overLimit = yield* ext
          .addOrgMember({
            orgId: created.id,
            email: "carol@acme.test",
            displayName: "Carol",
            actorRole: "owner",
          })
          .pipe(Effect.exit);
        expect(overLimit._tag).toBe("Failure");

        // Shrinking seatLimit below current memberCount must fail
        const shrinkBlocked = yield* ext
          .updateOrg({ id: created.id, seatLimit: 1, actorRole: "owner" })
          .pipe(Effect.exit);
        expect(shrinkBlocked._tag).toBe("Failure");

        // Removing Bob frees a seat so Carol can join
        const bob = withBob.members.find((m) => m.email === "bob@acme.test");
        expect(bob).toBeDefined();
        yield* ext.removeOrgMember(created.id, bob!.id, undefined, { actorRole: "owner" });
        const withCarol = yield* ext.addOrgMember({
          orgId: created.id,
          email: "carol@acme.test",
          displayName: "Carol",
          actorRole: "owner",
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

  it.effect(
    "syncs plugin MCP servers into ServerSettingsService on install/toggle/uninstall and resolves openbot://plugins deep links",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const settingsService = yield* ServerSettingsService;
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-ext-mcp-" });

          // Verify parsePluginUrl & openBotPluginLink deep link resolution
          expect(parsePluginUrl("openbot://plugins/linear-mcp")).toBe("linear-mcp");
          expect(parsePluginUrl("https://openbot.run/plugins/linear-mcp")).toBe("linear-mcp");
          expect(openBotPluginLink("openbot://plugins/linear-mcp")).toEqual({
            _tag: "plugin",
            slug: "linear-mcp",
            link: "https://openbot.run/plugins/linear-mcp",
          });
          expect(openBotPluginLink("t3code://plugins/linear-mcp")).toEqual({
            _tag: "plugin",
            slug: "linear-mcp",
            link: "https://openbot.run/plugins/linear-mcp",
          });
          expect(openBotPluginPath("/app?plugin=linear-mcp")).toEqual({
            _tag: "plugin",
            slug: "linear-mcp",
            link: "https://openbot.run/plugins/linear-mcp",
          });
          expect(openBotDeepLink("https://openbot.run/plugins/linear-mcp")).toEqual({
            _tag: "plugin",
            slug: "linear-mcp",
            link: "https://openbot.run/plugins/linear-mcp",
          });
          expect(openBotPluginLink("openbot://plugins/Bad_Slug?x=1")).toBeNull();

          const ext = yield* makeBotExtensions(baseDir, () => {});
          const manifestJson = JSON.stringify({
            apps: [
              {
                id: "linear-app",
                name: "Linear",
                description: "Linear MCP",
                iconUrl: null,
                server: {
                  name: "linear",
                  transport: "http",
                  url: "https://mcp.linear.app/mcp",
                },
              },
            ],
          });

          // Install directly from an openbot://plugins/<slug> deep link!
          const installed = yield* ext.installPlugin({
            slug: "openbot://plugins/linear-mcp",
            name: "Linear MCP",
            description: "Linear integration via MCP.",
            category: "productivity",
            version: "1.0.0",
            manifestJson,
          });
          expect(installed.slug).toBe("linear-mcp");
          expect(installed.syncedMcpServers).toEqual(["plugin-linear-mcp-linear"]);

          // Live ServerSettingsService must now contain the registered MCP server
          const settingsAfterInstall = yield* settingsService.getSettings;
          const registered = settingsAfterInstall.mcpServers["plugin-linear-mcp-linear"];
          expect(registered).toBeDefined();
          expect(registered?.enabled).toBe(true);
          expect(registered?.transport).toEqual({
            type: "http",
            url: "https://mcp.linear.app/mcp",
            headers: [],
          });

          // Disabling plugin unregisters its MCP server from ServerSettingsService
          yield* ext.setPluginEnabled(installed.id, false);
          const settingsAfterDisable = yield* settingsService.getSettings;
          expect(settingsAfterDisable.mcpServers["plugin-linear-mcp-linear"]).toBeUndefined();
          expect(ext.snapshot().plugins[0]?.syncedMcpServers).toEqual([]);

          // Re-enabling plugin restores the live MCP server
          yield* ext.setPluginEnabled(installed.id, true);
          const settingsAfterReenable = yield* settingsService.getSettings;
          expect(settingsAfterReenable.mcpServers["plugin-linear-mcp-linear"]).toBeDefined();

          // Uninstalling plugin removes the MCP server
          yield* ext.uninstallPlugin(installed.id);
          const settingsAfterUninstall = yield* settingsService.getSettings;
          expect(settingsAfterUninstall.mcpServers["plugin-linear-mcp-linear"]).toBeUndefined();
        }),
      ).pipe(
        Effect.provide(
          Layer.mergeAll(makeTestLayer("t3-ext-mcp-"), ServerSettingsService.layerTest()),
        ),
      ),
  );

  it.effect(
    "resolves cross-platform clipboard commands, proxy bind host, ICE/TURN config, and syncs org member role updates to relay",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          // Cross-platform clipboard candidates
          expect(resolveClipboardWriteCandidates("darwin", {}).map((c) => c.command)).toEqual([
            "pbcopy",
          ]);
          expect(
            resolveClipboardWriteCandidates("linux", { WAYLAND_DISPLAY: "wayland-0" }).map(
              (c) => c.command,
            ),
          ).toEqual(["wl-copy", "xclip", "xsel"]);
          expect(resolveClipboardWriteCandidates("linux", {}).map((c) => c.command)).toEqual([
            "xclip",
            "xsel",
            "wl-copy",
          ]);
          expect(resolveClipboardWriteCandidates("win32", {}).map((c) => c.command)).toEqual([
            "powershell.exe",
            "clip",
          ]);

          // Proxy bind host resolution
          expect(resolveRemoteDesktopProxyBindHost({}, undefined, "127.0.0.1")).toBe("127.0.0.1");
          expect(
            resolveRemoteDesktopProxyBindHost(
              { OPENBOT_REMOTE_DESKTOP_REMOTE_ACCESS: "1" },
              undefined,
              "127.0.0.1",
            ),
          ).toBe("0.0.0.0");
          expect(
            resolveRemoteDesktopProxyBindHost(
              { OPENBOT_REMOTE_DESKTOP_BIND_HOST: "10.0.0.5" },
              "0.0.0.0",
              "127.0.0.1",
            ),
          ).toBe("10.0.0.5");
          expect(resolveRemoteDesktopProxyBindHost({}, "0.0.0.0", "127.0.0.1")).toBe("0.0.0.0");

          // ICE / TURN server resolution
          const ice = resolveRemoteDesktopIceServers({
            OPENBOT_TURN_URL: "turn:turn.example.test:3478",
            OPENBOT_TURN_USERNAME: "alice",
            OPENBOT_TURN_CREDENTIAL: "secret",
          });
          expect(ice[0]).toEqual({
            urls: "turn:turn.example.test:3478",
            username: "alice",
            credential: "secret",
          });
          expect(ice.some((s) => s.urls === "stun:stun.l.google.com:19302")).toBe(true);

          // Org member role sync to relay
          const fs = yield* FileSystem.FileSystem;
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-ext-role-" });
          const relayRequests: Array<{
            readonly method: string;
            readonly url: string;
            readonly body: string;
          }> = [];

          const ext = yield* makeBotExtensions(baseDir, () => {}).pipe(
            Effect.provideService(HostProcess.Environment, {
              ...process.env,
              T3CODE_RELAY_URL: "https://relay.example.test",
              T3CODE_RELAY_TOKEN: "relay-secret-token",
            }),
            Effect.provideService(FetchHttpClient.Fetch, async (input, init) => {
              const url =
                typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
              relayRequests.push({
                method: init?.method ?? "GET",
                url,
                body: typeof init?.body === "string" ? init.body : "",
              });
              return jsonResponse({ ok: true });
            }),
          );

          const org = yield* ext.createOrg({
            name: "Relay Corp",
            edition: "team",
            seatLimit: 5,
            ownerEmail: "owner@relay.test",
            actorRole: "owner",
          });
          const withMember = yield* ext.addOrgMember({
            orgId: org.id,
            email: "dev@relay.test",
            role: "member",
            actorRole: "owner",
          });
          const dev = withMember.members.find((m) => m.email === "dev@relay.test")!;
          const updated = yield* ext.updateOrgMemberRole({
            orgId: org.id,
            memberId: dev.id,
            role: "admin",
            actorRole: "owner",
          });
          expect(updated.role).toBe("admin");
          const patchCall = relayRequests.find(
            (r) => r.method === "PATCH" && r.url.includes(`/members/${dev.id}`),
          );
          expect(patchCall).toBeDefined();
          expect(JSON.parse(patchCall!.body)).toEqual({ role: "admin" });
        }),
      ).pipe(Effect.provide(makeTestLayer("t3-ext-role-"))),
  );

  it.effect(
    "loads all bundled plugin catalog details, fetches /v1/plugins/catalog, and marks sensitive stdio env vars",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const settingsService = yield* ServerSettingsService;
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-ext-bundled-plugins-" });
          const fetchedUrls: string[] = [];

          const ext = yield* makeBotExtensions(baseDir, () => {}).pipe(
            Effect.provideService(HostProcess.Environment, {
              ...process.env,
              T3CODE_RELAY_URL: "https://relay.example.test",
            }),
            Effect.provideService(FetchHttpClient.Fetch, async (input) => {
              const url =
                typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
              fetchedUrls.push(url);
              return jsonResponse({ plugins: [] });
            }),
          );

          const catalog = yield* ext.action({ _tag: "listCatalog" });
          expect(catalog._tag).toBe("catalog");
          if (catalog._tag === "catalog") {
            // Bundled catalog index (~268 plugins) loads detail files cleanly
            expect(catalog.plugins.length).toBeGreaterThan(200);
            expect(catalog.plugins.some((p) => p.slug === "aave")).toBe(true);
            expect(catalog.plugins.some((p) => p.slug === "linear")).toBe(true);
            expect(catalog.plugins.some((p) => p.slug === "notion")).toBe(true);
          }
          expect(
            fetchedUrls.some((u) => u.startsWith("https://relay.example.test/v1/plugins/catalog")),
          ).toBe(true);

          // Pending deep-link listing queue
          ext.queuePendingPluginListing("linear");
          expect(ext.takePendingPluginListing()).toBe("linear");
          expect(ext.takePendingPluginListing()).toBeNull();

          // Sensitive stdio env var detection & sync
          expect(isSensitivePluginEnvVar("OPENAI_API_KEY")).toBe(true);
          expect(isSensitivePluginEnvVar("GITHUB_TOKEN")).toBe(true);
          expect(isSensitivePluginEnvVar("DB_PASSWORD")).toBe(true);
          expect(isSensitivePluginEnvVar("CLIENT_SECRET")).toBe(true);
          expect(isSensitivePluginEnvVar("NODE_ENV")).toBe(false);
          expect(isSensitivePluginEnvVar("PORT")).toBe(false);
          expect(isSensitivePluginEnvVar("KEYBOARD_LAYOUT")).toBe(false);

          const installed = yield* ext.installPlugin({
            slug: "stdio-secret-test",
            name: "Stdio Secret Test",
            manifestJson: JSON.stringify({
              server: {
                name: "secret-srv",
                transport: "stdio",
                command: "npx",
                args: ["-y", "example-mcp"],
                env: {
                  OPENAI_API_KEY: "sk-live-secret",
                  GITHUB_TOKEN: "ghp_secret",
                  NODE_ENV: "production",
                  PORT: "8080",
                },
              },
            }),
          });
          expect(installed.syncedMcpServers).toEqual(["plugin-stdio-secret-test-secret-srv"]);
          const settings = yield* settingsService.getSettings;
          const srv = settings.mcpServers["plugin-stdio-secret-test-secret-srv"];
          expect(srv?.transport.type).toBe("stdio");
          if (srv?.transport.type === "stdio") {
            const byName = new Map(srv.transport.env.map((e) => [e.name, e.sensitive]));
            expect(byName.get("OPENAI_API_KEY")).toBe(true);
            expect(byName.get("GITHUB_TOKEN")).toBe(true);
            expect(byName.get("NODE_ENV")).toBe(false);
            expect(byName.get("PORT")).toBe(false);
          }
        }),
      ).pipe(
        Effect.provide(
          Layer.mergeAll(makeTestLayer("t3-ext-bundled-"), ServerSettingsService.layerTest()),
        ),
      ),
  );

  it.effect(
    "NEAR passkey RPCs return immediately via NearMemberSigning, validate inputs, fix quote routing/amounts, and support pre-activation backup checks",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-ext-near-parity-" });
          const quoteUrls: string[] = [];
          const broadcastBodies: string[] = [];
          let forwardedRelayed = false;

          const ext = yield* makeBotExtensions(baseDir, () => {}).pipe(
            Effect.provideService(HostProcess.Environment, {
              ...process.env,
              T3CODE_RELAY_URL: "https://relay.example.test",
              T3CODE_RELAY_TOKEN: "relay-near-token",
              OPENBOT_NEAR_LOOPBACK: "0",
            }),
            Effect.provideService(FetchHttpClient.Fetch, async (input, init) => {
              const url =
                typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
              if (url.includes("/v0/quote")) {
                quoteUrls.push(url);
                return jsonResponse({
                  quote: {
                    amountOut: "4500000",
                    amountOutUsd: "4.50",
                    depositAddress: "intents-deposit.testnet",
                    deadline: "2026-12-23T00:00:00.000Z",
                  },
                });
              }
              if (url === "https://rpc.testnet.near.org") {
                const bodyText = typeof init?.body === "string" ? init.body : "";
                const body = bodyText ? (JSON.parse(bodyText) as Record<string, unknown>) : {};
                const params = (body.params ?? {}) as Record<string, unknown>;
                if (body.method === "broadcast_tx_commit") {
                  broadcastBodies.push(bodyText);
                  return jsonResponse({
                    jsonrpc: "2.0",
                    id: "tx",
                    result: { transaction: { hash: "SwapTxHash1234567890" } },
                  });
                }
                if (params.request_type === "view_access_key") {
                  return jsonResponse({
                    jsonrpc: "2.0",
                    id: "ak",
                    result: { nonce: 10, block_hash: "11111111111111111111111111111111" },
                  });
                }
                return jsonResponse({
                  jsonrpc: "2.0",
                  id: "bal",
                  result: { amount: "5000000000000000000000000" },
                });
              }
              if (url.includes("/v1/servers/remote-srv-1/")) {
                forwardedRelayed = true;
                return jsonResponse({ accepted: true });
              }
              return jsonResponse({ ok: true });
            }),
          );

          // nearWalletCreate returns immediately on signing open via NearMemberSigning
          const created = yield* ext.action({
            _tag: "nearWalletCreate",
            dailyBudgetUsd: "30.00",
          });
          expect(created._tag).toBe("snapshot");
          if (created._tag === "snapshot") {
            expect(created.snapshot.nearWallet.signing?.action).toBe("register");
            expect(created.snapshot.nearWallet.signingPageUrl).toContain("#");
            expect(created.snapshot.nearWallet.signingNonce).toBeTruthy();
          }

          // Concurrent owner signing must be refused while signing is in progress
          const concurrent = yield* ext
            .action({ _tag: "nearWalletSetBudget", dailyBudgetUsd: "50.00" })
            .pipe(Effect.exit);
          expect(concurrent._tag).toBe("Failure");

          // Cancel signing cleanly
          const cancelled = yield* ext.action({ _tag: "nearWalletCancelSigning" });
          expect(cancelled._tag).toBe("snapshot");
          if (cancelled._tag === "snapshot") {
            expect(cancelled.snapshot.nearWallet.signing).toBeNull();
          }

          // Upstream input validators reject malformed inputs
          const badBudget = yield* ext
            .action({ _tag: "nearWalletSetBudget", dailyBudgetUsd: "-5" })
            .pipe(Effect.exit);
          expect(badBudget._tag).toBe("Failure");
          const badRule = yield* ext
            .action({
              _tag: "nearWalletSaveRule",
              domain: "not a domain!",
              recipients: ["bob.near"],
              dailyUsd: 10,
            })
            .pipe(Effect.exit);
          expect(badRule._tag).toBe("Failure");
          const badRemoveRule = yield* ext
            .action({ _tag: "nearWalletRemoveRule", domain: "bad_domain" })
            .pipe(Effect.exit);
          expect(badRemoveRule._tag).toBe("Failure");

          // nearIntentsQuote must NOT double-prefix /v1/near/v0/quote even with relay configured
          const dryQuote = yield* ext.action({
            _tag: "nearIntentsQuote",
            originAsset: "nep141:usdc.near",
            destinationAsset: "nep141:wrap.near",
            amount: "1000000",
            dryRun: true,
          });
          expect(dryQuote._tag).toBe("nearQuote");
          expect(quoteUrls[0]).toBe("https://1click.chaindefuser.com/v0/quote");
          expect(quoteUrls[0]).not.toContain("/v1/near/v0/quote");

          // Live swap (dryRun: false) with non-NEAR originAsset must be refused
          yield* ext.configureNearWallet({
            network: "testnet",
            accountId: "alice.testnet",
            privateKey: "ed25519:test-key-seed-for-intents-swap",
          });
          const badLiveSwap = yield* ext
            .action({
              _tag: "nearIntentsQuote",
              originAsset: "nep141:usdc.near",
              destinationAsset: "nep141:wrap.near",
              amount: "1000000",
              dryRun: false,
            })
            .pipe(Effect.exit);
          expect(badLiveSwap._tag).toBe("Failure");

          // Live swap (dryRun: false) with native NEAR converts atomic yoctoNEAR cleanly and broadcasts
          const liveSwap = yield* ext.action({
            _tag: "nearIntentsQuote",
            originAsset: "nep141:wrap.near",
            destinationAsset: "nep141:usdc.near",
            amount: "1000000000000000000000000",
            dryRun: false,
          });
          expect(liveSwap._tag).toBe("nearQuote");
          if (liveSwap._tag === "nearQuote") {
            expect(liveSwap.txHash).toBe("SwapTxHash1234567890");
          }
          expect(broadcastBodies).toHaveLength(1);

          // RelayedNearSignatures forwarding via handleNearSignatureCallback
          ext.rememberRelayedNearSignature("remote-nonce-xyz", "remote-srv-1");
          const cbRes = yield* ext.handleNearSignatureCallback(
            "openbot://near-signature?nonce=remote-nonce-xyz&data=payload123",
          );
          expect(cbRes.ok).toBe(true);
          expect(forwardedRelayed).toBe(true);

          // Pre-activation checkBackup: when record.owner exists while state === "no-wallet",
          // nearWalletBackup must open check-backup signing instead of short-circuiting.
          const preActDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-ext-near-preact-" });
          const extPreAct = yield* makeBotExtensions(preActDir, () => {}).pipe(
            Effect.provideService(HostProcess.Environment, {
              ...process.env,
              T3CODE_RELAY_URL: "https://relay.example.test",
              T3CODE_RELAY_TOKEN: "relay-near-token",
              OPENBOT_NEAR_LOOPBACK: "0",
            }),
          );
          // Seed a persisted passkey owner in near-wallet-store.json (no activated wallet -> state === "no-wallet")
          const secretStore = yield* ServerSecretStore.ServerSecretStore;
          const cipherKeyOpt = yield* secretStore.get("openbot-near-store-cipher-key");
          expect(Option.isSome(cipherKeyOpt)).toBe(true);
          const { NearWalletStore } = yield* Effect.promise(
            () => import("@t3tools/openbot-vendor/near"),
          );
          const { routineCipher } = yield* Effect.promise(() => import("./routineCipher.ts"));
          const path = yield* Path.Path;
          const seededStore = new NearWalletStore(
            path.join(preActDir, "openbot-extensions", "near-wallet-store.json"),
            routineCipher(Option.getOrThrow(cipherKeyOpt)),
          );
          yield* seededStore.update((current) => ({
            ...current,
            owner: {
              type: "passkey",
              credential_id: "cred-preactivation-1234567890",
              public_key:
                "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
              rp_id: "relay.example.test",
              origin: "https://relay.example.test",
            },
          }));
          void extPreAct;
          const extReloadedPreAct = yield* makeBotExtensions(preActDir, () => {}).pipe(
            Effect.provideService(HostProcess.Environment, {
              ...process.env,
              T3CODE_RELAY_URL: "https://relay.example.test",
              T3CODE_RELAY_TOKEN: "relay-near-token",
              OPENBOT_NEAR_LOOPBACK: "0",
            }),
          );
          expect(extReloadedPreAct.snapshot().nearWallet.intentsState).toBe("no-wallet");
          const backupPreAct = yield* extReloadedPreAct.action({ _tag: "nearWalletBackup" });
          expect(backupPreAct._tag).toBe("ok");
          if (backupPreAct._tag === "ok") {
            expect(backupPreAct.snapshot?.nearWallet.signing?.action).toBe("check-backup");
          }
          yield* extReloadedPreAct.action({ _tag: "nearWalletCancelSigning" });
        }),
      ).pipe(Effect.provide(makeTestLayer("t3-ext-near-parity-"))),
  );

  it.live(
    "Remote Desktop proxy enforces one-time grant -> HttpOnly cookie auth, CSRF, 1 MiB clipboard (204), 4-slot cap, WS 4410/4403 close frames, dedicated Sunshine password, and OS guards",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const secretStore = yield* ServerSecretStore.ServerSecretStore;
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-ext-rd-proxy-" });

          // Spin up a local mock Moonlight HTTP + WS upstream server
          const seenAuthUsers: string[] = [];
          const upstreamServer = NodeHttp.createServer((req, res) => {
            const authUser = req.headers["x-moonlight-user"];
            if (typeof authUser === "string") seenAuthUsers.push(authUser);
            if ((req.url ?? "").startsWith("/stream.html")) {
              res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
              res.end(
                "<!doctype html><html><head><title>Moonlight</title></head><body>ok</body></html>",
              );
              return;
            }
            res.writeHead(200, { "content-type": "text/plain" });
            res.end("upstream-ok");
          });
          upstreamServer.on("upgrade", (req, socket) => {
            const authUser = req.headers["x-moonlight-user"];
            if (typeof authUser === "string") seenAuthUsers.push(authUser);
            socket.write(
              "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n",
            );
          });
          const upstreamPort = yield* Effect.callback<number>((resume) => {
            upstreamServer.listen(0, "127.0.0.1", () => {
              const addr = upstreamServer.address();
              resume(Effect.succeed(typeof addr === "object" && addr ? addr.port : 0));
            });
          });
          yield* Effect.addFinalizer(() =>
            Effect.sync(() => {
              upstreamServer.closeAllConnections?.();
              upstreamServer.close();
            }),
          );

          const clipboardWrites: string[] = [];
          const mockDisplays = [
            { id: "disp-1", label: "Main Display", width: 2560, height: 1440, primary: true },
            { id: "disp-2", label: "Side Display", width: 1920, height: 1080, primary: false },
          ];

          const ext = yield* makeBotExtensions(baseDir, () => {}, {
            remoteDesktopDisplays: () => mockDisplays,
            writeClipboard: (text) => clipboardWrites.push(text),
            remoteDesktopRuntimeState: () => ({
              authHeader: "X-Moonlight-User",
              baseUrl: `http://127.0.0.1:${upstreamPort}`,
              hostId: 101,
              hostIds: [101, 102, 103, 104],
              desktopAppId: 7,
              displays: mockDisplays,
              selectedDisplayId: "disp-1",
            }),
          });

          // Verify dedicated Sunshine password is distinct from NEAR cipher key
          const nearKey = yield* secretStore.get("openbot-near-store-cipher-key");
          const sunshinePwd = yield* secretStore.get("openbot-remote-desktop-sunshine-password");
          expect(Option.isSome(nearKey)).toBe(true);
          expect(Option.isSome(sunshinePwd)).toBe(true);
          if (Option.isSome(nearKey) && Option.isSome(sunshinePwd)) {
            expect(Buffer.from(sunshinePwd.value).equals(Buffer.from(nearKey.value))).toBe(false);
          }

          // Enable remote desktop and create 4 sessions (slots 1..4), then verify 5th is refused
          yield* ext.configureRemoteDesktop({ enabled: true, provider: "screen-gateway" });
          const createdIds: string[] = [];
          const createdGrants = new Map<string, string>();
          for (let i = 0; i < REMOTE_DESKTOP_MAX_SESSIONS; i += 1) {
            const snap = yield* ext.createRemoteSession("host-1");
            const latest = snap.createdSession;
            expect(latest).toBeDefined();
            expect(latest.viewerGrant).toBeTruthy();
            createdIds.push(latest.id);
            createdGrants.set(latest.id, latest.viewerGrant!);
          }
          // Broadcast snapshots must never expose viewerGrant secrets.
          expect(
            ext.snapshot().remoteDesktop.sessions?.every((s) => s.viewerGrant === undefined),
          ).toBe(true);
          expect(ext.snapshot().remoteDesktop.sessions?.map((s) => s.streamerSlot)).toEqual([
            1, 2, 3, 4,
          ]);
          const fifthExit = yield* ext.createRemoteSession("host-1").pipe(Effect.exit);
          expect(fifthExit._tag).toBe("Failure");

          // Closing slot 2 frees slot 2 for the next session
          yield* ext.closeRemoteSession(createdIds[1]!);
          const reused = yield* ext.createRemoteSession("host-1");
          expect(reused.createdSession.streamerSlot).toBe(2);

          // Inspect session 1 viewer URL, grant (from direct create response only), and HTTP proxy security
          const session1 = ext
            .snapshot()
            .remoteDesktop.sessions!.find((s) => s.id === createdIds[0])!;
          const session1Grant = createdGrants.get(createdIds[0]!)!;
          expect(session1.viewerUrl).toMatch(/\/sessions\/[0-9a-f-]+\/viewer$/u);
          expect(session1.viewerGrant).toBeUndefined();
          expect(session1Grant).toBeTruthy();
          const viewerBase = session1.viewerUrl.replace(/\/viewer$/u, "");

          // Unauthenticated request to protected route must be 401
          const unauthRes = yield* localHttpRequest(`${viewerBase}/moonlight/config.js`);
          expect(unauthRes.status).toBe(401);

          // GET /viewer serves bootstrap HTML with slot 1 hostId=101
          const viewerHtmlRes = yield* localHttpRequest(session1.viewerUrl);
          expect(viewerHtmlRes.status).toBe(200);
          expect(viewerHtmlRes.body).toContain("hostId=101");
          expect(viewerHtmlRes.body).toContain("appId=7");

          // POST /authorize with invalid grant -> 401
          const badAuthRes = yield* localHttpRequest(`${viewerBase}/authorize`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ grant: "wrong-grant" }),
          });
          expect(badAuthRes.status).toBe(401);

          // POST /authorize with valid one-time grant -> 204 + HttpOnly cookie
          const authRes = yield* localHttpRequest(`${viewerBase}/authorize`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ grant: session1Grant }),
          });
          expect(authRes.status).toBe(204);
          const rawSetCookie = authRes.headers["set-cookie"];
          const setCookie = Array.isArray(rawSetCookie)
            ? (rawSetCookie[0] ?? "")
            : (rawSetCookie ?? "");
          expect(setCookie).toContain("openbotRemoteViewer=");
          expect(setCookie).toContain("HttpOnly");
          const cookieHeader = setCookie.split(";")[0]!;

          // Replaying the one-time grant must fail with 401
          const replayRes = yield* localHttpRequest(`${viewerBase}/authorize`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ grant: session1Grant }),
          });
          expect(replayRes.status).toBe(401);

          // CSRF check on /openbot-clipboard: cross-site -> 403
          const csrfRes = yield* localHttpRequest(`${viewerBase}/moonlight/openbot-clipboard`, {
            method: "POST",
            headers: { cookie: cookieHeader, "sec-fetch-site": "cross-site" },
            body: "evil clipboard",
          });
          expect(csrfRes.status).toBe(403);
          expect(clipboardWrites).toEqual([]);

          // Same-origin 512 KiB clipboard write -> 204
          const halfMeg = "a".repeat(512 * 1024);
          const clipOkRes = yield* localHttpRequest(`${viewerBase}/moonlight/openbot-clipboard`, {
            method: "POST",
            headers: { cookie: cookieHeader, "sec-fetch-site": "same-origin" },
            body: halfMeg,
          });
          expect(clipOkRes.status).toBe(204);
          expect(clipboardWrites).toHaveLength(1);
          expect(clipboardWrites[0]?.length).toBe(512 * 1024);

          // > 1 MiB clipboard write -> 413
          const overMeg = "b".repeat(MAX_CLIPBOARD_BYTES + 16);
          const clipBigRes = yield* localHttpRequest(`${viewerBase}/moonlight/openbot-clipboard`, {
            method: "POST",
            headers: { cookie: cookieHeader, "sec-fetch-site": "same-origin" },
            body: overMeg,
          });
          expect(clipBigRes.status).toBe(413);

          // Authenticated GET /moonlight/stream.html injects script & sends slot-1 auth header
          const streamHtmlRes = yield* localHttpRequest(`${viewerBase}/moonlight/stream.html`, {
            headers: { cookie: cookieHeader },
          });
          expect(streamHtmlRes.status).toBe(200);
          expect(streamHtmlRes.body).toContain('src="openbot-paste.js"');
          expect(seenAuthUsers).toContain("openbot-remote-slot-1");

          // Connect raw WS upgrade without cookie -> 401
          const proxyUrl = new URL(viewerBase);
          const proxyPort = Number(proxyUrl.port);
          const unauthWsStatus = yield* Effect.callback<string>((resume) => {
            const sock = NodeNet.createConnection(proxyPort, proxyUrl.hostname, () => {
              sock.write(
                `GET /sessions/${session1.id}/stream HTTP/1.1\r\nHost: ${proxyUrl.host}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n`,
              );
            });
            let data = "";
            sock.on("data", (chunk) => {
              data += chunk.toString("utf8");
              sock.destroy();
              resume(Effect.succeed(data));
            });
          });
          expect(unauthWsStatus).toContain("401 Unauthorized");

          // Connect authenticated WS and verify selectRemoteDisplay sends RFC 6455 close code 4410
          const wsCloseDeferred = yield* Deferred.make<number>();
          const wsConnected = yield* Deferred.make<void>();
          const wsSock = NodeNet.createConnection(proxyPort, proxyUrl.hostname, () => {
            wsSock.write(
              `GET /sessions/${session1.id}/stream HTTP/1.1\r\nHost: ${proxyUrl.host}\r\nCookie: ${cookieHeader}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n`,
            );
          });
          let headerDone = false;
          wsSock.on("data", (chunk: Buffer) => {
            if (!headerDone) {
              const marker = chunk.indexOf("\r\n\r\n");
              if (marker >= 0) {
                headerDone = true;
                Deferred.doneUnsafe(wsConnected, Exit.void);
                const rest = chunk.subarray(marker + 4);
                if (rest.byteLength >= 4 && rest[0] === 0x88) {
                  Deferred.doneUnsafe(wsCloseDeferred, Exit.succeed(rest.readUInt16BE(2)));
                }
              }
              return;
            }
            if (chunk.byteLength >= 4 && chunk[0] === 0x88) {
              Deferred.doneUnsafe(wsCloseDeferred, Exit.succeed(chunk.readUInt16BE(2)));
            }
          });
          yield* Effect.addFinalizer(() => Effect.sync(() => wsSock.destroy()));
          yield* Deferred.await(wsConnected);

          yield* ext.selectRemoteDisplay("disp-2", "host-1");
          const closeCode = yield* Deferred.await(wsCloseDeferred);
          expect(closeCode).toBe(4410);

          // Reconnect authenticated WS and verify closeRemoteSession sends RFC 6455 close code 4403
          const close4403Deferred = yield* Deferred.make<number>();
          const wsConnected2 = yield* Deferred.make<void>();
          const wsSock2 = NodeNet.createConnection(proxyPort, proxyUrl.hostname, () => {
            wsSock2.write(
              `GET /sessions/${session1.id}/stream HTTP/1.1\r\nHost: ${proxyUrl.host}\r\nCookie: ${cookieHeader}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n`,
            );
          });
          let headerDone2 = false;
          wsSock2.on("data", (chunk: Buffer) => {
            if (!headerDone2) {
              const marker = chunk.indexOf("\r\n\r\n");
              if (marker >= 0) {
                headerDone2 = true;
                Deferred.doneUnsafe(wsConnected2, Exit.void);
                const rest = chunk.subarray(marker + 4);
                if (rest.byteLength >= 4 && rest[0] === 0x88) {
                  Deferred.doneUnsafe(close4403Deferred, Exit.succeed(rest.readUInt16BE(2)));
                }
              }
              return;
            }
            if (chunk.byteLength >= 4 && chunk[0] === 0x88) {
              Deferred.doneUnsafe(close4403Deferred, Exit.succeed(chunk.readUInt16BE(2)));
            }
          });
          yield* Effect.addFinalizer(() => Effect.sync(() => wsSock2.destroy()));
          yield* Deferred.await(wsConnected2);

          yield* ext.closeRemoteSession(session1.id);
          const closeCode4403 = yield* Deferred.await(close4403Deferred);
          expect(closeCode4403).toBe(4403);

          // Verify viewerUrl origin derives non-127.0.0.1 host when publicHttpBaseUrl or 0.0.0.0 bind is used
          expect(
            resolveRemoteDesktopViewerOrigin({
              publicHttpBaseUrl: "https://my-host.tailnet.ts.net:8443",
              bindHost: "0.0.0.0",
              hostAddress: "127.0.0.1",
              port: 49123,
              env: {},
            }),
          ).toBe("https://my-host.tailnet.ts.net:49123");
          expect(
            resolveRemoteDesktopViewerOrigin({
              bindHost: "0.0.0.0",
              hostAddress: "127.0.0.1",
              port: 49123,
              env: { OPENBOT_REMOTE_DESKTOP_PUBLIC_HOST: "192.168.1.42" },
            }),
          ).toBe("http://192.168.1.42:49123");

          // Verify real macOS version resolution & OS guards
          expect(resolveMacosVersion("darwin", {}, "24.3.0")).toBe("15.3.0");
          const linuxNoX11 = yield* checkRemoteDesktopOsGuards({
            platform: "linux",
            env: { WAYLAND_DISPLAY: "wayland-0" },
          }).pipe(Effect.exit);
          expect(linuxNoX11._tag).toBe("Failure");
          const oldMacos = yield* checkRemoteDesktopOsGuards({
            platform: "darwin",
            env: { MACOS_VERSION: "13.0.0" },
            minimumMacosVersion: "14.0.0",
          }).pipe(Effect.exit);
          expect(oldMacos._tag).toBe("Failure");
          const winDisconnected = yield* checkRemoteDesktopOsGuards({
            platform: "win32",
            env: { SESSIONNAME: "Disconnected" },
          }).pipe(Effect.exit);
          expect(winDisconnected._tag).toBe("Failure");
          const macLocked = yield* checkRemoteDesktopOsGuards({
            platform: "darwin",
            env: {},
            screenLocked: () => true,
          }).pipe(Effect.exit);
          expect(macLocked._tag).toBe("Failure");

          // Setup actions are exposed via ext.action
          const setupRes = yield* ext.action({ _tag: "checkRemoteDesktopSetup" });
          expect(setupRes._tag).toBe("remoteDesktopSetup");
          const recheckRes = yield* ext.action({ _tag: "recheckRemoteDesktopScreenRecording" });
          expect(recheckRes._tag).toBe("ok");
        }),
      ).pipe(Effect.provide(makeTestLayer("t3-ext-rd-proxy-"))),
  );

  it.effect(
    "Hosted Sites enforce org auth, path/limit/MIME/symlink checks, Astro dist/ detection, spaFallback, and approval gate",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-ext-sites-parity-" });

          // checkHostedSitePath blocks dotfiles, server/api dirs, secrets, archives, >240 chars
          expect(checkHostedSitePath(".env")).toEqual({ problem: "hidden" });
          expect(checkHostedSitePath("sub/.git/config")).toEqual({ problem: "hidden" });
          expect(checkHostedSitePath("server/index.js")).toEqual({ problem: "unsafe" });
          expect(checkHostedSitePath("api/users.json")).toEqual({ problem: "unsafe" });
          expect(checkHostedSitePath("credentials.json")).toEqual({ problem: "secret" });
          expect(checkHostedSitePath("my-private-key.txt")).toEqual({ problem: "secret" });
          expect(checkHostedSitePath("service_account.json")).toEqual({ problem: "secret" });
          expect(checkHostedSitePath("server.ts")).toEqual({ problem: "secret" });
          expect(checkHostedSitePath("bundle.js.map")).toEqual({ problem: "archive" });
          expect(checkHostedSitePath("backup.tar.gz")).toEqual({ problem: "archive" });
          expect(checkHostedSitePath(`${"a".repeat(241)}.html`)).toEqual({ problem: "invalid" });
          expect(checkHostedSitePath("assets/app.js")).toEqual({ path: "assets/app.js" });

          const ext = yield* makeBotExtensions(baseDir, () => {});

          // Create an org with an active member and a disabled member
          const org = yield* ext.createOrg({
            name: "Site Org",
            edition: "team",
            seatLimit: 5,
            ownerEmail: "owner@siteorg.test",
            actorRole: "owner",
          });
          const orgWithMembers = yield* ext.addOrgMember({
            orgId: org.id,
            email: "alice@siteorg.test",
            role: "member",
            actorRole: "owner",
          });
          const alice = orgWithMembers.members.find((m) => m.email === "alice@siteorg.test")!;

          // Missing index.html must fail
          const noIndex = yield* ext
            .publishSite({
              slug: "no-index",
              title: "No Index",
              files: [{ path: "app.js", content: "console.log(1);" }],
            })
            .pipe(Effect.exit);
          expect(noIndex._tag).toBe("Failure");

          // > 20 files must fail (HOSTED_SITE_UPLOAD_LIMITS.files)
          const tooManyFiles = Array.from(
            { length: HOSTED_SITE_UPLOAD_LIMITS.files + 1 },
            (_, i) => ({
              path: i === 0 ? "index.html" : `page-${i}.html`,
              content: "<h1>hi</h1>",
            }),
          );
          const overFiles = yield* ext
            .publishSite({ slug: "too-many", title: "Too Many", files: tooManyFiles })
            .pipe(Effect.exit);
          expect(overFiles._tag).toBe("Failure");

          // Disallowed secret file & archive rejected on publishSite
          const secretPub = yield* ext
            .publishSite({
              slug: "secret-site",
              title: "Secret",
              files: [
                { path: "index.html", content: "<h1>ok</h1>" },
                { path: ".env", content: "SECRET=1" },
              ],
            })
            .pipe(Effect.exit);
          expect(secretPub._tag).toBe("Failure");

          // Publish an "org" visibility SPA site
          yield* ext.action({
            _tag: "publishSite",
            slug: "org-portal",
            title: "Org Portal",
            visibility: "org",
            spaFallback: true,
            files: [{ path: "index.html", content: "<!doctype html><h1>Org SPA</h1>" }],
          });
          expect(ext.siteRequiresAuth("org-portal")).toBe(true);

          // Unauthenticated read of "org" site MUST fail
          const unauthOrg = yield* ext.readSiteFile("org-portal", "index.html").pipe(Effect.flip);
          expect(unauthOrg.reason).toBe("refused");

          // Authenticated caller without orgMember or matching memberEmail MUST fail closed
          const bareAuthOrg = yield* ext
            .readSiteFile("org-portal", "index.html", { authenticated: true })
            .pipe(Effect.flip);
          expect(bareAuthOrg.reason).toBe("refused");

          // Authenticated orgMember: true (e.g. host admin) succeeds
          const adminOrg = yield* ext.readSiteFile("org-portal", "index.html", {
            authenticated: true,
            orgMember: true,
          });
          expect(adminOrg.path).toBe("index.html");

          // Authenticated non-member MUST fail
          const nonMemberOrg = yield* ext
            .readSiteFile("org-portal", "index.html", {
              authenticated: true,
              memberEmail: "stranger@outside.test",
            })
            .pipe(Effect.flip);
          expect(nonMemberOrg.reason).toBe("refused");

          // Authenticated active org member succeeds AND spaFallback serves index.html for unknown routes
          const spaRoute = yield* ext.readSiteFile("org-portal", "dashboard/settings", {
            authenticated: true,
            memberEmail: "alice@siteorg.test",
          });
          expect(spaRoute.path).toBe("index.html");
          expect(spaRoute.isFallback).toBe(true);
          expect(spaRoute.httpStatus).toBe(200);

          // Disabling Alice revokes her access to "org" site
          yield* ext.action({
            _tag: "updateOrgMemberDisabled",
            orgId: org.id,
            memberId: alice.id,
            disabled: true,
            actorRole: "owner",
          });
          const disabledMemberOrg = yield* ext
            .readSiteFile("org-portal", "index.html", {
              authenticated: true,
              memberEmail: "alice@siteorg.test",
            })
            .pipe(Effect.flip);
          expect(disabledMemberOrg.reason).toBe("refused");

          // Symlink protection via lstat/O_NOFOLLOW in prepareHostedSiteFromDirectory & readSiteFile
          const symlinkSiteDir = path.join(baseDir, "symlink-site");
          yield* fs.makeDirectory(symlinkSiteDir, { recursive: true });
          yield* fs.writeFileString(path.join(symlinkSiteDir, "index.html"), "<h1>ok</h1>");
          const outsideSecret = path.join(baseDir, "outside.txt");
          yield* fs.writeFileString(outsideSecret, "secret-data");
          yield* fs.symlink(outsideSecret, path.join(symlinkSiteDir, "leak.txt"));
          const symlinkPrep = yield* prepareHostedSiteFromDirectory(symlinkSiteDir).pipe(
            Effect.exit,
          );
          expect(symlinkPrep._tag).toBe("Failure");

          // Astro static dist/ detection & server-output rejection
          const astroDir = path.join(baseDir, "astro-site");
          yield* fs.makeDirectory(path.join(astroDir, "dist"), { recursive: true });
          yield* fs.writeFileString(
            path.join(astroDir, "package.json"),
            JSON.stringify({ dependencies: { astro: "^5.0.0" } }),
          );
          yield* fs.writeFileString(
            path.join(astroDir, "astro.config.mjs"),
            "export default { output: 'static' };",
          );
          yield* fs.writeFileString(
            path.join(astroDir, "dist", "index.html"),
            "<h1>Astro Built</h1>",
          );
          const astroPrepared = yield* prepareHostedSiteFromDirectory(astroDir, [baseDir]);
          expect(astroPrepared.framework).toBe("astro");
          expect(astroPrepared.files.map((f) => f.path)).toEqual(["index.html"]);

          // Astro server output must be rejected
          yield* fs.writeFileString(
            path.join(astroDir, "astro.config.mjs"),
            "export default { output: 'server' };",
          );
          const astroServerExit = yield* prepareHostedSiteFromDirectory(astroDir, [baseDir]).pipe(
            Effect.exit,
          );
          expect(astroServerExit._tag).toBe("Failure");

          // Agent approval helper gate
          const approvedGate = yield* ext.requestHostedSiteApproval({
            action: "publish",
            slug: "org-portal",
            title: "Org Portal",
            approver: () => true,
          });
          expect(approvedGate.approved).toBe(true);
          const deniedGate = yield* ext
            .requestHostedSiteApproval({
              action: "delete",
              slug: "org-portal",
              title: "Org Portal",
              approver: () => false,
            })
            .pipe(Effect.exit);
          expect(deniedGate._tag).toBe("Failure");
        }),
      ).pipe(Effect.provide(makeTestLayer("t3-ext-sites-parity-"))),
  );

  it.live(
    "Background Processes inject OPENBOT_AGENT_PROCESS=1, discover/parse OS tables, redact secrets, and handle win32 gracefully",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-ext-bg-parity-" });
          const envLogReady = yield* Deferred.make<void>();
          let extRef: Effect.Success<ReturnType<typeof makeBotExtensions>> | null = null;
          let procId: string | null = null;
          const ext = yield* makeBotExtensions(baseDir, () => {
            if (!extRef || !procId) return;
            const found = extRef.listProcesses().find((p) => p.id === procId);
            if (found && found.recentLogs.includes("1")) {
              Deferred.doneUnsafe(envLogReady, Exit.void);
            }
          });
          extRef = ext;

          // Pure OS process table parser
          const rows = parseBackgroundProcessTable(
            [
              "  1234     1   501 Mon Dec 22 10:00:00 2026 node server.js --token=secret123",
              "  1235  1234   501 Mon Dec 22 10:00:01 2026 node worker.js",
            ].join("\n"),
          );
          expect(rows).toHaveLength(2);
          expect(rows[0]?.pid).toBe(1234);
          expect(rows[0]?.ppid).toBe(1);
          expect(rows[1]?.ppid).toBe(1234);

          // Pure lsof output parser & workspace owner matching
          const lsofMap = parseLsofOutput(
            "p1234\nn*:3000\nn127.0.0.1:8080\np1235\nn/tmp/ws/bot-a/sub\n",
          );
          expect(lsofMap.get(1234)).toEqual(["*:3000", "127.0.0.1:8080"]);
          expect(
            matchProcessOwner("/tmp/ws/bot-a/sub", [
              { id: "root", workspacePath: "/tmp/ws" },
              { id: "bot-a", workspacePath: "/tmp/ws/bot-a" },
            ]),
          ).toBe("bot-a");

          // Command secret redaction
          const redacted = redactBackgroundCommand(
            "node app.js --token my-secret-token API_KEY=sk-1234567890abcdef12345 https://user:pass@example.com/api",
          );
          expect(redacted).not.toContain("my-secret-token");
          expect(redacted).not.toContain("sk-1234567890abcdef12345");
          expect(redacted).not.toContain(":pass@");
          expect(redacted).toContain("[REDACTED]");

          // win32 returns null gracefully
          expect(yield* listOrphanedBackgroundProcesses("win32", [])).toBeNull();

          // Action returns structured orphanedProcesses result
          const orphanedRes = yield* ext.action({ _tag: "listOrphanedProcesses" });
          expect(orphanedRes._tag).toBe("orphanedProcesses");

          // Managed startProcess injects OPENBOT_AGENT_PROCESS=1 into child env
          const proc = yield* ext.startProcess({
            name: "env-check",
            command: process.execPath,
            args: ["-e", "console.log(process.env.OPENBOT_AGENT_PROCESS);"],
          });
          procId = proc.id;
          const immediateLogs = yield* ext.readProcessLogs(proc.id);
          if (!immediateLogs.logs.includes("1")) {
            yield* Deferred.await(envLogReady);
          }
          const logs = yield* ext.readProcessLogs(proc.id);
          expect(logs.logs).toContain("1");
        }),
      ).pipe(Effect.provide(makeTestLayer("t3-ext-bg-parity-"))),
  );

  it.effect(
    "Organizations expose updateOrgMemberRole & disabled persistence, protect owner, persist relay-assigned member ID, and enforce RBAC",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-ext-orgs-parity-" });
          const relayCalls: Array<{ readonly method: string; readonly url: string }> = [];

          const ext = yield* makeBotExtensions(baseDir, () => {}).pipe(
            Effect.provideService(HostProcess.Environment, {
              ...process.env,
              T3CODE_RELAY_URL: "https://relay.example.test",
              T3CODE_RELAY_TOKEN: "relay-org-token",
            }),
            Effect.provideService(FetchHttpClient.Fetch, async (input, init) => {
              const url =
                typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
              const method = init?.method ?? "GET";
              relayCalls.push({ method, url });
              if (method === "POST" && url.endsWith("/members")) {
                return jsonResponse({
                  member: { id: "relay-mem-999", joinedAt: "2026-12-22T00:00:00.000Z" },
                });
              }
              return jsonResponse({ ok: true });
            }),
          );

          const org = yield* ext.createOrg({
            name: "Parity Org",
            edition: "team",
            seatLimit: 3,
            ownerEmail: "owner@parity.test",
            actorRole: "owner",
          });
          const owner = org.members.find((m) => m.role === "owner")!;

          // addOrgMember persists relay-assigned member ID ("relay-mem-999")
          const withRelayMember = yield* ext.addOrgMember({
            orgId: org.id,
            email: "bob@parity.test",
            role: "member",
            actorRole: "owner",
          });
          const bob = withRelayMember.members.find((m) => m.email === "bob@parity.test")!;
          expect(bob.id).toBe("relay-mem-999");

          // RBAC: member/viewer cannot mutate org or member roles
          const memberDenied = yield* ext
            .action({
              _tag: "updateOrgMemberRole",
              orgId: org.id,
              memberId: bob.id,
              role: "admin",
              actorMemberId: bob.id,
            })
            .pipe(Effect.exit);
          expect(memberDenied._tag).toBe("Failure");

          // Admin/owner can update role via OpenBotExtensionsAction("updateOrgMemberRole")
          const promoted = yield* ext.action({
            _tag: "updateOrgMemberRole",
            orgId: org.id,
            memberId: bob.id,
            role: "admin",
            actorMemberId: owner.id,
          });
          expect(promoted._tag).toBe("snapshot");
          expect(
            relayCalls.some(
              (c) => c.method === "PATCH" && c.url.endsWith("/members/relay-mem-999"),
            ),
          ).toBe(true);

          // Owner cannot be removed, demoted, or disabled (even by an owner actor)
          const removeOwner = yield* ext
            .action({
              _tag: "removeOrgMember",
              orgId: org.id,
              memberId: owner.id,
              actorMemberId: owner.id,
            })
            .pipe(Effect.exit);
          expect(removeOwner._tag).toBe("Failure");
          const demoteOwner = yield* ext
            .action({
              _tag: "updateOrgMemberRole",
              orgId: org.id,
              memberId: owner.id,
              role: "admin",
              actorMemberId: owner.id,
            })
            .pipe(Effect.exit);
          expect(demoteOwner._tag).toBe("Failure");
          const disableOwner = yield* ext
            .action({
              _tag: "updateOrgMemberDisabled",
              orgId: org.id,
              memberId: owner.id,
              disabled: true,
              actorMemberId: owner.id,
            })
            .pipe(Effect.exit);
          expect(disableOwner._tag).toBe("Failure");

          // Disabling Bob persists across reload and revokes his admin caller RBAC
          yield* ext.action({
            _tag: "updateOrgMemberDisabled",
            orgId: org.id,
            memberId: bob.id,
            disabled: true,
            actorMemberId: owner.id,
          });
          const reloaded = yield* makeBotExtensions(baseDir, () => {});
          const reloadedBob = reloaded
            .snapshot()
            .orgs[0]?.members.find((m) => m.id === "relay-mem-999");
          expect(reloadedBob?.role).toBe("admin");
          expect(reloadedBob?.disabled).toBe(true);

          // Disabled admin is blocked from mutating org
          const disabledCaller = yield* reloaded
            .action({
              _tag: "updateOrg",
              id: org.id,
              name: "Hijacked",
              actorMemberId: bob.id,
            })
            .pipe(Effect.exit);
          expect(disabledCaller._tag).toBe("Failure");

          // Host admin (actorRole: "owner" without an org.members row) can mutate even empty-member orgs
          const emptyOrgRes = yield* reloaded.action({
            _tag: "createOrg",
            name: "Host Admin Org",
          });
          expect(emptyOrgRes._tag).toBe("snapshot");
          const emptyOrg = reloaded.snapshot().orgs.find((o) => o.name === "Host Admin Org")!;
          expect(emptyOrg.members).toHaveLength(0);
          const hostAdminMutated = yield* reloaded.action({
            _tag: "updateOrg",
            id: emptyOrg.id,
            name: "Host Admin Org Renamed",
            actorRole: "owner",
          });
          expect(hostAdminMutated._tag).toBe("snapshot");
          expect(reloaded.snapshot().orgs.find((o) => o.id === emptyOrg.id)?.name).toBe(
            "Host Admin Org Renamed",
          );
          const nonMemberRejected = yield* reloaded
            .action({
              _tag: "updateOrg",
              id: emptyOrg.id,
              name: "Should Fail",
              actorRole: "member",
              actorMemberId: "member-unknown",
            })
            .pipe(Effect.exit);
          expect(nonMemberRejected._tag).toBe("Failure");

          // Non-admin ChannelViewer cannot invoke createOrg via action()
          const nonAdminCreateOrg = yield* reloaded
            .action({ _tag: "createOrg", name: "Unauthorized Org" })
            .pipe(
              Effect.provideService(ChannelViewer, {
                id: "member-nonadmin",
                name: "Member",
                admin: false,
              }),
              Effect.exit,
            );
          expect(nonAdminCreateOrg._tag).toBe("Failure");

          // Async macOS version resolver works without blocking sync calls
          expect(yield* resolveMacosVersionAsync("darwin", { MACOS_VERSION: "15.4.1" })).toBe(
            "15.4.1",
          );
          expect(yield* resolveMacosVersionAsync("darwin", {}, "24.3.0")).toBe("15.3.0");
        }),
      ).pipe(Effect.provide(makeTestLayer("t3-ext-orgs-parity-"))),
  );

  it.effect(
    "webhookRoute enforces org membership fail-closed on hosted sites with org visibility",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-ext-webhook-org-" });
          const ext = yield* makeBotExtensions(baseDir, () => {});
          const org = yield* ext.createOrg({
            name: "Web Org",
            edition: "team",
            seatLimit: 5,
            ownerEmail: "owner@weborg.test",
            actorRole: "owner",
          });
          yield* ext.addOrgMember({
            orgId: org.id,
            email: "member@weborg.test",
            role: "member",
            actorRole: "owner",
          });
          yield* ext.action({
            _tag: "publishSite",
            slug: "org-http-site",
            title: "Org HTTP Site",
            visibility: "org",
            files: [{ path: "index.html", content: "<h1>Org Secret</h1>" }],
          });

          const { layerBotWebhookRoute } = yield* Effect.promise(() => import("./webhookRoute.ts"));
          const { OpenBotChannels } = yield* Effect.promise(() => import("./OpenBotChannels.ts"));
          const sessions: Record<
            string,
            { readonly subject: string; readonly scopes: readonly string[] }
          > = {
            "admin-tok": { subject: "desktop-bootstrap", scopes: [AuthAccessWriteScope] },
            "member-tok": {
              subject: "member@weborg.test",
              scopes: [AuthOrchestrationReadScope],
            },
            "outsider-tok": {
              subject: "outsider@evil.test",
              scopes: [AuthOrchestrationReadScope],
            },
          };
          const fakeAuth = Layer.succeed(EnvironmentAuth.EnvironmentAuth, {
            authenticateHttpRequest: (req: {
              readonly headers: Record<string, string | undefined>;
            }) => {
              const authHeader = req.headers["authorization"] ?? "";
              const token = authHeader.replace(/^Bearer\s+/iu, "");
              const match = sessions[token];
              if (!match) return Effect.fail("unauthorized" as never);
              return Effect.succeed({
                sessionId: "sess-1" as never,
                subject: match.subject,
                method: "bearer-access-token" as const,
                scopes: match.scopes as never,
              });
            },
          } as unknown as EnvironmentAuth.EnvironmentAuth["Service"]);
          const fakeChannels = Layer.succeed(OpenBotChannels, {
            extensions: ext,
            safeMode: { isActive: () => false },
          } as unknown as (typeof OpenBotChannels)["Service"]);

          const { handler, dispose } = HttpRouter.toWebHandler(
            layerBotWebhookRoute.pipe(Layer.provide(Layer.mergeAll(fakeAuth, fakeChannels))),
            { disableLogger: true },
          );
          try {
            const unauth = yield* Effect.promise(() =>
              handler(new Request("http://t3.local/api/openbot/sites/org-http-site/index.html")),
            );
            expect(unauth.status).toBe(401);

            const outsider = yield* Effect.promise(() =>
              handler(
                new Request("http://t3.local/api/openbot/sites/org-http-site/index.html", {
                  headers: { authorization: "Bearer outsider-tok" },
                }),
              ),
            );
            expect(outsider.status).toBe(403);

            const member = yield* Effect.promise(() =>
              handler(
                new Request("http://t3.local/api/openbot/sites/org-http-site/index.html", {
                  headers: { authorization: "Bearer member-tok" },
                }),
              ),
            );
            expect(member.status).toBe(200);
            expect(yield* Effect.promise(() => member.text())).toContain("Org Secret");

            const admin = yield* Effect.promise(() =>
              handler(
                new Request("http://t3.local/api/openbot/sites/org-http-site/index.html", {
                  headers: { authorization: "Bearer admin-tok" },
                }),
              ),
            );
            expect(admin.status).toBe(200);
          } finally {
            yield* Effect.promise(dispose);
          }
        }),
      ).pipe(Effect.provide(makeTestLayer("t3-ext-webhook-org-"))),
  );

  it.effect(
    "exposes pendingSiteApprovals in snapshot and resolves approvals via BotExtensions.action respondHostedSiteApproval",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-ext-site-approval-" });
          const ext = yield* makeBotExtensions(baseDir, () => {});

          // Unknown approval id returns not-found
          const missing = yield* ext
            .action({
              _tag: "respondHostedSiteApproval",
              id: "site-approval-missing",
              approved: true,
            })
            .pipe(Effect.flip);
          expect(missing.reason).toBe("not-found");

          // Approve flow via snapshot + action
          const approveFiber = yield* Effect.forkChild(
            ext.requestHostedSiteApproval({
              action: "publish",
              slug: "docs-site",
              title: "Docs Site",
              botId: "bot-alpha",
            }),
          );
          yield* Effect.yieldNow;
          const pendingSnap = ext.snapshot();
          expect(pendingSnap.pendingSiteApprovals).toHaveLength(1);
          const pendingReq = pendingSnap.pendingSiteApprovals![0]!;
          expect(pendingReq).toMatchObject({
            action: "publish",
            slug: "docs-site",
            title: "Docs Site",
            botId: "bot-alpha",
          });

          const approveRes = yield* ext.action({
            _tag: "respondHostedSiteApproval",
            id: pendingReq.id,
            approved: true,
          });
          expect(approveRes._tag).toBe("snapshot");
          if (approveRes._tag === "snapshot") {
            expect(approveRes.snapshot.pendingSiteApprovals).toEqual([]);
          }
          expect((yield* Fiber.join(approveFiber)).approved).toBe(true);

          // Deny flow via snapshot + action
          const denyFiber = yield* Effect.forkChild(
            ext.requestHostedSiteApproval({
              action: "delete",
              slug: "docs-site",
              title: "Docs Site",
              botId: "bot-alpha",
            }),
          );
          yield* Effect.yieldNow;
          const denyReq = ext.snapshot().pendingSiteApprovals![0]!;
          yield* ext.action({
            _tag: "respondHostedSiteApproval",
            id: denyReq.id,
            approved: false,
          });
          const denyExit = yield* Fiber.await(denyFiber);
          expect(Exit.isFailure(denyExit)).toBe(true);
          expect(ext.snapshot().pendingSiteApprovals).toEqual([]);
        }),
      ).pipe(Effect.provide(makeTestLayer("t3-ext-site-approval-"))),
  );

  it.effect(
    "publishes hosted sites via 3-step resumable /v1/sites/ relay protocol with legacy fallback",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-ext-relay-3step-" });
          const calls: Array<{ method: string; url: string }> = [];
          let failSecondFileOnce = true;

          const threeStepFetch: typeof globalThis.fetch = async (input, init) => {
            const url =
              typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
            const method = init?.method ?? "GET";
            calls.push({ method, url });
            if (method === "POST" && url.endsWith("/v1/sites/")) {
              return new Response(
                JSON.stringify({
                  uploadId: "up-123",
                  expiresAt: "2099-01-01T00:00:00.000Z",
                }),
                { status: 200, headers: { "content-type": "application/json" } },
              );
            }
            if (method === "PUT" && url.includes("/v1/sites/uploads/up-123/file")) {
              if (url.includes("app.js") && failSecondFileOnce) {
                failSecondFileOnce = false;
                return new Response(JSON.stringify({ error: "transient" }), { status: 503 });
              }
              return new Response(JSON.stringify({ ok: true }), {
                status: 200,
                headers: { "content-type": "application/json" },
              });
            }
            if (method === "POST" && url.endsWith("/v1/sites/uploads/up-123/activate")) {
              return new Response(
                JSON.stringify({ url: "https://relay.example/s/resumable-site" }),
                { status: 200, headers: { "content-type": "application/json" } },
              );
            }
            return new Response("not found", { status: 404 });
          };

          const relayEnvLayer = Layer.mergeAll(
            Layer.succeed(HostProcess.Environment, {
              T3CODE_RELAY_URL: "https://relay.example",
              T3CODE_RELAY_TOKEN: "tok-secret-123",
            }),
            Layer.succeed(FetchHttpClient.Fetch, threeStepFetch),
          );

          const ext = yield* makeBotExtensions(baseDir, () => {}).pipe(
            Effect.provide(relayEnvLayer),
          );
          expect(ext.needsHostedSiteApproval()).toBe(true);

          const files = [
            { path: "index.html", content: "<h1>Resumable</h1>" },
            { path: "app.js", content: "console.log('ok');" },
          ];
          // First attempt uploads index.html, fails on app.js -> stays local (remoteSynced: false)
          const first = yield* ext.publishSite({
            slug: "resumable-site",
            title: "Resumable Site",
            files,
          });
          expect(first.remoteSynced).toBe(false);

          // Second attempt resumes same session, skips index.html, uploads app.js, and activates
          const second = yield* ext.publishSite({
            slug: "resumable-site",
            title: "Resumable Site",
            files,
          });
          expect(second.remoteSynced).toBe(true);
          expect(second.url).toBe("https://relay.example/s/resumable-site");
          const indexUploads = calls.filter(
            (call) => call.method === "PUT" && call.url.includes("index.html"),
          );
          expect(indexUploads).toHaveLength(1);

          // Graceful fallback to legacy /v1/openbot/sites when /v1/sites/ returns 404
          const legacyCalls: string[] = [];
          const legacyFetch: typeof globalThis.fetch = async (input, init) => {
            const url =
              typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
            legacyCalls.push(`${init?.method ?? "GET"} ${url}`);
            if (url.endsWith("/v1/sites/")) {
              return new Response("not found", { status: 404 });
            }
            if (url.endsWith("/v1/openbot/sites")) {
              return new Response(
                JSON.stringify({ url: "https://relay.example/legacy/fallback-site" }),
                { status: 200, headers: { "content-type": "application/json" } },
              );
            }
            return new Response("not found", { status: 404 });
          };
          const legacyExt = yield* makeBotExtensions(baseDir, () => {}).pipe(
            Effect.provide(
              Layer.mergeAll(
                Layer.succeed(HostProcess.Environment, {
                  T3CODE_RELAY_URL: "https://relay.example",
                  T3CODE_RELAY_TOKEN: "tok-secret-123",
                }),
                Layer.succeed(FetchHttpClient.Fetch, legacyFetch),
              ),
            ),
          );
          const fallbackSite = yield* legacyExt.publishSite({
            slug: "fallback-site",
            title: "Fallback Site",
            files: [{ path: "index.html", content: "<h1>Legacy</h1>" }],
          });
          expect(fallbackSite.remoteSynced).toBe(true);
          expect(fallbackSite.url).toBe("https://relay.example/legacy/fallback-site");
          expect(legacyCalls).toEqual([
            "POST https://relay.example/v1/sites/",
            "POST https://relay.example/v1/openbot/sites",
          ]);
        }),
      ).pipe(Effect.provide(makeTestLayer("t3-ext-relay-3step-"))),
  );

  it.effect(
    "manages org Ed25519 host keypair (0o600), rotation with dual-signed handover, invites with caps/expiry, and member sessions",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const baseDir = yield* fs.makeTempDirectoryScoped({
            prefix: "t3-openbot-ext-org-sec-",
          });

          // Advance TestClock to a realistic epoch so ISO timestamps are realistic.
          yield* TestClock.adjust(Duration.millis(Date.parse("2026-12-01T12:00:00.000Z")));

          const ext = yield* makeBotExtensions(baseDir, () => {});
          const org = yield* ext.createOrg({
            name: "Security Labs",
            edition: "team",
            seatLimit: 4,
            ownerEmail: "owner@seclabs.test",
            ownerName: "Owner",
            actorRole: "owner",
          });

          // 1. Ed25519 host keypair generated, stored with 0o600, public key exposed, private key never leaked.
          expect(org.hostKeyPublicKey).toContain("BEGIN PUBLIC KEY");
          expect(org.hostKeyFingerprint).toMatch(/^[a-f0-9]{64}$/u);
          expect(org.hostKeyRotatedAt).toBeNull();

          const hostKeysPath = path.join(baseDir, "openbot-extensions", "org-host-keys.json");
          const orgsPath = path.join(baseDir, "openbot-extensions", "orgs.json");
          const hostKeyStat = yield* Effect.promise(() => NodeFSP.stat(hostKeysPath));
          expect(hostKeyStat.mode & 0o777).toBe(0o600);
          const orgsJson = yield* fs.readFileString(orgsPath);
          expect(orgsJson).not.toContain("PRIVATE KEY");
          expect(JSON.stringify(ext.snapshot())).not.toContain("PRIVATE KEY");

          // 2. Host key rotation requires org admin and produces cryptographically valid dual-signed handover.
          const unauthRotate = yield* ext.rotateOrgHostKey({ orgId: org.id }).pipe(Effect.flip);
          expect(unauthRotate.reason).toBe("refused");

          const nonAdmin = yield* ext.addOrgMember({
            orgId: org.id,
            email: "member@seclabs.test",
            displayName: "Regular Member",
            role: "member",
            actorRole: "owner",
          });
          const regularMember = nonAdmin.members.find((m) => m.email === "member@seclabs.test")!;
          const memberRotateDenied = yield* ext
            .rotateOrgHostKey({ orgId: org.id, actorMemberId: regularMember.id })
            .pipe(Effect.flip);
          expect(memberRotateDenied.reason).toBe("refused");

          const rotated = yield* ext.action({
            _tag: "rotateOrgHostKey",
            orgId: org.id,
            actorRole: "owner",
          });
          expect(rotated._tag).toBe("orgHostKeyRotated");
          if (rotated._tag !== "orgHostKeyRotated") throw new Error("expected orgHostKeyRotated");
          expect(rotated.hostKey.publicKey).not.toBe(org.hostKeyPublicKey);
          expect(rotated.hostKey.fingerprint).not.toBe(org.hostKeyFingerprint);
          expect(rotated.hostKey.rotationCount).toBe(1);
          expect(rotated.hostKey.rotatedAt).not.toBeNull();
          expect(rotated.handover.previousPublicKey).toBe(org.hostKeyPublicKey);
          expect(rotated.handover.publicKey).toBe(rotated.hostKey.publicKey);
          expect(verifyOrgHostKeyHandover(rotated.handover)).toBe(true);
          expect(
            verifyOrgHostKeyHandover({
              ...rotated.handover,
              hostId: "tampered-host",
            }),
          ).toBe(false);

          // 3. Invite creation enforces admin role, rejects owner role, and persists securely (0o600).
          const unauthInvite = yield* ext
            .createOrgInvite({ orgId: org.id, role: "member" })
            .pipe(Effect.flip);
          expect(unauthInvite.reason).toBe("refused");

          const ownerRoleInvite = yield* ext
            .createOrgInvite({ orgId: org.id, role: "owner", actorRole: "owner" })
            .pipe(Effect.flip);
          expect(ownerRoleInvite.reason).toBe("refused");

          const emailBoundInvite = yield* ext.action({
            _tag: "createOrgInvite",
            orgId: org.id,
            role: "admin",
            email: "alice@seclabs.test",
            expiresInMs: 60_000,
            maxUses: 1,
            actorRole: "owner",
          });
          expect(emailBoundInvite._tag).toBe("orgInviteCreated");
          if (emailBoundInvite._tag !== "orgInviteCreated") {
            throw new Error("expected orgInviteCreated");
          }
          expect(emailBoundInvite.token.length).toBeGreaterThanOrEqual(32);

          const securityPath = path.join(baseDir, "openbot-extensions", "org-security.json");
          const securityStat = yield* Effect.promise(() => NodeFSP.stat(securityPath));
          expect(securityStat.mode & 0o777).toBe(0o600);
          const securityRaw = yield* fs.readFileString(securityPath);
          expect(securityRaw).not.toContain(emailBoundInvite.token);
          expect(JSON.stringify(ext.snapshot())).not.toContain(emailBoundInvite.token);

          // Wrong email cannot redeem email-bound invite.
          const wrongEmailRedeem = yield* ext
            .redeemOrgInvite({
              token: emailBoundInvite.token,
              email: "wrong@seclabs.test",
            })
            .pipe(Effect.flip);
          expect(wrongEmailRedeem.reason).toBe("refused");

          // Correct email redeems invite, creates member + active session.
          const redeemedAlice = yield* ext.action({
            _tag: "redeemOrgInvite",
            token: emailBoundInvite.token,
            email: "alice@seclabs.test",
            displayName: "Alice Admin",
          });
          expect(redeemedAlice._tag).toBe("orgInviteRedeemed");
          if (redeemedAlice._tag !== "orgInviteRedeemed") {
            throw new Error("expected orgInviteRedeemed");
          }
          expect(redeemedAlice.member.role).toBe("admin");
          expect(redeemedAlice.session.memberEmail).toBe("alice@seclabs.test");
          expect(JSON.stringify(ext.snapshot())).not.toContain(redeemedAlice.sessionToken);

          // Single-use cap rejects second redemption.
          const reuseBlocked = yield* ext
            .redeemOrgInvite({
              token: emailBoundInvite.token,
              email: "alice@seclabs.test",
            })
            .pipe(Effect.flip);
          expect(reuseBlocked.reason).toBe("refused");

          // Multi-use invite respects cap, and revokeOrgInvite blocks remaining uses.
          const multiInvite = yield* ext.createOrgInvite({
            orgId: org.id,
            role: "viewer",
            maxUses: 2,
            expiresInMs: 60_000,
            actorRole: "owner",
          });
          const redeemedBob = yield* ext.redeemOrgInvite({
            token: multiInvite.token,
            email: "bob@seclabs.test",
            displayName: "Bob Viewer",
          });
          expect(redeemedBob.member.role).toBe("viewer");

          yield* ext.action({
            _tag: "revokeOrgInvite",
            orgId: org.id,
            inviteId: multiInvite.invite.id,
            actorRole: "owner",
          });
          const revokedInviteRedeem = yield* ext
            .redeemOrgInvite({
              token: multiInvite.token,
              email: "carol@seclabs.test",
            })
            .pipe(Effect.flip);
          expect(revokedInviteRedeem.reason).toBe("refused");

          // Expiring invite fails after TestClock advances past expiresInMs.
          const shortInvite = yield* ext.createOrgInvite({
            orgId: org.id,
            role: "member",
            expiresInMs: 1_000,
            actorRole: "owner",
          });
          yield* TestClock.adjust(Duration.millis(2_000));
          const expiredRedeem = yield* ext
            .redeemOrgInvite({
              token: shortInvite.token,
              email: "late@seclabs.test",
            })
            .pipe(Effect.flip);
          expect(expiredRedeem.reason).toBe("refused");

          // 4. Member session validation, listing, revocation, and persistence across reload.
          const validatedAlice = ext.validateOrgMemberSession(redeemedAlice.sessionToken, org.id);
          expect(validatedAlice).not.toBeNull();
          expect(validatedAlice?.member.email).toBe("alice@seclabs.test");
          expect(ext.validateOrgMemberSession("invalid-token", org.id)).toBeNull();

          const memberListDenied = yield* ext
            .listOrgMemberSessions({ orgId: org.id, actorMemberId: regularMember.id })
            .pipe(Effect.flip);
          expect(memberListDenied.reason).toBe("refused");

          const listedSessions = yield* ext.action({
            _tag: "listOrgMemberSessions",
            orgId: org.id,
            actorMemberId: redeemedAlice.member.id,
          });
          expect(listedSessions._tag).toBe("orgMemberSessions");
          if (listedSessions._tag !== "orgMemberSessions") {
            throw new Error("expected orgMemberSessions");
          }
          expect(listedSessions.sessions).toHaveLength(2);

          // Revoking Bob's session invalidates his token while keeping Alice's valid.
          yield* ext.action({
            _tag: "revokeOrgMemberSession",
            orgId: org.id,
            sessionId: redeemedBob.session.id,
            actorRole: "owner",
          });
          expect(ext.validateOrgMemberSession(redeemedBob.sessionToken, org.id)).toBeNull();
          expect(ext.validateOrgMemberSession(redeemedAlice.sessionToken, org.id)).not.toBeNull();

          // Reload from disk and verify host key rotation & session validation persisted.
          const reloaded = yield* makeBotExtensions(baseDir, () => {});
          const reloadedOrg = reloaded.snapshot().orgs.find((o) => o.id === org.id);
          expect(reloadedOrg?.hostKeyPublicKey).toBe(rotated.hostKey.publicKey);
          expect(reloadedOrg?.hostKeyFingerprint).toBe(rotated.hostKey.fingerprint);
          expect(
            reloaded.validateOrgMemberSession(redeemedAlice.sessionToken, org.id),
          ).not.toBeNull();
          expect(reloaded.validateOrgMemberSession(redeemedBob.sessionToken, org.id)).toBeNull();

          // Disabling Alice automatically revokes her active session.
          yield* reloaded.updateOrgMemberDisabled({
            orgId: org.id,
            memberId: redeemedAlice.member.id,
            disabled: true,
            actorRole: "owner",
          });
          expect(reloaded.validateOrgMemberSession(redeemedAlice.sessionToken, org.id)).toBeNull();
        }).pipe(
          Effect.provideService(HostProcess.Environment, {
            ...process.env,
            T3CODE_RELAY_URL: "",
          }),
        ),
      ).pipe(Effect.provide(makeTestLayer("t3-ext-org-sec-"))),
  );

  it.effect(
    "serves authenticated admin-checked GET and POST /api/openbot/computer-activity with secret redaction",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const baseDir = yield* fs.makeTempDirectoryScoped({
            prefix: "t3-openbot-computer-activity-http-",
          });
          const capturesDir = path.join(baseDir, "userdata", "openbot-captures");
          yield* fs.makeDirectory(capturesDir, { recursive: true });
          yield* fs.writeFile(
            path.join(capturesDir, "capture-001.png"),
            new Uint8Array([137, 80, 78, 71]),
          );

          const recordedActivities: Array<{
            memberId?: string;
            sessionId?: string;
            idleSeconds: number;
          }> = [];
          const ext = yield* makeBotExtensions(baseDir, () => {});
          const { layerBotWebhookRoute } = yield* Effect.promise(() => import("./webhookRoute.ts"));
          const { OpenBotChannels } = yield* Effect.promise(() => import("./OpenBotChannels.ts"));
          const sessions: Record<
            string,
            { readonly subject: string; readonly scopes: readonly string[] }
          > = {
            "admin-tok": { subject: "desktop-bootstrap", scopes: [AuthAccessWriteScope] },
            "member-tok": { subject: "member-1", scopes: [AuthOrchestrationReadScope] },
          };
          const fakeAuth = Layer.succeed(EnvironmentAuth.EnvironmentAuth, {
            authenticateHttpRequest: (req: {
              readonly headers: Record<string, string | undefined>;
            }) => {
              const token = (req.headers["authorization"] ?? "").replace(/^Bearer\s+/iu, "");
              const match = sessions[token];
              if (!match) return Effect.fail("unauthorized" as never);
              return Effect.succeed({
                sessionId: "sess-http" as never,
                subject: match.subject,
                method: "bearer-access-token" as const,
                scopes: match.scopes as never,
              });
            },
          } as unknown as EnvironmentAuth.EnvironmentAuth["Service"]);

          const fakeChannels = Layer.succeed(OpenBotChannels, {
            extensions: ext,
            safeMode: { isActive: () => false },
            bots: {
              all: () => [{ id: "bot-ops", name: "Ops Bot" }],
            },
            computerUse: {
              snapshot: () => ({
                enabled: true,
                platform: "darwin",
                supported: true,
                status: "ready",
                statusMessage: null,
                permissions: [],
                restartRequired: false,
                waylandInputRefused: false,
                cuaDriverAvailable: true,
                cuaDriverPath: "/usr/local/bin/cua",
                allowScreenCapture: true,
                allowInputControl: true,
                browserProfileAccess: false,
                keepAwake: true,
                emergencyStopped: false,
                targetApp: "Terminal --token sk-secret1234567890abcdef",
                idleSeconds: 12,
                activeAgentSessions: [{ agentId: "bot-ops", lastCallAt: 1_765_000_000_000 }],
                lastClientActivity: {
                  memberId: "desktop-bootstrap",
                  sessionId: "sess-http",
                  idleSeconds: 12,
                  recordedAt: "2026-12-20T10:00:00.000Z",
                },
                macAutomationRules: [],
              }),
              recordClientActivity: (input: {
                memberId?: string;
                sessionId?: string;
                idleSeconds: number;
              }) => {
                recordedActivities.push(input);
                return Effect.succeed({
                  phones: true,
                  idleSeconds: input.idleSeconds,
                  recordedAt: "2026-12-20T10:00:05.000Z",
                });
              },
            },
            clientComputer: {
              snapshot: () => ({
                devices: [
                  {
                    id: "dev-1",
                    name: "MacBook Pro",
                    platform: "darwin",
                    home: "/Users/alice",
                    shell: "/bin/zsh",
                    access: "ask",
                    computerUse: true,
                    memberId: "member-1",
                    sessionId: "sess-1",
                    status: "connected",
                    connectedAt: "2026-12-20T09:00:00.000Z",
                    lastSeenAt: "2026-12-20T10:00:00.000Z",
                    displays: [{ id: "main", width: 2560, height: 1440, primary: true }],
                  },
                ],
                sessions: [
                  {
                    tapId: "tap-1",
                    serverId: "local",
                    serverName: "Local Host",
                    agentId: "bot-ops",
                    agentName: "Ops Bot",
                    agentColor: null,
                    computerId: "dev-1",
                    active: true,
                    stopped: false,
                    startedAt: "2026-12-20T09:30:00.000Z",
                  },
                ],
                remoteComputerUseAvailable: true,
                remoteComputerUseActive: true,
              }),
            },
            adminPolicies: {
              listAudit: () => ({
                entries: [
                  {
                    id: "aud-1",
                    at: "2026-12-20T09:55:00.000Z",
                    actor: "bot-ops",
                    action: "computer.captureScreen",
                    target: "bot-ops",
                    summary: "Captured window with Authorization: Bearer supersecretvalue12345",
                    outcome: "succeeded",
                  },
                ],
                total: 1,
              }),
            },
          } as unknown as (typeof OpenBotChannels)["Service"]);

          const testConfig = ServerConfig.layerTest(process.cwd(), baseDir).pipe(
            Layer.provideMerge(NodeServices.layer),
          );
          const { handler, dispose } = HttpRouter.toWebHandler(
            layerBotWebhookRoute.pipe(
              Layer.provide(Layer.mergeAll(fakeAuth, fakeChannels, testConfig)),
            ),
            { disableLogger: true },
          );
          try {
            const unauth = yield* Effect.promise(() =>
              handler(new Request("http://t3.local/api/openbot/computer-activity")),
            );
            expect(unauth.status).toBe(401);

            const nonAdminGet = yield* Effect.promise(() =>
              handler(
                new Request("http://t3.local/api/openbot/computer-activity", {
                  headers: { authorization: "Bearer member-tok" },
                }),
              ),
            );
            expect(nonAdminGet.status).toBe(403);

            const nonAdminPost = yield* Effect.promise(() =>
              handler(
                new Request("http://t3.local/api/openbot/computer-activity", {
                  method: "POST",
                  headers: {
                    authorization: "Bearer member-tok",
                    "content-type": "application/json",
                  },
                  body: JSON.stringify({ idleSeconds: 5 }),
                }),
              ),
            );
            expect(nonAdminPost.status).toBe(403);

            const badPost = yield* Effect.promise(() =>
              handler(
                new Request("http://t3.local/api/openbot/computer-activity", {
                  method: "POST",
                  headers: {
                    authorization: "Bearer admin-tok",
                    "content-type": "application/json",
                  },
                  body: JSON.stringify({ idleSeconds: -1 }),
                }),
              ),
            );
            expect(badPost.status).toBe(400);

            const goodPost = yield* Effect.promise(() =>
              handler(
                new Request("http://t3.local/api/openbot/computer-activity", {
                  method: "POST",
                  headers: {
                    authorization: "Bearer admin-tok",
                    "content-type": "application/json",
                  },
                  body: JSON.stringify({ idleSeconds: 15 }),
                }),
              ),
            );
            expect(goodPost.status).toBe(200);
            expect(recordedActivities).toHaveLength(1);
            expect(recordedActivities[0]?.idleSeconds).toBe(15);

            const adminGet = yield* Effect.promise(() =>
              handler(
                new Request("http://t3.local/api/openbot/computer-activity", {
                  headers: { authorization: "Bearer admin-tok" },
                }),
              ),
            );
            expect(adminGet.status).toBe(200);
            const reportText = yield* Effect.promise(() => adminGet.text());
            expect(reportText).not.toContain("sk-secret1234567890abcdef");
            expect(reportText).not.toContain("supersecretvalue12345");
            const report = JSON.parse(reportText) as {
              readonly totals: {
                readonly activeComputerUseSessions: number;
                readonly connectedClientDevices: number;
                readonly activeClientComputerSessions: number;
                readonly recentActions: number;
                readonly recentScreenshots: number;
                readonly activeAgents: number;
              };
              readonly agentSummaries: ReadonlyArray<{ readonly agentId: string }>;
            };
            expect(report.totals.activeComputerUseSessions).toBe(1);
            expect(report.totals.connectedClientDevices).toBe(1);
            expect(report.totals.activeClientComputerSessions).toBe(1);
            expect(report.totals.recentActions).toBe(1);
            expect(report.totals.recentScreenshots).toBe(2);
            expect(report.totals.activeAgents).toBe(1);
            expect(report.agentSummaries[0]?.agentId).toBe("bot-ops");
          } finally {
            yield* Effect.promise(dispose);
          }
        }),
      ).pipe(Effect.provide(makeTestLayer("t3-ext-computer-activity-http-"))),
  );
});
