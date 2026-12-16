import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { handleCrmTool } from "@t3tools/openbot-vendor";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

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
});
