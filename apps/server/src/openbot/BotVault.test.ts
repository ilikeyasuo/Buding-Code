import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { redactSecrets } from "@t3tools/openbot-vendor";
import {
  passwordManagerFailure,
  type RuntimeTarget,
} from "@t3tools/openbot-vendor/password-managers";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import { type BotVaultRemoteHostBridge, LINK_CARD_ID_PREFIX, makeBotVault } from "./BotVault.ts";

const vaultDepsAt = (
  baseDir: string,
  overrides?: {
    readonly platform?: NodeJS.Platform;
    readonly arch?: NodeJS.Architecture;
  },
) =>
  ServerSecretStore.layer.pipe(
    Layer.provideMerge(ServerConfig.layerTest(baseDir, baseDir)),
    Layer.provideMerge(
      Layer.mergeAll(
        NodeServices.layer,
        FetchHttpClient.layer,
        SecureRandom.layerWebCrypto,
        Layer.succeed(HostProcess.Platform, overrides?.platform ?? "darwin"),
        Layer.succeed(HostProcess.Architecture, overrides?.arch ?? "arm64"),
        Layer.succeed(HostProcess.Hostname, "t3-test-host"),
      ),
    ),
  );

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

describe("BotVault Stripe Link, scope separation, and Proton Pass fallback", () => {
  it.effect(
    "completes Stripe Link OAuth device flow, provisions virtual cards, resolves fill_card secrets, refreshes tokens, and redacts PAN/tokens",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-link-wallet-" });
          let nowMs = 1_700_000_000_000;
          const openedUrls: string[] = [];
          const revokedTokens: string[] = [];
          const revoked = yield* Deferred.make<void>();
          let tokenPollCount = 0;
          let spendPollCount = 0;
          let currentAccessToken = "link_access_initial_secret_token";
          let refreshCount = 0;

          const linkFetch = async (url: string, init: RequestInit): Promise<Response> => {
            if (url === "https://login.link.com/device/code") {
              const form = new URLSearchParams(String(init.body ?? ""));
              expect(form.get("scope")).toBe("userinfo:read payment_methods.agentic");
              expect(form.get("connection_label")).toBe("OpenBot on t3-test-host");
              return jsonResponse({
                device_code: "dev_code_001",
                verification_uri_complete: "https://login.link.com/device?code=ABCD",
                expires_in: 300,
                interval: 1,
              });
            }
            if (url === "https://login.link.com/device/token") {
              const form = new URLSearchParams(String(init.body ?? ""));
              if (form.get("grant_type") === "refresh_token") {
                refreshCount += 1;
                currentAccessToken = "link_access_refreshed_secret_token";
                return jsonResponse({
                  access_token: currentAccessToken,
                  refresh_token: "link_refresh_rotated_secret_token",
                  expires_in: 3600,
                });
              }
              tokenPollCount += 1;
              if (tokenPollCount === 1) {
                return jsonResponse({ error: "authorization_pending" }, 400);
              }
              if (tokenPollCount === 2) {
                return jsonResponse({ error: "slow_down" }, 400);
              }
              return jsonResponse({
                access_token: currentAccessToken,
                refresh_token: "link_refresh_initial_secret_token",
                expires_in: 120,
              });
            }
            if (url === "https://login.link.com/device/revoke") {
              const form = new URLSearchParams(String(init.body ?? ""));
              revokedTokens.push(form.get("token") ?? "");
              Deferred.doneUnsafe(revoked, Exit.void);
              return jsonResponse({});
            }
            const authHeader = new Headers(init.headers).get("Authorization");
            if (authHeader !== `Bearer ${currentAccessToken}`) {
              return jsonResponse({ error: "invalid_token" }, 401);
            }
            if (url === "https://api.link.com/userinfo") {
              return jsonResponse({ email: "buyer@link.example" });
            }
            if (url === "https://api.link.com/payment-details") {
              return jsonResponse({
                payment_details: [
                  { id: "pm_backup", is_default: false },
                  { id: "pm_primary", is_default: true },
                ],
              });
            }
            if (url === "https://api.link.com/spend_requests" && init.method === "POST") {
              const payload = JSON.parse(String(init.body ?? "{}")) as Record<string, unknown>;
              expect(payload.payment_details).toBe("pm_primary");
              expect(payload.credential_type).toBe("card");
              expect(payload.currency).toBe("usd");
              return jsonResponse({
                id: "sr_001",
                status: "created",
                merchant_url: "https://shop.acme.example/checkout",
              });
            }
            if (url === "https://api.link.com/spend_requests/sr_001/request_approval") {
              return jsonResponse({
                approval_link: "https://approve.link.com/spend/sr_001",
              });
            }
            if (url === "https://api.link.com/spend_requests/sr_001") {
              spendPollCount += 1;
              if (spendPollCount === 1) {
                return jsonResponse({ error: "temporary_unavailable" }, 503);
              }
              return jsonResponse({
                id: "sr_001",
                status: "approved",
                merchant_url: "https://shop.acme.example/checkout",
              });
            }
            if (url === "https://api.link.com/spend_requests/sr_001?include=card") {
              return jsonResponse({
                id: "sr_001",
                status: "approved",
                merchant_url: "https://shop.acme.example/checkout",
                card: {
                  number: "4111222233334444",
                  cvc: "842",
                  brand: "Visa",
                  exp_month: 11,
                  exp_year: 2028,
                  valid_until: DateTime.formatIso(DateTime.makeUnsafe(nowMs + 10 * 60_000)),
                  billing_address: { name: "Ada Lovelace" },
                },
              });
            }
            return jsonResponse({ error: "unexpected_route" }, 404);
          };

          yield* Effect.gen(function* () {
            const connected = yield* Deferred.make<void>();
            const vault = yield* makeBotVault(baseDir, () => {}, {
              linkFetch,
              linkOpenExternal: async (url) => {
                openedUrls.push(url);
              },
              linkPollIntervalMs: 0,
              linkApprovalPollMs: 0,
              now: () => nowMs,
            });
            const stop = vault.linkAccount.onChanged((status) => {
              if (status.state === "connected") {
                Deferred.doneUnsafe(connected, Exit.void);
              }
            });

            // 1. Real OAuth device flow transitions pending -> connected
            yield* vault.action({ _tag: "linkAccountConnect" });
            yield* Deferred.await(connected);
            stop();
            expect(openedUrls).toContain("https://login.link.com/device?code=ABCD");
            expect(vault.snapshot().linkAccount).toEqual({
              state: "connected",
              email: "buyer@link.example",
              error: null,
            });

            // Encrypted storage must not contain plaintext tokens or email
            const rawStored = yield* fs.readFileString(
              path.join(baseDir, "openbot-link-account-v1.json"),
            );
            expect(rawStored).not.toContain("link_access_initial_secret_token");
            expect(rawStored).not.toContain("buyer@link.example");
            expect(redactSecrets("leak link_access_initial_secret_token")).not.toContain(
              "link_access_initial_secret_token",
            );

            // Spoofing connected state via linkAccountSetStatus is refused
            const spoofErr = yield* vault
              .action({
                _tag: "linkAccountSetStatus",
                state: "connected",
                email: "spoof@evil.example",
              })
              .pipe(Effect.flip);
            expect(spoofErr.reason).toBe("refused");

            // 2. Proactive token refresh triggers when access token enters 60s refresh margin
            nowMs += 70_000;
            const payment = yield* vault.requestLinkPayment({
              agentId: "bot-buyer",
              amount: 4900,
              currency: "USD",
              merchantName: "Acme Shop",
              merchantUrl: "https://shop.acme.example/checkout",
              context:
                "Buying 1 annual developer seat on Acme Shop as explicitly approved by the user for the workspace.",
            });
            expect(refreshCount).toBe(1);
            expect(openedUrls).toContain("https://approve.link.com/spend/sr_001");
            expect(payment).toMatchObject({
              status: "approved",
              cardId: `${LINK_CARD_ID_PREFIX}sr_001`,
              brand: "Visa",
              last4: "4444",
              expMonth: 11,
              expYear: 2028,
            });
            // Virtual PAN must be registered for redaction (plain, spaced, dashed)
            expect(redactSecrets("pan 4111222233334444")).not.toContain("4111222233334444");
            expect(redactSecrets("pan 4111 2222 3333 4444")).not.toContain("4111 2222 3333 4444");

            // 3. fill_card zero-exposure resolution works on sibling merchant subdomain (sameSite)
            const resolved = yield* vault.resolveZeroExposureCard({
              itemId: `${LINK_CARD_ID_PREFIX}sr_001`,
              website: "https://checkout.acme.example/pay",
              agentId: "bot-buyer",
            });
            expect(resolved.brand).toBe("visa");
            expect(resolved.last4).toBe("4444");
            expect(resolved.injectValues).toEqual({
              number: "4111222233334444",
              nameOnCard: "Ada Lovelace",
              expMonth: 11,
              expYear: 2028,
              securityCode: "842",
            });

            // 4. Cross-origin payment frame (e.g. js.stripe.com) prompts owner approval
            const pendingFrameFill = yield* Effect.forkChild(
              vault.resolveZeroExposureCard({
                itemId: `${LINK_CARD_ID_PREFIX}sr_001`,
                website: "https://checkout.acme.example/pay",
                frames: ["https://checkout.acme.example", "https://js.stripe.com"],
                agentId: "bot-buyer",
              }),
            );
            yield* Effect.yieldNow;
            const pendingReq = vault.snapshot().pendingSecretRequests[0];
            expect(pendingReq?.kind).toBe("card");
            expect(pendingReq?.reason).toContain("js.stripe.com");
            yield* vault.action({
              _tag: "respondSecretRequest",
              requestId: pendingReq!.id,
              approved: true,
            });
            const frameResolved = yield* Fiber.join(pendingFrameFill);
            expect(frameResolved.injectValues.number).toBe("4111222233334444");

            // 5. Freshly reloaded vault resolves link:<id> directly via live Link API
            const restarted = yield* makeBotVault(baseDir, () => {}, {
              linkFetch,
              linkOpenExternal: async () => {},
              now: () => nowMs,
            });
            expect(restarted.snapshot().linkAccount).toEqual({
              state: "connected",
              email: "buyer@link.example",
              error: null,
            });
            const liveResolved = yield* restarted.resolveZeroExposureCard({
              itemId: `${LINK_CARD_ID_PREFIX}sr_001`,
              website: "https://shop.acme.example",
              agentId: "bot-buyer",
            });
            expect(liveResolved.injectValues.number).toBe("4111222233334444");

            // 6. Disconnect clears persisted file and revokes refresh token
            yield* restarted.action({ _tag: "linkAccountDisconnect" });
            expect(restarted.snapshot().linkAccount?.state).toBe("disconnected");
            yield* Deferred.await(revoked);
            expect(revokedTokens).toContain("link_refresh_rotated_secret_token");
          }).pipe(Effect.provide(vaultDepsAt(baseDir)));
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "cancels pending Link device flow via linkAccountSetStatus(disconnected) and marks account expired on invalid_grant refresh",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-link-cancel-" });
          let nowMs = 1_700_000_000_000;
          let failRefresh = false;

          const linkFetch = async (url: string, init: RequestInit): Promise<Response> => {
            if (url === "https://login.link.com/device/code") {
              return jsonResponse({
                device_code: "dev_cancel_001",
                verification_uri_complete: "https://login.link.com/device?code=WAIT",
                expires_in: 300,
                interval: 1,
              });
            }
            if (url === "https://login.link.com/device/token") {
              const form = new URLSearchParams(String(init.body ?? ""));
              if (form.get("grant_type") === "refresh_token") {
                return jsonResponse({ error: "invalid_grant" }, 400);
              }
              if (!failRefresh) {
                return jsonResponse({ error: "authorization_pending" }, 400);
              }
              return jsonResponse({
                access_token: "link_short_lived_token",
                refresh_token: "link_revoked_refresh_token",
                expires_in: 30,
              });
            }
            if (url === "https://api.link.com/userinfo") {
              return jsonResponse({ email: "expiring@link.example" });
            }
            return jsonResponse({ error: "unexpected" }, 404);
          };

          yield* Effect.gen(function* () {
            const vault = yield* makeBotVault(baseDir, () => {}, {
              linkFetch,
              linkOpenExternal: async () => {},
              linkPollIntervalMs: 0,
              now: () => nowMs,
            });
            yield* vault.action({ _tag: "linkAccountConnect" });
            expect(vault.snapshot().linkAccount?.state).toBe("pending");
            expect(vault.linkAccount.pendingVerificationUrl()).toBe(
              "https://login.link.com/device?code=WAIT",
            );

            // Cancel via linkAccountSetStatus("disconnected") aborts pending OAuth flow
            yield* vault.action({ _tag: "linkAccountSetStatus", state: "disconnected" });
            expect(vault.snapshot().linkAccount?.state).toBe("disconnected");
            expect(vault.linkAccount.pendingVerificationUrl()).toBeNull();

            // Connect then trigger invalid_grant refresh -> transitions to expired
            failRefresh = true;
            const connected = yield* Deferred.make<void>();
            const stop = vault.linkAccount.onChanged((status) => {
              if (status.state === "connected") {
                Deferred.doneUnsafe(connected, Exit.void);
              }
            });
            yield* vault.action({ _tag: "linkAccountConnect" });
            yield* Deferred.await(connected);
            stop();

            nowMs += 40_000;
            const failedPay = yield* vault
              .requestLinkPayment({
                agentId: "bot-a",
                amount: 1000,
                merchantName: "Acme",
                merchantUrl: "https://acme.example/checkout",
                context:
                  "Paying for an API credit top-up on Acme as requested by the user for testing expiration.",
              })
              .pipe(Effect.flip);
            expect(failedPay.reason).toBe("refused");
            expect(vault.snapshot().linkAccount?.state).toBe("expired");
          }).pipe(Effect.provide(vaultDepsAt(baseDir)));
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "separates local-device and host vault scopes and delegates remote host actions with capability checks and secret redaction",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-vault-scopes-" });
          const remoteCalls: string[] = [];
          const supportedCaps = new Set<string>(["vault:v4"]);

          const remoteHost: BotVaultRemoteHostBridge = {
            supportsCapability: (_serverId, cap) => supportedCaps.has(cap),
            list: (serverId) =>
              Effect.sync(() => {
                remoteCalls.push(`list:${serverId}`);
                return {
                  status: "ready",
                  items: [],
                  agentScope: true,
                  bitwarden: { connected: false, connecting: false, serverUrl: null, error: null },
                  onePasswordInstallHint: null,
                  protonPass: {
                    connected: false,
                    signingIn: false,
                    cliAvailable: false,
                    installingCli: false,
                    canInstallCli: false,
                    signInUrl: null,
                    vaultNames: [],
                    loginCount: null,
                    account: null,
                    vaultName: null,
                    error: null,
                  },
                  pendingSecretRequests: [],
                };
              }),
            save: (serverId) =>
              Effect.sync(() => {
                remoteCalls.push(`save:${serverId}`);
                return {
                  status: "ready",
                  items: [],
                  agentScope: true,
                  bitwarden: { connected: false, connecting: false, serverUrl: null, error: null },
                  onePasswordInstallHint: null,
                  protonPass: {
                    connected: false,
                    signingIn: false,
                    cliAvailable: false,
                    installingCli: false,
                    canInstallCli: false,
                    signInUrl: null,
                    vaultNames: [],
                    loginCount: null,
                    account: null,
                    vaultName: null,
                    error: null,
                  },
                  pendingSecretRequests: [],
                };
              }),
            delete: (serverId, id) =>
              Effect.sync(() => {
                remoteCalls.push(`delete:${serverId}:${id}`);
                return {
                  status: "ready",
                  items: [],
                  agentScope: true,
                  bitwarden: { connected: false, connecting: false, serverUrl: null, error: null },
                  onePasswordInstallHint: null,
                  protonPass: {
                    connected: false,
                    signingIn: false,
                    cliAvailable: false,
                    installingCli: false,
                    canInstallCli: false,
                    signInUrl: null,
                    vaultNames: [],
                    loginCount: null,
                    account: null,
                    vaultName: null,
                    error: null,
                  },
                  pendingSecretRequests: [],
                };
              }),
            reveal: (serverId) =>
              Effect.sync(() => {
                remoteCalls.push(`reveal:${serverId}`);
                return "remote-revealed-super-secret-value";
              }),
            codes: (serverId) =>
              Effect.sync(() => {
                remoteCalls.push(`codes:${serverId}`);
                return { codes: [{ id: "1", code: "123456", period: 30, remainingMs: 15_000 }] };
              }),
            importCsv: (serverId) =>
              Effect.sync(() => {
                remoteCalls.push(`importCsv:${serverId}`);
                return {
                  imported: 1,
                  skipped: 0,
                  snapshot: {
                    status: "ready",
                    items: [],
                    agentScope: true,
                    bitwarden: {
                      connected: false,
                      connecting: false,
                      serverUrl: null,
                      error: null,
                    },
                    onePasswordInstallHint: null,
                    protonPass: {
                      connected: false,
                      signingIn: false,
                      cliAvailable: false,
                      installingCli: false,
                      canInstallCli: false,
                      signInUrl: null,
                      vaultNames: [],
                      loginCount: null,
                      account: null,
                      vaultName: null,
                      error: null,
                    },
                    pendingSecretRequests: [],
                  },
                };
              }),
            reset: (serverId) =>
              Effect.sync(() => {
                remoteCalls.push(`reset:${serverId}`);
                return {
                  status: "ready",
                  items: [],
                  agentScope: true,
                  bitwarden: { connected: false, connecting: false, serverUrl: null, error: null },
                  onePasswordInstallHint: null,
                  protonPass: {
                    connected: false,
                    signingIn: false,
                    cliAvailable: false,
                    installingCli: false,
                    canInstallCli: false,
                    signInUrl: null,
                    vaultNames: [],
                    loginCount: null,
                    account: null,
                    vaultName: null,
                    error: null,
                  },
                  pendingSecretRequests: [],
                };
              }),
          };

          yield* Effect.gen(function* () {
            const vault = yield* makeBotVault(baseDir, () => {}, {
              separateLocalVault: true,
              remoteHost,
            });

            // 1. Local-device items stay isolated from host vault items & host reset
            yield* vault.scopedAction("local", {
              _tag: "save",
              item: {
                kind: "apiKey",
                id: null,
                name: "PERSONAL_LOCAL_KEY",
                key: "sk-local-device-only-secret",
                notes: "Local only",
                agents: null,
              },
            });
            expect(vault.localSnapshot().agentScope).toBe(false);
            expect(vault.localSnapshot().items).toHaveLength(1);
            expect(vault.snapshot().items).toHaveLength(0);
            expect(redactSecrets("leak sk-local-device-only-secret")).not.toContain(
              "sk-local-device-only-secret",
            );

            yield* vault.scopedAction("host", {
              _tag: "save",
              item: {
                kind: "apiKey",
                id: null,
                name: "HOST_AGENT_KEY",
                key: "sk-host-agent-secret",
                notes: "Host scoped",
                agents: null,
              },
            });
            expect(vault.snapshot().items).toHaveLength(1);
            expect(vault.localSnapshot().items).toHaveLength(1);

            yield* vault.scopedAction("host", { _tag: "reset" });
            expect(vault.snapshot().items).toHaveLength(0);
            expect(vault.localSnapshot().items).toHaveLength(1);

            // 2. Local scope refuses remote serverId and host-only provider actions
            const remoteLocalErr = yield* vault
              .scopedAction("local", { _tag: "reload" }, "srv-remote")
              .pipe(Effect.flip);
            expect(remoteLocalErr.reason).toBe("refused");

            const hostOnlyErr = yield* vault
              .scopedAction("local", { _tag: "linkAccountStatus" })
              .pipe(Effect.flip);
            expect(hostOnlyErr.reason).toBe("refused");

            // 3. Remote host delegation respects capabilities & registers revealed/saved secrets
            const noV3Codes = yield* vault.scopedAction("host", { _tag: "codes" }, "srv-remote");
            expect(noV3Codes).toEqual({ _tag: "codes", codes: [] });

            const noImportErr = yield* vault
              .scopedAction(
                "host",
                { _tag: "importCsv", csv: "url,username,password\nhttps://a.test,u,p\n" },
                "srv-remote",
              )
              .pipe(Effect.flip);
            expect(noImportErr.reason).toBe("refused");

            supportedCaps.add("vault:v3");
            supportedCaps.add("vault-import:v1");
            const v3Codes = yield* vault.scopedAction("host", { _tag: "codes" }, "srv-remote");
            expect(v3Codes._tag).toBe("codes");
            if (v3Codes._tag === "codes") {
              expect(v3Codes.codes).toHaveLength(1);
            }

            const revealed = yield* vault.scopedAction(
              "host",
              { _tag: "reveal", id: "item-1", field: "password" },
              "srv-remote",
            );
            expect(revealed).toEqual({
              _tag: "secret",
              value: "remote-revealed-super-secret-value",
            });
            expect(redactSecrets("leak remote-revealed-super-secret-value")).not.toContain(
              "remote-revealed-super-secret-value",
            );
            expect(remoteCalls).toContain("codes:srv-remote");
            expect(remoteCalls).toContain("reveal:srv-remote");
          }).pipe(Effect.provide(vaultDepsAt(baseDir)));
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "falls back across architectures for Proton Pass CLI install (darwin arm64 -> x64 Rosetta, win32 arm64 -> x64) and gives manual download instructions on unsupported OS/arch",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;

          // 1. darwin/arm64 falls back to darwin-x64 (Rosetta) when arm64 install fails
          const macDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-pp-mac-" });
          const macTargets: RuntimeTarget[] = [];
          yield* Effect.gen(function* () {
            const vault = yield* makeBotVault(macDir, () => {}, {
              protonPassInstallCli: ({ target }) => {
                macTargets.push(target);
                if (target === "darwin-arm64") {
                  return Effect.fail(passwordManagerFailure("arm64 download failed"));
                }
                return Effect.succeed("/managed/pass-cli-x64");
              },
            });
            expect(vault.snapshot().protonPass.canInstallCli).toBe(true);
            const res = yield* vault.action({ _tag: "protonPassInstallCli" });
            expect(res._tag).toBe("state");
            expect(macTargets).toEqual(["darwin-arm64", "darwin-x64"]);
            expect(vault.snapshot().protonPass.cliAvailable).toBe(true);
          }).pipe(Effect.provide(vaultDepsAt(macDir, { platform: "darwin", arch: "arm64" })));

          // 2. win32/arm64 maps to win32-x64 emulation build
          const winDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-pp-win-" });
          const winTargets: RuntimeTarget[] = [];
          yield* Effect.gen(function* () {
            const vault = yield* makeBotVault(winDir, () => {}, {
              protonPassInstallCli: ({ target }) => {
                winTargets.push(target);
                return Effect.succeed("C:\\managed\\pass-cli.exe");
              },
            });
            expect(vault.snapshot().protonPass.canInstallCli).toBe(true);
            yield* vault.action({ _tag: "protonPassInstallCli" });
            expect(winTargets).toEqual(["win32-x64"]);
          }).pipe(Effect.provide(vaultDepsAt(winDir, { platform: "win32", arch: "arm64" })));

          // 3. Unmapped OS/arch (freebsd/x64) reports clear manual download instructions
          const bsdDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-pp-bsd-" });
          yield* Effect.gen(function* () {
            const vault = yield* makeBotVault(bsdDir, () => {});
            expect(vault.snapshot().protonPass.canInstallCli).toBe(false);
            const err = yield* vault.action({ _tag: "protonPassInstallCli" }).pipe(Effect.flip);
            expect(err.reason).toBe("refused");
            expect(err.message).toContain("freebsd/x64");
            expect(err.message).toContain("https://protonpass.github.io/pass-cli/");
            expect(err.message).toContain("cliPath");
          }).pipe(Effect.provide(vaultDepsAt(bsdDir, { platform: "freebsd", arch: "x64" })));
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );
});
