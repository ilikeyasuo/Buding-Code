import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { handleCrmTool, redactSecrets } from "@t3tools/openbot-vendor";
import {
  OnePasswordConnectorService,
  PasswordManagersService,
  ProtonPassDriver,
} from "@t3tools/openbot-vendor/password-managers";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Result from "effect/Result";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import { VAULT_CSV_LIMIT, makeBotVault } from "./BotVault.ts";
import { OpenBotChannels } from "./OpenBotChannels.ts";
import { channelsAt, designBot } from "./OpenBotChannels.testkit.ts";

describe("OpenBot Vault and CRM", () => {
  it.effect(
    "stores encrypted vault items, generates 2FA codes, imports CSV, and syncs API keys to bots",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-vault-" });

          const outcome = yield* Effect.gen(function* () {
            const { vault, webhooks, bots } = yield* OpenBotChannels;
            bots.upsert(designBot);

            const savedKey = yield* vault.action({
              _tag: "save",
              item: {
                kind: "apiKey",
                id: null,
                name: "STRIPE_API_KEY",
                key: "sk_test_vault_secret_123",
                notes: "Payments key",
                agents: null,
              },
            });
            expect(savedKey._tag).toBe("state");

            const savedLogin = yield* vault.action({
              _tag: "save",
              item: {
                kind: "login",
                id: null,
                website: "https://github.com",
                username: "dana@example.com",
                password: "super-secret-password",
                notes: "Bot account",
                twoStepKey: "JBSWY3DPEHPK3PXP",
                agents: [designBot.id],
              },
            });
            expect(savedLogin._tag).toBe("state");

            const apiKeyItem = vault.snapshot().items.find((item) => item.kind === "apiKey");
            const loginItem = vault.snapshot().items.find((item) => item.kind === "login");
            expect(apiKeyItem?.kind).toBe("apiKey");
            expect(loginItem?.kind).toBe("login");

            const revealed = yield* vault.action({
              _tag: "reveal",
              id: apiKeyItem!.id,
              field: "key",
            });
            expect(revealed).toEqual({ _tag: "secret", value: "sk_test_vault_secret_123" });

            const totp = yield* vault.action({ _tag: "codes" });
            expect(totp._tag).toBe("codes");
            if (totp._tag === "codes") {
              expect(totp.codes).toHaveLength(1);
              expect(totp.codes[0]?.id).toBe(loginItem!.id);
              expect(totp.codes[0]?.code).toMatch(/^\d{6}$/);
            }

            const botKeys = yield* webhooks.keys.list(designBot.id);
            const imported = yield* vault.action({
              _tag: "importCsv",
              csv: "url,username,password,notes\nhttps://example.org,alice,pass1234,imported\n",
            });

            return { botKeys, imported, count: vault.snapshot().items.length };
          }).pipe(Effect.scoped, Effect.provide(channelsAt(baseDir)));

          expect(outcome.botKeys.some((entry) => entry.name === "STRIPE_API_KEY")).toBe(true);
          expect(outcome.imported._tag).toBe("imported");
          if (outcome.imported._tag === "imported") {
            expect(outcome.imported.imported).toBe(1);
          }
          expect(outcome.count).toBe(3);
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("manages CRM customers, payments, and bot proposals with approval gating", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-crm-" });

        const outcome = yield* Effect.gen(function* () {
          const { crm, bots } = yield* OpenBotChannels;
          bots.upsert(designBot);
          const person = { kind: "person" as const, id: "local", name: "You" };

          // Disabled by default: bot calls are refused until enabled.
          const blocked = yield* handleCrmTool(
            "crm_find",
            {},
            crm.handle,
            designBot.id,
            "thread-1",
            (text) => text,
          );
          expect(blocked?.success).toBe(false);

          yield* crm.action({ _tag: "setSettings", enabled: true }, person);
          yield* crm.action(
            {
              _tag: "apply",
              change: { kind: "agent-access", agentIds: [designBot.id] },
            },
            person,
          );
          const created = yield* crm.action(
            {
              _tag: "apply",
              change: {
                kind: "customer-create",
                customer: {
                  name: "Acme Corp",
                  contactName: "Ada",
                  contactEmail: "ada@acme.test",
                  currency: "USD",
                },
              },
            },
            person,
          );
          expect(created).toEqual({ _tag: "applied", ok: true, id: expect.any(String) });
          const customerId = created._tag === "applied" ? created.id! : "";

          // Bot proposes an update; owner approves it.
          const proposed = yield* handleCrmTool(
            "crm_propose",
            {
              change: {
                kind: "customer-update",
                customerId,
                patch: { notes: "Upgraded to annual plan" },
              },
              reason: "Customer confirmed annual billing in chat",
            },
            crm.handle,
            designBot.id,
            "thread-1",
            (text) => text,
          );
          expect(proposed?.success).toBe(true);

          const beforeApproval = yield* crm.snapshot();
          expect(beforeApproval.overview.proposals).toHaveLength(1);
          const proposalId = beforeApproval.overview.proposals[0]!.id;

          yield* crm.action(
            {
              _tag: "apply",
              change: { kind: "proposal-decide", proposalId, approve: true },
            },
            person,
          );

          const afterApproval = yield* crm.action({ _tag: "customers" }, person);
          const finalOverview = yield* crm.snapshot();
          return { afterApproval, proposalsLeft: finalOverview.overview.proposals.length };
        }).pipe(Effect.scoped, Effect.provide(channelsAt(baseDir)));

        expect(outcome.proposalsLeft).toBe(0);
        expect(outcome.afterApproval._tag).toBe("customers");
        if (outcome.afterApproval._tag === "customers") {
          expect(outcome.afterApproval.customers[0]?.name).toBe("Acme Corp");
          expect(outcome.afterApproval.customers[0]?.notes).toBe("Upgraded to annual plan");
        }
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "coordinates zero-exposure secret approval queue for existing items, manual secrets with saveToVault, and denials",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-secret-queue-" });

          yield* Effect.gen(function* () {
            const { vault, bots } = yield* OpenBotChannels;
            bots.upsert(designBot);

            yield* vault.action({
              _tag: "save",
              item: {
                kind: "login",
                id: null,
                website: "https://dashboard.example.com",
                username: "owner@example.com",
                password: "vault-password-99",
                notes: "",
                agents: [designBot.id],
              },
            });
            const existingLogin = vault.snapshot().items.find((item) => item.kind === "login");
            expect(existingLogin).toBeDefined();

            // 1. Approve with existing vault item
            const existingWaiter = yield* Effect.forkChild(
              vault.requestSecretApproval({
                kind: "login",
                agentId: designBot.id,
                website: "https://dashboard.example.com",
                label: "dashboard.example.com",
                reason: "Sign in to dashboard",
                fields: ["username", "password"],
              }),
            );
            yield* Effect.yieldNow;

            const pending1 = vault.snapshot().pendingSecretRequests;
            expect(pending1).toHaveLength(1);
            expect(pending1[0]?.status).toBe("pending");
            expect(pending1[0]?.label).toBe("dashboard.example.com");

            yield* vault.action({
              _tag: "respondSecretRequest",
              requestId: pending1[0]!.id,
              approved: true,
              itemId: existingLogin!.id,
            });
            const approvedExisting = yield* Fiber.join(existingWaiter);
            expect(approvedExisting.approved).toBe(true);
            expect(approvedExisting.itemId).toBe(existingLogin!.id);
            expect(vault.snapshot().pendingSecretRequests).toHaveLength(0);

            // 2. Approve manual API key with saveToVault: true via resolveApprovedApiKey
            const apiKeyWaiter = yield* Effect.forkChild(
              vault.resolveApprovedApiKey({
                name: "LINEAR_API_KEY",
                reason: "Sync Linear issues",
                agentId: designBot.id,
              }),
            );
            yield* Effect.yieldNow;

            const pending2 = vault.snapshot().pendingSecretRequests;
            expect(pending2).toHaveLength(1);
            expect(pending2[0]?.kind).toBe("apiKey");

            yield* vault.action({
              _tag: "respondSecretRequest",
              requestId: pending2[0]!.id,
              approved: true,
              manualSecret: "lin_api_secret_value_1234",
              saveToVault: true,
            });
            const resolvedKey = yield* Fiber.join(apiKeyWaiter);
            expect(resolvedKey.name).toBe("LINEAR_API_KEY");
            expect(resolvedKey.value).toBe("lin_api_secret_value_1234");
            expect(resolvedKey.masked).toBe("lin_••••1234");
            expect(resolvedKey.source).toBe("vault");
            expect(resolvedKey.itemId).not.toBeNull();
            expect(
              vault
                .snapshot()
                .items.some((item) => item.kind === "apiKey" && item.name === "LINEAR_API_KEY"),
            ).toBe(true);

            // 3. Denied request rejects cleanly
            const deniedWaiter = yield* Effect.forkChild(
              vault
                .requestSecretApproval({
                  kind: "login",
                  agentId: designBot.id,
                  website: "https://bank.example.com",
                  label: "bank.example.com",
                  reason: "Sign in to bank",
                })
                .pipe(Effect.result),
            );
            yield* Effect.yieldNow;

            const pending3 = vault.snapshot().pendingSecretRequests;
            expect(pending3).toHaveLength(1);

            yield* vault.action({
              _tag: "respondSecretRequest",
              requestId: pending3[0]!.id,
              approved: false,
            });
            const deniedOutcome = yield* Fiber.join(deniedWaiter);
            expect(Result.isFailure(deniedOutcome)).toBe(true);
            expect(vault.snapshot().pendingSecretRequests).toHaveLength(0);
          }).pipe(Effect.scoped, Effect.provide(channelsAt(baseDir)));
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "gates resolveZeroExposureCard behind fillSites approval and returns masked last4 summary",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-card-fill-" });

          yield* Effect.gen(function* () {
            const { vault, bots } = yield* OpenBotChannels;
            bots.upsert(designBot);

            yield* vault.action({
              _tag: "save",
              item: {
                kind: "card",
                id: null,
                label: "Company Visa",
                nameOnCard: "Ada Lovelace",
                number: "4242424242424242",
                expMonth: 12,
                expYear: 2030,
                securityCode: "987",
                billingContactId: null,
                agents: [designBot.id],
              },
            });
            const cardItem = vault.snapshot().items.find((item) => item.kind === "card");
            expect(cardItem?.kind).toBe("card");

            // Unapproved site blocks and enqueues approval request
            const cardWaiter = yield* Effect.forkChild(
              vault.resolveZeroExposureCard({
                itemId: cardItem!.id,
                website: "https://checkout.acme.test/pay",
                agentId: designBot.id,
              }),
            );
            yield* Effect.yieldNow;

            const pending = vault.snapshot().pendingSecretRequests;
            expect(pending).toHaveLength(1);
            expect(pending[0]?.kind).toBe("card");
            expect(pending[0]?.website).toBe("https://checkout.acme.test");

            // Approving allows fill and adds site to fillSites
            yield* vault.action({
              _tag: "respondSecretRequest",
              requestId: pending[0]!.id,
              approved: true,
              itemId: cardItem!.id,
            });

            const filled = yield* Fiber.join(cardWaiter);
            const { injectValues, ...safeSummary } = filled;
            const { itemId: _itemId, ...summaryWithoutId } = safeSummary;
            expect(safeSummary.brand).toBe("visa");
            expect(safeSummary.last4).toBe("4242");
            expect(JSON.stringify(summaryWithoutId)).not.toContain("4242424242424242");
            expect(JSON.stringify(summaryWithoutId)).not.toContain("987");
            expect(injectValues.number).toBe("4242424242424242");
            expect(injectValues.securityCode).toBe("987");

            // Card fillSites now includes the approved origin; subsequent call resolves immediately
            const updatedCard = vault.snapshot().items.find((item) => item.id === cardItem!.id);
            expect(updatedCard?.kind).toBe("card");
            if (updatedCard?.kind === "card") {
              expect(updatedCard.fillSites).toContain("https://checkout.acme.test");
            }

            const secondFill = yield* vault.resolveZeroExposureCard({
              itemId: cardItem!.id,
              website: "https://checkout.acme.test/confirm",
              agentId: designBot.id,
            });
            expect(secondFill.last4).toBe("4242");
            expect(vault.snapshot().pendingSecretRequests).toHaveLength(0);
          }).pipe(Effect.scoped, Effect.provide(channelsAt(baseDir)));
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "handles Proton Pass status, configure, and disconnect gracefully when pass-cli is absent",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-protonpass-" });

          yield* Effect.gen(function* () {
            const { vault } = yield* OpenBotChannels;

            const configured = yield* vault.action({
              _tag: "protonPassConfigure",
              vaultName: "Work Vault",
              cliPath: "nonexistent-pass-cli-binary-xyz",
            });
            expect(configured._tag).toBe("state");
            if (configured._tag === "state") {
              expect(configured.snapshot.protonPass.cliAvailable).toBe(false);
              expect(configured.snapshot.protonPass.connected).toBe(false);
              expect(configured.snapshot.protonPass.vaultName).toBe("Work Vault");
              expect(configured.snapshot.protonPass.error).toContain(
                "nonexistent-pass-cli-binary-xyz",
              );
            }

            const statusResult = yield* vault.action({ _tag: "protonPassStatus" });
            expect(statusResult._tag).toBe("state");
            if (statusResult._tag === "state") {
              expect(statusResult.snapshot.protonPass.cliAvailable).toBe(false);
              expect(statusResult.snapshot.protonPass.connected).toBe(false);
            }

            const syncResult = yield* vault.action({ _tag: "protonPassSync" }).pipe(Effect.result);
            expect(Result.isFailure(syncResult)).toBe(true);

            const disconnected = yield* vault.action({ _tag: "protonPassDisconnect" });
            expect(disconnected._tag).toBe("state");
            if (disconnected._tag === "state") {
              expect(disconnected.snapshot.protonPass.connected).toBe(false);
              expect(disconnected.snapshot.protonPass.vaultName).toBeNull();
              expect(disconnected.snapshot.protonPass.error).toBeNull();
            }

            const opCheck = yield* vault.action({ _tag: "onePasswordInstallCheck" });
            expect(opCheck._tag).toBe("state");
            if (opCheck._tag === "state") {
              const hint = opCheck.snapshot.onePasswordInstallHint;
              expect(hint === null || typeof hint === "string").toBe(true);
            }
          }).pipe(Effect.scoped, Effect.provide(channelsAt(baseDir)));
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "wires vendored OnePasswordConnectorService and ProtonPassDriver through PasswordVaultRouter",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const baseDir = yield* fs.makeTempDirectoryScoped({
            prefix: "t3-openbot-password-managers-",
          });

          yield* Effect.gen(function* () {
            const { vault, bots } = yield* OpenBotChannels;
            bots.upsert(designBot);

            expect(vault.onePassword).toBeInstanceOf(OnePasswordConnectorService);
            expect(vault.passwordManagers).toBeInstanceOf(PasswordManagersService);
            expect(vault.protonPass).toBeInstanceOf(ProtonPassDriver);

            const pmList = vault.passwordManagers.list();
            expect(pmList.map((entry) => entry.manager)).toEqual(["protonpass"]);
            const pmRoutes = vault.passwordManagers.routes();
            expect(pmRoutes.map((route) => route.prefix)).toEqual(["proton:"]);

            const initial = vault.snapshot();
            expect(initial.onePassword?.connected).toBe(false);
            expect(initial.onePassword?.installingCli).toBe(false);
            expect(initial.protonPass.connected).toBe(false);
            expect(initial.protonPass.installingCli).toBe(false);
            expect(initial.protonPass.signingIn).toBe(false);

            // Disconnected external sources return null cleanly through PasswordVaultRouter.
            expect(
              yield* vault.logins.secretFor(
                "1password:missing-id",
                "https://example.com",
                "password",
                designBot.id,
              ),
            ).toBeNull();
            expect(
              yield* vault.logins.secretFor(
                "proton:share:item",
                "https://example.com",
                "password",
                designBot.id,
              ),
            ).toBeNull();

            // Local vault logins route through the same PasswordVaultRouter alongside external managers.
            yield* vault.action({
              _tag: "save",
              item: {
                kind: "login",
                id: null,
                website: "https://routed.example.com",
                username: "dana@routed.example.com",
                password: "routed-secret-password",
                notes: "",
                twoStepKey: "JBSWY3DPEHPK3PXP",
                agents: [designBot.id],
              },
            });
            const routed = yield* vault.logins.loginsFor(
              "https://routed.example.com",
              designBot.id,
            );
            expect(routed).toHaveLength(1);
            expect(routed?.[0]?.id.startsWith("vault:")).toBe(true);
            expect(
              yield* vault.logins.secretFor(
                routed![0]!.id,
                "https://routed.example.com",
                "password",
                designBot.id,
              ),
            ).toBe("routed-secret-password");
            const routedTotp = yield* vault.logins.secretFor(
              routed![0]!.id,
              "https://routed.example.com",
              "totp",
              designBot.id,
            );
            expect(routedTotp).toMatch(/^\d{6}$/);

            // ProtonPassDriver rejects malformed access keys through PasswordManagersService.
            const invalidKey = yield* vault
              .action({ _tag: "protonPassConnect", key: "not-a-proton-access-key" })
              .pipe(Effect.result);
            expect(Result.isFailure(invalidKey)).toBe(true);

            const cancelled = yield* vault.action({ _tag: "protonPassCancel" });
            expect(cancelled._tag).toBe("state");
            const opDisconnected = yield* vault.action({ _tag: "onePasswordDisconnect" });
            expect(opDisconnected._tag).toBe("state");
          }).pipe(Effect.scoped, Effect.provide(channelsAt(baseDir)));
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "writes secrets to isolated 0o600 files, returns zero-exposure login metadata, and enforces agentIds scope",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-vault-sec-" });

          yield* Effect.gen(function* () {
            const { vault, bots } = yield* OpenBotChannels;
            bots.upsert(designBot);

            const isolated = yield* vault.writeSecretToIsolatedFile(
              "STRIPE_SECRET/KEY",
              "sk_live_never_expose_to_llm",
            );
            expect(isolated.path).toContain("vault-secrets");
            expect(isolated.path).toContain("stripe_secret-key-");
            expect(yield* fs.readFileString(isolated.path)).toBe("sk_live_never_expose_to_llm");
            const stat = yield* fs.stat(isolated.path);
            const platform = yield* HostProcess.Platform;
            if (platform !== "win32") {
              expect(stat.mode & 0o777).toBe(0o600);
            }

            // Save login using agentIds alias scoped only to designBot
            yield* vault.action({
              _tag: "save",
              item: {
                kind: "login",
                id: null,
                website: "https://console.acme.test",
                username: "admin@acme.test",
                password: "ultra-secret-password-value",
                notes: "",
                twoStepKey: "JBSWY3DPEHPK3PXP",
                agentIds: [designBot.id],
              },
            });

            const metadata = yield* vault.lookupLoginMetadata(
              "https://console.acme.test/login",
              designBot.id,
            );
            expect(metadata).toHaveLength(1);
            expect(metadata[0]).toEqual({
              id: expect.any(String),
              title: "https://console.acme.test",
              site: "https://console.acme.test",
              username: "admin@acme.test",
              hasPassword: true,
              hasTwoStep: true,
              provider: "vault",
            });
            expect(JSON.stringify(metadata)).not.toContain("ultra-secret-password-value");

            // Another agent outside the scope sees no login metadata or credentials
            const otherMeta = yield* vault.lookupLoginMetadata(
              "https://console.acme.test/login",
              "code",
            );
            expect(otherMeta).toEqual([]);
            const otherLookup = yield* vault.lookupLogin("https://console.acme.test/login", "code");
            expect(otherLookup).toBeNull();

            // Internal CDP autofill lookup returns credentials for the allowed agent
            const resolved = yield* vault.lookupLogin(
              "https://console.acme.test/login",
              designBot.id,
            );
            expect(resolved?.username).toBe("admin@acme.test");
            expect(resolved?.injectValues.password).toBe("ultra-secret-password-value");
            expect(resolved?.injectValues.totp).toMatch(/^\d{6}$/);
          }).pipe(Effect.scoped, Effect.provide(channelsAt(baseDir)));
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );

  const vaultDepsAt = (baseDir: string) =>
    ServerSecretStore.layer.pipe(
      Layer.provideMerge(ServerConfig.layerTest(baseDir, baseDir)),
      Layer.provideMerge(
        Layer.mergeAll(NodeServices.layer, FetchHttpClient.layer, SecureRandom.layerWebCrypto),
      ),
    );

  it.effect(
    "persists Proton Pass vaultName/cliPath across restarts and forwards them to ProtonPassDriver CLI",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const baseDir = yield* fs.makeTempDirectoryScoped({
            prefix: "t3-openbot-protonpass-persist-",
          });
          const fakeCliPath = path.join(baseDir, "custom-pass-cli");
          yield* fs.writeFileString(fakeCliPath, "#!/bin/sh\n");

          const cliCalls: Array<{
            readonly executable: string;
            readonly args: ReadonlyArray<string>;
            readonly vaultEnv: string | undefined;
          }> = [];
          const cliCalled = Deferred.makeUnsafe<void>();
          const protonPassRunCli = async (
            executable: string,
            args: readonly string[],
            runOpts: { readonly env: Record<string, string> },
          ) => {
            cliCalls.push({
              executable,
              args: [...args],
              vaultEnv: runOpts.env.PROTON_PASS_VAULT_NAME,
            });
            Deferred.doneUnsafe(cliCalled, Effect.void);
            return { code: 1, stdout: "", stderr: "mock-stop" };
          };

          yield* Effect.gen(function* () {
            const vault = yield* makeBotVault(baseDir, () => {}, { protonPassRunCli });
            const configured = yield* vault.action({
              _tag: "protonPassConfigure",
              vaultName: "Team Vault",
              cliPath: fakeCliPath,
            });
            expect(configured._tag).toBe("state");
            if (configured._tag === "state") {
              expect(configured.snapshot.protonPass.vaultName).toBe("Team Vault");
              expect(configured.snapshot.protonPass.cliAvailable).toBe(true);
            }
          }).pipe(Effect.scoped, Effect.provide(vaultDepsAt(baseDir)));

          // Restart vault on the same state directory: config is restored from encrypted storage
          // and forwarded into ProtonPassDriver CLI invocations.
          yield* Effect.gen(function* () {
            const vault = yield* makeBotVault(baseDir, () => {}, { protonPassRunCli });
            expect(vault.snapshot().protonPass.vaultName).toBe("Team Vault");
            expect(vault.snapshot().protonPass.cliAvailable).toBe(true);

            yield* vault
              .action({ _tag: "protonPassConnect", key: "pst_test123::secret456" })
              .pipe(Effect.result);
            yield* Deferred.await(cliCalled);
            expect(cliCalls.length).toBeGreaterThan(0);
            expect(cliCalls[0]?.executable).toBe(fakeCliPath);
            expect(cliCalls[0]?.vaultEnv).toBe("Team Vault");

            yield* vault.action({ _tag: "protonPassDisconnect" });
            expect(vault.snapshot().protonPass.vaultName).toBeNull();
          }).pipe(Effect.scoped, Effect.provide(vaultDepsAt(baseDir)));

          // After disconnect, persisted config is cleared on the next restart.
          yield* Effect.gen(function* () {
            const vault = yield* makeBotVault(baseDir, () => {}, { protonPassRunCli });
            expect(vault.snapshot().protonPass.vaultName).toBeNull();
          }).pipe(Effect.scoped, Effect.provide(vaultDepsAt(baseDir)));
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "connects Bitwarden via local CLI session through BitwardenConnectorService and handles 1Password multi-account choose-account and openApp",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const baseDir = yield* fs.makeTempDirectoryScoped({
            prefix: "t3-openbot-bw-op-cli-",
          });
          const bwInvocations: Array<{
            readonly args: ReadonlyArray<string>;
            readonly session: string | undefined;
          }> = [];
          let shouldSucceed = false;

          const runBitwardenCli = (
            _executable: string,
            args: readonly string[],
            env: Readonly<Record<string, string>>,
          ) =>
            Effect.sync(() => {
              bwInvocations.push({ args: [...args], session: env.BW_SESSION });
              if (!shouldSucceed) {
                return { code: 1, stdout: "", stderr: "Invalid BW_SESSION key" };
              }
              if (args[0] === "sync") {
                return { code: 0, stdout: "Syncing complete.", stderr: "" };
              }
              if (args[0] === "list" && args[1] === "folders") {
                return {
                  code: 0,
                  stdout: JSON.stringify([{ id: "folder-shared", name: "Shared with OpenBot" }]),
                  stderr: "",
                };
              }
              if (args[0] === "list" && args[1] === "items") {
                return { code: 0, stdout: "[]", stderr: "" };
              }
              return { code: 1, stdout: "", stderr: "unexpected args" };
            });

          const openedUrls: string[] = [];
          yield* Effect.gen(function* () {
            const vault = yield* makeBotVault(baseDir, () => {}, {
              runBitwardenCli,
              onePasswordFindCli: () => Effect.succeed(["/usr/local/bin/op"]),
              onePasswordRunCli: async (_exec, args) => {
                if (args[0] === "--version") return "2.30.0\n";
                if (args[0] === "account" && args[1] === "list") {
                  return JSON.stringify([
                    {
                      account_uuid: "acc-1",
                      email: "a@one.test",
                      url: "https://one.1password.com",
                    },
                    {
                      account_uuid: "acc-2",
                      email: "b@two.test",
                      url: "https://two.1password.com",
                    },
                  ]);
                }
                return "[]";
              },
              onePasswordOpenExternal: async (url) => {
                openedUrls.push(url);
              },
            });

            const failed = yield* vault
              .action({
                _tag: "bitwardenConnectCli",
                sessionKey: "bad-session",
                serverUrl: "https://vault.acme.test",
              })
              .pipe(Effect.result);
            expect(Result.isFailure(failed)).toBe(true);
            expect(vault.snapshot().bitwarden.connected).toBe(false);

            shouldSucceed = true;
            const connected = yield* vault.action({
              _tag: "bitwardenConnectCli",
              sessionKey: "good-session-key",
            });
            expect(connected._tag).toBe("state");
            if (connected._tag === "state") {
              expect(connected.snapshot.bitwarden.connected).toBe(true);
              expect(connected.snapshot.bitwarden.error).toBeNull();
            }
            // Must pass BW_SESSION via env, NEVER --session on argv.
            expect(bwInvocations.every((call) => !call.args.includes("--session"))).toBe(true);
            expect(bwInvocations.some((call) => call.session === "good-session-key")).toBe(true);

            // bitwardenRefresh performs a real CLI sync instead of only reading disk.
            const beforeRefreshCount = bwInvocations.length;
            yield* vault.action({ _tag: "bitwardenRefresh" });
            expect(bwInvocations.length).toBeGreaterThan(beforeRefreshCount);
            expect(bwInvocations.slice(beforeRefreshCount).some((c) => c.args[0] === "sync")).toBe(
              true,
            );

            // 1Password desktop connect with multiple accounts returns choose-account cleanly (no error).
            const opConnect = yield* vault.action({ _tag: "onePasswordDesktopConnect" });
            expect(opConnect._tag).toBe("state");
            if (opConnect._tag === "state") {
              const op = opConnect.snapshot.onePassword;
              expect(op?.state).toBe("choose-account");
              expect(op?.error).toBeNull();
              expect(op?.appIntegration).toBe(true);
              expect(op?.accounts).toHaveLength(2);
            }
            yield* vault.action({ _tag: "onePasswordOpenApp" });
            expect(openedUrls).toEqual(["onepassword://"]);

            const opCancel = yield* vault.action({ _tag: "onePasswordDesktopCancel" });
            expect(opCancel._tag).toBe("state");
            if (opCancel._tag === "state") {
              expect(opCancel.snapshot.onePassword?.connecting).toBe(false);
              expect(opCancel.snapshot.onePassword?.state).toBe("disconnected");
            }

            yield* vault.action({ _tag: "bitwardenDisconnect" });
            expect(vault.snapshot().bitwarden.connected).toBe(false);
          }).pipe(Effect.scoped, Effect.provide(vaultDepsAt(baseDir)));
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "cleans up expired vault-secrets files by TTL and removes remaining temp secrets on scope shutdown",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const baseDir = yield* fs.makeTempDirectoryScoped({
            prefix: "t3-openbot-vault-ttl-",
          });
          let virtualNow = 0;

          const remainingPath = yield* Effect.gen(function* () {
            const vault = yield* makeBotVault(baseDir, () => {}, {
              now: () => virtualNow,
            });

            const first = yield* vault.writeSecretToIsolatedFile("OLD_TOKEN", "secret-old");
            const firstStat = yield* fs.stat(first.path);
            const firstMtime = Option.isSome(firstStat.mtime) ? firstStat.mtime.value.getTime() : 0;

            // Within 30-minute TTL: kept.
            virtualNow = firstMtime + 5 * 60_000;
            expect(yield* vault.cleanupExpiredSecrets(30 * 60_000)).toEqual({ removed: 0 });
            expect(yield* fs.exists(first.path)).toBe(true);

            // Past 30-minute TTL: deleted.
            virtualNow = firstMtime + 31 * 60_000;
            expect(yield* vault.cleanupExpiredSecrets(30 * 60_000)).toEqual({ removed: 1 });
            expect(yield* fs.exists(first.path)).toBe(false);

            // Write a fresh secret that should be purged when the vault scope closes.
            const second = yield* vault.writeSecretToIsolatedFile("FRESH_TOKEN", "secret-fresh");
            expect(yield* fs.exists(second.path)).toBe(true);
            return second.path;
          }).pipe(Effect.scoped, Effect.provide(vaultDepsAt(baseDir)));

          expect(yield* fs.exists(remainingPath)).toBe(false);
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "enforces local login origin matching and autofill policy (exact, subdomains, never) on resolveLoginById",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const baseDir = yield* fs.makeTempDirectoryScoped({
            prefix: "t3-openbot-vault-origin-",
          });

          yield* Effect.gen(function* () {
            const { vault, bots } = yield* OpenBotChannels;
            bots.upsert(designBot);

            // 1. Default exact autofill rejects cross-origin and subdomain lookups by itemId.
            yield* vault.action({
              _tag: "save",
              item: {
                kind: "login",
                id: null,
                website: "https://bank.example.com",
                username: "alice@example.com",
                password: "exact-password-1",
                notes: "",
                autofill: "exact",
                agents: [designBot.id],
              },
            });
            const exactLogin = vault
              .snapshot()
              .items.find((item) => item.kind === "login" && item.website.includes("bank"));
            expect(exactLogin).toBeDefined();

            expect(
              yield* vault.resolveZeroExposureLogin({
                itemId: exactLogin!.id,
                agentId: designBot.id,
                website: "https://bank.example.com/login",
              }),
            ).toMatchObject({
              username: "alice@example.com",
              injectValues: { password: "exact-password-1" },
            });

            expect(
              (yield* vault
                .resolveZeroExposureLogin({
                  itemId: exactLogin!.id,
                  agentId: designBot.id,
                  website: "https://evil.example.com/phish",
                })
                .pipe(Effect.flip)).reason,
            ).toBe("refused");

            expect(
              (yield* vault
                .resolveZeroExposureLogin({
                  itemId: exactLogin!.id,
                  agentId: designBot.id,
                  website: "https://sub.bank.example.com/login",
                })
                .pipe(Effect.flip)).reason,
            ).toBe("refused");

            // 2. anywhere autofill allows subdomain but still blocks unrelated origins.
            yield* vault.action({
              _tag: "save",
              item: {
                kind: "login",
                id: null,
                website: "https://portal.example.org",
                username: "bob@example.org",
                password: "sub-password-2",
                notes: "",
                autofill: "anywhere",
                agents: [designBot.id],
              },
            });
            const subLogin = vault
              .snapshot()
              .items.find((item) => item.kind === "login" && item.website.includes("portal"));
            expect(
              yield* vault.resolveZeroExposureLogin({
                itemId: subLogin!.id,
                agentId: designBot.id,
                website: "https://app.portal.example.org/auth",
              }),
            ).toMatchObject({
              username: "bob@example.org",
              injectValues: { password: "sub-password-2" },
            });
            expect(
              (yield* vault
                .resolveZeroExposureLogin({
                  itemId: subLogin!.id,
                  agentId: designBot.id,
                  website: "https://other.unrelated.net",
                })
                .pipe(Effect.flip)).reason,
            ).toBe("refused");

            // 3. never autofill blocks even exact-origin resolution.
            yield* vault.action({
              _tag: "save",
              item: {
                kind: "login",
                id: null,
                website: "https://locked.example.net",
                username: "carol@example.net",
                password: "never-password-3",
                notes: "",
                autofill: "never",
                agents: [designBot.id],
              },
            });
            const neverLogin = vault
              .snapshot()
              .items.find((item) => item.kind === "login" && item.website.includes("locked"));
            expect(
              (yield* vault
                .resolveZeroExposureLogin({
                  itemId: neverLogin!.id,
                  agentId: designBot.id,
                  website: "https://locked.example.net/login",
                })
                .pipe(Effect.flip)).reason,
            ).toBe("refused");
          }).pipe(Effect.scoped, Effect.provide(channelsAt(baseDir)));
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "routes Bitwarden CLI session items strictly from Shared with OpenBot with reprompt and HTTPS enforcement",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-bw-cli-" });
          yield* Effect.gen(function* () {
            const validId = "11111111-1111-1111-1111-111111111111";
            const repromptId = "22222222-2222-2222-2222-222222222222";
            const httpId = "33333333-3333-3333-3333-333333333333";
            const otherFolderId = "44444444-4444-4444-4444-444444444444";
            const bwItems = [
              {
                id: validId,
                type: 1,
                name: "Acme Portal",
                folderId: "folder-shared",
                reprompt: 0,
                login: {
                  username: "ops@acme.test",
                  password: "bw-super-secret",
                  totp: "JBSWY3DPEHPK3PXP",
                  uris: [{ uri: "https://portal.acme.test/login" }],
                },
              },
              {
                id: repromptId,
                type: 1,
                name: "Reprompted",
                folderId: "folder-shared",
                reprompt: 1,
                login: {
                  username: "reprompt@acme.test",
                  password: "nope",
                  uris: [{ uri: "https://portal.acme.test/login" }],
                },
              },
              {
                id: httpId,
                type: 1,
                name: "Insecure HTTP",
                folderId: "folder-shared",
                reprompt: 0,
                login: {
                  username: "http@acme.test",
                  password: "nope",
                  uris: [{ uri: "http://portal.acme.test/login" }],
                },
              },
              {
                id: otherFolderId,
                type: 1,
                name: "Personal Vault Item",
                folderId: "folder-private",
                reprompt: 0,
                login: {
                  username: "private@acme.test",
                  password: "nope",
                  uris: [{ uri: "https://portal.acme.test/login" }],
                },
              },
            ];
            const linkConnectedDeferred = yield* Deferred.make<void>();
            const linkFetch = async (url: string): Promise<Response> => {
              if (url === "https://login.link.com/device/code") {
                return new Response(
                  JSON.stringify({
                    device_code: "dev_code_ct9",
                    verification_uri_complete: "https://login.link.com/verify?code=CT9",
                    expires_in: 600,
                    interval: 1,
                  }),
                  { status: 200, headers: { "Content-Type": "application/json" } },
                );
              }
              if (url === "https://login.link.com/device/token") {
                return new Response(
                  JSON.stringify({
                    access_token: "link_at_ct9_secret",
                    refresh_token: "link_rt_ct9_secret",
                    expires_in: 3600,
                  }),
                  { status: 200, headers: { "Content-Type": "application/json" } },
                );
              }
              if (url === "https://api.link.com/userinfo") {
                return new Response(JSON.stringify({ email: "alice@example.com" }), {
                  status: 200,
                  headers: { "Content-Type": "application/json" },
                });
              }
              if (url === "https://login.link.com/device/revoke") {
                return new Response(JSON.stringify({}), {
                  status: 200,
                  headers: { "Content-Type": "application/json" },
                });
              }
              return new Response(JSON.stringify({ error: "not_found" }), { status: 404 });
            };
            const vault = yield* makeBotVault(baseDir, () => {}, {
              linkFetch,
              linkOpenExternal: async () => {},
              linkPollIntervalMs: 0,
              runBitwardenCli: (_bin, args) =>
                Effect.sync(() => {
                  if (args[0] === "sync") {
                    return { code: 0, stdout: "", stderr: "" };
                  }
                  if (args[0] === "list" && args[1] === "folders") {
                    return {
                      code: 0,
                      stdout: JSON.stringify([
                        { id: "folder-shared", name: "Shared with OpenBot" },
                        { id: "folder-private", name: "Personal" },
                      ]),
                      stderr: "",
                    };
                  }
                  if (args[0] === "list" && args[1] === "items") {
                    const folderIdx = args.indexOf("--folderid");
                    const wantedFolder = folderIdx >= 0 ? args[folderIdx + 1] : null;
                    const filtered = wantedFolder
                      ? bwItems.filter((item) => item.folderId === wantedFolder)
                      : bwItems;
                    return { code: 0, stdout: JSON.stringify(filtered), stderr: "" };
                  }
                  if (args[0] === "get" && args[1] === "item") {
                    const foundItem = bwItems.find((item) => item.id === args[2]);
                    return foundItem
                      ? { code: 0, stdout: JSON.stringify(foundItem), stderr: "" }
                      : { code: 1, stdout: "", stderr: "not found" };
                  }
                  return { code: 1, stdout: "", stderr: "unexpected args" };
                }),
            });
            yield* vault.action({
              _tag: "bitwardenConnectCli",
              sessionKey: "test-bw-session-key",
            });
            expect(vault.snapshot().bitwarden.connected).toBe(true);

            // Only the valid Shared with OpenBot + HTTPS + reprompt=0 item is returned.
            const found = yield* vault.logins.loginsFor("https://portal.acme.test/dashboard");
            expect(found).toHaveLength(1);
            const bwMatch = found?.[0];
            expect(bwMatch?.id).toBe(`bitwarden:${validId}`);
            const password = yield* vault.logins.secretFor(
              bwMatch!.id,
              "https://portal.acme.test/dashboard",
              "password",
            );
            expect(password).toBe("bw-super-secret");
            const totp = yield* vault.logins.secretFor(
              bwMatch!.id,
              "https://portal.acme.test/dashboard",
              "totp",
            );
            expect(totp).toMatch(/^\d{6}$/);

            // Mismatched origin returns null (prevents cross-site credential leak).
            const leaked = yield* vault.logins.secretFor(
              bwMatch!.id,
              "https://evil.other.test/phish",
              "password",
            );
            expect(leaked).toBeNull();

            // Link account status lifecycle & encrypted OAuth persistence (CT-9)
            expect(vault.snapshot().linkAccount).toEqual({
              state: "disconnected",
              email: null,
              error: null,
            });
            const stopLinkWatch = vault.linkAccount.onChanged((status) => {
              if (status.state === "connected") {
                Deferred.doneUnsafe(linkConnectedDeferred, Exit.void);
              }
            });
            const startedLink = yield* vault.action({
              _tag: "linkAccountConnect",
            });
            expect(startedLink._tag).toBe("state");
            if (startedLink._tag === "state") {
              expect(["pending", "connected"]).toContain(startedLink.snapshot.linkAccount?.state);
            }
            yield* Deferred.await(linkConnectedDeferred);
            stopLinkWatch();
            expect(vault.snapshot().linkAccount).toEqual({
              state: "connected",
              email: "alice@example.com",
              error: null,
            });
            const reloadedVault = yield* makeBotVault(baseDir, () => {}, {
              linkFetch,
              linkOpenExternal: async () => {},
            });
            expect(reloadedVault.snapshot().linkAccount).toEqual({
              state: "connected",
              email: "alice@example.com",
              error: null,
            });
            const disconnectedLink = yield* reloadedVault.action({
              _tag: "linkAccountDisconnect",
            });
            expect(disconnectedLink._tag).toBe("state");
            if (disconnectedLink._tag === "state") {
              expect(disconnectedLink.snapshot.linkAccount?.state).toBe("disconnected");
            }
          }).pipe(Effect.provide(vaultDepsAt(baseDir)));
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "defaults local vault autofill to anywhere, removes policy sidecar on reset, enforces 4 MB CSV cap, and gates CRM admin + 0o600 secret registration",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-vault-parity-" });

          yield* Effect.gen(function* () {
            const { vault, crm, bots } = yield* OpenBotChannels;
            bots.upsert(designBot);

            // Default autofill without explicit policy is "anywhere" (matches subdomains).
            yield* vault.action({
              _tag: "save",
              item: {
                kind: "login",
                id: null,
                website: "https://example.org",
                username: "default@example.org",
                password: "default-anywhere-pw",
                notes: "",
                agents: [designBot.id],
              },
            });
            const saved = vault.snapshot().items.find((item) => item.kind === "login");
            expect(
              yield* vault.resolveZeroExposureLogin({
                itemId: saved!.id,
                agentId: designBot.id,
                website: "https://sub.example.org/login",
              }),
            ).toMatchObject({ username: "default@example.org" });

            // Explicit policy creates sidecar, reset deletes it.
            yield* vault.action({
              _tag: "save",
              item: {
                kind: "login",
                id: saved!.id,
                website: "https://example.org",
                username: "default@example.org",
                password: "default-anywhere-pw",
                notes: "",
                autofill: "exact",
                agents: [designBot.id],
              },
            });
            const serverConfig = yield* ServerConfig.ServerConfig;
            const policyPath = path.join(
              serverConfig.stateDir,
              "openbot-vault-login-policies.json",
            );
            expect(yield* fs.exists(policyPath)).toBe(true);
            yield* vault.action({ _tag: "reset" });
            expect(yield* fs.exists(policyPath)).toBe(false);

            // Enforce 4 MB VAULT_CSV_LIMIT.
            const oversizedCsv = "url,username,password\n" + "a".repeat(VAULT_CSV_LIMIT + 10);
            const csvErr = yield* vault
              .action({ _tag: "importCsv", csv: oversizedCsv })
              .pipe(Effect.result);
            expect(Result.isFailure(csvErr)).toBe(true);

            // BotCrm enforces admin scope when context.admin === false.
            const nonAdminSnap = yield* crm.snapshot({ admin: false }).pipe(Effect.result);
            expect(Result.isFailure(nonAdminSnap)).toBe(true);
            const person = { kind: "person" as const, id: "m1", name: "Member" };
            const nonAdminAction = yield* crm
              .action({ _tag: "customers" }, person, { admin: false })
              .pipe(Effect.result);
            expect(Result.isFailure(nonAdminAction)).toBe(true);

            // BotCrm sourceConnect registers secret value for redaction even if connect fails upstream.
            const fakeStripeKey = "custom_crm_secret_value_987654321";
            yield* crm
              .action({ _tag: "sourceConnect", kind: "stripe", key: fakeStripeKey }, person)
              .pipe(Effect.result);
            expect(redactSecrets(`leak ${fakeStripeKey}`)).not.toContain(fakeStripeKey);
          }).pipe(Effect.scoped, Effect.provide(channelsAt(baseDir)));
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "streams Proton Pass CLI onOutput for sign-in URL extraction without injecting --vault-name into --share-id/pass:// and performs real protonPassSync",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const baseDir = yield* fs.makeTempDirectoryScoped({
            prefix: "t3-openbot-protonpass-stream-",
          });

          // Create a real fake executable script to exercise the streaming default runner
          // (onOutput streaming, real exit code/stderr, and no --vault-name injection).
          const fakeScript = path.join(baseDir, "pass-cli");
          const argLog = path.join(baseDir, "args.log");
          yield* fs.writeFileString(
            fakeScript,
            [
              "#!/bin/sh",
              `printf '%s\\n' "$*" >> "${argLog}"`,
              'if [ "$1" = "info" ]; then',
              '  echo "User: alice@proton.me"',
              "  exit 0",
              "fi",
              'if [ "$1" = "vault" ] && [ "$2" = "list" ]; then',
              '  echo \'{"vaults":[{"share_id":"share-1","name":"Shared with OpenBot"}]}\'',
              "  exit 0",
              "fi",
              'if [ "$1" = "item" ] && [ "$2" = "list" ]; then',
              "  echo '{\"items\":[]}'",
              "  exit 0",
              "fi",
              'echo "Open https://account.proton.me/pass-cli/device?code=STREAM123 to continue" >&2',
              "exit 0",
            ].join("\n"),
          );
          yield* fs.chmod(fakeScript, 0o755);

          yield* Effect.gen(function* () {
            const connected = Deferred.makeUnsafe<void>();
            let vaultRef: Effect.Success<ReturnType<typeof makeBotVault>> | null = null;
            const vault = yield* makeBotVault(baseDir, () => {
              if (vaultRef?.snapshot().protonPass.connected) {
                Deferred.doneUnsafe(connected, Effect.void);
              }
            });
            vaultRef = vault;
            yield* vault.action({
              _tag: "protonPassConfigure",
              vaultName: "Shared with OpenBot",
              cliPath: fakeScript,
            });
            yield* vault.action({
              _tag: "protonPassConnect",
              key: "pst_stream123::secret456",
            });
            yield* Deferred.await(connected);

            // Sync exercises real loginsFor() via CLI and never injects --vault-name on share-id calls.
            const synced = yield* vault.action({ _tag: "protonPassSync" });
            expect(synced._tag).toBe("state");
            if (synced._tag === "state") {
              expect(synced.snapshot.protonPass.cliAvailable).toBe(true);
              expect(synced.snapshot.protonPass.connected).toBe(true);
              expect(synced.snapshot.protonPass).toHaveProperty("step");
              expect(synced.snapshot.protonPass).toHaveProperty("errorCode");
              expect(synced.snapshot.protonPass).toHaveProperty("expiresAt");
              expect(synced.snapshot.protonPass).toHaveProperty("methods");
            }

            const loggedArgs = yield* fs.readFileString(argLog);
            expect(loggedArgs).not.toContain("--vault-name");
          }).pipe(Effect.scoped, Effect.provide(vaultDepsAt(baseDir)));
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "backs ephemeral link_card_* registrations in memory with agentId, merchant origin, and TTL enforcement",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-link-card-" });
          let nowMs = 1_700_000_000_000;

          yield* Effect.gen(function* () {
            const vault = yield* makeBotVault(baseDir, () => {}, { now: () => nowMs });

            // 1. Registered Link card without virtual PAN returns explicit refusal (not unknown card)
            vault.registerLinkPaymentCard({
              cardId: "link_card_nopan",
              agentId: "bot-alpha",
              merchantName: "Acme Cloud",
              merchantUrl: "https://acme.example.com/checkout",
              amount: 4900,
              currency: "USD",
            });
            const noPanErr = yield* vault
              .resolveZeroExposureCard({
                itemId: "link_card_nopan",
                website: "https://acme.example.com",
                agentId: "bot-alpha",
              })
              .pipe(Effect.flip);
            expect(noPanErr.message).toContain("live Stripe Link virtual card details");

            // 2. Registered Link card with virtual secret resolves for matching agent & origin
            vault.registerLinkPaymentCard({
              cardId: "link_card_live1",
              agentId: "bot-alpha",
              merchantName: "Acme Cloud",
              merchantUrl: "https://acme.example.com/checkout",
              amount: 4900,
              currency: "USD",
              ttlMs: 60_000,
              secret: {
                number: "4242424242424242",
                nameOnCard: "Ada Lovelace",
                expMonth: 12,
                expYear: 2029,
                securityCode: "737",
                brand: "visa",
              },
            });
            const resolved = yield* vault.resolveZeroExposureCard({
              itemId: "link_card_live1",
              website: "https://acme.example.com",
              agentId: "bot-alpha",
            });
            expect(resolved.itemId).toBe("link_card_live1");
            expect(resolved.last4).toBe("4242");
            expect(resolved.injectValues.number).toBe("4242424242424242");

            // 3. Rejects wrong agentId and mismatched origin
            const wrongAgent = yield* vault
              .resolveZeroExposureCard({
                itemId: "link_card_live1",
                website: "https://acme.example.com",
                agentId: "bot-beta",
              })
              .pipe(Effect.flip);
            expect(wrongAgent.reason).toBe("refused");

            const wrongOrigin = yield* vault
              .resolveZeroExposureCard({
                itemId: "link_card_live1",
                website: "https://attacker.example",
                agentId: "bot-alpha",
              })
              .pipe(Effect.flip);
            expect(wrongOrigin.reason).toBe("refused");

            // 4. Rejects after TTL expiry
            nowMs += 61_000;
            const expired = yield* vault
              .resolveZeroExposureCard({
                itemId: "link_card_live1",
                website: "https://acme.example.com",
                agentId: "bot-alpha",
              })
              .pipe(Effect.flip);
            expect(expired.reason).toBe("refused");
          }).pipe(Effect.scoped, Effect.provide(vaultDepsAt(baseDir)));
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );
});
