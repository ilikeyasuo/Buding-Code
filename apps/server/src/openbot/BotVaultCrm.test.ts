import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { handleCrmTool } from "@t3tools/openbot-vendor";
import {
  OnePasswordConnectorService,
  PasswordManagersService,
  ProtonPassDriver,
} from "@t3tools/openbot-vendor/password-managers";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Result from "effect/Result";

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
            expect(safeSummary.brand).toBe("visa");
            expect(safeSummary.last4).toBe("4242");
            expect(JSON.stringify(safeSummary)).not.toContain("4242424242424242");
            expect(JSON.stringify(safeSummary)).not.toContain("987");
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
});
