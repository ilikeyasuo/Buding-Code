import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import {
  BOT_ADMIN_POLICIES_FILE,
  BOT_SERVER_AUDIT_FILE,
  makeBotAdminPolicies,
} from "./BotAdminPolicies.ts";

const testLayer = Layer.merge(NodeServices.layer, SecureRandom.layerWebCrypto);

describe("BotAdminPolicies", () => {
  it.effect(
    "persists host policies, notification exceptions, agent overrides, and turn prompt injection",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-admin-policies-" });
          let changeCount = 0;

          const admin = yield* makeBotAdminPolicies({
            stateDir,
            systemTimezone: () => "America/Los_Angeles",
            changed: () => {
              changeCount += 1;
            },
          });

          const initial = admin.snapshot();
          expect(initial.policies.sharedPersonality).toBe("");
          expect(initial.policies.sharedInstructions).toBe("");
          expect(initial.policies.timezone).toBeNull();
          expect(initial.policies.maxTurnsPerRun).toBeNull();
          expect(initial.policies.turnLimit).toBeNull();
          expect(initial.policies.maxAgents).toBe(100);
          expect(admin.effectiveMaxAgents()).toBe(100);
          expect(admin.effectiveAgentTaskLimit()).toBe(4);
          expect(admin.effectiveAgentMemoryLimit()).toBe(256);
          expect(initial.policies.browsingMemoryEnabled).toBe(true);
          expect(initial.policies.notificationDefaults).toEqual({ mode: "all", sound: true });
          expect(initial.systemTimezone).toBe("America/Los_Angeles");
          expect(admin.effectiveTimezone()).toBe("America/Los_Angeles");
          expect(admin.turnPromptBlock()).toBeNull();

          // Invalid timezone / bounds are refused; maxAgents allows up to 500.
          const badTz = yield* admin
            .updatePolicies({ timezone: "Mars/Olympus_Mons" })
            .pipe(Effect.flip);
          expect(badTz.reason).toBe("refused");

          const badTurns = yield* admin.updatePolicies({ maxTurnsPerRun: 0 }).pipe(Effect.flip);
          expect(badTurns.reason).toBe("refused");

          const badAgents = yield* admin.updatePolicies({ maxAgents: 501 }).pipe(Effect.flip);
          expect(badAgents.reason).toBe("refused");

          const badTaskLimit = yield* admin
            .updatePolicies({ agentTaskLimit: 65 })
            .pipe(Effect.flip);
          expect(badTaskLimit.reason).toBe("refused");

          // Update host-wide policies via RPC action union (including turnLimit: "unlimited", 500 maxAgents, task & memory limits).
          const unlimited = yield* admin.action({
            _tag: "updatePolicies",
            actor: "alice",
            patch: {
              turnLimit: "unlimited",
              maxAgents: 500,
              agentTaskLimit: 12,
              agentMemoryLimit: 512,
            },
          });
          expect(unlimited._tag).toBe("snapshot");
          if (unlimited._tag === "snapshot") {
            expect(unlimited.snapshot.policies.turnLimit).toBe("unlimited");
            expect(unlimited.snapshot.policies.maxTurnsPerRun).toBeNull();
            expect(unlimited.snapshot.policies.maxAgents).toBe(500);
            expect(unlimited.snapshot.policies.agentTaskLimit).toBe(12);
            expect(unlimited.snapshot.policies.agentMemoryLimit).toBe(512);
          }
          expect(admin.effectiveMaxTurnsPerRun()).toBeNull();
          expect(admin.effectiveMaxAgents()).toBe(500);
          expect(admin.effectiveAgentTaskLimit()).toBe(12);
          expect(admin.effectiveAgentMemoryLimit()).toBe(512);

          const updated = yield* admin.action({
            _tag: "updatePolicies",
            actor: "alice",
            patch: {
              sharedPersonality: "Direct, concise, pragmatic.",
              sharedInstructions: "Always link relevant PRs and tests.",
              timezone: "UTC",
              maxTurnsPerRun: 24,
              maxAgents: 12,
              browsingMemoryEnabled: false,
              notificationDefaults: { mode: "mentions", sound: false },
            },
          });
          expect(updated._tag).toBe("snapshot");
          if (updated._tag === "snapshot") {
            expect(updated.snapshot.policies.timezone).toBe("UTC");
            expect(updated.snapshot.policies.maxTurnsPerRun).toBe(24);
            expect(updated.snapshot.policies.turnLimit).toBe(24);
            expect(updated.snapshot.policies.maxAgents).toBe(12);
            expect(updated.snapshot.policies.browsingMemoryEnabled).toBe(false);
            expect(updated.snapshot.policies.notificationDefaults).toEqual({
              mode: "mentions",
              sound: false,
            });
            expect(updated.snapshot.auditCount).toBe(2);
          }

          expect(admin.effectiveTimezone()).toBe("UTC");
          const promptBlock = admin.turnPromptBlock();
          expect(promptBlock).toContain("<openbot_host_policies>");
          expect(promptBlock).toContain("Direct, concise, pragmatic.");
          expect(promptBlock).toContain("Always link relevant PRs and tests.");

          // Notification exceptions override defaults and can be removed.
          yield* admin.action({
            _tag: "setNotificationException",
            actor: "alice",
            scopeKey: "agent:bot-ops",
            rule: { mode: "all", sound: true },
          });
          expect(admin.effectiveNotificationRule("agent:bot-ops")).toEqual({
            mode: "all",
            sound: true,
          });
          expect(admin.effectiveNotificationRule("agent:bot-other")).toEqual({
            mode: "mentions",
            sound: false,
          });

          // Agent access matrix overrides.
          yield* admin.action({
            _tag: "setAgentOverrides",
            actor: "alice",
            agentId: "bot-ops",
            overrides: {
              allowComputerUse: false,
              allowNewChat: true,
              allowExternalMessaging: true,
              browserProfileId: "profile-work",
              voiceId: "voice-1",
              accentColor: "#3b82f6",
            },
          });
          expect(admin.agentOverrides("bot-ops")).toEqual({
            allowComputerUse: false,
            allowNewChat: true,
            allowExternalMessaging: true,
            browserProfileId: "profile-work",
            voiceId: "voice-1",
            accentColor: "#3b82f6",
          });

          expect(yield* fs.exists(path.join(stateDir, BOT_ADMIN_POLICIES_FILE))).toBe(true);
          expect(yield* fs.exists(path.join(stateDir, BOT_SERVER_AUDIT_FILE))).toBe(true);

          // Reload from disk to verify persistence of both policies and audit log.
          const reloaded = yield* makeBotAdminPolicies({ stateDir });
          expect(reloaded.policies().timezone).toBe("UTC");
          expect(reloaded.policies().maxTurnsPerRun).toBe(24);
          expect(reloaded.policies().notificationExceptions["agent:bot-ops"]).toEqual({
            mode: "all",
            sound: true,
          });
          expect(reloaded.agentOverrides("bot-ops").browserProfileId).toBe("profile-work");
          expect(reloaded.snapshot().auditCount).toBe(4);

          // Remove notification exception and clear agent overrides.
          yield* reloaded.action({
            _tag: "removeNotificationException",
            scopeKey: "agent:bot-ops",
          });
          yield* reloaded.action({
            _tag: "setAgentOverrides",
            agentId: "bot-ops",
            overrides: null,
          });
          expect(reloaded.policies().notificationExceptions["agent:bot-ops"]).toBeUndefined();
          expect(reloaded.agentOverrides("bot-ops")).toEqual({});
          expect(changeCount).toBe(4);
        }).pipe(Effect.provide(testLayer)),
      ),
  );

  it.effect("appends, filters, and safely rotates the append-only JSONL server audit log", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-admin-audit-" });
        let tick = Date.parse("2026-12-17T12:00:00.000Z");

        const admin = yield* makeBotAdminPolicies({
          stateDir,
          maxAuditEntries: 5,
          now: () => {
            tick += 1000;
            return tick;
          },
        });

        for (let i = 1; i <= 7; i += 1) {
          yield* admin.appendAudit({
            actor: i % 2 === 0 ? "bob" : "alice",
            action: i === 6 ? "security.denied" : "member.update",
            target: `user-${i}`,
            summary: `Audit event #${i}`,
            outcome: i === 6 ? "denied" : "succeeded",
          });
        }

        // Rotated to cap of 5 entries (events #3..#7), newest first.
        const all = yield* admin.action({ _tag: "listAudit", limit: 10 });
        expect(all._tag).toBe("audit");
        if (all._tag === "audit") {
          expect(all.total).toBe(5);
          expect(all.entries.map((e) => e.summary)).toEqual([
            "Audit event #7",
            "Audit event #6",
            "Audit event #5",
            "Audit event #4",
            "Audit event #3",
          ]);
        }

        // Filter by actor, action, and search.
        const byActor = admin.listAudit({ actor: "bob" });
        expect(byActor.entries.map((e) => e.summary)).toEqual(["Audit event #6", "Audit event #4"]);

        const byAction = admin.listAudit({ action: "security.denied" });
        expect(byAction.entries).toHaveLength(1);
        expect(byAction.entries[0]?.outcome).toBe("denied");

        const bySearch = admin.listAudit({ search: "user-5" });
        expect(bySearch.entries.map((e) => e.target)).toEqual(["user-5"]);

        // Verify JSONL file on disk was rotated cleanly to 5 lines.
        const fileContent = yield* fs.readFileString(path.join(stateDir, BOT_SERVER_AUDIT_FILE));
        const lines = fileContent
          .trim()
          .split("\n")
          .filter((line) => line.length > 0);
        expect(lines).toHaveLength(5);

        // Reload confirms rotated audit log persists and no destructive clearAudit exists.
        const reloaded = yield* makeBotAdminPolicies({ stateDir, maxAuditEntries: 5 });
        expect(reloaded.listAudit().total).toBe(5);
        expect("clearAudit" in reloaded).toBe(false);
      }).pipe(Effect.provide(testLayer)),
    ),
  );
});
